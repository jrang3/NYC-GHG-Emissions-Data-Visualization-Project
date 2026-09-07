// Shared colour scale and metric definitions.
//
// Kept out of the map component so the panel can colour its percentile figure
// from exactly the same ramp the buildings use.

// Index matches the `m` / `band` / `pct` arrays in buildings.json.
// Buttons say what the number means, not what the dataset calls it. "Direct"
// and "Indirect" are the official terms and appear in the title underneath;
// on their own they tell a first-time viewer nothing.
export const METRICS = [
  {
    key: "total",
    label: "Total",
    unit: "t CO₂e",
    title: "Total emissions",
    blurb: "Everything the building put into the air this year",
  },
  {
    key: "intensity",
    label: "Per ft²",
    unit: "kgCO₂e/ft²",
    title: "Emissions per square foot",
    blurb: "Adjusted for building size, so a tower and a shop compare fairly",
  },
  {
    key: "direct",
    label: "On site",
    unit: "t CO₂e",
    title: "From fuel burned on site",
    blurb: "Gas and oil burned in the building itself",
  },
  {
    key: "indirect",
    label: "Electricity",
    unit: "t CO₂e",
    title: "From purchased energy",
    blurb: "Electricity and steam bought in, burned at the power plant",
  },
];

// Validated single-hue ramp, ordered LOW -> HIGH emissions. Pale to deep red:
// rank spreads evenly across buildings but not across pixels, and running it
// the other way bleached the view out, since the biggest emitters are also the
// tall towers that fill the frame.
export const RAMP = [
  [250, 216, 211],
  [244, 174, 166],
  [236, 132, 120],
  [223, 90, 78],
  [191, 58, 48],
  [150, 42, 36],
];

// A building we hold data for, that just didn't file this year. Deliberately
// lighter and fully opaque so it reads as distinct from the basemap's context
// buildings (#2c3138) — those are scenery we know nothing about, these are
// records you can click. Still neutral, so it never competes with the ramp.
export const NO_DATA = [92, 103, 118, 255];

// The basemap's own buildings, for the legend swatch.
export const CONTEXT_FILL = [44, 49, 56];

/**
 * Continuous colour from a percentile.
 *
 * Position on the ramp is the building's RANK, not its value. Mapping value
 * straight onto the ramp collapses: the largest emitter is 1.9M tonnes against
 * a median of 320, so 99% of the city would sit in the bottom 0.5% of the
 * scale and render as one flat colour. Rank spreads 0..1 by definition.
 */
export function colorFor(pct) {
  if (pct === null || pct === undefined) return NO_DATA;
  const t = Math.min(0.9999, Math.max(0, pct / 100)) * (RAMP.length - 1);
  const i = Math.floor(t);
  const f = t - i;
  const a = RAMP[i];
  const b = RAMP[Math.min(RAMP.length - 1, i + 1)];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}
