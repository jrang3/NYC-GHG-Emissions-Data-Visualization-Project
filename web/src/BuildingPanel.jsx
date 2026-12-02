import { useRef, useState } from "react";
import { METRICS, RAMP, colorFor } from "./scale.js";
import { displayName } from "./names";

const fmt = (v, dp = 2) =>
  v === null || v === undefined
    ? "—"
    : v.toLocaleString("en-US", { maximumFractionDigits: dp });

/** A three-year line for one metric.
 *
 *  Replaces a set of sparkbars whose two past-year bars were #1b212b on a
 *  #151a22 panel — 1.08:1, against the 3:1 floor at which a graphic is
 *  perceivable at all. The trend was being drawn and could not be seen, so
 *  the row read as an empty box and cost twelve marks to say four things.
 *
 *  The dots are HTML rather than SVG circles: the path stretches to the
 *  panel's width with preserveAspectRatio="none", which would squash a
 *  circle into an ellipse.
 */
const X_PAD = 2.5; // percent, so the first and last dots clear the edges
const yearX = (i, n) => X_PAD + (i / (n - 1)) * (100 - 2 * X_PAD);

function Line({ values, years, here, color, unit }) {
  const present = values.map((v, i) => [i, v]).filter(([, v]) => v !== null);
  if (present.length < 2) return null;

  const vs = present.map(([, v]) => v);
  const hi = Math.max(...vs, 0);

  // Zero-based on purpose. Fitting the axis to each building's own min and
  // max made the data fill the same 62.5% of the box every time, so a 0.2%
  // change drew the same confident slope as a 200% one — and 56.5% of
  // year-pairs move by under 10%, so most of these charts were dramatising
  // almost nothing. Against zero the slope means what it looks like, and a
  // building that barely moved reads flat, which is the truth about it.
  const top = hi * 1.18 || 1;
  // The SVG and the dots must share one coordinate space or they drift apart.
  // Insetting the svg box while positioning the dots against the full width
  // put the last dot 12px right of the line's end. So the box is full-bleed
  // and the inset lives in the data instead: both now read the same percent
  // of the same box. X_PAD keeps the end dots off the edges.
  const x = (i) => X_PAD + (i / (years.length - 1)) * (100 - 2 * X_PAD);
  const y = (v) => 100 - (v / top) * 100;
  const d = present
    .map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(2)} ${y(v).toFixed(2)}`)
    .join(" ");
  // Closing the path down to the zero line turns the gap under the curve into
  // the reading: how far above zero this building sits is the filled height,
  // which no faint one-pixel rule could carry. A baseline at the contrast the
  // band allows came out at 2.44:1, under the 3:1 a graphic needs to be seen —
  // the same mistake the sparkbars this replaced were making.
  const area =
    `${d} L${x(present[present.length - 1][0]).toFixed(2)} 100` +
    ` L${x(present[0][0]).toFixed(2)} 100 Z`;

  return (
    <div className="m-line">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d={area} fill={color} fillOpacity="0.14" stroke="none" />
        <line x1="0" y1="100" x2="100" y2="100" stroke="#5c6776"
              strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" stroke={color} strokeWidth="2"
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {present.map(([i, v]) => (
        <span
          key={years[i]}
          className={`m-dot ${i === here ? "on" : ""}`}
          style={{ left: `${x(i)}%`, top: `${y(v)}%`, "--c": color }}
          data-v={`${years[i]}  ${fmt(v)} ${unit}`}
          tabIndex={0}
          role="img"
          aria-label={`${years[i]}: ${fmt(v)} ${unit}`}
        />
      ))}
    </div>
  );
}

function pct(v, prev) {
  if (v === null || prev === null || prev === 0) return null;
  const d = ((v - prev) / prev) * 100;
  return {
    text: `${d > 0 ? "+" : ""}${d.toFixed(1)}%`,
    kind: Math.abs(d) < 1 ? "flat" : d > 0 ? "up" : "down",
  };
}

/** A label that explains itself on hover.
 *
 *  Positioned with `fixed` and measured in JS rather than with plain CSS
 *  offsets: the panel body scrolls, and `overflow-y: auto` clips anything a
 *  child positions outside it. A purely-CSS tooltip anchored to the term was
 *  rendering correctly and being cut away invisibly.
 */
/**
 * "99.7" -> "99.7th", "21" -> "21st", "100" -> "100th".
 *
 * A tenth of the percentiles land on whole numbers — 32,029 across the three
 * years — so "th" everywhere would read wrong on 1, 2, 3, 21, 22 and so on.
 * Anything with a decimal always takes "th".
 */
function ordinal(n) {
  if (n === null || n === undefined) return "—";
  if (!Number.isInteger(n)) return `${n}th`;
  const last = n % 10;
  const teen = n % 100;
  if (teen >= 11 && teen <= 13) return `${n}th`;
  if (last === 1) return `${n}st`;
  if (last === 2) return `${n}nd`;
  if (last === 3) return `${n}rd`;
  return `${n}th`;
}

function Term({ children, define }) {
  const ref = useRef(null);
  const [box, setBox] = useState(null);

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const width = 260;
    const left = r.left - width - 12 > 8 ? r.left - width - 12 : r.right + 12;
    // Anchor from the bottom when the term sits low: a long definition on the
    // footer row otherwise runs off the bottom of the window. Anchoring by
    // `bottom` lets it grow upward instead, whatever its height turns out to be.
    setBox(
      r.top > window.innerHeight * 0.6
        ? { left, bottom: Math.max(8, window.innerHeight - r.bottom - 8), width }
        : { left, top: Math.max(8, r.top - 8), width }
    );
  };

  return (
    <span
      className="term"
      ref={ref}
      tabIndex={0}
      onMouseEnter={show}
      onFocus={show}
      onMouseLeave={() => setBox(null)}
      onBlur={() => setBox(null)}
    >
      {children}
      {box && (
        <span className="term-def" role="tooltip" style={box}>
          {define}
        </span>
      )}
    </span>
  );
}

export default function BuildingPanel({ building, year, metric, years, hasShape = true, onClose }) {
  const rec = building.years[year];

  return (
    <aside className="panel">
      <div className="p-head">
        <div className="eyebrow">
          <span>Selected building</span>
          <button className="close" onClick={onClose} aria-label="Close panel">
            ×
          </button>
        </div>
        <h2 className="p-name">{displayName(building.name)}</h2>
        <p className="p-addr">
          {building.address}
          {building.borough ? `, ${building.borough}` : ""} {building.zip}
        </p>
        {building.parent && <p className="p-parent">part of {building.parent}</p>}
        {!hasShape && (
          // Says nothing about BINs or footprint files: a viewer only needs to
          // know why nothing highlighted. It also makes no claim about the data
          // below — "complete" would promise all years and all fields are
          // present, which is not true of every property. The panel speaks for
          // itself. The identifier stays in the title attribute for debugging.
          <div className="no-shape" title={`no footprint for BIN ${building.bins?.join(", ") || "(none listed)"}`}>
            <span className="ic">◇</span>
            <span>Not shown on the map — NYC doesn&rsquo;t publish an outline for this building.</span>
          </div>
        )}
        <div className="chips">
          <span className="chip type">
            {(building.type ?? "").toLowerCase().startsWith("other") ? (
              <Term define="“Other” is the property type reported by the owner in ENERGY STAR Portfolio Manager, the U.S. Environmental Protection Agency tool every building here files through. It is generally used when none of the more specific categories fits. Around 700–800 NYC records use this label each year.">
                {building.type}
              </Term>
            ) : (
              building.type
            )}
          </span>
          {building.built ? <span className="chip">Built {building.built}</span> : null}
          <span className="chip">{fmt(building.gfa, 0)} ft²</span>
        </div>
      </div>

      {!rec ? (
        <div className="p-empty">
          No data reported for {year}.
          <div className="p-empty-sub">
            This property reported in {Object.keys(building.years).join(", ")}.
          </div>
        </div>
      ) : (
        <div className="p-body">
          <section>
            {/* The percentages next to each figure are year-over-year change.
                Labelling every one would crowd the value line, so the section
                says it once — and only when there IS a previous year to
                compare against, which 2022 has not. */}
            <h3 className="s-title">
              <span>Emissions</span>
              {(() => {
                const prev = years[years.indexOf(year) - 1];
                return prev && building.years[prev] ? (
                  <span className="s-note">change vs {prev}</span>
                ) : null;
              })()}
            </h3>
            {(() => {
              // The lead follows the metric the map is coloured by, so the
              // chart answers the question the toolbar just asked. It used to
              // always plot total, which made every metric look identical —
              // and they are not: per ft² departs from total's shape in 58.6%
              // of year-pairs, because reported floor area moves between
              // filings.
              // `m` is optional chained because it rides in details.json, which
              // lands a beat after the map does. Before it arrives `at` yields
              // nulls, the line renders nothing and every figure reads "—",
              // which is the same state a building with no filing shows.
              const at = (i) => years.map((y) => building.years[y]?.m?.[i] ?? null);
              const here = years.indexOf(year);
              const lead = METRICS[metric];
              const series = at(metric);
              const cur = series[here];
              const prev = here > 0 ? series[here - 1] : null;
              const d = pct(cur, prev);

              // Whichever headline the lead is not already showing. Total is
              // the figure people quote; when total IS the lead, per ft² is
              // the one that makes it comparable to another building.
              const otherIdx = metric === 0 ? 1 : 0;
              const otherSeries = at(otherIdx);
              const dOther = pct(otherSeries[here], here > 0 ? otherSeries[here - 1] : null);

              return (
                <>
                  <div className="lead sel">
                    <span className="on-map">on the map</span>
                    <div className="lead-row">
                      <span className="m-label">{lead.label}</span>
                      <span className="m-val">
                        {fmt(cur)}
                        <span className="m-unit">{lead.unit}</span>
                        {d && <span className={`delta ${d.kind}`}>{d.text}</span>}
                      </span>
                    </div>
                    {/* 9,097 properties (26%) report a single year, and a lone
                        point is not a trend. Axis labels under an empty box
                        would read as a chart that failed to draw. */}
                    {series.filter((v) => v !== null).length >= 2 && (
                      <>
                        <Line values={series} years={years} here={here}
                              color="#4fb3cc" unit={lead.unit} />
                        <div className="m-yrs">
                          {years.map((y, i) => (
                            <span
                              key={y}
                              className={i === here ? "on" : ""}
                              style={{ left: `${yearX(i, years.length)}%` }}
                            >
                              {y.slice(2)}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                  </div>

                  <div className="stat">
                    <span className="m-label">{METRICS[otherIdx].label}</span>
                    <span className="m-val">
                      {fmt(otherSeries[here])}
                      <span className="m-unit">{METRICS[otherIdx].unit}</span>
                      {dOther && <span className={`delta ${dOther.kind}`}>{dOther.text}</span>}
                    </span>
                  </div>
                </>
              );
            })()}
          </section>

          <section>
            <h3 className="s-title">How it compares</h3>
            <div className="rank-line">
              <div
                className="rank-big"
                style={{ color: `rgb(${colorFor(rec.pct[metric]).slice(0, 3).join(",")})` }}
              >
                {ordinal(rec.pct[metric])}
              </div>
              <div className="rank-cap">
                {/* Stated as "higher than X%" rather than "lower than (100-X)%". Both are
                    true, but the second makes the reader invert the comparison in their
                    head before it means anything.
                
                    The two ends need their own wording. A percentile rounds to one decimal,
                    so the top 13 buildings all display 100.0 — "higher than 100%" is
                    impossible, and "the highest" would be false for twelve of them: the
                    leader emits 1,925,440 t and the thirteenth 55,574 t. "Among the
                    highest" is true for all of them. Same at the bottom, where 15 buildings
                    display 0.0. */}
                percentile citywide for {METRICS[metric].rank} —<br />
                {rec.pct[metric] >= 100 ? (
                  <>higher than nearly all reporting buildings</>
                ) : rec.pct[metric] <= 0 ? (
                  <>lower than nearly all reporting buildings</>
                ) : (
                  <>
                    higher than <b>{rec.pct[metric]}%</b> of reporting buildings
                  </>
                )}
              </div>
            </div>
            <div className="rank-track">
              <div
                className="rank-fill"
                style={{
                  width: `${Math.max(1.2, rec.pct[metric] ?? 0)}%`,
                  background: `linear-gradient(90deg, rgb(${RAMP[0].join(",")}), rgb(${colorFor(
                    rec.pct[metric]
                  )
                    .slice(0, 3)
                    .join(",")}))`,
                }}
              />
            </div>
            <div className="rank-mark">
              <span>lowest emissions</span>
              <span>highest emissions</span>
            </div>
          </section>

          <section>
            <h3 className="s-title">Benchmarks</h3>
            <div className="cmp">
              <span className="k">
                {/* Derivation is documented in the LL84 data dictionary, sheet
                    "Column Information", row 38: the National Median is the figure
                    that would give the property an ENERGY STAR score of 50,
                    normalised for its weather, business activity and fuel mix —
                    which is what makes it building-specific rather than one number
                    per property type. */}
                <Term define="ENERGY STAR’s estimate of the total emissions from a typical U.S. building with similar characteristics. It accounts for the building’s size, local weather, use, and mix of energy sources. Compare it with Total above to see whether this building emits more or less than its peers.">
                  National median for a similar building
                </Term>
              </span>
              <span className="v">{fmt(rec.nat_med, 0)} t</span>
            </div>
            <div className="cmp">
              <span className="k">
                <Term define="A 1–100 rating from the U.S. Environmental Protection Agency that compares a building’s energy performance with similar buildings nationwide. Higher is better: 50 represents median performance, while 75 or higher indicates a top performer that may be eligible for ENERGY STAR certification.">
                  ENERGY STAR score
                </Term>
              </span>
              <span className="v">
                {rec.star === null || rec.star === undefined ? (
                  <span className="absent">not reported</span>
                ) : (
                  <>
                    {rec.star} <small>/ 100</small>
                  </>
                )}
              </span>
            </div>
            <div className="cmp">
              <span className="k">
                <Term define="Site Energy Use Intensity (EUI) is all the energy a building uses in a year divided by its floor area, measured in thousands of BTUs per square foot. It combines electricity and fuels into one common unit. Lower generally means less energy used per square foot, but buildings should be compared with similar property types. It measures energy use, not greenhouse gas emissions.">
                  Site EUI
                </Term>
              </span>
              <span className="v">
                {rec.eui === null || rec.eui === undefined ? (
                  <span className="absent">not reported</span>
                ) : (
                  <>
                    {fmt(rec.eui, 1)} <small>kBtu/ft²</small>{" "}
                    <small>
                      vs {fmt(rec.eui_med, 1)}{" "}
                      <Term define="ENERGY STAR’s estimate of the Site EUI for a typical U.S. building with similar characteristics. A value below this median means the building uses less energy per square foot; a value above it means the building uses more.">
                        median
                      </Term>
                    </small>
                  </>
                )}
              </span>
            </div>
          </section>

          <section>
            {/* No "on the map" marker here: the lead above now shows
                whichever metric the map uses, so a second one would be a
                duplicate. The matching row is still emphasised below, which
                is what ties the two sections together. */}
            <h3 className="s-title">Where the GHG emissions come from</h3>
            {(() => {
              const direct = rec.m?.[2] ?? 0;
              const indirect = rec.m?.[3] ?? 0;
              const total = direct + indirect || 1;
              return (
                <>
                  <div className="split">
                    <i style={{ background: "#bf3a30", width: `${(direct / total) * 100}%` }} />
                    <i style={{ background: "#4fb3cc", width: `${(indirect / total) * 100}%` }} />
                  </div>
                  <div className="split-key">
                    <span>
                      <i className="dot" style={{ background: "#bf3a30" }} />
                      <span className={metric === 2 ? "lit" : undefined}>
                        Direct <b>{fmt(direct)} t</b>
                      </span>
                    </span>
                    <span>
                      <i className="dot" style={{ background: "#4fb3cc" }} />
                      <span className={metric === 3 ? "lit" : undefined}>
                        Indirect <b>{fmt(indirect)} t</b>
                      </span>
                    </span>
                  </div>
                </>
              );
            })()}
            <div style={{ marginTop: 12 }}>
              <div className="cmp">
                <span className="k">Grid electricity</span>
                <span className="v">
                  {fmt(rec.elec, 0)} <small>kWh</small>
                </span>
              </div>
              <div className="cmp">
                <span className="k">Natural gas</span>
                <span className="v">
                  {fmt(rec.gas, 0)}{" "}
                  <small>
                    {/* Gas is shown in kBtu because NYC's therms column is empty
                        for all of CY2022. That leaves it in a different unit from
                        the electricity above, which invites a false comparison —
                        the two look 5.6x apart when in energy terms they are 19x.
                        The kWh equivalent here puts them on one scale on demand. */}
                    <Term
                      define={`kBtu means one thousand British thermal units, a standard unit of energy. This building’s reported gas use is equivalent to about ${fmt(
                        (rec.gas ?? 0) / 3.412,
                        0
                      )} kWh, allowing it to be compared with the electricity shown above. On a gas bill, that would equal approximately ${fmt(
                        (rec.gas ?? 0) / 100,
                        0
                      )} therms.`}
                    >
                      kBtu
                    </Term>
                  </small>
                </span>
              </div>
            </div>
          </section>
        </div>
      )}

      {rec && (
        <div className="p-foot">
          {rec.est && (
            <div className="flagchip">
              <span className="ic">!</span>
              <span>
                <b>Estimated energy data.</b> Some of this building’s energy use was
                estimated rather than metered.
              </span>
            </div>
          )}
          <div className="prov">
            Report generated <b>{(rec.gen ?? "").split(" ")[0] || "—"}</b>
            {year === "2024" && (
              <>
                {" — "}
                {/* Grounded in two measurements: every one of the 39,090 CY2024
                    rows carries the identical generation date of 08/30/2025 at
                    midnight, and the Report Submission Date column is entirely
                    empty for that year. CY2022 and CY2023 have real filing
                    timestamps spread across February to September. */}
                <Term define="NYC published 2024 as a single bulk export rather than as individual filings. All 39,090 records for that year share one generation date — 30 August 2025, at midnight — and none carries a submission date. In 2022 and 2023 each building filed separately, with real timestamps spread from February to September and about a third landing on the 1 May deadline.">
                  bulk snapshot, not a filed submission
                </Term>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
