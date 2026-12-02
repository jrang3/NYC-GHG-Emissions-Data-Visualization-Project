"""
Stage 3 — fetch real building outlines from NYC Open Data, keyed by BIN.

buildings.json gives each property a centroid and a list of BINs. A centroid
can only ever be a dot; to draw a building you need its outline. NYC's DOB
publishes exactly that in dataset 5zhs-2jue, keyed by the same BIN the
disclosure data already carries — so the join is a lookup, not a spatial guess,
and a building's identity never changes with the camera.

Resumable: every batch is cached under pipeline/cache/, so re-running only
fetches what is missing. Safe to interrupt and restart.

    python pipeline/fetch_footprints.py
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


def ssl_context():
    """python.org builds on macOS ship without a usable CA bundle, so an
    ordinary HTTPS request dies with CERTIFICATE_VERIFY_FAILED. Point at
    certifi when it is installed rather than turning verification off."""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


SSL = ssl_context()

ROOT = Path(__file__).resolve().parent.parent
BUILDINGS = ROOT / "web" / "public" / "buildings.json"
CACHE = ROOT / "pipeline" / "cache"
OUT = ROOT / "web" / "public" / "footprints.json"

RESOURCE = "https://data.cityofnewyork.us/resource/5zhs-2jue.json"
BATCH = 180           # BINs per request; the whole `in(...)` clause rides in the URL
PAUSE = 0.35          # be polite to a free, unauthenticated endpoint
RETRIES = 4
COORD_DP = 6          # ~0.1 m; more precision than this is noise in the source


def load_claims():
    """Every (BIN, property) pair a cleaned property lays claim to.

    A BIN can be claimed by more than one property — campuses and complexes
    share buildings, and 7,346 of them do. An earlier version kept only the
    first claim per BIN, which silently left 21% of properties with no geometry
    at all. Emitting one record per pair instead means the same building may be
    drawn twice, which is honest: both properties really do report emissions
    for it.
    """
    data = json.loads(BUILDINGS.read_text())
    claims = []
    for b in data["buildings"]:
        for bin_id in b["bins"]:
            claims.append((bin_id, b["id"]))
    return claims


def fetch_batch(bins, attempt=1):
    clause = ",".join(f"'{b}'" for b in bins)
    query = urllib.parse.urlencode({
        "$select": "bin,the_geom,height_roof,ground_elevation,construction_year",
        "$where": f"bin in({clause})",
        "$limit": len(bins) * 3,      # a BIN can appear more than once
    })
    try:
        with urllib.request.urlopen(f"{RESOURCE}?{query}", timeout=90, context=SSL) as resp:
            return json.loads(resp.read())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        if attempt > RETRIES:
            print(f"    giving up on this batch: {exc}")
            return []
        wait = 2 ** attempt
        print(f"    retry {attempt}/{RETRIES} in {wait}s ({exc})")
        time.sleep(wait)
        return fetch_batch(bins, attempt + 1)


def ring_of(geom):
    """The outer ring of the first polygon, rounded. Holes are dropped —
    nothing downstream renders courtyards, and they double the payload."""
    if not geom or geom.get("type") not in ("MultiPolygon", "Polygon"):
        return None
    coords = geom["coordinates"]
    ring = coords[0][0] if geom["type"] == "MultiPolygon" else coords[0]
    if not ring or len(ring) < 4:
        return None
    return [[round(x, COORD_DP), round(y, COORD_DP)] for x, y in ring]


def main():
    if not BUILDINGS.exists():
        sys.exit("run pipeline/export.py first — buildings.json is missing")

    claims = load_claims()
    all_bins = sorted({bin_id for bin_id, _ in claims})
    CACHE.mkdir(parents=True, exist_ok=True)
    batches = [all_bins[i:i + BATCH] for i in range(0, len(all_bins), BATCH)]
    print(f"{len(all_bins):,} distinct BINs -> {len(batches)} requests of {BATCH}")

    records, fetched, cached = {}, 0, 0
    for i, batch in enumerate(batches, 1):
        blob = CACHE / f"fp_{i:04d}.json"
        if blob.exists():
            rows = json.loads(blob.read_text())
            cached += 1
        else:
            rows = fetch_batch(batch)
            blob.write_text(json.dumps(rows))
            fetched += 1
            time.sleep(PAUSE)
        for r in rows:
            records[str(r["bin"])] = r
        if i % 25 == 0 or i == len(batches):
            print(f"  {i}/{len(batches)}  matched {len(records):,} BINs "
                  f"({fetched} fetched, {cached} from cache)")

    out, skipped = [], {"no_geom": 0, "no_height": 0}
    for bin_id, prop_id in claims:
        r = records.get(bin_id)
        if not r:
            continue
        ring = ring_of(r.get("the_geom"))
        if not ring:
            skipped["no_geom"] += 1
            continue
        try:
            # DOB publishes roof height in FEET (shape_area, confusingly, is in
            # square metres). MapLibre and deck.gl extrude in metres.
            metres = round(float(r["height_roof"]) * 0.3048, 1)
        except (KeyError, TypeError, ValueError):
            skipped["no_height"] += 1
            metres = None
        out.append({
            "bin": bin_id,
            "id": prop_id,
            "h": metres,
            "ring": ring,
        })

    # Rings go out delta-encoded; see pipeline/rings.py for why, and
    # web/src/rings.js for the decoder that must stay in step.
    OUT.write_text(json.dumps(pack(out), separators=(",", ":")))
    matched = len(out)
    props = len({r["id"] for r in out})
    heights = [r["h"] for r in out if r["h"]]
    print()
    print(f"claims    {len(claims):,} (BIN, property) pairs over {len(all_bins):,} distinct BINs")
    print(f"drew      {matched:,} shapes covering {props:,} properties")
    print("skipped  " + "  ".join(f"{k}={v:,}" for k, v in skipped.items()))
    if heights:
        heights.sort()
        print(f"heights   median {heights[len(heights) // 2]} m   "
              f"max {heights[-1]} m")
    print(f"corners   {sum(len(r['ring']) for r in out):,} total, "
          f"{sum(len(r['ring']) for r in out) / matched:.1f} per building")
    print(f"wrote     {OUT.relative_to(ROOT)}  {OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
