"""
Stage 6 — the names people actually search by.

Local Law 84 gives us a name for every building that files, and nothing at all
for the rest. So "Chrysler Building" works and "The Brooklyn Tower" does not:
it files nothing, so the search falls through to NYC's address geocoder, which
matches on the words and confidently returns the Freedom Tower.

OpenStreetMap names 17,461 buildings in the city, landmarks included. This
stage takes those names and resolves each one to something the map can already
act on:

  * inside a building we hold  ->  the property id, so the name opens its panel
                                   ("Woolworth Building" -> 233 Broadway)
  * anywhere else              ->  a coordinate, handled exactly like a
                                   geocoded address: fly there, highlight it if
                                   it is one of the tall buildings we draw,
                                   pin it otherwise

No geometry is shipped. Every shape these names need is already in
footprints.json or context.json, and the web layer looks it up by location —
so this file stays a name index rather than a third copy of the city.

    python pipeline/fetch_named_buildings.py
"""

import json
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def ssl_context():
    """python.org builds on macOS ship without a usable CA bundle."""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


SSL = ssl_context()

ROOT = Path(__file__).resolve().parent.parent
FOOTPRINTS = ROOT / "web" / "public" / "footprints.json"
CACHE = ROOT / "pipeline" / "cache" / "osm_named.json"
OUT = ROOT / "web" / "public" / "names.json"

OVERPASS = "https://overpass-api.de/api/interpreter"
BBOX = (40.49, -74.26, 40.92, -73.70)
COORD_DP = 6
RETRIES = 3

# Names that identify nothing: every corner deli tagged "Building", every
# housing block tagged by its letter. They would crowd out real answers.
JUNK = re.compile(
    r"^(building|bldg|garage|shed|house|barn|store|office|school|church|"
    r"warehouse|[a-z]|\d+|building [a-z0-9]|bldg [a-z0-9])$",
    re.I,
)
MIN_NAME = 4


def fetch_named():
    """Every named building way in NYC, with geometry. One large request."""
    if CACHE.exists():
        print(f"using cached {CACHE.relative_to(ROOT)}")
        return json.loads(CACHE.read_text())

    s, w, n, e = BBOX
    query = (
        f"[out:json][timeout:600];"
        f'way["building"]["name"]({s},{w},{n},{e});'
        f"out tags center;"
    )
    print("asking Overpass for every named building in NYC")
    for attempt in range(1, RETRIES + 1):
        try:
            req = urllib.request.Request(
                OVERPASS,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": "nyc-emissions-map/1.0"},
            )
            with urllib.request.urlopen(req, timeout=900, context=SSL) as resp:
                raw = json.loads(resp.read())
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_text(json.dumps(raw))
            return raw
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            wait = 15 * attempt
            print(f"   attempt {attempt}/{RETRIES} failed ({exc}); retrying in {wait}s")
            if attempt == RETRIES:
                sys.exit("Overpass did not answer — try again later")
            time.sleep(wait)


def inside(pt, ring):
    """Ray casting; the rings here are small and simple."""
    x, y = pt
    hit = False
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        if (y1 > y) != (y2 > y):
            if x < x1 + (y - y1) / (y2 - y1) * (x2 - x1):
                hit = not hit
    return hit


def main():
    if not FOOTPRINTS.exists():
        sys.exit("run pipeline/fetch_footprints.py first")

    footprints = json.loads(FOOTPRINTS.read_text())
    raw = fetch_named()
    ways = [w for w in raw.get("elements", []) if w.get("type") == "way"]
    print(f"named buildings fetched: {len(ways):,}")

    CELL = 0.002
    grid = {}
    for f in footprints:
        xs = [p[0] for p in f["ring"]]
        ys = [p[1] for p in f["ring"]]
        for gx in range(int(min(xs) / CELL), int(max(xs) / CELL) + 1):
            for gy in range(int(min(ys) / CELL), int(max(ys) / CELL) + 1):
                grid.setdefault((gx, gy), []).append(f)

    out, seen, skipped = [], {}, {"no_centre": 0, "junk_name": 0, "duplicate": 0}
    for w in ways:
        name = (w.get("tags", {}).get("name") or "").strip()
        if len(name) < MIN_NAME or JUNK.match(name):
            skipped["junk_name"] += 1
            continue
        c = w.get("center")
        if not c:
            skipped["no_centre"] += 1
            continue
        lon = round(c["lon"], COORD_DP)
        lat = round(c["lat"], COORD_DP)

        prop = None
        for f in grid.get((int(lon / CELL), int(lat / CELL)), []):
            if inside((lon, lat), f["ring"]):
                prop = f["id"]
                break

        # One entry per name per building. The same name on several buildings
        # is real (a campus, a chain), so only exact repeats at the same spot
        # are dropped.
        key = (name.lower(), prop or (lon, lat))
        if key in seen:
            skipped["duplicate"] += 1
            continue
        seen[key] = True
        out.append({"n": name, "id": prop} if prop else {"n": name, "c": [lon, lat]})

    out.sort(key=lambda r: r["n"].lower())
    OUT.write_text(json.dumps(out, separators=(",", ":")))

    linked = sum(1 for r in out if "id" in r)
    print()
    print("skipped  " + "  ".join(f"{k}={v:,}" for k, v in skipped.items()))
    print(f"kept      {len(out):,} names")
    print(f"  {linked:,} sit on a building we already hold — the name opens its panel")
    print(f"  {len(out) - linked:,} are elsewhere — the name flies to a coordinate")
    print(f"wrote     {OUT.relative_to(ROOT)}  {OUT.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
