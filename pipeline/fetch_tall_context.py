"""
Stage 5 — the tall buildings that never file, so the skyline stops having holes.

CityMap caps the basemap's own extrusions at 30 m (CONTEXT_MAX_HEIGHT), so that
above that line nothing is ever drawn twice. The cost is that a building which
files nothing and stands over 30 m gets drawn by neither. That is not rare — 1,419 of NYC's 9,695 footprints at or
above 30 m have no Local Law 84 filing, 120 of them over 91 m. The clearest
case is the World Trade Center: 1, 3 and 4 WTC all sit on tax lot 1000580001,
Port Authority land, so none of them appears in the disclosure data and the
site renders as an empty block with a memorial pool in it.

This stage fetches exactly those buildings — the tall BINs stage 3 did NOT
claim — and ships them as grey scenery. They can never double-draw, because
being absent from footprints.json is the definition of what gets fetched here.

DOB gives a roof height and nothing else, so on its own every one of these is a
plain box. That is wrong in a way people notice: 1 WTC's roof is 429 m, but the
building most of us picture is 541 m, and the difference is the spire. So the
same OSM parts stage 4 borrows for filers are matched here too — 167 of these
buildings have them, including 55 of the 121 over 91 m.

Resumable: pages are cached under pipeline/cache/.

    python pipeline/fetch_tall_context.py
"""

import json
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from rings import pack

# Stage 4 already knows how to read Overpass geometry and test containment;
# duplicating that here would mean two matchers to keep honest.
from fetch_building_parts import fetch_parts, height_of, inside
from fetch_building_parts import ring_of as osm_ring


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
CACHE = ROOT / "pipeline" / "cache"
OUT = ROOT / "web" / "public" / "context.json"

RESOURCE = "https://data.cityofnewyork.us/resource/5zhs-2jue.json"
# Matches CONTEXT_MAX_HEIGHT in CityMap.jsx: below this the basemap still draws
# its own, so anything shorter would be the duplicate we are trying to avoid.
# DOB publishes roof height in feet.
MIN_HEIGHT_FT = 98            # 29.9 m
PAGE = 2000
PAUSE = 0.35
RETRIES = 4
COORD_DP = 6


def fetch_page(offset, attempt=1):
    query = urllib.parse.urlencode({
        "$select": "bin,the_geom,height_roof",
        "$where": f"height_roof >= {MIN_HEIGHT_FT}",
        "$order": "bin",          # a stable order, or paging can repeat rows
        "$limit": PAGE,
        "$offset": offset,
    })
    try:
        req = urllib.request.Request(
            f"{RESOURCE}?{query}", headers={"User-Agent": "nyc-emissions-map/1.0"}
        )
        with urllib.request.urlopen(req, timeout=120, context=SSL) as resp:
            return json.loads(resp.read())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        if attempt > RETRIES:
            sys.exit(f"gave up fetching offset {offset}: {exc}")
        wait = 2 ** attempt
        print(f"    retry {attempt}/{RETRIES} in {wait}s ({exc})")
        time.sleep(wait)
        return fetch_page(offset, attempt + 1)


def ring_of(geom):
    """Outer ring of the first polygon. Holes dropped, as in stage 3."""
    if not geom or geom.get("type") not in ("MultiPolygon", "Polygon"):
        return None
    coords = geom["coordinates"]
    ring = coords[0][0] if geom["type"] == "MultiPolygon" else coords[0]
    if not ring or len(ring) < 4:
        return None
    return [[round(x, COORD_DP), round(y, COORD_DP)] for x, y in ring]


def attach_parts(records):
    """Give each building OSM's stacked slabs where they exist.

    Matched on geometry, not identity: OSM knows shapes, DOB knows BINs, and
    nothing joins the two. A part belongs to the box whose outline contains its
    centroid — good enough here, since these boxes are far apart compared with
    the size of a part.
    """
    raw = fetch_parts()
    ways = [w for w in raw.get("elements", []) if w.get("type") == "way"]

    CELL = 0.002  # ~200 m
    grid = {}
    for i, rec in enumerate(records):
        xs = [p[0] for p in rec["ring"]]
        ys = [p[1] for p in rec["ring"]]
        for gx in range(int(min(xs) / CELL), int(max(xs) / CELL) + 1):
            for gy in range(int(min(ys) / CELL), int(max(ys) / CELL) + 1):
                grid.setdefault((gx, gy), []).append(i)

    matched = 0
    for w in ways:
        ring = osm_ring(w)
        if not ring:
            continue
        base, top = height_of(w.get("tags", {}))
        if not top or top <= base:
            continue
        cx = sum(p[0] for p in ring) / len(ring)
        cy = sum(p[1] for p in ring) / len(ring)
        for i in grid.get((int(cx / CELL), int(cy / CELL)), []):
            if inside((cx, cy), records[i]["ring"]):
                records[i].setdefault("parts", []).append(
                    {"ring": ring, "b": round(base, 1), "h": round(top, 1)}
                )
                matched += 1
                break

    with_parts = [r for r in records if r.get("parts")]
    print()
    print(f"parts     {matched:,} OSM slabs onto {len(with_parts):,} of {len(records):,} buildings")
    if with_parts:
        tallest = max(with_parts, key=lambda r: max(p["h"] for p in r["parts"]))
        print(f"          tallest: box {tallest['h']} m -> "
              f"{max(p['h'] for p in tallest['parts'])} m over {len(tallest['parts'])} parts")


def main():
    if not FOOTPRINTS.exists():
        sys.exit("run pipeline/fetch_footprints.py first")

    drawn = {f["bin"] for f in json.loads(FOOTPRINTS.read_text())}
    print(f"{len(drawn):,} BINs already drawn from the disclosure data")

    CACHE.mkdir(parents=True, exist_ok=True)
    rows, offset, page = [], 0, 1
    while True:
        blob = CACHE / f"tall_{page:03d}.json"
        if blob.exists():
            batch = json.loads(blob.read_text())
        else:
            batch = fetch_page(offset)
            blob.write_text(json.dumps(batch))
            time.sleep(PAUSE)
        rows += batch
        print(f"  page {page}: {len(batch):,} rows (running total {len(rows):,})")
        if len(batch) < PAGE:
            break
        offset += PAGE
        page += 1

    out, skipped = [], {"already_drawn": 0, "no_geom": 0, "no_height": 0, "duplicate": 0}
    seen = set()
    for r in rows:
        bin_id = str(r.get("bin") or "")
        if bin_id in drawn:
            skipped["already_drawn"] += 1
            continue
        if bin_id in seen:
            skipped["duplicate"] += 1
            continue
        try:
            metres = round(float(r["height_roof"]) * 0.3048, 1)
        except (KeyError, TypeError, ValueError):
            skipped["no_height"] += 1
            continue
        ring = ring_of(r.get("the_geom"))
        if not ring:
            skipped["no_geom"] += 1
            continue
        seen.add(bin_id)
        # No property id and no emissions — these are scenery, not records. The
        # web layer relies on that: nothing here is clickable or searchable.
        out.append({"h": metres, "ring": ring})

    attach_parts(out)
    out.sort(key=lambda r: -r["h"])
    # Rings go out delta-encoded; see pipeline/rings.py for why, and
    # web/src/rings.js for the decoder that must stay in step.
    OUT.write_text(json.dumps(pack(out), separators=(",", ":")))

    heights = sorted(r["h"] for r in out)
    print()
    print(f"fetched   {len(rows):,} footprints at or above {MIN_HEIGHT_FT} ft "
          f"({MIN_HEIGHT_FT * 0.3048:.0f} m)")
    print("skipped  " + "  ".join(f"{k}={v:,}" for k, v in skipped.items()))
    print(f"kept      {len(out):,} tall buildings that file nothing")
    if heights:
        print(f"heights   median {heights[len(heights) // 2]} m   max {heights[-1]} m   "
              f"{sum(1 for h in heights if h >= 91):,} over 91 m")
    print(f"wrote     {OUT.relative_to(ROOT)}  {OUT.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
