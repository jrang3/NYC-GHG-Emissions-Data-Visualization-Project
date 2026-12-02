import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { PolygonLayer } from "@deck.gl/layers";
import BuildingPanel from "./BuildingPanel.jsx";
import SearchBox from "./SearchBox.jsx";
import { METRICS, RAMP, NO_DATA, CONTEXT_FILL, colorFor } from "./scale.js";
import { unpackRings } from "./rings.js";
import { displayName } from "./names";

const BASEMAP = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
const START = { center: [-73.9712, 40.7431], zoom: 13.6, pitch: 58, bearing: -20 };
const YEARS = ["2022", "2023", "2024"];

// Selection colour, and how far everything else steps back while something is
// selected. A single cyan building among 40,000 is genuinely hard to find, so
// the rest of the map recedes.
//
// Dimming darkens the colour rather than lowering alpha. Semi-transparent
// extrusions cannot depth-sort reliably, which showed up as z-fighting stripes
// and seams across every face. Opaque geometry has no such problem.
// Above this height the basemap stops drawing buildings and ours are the only
// tall things on screen, so nothing is ever drawn twice. Measured, the
// duplication this avoids is milder than it sounds — removing the cap entirely
// changes about 1% of pixels in Midtown, since our geometry is generally the
// larger of the two and simply covers the basemap's copy.
//
// The cap earns its place for a different reason: a shape of ours can be lit,
// and a basemap shape cannot. Vector-tile features carry only
// { colour, render_height, render_min_height } — no id, nothing to join a
// building to — so anything the map needs to single out has to be geometry we
// fetched ourselves. context.json fills the gap the cap leaves.
const CONTEXT_MAX_HEIGHT = 30;

// Green-cyan rather than the cyan it was. The ramp now starts at light blue,
// and cyan measured ΔE 6.2 from its low end, so a bottom-percentile building
// and the one you had clicked rendered almost identically. Green is the one
// arc the ramp never enters.
const SELECTED = [75, 255, 176];
// A building a search found that files nothing. Amber rather than the
// selection cyan: it is an answer to "where did I land", not a record.
const MISS = [250, 178, 25];

/**
 * A context building as polygons ready to extrude.
 *
 * DOB gives one roof height, so on its own every one of these is a box. Where
 * OSM models the building in parts we draw those instead — the difference is
 * 1 WTC at its 429 m roof versus the 541 m building people picture, the gap
 * being the spire. Same convention as the emissions layer: a ring carrying a
 * third coordinate is a slab sitting at that elevation.
 */
function contextPolys(rec) {
  if (!rec.parts?.length) return [{ ring: rec.ring, h: rec.h }];
  return rec.parts.map((p) => ({
    ring: p.ring.map(([lon, lat]) => [lon, lat, p.b]),
    h: Math.max(1, p.h - p.b),
  }));
}

/**
 * The tall context building containing a point, if any.
 *
 * A linear scan over 1,419 rings, guarded by a bounding box — it runs once per
 * search, so an index would be machinery for nothing.
 */
function tallShapeAt(lonlat, shapes) {
  if (!lonlat || !shapes) return null;
  const [x, y] = lonlat;
  for (const s of shapes) {
    const r = s.ring;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of r) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    }
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    let hit = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i];
      const [xj, yj] = r[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    if (hit) return s;
  }
  return null;
}
const HOVER = [255, 255, 255, 80]; // washed over the building's own colour
const DIM_MIX = 0.72; // how far toward the ground colour unselected buildings go
const GROUND = [22, 26, 32];

function dim(c) {
  return [
    Math.round(c[0] + (GROUND[0] - c[0]) * DIM_MIX),
    Math.round(c[1] + (GROUND[1] - c[1]) * DIM_MIX),
    Math.round(c[2] + (GROUND[2] - c[2]) * DIM_MIX),
  ];
}

// The data covers roughly 46 km square, from Staten Island to the north Bronx.
// Bounds are deliberately loose — about 9 km of slack on every side — so New
// Jersey across the Hudson still frames the skyline, but you cannot drift far
// enough to wonder why nothing is coloured any more. Tight bounds fight the
// user; these only catch you once you have clearly left.
// [[west, south], [east, north]] — each corner is [longitude, latitude].
// Pulled in almost to the data's own edge (lon -74.245..-73.701,
// lat 40.504..40.915), because maxBounds constrains the map's CENTRE, not what
// is on screen. At 58 degrees of pitch the camera looks well past its centre,
// so loose bounds still let you end up staring at Westchester with the city
// behind you. Tighten an edge by moving its number toward the data: raise
// `south`, lower `north`, make `west` less negative, `east` more negative.
const NYC_BOUNDS = [
  [-85.265, 40.495], // west, south
  [-73.700, 40.905], // east, north
];
// The data spans ~46 km, which fills a desktop viewport at about zoom 11.7.
// 10.6 leaves room to see all five boroughs at once with a little margin,
// without pulling back so far that the city becomes specks among suburbs.
const MIN_ZOOM = 10.6;

// ?basemap=1 hides our drawn buildings and shows the basemap's own, uncapped.
// Handy for comparing the two sources directly — both are flat footprints
// extruded to a single height, so neither has setbacks.
const BASEMAP_ONLY = new URLSearchParams(window.location.search).has("basemap");

const PANEL_MIN = 300;
const panelMax = () => Math.min(760, Math.round(window.innerWidth * 0.6));

function Segmented({ options, value, onChange, label }) {
  return (
    <div className="seg-group">
      <span className="seg-label">{label}</span>
      <div className="seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={o.value === value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function CityMap() {
  const holder = useRef(null);
  const map = useRef(null);
  const overlay = useRef(null);
  // ~1 km cells that contain at least one building, for the adrift test
  const occupied = useRef(null);

  // Every read of the basemap's building layer goes through here. The layer
  // only exists if the basemap style had one to build it from, and querying a
  // layer that is absent throws — which surfaced in the UI as
  // "the layer 'context-buildings' does not exist in the map's style".
  const queryContext = useCallback((geometry) => {
    const m = map.current;
    if (!m || !m.getLayer("context-buildings")) return [];
    return m.queryRenderedFeatures(geometry, { layers: ["context-buildings"] });
  }, []);

  const [year, setYear] = useState("2024");
  const [metric, setMetric] = useState(0);
  const [data, setData] = useState(null);
  const [footprints, setFootprints] = useState(null);
  // OSM setback geometry, for the ~1,650 buildings that have it
  const [parts, setParts] = useState(null);
  // Tall buildings that file nothing, so the basemap's height cap does not
  // leave holes where the World Trade Center should be. Scenery only.
  const [tallContext, setTallContext] = useState(null);
  // OSM building names, so a landmark can be searched by the name people call
  // it rather than only by its street address.
  const [placeNames, setPlaceNames] = useState(null);
  // Bumped when details.json has been folded into the building records.
  // The merge mutates records in place — see the loader — so nothing React
  // watches would otherwise change, and an open panel would sit on the "—"
  // placeholders until something else happened to re-render it.
  const [, setDetailsIn] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [hover, setHover] = useState(null);
  // Hovering a basemap building — one we never drew. Without this, a whole
  // class of buildings silently ignores the cursor and the viewer has no way
  // to learn why.
  const [contextHover, setContextHover] = useState(null);
  // Flips once the deck.gl overlay exists. The data can finish loading
  // before the map style does, and without this the layer effect runs
  // against a null overlay and never re-runs.
  const [overlayReady, setOverlayReady] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  // Where a search landed when the address turned out not to file. Carries a
  // `shape` when the point falls inside one of the tall buildings we draw, in
  // which case the building itself is lit rather than pinned: a pin marks a
  // coordinate, a highlight names the building. Small buildings have no shape
  // of ours to light — they belong to the basemap, whose feature ids change
  // between zoom levels — so those keep the pin.
  const [miss, setMiss] = useState(null);
  // maxBounds pins the map's CENTRE, but at 58 degrees of pitch the camera
  // still looks 5-10 km past it — far enough to be staring at New Jersey with
  // no data on screen. Rather than pin the centre so tightly that the Bronx
  // becomes unreachable, let people wander and give them one click back.
  const [adrift, setAdrift] = useState(false);

  // Panel width is user-draggable and remembered between visits. Clamped so it
  // can never squeeze the map to nothing or shrink below a readable column.
  const [panelWidth, setPanelWidth] = useState(() => {
    const saved = Number(localStorage.getItem("panelWidth"));
    return Number.isFinite(saved) && saved >= PANEL_MIN ? saved : 384;
  });
  const dragging = useRef(false);

  // ---- map, once -----------------------------------------------------------
  useEffect(() => {
    if (map.current) return;

    map.current = new maplibregl.Map({
      container: holder.current,
      style: BASEMAP,
      ...START,
      maxPitch: 75,
      maxBounds: NYC_BOUNDS,
      minZoom: MIN_ZOOM,
      attributionControl: { compact: true },
    });
    map.current.addControl(
      new maplibregl.NavigationControl({ visualizePitch: true }),
      "top-left"
    );
    map.current.on("error", (e) => setError(e?.error?.message ?? "map error"));

    map.current.on("load", () => {
      const style = map.current.getStyle();
      // CARTO migrated dark-matter to Protomaps tiles, which renamed everything
      // this layer depends on. Both schemas are accepted so the map keeps working
      // whichever is being served:
      //
      //     old            new
      //     building       buildings      source-layer
      //     render_height  height         metres, both
      //     render_min_h.  min_height
      //     hide_3d        -
      //     -              kind           building | building_part | address
      //
      // Protomaps mixes address POINTS into the same source-layer — 4,820 of
      // 11,631 features over Midtown — so they have to be filtered out or the
      // extrusion tries to raise them.
      const bl = style.layers.find((l) =>
        ["building", "buildings"].includes(l["source-layer"])
      );
      if (bl) {
        const srcLayer = bl["source-layer"];
        const proto = srcLayer === "buildings";
        const H = proto ? "height" : "render_height";
        const B = proto ? "min_height" : "render_min_height";
        const real = proto
          ? ["!=", ["get", "kind"], "address"]
          : ["!=", ["get", "hide_3d"], true];

        style.layers
          .filter((l) => l["source-layer"] === srcLayer && l.type === "fill")
          .forEach((l) => map.current.setLayoutProperty(l.id, "visibility", "none"));
        map.current.addLayer({
          id: "context-buildings",
          type: "fill-extrusion",
          source: bl.source,
          "source-layer": srcLayer,
          minzoom: 12,
          filter: BASEMAP_ONLY
            ? real
            : [
                "all",
                real,
                ["<", ["coalesce", ["get", H], 8], CONTEXT_MAX_HEIGHT],
              ],
          paint: {
            "fill-extrusion-color": `rgb(${CONTEXT_FILL.join(",")})`,
            "fill-extrusion-height": ["coalesce", ["get", H], 8],
            "fill-extrusion-base": ["coalesce", ["get", B], 0],
            "fill-extrusion-opacity": 0.9,
          },
        });
      } else {
        // Nothing to hide and nothing to draw. Say so once rather than letting
        // every later query throw into the error banner.
        console.warn("basemap has no building layer; context buildings disabled");
      }
      map.current.on("mousemove", (e) => {
        const hit = queryContext(e.point);
        setContextHover(hit.length ? { x: e.point.x, y: e.point.y } : null);
      });
      map.current.on("mouseout", () => setContextHover(null));

      map.current.on("idle", () => {
        const c = map.current.getCanvas();
        const pt = map.current.project([-73.98599, 40.74858]); // Empire State
        if (pt.x < 0 || pt.y < 0 || pt.x > c.clientWidth || pt.y > c.clientHeight) return;
        const pad = 26;
        const hits = queryContext([
          [pt.x - pad, pt.y - pad],
          [pt.x + pad, pt.y + pad],
        ]);
        holder.current.dataset.esb = JSON.stringify(
          hits.slice(0, 14).map((f) => ({
            h: f.properties.height ?? f.properties.render_height,
            base: f.properties.min_height ?? f.properties.render_min_height,
            id: f.id,
          }))
        );
      });

      // What counts as adrift is whether there is any DATA where you are
      // looking — not whether you are inside a rectangle. A box drawn around
      // New York contains a great deal of New Jersey: Totowa sits inside it.
      // So sample a grid of screen points and ask whether each lands on a
      // ~1 km cell that actually holds buildings. Cells are built from the
      // footprints once they load; until then, never adrift.
      map.current.on("moveend", () => {
        const cells = occupied.current;
        if (!cells) return;
        const c = map.current.getCanvas();
        let hit = 0;
        let total = 0;
        for (let ix = 1; ix <= 5; ix++) {
          for (let iy = 1; iy <= 5; iy++) {
            const pt = map.current.unproject([
              (c.clientWidth * ix) / 6,
              // skip the top sixth: near the horizon unproject returns points
              // kilometres out, or behind the camera
              c.clientHeight * (0.18 + 0.8 * (iy / 6)),
            ]);
            total++;
            if (cells.has(`${Math.round(pt.lng * 100)},${Math.round(pt.lat * 100)}`)) hit++;
          }
        }
        const share = hit / total;
        holder.current.dataset.share = share.toFixed(2);
        setAdrift(share < 0.12);
      });

      overlay.current = new MapboxOverlay({ interleaved: true, layers: [] });
      map.current.addControl(overlay.current);
      window.__map = map.current;
      setOverlayReady(true);
    });

    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // ---- data, once ----------------------------------------------------------
  // Two waves, because these five files used to sit in one Promise.all and
  // the map waited on the slowest of them. Only the first two decide whether
  // anything can be drawn at all; the other three answer questions a viewer
  // can only ask by clicking, searching or looking at the skyline, none of
  // which they can do before the city is on screen. Splitting the wait takes
  // the blocking payload from 13.8 MB to 5.0 MB over the wire.
  useEffect(() => {
    let live = true;
    const optional = (url) =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);

    Promise.all([
      fetch("/buildings.json").then((r) => r.json()),
      fetch("/footprints.json").then((r) => r.json()).then(unpackRings),
    ])
      .then(([b, f]) => {
        if (!live) return;
        const cells = new Set();
        for (const shape of f) {
          const [lon, lat] = shape.ring[0];
          cells.add(`${Math.round(lon * 100)},${Math.round(lat * 100)}`);
        }
        occupied.current = cells;
        setData(b);
        setFootprints(f);

        // ---- second wave: everything behind a click ----------------------
        optional("/parts.json").then((pr) => live && setParts(unpackRings(pr)));
        optional("/context.json").then((tc) => live && setTallContext(unpackRings(tc)));
        optional("/names.json").then((nm) => live && setPlaceNames(nm));
        optional("/details.json").then((rows) => {
          if (!live || !rows.length) return;
          // Merged into the records the panel already reads rather than
          // passed down beside them. Every consumer of a year record wants
          // the whole record, and threading a second source through the panel
          // would put the split — an artefact of how the bytes travel — into
          // the shape of the data.
          const index = new Map(b.buildings.map((x) => [x.id, x]));
          for (const d of rows) {
            const target = index.get(d.id);
            if (!target) continue;
            for (const year in d.years) {
              if (target.years[year]) Object.assign(target.years[year], d.years[year]);
            }
          }
          setDetailsIn(true);
        });
      })
      .catch((e) => live && setError(String(e)));

    return () => {
      live = false;
    };
  }, []);

  const byId = useMemo(() => {
    if (!data) return null;
    return new Map(data.buildings.map((b) => [b.id, b]));
  }, [data]);

  // Centre of a property's footprints, for flying to it. Falls back to the
  // stored centroid for the 8,037 properties with no geometry.
  // Footprint centres and heights in ~250 m cells, so the camera can ask what
  // stands around a building without scanning 50,000 outlines per search.
  const nearbyIndex = useMemo(() => {
    if (!footprints) return null;
    const CELL = 0.0025;
    const grid = new Map();
    for (const f of footprints) {
      if (!f.h) continue;
      let x = 0, y = 0;
      for (const [lon, lat] of f.ring) { x += lon; y += lat; }
      x /= f.ring.length;
      y /= f.ring.length;
      const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([x, y, f.h]);
    }
    return { CELL, grid };
  }, [footprints]);

  /**
   * Would anything stand between the camera and this building at `pitch`?
   *
   * A 20 m building is only unobstructed if its neighbours are too. 30 Vandam
   * Street is 19.8 m with a 40 m building 36 m away and a 65 m building at
   * 49 m, both on the camera's side — at a 55 degree pitch the search landed
   * on it and lit it cyan behind a wall, so nothing appeared to happen.
   *
   * The sight line leaves the building's roof toward the camera, rising at
   * (90 - pitch) from horizontal. A neighbour blocks if it pokes above that
   * line. Only what lies within 60 degrees of the camera's direction counts;
   * the rest of the block is beside the view, not in it.
   */
  const isObstructed = useCallback(
    (centre, height, pitch, bearing) => {
      if (!nearbyIndex) return false;
      const { CELL, grid } = nearbyIndex;
      const rise = Math.tan(((90 - pitch) * Math.PI) / 180);
      // The camera sits opposite the bearing: at bearing 0 (north up) it is
      // south of what it looks at.
      const camAz = ((bearing + 180) * Math.PI) / 180;
      const camX = Math.sin(camAz);
      const camY = Math.cos(camAz);
      const [cx, cy] = centre;
      const gx = Math.floor(cx / CELL);
      const gy = Math.floor(cy / CELL);
      for (let ax = gx - 1; ax <= gx + 1; ax++) {
        for (let ay = gy - 1; ay <= gy + 1; ay++) {
          for (const [x, y, h] of grid.get(`${ax},${ay}`) ?? []) {
            const dx = (x - cx) * 84400;
            const dy = (y - cy) * 111320;
            const d = Math.hypot(dx, dy);
            if (d < 4 || d > 140) continue;
            // cos of the angle between this neighbour and the camera direction
            if ((dx * camX + dy * camY) / d < 0.5) continue; // outside 60 degrees
            if (h > height + rise * d) return true;
          }
        }
      }
      return false;
    },
    [nearbyIndex]
  );

  const centreOf = useCallback(
    (b) => {
      const mine = footprints?.filter((f) => f.id === b.id) ?? [];
      if (!mine.length) return b.ll;
      let x = 0, y = 0, n = 0;
      for (const f of mine)
        for (const [lon, lat] of f.ring) { x += lon; y += lat; n++; }
      return n ? [x / n, y / n] : b.ll;
    },
    [footprints]
  );

  // Frame a borough on where its buildings actually are.
  //
  // Fitting the full extent overshoots badly: Queens runs from Long Island
  // City to Far Rockaway, and a handful of outlying properties drag the box
  // wide enough that the fit lands over Newark. Use the middle 90% instead, so
  // a few stragglers do not define the view. Fit flat, then tilt: fitBounds
  // has to zoom much further out to guarantee a pitched box still contains
  // everything.
  const flyToBorough = useCallback(
    (borough) => {
      if (!data || !map.current) return;
      const lons = [];
      const lats = [];
      for (const b of data.buildings) {
        if (b.borough !== borough || !b.ll) continue;
        lons.push(b.ll[0]);
        lats.push(b.ll[1]);
      }
      if (lons.length < 10) return;
      lons.sort((a, b) => a - b);
      lats.sort((a, b) => a - b);
      const at = (arr, q) => arr[Math.floor(arr.length * q)];
      setSelectedId(null);
      map.current.fitBounds(
        [
          [at(lons, 0.05), at(lats, 0.05)],
          [at(lons, 0.95), at(lats, 0.95)],
        ],
        { padding: 60, pitch: 0, bearing: 0, duration: 1200, maxZoom: 14 }
      );
      // tilt back once the frame has settled, so the fit is computed flat
      map.current.once("moveend", () => {
        map.current?.easeTo({ pitch: 52, duration: 700 });
      });
    },
    [data]
  );

  const flyToBuilding = useCallback(
    (b, geocoded) => {
      if (!map.current) return;
      if (b) {
        setSelectedId(b.id);
        setMiss(null);
        setNotice(null);
        // Pull back for tall buildings. A fixed zoom that frames a 7 m
        // warehouse puts the camera inside a 289 m tower, which is what
        // searching for the Chrysler Building did.
        const tallest = Math.max(
          10,
          ...(footprints ?? []).filter((f) => f.id === b.id).map((f) => f.h ?? 10)
        );
        const zoom = 17 - Math.min(1.7, Math.max(0, Math.log2(tallest / 25)));
        const centre = centreOf(b);
        // A tall building needs the steep angle because the camera would
        // otherwise sit inside its neighbours; a short one needs it because it
        // hides behind them. Both end up at 22 degrees, for opposite reasons.
        const steep =
          tallest > 120 ||
          isObstructed(centre, tallest, 55, map.current.getBearing());
        map.current.flyTo({
          center: centre,
          zoom,
          // Look DOWN at tall buildings, not across at them. At 50 degrees in
          // Midtown the camera stares through a forest of towers and the
          // selected one sits behind whatever is nearest — which is why it kept
          // seeming to not highlight at all. A steeper view clears the
          // foreground; low-rise buildings keep the tilt, since nothing blocks
          // them and the 3D reads better.
          pitch: steep ? 22 : 55,
          duration: 1500,
        });
        return;
      }
      // Geocoded but absent from the disclosure data — go there anyway, drop a
      // pin, and say so. The wording deliberately does not name one reason:
      // size is the usual one, but the World Trade Center towers are millions
      // of square feet and still absent, because the site is Port Authority
      // land rather than a city-regulated building.
      if (geocoded?.lonlat) {
        setSelectedId(null);
        const shape = tallShapeAt(geocoded.lonlat, tallContext);
        setMiss({ lonlat: geocoded.lonlat, label: geocoded.label, shape });
        setNotice(
          `${geocoded.label} doesn't file under Local Law 84. Buildings under ` +
            `25,000 ft² aren't required to, and some owners fall outside the ` +
            `law altogether — the World Trade Center site, for one.`
        );
        // Far enough back to see it and its surroundings. At 17.5 and a 60
        // degree pitch you arrive facing a wall — and a 429 m tower needs more
        // room still, so it gets the same framing a tall selected building does.
        const tall = shape?.h ?? 10;
        map.current.flyTo({
          center: geocoded.lonlat,
          zoom: 16.4 - Math.min(1.4, Math.max(0, Math.log2(tall / 40))),
          pitch: tall > 120 ? 25 : 45,
          duration: 1500,
        });

        // Some addresses are registered against no building at all. NYC's
        // geocoder puts "1 Bay Street Landing" on a BIN the city's footprint
        // file has no record of, 200 m from the buildings of that name, and
        // the pin lands on bare ground. Saying "this building doesn't file"
        // there is wrong — there is no building. We can only tell once the
        // tiles for that spot have loaded, so the check runs after the flight.
        if (!shape) {
          map.current.once("moveend", () => {
            map.current?.once("idle", () => {
              const m = map.current;
              if (!m || !m.getLayer("context-buildings")) return;
              const here = queryContext(m.project(geocoded.lonlat));
              if (here.length) return;
              setNotice(
                `The city has no building outline recorded at ${geocoded.label}. ` +
                  `The address exists, but nothing is mapped on it — so there is ` +
                  `nothing to show. Buildings nearby file under their own addresses.`
              );
            });
          });
        }
      }
    },
    [centreOf, footprints, tallContext, isObstructed]
  );

  // ---- recolour when the year or metric changes ---------------------------
  // Only the colour array is rebuilt; geometry never changes, which is what
  // makes switching feel instant.
  const shapes = useMemo(() => {
    if (!data || !footprints) return null;
    const rank = new Map();
    for (const b of data.buildings) {
      const y = b.years[year];
      if (y) rank.set(b.id, y.pct[metric]);
    }
    // One shape per BIN. A building can be claimed by several properties —
    // the Chrysler Building files as "Chrysler Building" in 2024 and as
    // "405 Lexington Avenue" in 2022-23 — and drawing both stacks two
    // identical extrusions in the same space. That is 10,175 coincident
    // surfaces across the city: they z-fight, and whichever wins is arbitrary,
    // so a selected building could be hidden behind its own duplicate.
    //
    // Prefer the claimant that actually reported in the year being viewed;
    // failing that, keep the selected one; failing that, the first.
    const best = new Map();
    for (const f of footprints) {
      const hasYear = rank.has(f.id);
      const prev = best.get(f.bin);
      if (!prev) {
        best.set(f.bin, f);
        continue;
      }
      const prevHasYear = rank.has(prev.id);
      // The selected property always wins, even when a sibling claiming the same
      // BIN has data for this year and it does not. Otherwise selecting
      // "1585 Broadway - LL97 Copy" on 2023 draws the OTHER property's shape and
      // nothing highlights — the building you picked is invisible.
      if (f.id === selectedId) best.set(f.bin, f);
      else if (prev.id === selectedId) continue;
      else if (hasYear && !prevHasYear) best.set(f.bin, f);
    }
    // Swap in OSM's stacked parts where we have them. A part is a polygon
    // with its own base and top — deck.gl reads a third coordinate as the
    // base elevation, so the ring carries z and getElevation is the part's
    // own thickness. Ten of these stacked give the Empire State Building its
    // setbacks; the Chrysler Building has 79.
    //
    // Keyed by BIN, so the swap happens per BUILDING. Keyed by property it
    // took a campus's whole set of outlines away and put back only the parts
    // OSM happened to model — Independence Plaza lost six of its nine
    // buildings and kept three roof caps hanging at 110 m.
    const withParts = new Map((parts ?? []).map((p) => [p.bin, p.parts]));
    const out = [];
    for (const f of best.values()) {
      const color = colorFor(rank.get(f.id));
      const stack = withParts.get(f.bin);
      // Parts only replace the outline if they actually stand on the ground.
      // For 275 buildings OSM models a roof feature and nothing beneath it;
      // swapping there would delete the building and leave its cap in the air.
      const grounded = stack?.some((p) => p.b <= 0.5);
      if (grounded) {
        for (const part of stack) {
          out.push({
            id: f.id,
            bin: f.bin,
            ring: part.ring.map(([lon, lat]) => [lon, lat, part.b]),
            h: Math.max(1, part.h - part.b),
            color,
          });
        }
      } else {
        out.push({ ...f, color });
      }
    }
    return out;
  }, [data, footprints, parts, year, metric, selectedId]);

  const hoverShapes = useMemo(() => {
    if (!hover?.id || !shapes || hover.id === selectedId) return [];
    return shapes.filter((f) => f.id === hover.id);
  }, [hover, shapes, selectedId]);

  const onHover = useCallback((info) => {
    setHover(info?.object ? { id: info.object.id, x: info.x, y: info.y } : null);
  }, []);

  // Clear the grey-building tooltip whenever the pointer is over the UI.
  //
  // This has to be a document listener, not a map one. The legend is
  // pointer-events: none so the map still sees moves across it, but the
  // toolbar swallows them entirely — no map event fires, nothing clears the
  // tooltip, and it sits frozen at its last position on top of the metric
  // buttons. That is the state a screenshot caught it in.
  useEffect(() => {
    const clearOverUI = (e) => {
      const over = [".controls", ".hud", ".notice", ".panel"].some((sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return (
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom
        );
      });
      if (over) setContextHover(null);
    };
    document.addEventListener("mousemove", clearOverUI);
    return () => document.removeEventListener("mousemove", clearOverUI);
  }, []);

  // Flattened once: 1,419 buildings become ~2,200 polygons, and rebuilding
  // that on every render would undo the point of doing it at load.
  const tallPolys = useMemo(
    () => (tallContext ?? []).flatMap(contextPolys),
    [tallContext]
  );

  // The tall grey towers answer the cursor with the same line the basemap's
  // own buildings do. Without this a whole class of buildings — the biggest
  // ones on screen — would silently ignore the mouse.
  const onContextHover = useCallback((info) => {
    setContextHover(info?.object ? { x: info.x, y: info.y } : null);
  }, []);

  const onClick = useCallback((info) => {
    setNotice(null);
    setMiss(null);
    setSelectedId(info?.object ? info.object.id : null);
  }, []);

  useEffect(() => {
    if (!overlay.current || !shapes) return;
    if (BASEMAP_ONLY) {
      overlay.current.setProps({ layers: [] });
      return;
    }
    overlay.current.setProps({
      layers: [
        // Underneath everything: the tall buildings nobody files for. Drawn
        // in the basemap's own grey so they read as scenery, and not pickable
        // — there is no record behind them to open.
        new PolygonLayer({
          id: "tall-context",
          data: tallPolys,
          getPolygon: (d) => d.ring,
          getElevation: (d) => d.h,
          getFillColor: CONTEXT_FILL,
          extruded: true,
          material: false,
          // Pickable only so the cursor gets an answer; there is no record to
          // select, so onClick just clears whatever was selected.
          pickable: true,
          onHover: onContextHover,
          onClick,
        }),
        // The one tall context building a search landed on. Amber, matching
        // the notice that explains it — never the cyan of a real selection,
        // which would promise a record that can be opened.
        new PolygonLayer({
          id: "miss-highlight",
          data: miss?.shape ? contextPolys(miss.shape) : [],
          getPolygon: (d) => d.ring,
          getElevation: (d) => d.h,
          getFillColor: MISS,
          extruded: true,
          material: false,
          pickable: false,
        }),
        new PolygonLayer({
          id: "emissions",
          data: shapes,
          // Year and metric change colour only, so re-upload that one
          // attribute; selection needs it too, since the accessor reads it.
          updateTriggers: { getFillColor: [year, metric, selectedId] },
          getPolygon: (d) => d.ring,
          // Flat footprints stand 3 m clear of the basemap's own copy of the
          // same building, which would otherwise interpenetrate. Parts already
          // carry their true base and top and must not be nudged, or the stack
          // separates into floating slabs.
          getElevation: (d) => (d.ring[0].length > 2 ? d.h : (d.h ?? 10) + 3),
          getFillColor: (d) =>
            d.id === selectedId ? SELECTED : selectedId ? dim(d.color) : d.color,
          extruded: true,
          // Unlit: the ramp encodes magnitude in lightness, and directional
          // shading would corrupt the reading.
          material: false,
          pickable: true,
          // Deliberately not autoHighlight: it lights the picked OBJECT, which
          // for a part-modelled tower is a single slab rather than the
          // building. The hover layer below covers every part sharing the id.
          onHover,
          onClick,
        }),
        // Hovering wants the whole building, not the slab under the cursor.
        // A separate layer with just that building's shapes is far cheaper
        // than re-uploading colours for 40,000 polygons on every mouse move.
        new PolygonLayer({
          id: "hover",
          data: hoverShapes,
          getPolygon: (d) => d.ring,
          getElevation: (d) => (d.ring[0].length > 2 ? d.h : (d.h ?? 10) + 3),
          getFillColor: HOVER,
          extruded: true,
          material: false,
          pickable: false,
        }),
      ],
    });
  }, [
    overlayReady,
    shapes,
    hoverShapes,
    tallPolys,
    miss,
    year,
    metric,
    selectedId,
    onHover,
    onContextHover,
    onClick,
  ]);

  // A plain MapLibre marker rather than a deck.gl layer: it needs to sit on
  // top of every extrusion regardless of depth, which screen-space DOM does
  // for free and a 3D layer does not.
  const missMarker = useRef(null);
  useEffect(() => {
    missMarker.current?.remove();
    missMarker.current = null;
    if (!map.current || !miss || miss.shape) return;
    const el = document.createElement("div");
    el.className = "miss-pin";
    el.title = `${miss.label} — no Local Law 84 filing`;
    missMarker.current = new maplibregl.Marker({ element: el, anchor: "bottom" })
      .setLngLat(miss.lonlat)
      .addTo(map.current);
    return () => {
      missMarker.current?.remove();
      missMarker.current = null;
    };
  }, [miss]);

  const selected = selectedId && byId ? byId.get(selectedId) : null;

  // 691 properties have no outline: 222 list no BIN at all, and 469 list a BIN
  // that DOB's footprint file has no record for. Nothing highlights on the map
  // for those, so the panel has to say why rather than leave it a mystery.
  const drawnIds = useMemo(
    () => (footprints ? new Set(footprints.map((f) => f.id)) : null),
    [footprints]
  );
  const selectedHasShape = selected && drawnIds ? drawnIds.has(selected.id) : true;
  const hovered = hover && byId ? byId.get(hover.id) : null;

  const withData = useMemo(
    () => (data ? data.buildings.filter((b) => b.years[year]).length : 0),
    [data, year]
  );

  // The map canvas resizes when the panel docks, undocks, or is dragged.
  useEffect(() => {
    if (!map.current) return;
    const t = setTimeout(() => map.current?.resize(), 260);
    return () => clearTimeout(t);
  }, [selected]);

  // Dragging the panel's left edge. Pointer capture keeps the drag alive even
  // when the cursor crosses the map canvas, which would otherwise swallow it.
  const startDrag = useCallback((e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragging.current = true;
    document.body.classList.add("resizing");
  }, []);

  const onDrag = useCallback((e) => {
    if (!dragging.current) return;
    const next = Math.max(PANEL_MIN, Math.min(panelMax(), window.innerWidth - e.clientX));
    setPanelWidth(next);
    // Resize on the next frame rather than per event; MapLibre re-reads the
    // canvas size, and doing that on every pointermove stutters.
    requestAnimationFrame(() => map.current?.resize());
  }, []);

  const endDrag = useCallback((e) => {
    if (!dragging.current) return;
    dragging.current = false;
    document.body.classList.remove("resizing");
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setPanelWidth((w) => {
      localStorage.setItem("panelWidth", String(w));
      return w;
    });
    map.current?.resize();
  }, []);

  // Keyboard equivalent, so the handle is not mouse-only.
  const nudge = useCallback((e) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setPanelWidth((w) => {
      const next = Math.max(
        PANEL_MIN,
        Math.min(panelMax(), w + (e.key === "ArrowLeft" ? step : -step))
      );
      localStorage.setItem("panelWidth", String(next));
      requestAnimationFrame(() => map.current?.resize());
      return next;
    });
  }, []);

  // Keep the panel sane if the window shrinks under it.
  useEffect(() => {
    const onResize = () => {
      setPanelWidth((w) => Math.max(PANEL_MIN, Math.min(panelMax(), w)));
      map.current?.resize();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const m = METRICS[metric];
  const cuts = data?.meta?.breakpoints?.[`ghg_${m.key}`] ?? [];

  return (
    <div
      className={`stage ${selected ? "with-panel" : ""}`}
      style={
        selected
          ? {
              gridTemplateColumns: `minmax(0, 1fr) ${panelWidth}px`,
              // the resizer positions itself off this
              "--panel-w": `${panelWidth}px`,
            }
          : undefined
      }
    >
      <div className="map-wrap">
        <div ref={holder} className="map" />

        <div className="controls">
          <Segmented
            label="Metric"
            value={metric}
            onChange={setMetric}
            options={METRICS.map((x, i) => ({ value: i, label: x.label }))}
          />
          <Segmented
            label="Year"
            value={year}
            onChange={setYear}
            options={YEARS.map((y) => ({ value: y, label: y }))}
          />
          <SearchBox
            buildings={data?.buildings}
            names={placeNames}
            year={year}
            onPickBuilding={flyToBuilding}
            onPickBorough={flyToBorough}
          />
        </div>

        {adrift && (
          <button
            className="recentre"
            onClick={() => {
              map.current?.easeTo({ ...START, duration: 1200 });
              setAdrift(false);
            }}
          >
            ← Back to New York
          </button>
        )}

        {notice && (
          <div className="notice">
            {notice}
            <button
              onClick={() => {
                setNotice(null);
                setMiss(null);
              }}
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        )}

        <div className="hud" data-ready={shapes ? "yes" : "no"}>
          <div className="hud-title">{m.title}</div>
          <div className="hud-blurb">{m.blurb}</div>
          <div className="hud-note" data-status={error ? "error" : shapes ? "ready" : "loading"}>
            {error ?? (!shapes ? "loading…" : null)}
            {shapes && (
              <>
                <div className="row">
                  <span>reporting in {year}</span>
                  <code>{withData.toLocaleString()} buildings</code>
                </div>
                <div className="legend-strip">
                  {RAMP.map((c, i) => (
                    <i key={i} style={{ background: `rgb(${c.join(",")})` }} />
                  ))}
                </div>
                <div className="legend-scale">
                  <span>0</span>
                  {cuts.map((c) => (
                    <span key={c}>{c.toLocaleString()}</span>
                  ))}
                  <span>+</span>
                </div>
                {/* The unit explains itself on demand rather than holding three
                    permanent lines. Most people read this once, if ever, and the
                    colour scale above it is what the box is actually for.
                    Focusable so it is reachable without a pointer. */}
                <div className="legend-unit">
                  <button className="gloss-trigger" aria-describedby="unit-gloss">
                    {m.unit}
                  </button>
                  <span className="legend-gloss" id="unit-gloss" role="tooltip">
                    {m.key === "intensity"
                      ? "kilograms of CO₂-equivalent per square foot"
                      : "metric tons of CO₂-equivalent"}{" "}
                    — carbon dioxide, methane and nitrous oxide, combined into one
                    figure by how much each warms the planet.
                  </span>
                </div>
                {/* Parallel phrasing on purpose: "didn't report in 2022" against
                    "never reported" makes the difference between the two greys
                    legible without either term needing explaining. */}
                <div className="legend-nodata">
                  <i style={{ background: `rgb(${NO_DATA.slice(0, 3).join(",")})` }} />
                  didn&rsquo;t report in {year}
                </div>
                <div className="legend-nodata second">
                  <i style={{ background: `rgb(${CONTEXT_FILL.join(",")})` }} />
                  never reported
                </div>
              </>
            )}
          </div>
        </div>

        {hovered && (
          <div
            className="tip"
            style={{ left: hover.x + 14, top: hover.y + 14 }}
            aria-hidden="true"
          >
            <div className="tip-name">{displayName(hovered.name)}</div>
            <div className="tip-row">
              {hovered.years[year] ? (
                <>
                  <b>
                    {hovered.years[year].m[metric]?.toLocaleString() ?? "—"} {m.unit}
                  </b>
                  <span>{hovered.years[year].pct[metric]}th pct</span>
                </>
              ) : (
                <span className="tip-quiet">
                  Didn&rsquo;t report in {year} — filed for{" "}
                  {Object.keys(hovered.years).sort().join(" and ")}
                </span>
              )}
            </div>
          </div>
        )}

        {!hovered && contextHover && (
          <div
            className="tip tip-context"
            style={{ left: contextHover.x + 14, top: contextHover.y + 14 }}
            aria-hidden="true"
          >
            <div className="tip-row">
              {/* States the fact and stops. Naming the possible reasons —
                  under the size threshold, or simply didn't file — makes the
                  viewer weigh two explanations they cannot choose between. The
                  legend carries the general context about what the data covers. */}
              <span className="tip-quiet">No emissions data for this building</span>
            </div>
          </div>
        )}
      </div>

      {selected && (
        <div
          className="resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          aria-valuenow={panelWidth}
          aria-valuemin={PANEL_MIN}
          tabIndex={0}
          onPointerDown={startDrag}
          onPointerMove={onDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={nudge}
        />
      )}

      {selected && (
        <BuildingPanel
          building={selected}
          year={year}
          metric={metric}
          years={YEARS}
          hasShape={selectedHasShape}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
