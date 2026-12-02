"""
Stage 4 — borrow OpenStreetMap's setback geometry for the buildings that have it.

The city's footprint file gives one outline and one roof height per building, so
every tower extrudes to a plain box. OSM models the interesting ones as stacked
`building:part` polygons — the Empire State Building is ten of them, from a wide
base at 0-75 m up to a spire at 330-443 m — which together produce the real
silhouette.

The catch is identity: OSM knows shapes, the city file knows which building is
which. So the join happens HERE, once, against OSM's own stable way ids —
never at render time against vector-tile features, whose ids change between
zoom levels. (That was the failure mode of an earlier attempt: highlights
jumped to different buildings as you zoomed.)

Only buildings that actually have parts are emitted. Everything else keeps the
flat footprint from stage 3.

Parts are keyed by BIN — by BUILDING — not by the property that filed for it.
Keying by property was wrong in a way that only showed up on campuses: the web
layer swaps a property's footprints for its parts, so a property with nine
buildings and parts for one of them lost the other eight. Independence Plaza
drew a single tower plus three roof caps hanging in mid-air, its other six
buildings gone. Keyed by BIN, a building with parts uses them and a building
without keeps its box.

    python pipeline/fetch_building_parts.py
"""

import json
import math
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from rings import pack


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
CACHE = ROOT / "pipeline" / "cache" / "osm_parts.json"
OUT = ROOT / "web" / "public" / "parts.json"

OVERPASS = "https://overpass-api.de/api/interpreter"
# NYC, a little wider than the data's own extent
BBOX = (40.49, -74.26, 40.92, -73.70)
COORD_DP = 6
RETRIES = 3

# A part has to sit meaningfully inside a footprint to count as belonging to it.
# Parts are usually drawn tight to the parent, but neighbours in dense blocks
# can clip each other's outlines.
MIN_OVERLAP = 0.55


def fetch_parts():
    """Every building:part in NYC, with geometry. ~22k ways, one big request."""
    if CACHE.exists():
        print(f"using cached {CACHE.relative_to(ROOT)}")
        return json.loads(CACHE.read_text())

    s, w, n, e = BBOX
    query = (
        f"[out:json][timeout:600];"
        f'way["building:part"]({s},{w},{n},{e});'
        f"out geom;"
    )
    print("asking Overpass for every building:part in NYC — this takes a few minutes")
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


def ring_of(way):
    """[[lon, lat], ...] for an Overpass way returned with `out geom`."""
    g = way.get("geometry")
    if not g or len(g) < 4:
        return None
    return [[round(p["lon"], COORD_DP), round(p["lat"], COORD_DP)] for p in g]


def bbox(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def centroid(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return sum(xs) / len(xs), sum(ys) / len(ys)


def inside(pt, ring):
    """Ray casting. Rings here are small and simple; no need for a library."""
    x, y = pt
    hit = False
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        if (y1 > y) != (y2 > y):
            xx = x1 + (y - y1) / (y2 - y1) * (x2 - x1)
            if x < xx:
                hit = not hit
    return hit


def height_of(tags):
    """OSM heights are strings and sometimes carry units."""
    def num(key):
        v = tags.get(key)
        if v is None:
            return None
        v = str(v).strip().replace("m", "").strip()
        try:
            return float(v)
        except ValueError:
            return None

    top = num("height")
    if top is None:
        levels = num("building:levels")
        top = levels * 3.2 if levels else None
    return num("min_height") or 0.0, top


def main():
    if not FOOTPRINTS.exists():
        sys.exit("run pipeline/fetch_footprints.py first")

    footprints = json.loads(FOOTPRINTS.read_text())
    raw = fetch_parts()
    ways = [w for w in raw.get("elements", []) if w.get("type") == "way"]
    print(f"OSM building parts fetched: {len(ways):,}")

    # Grid index over footprints so each part only tests nearby candidates.
    CELL = 0.002  # ~200 m
    grid = {}
    for f in footprints:
        x0, y0, x1, y1 = bbox(f["ring"])
        for gx in range(int(x0 / CELL), int(x1 / CELL) + 1):
            for gy in range(int(y0 / CELL), int(y1 / CELL) + 1):
                grid.setdefault((gx, gy), []).append(f)

    owned, skipped = {}, {"no_geom": 0, "no_height": 0, "no_parent": 0}
    for w in ways:
        ring = ring_of(w)
        if not ring:
            skipped["no_geom"] += 1
            continue
        base, top = height_of(w.get("tags", {}))
        if not top or top <= base:
            skipped["no_height"] += 1
            continue

        cx, cy = centroid(ring)
        candidates = grid.get((int(cx / CELL), int(cy / CELL)), [])
        parent = None
        for f in candidates:
            # A part belongs to the footprint containing it. Test the part's
            # centroid plus a few of its own corners, so an L-shaped part whose
            # centroid falls outside itself still matches.
            probes = [(cx, cy)] + [tuple(p) for p in ring[:: max(1, len(ring) // 4)]]
            hits = sum(1 for p in probes if inside(p, f["ring"]))
            if hits / len(probes) >= MIN_OVERLAP:
                parent = f
                break
        if not parent:
            skipped["no_parent"] += 1
            continue

        owned.setdefault(parent["bin"], []).append(
            {"ring": ring, "b": round(base, 1), "h": round(top, 1)}
        )

    out = [{"bin": b, "parts": parts} for b, parts in sorted(owned.items())]
    # Rings go out delta-encoded; see pipeline/rings.py for why, and
    # web/src/rings.js for the decoder that must stay in step.
    OUT.write_text(json.dumps(pack(out), separators=(",", ":")))

    total_parts = sum(len(p["parts"]) for p in out)
    print()
    print(f"matched   {total_parts:,} parts onto {len(out):,} buildings")
    print("skipped  " + "  ".join(f"{k}={v:,}" for k, v in skipped.items()))
    if out:
        biggest = max(out, key=lambda p: len(p["parts"]))
        print(f"most parts on one building: {len(biggest['parts'])} (BIN {biggest['bin']})")
        grounded = sum(1 for p in out if any(q["b"] == 0 for q in p["parts"]))
        print(f"buildings whose parts reach the ground: {grounded:,} of {len(out):,}")
    print(f"wrote     {OUT.relative_to(ROOT)}  {OUT.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
