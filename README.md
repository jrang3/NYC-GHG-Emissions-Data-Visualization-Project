# NYC Building Emissions

A 3D map of greenhouse gas emissions for every large building in New York City,
built from the city's Local Law 84 disclosure data. Buildings are coloured by
how much they emit relative to every other building in the city; clicking one
opens its full record for 2022, 2023 and 2024.

Everything is static — a folder of JSON files and a React app. There is no
server and no database at runtime.

**Live at <https://nyc-ghg-emissions.vercel.app>**

![The map zoomed to midtown Manhattan. Buildings are extruded in 3D and
coloured from light blue through purple to deep red by emissions percentile;
the Empire State Building is picked out in green, and the side panel shows its
2024 total of 16,678 t CO2e, a three-year trend line, its 99.7th-percentile
rank, and the split between direct and indirect
emissions.](docs/screenshot.png)

---

## Running it

**Requirements:** Node 20+ and Python 3.11+. Nothing else.

```bash
cd web
npm install
npm run dev          # http://localhost:5173
```

That is all you need if `web/public/` already has its five `.json` files. They
are the output of the pipeline below, and they are what the app actually reads.

```bash
npm run build        # production build into web/dist
npm run preview      # serve that build locally
```

**Debug flag:** append `?basemap=1` to hide everything the app draws and show
the basemap's own buildings with no height cap. Useful for telling our geometry
apart from the background's.

---

## Rebuilding the data

Six stages, run in order from the project root. Each writes into
`web/public/`, and each caches its downloads under `pipeline/cache/` so a
re-run is cheap. Stages 3-6 talk to public APIs and take a few minutes each.

```bash
python3 pipeline/build_db.py              # CSV      -> pipeline/ll84.db
python3 pipeline/export.py                # database -> buildings.json + details.json
python3 pipeline/fetch_footprints.py      # DOB      -> web/public/footprints.json
python3 pipeline/fetch_building_parts.py  # OSM      -> web/public/parts.json
python3 pipeline/fetch_tall_context.py    # DOB+OSM  -> web/public/context.json
python3 pipeline/fetch_named_buildings.py # OSM      -> web/public/names.json
```

Stage 5 depends on stage 3's output and stage 4's cache; stage 6 depends on
stage 3. Running them out of order will tell you what is missing rather than
producing something wrong.

`pip install certifi` if HTTPS requests fail with `CERTIFICATE_VERIFY_FAILED` —
python.org builds on macOS ship without a usable CA bundle.

### What each file is

| File | MB | Wire | Holds | From |
|---|---|---|---|---|
| `buildings.json` | 11.5 | 2.5 | 34,725 properties: position, identity, percentile | LL84 |
| `footprints.json` | 10.3 | 3.6 | 49,986 outlines with roof heights | DOB |
| `details.json` | 13.8 | 3.3 | the same 34,725 properties' panel figures | LL84 |
| `parts.json` | 1.3 | 0.4 | 11,586 setback slabs on 2,013 buildings | OSM |
| `names.json` | 0.9 | 0.3 | 17,033 building names, for search | OSM |
| `context.json` | 0.3 | 0.1 | 1,419 tall buildings that file nothing | DOB + OSM |

"Wire" is measured off the deployment, not calculated: it is what Vercel's
brotli actually put on the network. The first two files are the only ones the
map blocks on — 6.2 MB, down from 14.1 MB when all five loaded together — and
the rest arrive behind them while the city is already on screen. Two things
got them there:

**Rings are delta-encoded.** A vertex is stored as an integer offset from the
one before in millionths of a degree, not as absolute degrees. Six-decimal
coordinates written longhand are long, near-identical tokens whose only
differing digits sit at the end, which is the case LZ77 handles worst; offsets
are two- and three-digit numbers. Footprints went 6.9 MB -> 3.6 MB on the
wire. The transform is exact, not a simplification — `pipeline/rings.py`
explains it and `web/src/rings.js` reverses it on load.

**The panel's numbers ship separately.** Tonnages, ENERGY STAR, EUI and fuel
splits are 69% of what `buildings.json` used to be, they compress badly
because they are per-building measurements, and nobody can see them without
first clicking a building. They are fetched after the first paint and merged
into the records in place, so until they land a panel reads "—" rather than
breaking.

---

## Where the data comes from

**1. Emissions — NYC Local Law 84 disclosure**
<https://data.cityofnewyork.us/d/5zyy-y8am>

Owners of buildings over 25,000 ft² report their energy and water use each year
through ENERGY STAR Portfolio Manager, and the city publishes it. 265 columns,
103,259 rows covering CY2022-2024, last updated 25 November 2025.

The CSV is 353 MB, past GitHub's 100 MB file limit, so it is **not in this
repository**. Download it from the link above with Export -> CSV and drop it in
the project root; `build_db.py` finds it by name and keeps 28 of its columns.
You only need it to re-run stages 1 and 2 — the app itself reads
`web/public/buildings.json`, which is committed.

**2. Building footprints — NYC Department of Buildings**
<https://data.cityofnewyork.us/City-Government/Building-Footprints/5zhs-2jue>
API: `https://data.cityofnewyork.us/resource/5zhs-2jue.json`

Every building in the city — 1,083,026 of them — as a polygon with a roof
height, keyed by BIN. This is what tells the map where each building is and how
tall it stands. It carries no addresses and no names, only identifiers.

**3. OpenStreetMap — via Overpass**
API: `https://overpass-api.de/api/interpreter`
Browse it at <https://overpass-turbo.eu> or <https://www.openstreetmap.org>

Used for two unrelated things. `building:part` shapes give the ~1,700 buildings
that have them their real silhouette — the Empire State Building's ten stacked
sections up to the 443 m mast, One World Trade Center's taper and spire —
instead of a plain box at DOB's roof height. Separately, `name` tags give 17,033
buildings a searchable name, which LL84 only provides for buildings that file.

Opening the Overpass URL in a browser returns `406 Not Acceptable`; it is an API
that needs a query, not a page.

**4. NYC GeoSearch — address lookup, at runtime**
API: `https://geosearch.planninglabs.nyc/v2/autocomplete?text=<address>`
Docs: <https://github.com/NYCPlanning/labs-geosearch-docs>

The only live call the app makes. Turns typed text into a coordinate and a BIN,
which is how searching an address finds a building whose filed name is spelled
differently. Free, no API key, and it does go down.

The service outlived the team that built it. `planninglabs.nyc` no longer
resolves and neither does the `/docs/` path on the API host, so the GitHub
repository above is what is left of the documentation. The endpoint itself
still answers, which is the part the app depends on.

**5. CARTO dark-matter basemap** — <https://carto.com/basemaps/>
The streets, labels and grey scenery buildings. Also derived from OpenStreetMap.

### How they join

```
LL84 row ──BIN──▶ DOB footprint ──▶ coordinates + height ──▶ drawn and coloured
                        │
OSM parts ──centre inside the outline──▶ setbacks
```

BIN — the city's Building Identification Number — is the key that makes this
work. LL84 publishes it, DOB is keyed by it, GeoSearch returns it. OSM has no
BINs, so its shapes are matched geometrically instead, which only works because
DOB has already established which patch of ground is which building.

---

## Things to know before reading the map

**A row is a property, not a building.** One filing can cover a whole campus:
Independence Plaza is nine buildings under a single record, and its 8,072 t CO₂e
is the total for all of them. Selecting it lights up all nine. 17,253 child rows
are dropped in favour of their parents to avoid counting the same energy twice.

**CY2024 is a bulk snapshot.** All 39,090 rows for that year share one
generation date — 30 August 2025, at midnight — and none carries a submission
date. 2022 and 2023 were filed building by building, with real timestamps.

**Not every building has a figure.** 3,186 rows are dropped for having no GHG
value at all, 2,544 for having no usable location, and 691 properties have no
footprint to draw, so nothing highlights when you select them. The panel says so
rather than leaving it a mystery.

**Colour is rank, not value.** The largest emitter is 1.9 million tonnes against
a median of 320, so mapping value onto the ramp directly would render 99% of the
city as one flat colour. Position on the ramp is the building's percentile.

**Grey means two different things.** The lighter blue-grey is a building we hold
a record for that did not report in the year on screen. The darker slate is the
basemap's own scenery, which we know nothing about and cannot click.

**The basemap does not draw every tall building.** It has no polygon for 147 of
the 1,419 in `context.json`, and that is not staleness — its tiles track
OpenStreetMap within weeks. They are buildings OSM has not mapped yet: 84% were
completed in 2022 or later, the median year is 2025, and DOB still flags 27 of
them as under construction. DOB adds a footprint when the permit is filed, OSM
once the building is there, and only 12 of the 147 predate 2015. That gap is
why `context.json` exists rather than simply letting the basemap draw
everything over 30 m.

**Property names are typed by the filer.** Roughly a fifth lead with a landlord
or managing agent's tag, so the Empire State Building files as "ESRT - Empire
State Building". Only all-caps prefixes are stripped for display, in
`web/src/names.js`; title-case ones are left alone because at that casing a tag
is indistinguishable from a development's actual name.

---

## Licence and attribution

**The code is MIT licensed** — see [LICENSE](LICENSE). That covers `pipeline/`,
`web/src/`, the build config and this README.

That file is the plain MIT text and nothing else, deliberately: GitHub and
most licence scanners match it by comparing against the canonical wording, and
an extra paragraph appended to it is enough to make them give up and report
the repository as unlicensed. The scope lives here instead.

**The data files in `web/public/` are not the project's to relicense.** They are
redistributed under the terms of the bodies that published them, and two of the
five carry a share-alike condition, so the distinction matters if you fork this:

| File | Source | Terms |
|---|---|---|
| `buildings.json` | LL84 disclosure + DOB footprints | NYC Open Data |
| `details.json` | LL84 disclosure | NYC Open Data |
| `footprints.json` | DOB Building Footprints | NYC Open Data |
| `context.json` | DOB Building Footprints | NYC Open Data |
| `parts.json` | OpenStreetMap, via Overpass | **ODbL 1.0** |
| `names.json` | OpenStreetMap, via Overpass | **ODbL 1.0** |

`parts.json` and `names.json` are derived databases under the
[Open Database Licence 1.0](https://opendatacommons.org/licenses/odbl/1-0/):
© OpenStreetMap contributors. Redistributing them, or anything derived from
them, means carrying that attribution and keeping the derived database under
ODbL. The other three are City of New York data, published through NYC Open
Data under the
[city's Terms of Use](https://www.nyc.gov/home/terms-of-use.page), which permit
reuse and redistribution. The LL84 data dictionary in the project root is a City
publication, included unchanged.

Nothing fetched at runtime is redistributed here: the CARTO dark-matter basemap
is loaded from CARTO's CDN under
[their basemap terms](https://carto.com/basemaps/) and credits itself and
OpenStreetMap through MapLibre's attribution control, and NYC GeoSearch is
queried live without storing anything.
