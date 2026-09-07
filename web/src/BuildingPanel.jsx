import { useRef, useState } from "react";
import { METRICS, RAMP, colorFor } from "./scale.js";
import { displayName } from "./names";

const fmt = (v, dp = 2) =>
  v === null || v === undefined
    ? "—"
    : v.toLocaleString("en-US", { maximumFractionDigits: dp });

/** Three-year sparkbars for one metric. The map only ever shows a single
 *  year, so this is the only place the trend is visible. */
function Trend({ building, index, year, years }) {
  const values = years.map((y) => building.years[y]?.m[index] ?? null);
  const max = Math.max(...values.filter((v) => v !== null), 0) || 1;
  const here = years.indexOf(year);
  const cur = values[here];
  const prev = here > 0 ? values[here - 1] : null;

  let delta = null;
  if (cur !== null && prev !== null && prev !== 0) {
    const pc = ((cur - prev) / prev) * 100;
    delta = {
      text: `${pc > 0 ? "+" : ""}${pc.toFixed(1)}%`,
      kind: Math.abs(pc) < 1 ? "flat" : pc > 0 ? "up" : "down",
    };
  }

  return (
    <div className="metric">
      <span className="m-label">{METRICS[index].label}</span>
      <span className="m-val">
        {fmt(cur)}
        <span className="m-unit">{METRICS[index].unit}</span>
        {delta && <span className={`delta ${delta.kind}`}>{delta.text}</span>}
      </span>
      <div className="m-bars">
        {values.map((v, i) => (
          <span
            key={years[i]}
            className={`b ${i === here ? "on" : ""}`}
            style={{ height: v === null ? "3%" : `${Math.max(6, (v / max) * 100)}%` }}
          />
        ))}
      </div>
      <div className="m-yrs">
        {years.map((y, i) => (
          <span key={y} className={i === here ? "on" : ""}>
            {y.slice(2)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** A label that explains itself on hover.
 *
 *  Positioned with `fixed` and measured in JS rather than with plain CSS
 *  offsets: the panel body scrolls, and `overflow-y: auto` clips anything a
 *  child positions outside it. A purely-CSS tooltip anchored to the term was
 *  rendering correctly and being cut away invisibly.
 */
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
              <Term define="The owner's own choice from the property types offered by ENERGY STAR — the US Environmental Protection Agency program every building here files through — used when a building doesn't fit any defined category. Around 700–800 buildings are filed this way each year.">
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
            {METRICS.map((m, i) => (
              <div key={m.key} className={i === metric ? "metric-row sel" : "metric-row"}>
                {i === metric && <span className="on-map">on the map</span>}
                <Trend building={building} index={i} year={year} years={years} />
              </div>
            ))}
          </section>

          <section>
            <h3 className="s-title">How it compares</h3>
            <div className="rank-line">
              <div
                className="rank-big"
                style={{ color: `rgb(${colorFor(rec.pct[metric]).slice(0, 3).join(",")})` }}
              >
                {rec.pct[metric] ?? "—"}
              </div>
              <div className="rank-cap">
                percentile citywide for {METRICS[metric].label.toLowerCase()} —<br />
                lower than <b>{(100 - (rec.pct[metric] ?? 0)).toFixed(1)}%</b> of reporting
                buildings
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
              <span>cleanest</span>
              <span>highest</span>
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
                <Term define="What a building like this one would typically emit. It is the figure that would give this property an average score for its type, adjusted for its size, local weather, how the building is used, and the mix of fuels it runs on. Compare it with the Total above to see whether this building beats its peers.">
                  Typical for a building like this
                </Term>
              </span>
              <span className="v">{fmt(rec.nat_med, 0)} t</span>
            </div>
            <div className="cmp">
              <span className="k">
                <Term define="A 1–100 rating of energy use against comparable buildings nationwide, run by the US Environmental Protection Agency. Higher is better: a score of 50 sits exactly in the middle, with half of comparable buildings using more energy and half using less. 75 or above counts as a top performer and may qualify for ENERGY STAR certification.">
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
                <Term define="Energy Use Intensity — all the energy the building used in a year divided by its floor area, in thousands of British Thermal Units (BTUs) per square foot — a common energy unit, so gas and electricity can be added together. Lower is better. It measures energy, not carbon, so a building can score well here and still emit heavily if it burns gas.">
                  Site EUI
                </Term>
              </span>
              <span className="v">
                {rec.eui === null || rec.eui === undefined ? (
                  <span className="absent">not reported</span>
                ) : (
                  <>
                    {fmt(rec.eui, 1)}{" "}
                    <small>
                      vs {fmt(rec.eui_med, 1)}{" "}
                      <Term define="The middle for buildings of this type nationally: half use more energy per square foot, half use less. Published by ENERGY STAR, which lists a figure for each property type.">
                        median
                      </Term>
                    </small>
                  </>
                )}
              </span>
            </div>
          </section>

          <section>
            <h3 className="s-title">Where the GHG emissions come from</h3>
            {(() => {
              const direct = rec.m[2] ?? 0;
              const indirect = rec.m[3] ?? 0;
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
                      Direct <b>{fmt(direct)} t</b>
                    </span>
                    <span>
                      <i className="dot" style={{ background: "#4fb3cc" }} />
                      Indirect <b>{fmt(indirect)} t</b>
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
                      define={`Thousands of British Thermal Units — a standard energy unit. That is about ${fmt(
                        (rec.gas ?? 0) / 3.412,
                        0
                      )} kWh, the same unit as the electricity above, so the two can be compared directly. On a gas bill it would read about ${fmt(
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
                <b>Estimated energy data.</b> Some meter readings were filled in rather than
                measured.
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
