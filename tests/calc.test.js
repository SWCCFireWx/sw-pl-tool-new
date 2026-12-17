// Run with: node tests/calc.test.js
// Checks the calculation engine against results produced by the Excel workbook.
const assert = require("assert");
const C = require("../js/config.js");
const calc = require("../js/calc.js")(C);
const seed = require("./fixtures/state.json"); // the spreadsheet seed (11/3–11/4/2026)
const clone = (o) => JSON.parse(JSON.stringify(o));
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok -", name); };

t("seed data, shoulder season = PL1 score 0 (PL_Outcome sheet)", () => {
  const r = calc.compute(seed);
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.pl, 1);
  // crews: all 20 are UE (end of season), left out of the pool → nothing to rate (Maximum, adds nothing)
  assert.deepStrictEqual(r.elements.map((e) => e.rating), ["Minimum", "Low", "Maximum", "Minimum", "Minimum"]);
  assert.strictEqual(r.elements.find((e) => e.key === "crews").contribution, 0); // all crews UE: rated Maximum, adds nothing
});

t("seed data, fire season weights = PL2 score 0.25 (PL_Outcome (2) sheet) when end-of-season crews count, 0.15 when left out", () => {
  const r = calc.compute({ ...seed, preset: "season" });
  assert.strictEqual(r.score, 0.15); // IMT Low 0.75 × 0.2; the UE crews are left out
  const keep = C.crewAvailability.leaveOutStatuses;
  C.crewAvailability.leaveOutStatuses = [];
  try { const s = calc.compute({ ...seed, preset: "season" }); assert.strictEqual(s.score, 0.25); assert.strictEqual(s.pl, 2); }
  finally { C.crewAvailability.leaveOutStatuses = keep; }
});

t("crews done for the season (UE) come out of the crew pool, like crews out of area", () => {
  const list = [...Array(10).fill({ status: "UE" }), ...Array(4).fill({ status: "A" }), ...Array(6).fill({ status: "C" })];
  const c = calc.crewSummary(list, []);
  assert.deepStrictEqual([c.total, c.offSeason, c.pool, c.totalAvail, Math.round(c.ratio * 100), c.rating], [20, 10, 10, 4, 40, "Moderate"]);
  const off = calc.crewSummary(Array(20).fill({ status: "UE" }), []); assert.deepStrictEqual([off.rating, off.notCounted], ["Maximum", true]); // off season: Maximum (green), adds nothing
});

t("PL score boundaries follow MISC!E2:G6", () => {
  assert.strictEqual(calc.plLevel(0.15), 1);
  assert.strictEqual(calc.plLevel(0.151), 2);
  assert.strictEqual(calc.plLevel(0.385), 2);
  assert.strictEqual(calc.plLevel(0.386), 3);
  assert.strictEqual(calc.plLevel(0.62), 4);
  assert.strictEqual(calc.plLevel(0.85), 4);
  assert.strictEqual(calc.plLevel(0.851), 5);
});

t("7-Day risk score bands (7-Day_Dryness!D35)", () => {
  assert.strictEqual(calc.outlookRating(15), "Minimum");
  assert.strictEqual(calc.outlookRating(24), "Minimum");
  assert.strictEqual(calc.outlookRating(25), "Low");
  assert.strictEqual(calc.outlookRating(37), "Moderate");
  assert.strictEqual(calc.outlookRating(46), "High");
  assert.strictEqual(calc.outlookRating(52), "Maximum");
  const s = clone(seed);
  for (const k in s.outlook.values) s.outlook.values[k] = [3, 3, 3, 3, 3, 3, 3];
  const o = calc.outlookSummary(s.outlook);
  assert.strictEqual(o.daily[0].score, 45);
  assert.strictEqual(o.rating, "Moderate");
});

t("ERCy metric (PSA_ERCy_Values!D28)", () => {
  const s = clone(seed);
  const set = (vals) => Object.keys(s.danger.rows).forEach((k, i) => (s.danger.rows[k].ercPct = vals[i] ?? 45));
  set([60]); assert.strictEqual(calc.dangerSummary(s.danger).rating, "Minimum"); // one PSA at 50th+ isn't enough (lowMinPsas 3)
  set([60, 55]); assert.strictEqual(calc.dangerSummary(s.danger).rating, "Minimum");
  set([60, 55, 51]); assert.strictEqual(calc.dangerSummary(s.danger).rating, "Low");
  set([92]); assert.strictEqual(calc.dangerSummary(s.danger).rating, "Moderate");
  set([97]); assert.strictEqual(calc.dangerSummary(s.danger).rating, "High");
  set([97, 97, 97, 97, 97, 97, 97, 98]); assert.strictEqual(calc.dangerSummary(s.danger).rating, "Extreme");
});

t("IMT availability (IMT's!D43)", () => {
  const teams = (cimtAvail, t3Avail) => [
    ...Array.from({ length: 4 }, (_, i) => ({ type: "CIMT", status: i < cimtAvail ? "AN" : "O-R" })),
    ...Array.from({ length: 8 }, (_, i) => ({ type: "3", status: i < t3Avail ? "AL" : "UE" })),
  ];
  assert.strictEqual(calc.imtSummary(teams(0, 8)).rating, "Minimum");
  assert.strictEqual(calc.imtSummary(teams(2, 0)).rating, "Low");
  assert.strictEqual(calc.imtSummary(teams(3, 0)).rating, "Moderate");
  assert.strictEqual(calc.imtSummary(teams(4, 3)).rating, "High");
  assert.strictEqual(calc.imtSummary(teams(4, 4)).rating, "Maximum");
});

t("Crew availability ratio bands (Crews!N44)", () => {
  const crews = (n) => Array.from({ length: 20 }, (_, i) => ({ status: i < n ? "A" : "U" }));
  assert.strictEqual(calc.crewSummary(crews(2), []).rating, "Minimum");   // 10%
  assert.strictEqual(calc.crewSummary(crews(3), []).rating, "Low");       // 15%
  assert.strictEqual(calc.crewSummary(crews(8), []).rating, "Moderate");  // 40%
  assert.strictEqual(calc.crewSummary(crews(13), []).rating, "High");     // 65%
  assert.strictEqual(calc.crewSummary(crews(20), []).rating, "Maximum");
  const prepo = crews(0); prepo[0] = { status: "P", location: "SWCC" }; prepo[1] = { status: "P", location: "PHC" };
  assert.strictEqual(calc.crewSummary(prepo, []).totalAvail, 1);
});

t("Fire activity suggestion from incident counts", () => {
  assert.strictEqual(calc.fireActivity({ complex: 0, t3: 0 }).suggested, "Minimum");
  assert.strictEqual(calc.fireActivity({ complex: 1, t3: 2 }).suggested, "Low");
  assert.strictEqual(calc.fireActivity({ complex: 2, t3: 1 }).suggested, "Moderate");
  assert.strictEqual(calc.fireActivity({ complex: 3, t3: 10 }).suggested, "High");
  assert.strictEqual(calc.fireActivity({ complex: 5, t3: 0 }).suggested, "Maximum");
});

/* ---------- year-round model (v2) ---------- */
const auto = (fire, extra = {}) => ({ ...clone(seed), preset: "standard", ...extra, fire: { fetchedAt: "2026-11-16T08:00", ...fire } });
const teams = (cimtAvail) => Array.from({ length: 4 }, (_, i) => ({ type: "CIMT", status: i < cimtAvail ? "AN" : "C" }));
const crewsAvail = (n) => Array.from({ length: 20 }, (_, i) => ({ status: i < n ? "A" : "C" }));

t("Fire Activity demand = higher of large fires and initial attack", () => {
  assert.strictEqual(calc.compute(auto({ complex: 0, t3: 0, startsAvg3: 0, escapes: 0 })).fire.rating, "Minimum");
  assert.strictEqual(calc.compute(auto({ complex: 0, t3: 0, startsAvg3: 9, escapes: 0 }, { imts: teams(4), crews: crewsAvail(20) })).fire.rating, "Moderate");
  assert.strictEqual(calc.compute(auto({ complex: 1, t3: 2, startsAvg3: 1, escapes: 4 }, { imts: teams(4), crews: crewsAvail(20) })).fire.rating, "High");
});

t("Fire Activity: IMTs on SW incidents add +1 (2+ CIMTs) or +2 (4+ CIMTs), crews +1 at 60%+ committed in the SW; the 7-Day never; never from Minimum", () => {
  const st = auto({ complex: 1, t3: 2, startsAvg3: 0, escapes: 0 }, { imts: teams(1), crews: crewsAvail(20) }); // 3 CIMTs committed, all crews available
  for (const k in st.outlook.values) st.outlook.values[k] = [4, 4, 4, 4, 4, 4, 4]; // outlook Maximum
  let f = calc.compute(st).fire;
  assert.strictEqual(f.demand, "Low"); assert.deepStrictEqual(f.steps.map((x) => x.kind), ["imt"]); assert.strictEqual(f.rating, "Moderate");
  st.imts = teams(0); // 4 CIMTs on SW incidents
  f = calc.compute(st).fire;
  assert.deepStrictEqual(f.steps.map((x) => x.kind), ["imt", "imt"]); assert.strictEqual(f.rating, "High");
  st.crews = crewsAvail(8); // 12 of 20 committed in the SW = 60% → crews add one level
  f = calc.compute(st).fire;
  assert.deepStrictEqual(f.steps.map((x) => x.kind), ["imt", "imt", "crews"]); assert.strictEqual(f.rating, "Maximum");
  st.crews = crewsAvail(9); // 11 of 20 = 55%: no crew level
  assert.deepStrictEqual(calc.compute(st).fire.steps.map((x) => x.kind), ["imt", "imt"]);
  st.imts = teams(4); st.crews = crewsAvail(20); // none committed, outlook Maximum: nothing added (the 7-Day never moves Fire Activity)
  assert.deepStrictEqual(calc.compute(st).fire.steps, []);
  const quiet = auto({ complex: 0, t3: 0, startsAvg3: 0, escapes: 0 }, { imts: teams(0), crews: crewsAvail(0), outlook: st.outlook });
  assert.strictEqual(calc.compute(quiet).fire.rating, "Minimum");
  // 4+ Type 3 teams on SW incidents: +1
  assert.strictEqual(calc.imtLevels(0, 4), 1); assert.strictEqual(calc.imtLevels(3, 9), 1); assert.strictEqual(calc.imtLevels(5, 0), 2); assert.strictEqual(calc.imtLevels(1, 3), 0);
});

t("The PL uses four elements: Fire Activity 0.40, crews 0.10, 7-Day 0.30, ERCy 0.20 (no IMT availability)", () => {
  const r = calc.compute(auto({ complex: 0, t3: 0, startsAvg3: 0, escapes: 0 }, { imts: teams(0), crews: crewsAvail(0) }));
  assert.deepStrictEqual(r.weights, { fire: 0.4, imt: 0, crews: 0.1, outlook: 0.3, danger: 0.2 });
  assert.strictEqual(r.weightTotal, 1);
  assert.strictEqual(r.elements.find((e) => e.key === "imt").contribution, 0); // no IMT available, still nothing added
  assert.strictEqual(r.elements.find((e) => e.key === "crews").contribution, 0.1); // no crews available: the full crew weight
});

t("IMT and crew levels count only teams and crews busy in the Southwest, never out of area, off rotation or unavailable", () => {
  const fire = { complex: 1, t3: 2, startsAvg3: 0, escapes: 0 }; // demand Low
  const cimts = (list) => list.map(([status, extra]) => ({ type: "CIMT", status, ...(extra || {}) }));
  const crews = (n, status) => Array.from({ length: 20 }, (_, i) => ({ status: i < n ? status : "A" }));
  const step = (imts, cr) => calc.compute(auto(fire, { imts, crews: cr })).fire.steps.map((x) => x.kind);
  assert.deepStrictEqual(step(cimts([["C", { incState: "ID" }], ["C", { incDisp: "NWCC" }], ["O-R"], ["AN"]]), crews(15, "C-O")), []);
  assert.deepStrictEqual(step(cimts([["UE"], ["UE"], ["O-R"], ["O-R"]]), crews(20, "UE")), []);
  assert.deepStrictEqual(step(cimts([["C", { incState: "NM" }], ["C", { incDisp: "AZ-PHC" }], ["AN"], ["AN"]]), crews(0, "A")), ["imt"]);
  assert.deepStrictEqual(step(cimts([["AN"]]), crews(20, "C")), ["crews"]); // every crew committed in SWA: the one crew level
  const r = calc.compute(auto(fire, { imts: cimts([["C", { incState: "ID" }], ["C", { incState: "AZ" }], ["C"]]), crews: crews(5, "C-O") }));
  assert.deepStrictEqual([r.imt.commCimtSw, r.imt.commOut, r.imt.commNoLocation, r.crews.committedSw, r.crews.committedOut], [2, 1, 1, 0, 5]);
});

t("Crews out of area come out of the pool: 20 crews, 5 out of area, 3 committed in the SW → 3 of 15", () => {
  const list = Array.from({ length: 20 }, (_, i) => ({ status: i < 5 ? "C-O" : i < 8 ? "C" : "A" }));
  const c = calc.crewSummary(list, []);
  assert.deepStrictEqual([c.total, c.committedOut, c.pool, c.committedSw, Math.round(c.committedSwShare * 100), c.totalAvail, Math.round(c.ratio * 100)], [20, 5, 15, 3, 20, 12, 80]);
  assert.strictEqual(c.rating, "High"); // 12 of 15 available (80%), not 12 of 20 (60%)
  const all = calc.crewSummary(Array.from({ length: 4 }, () => ({ status: "C-O" })), []);
  assert.deepStrictEqual([all.pool, all.ratio, all.committedSwShare], [0, 0, 0]); // everyone out of area
});

t("A hand-picked override wins over the automatic rating", () => {
  assert.strictEqual(calc.compute(auto({ complex: 3, t3: 5, override: "Low" })).fire.rating, "Low");
});

t("PL2 gate: no fire on the ground holds the PL at 2", () => {
  const st = auto({ complex: 0, t3: 0, startsAvg3: 0, escapes: 0 });
  for (const k in st.outlook.values) st.outlook.values[k] = [4, 4, 4, 4, 4, 4, 4];
  Object.values(st.danger.rows).forEach((x) => (x.ercPct = 98));
  const r = calc.compute(st);
  assert.strictEqual(r.scorePl, 3); assert.strictEqual(r.pl, 2); assert.strictEqual(r.held, true);
  st.fire.startsAvg3 = 3; // a little fire on the ground lifts the hold
  const r2 = calc.compute(st);
  assert.strictEqual(r2.held, false); assert.ok(r2.pl >= 3);
});

t("Old spreadsheet method is still available for comparison", () => {
  assert.strictEqual(calc.oldMethod(seed, "shoulder").pl, 1);
  assert.strictEqual(calc.oldMethod(seed, "season").score, 0.15); // 0.25 in the sheet; the UE crews are left out here
  assert.strictEqual(calc.compute({ ...seed, preset: "standard" }).pl, 1);
});

t("PL forecast: today + 6 days from this morning's 7-Day (Day 1 = today … Day 7), FEMS forecast ERCy when given", () => {
  const st = clone(seed); st.preset = "standard";
  st.outlook.startDate = "2026-11-03";
  for (const k in st.outlook.values) st.outlook.values[k] = [1, 1, 1, 1, 4, 4, 4];
  const f = calc.forecast(st, { today: "2026-11-03" });
  assert.deepStrictEqual(f.map((d) => d.date), ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09"]);
  assert.deepStrictEqual(f.map((d) => d.outlookDay), [1, 2, 3, 4, 5, 6, 7]);
  // Day N uses Days N–7: averages 34.3, 40, 42, 48.75, 60, 60, 60
  assert.deepStrictEqual(f.map((d) => d.ratings.outlook), ["Low", "Moderate", "Moderate", "High", "Maximum", "Maximum", "Maximum"]);
  assert.strictEqual(f[0].pl, calc.compute(st).pl); // Day 1 = today's PL
  // an outlook issued yesterday only covers 6 more days; nothing is made up past its Day 7
  const g0 = calc.forecast(st, { today: "2026-11-04" });
  assert.deepStrictEqual([g0.length, g0[0].outlookDay, g0[g0.length - 1].date], [6, 2, "2026-11-09"]);
  // forecast ERCy for Nov 5: every PSA at the 97th → Extreme
  st.forecastDanger = { "2026-11-05": { rows: Object.fromEntries(Object.keys(st.danger.rows).map((k) => [k, { ercPct: 97 }])), source: "FEMS forecast ERC/BI" } };
  const g = calc.forecast(st, { today: "2026-11-03" });
  assert.strictEqual(g[2].ratings.danger, "Extreme");
  assert.strictEqual(g[3].ratings.danger, g[0].ratings.danger); // Nov 6 has none: latest observed
  assert.ok(g[2].pl <= 2, "no fire on the ground: PL2 at most");
});

t("SWA Type 2IA crews counted or not in crew availability", () => {
  const st = clone(seed);
  st.crews = Array.from({ length: 10 }, () => ({ status: "C" })); // 0 of 10 available
  st.t2iaCrews = Array.from({ length: 10 }, () => ({ status: "A" })); // 10 of 10 available
  assert.strictEqual(calc.compute(st).crews.ratio, 0);               // config default: not counted
  const w = calc.compute(st, { includeT2IA: true }).crews;
  assert.deepStrictEqual([w.ratio, w.t2iaTotal, w.t2iaAvail, w.rating], [0.5, 10, 10, "Moderate"]);
  st.includeT2IA = true;
  assert.strictEqual(calc.compute(st).crews.ratio, 0.5);
  // off season: every IHC UE, Type 2IA crews unavailable (U) → left out too, so counting them adds nothing
  const win = clone(seed);
  win.crews = Array.from({ length: 20 }, () => ({ status: "UE" }));
  win.t2iaCrews = [...Array.from({ length: 12 }, () => ({ status: "U" })), { status: "UE" }];
  const a = calc.compute(win, { includeT2IA: true }), b = calc.compute(win, { includeT2IA: false });
  assert.deepStrictEqual([a.crews.rating, a.crews.notCounted, b.crews.rating, a.score], ["Maximum", true, "Maximum", b.score]);
  // …but in season (IHCs working) unavailable Type 2IA crews still count against availability
  win.crews = Array.from({ length: 20 }, () => ({ status: "A" }));
  assert.strictEqual(calc.compute(win, { includeT2IA: true }).crews.pool, 32); // 20 IHC + 12 U Type 2IA (the UE one is out)
});

t("PL changes only when two scheduled runs in a row agree", () => {
  let pc = calc.confirmPl(null, 1, { now: "d1 am" });                     // first run ever: accepted
  assert.deepStrictEqual([pc.pl, pc.pending], [1, null]);
  pc = calc.confirmPl(pc, 3, { now: "d1 pm" });                            // one run says PL3: waits
  assert.deepStrictEqual([pc.pl, pc.pending.pl, pc.pending.runs, pc.changed], [1, 3, 1, false]);
  pc = calc.confirmPl(pc, 3, { scheduled: false, now: "upload" });         // a run started by an upload doesn't count
  assert.deepStrictEqual([pc.pl, pc.pending.runs], [1, 1]);
  pc = calc.confirmPl(pc, 3, { now: "d2 am" });                            // second scheduled run agrees: changes
  assert.deepStrictEqual([pc.pl, pc.pending, pc.changed, pc.since], [3, null, true, "d2 am"]);
  pc = calc.confirmPl(pc, 2, { now: "d2 pm" }); pc = calc.confirmPl(pc, 3, { now: "d3 am" }); // a one-run dip goes away
  assert.deepStrictEqual([pc.pl, pc.pending], [3, null]);
  pc = calc.confirmPl(pc, 2, { now: "d3 pm" }); pc = calc.confirmPl(pc, 4, { now: "d4 am" }); // two different new PLs don't add up
  assert.deepStrictEqual([pc.pl, pc.pending.pl, pc.pending.runs], [3, 4, 1]);
});

t("Weights in each preset total 1.0", () => {
  for (const p of Object.values(C.weightPresets)) {
    const sum = Object.values(p.weights).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, p.label);
  }
});

t("Two-signal test: leaving PL1 needs two elements adding to the score (tracked, not published)", () => {
  const st = auto({ complex: 0, t3: 0, startsAvg3: 0, escapes: 0 }, { imts: teams(4), crews: crewsAvail(20) });
  Object.values(st.danger.rows).forEach((x, i) => (x.ercPct = i === 0 ? 98 : 45)); // one PSA at 97th+: ERCy High
  st.weights = { fire: 0.4, imt: 0, crews: 0.1, outlook: 0.3, danger: 0.25 }; st.preset = "custom"; // weights where ERCy alone reaches PL2
  let r = calc.compute(st);
  assert.deepStrictEqual([r.pl, r.twoSignal.signals, r.twoSignal.pl], [2, 1, 1]);
  for (const k in st.outlook.values) st.outlook.values[k] = [2, 2, 2, 2, 2, 2, 2]; // 7-Day adds too: two signals
  r = calc.compute(st);
  assert.ok(r.twoSignal.signals >= 2); assert.strictEqual(r.twoSignal.pl, r.pl);
});

t("Off-season quiet: Oct–Mar with ERCy rated Minimum, a little fire stays Minimum; bigger fire, busy IMTs or fire season still count", () => {
  const st = auto({ complex: 0, t3: 1, startsAvg3: 0, escapes: 0 }, { imts: teams(4), crews: crewsAvail(20) }); // one Type 3 fire → demand Low
  Object.values(st.danger.rows).forEach((x) => (x.ercPct = 45));
  st.meta = { ...st.meta, asOf: "2026-12-14T08:00" };
  let f = calc.compute(st).fire;
  assert.deepStrictEqual([f.demand, f.rating, Boolean(f.quiet)], ["Low", "Minimum", true]);
  st.meta.asOf = "2026-06-14T08:00"; // fire season: counts
  assert.strictEqual(calc.compute(st).fire.rating, "Low");
  st.meta.asOf = "2026-12-14T08:00";
  Object.values(st.danger.rows)[0].ercPct = 60; // one PSA at the 50th (SW-12 on Dec 17–21): ERCy still Minimum, still quiet
  assert.strictEqual(calc.compute(st).fire.rating, "Minimum");
  Object.values(st.danger.rows).slice(0, 3).forEach((x) => (x.ercPct = 60)); // 3 PSAs at the 50th: ERCy Low, counts
  assert.strictEqual(calc.compute(st).fire.rating, "Low");
  Object.values(st.danger.rows).slice(0, 3).forEach((x) => (x.ercPct = 45));
  Object.values(st.danger.rows)[0].ercPct = 92; // one PSA at the 90th: ERCy Moderate, counts
  assert.strictEqual(calc.compute(st).fire.rating, "Low");
  Object.values(st.danger.rows)[0].ercPct = 45;
  st.fire = { ...st.fire, t3: 4 }; // Moderate demand: counts even in the off season
  assert.strictEqual(calc.compute(st).fire.rating, "Moderate");
  st.fire = { ...st.fire, t3: 1 }; st.imts = teams(1); // 3 CIMTs on SW incidents: busy, so it counts
  assert.strictEqual(calc.compute(st).fire.rating, "Moderate");
  // FEMS sent no ERC/BI at all (Dec 17, 2026): still quiet, an outage doesn't raise Fire Activity
  st.fire = { ...st.fire, t3: 1 }; st.imts = teams(4);
  Object.values(st.danger.rows).forEach((x) => { x.ercPct = ""; x.ercVal = ""; x.stations = 0; });
  f = calc.compute(st).fire;
  assert.deepStrictEqual([f.rating, Boolean(f.quiet)], ["Minimum", true]);
  assert.ok(calc.isOffSeason("2026-03-31") && !calc.isOffSeason("2026-04-01") && !calc.isOffSeason("2026-09-30") && calc.isOffSeason("2026-10-01"));
});

console.log(`\n${passed} checks passed`);
