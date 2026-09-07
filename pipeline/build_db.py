"""
Stage 1 — load the LL84 CSV into SQLite, keeping only the columns the app needs.

Reads the raw 317 MB disclosure CSV and writes ll84.db, one row per
(property, calendar year). No cleaning happens here beyond type coercion;
the filtering lives in export.py so you can inspect what gets dropped.

    python pipeline/build_db.py
"""

import csv
import re
import sqlite3
import sys
from pathlib import Path

csv.field_size_limit(10**9)

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "pipeline" / "ll84.db"


def find_source():
    """The newest disclosure CSV in the project root.

    Refuses to guess silently: if several downloads are sitting side by side
    they may be different vintages, and picking one at random would quietly
    change every number downstream.
    """
    found = sorted(ROOT.glob("NYC_Building_Energy_and_Water_Data_Disclosure*.csv"))
    if not found:
        sys.exit("no disclosure CSV found in the project root")
    if len(found) > 1:
        print(f"note: {len(found)} disclosure CSVs present, using the newest:")
        for p in found:
            print(f"   {'->' if p is found[-1] else '  '} {p.name}")
    return found[-1]


CSV_PATH = find_source()

# app field -> exact CSV header
COLUMNS = {
    # identity
    "property_id": "Property ID",
    "property_name": "Property Name",
    "parent_id": "Parent Property ID",
    "address": "Address 1",
    "postal_code": "Postal Code",
    "borough": "Borough",
    # geography
    "latitude": "Latitude",
    "longitude": "Longitude",
    "nta": "Neighborhood Tabulation Area (NTA) (2020)",
    # characteristics
    "property_type": "Primary Property Type - Self Selected",
    "year_built": "Year Built",
    "num_buildings": "Number of Buildings",
    "gfa": "Property GFA - Self-Reported (ft²)",
    # the four metrics with full 2022-2024 coverage
    "ghg_total": "Total (Location-Based) GHG Emissions (Metric Tons CO2e)",
    "ghg_intensity": "Total (Location-Based) GHG Emissions Intensity (kgCO2e/ft²)",
    "ghg_direct": "Direct GHG Emissions (Metric Tons CO2e)",
    "ghg_indirect": "Indirect (Location-Based) GHG Emissions (Metric Tons CO2e)",
    # benchmarks
    "national_median_ghg": "National Median Total (Location-Based) GHG Emissions (Metric Tons CO2e)",
    "energy_star": "ENERGY STAR Score",
    "site_eui": "Site EUI (kBtu/ft²)",
    "national_median_eui": "National Median Site EUI (kBtu/ft²)",
    # energy inputs  (kBtu for gas: the therms column is empty for CY2022)
    "electricity_kwh": "Electricity Use - Grid Purchase (kWh)",
    "natural_gas_kbtu": "Natural Gas Use (kBtu)",
    # data quality
    "estimated_energy": "Estimated Values - Energy",
    # provenance
    "report_generated": "Report Generation Date",
    "year_ending": "Year Ending",
}

# read from the CSV but not stored: only its parsed form (`bins`) is kept
BIN_SOURCE = "NYC Building Identification Number (BIN)"

REAL_FIELDS = {
    "latitude", "longitude", "gfa", "ghg_total", "ghg_intensity", "ghg_direct",
    "ghg_indirect", "national_median_ghg", "site_eui", "national_median_eui",
    "electricity_kwh", "natural_gas_kbtu",
}
INT_FIELDS = {"calendar_year", "year_built", "num_buildings", "energy_star"}
# stored as 0/1 — must get INTEGER affinity, or SQLite keeps it as the
# string '0' and every truthiness test downstream reads True
BOOL_FIELDS = {"estimated_energy"}
MISSING = {"", "Not Available", "Not Applicable", "Not Applicable: Standalone Property"}


def num(raw):
    """CSV numbers carry thousands separators and text sentinels."""
    raw = raw.replace(",", "").strip()
    if raw in MISSING:
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def text(raw):
    raw = raw.strip()
    return None if raw in MISSING else raw


def normalise_bool(raw):
    """Default Values is TRUE/FALSE in CY2022 but Yes/No in CY2023-24."""
    v = raw.strip().lower()
    if v in ("yes", "true"):
        return 1
    if v in ("no", "false"):
        return 0
    return None


def main():
    if DB_PATH.exists():
        DB_PATH.unlink()
    db = sqlite3.connect(DB_PATH)

    fields = ["calendar_year"] + list(COLUMNS) + ["bins"]
    coldefs = []
    for f in fields:
        kind = ("REAL" if f in REAL_FIELDS
                else "INTEGER" if f in INT_FIELDS | BOOL_FIELDS else "TEXT")
        coldefs.append(f"{f} {kind}")
    db.execute(f"CREATE TABLE disclosure ({', '.join(coldefs)})")

    with CSV_PATH.open(newline="", encoding="utf-8-sig") as fh:
        reader = csv.reader(fh)
        header = next(reader)
        try:
            idx = {name: header.index(src) for name, src in COLUMNS.items()}
        except ValueError as exc:
            sys.exit(f"column missing from CSV: {exc}")
        year_col = header.index("Calendar Year")
        bin_col = header.index(BIN_SOURCE)

        rows, total = [], 0
        insert = f"INSERT INTO disclosure VALUES ({','.join('?' * len(fields))})"
        for row in reader:
            total += 1
            rec = [int(row[year_col])]
            for name in COLUMNS:
                raw = row[idx[name]]
                if name in REAL_FIELDS:
                    rec.append(num(raw))
                elif name in INT_FIELDS:
                    v = num(raw)
                    rec.append(int(v) if v is not None else None)
                elif name in BOOL_FIELDS:
                    rec.append(normalise_bool(raw))
                else:
                    rec.append(text(raw))
            # a property can name several buildings, semicolon separated
            rec.append(",".join(re.findall(r"\d{7}", row[bin_col])) or None)
            rows.append(rec)
            if len(rows) >= 20000:
                db.executemany(insert, rows)
                rows.clear()
        if rows:
            db.executemany(insert, rows)

    db.execute("CREATE INDEX idx_prop_year ON disclosure(property_id, calendar_year)")
    db.execute("CREATE INDEX idx_year ON disclosure(calendar_year)")
    db.execute("CREATE INDEX idx_parent ON disclosure(parent_id, calendar_year)")
    db.commit()

    print(f"read      {total:,} CSV rows")
    for year, n in db.execute(
        "SELECT calendar_year, count(*) FROM disclosure GROUP BY calendar_year ORDER BY 1"
    ):
        print(f"  CY{year}  {n:,}")
    print(f"wrote     {DB_PATH.relative_to(ROOT)}  "
          f"({DB_PATH.stat().st_size / 1e6:.1f} MB, {len(COLUMNS) + 2} columns)")
    db.close()


if __name__ == "__main__":
    main()
