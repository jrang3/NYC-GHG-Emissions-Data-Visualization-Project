// Shared colour scale and metric definitions.
//
// Kept out of the map component so the panel can colour its percentile figure
// from exactly the same ramp the buildings use.

// Index matches the `pct` array in buildings.json and the `m` array in
// details.json.  (`band` used to sit alongside them; nothing ever read it,
// so the export stopped emitting it.)
//
// `rank` is the phrase for "percentile citywide for ___". It is a separate
// field rather than the label plus "emissions", because two of the four read
// wrong that way: "per ft² emissions" is awkward, and "purchased emissions"
// is simply untrue — what is purchased is the energy, not the emissions.
// Buttons say what the number means, not what the dataset calls it. "Direct"
// and "Indirect" are the official terms and appear in the title underneath;
// on their own they tell a first-time viewer nothing.
export const METRICS = [
  {
    key: "total",
    label: "Total",
    rank: "total emissions",
    unit: "t CO₂e",
    title: "Total emissions",
    blurb:
      "Total greenhouse gas emissions associated with the building’s energy use this year",
  },
  {
    key: "intensity",
    label: "Per ft²",
    rank: "emissions per square foot",
    unit: "kgCO₂e/ft²",
    title: "Emissions per square foot",
    blurb:
      "Emissions per square foot, making buildings of different sizes easier to compare",
  },
  {
    key: "direct",
    label: "On site",
    rank: "on-site emissions",
    unit: "t CO₂e",
    title: "From fuel burned on site",
    blurb:
      "Emissions from fuel burned at the building, such as natural gas or oil",
  },
  {
    key: "indirect",
    label: "Purchased",
    rank: "emissions from purchased energy",
    unit: "t CO₂e",
    title: "From purchased energy",
    blurb:
      "Emissions from purchased electricity, steam, and other energy generated off-site",
  },
];

// Ramp ordered LOW -> HIGH emissions: light blue, through purple, to deep red.
//
// It replaced a single-hue pale-pink-to-red ramp that viewers reported as
// blending together, which measurement bore out — adjacent steps were ΔE 9.4
// apart in OKLab, under the 15 at which a full-colour viewer separates two
// patches. Sweeping hue as well as lightness takes the ramp's total
// perceptual length from 49 to 63.
//
// The top end is deliberately the darkest point. A first pass peaked chroma
// mid-ramp, which made the median building louder than the worst emitter —
// backwards for this map. Darkening the top widens middle-to-top from ΔE 31.9
// to 36.0. It cannot go further: the basemap is dark, so a darker top also
// approaches the grey context buildings, and one stop deeper put them at
// 1.06:1 against that grey — the highest emitter rendering as bright as a
// building we know nothing about.
//
// Lightness still falls monotonically, so the ordering survives greyscale and
// the low end stays bright enough not to sink into the basemap. Rank spreads
// evenly across buildings but not across pixels, so running it the other way
// bleaches the view: the biggest emitters are also the towers filling the
// frame. Hue avoids the green/amber arc — amber is the search-miss colour and
// green the selection. Blue-to-red is also the safest axis for red-green
// colour blindness, which the common forms leave intact.
export const RAMP = [
  [127, 206, 255],
  [165, 153, 255],
  [185, 103, 235],
  [184, 60, 159],
  [163, 27, 81],
  [126, 14, 6],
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
