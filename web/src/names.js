// Cleaning up the filer-typed property name.
//
// `property_name` in LL84 is free text typed by whoever submits the filing in
// Portfolio Manager, so a fifth of names lead with the landlord's or managing
// agent's own portfolio tag. The Empire State Building files as
// "ESRT - Empire State Building" — ESRT being Empire State Realty Trust, the
// REIT that owns it, not part of the building's name.
//
// Only an ALL-CAPS acronym prefix is stripped. Title-case prefixes are left
// alone even though many of them are agents too (Orsid, Halstead, Wavecrest),
// because at that casing a tag is indistinguishable from a development's real
// name — "Colonial Estates - 267 Ovington Avenue", "Morris Towers - 1304 Rev
// James Polite Avenue" — and dropping those loses the name rather than a tag.
// Measured against the 34,725 buildings shipped in buildings.json: 1,046 names
// change (3.0%), the commonest tags being AKAM, A&E, BRG, SW, TKR and ESRT.
//
// This runs at display time rather than in the export, so buildings.json keeps
// every name exactly as filed, and the search box still matches against it.

const TAG = /^([A-Z&][A-Z&.]{1,5})\s+-\s+(.+)$/;

export function displayName(raw) {
  const name = (raw ?? "").trim();
  const m = TAG.exec(name);
  if (!m) return name;
  const rest = m[2].trim();
  // A lone short word is not a building name — "HSS - Campus", "LCPA - CAMPUS"
  // and "TSB - Warehouse" are only legible with the tag in front, so they
  // keep it. Twelve names hit this guard.
  if (rest.length < 8 || !rest.includes(" ")) return name;
  return rest;
}
