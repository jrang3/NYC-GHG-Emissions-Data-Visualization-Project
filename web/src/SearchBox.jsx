import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { displayName } from "./names";

const BOROUGHS = ["MANHATTAN", "BROOKLYN", "QUEENS", "BRONX", "STATEN IS"];
const PRETTY = {
  MANHATTAN: "Manhattan",
  BROOKLYN: "Brooklyn",
  QUEENS: "Queens",
  BRONX: "The Bronx",
  "STATEN IS": "Staten Island",
};
// what people type vs what the data calls it
const ALIASES = {
  "staten island": "STATEN IS",
  "the bronx": "BRONX",
  nyc: null,
};

// /autocomplete rather than /search. Both resolve a well-formed address
// identically, but /search always answers with SOMETHING: "1 Cetnral Park
// West" came back as 1 Prospect Park West, and "The Brooklyn Tower" as the
// Freedom Tower, with no signal that either was a guess — the `confidence`
// field reads 0.8 on every result, correct or not. /autocomplete returns
// nothing instead, and it also picks the right borough for
// "1 Bay Street, Staten Island", which /search puts in the Bronx.
const GEOCODER = "https://geosearch.planninglabs.nyc/v2/autocomplete";

// 1000000, 2000000 … 5000000 are DOB's per-borough placeholders, used when a
// real BIN is unknown. Hundreds of our buildings carry one, so matching on them
// resolves an address to an arbitrary unrelated building: "2 Broadway" came
// back as 613 Beach 9th Street in Far Rockaway, and "2415 Jerome Ave" as a
// building on Paul Avenue.
const PLACEHOLDER_BIN = /^[1-5]0{6}$/;
const MAX_RESULTS = 8;

export default function SearchBox({
  buildings,
  names,
  year,
  onPickBuilding,
  onPickBorough,
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [remote, setRemote] = useState(null);
  const [busy, setBusy] = useState(false);
  // The NYC geocoder is a free public service and does go down. Distinguish
  // 'no such address' from 'could not ask', so the UI never claims the former
  // when it means the latter.
  const [lookupFailed, setLookupFailed] = useState(false);
  const box = useRef(null);
  const timer = useRef(null);

  // Lowercased once. 34k rows is small enough to scan per keystroke, but not
  // small enough to lowercase per keystroke.
  const index = useMemo(() => {
    if (!buildings) return [];
    return buildings.map((b) => ({
      b,
      addr: (b.address ?? "").toLowerCase(),
      nm: (b.name ?? "").toLowerCase(),
      shown: displayName(b.name).toLowerCase(),
    }));
  }, [buildings]);

  // Every BIN we hold, so a geocoded address can be recognised as one of our
  // own buildings. NYC's geocoder answers with a BIN, and that is a far better
  // way to tell "we have this building" than comparing the text: searching
  // "1 CEN PARK WEST" matched nothing by name, so 1 Central Park West — which
  // is in the data, with emissions — was being treated as a building that
  // doesn't file and given a pin.
  const byBin = useMemo(() => {
    const m = new Map();
    for (const b of buildings ?? [])
      for (const bin of b.bins ?? []) {
        const k = String(bin);
        if (PLACEHOLDER_BIN.test(k)) continue;
        if (!m.has(k)) m.set(k, b);
      }
    return m;
  }, [buildings]);

  // OpenStreetMap's building names, lowercased once. LL84 only names buildings
  // that file, so without this "The Brooklyn Tower" has nothing to match and
  // falls through to the address geocoder.
  const nameIndex = useMemo(
    () => (names ?? []).map((r) => ({ r, k: r.n.toLowerCase() })),
    [names]
  );

  // Counted for the year on screen, so the five boroughs add up to the figure
  // the legend shows, and so the number describes what is actually coloured.
  //
  // The label matters more than the count. "Manhattan — 9,878 buildings" reads
  // as the number of buildings in Manhattan, which is 45,194; for Queens the
  // same phrasing would be out by a factor of a hundred, and it would make
  // Manhattan look like the largest borough when by building count it is the
  // smallest. "reporting in 2024" is the legend's own wording and makes it
  // plain this is a subset.
  const boroughCounts = useMemo(() => {
    const c = new Map();
    for (const b of buildings ?? [])
      if (b.years[year]) c.set(b.borough, (c.get(b.borough) ?? 0) + 1);
    return c;
  }, [buildings, year]);

  const local = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (term.length < 2) return { boroughs: [], starts: [], rest: [] };

    const alias = ALIASES[term];
    const boroughs = BOROUGHS.filter(
      (b) =>
        b === alias ||
        PRETTY[b].toLowerCase().startsWith(term) ||
        b.toLowerCase().startsWith(term)
    );

    // Rank address-prefix matches first — typing "58-01" should find the real
    // building, not one whose name happens to contain those characters. Each
    // hit also records WHICH field matched, so the result can lead with the
    // text the person actually typed: searching "empire state" and being shown
    // "350 Fifth Avenue" gives no clue why it matched.
    const starts = [];
    const rest = [];
    for (const row of index) {
      if (row.addr.startsWith(term)) starts.push({ b: row.b, via: "address" });
      else if (row.nm.includes(term) || row.shown.includes(term))
        rest.push({ b: row.b, via: "name" });
      else if (row.addr.includes(term)) rest.push({ b: row.b, via: "address" });
      if (starts.length >= MAX_RESULTS) break;
    }
    // Kept apart rather than concatenated: an exact address from NYC's
    // geocoder belongs above a building that merely contains the typed text,
    // and below one whose address actually starts with it.
    return { boroughs, starts, rest: rest.slice(0, MAX_RESULTS) };
  }, [q, index]);

  // Named buildings from OSM. A name that sits on a property we hold resolves
  // to that property, so it opens a panel; anything else carries a coordinate
  // and is treated like a geocoded address.
  const named = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (term.length < 3) return { starts: [], rest: [] };
    const byId = new Map((buildings ?? []).map((b) => [b.id, b]));
    const starts = [];
    const rest = [];
    for (const { r, k } of nameIndex) {
      const hit = k.startsWith(term) ? starts : k.includes(term) ? rest : null;
      if (!hit) continue;
      hit.push(r.id ? { b: byId.get(r.id), label: r.n } : { place: r });
      if (starts.length >= MAX_RESULTS) break;
    }
    return {
      starts: starts.filter((h) => h.place || h.b),
      rest: rest.filter((h) => h.place || h.b).slice(0, 4),
    };
  }, [q, nameIndex, buildings]);

  // Ask NYC's geocoder alongside the local search, not only when the local
  // search comes up empty.
  //
  // Gating it on "no local results" made real addresses unreachable: "9 DeKalb
  // Ave" contains "dekalb ave", so it matched 627 and 1209 Dekalb Avenue, the
  // lookup never ran, and the building the person asked for could not be found
  // at all. Typing "9 DeKalb Ave, Brooklyn" worked, because that matched
  // nothing locally — which nobody would ever guess.
  //
  // The cost is a request on most searches instead of a few. The debounce
  // still means one request per pause in typing, not one per keystroke.
  useEffect(() => {
    clearTimeout(timer.current);
    setRemote(null);
    setLookupFailed(false);
    const term = q.trim();
    if (term.length < 4) {
      setBusy(false);
      return;
    }
    setBusy(true);
    timer.current = setTimeout(async () => {
      try {
        const url = `${GEOCODER}?text=${encodeURIComponent(term)}&size=3`;
        const r = await fetch(url);
        if (!r.ok) throw new Error(String(r.status));
        const res = await r.json();
        setRemote(
          (res.features ?? []).map((f) => ({
            label: f.properties?.label ?? term,
            bin: f.properties?.addendum?.pad?.bin ?? null,
            lonlat: f.geometry?.coordinates,
          }))
        );
      } catch {
        setLookupFailed(true);
        setRemote([]);
      } finally {
        setBusy(false);
      }
    }, 320); // debounce: fire on pause, not per keystroke
    return () => clearTimeout(timer.current);
  }, [q]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();

    // Sort the geocoder's answers into ones we hold a record for and ones we
    // don't. A hit we hold becomes an ordinary building row — it opens a panel
    // and highlights, rather than dropping a pin over a building whose
    // emissions we could have shown.
    const shown = new Set([...local.starts, ...local.rest].map((h) => h.b.id));
    const resolved = [];
    const resolvedLoose = [];
    const geocoded = [];
    for (const r of remote ?? []) {
      const b =
        r.bin && !PLACEHOLDER_BIN.test(String(r.bin))
          ? byBin.get(String(r.bin))
          : null;
      if (!b) {
        geocoded.push(r);
      } else if (!shown.has(b.id)) {
        shown.add(b.id);
        // Only promoted if the geocoder matched the address as typed. Its
        // near-misses resolve to real buildings too — "Chrysler Building"
        // returns Trump Building and Woolworth Building, both of which we hold
        // — and being recognised must not push a guess above the right answer.
        // The rest go in with the other loose guesses rather than being
        // discarded: "111 W 57th" resolves to a building we have, but the
        // geocoder writes it "111 WEST 57 STREET", so it fails the prefix test
        // and used to vanish, leaving the search with no results at all.
        if (r.label.toLowerCase().startsWith(term)) resolved.push(b);
        else resolvedLoose.push(b);
      }
    }
    // An address the person typed in full outranks a building that merely
    // contains those characters somewhere.
    const exact = geocoded.filter((r) => r.label.toLowerCase().startsWith(term));
    // The geocoder always answers with SOMETHING, and its near-misses are
    // noise next to a good local hit: searching "Chrysler Building" was
    // offering Trump Building and Woolworth Building underneath the right
    // answer. Keep the guesses only when nothing local matched at all.
    const anyLocal =
      local.starts.length > 0 ||
      local.rest.length > 0 ||
      named.starts.length > 0;
    const loose = anyLocal
      ? []
      : geocoded.filter((r) => !r.label.toLowerCase().startsWith(term));

    const out = [];
    // Tracks what has actually been emitted. Deliberately NOT `shown` above:
    // that set is pre-filled with every local match so the geocoder's answers
    // can be recognised as duplicates, and reusing it here dropped every local
    // row as a repeat of itself.
    const emitted = new Set();
    const push = (row) => {
      const id = row.kind === "building" ? row.value.id : null;
      if (id) {
        if (emitted.has(id)) return;
        emitted.add(id);
      }
      out.push(row);
    };

    for (const b of local.boroughs)
      out.push({ kind: "borough", key: `b:${b}`, value: b });
    for (const hit of local.starts.slice(0, MAX_RESULTS))
      push({ kind: "building", key: `p:${hit.b.id}`, value: hit.b, via: hit.via });
    // A building name typed from its beginning is as strong a signal as an
    // address typed from its beginning.
    for (const hit of named.starts)
      push(
        hit.b
          ? { kind: "building", key: `p:${hit.b.id}`, value: hit.b, via: "name" }
          : { kind: "place", key: `n:${hit.place.n}`, value: hit.place }
      );
    // Matched on the address the person actually typed, so they rank with the
    // other exact address hits rather than below loose text matches.
    for (const b of resolved)
      push({ kind: "building", key: `p:${b.id}`, value: b, via: "address" });
    for (const r of exact) out.push({ kind: "remote", key: `r:${r.label}`, value: r });
    for (const hit of local.rest)
      push({ kind: "building", key: `p:${hit.b.id}`, value: hit.b, via: hit.via });
    for (const hit of named.rest)
      push(
        hit.b
          ? { kind: "building", key: `p:${hit.b.id}`, value: hit.b, via: "name" }
          : { kind: "place", key: `n:${hit.place.n}`, value: hit.place }
      );
    for (const r of loose) out.push({ kind: "remote", key: `r:${r.label}`, value: r });
    if (!anyLocal)
      for (const b of resolvedLoose)
        push({ kind: "building", key: `p:${b.id}`, value: b, via: "address" });
    return out.slice(0, MAX_RESULTS + 3);
  }, [q, local, named, remote, byBin]);

  useEffect(() => setCursor(0), [q]);

  const choose = useCallback(
    (row) => {
      if (!row) return;
      if (row.kind === "borough") onPickBorough(row.value);
      else if (row.kind === "building") onPickBuilding(row.value);
      else if (row.kind === "place")
        // A name OSM knows and we hold no record for. Same treatment as a
        // geocoded address: fly there, light it if we drew it, pin it if not.
        onPickBuilding(null, { label: row.value.n, lonlat: row.value.c });
      else onPickBuilding(null, row.value); // geocoded, may not be in the data
      setOpen(false);
      setQ(
        row.kind === "borough"
          ? PRETTY[row.value]
          : row.kind === "building"
          ? (row.via === "name" && displayName(row.value.name)) || row.value.address
          : row.kind === "place"
          ? row.value.n
          : row.value.label
      );
    },
    [onPickBuilding, onPickBorough]
  );

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(rows.length - 1, c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(rows[cursor]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  // click-away
  useEffect(() => {
    const away = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);

  return (
    <div className="search" ref={box}>
      <input
        type="search"
        value={q}
        placeholder="Search an address or borough…"
        aria-label="Search an address or borough"
        autoComplete="off"
        spellCheck="false"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {q && (
        <button className="search-clear" aria-label="Clear search" onClick={() => setQ("")}>
          ×
        </button>
      )}

      {open && (q.trim().length >= 2) && (
        <div className="search-results" role="listbox">
          {rows.length === 0 && !busy && !lookupFailed && (
            <div className="search-empty">No matching building or address</div>
          )}
          {rows.length === 0 && !busy && lookupFailed && (
            <div className="search-empty">
              Nothing here matches, and the NYC address lookup is unreachable right now.
            </div>
          )}
          {busy && rows.length === 0 && <div className="search-empty">Looking up address…</div>}

          {rows.map((row, i) => (
            <button
              key={row.key}
              role="option"
              aria-selected={i === cursor}
              className={`search-row ${i === cursor ? "on" : ""}`}
              onPointerEnter={() => setCursor(i)}
              onClick={() => choose(row)}
            >
              {row.kind === "borough" && (
                <>
                  <span className="sr-main">{PRETTY[row.value]}</span>
                  <span className="sr-sub">
                    {(boroughCounts.get(row.value) ?? 0).toLocaleString()} reporting
                    in {year}
                  </span>
                </>
              )}
              {row.kind === "building" && (() => {
                const { address, type, borough } = row.value;
                const name = displayName(row.value.name);
                const sameish = !name || name.toLowerCase() === (address ?? "").toLowerCase();
                // Lead with whatever the query hit, so the match is visible.
                const lead = row.via === "name" && !sameish ? name : address;
                const trail = row.via === "name" && !sameish ? address : sameish ? null : name;
                return (
                  <>
                    <span className="sr-main">{lead}</span>
                    <span className="sr-sub">
                      {trail ? `${trail} · ` : ""}
                      {type}
                      {borough ? ` · ${PRETTY[borough] ?? borough}` : ""}
                    </span>
                  </>
                );
              })()}
              {row.kind === "place" && (
                <>
                  <span className="sr-main">{row.value.n}</span>
                  <span className="sr-sub">no emissions data</span>
                </>
              )}
              {row.kind === "remote" && (
                <>
                  <span className="sr-main">{row.value.label}</span>
                  <span className="sr-sub">no emissions data</span>
                </>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
