"""
Stage 2 — clean the SQLite table and export the static files the app loads.

Writes two files, split by when the app needs them:

  buildings.json  everything required to draw and search the map — position,
                  identity, and the percentile each metric ranks at. Blocking:
                  nothing renders until it lands.
  details.json    the numbers only the detail panel shows — tonnages, ENERGY
                  STAR, EUI, fuel splits, the report date. Fetched after the
                  map is already on screen and merged into the records in
                  place, because a viewer cannot open a panel before there is
                  a map to click.

Keeping them together cost 6.00 MB on the critical path against 2.00 MB split,
and the panel's half is high-entropy per-building measurement that compresses
badly however it is arranged — the only way to stop paying for it up front is
not to ask for it up front.

Applies the filters worked out from the data:
  * drop child rows whose parent files separately in the same year
    (11.6% / 19.1% / 17.6% of the reported citywide total by year)
  * drop duplicate Property IDs (618 of them in CY2023 alone)
  * drop rows with no positive Total GHG value
  * drop rows with unusable coordinates
  * drop GFA under 1,000 sq ft — the GFA=1 entries produce
    intensities up to 918,000 kgCO2e/ft²

Then computes percentile ranks against the cleaned pool, so the panel
and the map colours rank against the same population.

    python pipeline/export.py
"""

import bisect
import json
import sqlite3
import statistics
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "pipeline" / "ll84.db"
OUT_DIR = ROOT / "web" / "public"

YEARS = [2022, 2023, 2024]
METRICS = ["ghg_total", "ghg_intensity", "ghg_direct", "ghg_indirect"]

# Quantile cuts (p20/p40/p60/p80/p95) per metric, pooled across all three
# years and then frozen. Fixed on purpose: per-year quantiles would re-normalise
# every year and hide the change the year switcher exists to show.
#
# Each metric needs its own scale — tonnage cuts applied to intensity, whose
# median is about 5 kgCO2e/ft2, would drop every building into the lowest band.
BREAKPOINTS = {
    "ghg_total":     [165, 256, 384, 695, 2250],
    "ghg_intensity": [3.59, 4.51, 5.40, 6.80, 10.33],
    "ghg_direct":    [65, 140, 214, 349, 872],
    "ghg_indirect":  [58, 93, 159, 353, 1405],
}

MIN_GFA = 1000
NYC_BOUNDS = (40.4, 41.0, -74.3, -73.6)  # lat_min, lat_max, lon_min, lon_max


def clean_rows(db):
    """One dict per (property, year) that survives every filter."""
    kept, dropped = [], {"child": 0, "duplicate": 0, "no_ghg": 0, "geo": 0, "gfa": 0}

    for year in YEARS:
        ids = {r[0] for r in db.execute(
            "SELECT property_id FROM disclosure WHERE calendar_year=?", (year,))}
        seen = set()
        cur = db.execute(
            "SELECT * FROM disclosure WHERE calendar_year=? ORDER BY property_id", (year,))
        cols = [d[0] for d in cur.description]
        for raw in cur:
            row = dict(zip(cols, raw))
            pid, parent = row["property_id"], row["parent_id"]

            if parent and parent != pid and parent in ids:
                dropped["child"] += 1
                continue
            if pid in seen:
                dropped["duplicate"] += 1
                continue
            if not row["ghg_total"] or row["ghg_total"] <= 0:
                dropped["no_ghg"] += 1
                continue
            lat, lon = row["latitude"], row["longitude"]
            if lat is None or lon is None or not (
                NYC_BOUNDS[0] < lat < NYC_BOUNDS[1] and NYC_BOUNDS[2] < lon < NYC_BOUNDS[3]
            ):
                dropped["geo"] += 1
                continue
            if not row["gfa"] or row["gfa"] < MIN_GFA:
                dropped["gfa"] += 1
                continue

            seen.add(pid)
            kept.append(row)

    return kept, dropped


def percentile(pool, value):
    """Share of buildings that year scoring strictly lower, 0-100."""
    if value is None or not pool:
        return None
    return round(100 * bisect.bisect_left(pool, value) / len(pool), 1)


def main():
    db = sqlite3.connect(DB_PATH)
    rows, dropped = clean_rows(db)

    # One sorted pool per (metric, year), so a building's rank is always
    # measured against the same cleaned population the map colours use.
    pools = {
        (m, y): sorted(r[m] for r in rows
                       if r["calendar_year"] == y and r[m] is not None and r[m] > 0)
        for m in METRICS for y in YEARS
    }

    # parent_name was dropped from the table; resolve it from the parent id
    names = {r["property_id"]: r["property_name"] for r in rows}

    buildings, details, stats = {}, {}, {}
    for year in YEARS:
        yearly = [r for r in rows if r["calendar_year"] == year]
        stats[year] = {
            "buildings": len(yearly),
            "total_ghg": round(sum(r["ghg_total"] for r in yearly)),
            "median_ghg": round(statistics.median(r["ghg_total"] for r in yearly), 1),
            "median_intensity": round(statistics.median(
                r["ghg_intensity"] for r in yearly if r["ghg_intensity"]), 2),
        }
        for r in yearly:
            b = buildings.setdefault(r["property_id"], {
                "id": r["property_id"],
                "ll": [round(r["longitude"], 5), round(r["latitude"], 5)],
                "bins": r["bins"].split(",") if r["bins"] else [],
                "name": r["property_name"],
                "address": r["address"],
                "zip": r["postal_code"],
                "borough": r["borough"],
                "type": r["property_type"],
                "built": r["year_built"],
                "years": {},
            })
            # latest year wins for fields that can change
            b["gfa"] = round(r["gfa"])
            b["parent"] = names.get(r["parent_id"])
            # pct is an array parallel to METRICS, because each metric ranks
            # on its own scale. It is the one year-level field the map itself
            # needs — it picks every polygon's colour — so it stays here while
            # the rest of the year record moves to details.json.
            b["years"][str(year)] = {
                "pct": [percentile(pools[(k, year)], r[k]) for k in METRICS],
            }

            d = details.setdefault(r["property_id"], {"id": r["property_id"], "years": {}})
            d["years"][str(year)] = {
                "m": [None if r[k] is None else round(r[k], 2) for k in METRICS],
                "star": r["energy_star"],
                "eui": r["site_eui"],
                "eui_med": r["national_median_eui"],
                "nat_med": r["national_median_ghg"],
                "elec": None if r["electricity_kwh"] is None else round(r["electricity_kwh"]),
                "gas": None if r["natural_gas_kbtu"] is None else round(r["natural_gas_kbtu"]),
                "est": bool(r["estimated_energy"]),
                "gen": r["report_generated"],
            }

    out = sorted(buildings.values(), key=lambda b: b["id"])
    all_three = sum(1 for b in out if len(b["years"]) == 3)

    payload = {
        "meta": {
            "generated": date.today().isoformat(),
            "source": "NYC LL84 disclosure, calendar years 2022-2024",
            "years": YEARS,
            "metrics": METRICS,
            "breakpoints": BREAKPOINTS,
            "breakpoint_note": "per metric, fixed across all years; do not re-quantile",
            "stats": stats,
            "buildings": len(out),
            "buildings_all_three_years": all_three,
        },
        "buildings": out,
    }

    # Uncompressed. A BIN -> property index used to ship alongside this, but
    # it is reconstructible from the `bins` arrays in ~20 ms, so the app builds
    # it on load rather than downloading 872 KB of derived data. Not gzipped
    # either: every real host compresses JSON in transit, and a committed .gz
    # just drifts out of sync with the file beside it.
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    raw = OUT_DIR / "buildings.json"
    raw.write_text(json.dumps(payload, separators=(",", ":")))

    deferred = OUT_DIR / "details.json"
    deferred.write_text(json.dumps(
        sorted(details.values(), key=lambda d: d["id"]), separators=(",", ":")))
    print(f"kept       {len(rows):,} property-years -> {len(out):,} distinct buildings")
    print(f"           {all_three:,} present in all three years")
    print("dropped   " + "  ".join(f"{k}={v:,}" for k, v in dropped.items()))
    bins = sum(len(b["bins"]) for b in out)
    print(f"           {bins:,} BINs across those buildings")
    print(f"wrote      {raw.relative_to(ROOT)}  {raw.stat().st_size / 1e6:.2f} MB  (blocking)")
    print(f"wrote      {deferred.relative_to(ROOT)}  "
          f"{deferred.stat().st_size / 1e6:.2f} MB  (deferred)")
    for y in YEARS:
        s = stats[y]
        print(f"  CY{y}  n={s['buildings']:,}  total={s['total_ghg']:,} t  "
              f"median={s['median_ghg']} t  median intensity={s['median_intensity']}")
    db.close()


if __name__ == "__main__":
    main()
