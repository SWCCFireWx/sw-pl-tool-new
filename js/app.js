/*
 * SWA Preparedness Level — user interface (everything you see in the browser).
 *
 * HOW IT WORKS, IN ONE PARAGRAPH
 *   The scheduled job (scripts/update-data.mjs) writes data/current.json twice a day. This file loads it into
 *   `state` (one plain object: fire counts, crews, IMTs, 7-Day outlook, ERC/BI…), runs
 *   `result = calc.compute(state)` (js/calc.js, the only place the PL math lives), and draws the page from
 *   `state` and `result`. Nothing here decides a rating: if a number looks wrong, look in js/calc.js or
 *   js/config.js, not here. The site is view-only for everyone (C.viewOnly); only the Fire Activity tab can be
 *   changed, and only in that person's browser (saved in localStorage under STORE_KEY).
 *
 * HOW A TAB IS DRAWN
 *   Each tab has up to three pieces, keyed by its id in VIEWS below (e.g. "crews"):
 *     VIEW.crews()     returns the tab's HTML (headings, tables, input boxes);
 *     SUMMARY.crews()  returns the HTML for the <div id="summary"> inside it (redrawn on every change);
 *     AFTER.crews      a list of functions run after the HTML is on the page (charts, loading extra files).
 *   renderView() puts VIEW[...] on the page; refresh() recomputes `result` and redraws the header and SUMMARY.
 *   Clicks and typing are handled in one place (EVENTS, near the bottom): buttons carry data-act="…",
 *   inputs carry data-path="…" (where in `state` the value goes).
 *
 * MAP OF THIS FILE (search for the line in quotes)
 *   "---------- helpers"            small formatting helpers (esc, fmtDate, chip, pct…)
 *   "---------- state"              loading data/current.json and this browser's edits; view-only mode
 *   "---------- routing"            tabs, the header PL plate, refresh()
 *   "VIEWS" then one section per tab, in tab order:
 *     Outcome (PL table + 7-day PL forecast) · Briefing & Export · Fire Activity · IMTs · Crews · 7-Day ·
 *     PSA ERCy (ERC/BI) · History & Data (+ "calendar": everything archived for one day) · Model & Data ·
 *     Season Review · Data Health · Calculations
 *   "EVENTS"                        every click/typing handler
 *   "import / export"               downloads (Excel, JSON)
 *
 * HELPERS USED EVERYWHERE
 *   head(title, intro)  tab title with an (i) icon holding the intro text;  info(text)  the (i) icon alone;
 *   chip(rating)  a colored rating pill;  esc(text)  makes text safe to put in HTML (always use it for data);
 *   fmtDate(x, withTime)  "Dec 16, 2026";  sec(title, body)  a Season Review section.
 */
(function () {
  "use strict";
  const C = window.PL_CONFIG;
  const calc = window.PL_CALC;
  const Sources = window.PL_SOURCES;
  const Exporter = window.PL_EXPORT;
  const ErcImport = window.PL_ERC_IMPORT;
  const Review = window.PL_REVIEW;
  const NO_PULL = /[?&]nopull\b/.test(location.search);
  const STORE_KEY = "swa-pl-new-state-v1"; // separate from the original sw-pl-tool site on the same github.io address
  const $ = (s, el = document) => el.querySelector(s);

  const VIEWS = [
    { id: "outcome", label: "PL Outcome" },
    { id: "fire", label: "Fire Activity / Complexity", el: "fire" },
    { id: "imt", label: "IMTs" }, // no dot: IMTs aren't a separate PL element (they count inside Fire Activity)
    { id: "crews", label: "Crews", el: "crews" },
    { id: "outlook", label: "7-Day Outlook", el: "outlook" },
    { id: "danger", label: "ERC/BI", el: "danger" },
    { id: "briefing", label: "Briefing & Export" },
    { id: "history", label: "History & Data" },
    { id: "review", label: "Season Review" },
    { id: "model", label: "Model & Data" },
    { id: "calc", label: "Calculations" },
    { id: "health", label: "Data Health" },
  ];

  let state = null;
  let published = null;
  let source = "";
  let result = null;
  let view = "outcome";

  /* ---------- helpers ---------- */
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const pad = (n) => String(n).padStart(2, "0");
  const nowLocal = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmt3 = (n) => (Math.round(n * 1000) / 1000).toFixed(3);
  const fmt2 = (n) => (Math.round(n * 100) / 100).toFixed(2);
  const pct = (n) => `${Math.round(n * 100)}%`;
  const normId = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  function parseDate(s) {
    if (!s) return null;
    const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    const u = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (u) return new Date(+u[3] < 100 ? 2000 + +u[3] : +u[3], +u[1] - 1, +u[2]);
    return null;
  }
  function fmtDate(s, withTime) {
    const d = parseDate(s);
    if (!d) return s ? esc(s) : "—";
    const opts = { month: "short", day: "numeric", year: "numeric" };
    if (withTime && /[T ]\d{2}:\d{2}/.test(s)) Object.assign(opts, { hour: "2-digit", minute: "2-digit", hour12: false });
    return d.toLocaleString("en-US", opts);
  }
  const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  /* Color shows pressure on the PL. For availability (inverted) elements, a Minimum rating pushes the PL up,
     so it takes the color a Maximum rating would have. */
  const INV = { Minimum: "Maximum", Low: "High", Moderate: "Moderate", High: "Low", Maximum: "Minimum" };
  const sev = (r, inverted) => (inverted ? INV[r] || r : r);
  const chip = (r, lg, inverted) => `<span class="chip${lg ? " lg" : ""}" data-r="${esc(sev(r, inverted))}">${esc(r)}</span>`;
  const statusGroup = (list, code) => (list.find((s) => s.code === code) || {}).group || "other";

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
  }

  /* ---------- state ---------- */
  function defaults() {
    const values = {};
    for (const p of C.psas) values[p.id] = [1, 1, 1, 1, 1, 1, 1];
    const rows = {};
    for (const p of C.psas) rows[p.ercId] = { ercVal: "", ercPct: "", biVal: "", biPct: "" };
    return {
      schema: 1, modelVersion: 2,
      meta: { asOf: nowLocal(), preparedBy: "", notes: "", source: "blank" },
      preset: C.defaultPreset, weights: { ...C.weightPresets[C.defaultPreset].weights },
      fire: { rating: "Minimum", complex: 0, t3: 0, updated: "" },
      imts: clone(C.imts).map((t) => ({ incident: "", dateComm: "", remarks: "", ...t })), imtsUpdated: "",
      crews: clone(C.crews), ooaCrews: [], t2iaCrews: [], crewsUpdated: "",
      outlook: { startDate: isoDay(new Date()), values, updated: "" },
      danger: { date: "", rows },
    };
  }
  /* Fills in any setting missing from saved or published data with the defaults, so older files still load. */
  function normalize(s) {
    const d = defaults();
    const out = { ...d, ...s };
    out.meta = { ...d.meta, ...(s.meta || {}) };
    out.fire = { ...d.fire, ...(s.fire || {}) };
    out.outlook = { ...d.outlook, ...(s.outlook || {}), values: { ...d.outlook.values, ...((s.outlook || {}).values || {}) } };
    out.danger = { ...d.danger, ...(s.danger || {}), rows: { ...d.danger.rows, ...((s.danger || {}).rows || {}) } };
    out.weights = { ...d.weights, ...(s.weights || {}) };
    // model v2: one year-round weighting replaces the shoulder/fire-season presets
    if ((s.modelVersion || 1) < 2) { if (out.preset !== "custom") out.preset = C.defaultPreset; out.modelVersion = 2; }
    return out;
  }
  // View-only (js/config.js viewOnly): everyone sees the published data and nothing can be typed in.
  // Adding ?edit to the address unlocks editing in that browser only; it never changes the published data.
  const EDIT = !C.viewOnly || /[?&]edit(?:=|&|$)/.test(location.search);
  // Tabs anyone can change in view-only mode (C.editableTabs). Those changes are kept in this browser only
  // ("mine"), on top of the published data: Fire Activity counts and rating until the next scheduled run,
  // They never change the published PL.
  const EDIT_TABS = new Set(C.viewOnly && !EDIT ? C.editableTabs || [] : []);
  const MINE_KEY = `${STORE_KEY}-mine`;
  const MINE_FIRE = ["complex", "t3", "startsAvg3", "escapes", "override"];
  let mine = null;
  const mineActive = () => Boolean(mine && mine.fire);
  /* "Mine" = the Fire Activity edits one person made in their own browser. Saved, re-applied on top of the
     published data, and dropped automatically when a newer scheduled run comes in. */
  function storeMine() { try { if (mineActive()) localStorage.setItem(MINE_KEY, JSON.stringify(mine)); else localStorage.removeItem(MINE_KEY); } catch (e) { /* storage unavailable */ } }
  function loadMine() { if (!EDIT_TABS.size) return; try { mine = JSON.parse(localStorage.getItem(MINE_KEY) || "null"); } catch (e) { mine = null; } }
  function applyMine() {
    if (!mine) return;
    if (mine.fire && mine.fireBase !== (state.meta || {}).asOf) { delete mine.fire; delete mine.fireBase; storeMine(); } // a new run came in
    if (mine.fire) for (const k of MINE_FIRE) if (k in mine.fire) state.fire[k] = mine.fire[k];
    if (mineActive()) state.meta.editedAt = mine.savedAt; else mine = null;
  }
  function saveMine() {
    const pub = published ? normalize(clone(published)) : defaults();
    mine = mine || {};
    const pf = pub.fire || {}, f = {};
    for (const k of MINE_FIRE) if (state.fire[k] !== undefined && state.fire[k] !== "" && state.fire[k] !== pf[k]) f[k] = state.fire[k];
    if (Object.keys(f).length) { mine.fire = f; mine.fireBase = state.meta.asOf; } else { delete mine.fire; delete mine.fireBase; }
    mine.savedAt = nowLocal();
    storeMine();
    if (mineActive()) state.meta.editedAt = mine.savedAt; else { delete state.meta.editedAt; mine = null; }
  }
  function clearMine() {
    mine = null; storeMine();
    state = published ? normalize(clone(published)) : defaults();
    renderView(); toast("Your changes cleared: showing the published PL");
  }
  /* The bar that says "you're looking at your own edits" with a button to go back to the published data. */
  function mineBar() {
    if (!mineActive()) return `<div id="mine-bar" hidden></div>`;
    const pubPl = published ? ((published.plConfirm || {}).pl || calc.compute(normalize(clone(published))).pl) : "–";
    const what = [];
    if (mine.fire) what.push(mine.fire.override ? `Fire Activity set to ${esc(mine.fire.override)}` : "Fire Activity counts changed");
    return `<div id="mine-bar" class="mine-bar no-print"><span><b>Your changes, in this browser only:</b> ${what.join("; ")} → PL${result ? result.pl : ""}. The published PL is <b>PL${pubPl}</b>.${mine.fire ? " Fire Activity changes end at the next scheduled run." : ""}</span><button class="btn" data-act="mine-clear">Clear my changes</button></div>`;
  }
  function save(auto) {
    if (!EDIT) { if (!auto && EDIT_TABS.has(view)) saveMine(); renderFooter(); return; }
    if (!auto) state.meta.editedAt = nowLocal(); // a person changed something
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); source = "local"; } catch (e) { /* storage unavailable */ }
    renderFooter();
  }
  /* Reads data/current.json (written by the scheduled job). PL_SEED is only used by tests/offline copies. */
  async function loadPublished() {
    if (window.PL_SEED) return clone(window.PL_SEED);
    try {
      const r = await fetch("data/current.json", { cache: "no-store" });
      if (r.ok) return await r.json();
      const s = await fetch("data/seed.json", { cache: "no-store" }); // new repository, before the first run
      if (s.ok) return await s.json();
    } catch (e) { /* offline or file:// */ }
    return null;
  }
  /* Bring in auto-pulled sections from the published file when they are newer than what this browser has. */
  function mergeNewer(pub) {
    const took = [];
    if (!pub) return took;
    if (pub.outlook && (pub.outlook.startDate || "") > (state.outlook.startDate || "")) { state.outlook = clone(pub.outlook); took.push("7-Day outlook"); }
    const dKey = (d) => `${(d && d.date) || ""}|${(d && d.fetchedAt) || ""}`;
    if (pub.danger && dKey(pub.danger) > dKey(state.danger)) { state.danger = clone(pub.danger); took.push("ERC/BI"); }
    const newer = (k) => ((pub[k] || {}).fetchedAt || "") > ((state[k] || {}).fetchedAt || "");
    if (newer("crewsSource")) { Object.assign(state, clone({ crews: pub.crews, ooaCrews: pub.ooaCrews || [], t2iaCrews: pub.t2iaCrews || [], crewsUpdated: pub.crewsUpdated, crewsSource: pub.crewsSource })); took.push("crews"); }
    if (((pub.fire || {}).fetchedAt || "") > ((state.fire || {}).fetchedAt || "")) { state.fire = clone(pub.fire); took.push("fire activity"); }
    if (newer("imtsSource")) { Object.assign(state, clone({ imts: pub.imts, imtsUpdated: pub.imtsUpdated, imtsSource: pub.imtsSource })); took.push("IMTs"); }
    // archive-only sections and the "as of" time always follow the newest published run
    for (const k of ["fireStarts", "raws", "femsNfdr"]) if (newer(k)) state[k] = clone(pub[k]);
    if (((pub.forecast || {}).issued || "") > ((state.forecast || {}).issued || "")) { state.forecast = clone(pub.forecast); state.forecastDanger = clone(pub.forecastDanger || {}); }
    if (((pub.actualPl || {}).checkedAt || "") > ((state.actualPl || {}).checkedAt || "")) state.actualPl = clone(pub.actualPl);
    if (pub.meta && (pub.meta.asOf || "") > (state.meta.asOf || "")) {
      state.meta.asOf = pub.meta.asOf; state.meta.source = pub.meta.source;
      if (!took.length) took.push("data");
    }
    return took;
  }
  /* ERC/BI percentile breakpoints (data/erc_bi_breakpoints.csv, edited by hand): used when an ERC/BI file is worked out here. */
  async function loadBreakpoints() {
    const N = window.PL_NFDRS;
    if (!N) return;
    try {
      const text = window.PL_BREAKPOINTS_CSV || (await (await fetch("data/erc_bi_breakpoints.csv", { cache: "no-store" })).text());
      N.setBreakpoints(N.readBreakpointsCsv(text), "data/erc_bi_breakpoints.csv");
    } catch (e) { /* keep the built-in breakpoints */ }
  }
  /* Light / dark mode: Auto (the device setting) → Light → Dark, remembered in this browser. */
  function setupTheme() {
    const btn = document.getElementById("theme-btn");
    if (!btn) return;
    const KEY = "swa-pl-theme", ORDER = ["auto", "light", "dark"], LABEL = { auto: "◐ Auto", light: "☀ Light", dark: "☾ Dark" };
    let mode = "auto";
    try { const t = localStorage.getItem(KEY); if (t === "light" || t === "dark") mode = t; } catch (e) { /* storage unavailable */ }
    const apply = () => {
      if (mode === "auto") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", mode);
      btn.textContent = LABEL[mode];
      btn.title = mode === "auto" ? "Following this device's light/dark setting. Click for light mode." : mode === "light" ? "Light mode. Click for dark mode." : "Dark mode. Click to follow this device's setting.";
    };
    btn.addEventListener("click", () => {
      mode = ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length];
      try { if (mode === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, mode); } catch (e) { /* storage unavailable */ }
      apply();
    });
    apply();
  }
  /* Start-up: load breakpoints and published data, apply this browser's edits, draw the page. */
  async function init() {
    await loadBreakpoints();
    published = await loadPublished();
    let local = null;
    if (EDIT) { try { local = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (e) { local = null; } }
    if (!EDIT) { state = published ? normalize(clone(published)) : defaults(); source = "view"; document.body.classList.add("view-only"); loadMine(); applyMine(); }
    else if (local) {
      state = normalize(local); source = "local";
      const took = mergeNewer(published);
      if (took.length) { save(true); setTimeout(() => toast(`Updated to the ${fmtDate(state.meta.asOf, true)} run`), 300); }
    } else if (published) { state = normalize(clone(published)); source = "published"; }
    else { state = defaults(); source = "blank"; }
    renderTabs();
    route();
    window.addEventListener("hashchange", route);
    document.addEventListener("input", onInput);
    document.addEventListener("change", onInput);
    document.addEventListener("click", onClick);
    setupTheme();
    document.addEventListener("keydown", onKey);
    document.addEventListener("dragover", (e) => { const z = e.target.closest && e.target.closest("#erc-drop"); if (z) { e.preventDefault(); z.classList.add("over"); } });
    document.addEventListener("dragleave", (e) => { const z = e.target.closest && e.target.closest("#erc-drop"); if (z) z.classList.remove("over"); });
    document.addEventListener("drop", (e) => { const z = e.target.closest && e.target.closest("#erc-drop"); if (z) { e.preventDefault(); z.classList.remove("over"); importErcFile(e.dataTransfer.files[0]); } });
    autoPull();
    // a page left open picks up each scheduled run (8 AM / 9 PM) without a reload
    setInterval(async () => {
      const pub = await loadPublished();
      if (!pub) return;
      published = pub;
      const took = !EDIT || (source === "published" && !(state.meta && state.meta.editedAt)) ? (state = normalize(clone(pub)), applyMine(), ["data"]) : mergeNewer(pub);
      if (took.length) { save(true); renderView(); toast(`Updated to the ${fmtDate(state.meta.asOf, true)} run`); }
    }, 30 * 60 * 1000);
  }

  /* ---------- live pulls ---------- */
  const todayIso = () => isoDay(new Date());
  /* Optional: refresh the 7-Day outlook straight from NPSG when the published one is from an earlier day. */
  function autoPull() {
    if (!C.autoData.pullOnLoad || !Sources || NO_PULL) return;
    if ((state.outlook.startDate || "") < todayIso()) pullOutlook(true);
  }
  async function pullOutlook(quiet) {
    setPullStatus("outlook", "Pulling the 7-Day product from NPSG…", "muted");
    try {
      const o = await Sources.fetchOutlook();
      state.outlook = o; save(true);
      pullStatus.outlook = "";
      if (view === "outlook") renderView(); else refresh();
      toast(`7-Day outlook updated (Day 1 ${fmtDate(o.startDate)})`);
    } catch (e) {
      const took = mergeNewer(await loadPublished());
      if (took.includes("7-Day outlook")) { save(true); renderView(); }
      setPullStatus("outlook", `Live pull failed: ${esc(e.message)} The source may not allow direct requests from this page; the scheduled job pulls it for everyone.${took.includes("7-Day outlook") ? " Loaded the copy saved by the scheduled job instead." : ""}`, quiet ? "muted" : "warn");
    }
  }
  function setPath(path, value) {
    const parts = path.split(".");
    let o = state;
    while (parts.length > 1) { const k = parts.shift(); o = o[k] = o[k] ?? {}; }
    o[parts[0]] = value;
  }

  /* ---------- routing / top-level render ---------- */
  function route() {
    const h = location.hash.replace("#", "");
    view = VIEWS.some((v) => v.id === h) ? h : "outcome";
    renderView();
    window.scrollTo({ top: 0 });
  }
  function renderTabs() {
    $("#tabs").innerHTML = VIEWS.map((v) =>
      `<a class="tab" href="#${v.id}" data-view="${v.id}">${v.el ? `<i class="dot" data-el="${v.el}"></i>` : ""}${esc(v.label)}${v.id === "health" ? `<span class="hbadge" id="health-badge" hidden></span>` : ""}</a>`).join("");
  }
  /* The PL that stands: the job's confirmed PL (it only changes when two scheduled runs agree) unless someone
     has edited data in this browser, in which case the calculated PL for those edits. */
  const confirm = () => (state.plConfirm && state.plConfirm.pl && !(state.meta && state.meta.editedAt) ? state.plConfirm : null);
  const shownPl = () => (confirm() ? confirm().pl : result.pl);
  function pendingNote() {
    const c = confirm();
    if (!c || c.pl === result.pl) return "";
    const need = Math.max(1, ((C.plConfirm || {}).runsToAgree || 2) - ((c.pending || {}).runs || 0));
    return `<p class="pending-note"><b>Calculated PL${result.pl}</b> on the latest data. The PL stays <b>PL${c.pl}</b> until ${need === 1 ? "the next scheduled run agrees" : `${need} more scheduled runs agree`} (8 AM and 9 PM Mountain), so one odd update can't move it.</p>`;
  }
  function refresh() {
    result = calc.compute(state);
    const mb = $("#mine-bar"); if (mb) mb.outerHTML = mineBar();
    const plate = $("#hdr-plate");
    plate.dataset.pl = shownPl();
    $("#hdr-pl").textContent = shownPl();
    $("#hdr-score").textContent = shownPl() !== result.pl ? `${fmt3(result.score)} · calc. PL${result.pl}` : fmt3(result.score);
    const edited = state.meta.editedAt && state.meta.editedAt > (state.meta.asOf || "") ? ` · your edits ${fmtDate(state.meta.editedAt, true)}` : "";
    $("#hdr-asof").textContent = `As of ${fmtDate(state.meta.asOf, true).replace(/<[^>]+>/g, "")}${edited} · ${presetLabel()}`;
    document.title = `PL${shownPl()} · SWA Preparedness Level`;
    for (const a of document.querySelectorAll(".tab")) {
      a.setAttribute("aria-current", a.dataset.view === view ? "page" : "false");
      const dot = a.querySelector(".dot");
      if (dot) {
        const el = result.elements.find((e) => e.key === dot.dataset.el);
        dot.dataset.r = sev(el.rating, el.inverted);
        dot.title = `${el.name}: ${el.rating}`;
      }
    }
    const s = $("#summary");
    if (s && SUMMARY[view]) s.innerHTML = SUMMARY[view]();
    for (const fn of AFTER[view] || []) fn();
    lockForViewing();
    refreshHealthBadge();
  }
  function renderView() {
    result = calc.compute(state);
    $("#main").innerHTML = mineBar() + VIEW[view]();
    refresh();
    renderFooter();
    lockForViewing();
    if (view === "outlook") loadPsaMap();
  }
  /* PSA reference map, drawn from the current NPSG PSA boundaries the scheduled job saves (data/psa_boundaries.json) */
  let psaBounds = null;
  async function loadPsaMap() {
    const box = document.getElementById("psa-map"); if (!box) return;
    if (!psaBounds) {
      try { const r = await fetch(`data/psa_boundaries.json?t=${Date.now()}`, { cache: "no-store" }); if (!r.ok) throw new Error(r.status); psaBounds = await r.json(); }
      catch (e) { box.innerHTML = `<p class="muted small">The PSA map appears after the next scheduled update saves the current boundaries (data/psa_boundaries.json).</p>`; return; }
    }
    const el = document.getElementById("psa-map"); if (el) el.innerHTML = psaMapSvg(psaBounds);
  }
  function psaMapSvg(data) {
    const P = data.psas || {}, keys = C.psas.map((p) => p.ercId).filter((k) => P[k]);
    const pts = keys.flatMap((k) => P[k].flat());
    if (!pts.length) return `<p class="muted small">No PSA boundaries saved yet.</p>`;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const kx = Math.cos(((y0 + y1) / 2) * Math.PI / 180), W = 900, pad = 12;
    const sc = (W - 2 * pad) / ((x1 - x0) * kx), H = Math.round((y1 - y0) * sc + 2 * pad);
    const X = (lon) => pad + (lon - x0) * kx * sc, Y = (lat) => pad + (y1 - lat) * sc;
    const ringArea = (r) => r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
    const centroid = (r) => { const A = ringArea(r) || 1e-9; let cx = 0, cy = 0;
      r.forEach((p, i) => { const q = r[(i + 1) % r.length], f = p[0] * q[1] - q[0] * p[1]; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f; });
      return [cx / (6 * A), cy / (6 * A)]; };
    const name = Object.fromEntries(C.psas.map((p) => [p.ercId, p.name]));
    const shapes = keys.map((k, n) => {
      const d = P[k].map((r) => `M${r.map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("L")}Z`).join("");
      const big = P[k].slice().sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))[0];
      const [cx, cy] = centroid(big);
      return { k, d, cx: X(cx), cy: Y(cy), n };
    });
    const border = x0 < -109.045 && x1 > -109.045 ? `<line x1="${X(-109.045)}" x2="${X(-109.045)}" y1="${Y(Math.min(37, y1))}" y2="${Y(Math.max(31.33, y0))}" class="psa-state"/>` : "";
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Map of the Southwest Area PSAs, current boundaries">
      ${shapes.map((s) => `<path d="${s.d}" class="psa-shape${s.n % 2 ? " alt" : ""}" fill-rule="evenodd"><title>${esc(s.k)} · ${esc(name[s.k])}</title></path>`).join("")}
      ${border}
      ${shapes.map((s) => `<text x="${s.cx.toFixed(1)}" y="${s.cy.toFixed(1)}" class="psa-lbl" text-anchor="middle">${esc(s.k)}</text><text x="${s.cx.toFixed(1)}" y="${(s.cy + 14).toFixed(1)}" class="psa-sub" text-anchor="middle">${esc(name[s.k] || "")}</text>`).join("")}
    </svg><p class="muted small">Current NPSG PSA boundaries${data.fetchedAt ? `, checked ${esc(fmtDate(data.fetchedAt.slice(0, 10)))}` : ""}. The dashed line is the Arizona / New Mexico border.</p>`;
  }
  // In view-only mode: everything that would change data is hidden or switched off. Viewing controls
  // (Season Review range and trial, History calendar and grouping, the Type 2IA comparison) stay usable.
  const VIEW_OK = /^(rv-|hist-|cal-|t2ia-|f-brief)/;
  const EDIT_ACTS = new Set(["add-crew", "add-imt", "bulk-ask", "bulk-do", "del-row", "fire-auto", "paste-7day", "paste-nfdrs", "pull-outlook", "reset-ask", "reset-do", "copy-json"]);
  /* View-only mode: disables every input on tabs that aren't in C.editableTabs. */
  function lockForViewing(root = document.getElementById("main")) {
    if (EDIT || !root) return;
    if (EDIT_TABS.has(view)) return; // changeable here, in this browser only
    for (const el of root.querySelectorAll("input, select, textarea")) {
      if (VIEW_OK.test(el.id || "") || el.closest("[data-viewable]")) continue;
      el.disabled = true;
    }
    for (const b of root.querySelectorAll("[data-act]")) if (EDIT_ACTS.has(b.dataset.act)) b.hidden = true;
    for (const b of root.querySelectorAll(".sf-cell")) b.disabled = true;
    for (const el of root.querySelectorAll(".upload-panel, .edit-only, details.help.paste")) el.hidden = true;
  }
  function renderFooter() {
    const msg = {
      local: "Showing your edits, saved in this browser. Other people see their own copy until data is published to data/current.json.",
      published: "Showing published data from data/current.json. Edits you make are saved in this browser.",
      blank: "No published data found. Starting from a blank form; edits are saved in this browser.",
      view: "View-only: showing the published data from the scheduled updates (8 AM and 9 PM Mountain).",
    }[source];
    const f = $("#foot-source"); if (f) f.textContent = msg;
  }
  const imtRuleText = (K) => (K.imtLevels || []).map((l) => `+${l.levels} level${l.levels > 1 ? "s" : ""} at ${[l.cimt ? `${l.cimt}+ CIMTs` : "", l.t3 ? `${l.t3}+ Type 3 teams` : ""].filter(Boolean).join(" or ")}`).join(", ");
  const presetLabel = () => state.preset === "custom" ? "Custom weights" : (C.weightPresets[state.preset] || {}).label || "";

  // (i) in a circle: hover, tap or focus it to see what the section is.
  const info = (text, label = "About this section") => `<span class="info" tabindex="0" role="button" aria-label="${esc(label)}"><span class="info-i" aria-hidden="true">i</span><span class="info-tip" role="tooltip">${text}</span></span>`;
  const head = (title, lede, extra = "") => `
    <div class="view-head"><div class="view-title"><h2${lede ? ' class="has-info"' : ""}><span>${title}</span>${lede ? info(lede) : ""}</h2></div>${extra}</div>`;
  const updatedText = (value, label = "Updated") => value ? `<div class="updated-text"><span>${label}</span><b>${esc(fmtDate(value, /T/.test(String(value))))}</b></div>` : "";
  const updatedField = (path, value, label = "Updated") => `
    <label class="field"><span>${label}</span><input type="datetime-local" id="f-${path.replace(/\W/g, "-")}" data-path="${path}" value="${esc(value)}"></label>`;

  /* Archived crew rating as it should read: in the off season (no IHCs in the Southwest pool) crews add nothing, shown
     as Maximum. Runs archived before the fixes stored Minimum there (before Dec 8 for the published rating, before Dec 16
     with Type 2IA counted). which: "" (published), "with" or "without" Type 2IA. */
  const crewsRatingShown = (run, which = "") => {
    const v = which === "with" ? run.crews_rating_with_t2ia : which === "without" ? run.crews_rating_without_t2ia : run.crews_rating;
    if (!run || run.crews_counted !== "no") return v || "";
    return "Maximum";
  };
  /* ================= VIEWS ================= */
  const VIEW = {};
  const SUMMARY = {};
  const AFTER = {};

  /* ---------- Outcome ---------- */
  VIEW.outcome = () => `
    ${head("Preparedness Level outcome", "Each element gets an adjective rating. The rating's multiplier times the element's weight is its contribution; contributions add up to the PL score.")}
    ${femsAlert(true)}
    ${(() => { const fp = femsProblems().length, bad = healthChecks().filter((x) => x.level === "bad" && x.area !== "FEMS" && !(fp && /ERC|RAWS|weather/i.test(x.area))); return bad.length ? `<p class="warn health-banner">${bad.length} data problem${bad.length > 1 ? "s" : ""}: ${esc(bad[0].area)}${bad.length > 1 ? " and more" : ""}. See <a href="#health">Data Health</a>.</p>` : ""; })()}
    <section class="panel" id="summary"></section>
    <section class="panel" id="pl-forecast">${forecastPanel()}</section>`;
  /* PL forecast: Day 1 (today) to Day 7, from this morning's 7-Day outlook (see calc.forecast). */
  function forecastDays() { return calc.forecast(state, { today: todayIso() }); }
  const dayName = (iso, lead) => (lead === 0 ? "Today" : lead === 1 ? "Tomorrow" : new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }));
  const shortDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  // A one-sentence summary a non-specialist can read.
  function forecastSentence(f) {
    if (!f.length) return "";
    const first = f[0].pl, last = f[f.length - 1];
    const changes = [];
    for (let i = 1; i < f.length; i++) if (f[i].pl !== f[i - 1].pl) changes.push(f[i]);
    if (!changes.length) return `The PL is expected to stay at <b>PL${first}</b> through ${shortDate(last.date)}.`;
    const why = (d, prev) => {
      const up = d.pl > prev.pl, rs = ["Minimum", "Low", "Moderate", "High", "Maximum", "Extreme"], i = (r) => rs.indexOf(r);
      const moved = [];
      if (i(d.ratings.outlook) !== i(prev.ratings.outlook)) moved.push(`fire potential ${i(d.ratings.outlook) > i(prev.ratings.outlook) ? "rises" : "eases"}`);
      if (i(d.ratings.danger) !== i(prev.ratings.danger)) moved.push(`fire danger ${i(d.ratings.danger) > i(prev.ratings.danger) ? "rises" : "eases"}`);
      if (i(d.ratings.fire) !== i(prev.ratings.fire)) moved.push(`the fire workload ${i(d.ratings.fire) > i(prev.ratings.fire) ? "grows" : "eases"}`);
      return `${up ? "rising" : "dropping"} to <b>PL${d.pl}</b> on ${shortDate(d.date)}${moved.length ? ` as ${moved.join(" and ")}` : ""}`;
    };
    const parts = changes.slice(0, 3).map((d) => why(d, f[f.indexOf(d) - 1]));
    return `The PL is expected to start at <b>PL${first}</b>, ${parts.join(", then ")}.`;
  }
  /* PL Outcome: the 7-day PL forecast cards (calc.forecast uses the 7-Day outlook and observed ERC/BI). */
  function forecastPanel() {
    const f = forecastDays();
    const a = state.actualPl;
    const fd = state.forecastDanger || {};
    const o = state.outlook || {};
    const today = todayIso();
    const plain = (r) => esc(r === "Extreme" ? "Extreme" : r);
    const card = (d) => `<div class="fc-day${d.lead === 0 ? " today" : ""}" title="PL score ${fmt3(d.score)}${d.held ? " (held at PL2: no fires on the ground)" : ""}">
        <div class="fc-date"><b>${dayName(d.date, d.lead)}</b><span>${fmtDate(d.date).replace(/, \d{4}$/, "")}</span></div>
        <div class="fc-dayno">Day ${d.outlookDay} of the 7-Day</div>
        <div class="fc-pl" data-pl="${d.pl}">PL ${d.pl}</div>
        <dl class="fc-els">
          <div><dt>Fire workload</dt><dd>${chip(d.ratings.fire)}</dd></div>
          <div><dt>Fire potential</dt><dd>${chip(d.ratings.outlook)}</dd></div>
          <div><dt>Fire danger</dt><dd>${chip(d.ratings.danger)}</dd></div>
        </dl>
        ${d.held ? `<p class="fc-note">Held at PL2: PL3 and up need fires on the ground</p>` : ""}
      </div>`;
    const issuedNote = o.startDate && o.startDate !== today
      ? `<p class="warn small">This morning's 7-Day isn't in yet, so this uses the one issued ${fmtDate(o.startDate)} (today is its Day ${f.length ? f[0].outlookDay : "?"}) and covers only the days it still reaches.</p>` : "";
    return `<div class="panel-head"><h3>PL forecast for the next 7 days</h3>${a && a.pl ? `<span class="small">Official SW PL today: <b>PL${a.pl}</b> <span class="muted">(${esc(a.source.replace(/ \(.*\)$/, ""))}${a.asOf ? `, ${fmtDate(a.asOf, true)}` : ""})</span></span>` : ""}</div>
      <p class="fc-sentence">${forecastSentence(f)}</p>
      ${issuedNote}
      <div class="fc-strip">${f.map(card).join("")}</div>
      <details class="help"><summary>How this forecast is made</summary>
        <ul class="small">
          <li><b>Fire workload:</b> today's fires, IMTs and crews, kept the same every day (they can't be forecast).</li>
          <li><b>Fire potential:</b> this morning's 7-Day Fire Potential Outlook for that day (Day 1 is today).</li>
          <li><b>Fire danger:</b> the FEMS ERC forecast for that day${Object.keys(fd).length ? "" : " (none right now, so today's values are used)"}.</li>
        </ul>
        <p class="muted small">A forecast, not the official PL. Each one is saved and checked against the official PL in Season Review.</p></details>`;
  }
  SUMMARY.outcome = () => {
    const r = result;
    const bounds = C.plLevels.map((l, i) => [l.min, (C.plLevels[i + 1] || { min: 1 }).min]);
    const seg = bounds.map(([a, b], i) => `<div class="scale-seg${r.pl === i + 1 ? " on" : ""}" data-pl="${i + 1}" style="width:${(b - a) * 100}%">PL${i + 1}</div>`).join("");
    const pos = Math.max(0, Math.min(1, r.score)) * 100;
    const ticks = [0, ...C.plLevels.slice(1).map((l) => l.min), 1].map((t) => `<span style="left:${t * 100}%">${t}</span>`).join("");
    const updated = { fire: [state.fire.updated, true], imt: [state.imtsUpdated, true], crews: [state.crewsUpdated, true],
      outlook: [state.outlook.startDate, false], danger: [state.danger.date, false] };
    const groups = [["occurring", "What is occurring (within the Southwest Area)"], ["could", "What could occur"]];
    const viewFor = { fire: "fire", imt: "imt", crews: "crews", outlook: "outlook", danger: "danger" };
    const rows = groups.map(([g, label]) => `<tr class="group-row"><td colspan="5">${label}</td></tr>` +
      r.elements.filter((e) => e.group === g && (e.inPl !== false || e.weight)).map((e) => `
        <tr data-r="${sev(e.rating, e.inverted)}">
          <td class="el-name"><a href="#${viewFor[e.key]}">${esc(e.name)}</a>${e.notCounted ? `<div class="muted small">${esc(e.notCounted)}</div>` : e.inverted ? `<div class="muted small">${e.weight ? "Inverted scale: less available, higher PL" : "Counted inside Fire Activity (resources busy in the Southwest)"}</div>` : ""}</td>
          <td>${chip(e.rating, false, e.inverted)}</td>
          <td class="num">${fmt2(e.weight)}</td>
          <td><div class="contrib"><div class="track" title="${fmt3(e.contribution)} of ${fmt2(e.weight)}">
            <div class="cap" style="width:${e.weight * 100}%"></div><div class="fill" style="width:${e.contribution * 100}%"></div></div>
            <b>${fmt3(e.contribution)}</b></div></td>
          <td class="small muted">${fmtDate(...updated[e.key])}</td>
        </tr>`).join("")).join("");
    const held = r.held ? `<p class="warn"><b>Held at PL${r.pl}.</b> The score alone gives PL${r.scorePl}, but PL3 and above need fire on the ground and Fire Activity is Minimum.</p>` : "";
    const wWarn = Math.abs(r.weightTotal - 1) > 0.001 ? `<p class="warn">Weights add up to ${fmt2(r.weightTotal)}, not 1.00. Adjust them under Model &amp; Data.</p>` : "";
    return `
      <div class="panel-head"><h3>PL${shownPl()} &nbsp;·&nbsp; score ${fmt3(r.score)}${shownPl() !== r.pl ? ` <span class="muted small">(calculated PL${r.pl})</span>` : ""}</h3><span class="tag">${esc(presetLabel())}</span></div>
      ${pendingNote()}
      <div class="scale"><div class="scale-bar">${seg}<div class="scale-marker" style="left:${pos}%"><span style="${pos < 4 ? "left:0;transform:none" : pos > 96 ? "left:auto;right:0;transform:none" : ""}">${fmt3(r.score)}</span></div></div>
        <div class="scale-ticks">${ticks}</div></div>
      ${held}${wWarn}
      <div class="table-wrap"><table>
        <thead><tr><th>Element</th><th>Adjective rating</th><th class="num">Max contribution</th><th>Actual contribution</th><th>Data date</th></tr></thead>
        <tbody>${rows}
          <tr class="total-row"><td>PL score</td><td>PL${r.pl}${r.held ? " (held)" : ""}</td><td class="num">${fmt2(r.weightTotal)}</td><td><b>${fmt3(r.score)}</b></td><td></td></tr>
        </tbody></table></div>`;
  };
  AFTER.outcome = [() => { const b = $("#f-brief"); if (b) b.value = briefText(); }];
  function briefText() { return Exporter ? Exporter.briefingText(state, result) : ""; }

  /* ---------- Briefing & Export ---------- */
  VIEW.briefing = () => `
    <div class="no-print">
    ${head("Briefing &amp; Export", "A one-page PL briefing built from the current data. Save it as a PDF or download the Excel workbook to attach to an email.")}
    <section class="panel export-panel">
      <div class="export-grid">
        <div class="export-item">
          <h3>PDF</h3>
          <p class="muted small">Opens your browser's print window. Choose <b>Save as PDF</b> as the printer.</p>
          <button class="btn primary" data-act="print">Save briefing as PDF</button>
        </div>
        <div class="export-item">
          <h3>Excel</h3>
          <p class="muted small">Workbook with PL outcome, 7-Day, PSA ERC, IMT, crew and fire activity sheets.</p>
          <button class="btn primary" data-act="xlsx">Download Excel workbook</button>
        </div>
        <div class="export-item">
          <h3>Email</h3>
          <p class="muted small">Opens a draft in your mail app with the summary in the body. Attach the PDF or Excel file you saved.</p>
          <div class="btn-row"><button class="btn" data-act="email">Open email draft</button><button class="btn" data-act="copy-brief">Copy summary</button></div>
        </div>
        <div class="export-item" id="latest-files" hidden>
          <h3>Latest scheduled report</h3>
          <p class="muted small" id="latest-when">Made automatically with each scheduled update.</p>
          <div class="btn-row"><a class="btn" href="reports/SWA_PL_latest.pdf" download>PDF</a><a class="btn" href="reports/SWA_PL_latest.xlsx" download>Excel</a></div>
        </div>
      </div>
      <textarea id="f-brief" class="visually-hidden" readonly tabindex="-1" aria-hidden="true"></textarea>
    </section>
    </div>
    <div id="summary"></div>`;
  SUMMARY.briefing = () => {
    const r = result;
    const n = r.danger.count;
    const ercRows = C.psas.map((p) => {
      const x = state.danger.rows[p.ercId] || {};
      const cell = (v) => { const b = binOf(v); return `<td class="num${b === "" ? "" : " bin"}" data-bin="${b}">${esc(pctLabel(v))}</td>`; };
      return `<tr><td class="psa-id">${p.ercId}</td><td class="psa-name">${esc(p.name)}</td>${cell(x.ercPct)}<td class="num">${esc(showVal(x.ercVal))}</td>${cell(x.biPct)}<td class="num">${esc(showVal(x.biVal))}</td></tr>`;
    }).join("");
    const f = r.fire, m = r.imt, c = r.crews;
    const fc = (() => { try { return forecastDays(); } catch (e) { return []; } })();
    const a = state.actualPl || {};
    const imtLv = f.steps.filter((x) => x.kind === "imt").length, crewLv = f.steps.some((x) => x.kind === "crews");
    const fs1 = state.fireStarts, y = fs1 && fs1.daily && fs1.daily[fs1.to];
    return `<article class="report">
      <header class="rep-band">
        <div class="rep-title"><p class="rep-eyebrow">Southwest Area · Predictive Services</p>
          <h2>Preparedness Level Briefing</h2>
          <p class="rep-meta">${fmtDate(state.meta.asOf, true)} · ${esc(presetLabel())}${a.pl ? ` · Official SW PL today: <b>PL${a.pl}</b>` : ""}</p></div>
        <div class="pl-plate rep-plate" data-pl="${shownPl()}"><span class="pl-big"><span class="pl-label">PL</span><span class="pl-num">${shownPl()}</span></span><span class="pl-score">Score <b>${fmt3(r.score)}</b></span></div>
      </header>
      ${fc.length ? `<section class="rep-sec"><h3 class="rep-h">Next 7 days</h3>
        <p class="rep-lead">${forecastSentence(fc)}</p>
        <div class="rep-days">${fc.map((d) => `<div class="rep-day" data-pl="${d.pl}"><span class="d">${d.lead === 0 ? "Today" : esc(new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }))}</span><span class="n">PL${d.pl}</span><span class="t">${+d.date.slice(5, 7)}/${+d.date.slice(8)}</span></div>`).join("")}</div></section>` : ""}
      <section class="rep-sec"><h3 class="rep-h">How today's PL adds up</h3>${SUMMARY.outcome()}</section>
      <section class="rep-sec rep-facts">
        <div><h3>Fire Activity / Complexity ${chip(f.rating)}</h3><p class="small">${f.complex} complex (T2+), ${f.t3} Type 3 · ${f.startsAvg ?? "–"} new starts/day (3-day avg) · ${f.escapes ?? 0} escapes.</p>
          <p class="small">IMTs on SW incidents: ${m.commCimtSw} CIMT, ${m.commT3Sw} Type 3${imtLv ? ` → <b>+${imtLv}</b>` : ""} · crews ${crewLv ? "<b>+1</b>" : "no level"}.</p></div>
        <div><h3>Crews ${chip(c.rating, false, true)}</h3><p class="small">${c.pool ? `${c.totalAvail} of ${c.pool} crews in the Southwest available (${pct(c.ratio)}) · ${c.committedSw} committed in the SW · ${c.committedOut} out of area` : `No crews in the Southwest pool${c.offSeason ? ` (${c.offSeason} done for the season)` : ""}, so crews add nothing`}${c.pool && c.offSeason ? ` · ${c.offSeason} done for the season` : ""}.</p></div>
        ${y ? `<div><h3>New starts ${fmtDate(fs1.to)}</h3><p class="small"><b>${y.total}</b> total: ${y.lightning} lightning, ${y.human} human, ${y.unknown} unknown${y.acres ? `; ${y.acres} acres` : ""}.</p></div>` : ""}
      </section>
      <section class="rep-sec rep-page2">
        <div class="panel-head"><h3 class="rep-h">7-Day Significant Fire Potential</h3><span class="muted small">Day 1 ${fmtDate(state.outlook.startDate)} · ${esc(state.outlook.source || "Manual entry")}</span></div>
        ${SUMMARY.outlook()}
      </section>
      <section class="rep-sec">
        <div class="panel-head"><h3 class="rep-h">PSA ERCy (observed fire danger)</h3><span class="muted small">Updated ${fmtDate(state.danger.date)} · ${esc(state.danger.source || "Manual entry")}</span></div>
        <div class="rep-erc">
          <div class="table-wrap"><table class="erc-table">
            <thead><tr><th>PSA</th><th>Description</th><th class="num">ERCy perc</th><th class="num">ERCy val</th><th class="num">BIy perc</th><th class="num">BIy val</th></tr></thead>
            <tbody>${ercRows}</tbody></table></div>
          <div>${SUMMARY.danger()}</div>
        </div>
      </section>
      ${state.meta.notes && !/^Seeded from /.test(state.meta.notes) ? `<section class="rep-sec"><h3 class="rep-h">Notes</h3><p class="rep-notes">${esc(state.meta.notes)}</p></section>` : ""}
      <footer class="rep-foot"><span>SWA PL tool (new model) · criteria ${esc((state.criteria || {}).label || "")}</span><span>PL1 &lt; 0.151 ≤ PL2 &lt; 0.386 ≤ PL3 &lt; 0.62 ≤ PL4 &lt; 0.851 ≤ PL5 · PL3+ needs fire on the ground</span><span>Generated ${new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</span></footer>
    </article>`;
  };
  AFTER.danger = [() => { if (!health.ercStations) loadHealthExtras(); }];
  AFTER.briefing = [() => { const b = $("#f-brief"); if (b) b.value = briefText(); }, checkLatestFiles];
  /* Briefing tab: shows the "latest scheduled PDF/Excel" box if reports/SWA_PL_latest.pdf exists, with its time. */
  async function checkLatestFiles() {
    const box = $("#latest-files");
    if (!box || box.dataset.checked) return;
    box.dataset.checked = "1";
    try {
      const r = await fetch("reports/SWA_PL_latest.pdf", { method: "HEAD", cache: "no-store" });
      if (r.ok) {
        box.hidden = false;
        const lm = r.headers.get("last-modified");
        if (lm) $("#latest-when").textContent = `Made automatically ${new Date(lm).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}. Reflects the published data, not edits in this browser.`;
      }
    } catch (e) { /* not on a server, or no report yet */ }
  }
  function downloadBytes(bytes, name, type) {
    const blob = new Blob([bytes], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }
  function exportXlsx() {
    downloadBytes(Exporter.workbook(state, result), `SWA_PL_${Exporter.fileStamp(state)}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    toast("Excel workbook downloaded");
  }
  function printBriefing() {
    if (view !== "briefing") { location.hash = "#briefing"; setTimeout(() => window.print(), 400); }
    else window.print();
  }
  function emailDraft() {
    const subject = `SWA Preparedness Level PL${shownPl()} – ${fmtDate(state.meta.asOf, true)}`;
    const body = `${briefText()}\n\n(Briefing PDF / Excel attached.)`;
    location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  /* ---------- Fire Activity ---------- */
  const M = C.fireActivityModel;
  /* Where the Fire Activity numbers come from, and why they're only as good as what's entered */
  function fireDataNote() {
    const fa = C.autoData.fireActivity || {};
    return `<section class="panel">
      <details class="help"><summary><b>Where these numbers come from (and their limits)</b></summary>
        <div class="prose small">
          <p><b>Source.</b> Fires come from WFIGS, NIFC's public incident data. WFIGS is fed by <b>IRWIN</b>, which collects what dispatch (WildCAD/IROC), the <b>ICS-209</b> program and agency systems report. The tool doesn't read 209s directly; most 209 fields reach it through IRWIN.</p>
          <p><b>Garbage in, garbage out.</b> The tool counts what's entered. If a fire's complexity isn't entered or updated, a 209 isn't filed, or acres and containment lag, the counts here lag too.</p>
          <p><b>Ad hoc Type 3 incidents.</b> A fire counts as Type 3 by its <b>incident complexity</b> (IRWIN's IncidentComplexityLevel), not by whether a standing team is assigned. An ad hoc Type 3 organization counts the same as one with a standing Type 3 IMT. What can be missed is a Type 3 whose complexity was never entered, or still says Type 4/5. As a backup, the tool counts such a fire as Type 3 once it reaches ${fa.largeFireAcresTimber || 100} acres in timber or ${fa.largeFireAcresOther || 300} acres in other fuels; smaller ones are missed.</p>
          <p><b>How to fix it.</b> At the source: when a fire goes Type 3, dispatch or the IC enters or updates the complexity in IRWIN (through the CAD or the 209). Checking here: the incident list below shows every fire counted and why, and the Data Health tab notes active fires with no complexity entered.</p>
        </div>
      </details>
    </section>`;
  }
  const bandText = (bands) => bands.map((x) => `${x.rating} ${x.atLeast}+`).join(" · ");
  VIEW.fire = () => `
    ${head("Fire Activity / Complexity", "How much fire the Southwest has and how complex it is: large fires (by incident complexity), initial-attack load and escapes set the demand, then it goes up when IMTs are busy on Southwest incidents, and a little when most crews are committed here. Everything is pulled automatically. <b>You can change the counts or pick a rating below:</b> that changes the PL in your browser only (no account needed), not for anyone else, and ends at the next scheduled update.", updatedText(state.fire.updated))}
    <section class="panel" id="summary"></section>
    ${fireDataNote()}
    <section class="panel">
      <h3>Inputs${info(`Large fires: ${C.fireActivity.filter((f) => Number.isFinite(f.maxIncidents)).map((f) => `${f.rating} ≤${f.maxIncidents} (≤${f.maxComplex} complex)`).join(" · ")} · Maximum above that.
        Starts/day: ${bandText(M.startsPerDay)}. Escapes: ${bandText(M.escapes)} (found in the last 3 days, still uncontained, 100+ acres or T3+).
        IMTs on Southwest incidents: ${imtRuleText(M.capacity)} (teams out of area, off rotation or unavailable never count). Crews and the 7-Day are their own elements in the PL, so they don't change Fire Activity. No levels added without fire on the ground.`, "How the inputs are rated")}</h3>
      <div class="row">
        <label class="field"><span>Complex incidents (T2 or higher)</span><input type="number" min="0" id="f-complex" data-path="fire.complex" data-num value="${esc(state.fire.complex)}"></label>
        <label class="field"><span>T3 incidents</span><input type="number" min="0" id="f-t3" data-path="fire.t3" data-num value="${esc(state.fire.t3)}"></label>
        <label class="field"><span>New starts per day (3-day avg)</span><input type="number" min="0" step="0.1" id="f-starts" data-path="fire.startsAvg3" data-num value="${esc(state.fire.startsAvg3 ?? "")}" placeholder="auto"></label>
        <label class="field"><span>Escapes (last 3 days)</span><input type="number" min="0" id="f-escapes" data-path="fire.escapes" data-num value="${esc(state.fire.escapes ?? "")}" placeholder="0"></label>
      </div>
      <div id="fire-incidents"></div>
    </section>
    <section class="panel">
      <div class="panel-head"><h3>Fire Activity rating</h3>${state.fire.override ? `<button class="btn" data-act="fire-auto">Go back to the calculated rating</button>` : ""}</div>
      <p class="muted small">The calculated rating is selected. Picking another one overrides it in this browser until the next scheduled run.</p>
      <div class="rating-cards">${C.fireActivity.map((f) => `
        <label class="rating-card" data-r="${f.rating}">
          <input type="radio" name="fire-rating" id="f-fire-${f.rating}" data-path="fire.override" data-rerender value="${f.rating}" ${result.fire.rating === f.rating ? "checked" : ""}>
          <span class="t">${f.rating}<span class="tag" data-suggest="${f.rating}" hidden>Calculated</span></span>
          <p>${esc(f.text)}</p>
        </label>`).join("")}</div>
    </section>`;
  SUMMARY.fire = () => {
    const f = result.fire;
    const step = (label, r, note) => `<div class="fa-step"><span class="fa-label">${label}</span>${chip(r)}${note ? `<span class="muted small">${note}</span>` : ""}</div>`;
    const startsNote = f.startsAvg === null || f.startsAvg === undefined ? "no fire-start data" : `${f.startsAvg} new starts/day`;
    const chain = [
      step("Large fires", f.large, `${f.complex} complex/T2+, ${f.t3} T3`),
      step("Initial attack", f.ia, `${startsNote}; ${f.escapes ?? 0} escape${f.escapes === 1 ? "" : "s"}`),
      `<div class="fa-step fa-demand"><span class="fa-label">Demand (higher of the two)</span>${chip(f.demand)}</div>`,
      ...(f.demand === "Minimum" ? [`<div class="fa-step"><span class="muted small">No fire on the ground, so IMTs don't add levels.</span></div>`]
        : f.steps.length ? f.steps.map((x) => `<div class="fa-step"><span class="fa-label">+1 level</span><span class="small">${esc(x.why)}</span></div>`)
        : [`<div class="fa-step"><span class="muted small">IMTs not busy in the Southwest. No levels added.</span></div>`]),
      ...(f.quiet ? [`<div class="fa-step"><span class="fa-label">Off-season quiet</span><span class="small">${esc(f.quiet)}.</span></div>`] : []),
      `<div class="fa-step fa-total"><span class="fa-label">Calculated Fire Activity</span>${chip(f.computed)}</div>`,
    ].join("");
    const ov = f.mode === "override" ? `<p class="warn">Overridden by hand: <b>${esc(f.rating)}</b> is used instead of the calculated ${esc(f.computed)}.</p>` : "";
    const src = state.fire.source ? `<p class="small"><span class="tag">${esc(state.fire.source)}</span>${state.fire.fetchedAt ? ` <span class="muted">pulled ${fmtDate(state.fire.fetchedAt, true)}</span>` : ""}</p>` : "";
    return `<div class="panel-head"><h3>How the rating is built</h3>${chip(f.rating)}</div><div class="fa-chain">${chain}</div>${ov}${src}`;
  };
  function fireIncidents() {
    const fs1 = state.fireStarts, y = fs1 && fs1.daily && fs1.daily[fs1.to];
    const incs = (state.fire.incidents || []);
    const esc1 = state.fire.escapeList && state.fire.escapeList.length ? `<p class="small">Escapes: ${state.fire.escapeList.map(esc).join(", ")}</p>` : "";
    const incTable = incs.length ? `<div class="table-wrap"><table><thead><tr><th>Incident</th><th>Type</th><th>PSA</th><th class="num">Acres</th><th class="num">% contained</th><th>Discovered</th></tr></thead><tbody>${incs.map((i) => `<tr><td>${esc(i.name)}</td><td>${i.type <= 2 ? `<b>T${i.type}</b>` : `T${i.type}`}</td><td class="psa-id">${esc(i.psa)}</td><td class="num">${esc(i.acres)}</td><td class="num">${esc(i.contained)}</td><td>${fmtDate(i.discovered)}</td></tr>`).join("")}</tbody></table></div>` : (state.fire.fetchedAt ? `<p class="muted small">No active T3 or higher incidents in the SW PSAs${state.fire.activeTotal ? ` (${state.fire.activeTotal} smaller active incidents)` : ""}.</p>` : "");
    return incTable + esc1 + (y ? `<p class="small">New starts ${fmtDate(fs1.to)} (WFIGS): <b>${y.total}</b> · lightning ${y.lightning} · human ${y.human} · unknown ${y.unknown} · ${y.acres} acres. <a href="#history">History</a></p>` : "");
  }
  AFTER.fire = [() => {
    for (const t of document.querySelectorAll("[data-suggest]")) t.hidden = t.dataset.suggest !== result.fire.computed;
    for (const r of document.querySelectorAll('[name="fire-rating"]')) r.checked = r.value === result.fire.rating;
    const box = $("#fire-incidents"); if (box) box.innerHTML = fireIncidents();
  }];

  /* ---------- IMTs ---------- */
  VIEW.imt = () => `
    ${head("IMTs", "Team status comes from the SWCC SharePoint workbook (read-only here). IMTs aren't a separate part of the PL: teams on Southwest incidents raise Fire Activity / Complexity.", "")}
    ${sourceBar("imts")}
    <section class="panel" id="summary"></section>
    <section class="panel">
      <div class="panel-head"><h3>Team status</h3></div>
      <div class="table-wrap"><table class="ro-table">
        <thead><tr><th>Mob</th><th>Type</th><th>No. / Zone</th><th>Incident Commander</th><th>Home dispatch</th><th>Status</th><th>Incident</th><th title="Where a committed team is working: in the Southwest (counts in Fire Activity) or out of area (doesn't)">Assigned in</th><th>Date comm.</th><th>Remarks</th></tr></thead>
        <tbody>${state.imts.map((t) => `<tr>
          <td>${esc(t.mob)}</td><td>${esc(t.type)}</td><td>${esc(t.zone)}</td><td>${esc(t.ic)}</td><td>${esc(t.home)}</td>
          <td class="status-cell">${statusTag(t.status, C.imtStatuses)}</td>
          <td>${esc(t.incident)}</td>
          <td class="small">${statusGroup(C.imtStatuses, t.status) === "committed" ? (() => { const w = calc.inSouthwest(t); const where = [t.incState, t.incDisp].filter(Boolean).join(" · "); return `${esc(where || "not given")}<br>${w.sw ? `<span class="tag">Southwest${w.known ? "" : " (assumed)"}</span>` : `<span class="tag muted">out of area · not counted</span>`}`; })() : ""}</td>
          <td>${esc(fmtShort(t.dateComm))}</td><td class="small">${esc(t.remarks)}</td>
        </tr>`).join("") || `<tr><td colspan="10" class="muted">No teams listed.</td></tr>`}</tbody></table></div>
    </section>
    ${statusLegend("imt")}`;
  SUMMARY.imt = () => {
    const m = result.imt, K = C.fireActivityModel.capacity;
    const lv = calc.imtLevels(m.commCimtSw, m.commT3Sw, K), f = result.fire;
    const added = f.steps.filter((x) => x.kind === "imt").length;
    return `<div class="panel-head"><h3>IMTs in Fire Activity / Complexity</h3></div>
      <div class="stats">
        <div class="stat"><span class="k">CIMTs on SW incidents</span><span class="v">${m.commCimtSw}</span></div>
        <div class="stat"><span class="k">Type 3 on SW incidents</span><span class="v">${m.commT3Sw}</span></div>
        <div class="stat"><span class="k">Committed out of area</span><span class="v">${m.commOut} <small>not counted</small></span></div>
        <div class="stat"><span class="k">CIMTs available</span><span class="v">${m.availCimt} <small>of ${m.cimt}</small></span></div>
        <div class="stat"><span class="k">Type 3 available</span><span class="v">${m.availT3} <small>of ${m.t3}</small></span></div>
      </div>
      <div class="metric" data-r="${added ? "High" : "Minimum"}"><span class="label">Fire Activity: ${added ? `+${added} level${added > 1 ? "s" : ""}` : "no level added"}</span>
        <span class="why">${imtRuleText(K)}. Only teams on Southwest incidents count; out of area, off rotation and unavailable teams never do.${lv && !added ? " (Teams are busy, but with no fire on the ground nothing is added.)" : ""} IMTs are counted once, here: there's no separate IMT availability score.</span></div>`;
  };
  /* What each status code means, and how the tool counts it */
  function statusLegend(kind) {
    const imt = kind === "imt", list = imt ? C.imtStatuses : C.crewStatuses;
    const how = imt ? {
      available: "Available. Shown in the teams-available numbers; doesn't change the PL.",
      committed: "On an incident. Counts toward Fire Activity / Complexity only when the incident is in the Southwest (see Assigned in).",
      unavailable: "Not available. Never counts toward the PL.",
    } : {
      available: "Available: counts as available in crew availability.",
      local: "Available to its local unit only: not counted as available for the Southwest.",
      prepo: `Prepositioned: counts as available only when the location is ${C.prepoAvailableLocation}.`,
      committed: "On a Southwest incident: not available, and counts toward the crews-committed share in Fire Activity / Complexity.",
      committedOut: "On an incident out of area: left out of the crew count entirely (never raises the PL).",
      travel: "Traveling to or reassigned between incidents: not available.",
      unavailable: "Not available.",
      released: "Released or returned from an assignment: not counted as available until the status changes.",
      other: "Not counted.",
    };
    const extra = (s) => (!imt && s.code === "UE" ? " Left out of the crew count (the off season doesn't raise the PL)." : "");
    return `<section class="panel"><details class="help"><summary><b>What the ${imt ? "IMT" : "crew"} statuses mean</b></summary>
      <div class="table-wrap"><table><thead><tr><th>Status</th><th>Meaning</th><th>How the tool counts it</th></tr></thead><tbody>
        ${list.map((s) => `<tr><td class="status-cell">${statusTag(s.code, list)}</td><td>${esc(s.label)}</td><td class="small">${esc((how[s.group] || "") + extra(s))}</td></tr>`).join("")}
      </tbody></table></div></details></section>`;
  }
  function statusTag(value, statuses) {
    const s = statuses.find((x) => x.code === value);
    return `<span class="status-tag" data-g="${statusGroup(statuses, value)}" title="${esc(s ? s.label : value || "")}">${esc(value || "–")}</span>`;
  }
  const fmtShort = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}/${d.slice(2, 4)}` : d || "");
  function statusSelect(id, list, i, value, statuses) {
    return `<select class="status" id="${id}" data-list="${list}" data-idx="${i}" data-field="status" data-g="${statusGroup(statuses, value)}">
      ${statuses.map((s) => `<option value="${s.code}" ${s.code === value ? "selected" : ""}>${s.code} – ${esc(s.label)}</option>`).join("")}</select>`;
  }

  /* ---------- Crews ---------- */
  function crewTable(list) {
    const rows = state[list] || [];
    const ooa = list === "ooaCrews";
    if (!rows.length) return `<p class="muted">No ${ooa ? "out-of-area" : list === "t2iaCrews" ? "Type 2IA" : "SWA"} crews listed.</p>`;
    return `<div class="table-wrap"><table class="ro-table">
      <thead><tr><th>Crew</th><th>Type</th><th>Home state</th><th>Home disp.</th><th>Home unit</th><th>Day off</th><th>Status</th><th title="Incident dispatch / GACC, or prepositioned location">Location</th><th>Incident</th><th>Date com.</th><th>Remarks</th></tr></thead>
      <tbody>${rows.map((c) => `<tr>
        <td><b>${esc(c.name)}</b></td><td>${esc(c.type)}</td><td>${esc(c.state)}</td><td>${esc(c.disp)}</td><td>${esc(c.unit)}</td><td>${esc(c.dayOff)}</td>
        <td class="status-cell">${statusTag(c.status, C.crewStatuses)}</td>
        <td>${esc(c.location)}</td><td>${esc(c.incident)}</td><td>${esc(fmtShort(c.dateCom))}</td><td class="small">${esc(c.remarks)}</td>
      </tr>`).join("")}</tbody></table></div>`;
  }
  VIEW.crews = () => `
    ${head("T-1 / T2IA Crew Availability", "Crew status comes from the SWCC SharePoint workbook (read-only here). A crew with status P counts as available only when its location is SWCC. Availability uses an inverted scale: fewer available crews raises the PL.", "")}
    ${sourceBar("crews")}
    <section class="panel" id="summary"></section>
    <section class="panel">
      <div class="panel-head"><h3>SWA Type 1 IHC</h3></div>
      ${crewTable("crews")}
    </section>
    <section class="panel">
      <div class="panel-head"><h3>OOA Type 1 IHC in SWA</h3></div>
      ${crewTable("ooaCrews")}
    </section>
    <section class="panel">
      <div class="panel-head"><h3>SWA Type 2IA crews</h3></div>
      <p class="muted small">From the "SWA Type 2IA" tab of the same SharePoint workbook${state.crewsSource && state.crewsSource.t2iaLastUpdate ? ` (sheet last update ${esc(state.crewsSource.t2iaLastUpdate)})` : ""}. The published PL doesn't count them yet; Season Review compares the PL with and without them.</p>
      ${(state.t2iaCrews || []).length ? crewTable("t2iaCrews") : `<p class="muted">No Type 2IA crews pulled yet; they come in with the next scheduled update.</p>`}
    </section>
    ${statusLegend("crews")}`;
  SUMMARY.crews = () => {
    const c = result.crews;
    const counts = C.crewStatuses.filter((s) => c.swa.byStatus[s.code] || c.ooa.byStatus[s.code])
      .map((s) => `<span class="tag" title="${esc(s.label)}">${s.code}: ${c.swa.byStatus[s.code]}${c.ooaTotal ? ` + ${c.ooa.byStatus[s.code]} OOA` : ""}</span>`).join(" ");
    return `<div class="panel-head"><h3>Total Crew Availability metric</h3>${chip(c.rating, true, true)}</div>
      <div class="stats">
        <div class="stat"><span class="k">SWA crews</span><span class="v">${c.swaTotal}</span></div>
        <div class="stat"><span class="k">SWA available</span><span class="v">${c.swa.available} <small>+ ${c.swa.prepoSWCC} prepo SWCC</small></span></div>
        <div class="stat"><span class="k">OOA counted</span><span class="v">${c.ooaAvail} <small>of ${c.ooaTotal}</small></span></div>
        <div class="stat"><span class="k">Committed in SWA</span><span class="v">${c.swa.committed} <small>${pct(c.commitRatio)}</small></span></div>
        <div class="stat"><span class="k">Out of area</span><span class="v">${c.committedOut} <small>not counted</small></span></div>
        <div class="stat"><span class="k">Crews in the Southwest</span><span class="v">${c.pool} <small>of ${c.total}</small></span></div>
        <div class="stat"><span class="k">Available ÷ crews in the SW</span><span class="v">${pct(c.ratio)} <small>${c.totalAvail}/${c.pool}</small></span></div>
        <div class="stat"><span class="k">Committed in the SW</span><span class="v">${pct(c.committedSwShare)} <small>${c.committedSw}/${c.pool}</small></span></div>
      </div>
      <div class="metric" data-r="${sev(c.rating, true)}"><span class="label">Total availability ${chip(c.rating, false, true)}</span>
        <span class="why">Available = A, AG, AD, plus P at SWCC${C.crewAvailability.includeOOAAvailable ? ", for SWA and OOA crews" : "; OOA crews count only when prepositioned at SWCC"}, divided by the crews in the Southwest (SWA crews minus those committed out of area, C-O). Ratio ≥ 100% → Maximum · &gt;60% High · &gt;39% Moderate · &gt;11% Low · otherwise Minimum.</span></div>
      ${c.notCounted ? `<p class="muted small">No crews in the Southwest pool${c.offSeason ? ` (${c.offSeason} unavailable for the end of the season, UE)` : ""}, so crew availability is rated <b>Maximum</b> and adds nothing to the PL score: the off season doesn't raise the PL. It's rated again as soon as crews come back.</p>` : ""}
      <div class="legend">${counts || `<span class="muted">No crews listed.</span>`}</div>`;
  };

  /* ---------- automatic data: shared source strip ---------- */
  const pullStatus = { outlook: "", danger: "" };
  /* The "Data source … pulled at …" strip at the top of the automatic-data tabs. */
  function sourceBar(kind) {
    const sp = C.autoData.sharepoint;
    const src = { outlook: state.outlook, crews: state.crewsSource || {}, imts: state.imtsSource || {} }[kind];
    const label = { outlook: "Pull latest from NPSG" }[kind];
    const link = { crews: sp.crewsUrl, imts: sp.imtUrl }[kind];
    const auto = /auto/i.test(src.source || "");
    const sheetNote = src.lastUpdate ? `<div class="muted small">SharePoint sheet “Last Update”: ${esc(src.lastUpdate)}${src.ooaLastUpdate ? ` · OOA tab: ${esc(src.ooaLastUpdate)}` : ""}</div>` : "";
    const sched = kind === "crews" || kind === "imts" ? `<div class="muted small">The scheduled job reads the SharePoint workbook at 8 AM and 9 PM Mountain. What's shown here is read-only.</div>` : "";
    return `<div class="source-bar${auto ? " is-auto" : ""}">
      <div class="src-text"><span class="k">Data source</span>
        <b>${esc(src.source || "Manual entry")}</b>${src.fetchedAt ? `<span class="muted"> · pulled ${fmtDate(src.fetchedAt, true)}</span>` : ""}
        ${sheetNote}${sched}</div>
      <div class="btn-row">${link ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener">Open source</a>` : ""}${label ? `<button class="btn primary" data-act="pull-${kind}">${label}</button>` : ""}</div>
      <p class="pull-status small" id="pull-status-${kind}" role="status">${pullStatus[kind] || ""}</p>
    </div>`;
  }
  function setPullStatus(kind, msg, tone) {
    pullStatus[kind] = msg ? `<span class="${tone || ""}">${msg}</span>` : "";
    const el = $(`#pull-status-${kind}`); if (el) el.innerHTML = pullStatus[kind];
  }

  /* ---------- 7-Day ---------- */
  function dayDates() {
    const d0 = parseDate(state.outlook.startDate) || new Date();
    return Array.from({ length: 7 }, (_, i) => new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i));
  }
  const dayHead = (d) => `${d.toLocaleDateString("en-US", { weekday: "short" })}<br>${d.getMonth() + 1}/${d.getDate()}`;
  VIEW.outlook = () => {
    const days = dayDates();
    return `
    ${head("7-Day Significant Fire Potential", "Pulled from the NPSG 7-Day product. Each day's risk score is the sum of all PSA levels; the 7-day average sets the rating.",
      updatedText(state.outlook.startDate, "Product date (Day 1)"))}
    ${sourceBar("outlook")}
    <section class="panel" id="summary"></section>
    <section class="panel">
      <div class="panel-head"><h3>PSA risk by day</h3>
        <div class="legend">${C.outlook.levels.map((l) => `<span><i style="background:var(--sf${l.value})"></i>${l.value} ${esc(l.label)}</span>`).join("")}</div></div>
      <div class="table-wrap"><table class="sf-table">
        <thead><tr><th>PSA</th>${days.map((d) => `<th class="num">${dayHead(d)}</th>`).join("")}</tr></thead>
        <tbody>${C.psas.map((p) => `<tr><td><span class="psa-id">${p.id}</span><div class="psa-name">${esc(p.name)}</div></td>
          ${days.map((_, d) => { const v = (state.outlook.values[p.id] || [])[d] ?? 1;
            return `<td class="sf"><button class="sf-cell" data-psa="${p.id}" data-day="${d}" data-v="${v}" aria-label="${p.id} day ${d + 1}: level ${v}">${v}</button></td>`; }).join("")}</tr>`).join("")}
        </tbody></table></div>
      ${(state.outlook.missing || []).length ? `<p class="warn small">NPSG had no value for ${state.outlook.missing.length} PSA-day${state.outlook.missing.length > 1 ? "s" : ""} (${esc(state.outlook.missing.slice(0, 6).join(", "))}${state.outlook.missing.length > 6 ? "…" : ""}); those cells were set to 1.</p>` : ""}
      <details class="help" open><summary>PSA reference map</summary><div id="psa-map" class="psa-map"><p class="muted small">Loading the PSA boundaries…</p></div></details>
    </section>`;
  };
  SUMMARY.outlook = () => {
    const o = result.outlook;
    const days = dayDates();
    const n = C.psas.length;
    const avgCount = (lvl) => fmt2(o.daily.reduce((a, d) => a + d.counts[lvl], 0) / 7);
    return `<div class="panel-head"><h3>PSA count by risk level</h3><span class="row" style="align-items:center;gap:8px">7-day average <b>${fmt2(o.avg)}</b> ${chip(o.rating, true)}</span></div>
      <div class="table-wrap"><table class="count-table">
        <thead><tr><th>PSA count</th>${days.map((d) => `<th class="num">${dayHead(d)}</th>`).join("")}<th class="num">7-Day avg</th></tr></thead>
        <tbody>
          ${C.outlook.levels.map((l) => `<tr class="lv lv${l.value}"><td>${esc(l.label)}</td>${o.daily.map((d) => `<td class="num">${d.counts[l.value]}</td>`).join("")}<td class="num">${avgCount(l.value)}</td></tr>`).join("")}
          <tr class="total-row"><td>Risk score</td>${o.daily.map((d) => `<td class="num">${d.score}</td>`).join("")}<td class="num">${fmt2(o.avg)}</td></tr>
          <tr><td>PL rating</td>${o.daily.map((d) => `<td class="num"><span class="chip" data-r="${d.rating}">${d.rating.slice(0, 3).toUpperCase()}</span></td>`).join("")}<td class="num">${chip(o.rating)}</td></tr>
        </tbody></table></div>
      <figure class="chart">${outlookChart(o, days)}</figure>
      <p class="muted small">Rating lines: Low ${C.outlook.bands[0].below} · Moderate ${C.outlook.bands[1].below} · High ${C.outlook.bands[2].below} · Maximum ${C.outlook.bands[3].below}. With ${n} PSAs the score runs ${n} (all little/no risk) to ${n * 4} (all high risk).</p>`;
  };
  /* Mirrors the PL_worksheet chart: daily rating line against the Low / Mod / High / Max lines. */
  function outlookChart(o, days) {
    const W = 760, H = 300, L = 44, R = 20, T = 40, B = 64;
    const lo = C.psas.length, hi = C.psas.length * 4;
    const x = (i) => L + 24 + (i * (W - L - R - 48)) / 6;
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const ticks = []; for (let v = Math.ceil(lo / 5) * 5; v <= hi; v += 5) ticks.push(v);
    const grid = ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("");
    const lines = [["Low", C.outlook.bands[0].below, "var(--ln-low)"], ["Mod", C.outlook.bands[1].below, "var(--ln-mod)"],
      ["High", C.outlook.bands[2].below, "var(--ln-high)"], ["Max", C.outlook.bands[3].below, "var(--ln-max)"]];
    const th = lines.map(([, v, c]) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${c}" stroke-width="3"/>`).join("");
    const pts = o.daily.map((d, i) => `${x(i)},${y(d.score)}`).join(" ");
    const dots = o.daily.map((d, i) => `<circle cx="${x(i)}" cy="${y(d.score)}" r="4.5" fill="var(--ink)"><title>${days[i].toLocaleDateString("en-US")}: ${d.score} (${d.rating})</title></circle>`).join("");
    const vals = o.daily.map((d, i) => `<text x="${x(i)}" y="${y(d.score) - 10}" text-anchor="middle" class="val">${d.score}</text>`).join("");
    const xt = days.map((d, i) => `<text x="${x(i)}" y="${H - B + 20}" text-anchor="middle">${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}</text>`).join("");
    const legendItems = [["Daily rating", "var(--ink)"], ...lines.map(([n, , c]) => [n, c])];
    let lx = W / 2 - 230;
    const legend = legendItems.map(([n, c]) => { const s = `<line x1="${lx}" x2="${lx + 24}" y1="${H - 16}" y2="${H - 16}" stroke="${c}" stroke-width="3"/><text x="${lx + 30}" y="${H - 12}">${n}</text>`; lx += n.length * 7 + 56; return s; }).join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Southwest Area daily significant fire potential rating for the 7-day period">
      <text x="${W / 2}" y="20" text-anchor="middle" class="title">Southwest Area Daily Significant Fire Potential Rating</text>
      ${grid}${th}<polyline points="${pts}" fill="none" stroke="var(--ink)" stroke-width="2.5" stroke-linejoin="round"/>${dots}${vals}${xt}${legend}</svg>`;
  }

  /* ---------- PSA ERCy ---------- */
  /* A percentile under 50 is shown as "<50" (the 45 the workbook uses only means "below the 50th") */
  const pctLabel = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n < 50 ? "<50" : showVal(v); };
  const binOf = (v) => { const n = parseFloat(v); if (!Number.isFinite(n)) return ""; return n < 50 ? 0 : n < 90 ? 1 : n < 97 ? 2 : 3; };
  const showVal = (v) => (v === "" || v === undefined || v === null ? "" : Math.round(parseFloat(v) * 10) / 10);
  let lastImport = null;
  VIEW.danger = () => `
    ${head("ERC/BI: PSA ERCy and BIy (observed fire danger)", "ERCy and BIy value and percentile for each PSA, worked out automatically every update from yesterday's FEMS daily summary for the 40 SWCC stations, exactly as the NFDRSy processing workbook does. The PL uses the ERCy percentiles; BIy is recorded for reference.",
      updatedText(state.danger.date))}
    ${femsAlert()}
    <section class="panel" id="mia-box">${miaBox()}</section>
    <section class="panel">
      <div class="src-text">
          <p><span class="k">Data source</span> <b>${esc(state.danger.source || "Manual entry")}</b>${state.danger.fetchedAt ? `<span class="muted"> · loaded ${fmtDate(state.danger.fetchedAt, true)}</span>` : ""}</p>
          <p class="muted small">Worked out automatically every update from FEMS.</p>
          <p class="muted small"><a href="${esc(window.PL_NFDRS ? window.PL_NFDRS.downloadUrl(Review.addDays(todayIso(), -1)) : "#")}" target="_blank" rel="noopener">Yesterday's FEMS daily summary for the 40 stations</a> (CSV).</p>
      </div>
    </section>
    <div class="grid-2 erc-layout">
      <section class="panel">
        <div class="panel-head"><h3>PSA ERCy values</h3><span class="muted small">Updated ${fmtDate(state.danger.date)}</span></div>
        <div class="table-wrap"><table class="erc-table">
          <thead><tr><th>PSA</th><th>Description</th><th class="num">ERCy perc</th><th class="num">ERCy val</th><th class="num">BIy perc</th><th class="num">BIy val</th></tr></thead>
          <tbody>${C.psas.map((p) => { const r = state.danger.rows[p.ercId] || {}; const k = p.ercId; return `<tr>
            <td class="psa-id">${k}</td><td class="psa-name">${esc(p.name)}</td>
            ${EDIT ? `<td class="pct"><input type="number" min="0" max="100" id="erc-${k}-pct" data-erc="${k}" data-field="ercPct" data-bin="${binOf(r.ercPct)}" value="${esc(showVal(r.ercPct))}" aria-label="${k} ERCy percentile"></td>
            <td class="num"><input type="number" step="0.1" id="erc-${k}-val" data-erc="${k}" data-field="ercVal" value="${esc(showVal(r.ercVal))}" aria-label="${k} ERCy value"></td>
            <td class="pct"><input type="number" min="0" max="100" id="erc-${k}-bipct" data-erc="${k}" data-field="biPct" data-bin="${binOf(r.biPct)}" value="${esc(showVal(r.biPct))}" aria-label="${k} BIy percentile"></td>
            <td class="num"><input type="number" step="0.1" id="erc-${k}-bival" data-erc="${k}" data-field="biVal" value="${esc(showVal(r.biVal))}" aria-label="${k} BIy value"></td>` : `<td class="pct-ro bin" data-bin="${binOf(r.ercPct)}">${esc(pctLabel(r.ercPct))}</td><td class="num">${esc(showVal(r.ercVal))}</td><td class="pct-ro bin" data-bin="${binOf(r.biPct)}">${esc(pctLabel(r.biPct))}</td><td class="num">${esc(showVal(r.biVal))}</td>`}
          </tr>`; }).join("")}
          </tbody></table></div>
      </section>
      <section class="panel" id="summary"></section>
    </div>
    ${ercStations()}`;
  function ercStations() {
    const st = state.danger.stations;
    if (!st || !st.length) return "";
    const N = window.PL_NFDRS;
    const byPsa = {};
    for (const x of st) (byPsa[x.psa] = byPsa[x.psa] || []).push(x);
    const rows = Object.entries(byPsa).map(([psa, list]) => {
      const r = state.danger.rows[psa] || {}, bp = N && N.BREAKPOINTS[psa];
      return list.map((x, i) => `<tr${i === 0 ? ' class="grp"' : ""}>${i === 0 ? `<td class="psa-id" rowspan="${list.length}">${psa}</td>` : ""}<td>${esc(x.name)} <span class="muted small">${x.id}</span></td>
        <td class="num">${x.reported ? x.erc : `<span class="mia-tag" title="Didn't report for this day; left out of the PSA average">MIA${miaStreak(x.id) > 1 ? ` · ${miaStreak(x.id)} days` : ""}</span>`}</td><td class="num">${x.reported ? dash1(x.bi) : ""}</td>
        ${i === 0 ? `<td class="num" rowspan="${list.length}"><b>${showVal(r.ercVal)}</b> → ${pctLabel(r.ercPct) === "<50" ? "&lt;50th" : `${showVal(r.ercPct)}th`}</td><td class="num" rowspan="${list.length}">${showVal(r.biVal)} → ${pctLabel(r.biPct) === "<50" ? "&lt;50th" : `${showVal(r.biPct)}th`}</td>
        <td class="small muted" rowspan="${list.length}">${bp ? `${bp.erc.p50} / ${bp.erc.p75} / ${bp.erc.p85} / ${bp.erc.p90} / ${bp.erc.p97}` : ""}</td>` : ""}</tr>`).join("");
    }).join("");
    return `<section class="panel"><details class="help more"><summary>Stations behind the PSA values · ${fmtDate(state.danger.date)}</summary>
      <div class="table-wrap"><table class="erc-stations"><thead><tr><th>PSA</th><th>Station</th><th class="num">ERC (daily max)</th><th class="num">BI (daily max)</th><th class="num">PSA ERCy → percentile</th><th class="num">PSA BI → percentile</th><th>ERC breakpoints 50 / 75 / 85 / 90 / 97th</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted small">ERCy = the stations' ERC added up, rounded up to a whole number, then divided by the number of stations that reported; BI = the plain average. A station that didn't report is left out of its PSA's average. Percentiles: ERCy 97 / 90 / 85 / 75 / 50, otherwise &lt;50; BI 97 / 90 / 75 / 50, otherwise &lt;50, at the breakpoints below.</p></details></section>
      ${breakpointTable()}`;
  }
  function breakpointTable() {
    const N = window.PL_NFDRS; if (!N) return "";
    const B = N.BREAKPOINTS, ks = ["p10", "p20", "p30", "p40", "p50", "p60", "p70", "p75", "p80", "p85", "p90", "p95", "p97"];
    const used = { erc: ["p50", "p75", "p85", "p90", "p97"], bi: ["p50", "p75", "p90", "p97"] };
    const tbl = (idx, label) => `<h4>${label}</h4><div class="table-wrap"><table class="bp-table"><thead><tr><th>PSA</th>${ks.map((k) => `<th class="num${used[idx].includes(k) ? " used" : ""}">${k.slice(1)}th</th>`).join("")}</tr></thead><tbody>
      ${Object.keys(N.STATIONS).map((psa) => `<tr><td class="psa-id">${psa}</td>${ks.map((k) => { const v = ((B[psa] || {})[idx] || {})[k]; return `<td class="num${used[idx].includes(k) ? " used" : ""}">${Number.isFinite(v) ? v : "–"}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>`;
    return `<section class="panel"><details class="help more"><summary>ERC and BI breakpoints</summary>
      <p class="small muted">Set by hand from the station climatology. The highlighted columns are the ones the percentiles use.</p>
      ${tbl("erc", "ERC (ERCs 8/25)")}${tbl("bi", "BI (BI -8/25)")}</details></section>`;
  }
  const dash1 = (v) => (v === null || v === undefined || v === "" ? "–" : v);
  SUMMARY.danger = () => {
    const d = result.danger;
    const n = d.count;
    const bins = [["<50th percentile", "below50", 0], ["50th–89th percentile", "p50to89", 1], ["90th–96th percentile", "p90to96", 2], ["97th+ percentile", "p97plus", 3]];
    const row = ([label, k, b]) => `<tr><td>${label}</td><td class="num bin" data-bin="${b}">${d.bins[k]}</td><td class="num">${pct(d.bins[k] / n)}</td><td class="num bin" data-bin="${b}">${d.biBins[k]}</td><td class="num">${pct(d.biBins[k] / n)}</td></tr>`;
    return `<div class="panel-head"><h3>Fire Danger Metric</h3>${chip(d.rating, true)}</div>
      <div class="table-wrap"><table class="bin-table">
        <thead><tr><th></th><th class="num">PSA count<br>ERCy perc</th><th class="num">% of PSAs<br>ERCy</th><th class="num">PSA count<br>BI-y</th><th class="num">% of PSAs<br>BI-y</th></tr></thead>
        <tbody>${bins.map(row).join("")}
          <tr class="total-row"><td>50th and up</td><td class="num">${d.above50}</td><td class="num">${pct(d.above50 / n)}</td><td></td><td></td></tr></tbody></table></div>
      ${d.bins.missing ? `<p class="warn">${d.bins.missing} PSA${d.bins.missing > 1 ? "s have" : " has"} no ERCy percentile and ${d.bins.missing > 1 ? "are" : "is"} left out.</p>` : ""}
      <div class="metric" data-r="${d.rating}"><span class="label">Fire Danger Metric ${chip(d.rating)}</span>
        <span class="why">${C.danger.extremeCount}+ PSAs at 97th+ → Extreme · any PSA at 97th+ → High · any at 90th–96th → Moderate · ${C.danger.lowMinPsas || 1}+ PSAs at 50th+ → Low · otherwise Minimum.</span></div>`;
  };
  function applyErcImport(res, label) {
    const rows = {};
    for (const p of C.psas) {
      const r = res.rows[p.ercId];
      rows[p.ercId] = r ? { ercVal: r.ercVal, biVal: r.biVal, ercPct: r.ercPct, biPct: r.biPct } : { ercVal: "", biVal: "", ercPct: "", biPct: "" };
    }
    state.danger = { date: res.date || todayIso(), rows, source: label, fetchedAt: nowLocal(), ...(res.stations ? { stations: res.stations } : {}) };
    const got = Object.keys(res.rows).length;
    const avg = Object.values(res.rows).some((r) => r.rowsUsed > 1);
    const noPct = !res.columns.includes("ercPct");
    const bpNote = res.breakpoints ? `<p class="import-ok small">Breakpoints taken from the workbook's ERC/BI BREAK POINTS tabs (this browser only; to change them for everyone, upload the workbook to the repository's <b>uploads</b> folder or edit <code>data/erc_bi_breakpoints.csv</code>).</p>${res.bpWarnings && res.bpWarnings.length ? `<p class="warn small">Check: ${esc(res.bpWarnings.join("; "))}</p>` : ""}` : "";
    if (res.breakpointsOnly) { lastImport = bpNote; renderView(); toast("Breakpoints loaded"); return; }
    lastImport = bpNote + (res.fromStations ? `<p class="import-ok small">Worked out ${got} of ${C.psas.length} PSAs from ${res.rowsRead} FEMS stations${res.date ? ` for ${fmtDate(res.date)}` : ""}${res.sheet ? ` (sheet “${esc(res.sheet)}”)` : ""}, the same way as the NFDRSy processing workbook.</p>` + (res.missing.length ? `<p class="warn small">No stations reported for ${esc(res.missing.join(", "))}.</p>` : "") : `<p class="import-ok small">Loaded ${got} of ${C.psas.length} PSAs from ${res.rowsRead} row${res.rowsRead > 1 ? "s" : ""}${res.sheet ? ` on sheet “${esc(res.sheet)}”` : ""}${res.date ? `, dated ${fmtDate(res.date)}` : ""}${avg ? "; several rows per PSA were averaged" : ""}.</p>`
      + (res.missing.length ? `<p class="warn small">No values for ${esc(res.missing.join(", "))}.</p>` : "")
      + (noPct ? `<p class="warn small">The file has no ERCy percentile column, so the Fire Danger Metric can't be rated until percentiles are entered.</p>` : ""));
    save(); renderView(); toast(`ERC/BI loaded: ${got} PSAs`);
  }
  async function importErcFile(file) {
    if (!file) return;
    const box = $("#erc-import-result");
    if (box) box.innerHTML = `<p class="muted small">Reading ${esc(file.name)}…</p>`;
    try {
      const res = await ErcImport.importFile(new Uint8Array(await file.arrayBuffer()), file.name);
      applyErcImport(res, `Uploaded file ${file.name}`);
    } catch (e) {
      lastImport = `<p class="warn small">${esc(file.name)}: ${esc(e.message)}</p>`;
      if (box) box.innerHTML = lastImport;
    }
  }
  function pasteNfdrs(text) {
    try { applyErcImport(ErcImport.parseRows(ErcImport.parseCsv(text.replace(/ {2,}/g, "\t"))), "Pasted rows"); }
    catch (e) { toast("No PSA rows found. Check the format."); }
  }

  /* ---------- History & Data ---------- */
  const archive = { loaded: false, history: [], daily: [], raws: [], outlookPsa: [], ercyPsa: [], imported: [], error: "", groupBy: "pl", allRuns: false };
  /* Loads the archive CSVs (data/archive/) once, for History & Data, Season Review and the charts. */
  async function loadArchive() {
    if (archive.loaded) return;
    archive.loaded = true;
    if (window.PL_ARCHIVE) { Object.assign(archive, window.PL_ARCHIVE); return; }
    const get = async (f) => {
      try { const r = await fetch(`data/archive/${f}`, { cache: "no-store" }); if (!r.ok) return []; return csvObjects(await r.text()); }
      catch (e) { return []; }
    };
    [archive.history, archive.daily, archive.raws, archive.outlookPsa, archive.ercyPsa, archive.imported, archive.forecasts, archive.actual] = await Promise.all(
      [get("history.csv"), get("fire_starts_daily.csv"), get("raws_daily.csv"), get("outlook_psa_daily.csv"), get("ercy_psa_daily.csv"), get("published_pl.csv"),
        get("forecast_pl.csv"), get("actual_pl.csv")]);
  }
  archive.getFile = async (f) => {
    try { const r = await fetch(`data/archive/${f}`, { cache: "no-store" }); if (!r.ok) return []; return csvObjects(await r.text()); }
    catch (e) { return []; }
  };
  /* The bigger station-level files, loaded only when the calendar is used. */
  async function loadDetail() {
    if (archive.detail) return archive.detail;
    const W = window.PL_ARCHIVE || {};
    const pick = async (k, f) => W[k] || archive.getFile(f);
    const [stations, checks, ercSt, fires, crews, imts] = await Promise.all([pick("rawsStations", "raws_stations_daily.csv"), pick("rawsChecks", "raws_checks.csv"),
      pick("ercyStations", "ercy_stations_daily.csv"), pick("fires", "fire_starts.csv"), pick("crewsDaily", "crews_daily.csv"), pick("imtsDaily", "imts_daily.csv")]);
    return (archive.detail = { stations, checks, ercSt, fires, crews, imts });
  }
  /* CSV text → array of objects keyed by the header row. */
  function csvObjects(text) {
    const rows = ErcImport.parseCsv(text).filter((r) => r.length > 1);
    if (!rows.length) return [];
    const [h, ...rest] = rows;
    return rest.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ""])));
  }
  const n0 = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  /* One record per day: the morning (AM) run's PL for that day, joined with that day's new starts. */
  function joinedDays() {
    const byDay = {};
    for (const h of archive.history) {
      const d = h.run_date, cur = byDay[d];
      if (!cur || (cur.run_slot !== "AM" && h.run_slot === "AM") || (cur.run_slot === h.run_slot && h.run_time < cur.run_time)) byDay[d] = h;
    }
    const starts = Object.fromEntries(archive.daily.map((d) => [d.date, d]));
    const dates = [...new Set([...Object.keys(byDay), ...Object.keys(starts)])].sort();
    return dates.map((date) => ({ date, run: byDay[date] || null, starts: starts[date] || null }));
  }

  /* ---------- calendar: everything archived for one day ---------- */
  const cal = { date: "" };
  async function showDay(date) {
    const box = $("#cal-out"); if (!box) return;
    box.innerHTML = `<p class="muted small">Loading ${fmtDate(date)}…</p>`;
    await loadArchive();
    const D = await loadDetail();
    await loadHealthExtras();
    if (cal.date !== date || !$("#cal-out")) return;
    $("#cal-out").innerHTML = dayHtml(date, D);
  }
  /* Everything archived for one date (runs, official PL, forecasts, weather, ERC/BI, fires, crews, IMTs). */
  function dayData(date, D) {
    const on = (rows, k = "date") => (rows || []).filter((r) => String(r[k] || "").slice(0, 10) === date);
    return { runs: (archive.history || []).filter((h) => h.run_date === date), published: on(archive.imported)[0], actual: on(archive.actual)[0],
      forecasts: (archive.forecasts || []).filter((f) => f.target_date === date).sort((a, b) => a.issued.localeCompare(b.issued)),
      starts: on(archive.daily)[0], fires: on(D.fires), raws: on(archive.raws), stations: on(D.stations), checks: on(D.checks),
      ercy: on(archive.ercyPsa), ercSt: on(D.ercSt), crews: (() => { const r = on(D.crews); const last = r.map((x) => x.run_time).sort().pop(); return r.filter((x) => x.run_time === last); })(),
      imts: (() => { const r = on(D.imts); const last = r.map((x) => x.run_time).sort().pop(); return r.filter((x) => x.run_time === last); })() };
  }
  function dayHtml(date, D) {
    const x = dayData(date, D);
    const t = (head, rows) => rows.length ? `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th${/^(?:#|n|num)/.test(h[1] || "") ? ' class="num"' : ""}>${esc(h[0])}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((h, i) => `<td${/^(?:#|n|num)/.test(h[1] || "") ? ' class="num"' : ""}>${r[i] ?? ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="muted small">Nothing archived.</p>`;
    const N = (h) => [h, "num"];
    const pls = [...x.runs.map((h) => `PL${h.pl} <span class="muted small">(this tool, ${esc(h.run_time.slice(11, 16))} run)</span>`),
      x.published ? `PL${x.published.pl} <span class="muted small">(published)</span>` : "", x.actual ? `PL${x.actual.pl} <span class="muted small">(${esc(x.actual.source)})</span>` : ""].filter(Boolean);
    const fc = x.forecasts.filter((f) => +f.lead_days > 0).map((f) => `${esc(f.issued.slice(5, 16).replace("T", " "))}: PL${f.pl} <span class="muted small">(${f.lead_days}-day lead)</span>`);
    const st = x.starts;
    const byPsa = (rows, f) => C.psas.map((p) => rows.find((r) => r.psa === p.ercId)).filter(Boolean).map(f);
    return `<div class="day-head"><h4>${fmtDate(date)}</h4>
        <p>${pls.length ? pls.join(" · ") : `<span class="muted">No PL archived for this day.</span>`}${fc.length ? `<br><span class="small">Forecast for this day: ${fc.join(" · ")}</span>` : ""}
        ${(() => { const r = (health.reasons || []).find((x) => String(x.date).slice(0, 10) === date); const c = (health.compare || []).find((x) => x.date === date && x.differs === "yes");
          return r && r.reason ? `<br><span class="small">Why the official PL was PL${esc(r.official_pl)} (tool PL${esc(r.tool_pl)}): ${esc(r.reason)}${r.entered_by ? ` (${esc(r.entered_by)})` : ""}</span>` : c ? `<br><span class="small warn-t">Official PL${c.official_pl} differed from the tool's PL${c.tool_pl}; no reason recorded (see Data Health).</span>` : ""; })()}</p>
        <p>${st ? `New starts: <b>${st.total}</b> (lightning ${st.lightning}, human ${st.human}, unknown ${st.unknown}) · ${Math.round(+st.acres || 0).toLocaleString()} acres` : `<span class="muted">No fire-start data for this day.</span>`}</p></div>
      <h4>Weather by PSA (RAWS + ASOS/AWOS)</h4>
      ${t([["PSA"], N("Stations"), N("Avg max temp °F"), N("Avg min RH %"), N("Lowest RH %"), N("Max gust mph"), N("Avg precip in"), N("Wetting rain stns"), ["Wind event"], N("Readings removed")],
        byPsa(x.raws, (r) => [`<b>${r.psa}</b>`, r.raws_stations !== undefined && r.raws_stations !== "" ? `${r.raws_stations} + ${r.asos_stations || 0}` : r.stations, r.avg_max_temp_f, r.avg_min_rh, r.lowest_rh, r.max_gust_mph, r.avg_precip_in, r.wetting_rain_stations, r.wind_event, r.readings_removed]))}
      <h4>ERC / BI by PSA</h4>
      ${t([["PSA"], N("ERCy"), N("ERCy percentile"), N("BI"), N("BI percentile"), N("Stations"), ["Not reported"], ["Source"]],
        byPsa(x.ercy, (r) => [`<b>${r.psa}</b>`, r.erc_val, esc(pctLabel(r.erc_pct)), r.bi_val, esc(pctLabel(r.bi_pct)), r.stations, esc(r.not_reported || ""), `<span class="muted small">${esc(r.source)}</span>`]))}
      <details class="day-more"><summary>Weather by station (${x.stations.length})</summary>
        ${t([["PSA"], ["Network"], ["Station"], N("Hours"), N("Max temp °F"), N("Min RH %"), N("Max gust mph"), N("Precip in"), N("Checks")], x.stations.map((r) => [r.psa, r.network, esc(r.station), r.hours, r.max_temp_f, r.min_rh, r.max_gust_mph, r.precip_in, r.checks]))}</details>
      <details class="day-more"><summary>Weather checks (${(() => { const n = (re) => x.checks.filter((r) => re.test(r.action || "")).length, dr = n(/dropped/), kp = n(/wind event/), fl = x.checks.length - dr - kp; return [dr ? `${dr} removed` : "", kp ? `${kp} kept as wind events` : "", fl ? `${fl} flagged` : ""].filter(Boolean).join(", ") || "none"; })()})</summary>
        ${checkGroups(x.checks, `<th>PSA</th><th>Station</th><th>What</th><th>Hour</th><th class="num">Value</th><th>Why</th>`, (r) => `<tr><td>${esc(r.psa)}</td><td>${esc(r.station)}</td><td>${esc(r.field)}</td><td>${esc(r.hour)}</td><td class="num">${esc(r.value)}</td><td>${esc(r.reason)}</td></tr>`)}</details>
      <details class="day-more"><summary>ERC / BI by station (${x.ercSt.length})</summary>
        ${t([["PSA"], ["Station"], N("ERC"), N("BI"), ["Reported"]], x.ercSt.map((r) => [r.psa, `${esc(r.station)} <span class="muted small">${r.station_id}</span>`, r.erc, r.bi, r.reported]))}</details>
      <details class="day-more"><summary>New fires (${x.fires.length})</summary>
        ${t([["Fire"], ["Cause"], N("Acres"), ["PSA"], ["Dispatch"]], x.fires.map((r) => [esc(r.name), esc(r.cause), r.acres, r.psa, esc(r.dispatch || "")]))}</details>
      <details class="day-more"><summary>Crews (${x.crews.length}) and IMTs (${x.imts.length})</summary>
        ${t([["List"], ["Crew"], ["Status"], ["Location"], ["Incident"]], x.crews.map((r) => [esc(r.list), esc(r.crew), esc(r.status), esc(r.location), esc(r.incident)]))}
        ${t([["Team"], ["Type"], ["IC"], ["Status"], ["Incident"]], x.imts.map((r) => [esc(r.team), esc(r.type), esc(r.incident_commander), esc(r.status), esc(r.incident)]))}</details>`;
  }
  async function downloadDay(date) {
    const D = await loadDetail();
    const x = dayData(date, D);
    const sheet = (name, rows) => { const cols = rows.length ? Object.keys(rows[0]) : ["(nothing archived)"]; return { name, cols: cols.map(() => 14), rows: [cols.map((c) => ({ v: c, s: "head" })), ...rows.map((r) => cols.map((c) => { const v = r[c]; const n = parseFloat(v); return v !== "" && String(n) === String(v).trim() ? n : v; }))] }; };
    const sheets = [sheet("PL", [...x.runs.map((h) => ({ what: `this tool (${h.run_time})`, pl: h.pl, score: h.score })), ...(x.published ? [{ what: "published", pl: x.published.pl, score: "" }] : []),
      ...(x.actual ? [{ what: `actual (${x.actual.source})`, pl: x.actual.pl, score: "" }] : []), ...x.forecasts.map((f) => ({ what: `forecast issued ${f.issued}, lead ${f.lead_days}`, pl: f.pl, score: f.score }))]),
      sheet("Weather by PSA", x.raws), sheet("Weather by station", x.stations), sheet("Weather checks", x.checks), sheet("ERC BI by PSA", x.ercy), sheet("ERC BI by station", x.ercSt),
      sheet("Fire starts", x.starts ? [x.starts] : []), sheet("New fires", x.fires), sheet("Crews", x.crews), sheet("IMTs", x.imts)];
    downloadBytes(window.PL_XLSX(sheets), `SWA_PL_day_${date}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }
  VIEW.history = () => `
    ${head("History &amp; Data", "Every scheduled run is archived. Each day's new fire starts (WFIGS) and RAWS weather are kept alongside that day's PL, building a record to check whether the PL calculation tracks real fire activity.")}
    <section class="panel" id="cal-panel">
      <div class="panel-head"><h3>Look up a day</h3>
        <div class="btn-row"><label class="field"><span>Date</span><input type="date" id="cal-date" value="${esc(cal.date)}" max="${esc(Review.addDays(todayIso(), -1))}"></label>
          <button class="btn" data-act="cal-dl" ${cal.date ? "" : "disabled"}>Download this day (Excel)</button></div></div>
      <div id="cal-out"><p class="muted small">Pick a date to see that day's weather by PSA and station (RAWS and ASOS/AWOS, after the quality checks), ERC/BI by PSA and station, new fire starts, the PL, the forecasts made for it, and crews and IMTs.</p></div>
    </section>
    <div class="grid-2">
      <section class="panel">${yesterdayStarts()}</section>
      <section class="panel">${yesterdayRaws()}</section>
    </div>
    <section class="panel" id="summary"><p class="muted">Loading the archive…</p></section>`;
  AFTER.history = [async () => {
    if (cal.date) showDay(cal.date);
    if (archive.loaded) return;
    await loadArchive();
    if (view === "history") { const s = $("#summary"); if (s) s.innerHTML = SUMMARY.history(); }
  }];

  function yesterdayStarts() {
    const f = state.fireStarts;
    if (!f || !f.daily) return `<h3>New fire starts</h3><p class="muted">Fire starts appear after the first scheduled run (from WFIGS incident locations).</p>`;
    const y = f.daily[f.to] || { total: 0, lightning: 0, human: 0, unknown: 0, acres: 0, byPsa: {} };
    const week = Object.entries(f.daily).sort(([a], [b]) => a.localeCompare(b));
    const psaRows = C.psas.filter((p) => (y.byPsa[p.ercId] || {}).total).map((p) => { const b = y.byPsa[p.ercId];
      return `<tr><td class="psa-id">${p.id}</td><td class="psa-name">${esc(p.name)}</td><td class="num">${b.total}</td><td class="num">${b.lightning}</td><td class="num">${b.human}</td><td class="num">${b.unknown}</td></tr>`; }).join("");
    return `<div class="panel-head"><h3>New fire starts · ${fmtDate(f.to)}</h3><span class="muted small">${esc(f.source || "")}${f.fetchedAt ? ` · pulled ${fmtDate(f.fetchedAt, true)}` : ""}</span></div>
      <div class="stats">
        <div class="stat"><span class="k">Total</span><span class="v">${y.total}</span></div>
        <div class="stat cause-l"><span class="k">Lightning</span><span class="v">${y.lightning}</span></div>
        <div class="stat cause-h"><span class="k">Human</span><span class="v">${y.human}</span></div>
        <div class="stat cause-u"><span class="k">Unknown</span><span class="v">${y.unknown}</span></div>
        <div class="stat"><span class="k">Acres</span><span class="v">${y.acres}</span></div>
      </div>
      ${psaRows ? `<div class="table-wrap"><table><thead><tr><th>PSA</th><th>Description</th><th class="num">Starts</th><th class="num">Lightning</th><th class="num">Human</th><th class="num">Unknown</th></tr></thead><tbody>${psaRows}</tbody></table></div>` : ""}
      <p class="muted small">Last 7 days: ${week.map(([d, s]) => `${d.slice(5).replace("-", "/")} <b>${s.total}</b>`).join(" · ")}. Recent days are re-counted each run because reports arrive late.</p>`;
  }
  function yesterdayRaws() {
    const w = state.raws || {}, nf = state.femsNfdr || {};
    if (!w.byPsa && !nf.byPsa) return `<h3>Weather</h3><p class="muted">Weather summaries appear after the first scheduled run (every RAWS from FEMS and every ASOS/AWOS from the Iowa Environmental Mesonet in each PSA).</p>`;
    const stn = (x) => x.asosStations !== undefined ? `<span title="RAWS + ASOS/AWOS reporting">${x.rawsStations ?? 0} + ${x.asosStations}</span>` : x.stationsListed ? `${x.stations}/${x.stationsListed}` : x.stations ?? "";
    const rows = C.psas.map((p) => { const x = (w.byPsa || {})[p.ercId] || {}, n = (nf.byPsa || {})[p.ercId] || {};
      return `<tr><td class="psa-id">${p.id}</td><td class="num">${stn(x)}</td><td class="num">${x.avgMaxTemp ?? ""}</td><td class="num">${x.avgMinRh ?? ""}</td><td class="num">${x.lowestRh ?? ""}</td><td class="num">${x.maxGust ?? ""}</td><td class="num">${x.avgPrecip ?? ""}</td><td class="num">${x.wettingRain ?? ""}</td><td>${x.windEvent ? `<span class="chip" data-r="High">${x.windyStations} stns 40+</span>` : ""}</td><td class="num">${n.erc ?? ""}</td><td class="num">${n.bi ?? ""}</td></tr>`; }).join("");
    return `<div class="panel-head"><h3>Weather · ${fmtDate(w.date || nf.date)}</h3><span class="muted small">Every RAWS (FEMS) and ASOS/AWOS (Iowa Environmental Mesonet) in the PSA, quality-checked; ERC-Y/BI-Y at 13:00 from the SWCC station list (archive only)</span></div>
      ${w.asosError ? `<p class="warn small">ASOS/AWOS weren't added on this run: ${esc(w.asosError)}</p>` : ""}
      <div class="table-wrap"><table class="raws-table"><thead><tr><th>PSA</th><th class="num" title="RAWS + ASOS/AWOS stations reporting">Stns (RAWS + ASOS)</th><th class="num">Max °F (avg)</th><th class="num">Min RH % (avg)</th><th class="num">Lowest RH %</th><th class="num">Max gust mph</th><th class="num">Precip in (avg)</th><th class="num">Wetting rain stns</th><th>Wind event</th><th class="num">ERC-Y</th><th class="num">BI-Y</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${rawsChecks(w)}`;
  }

  // Weather checks split by what happened: removed (not counted) vs kept (counted) vs flagged (counted).
  function checkGroups(list, head, row) {
    const groups = [
      ["Removed: not counted", "dropped", list.filter((c) => /dropped/.test(c.action || ""))],
      ["Checked and kept: counted as a real wind event", "kept", list.filter((c) => /wind event/.test(c.action || ""))],
      ["Flagged to look at: still counted", "flag", list.filter((c) => !/dropped|wind event/.test(c.action || ""))],
    ].filter((g) => g[2].length);
    return groups.map(([title, cls, rows]) => `<h5 class="chk-group chk-${cls}">${title} <span class="muted">(${rows.length})</span></h5>
      <div class="table-wrap"><table class="chk-table chk-${cls}"><thead><tr>${head}</tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`).join("");
  }
  /* Weather panel: the quality-check list, split into removed / kept / flagged. */
  function rawsChecks(w) {
    const list = (w && w.checks) || [];
    if (!w || !w.byPsa) return "";
    if (!list.length) return `<p class="small import-ok">Quality checks: every reading passed.</p>`;
    const dropped = list.filter((c) => c.action === "dropped").length;
    const keptWind = list.filter((c) => /wind event/.test(c.action)).length;
    const row = (c) => `<tr><td class="psa-id">${esc(c.psa)}</td><td>${esc(c.name || c.id)}${c.network === "ASOS/AWOS" ? ` <span class="tag">ASOS/AWOS</span>` : ""}</td><td>${esc(c.field)}</td><td>${esc(c.hour || "day")}</td><td class="num">${esc(c.value)}</td><td>${esc(c.reason)}</td></tr>`;
    return `<details class="help"><summary>Quality checks removed ${dropped} reading${dropped === 1 ? "" : "s"}${keptWind ? `, kept ${keptWind} high gust${keptWind === 1 ? "" : "s"} as a wind event` : ""}${list.length - dropped - keptWind ? `, flagged ${list.length - dropped - keptWind} to look at` : ""}</summary>
      ${checkGroups(list, `<th>PSA</th><th>Station</th><th>Reading</th><th>Hour</th><th class="num">Value</th><th>Why</th>`, row)}
      <p class="muted small">Removed readings are left out of the PSA numbers above; kept and flagged readings are in them. Checks: physical limits, FEMS suspicious flags, one-hour spikes, stuck sensors, stations far from the rest of their PSA, and gauge resets. A high or odd-looking gust is kept as a wind event only when something backs it up at a similar strength. Up to 75 mph: the station's own sustained wind (40% of the gust), the hour before or after (70%), an outflow signature, or another RAWS or ASOS/AWOS in the PSA within 2 hours (60%). Over 75 mph: only another station (80%, or 75% over 90 mph). A station with a bad gust removed in the last 30 days needs another station for any odd gust. The rules are spelled out on the <a href="#calc">Calculations</a> page.</p></details>`;
  }
  SUMMARY.history = () => {
    if (!archive.loaded) return `<p class="muted">Loading the archive…</p>`;
    const days = joinedDays();
    if (!archive.history.length && !archive.daily.length) return `<div class="panel-head"><h3>PL score and new fire starts</h3></div>
      <div class="chart-empty"><p><b>No archived runs on this site yet.</b></p><p class="muted small">The chart appears after the update job runs once (8 AM or 9 PM Mountain, or <b>Actions → Update PL data → Run workflow</b> on GitHub). If runs have happened but nothing shows here, the repository's <code>.github/workflows/update-data.yml</code> is an older copy that doesn't save the archive; replace it with the current one. The first run also fills in this year's fire starts from WFIGS; the PL line then grows by one point a day.</p></div>${downloads()}`;
    return `${archive.example ? `<p class="warn small">Example data for this preview. The real archive fills in from the scheduled runs.</p>` : ""}
      <div class="panel-head"><h3>PL score and new fire starts</h3><span class="legend" id="hist-legend"><span><i style="background:var(--ink)"></i>PL score (morning run, today's criteria)</span><span><i style="background:var(--c-light)"></i>Lightning</span><span><i style="background:var(--c-human)"></i>Human</span><span><i style="background:var(--c-unk)"></i>Unknown</span>${maLegend(days.filter((d) => { const [f, t] = histRange(days); return d.date >= f && d.date <= t; }), (d) => (d.starts ? n0(d.starts.total) : null))}<span><i style="background:linear-gradient(90deg,var(--pl1),var(--pl2),var(--pl3))"></i>Official PL (bar under the chart)</span></span></div>
      ${histRangeBar(days)}
      <figure class="chart" id="hist-chart">${histChartFor(days)}</figure>
      <p class="muted small">Pick any start and end date (the last 4 months to start). Whether the criteria are working, over any range or season, is on <a href="#review">Season Review</a>.</p>
      ${archive.history.length < 2 ? `<p class="muted small">${archive.history.length ? "One run archived so far" : "No runs archived yet"}: the PL line builds up one point a day from the first scheduled run. Fire starts before that come from WFIGS.</p>` : ""}
      ${calibration(days)}
      ${recentRuns()}
      ${downloads()}`;
  };
  /* 3-day and 7-day moving averages of total new starts (trailing; a day needs the full window of days with data) */
  // legend for the moving-average lines, with the latest value of each (new fire starts per day)
  function maLegend(days, get) {
    const v = days.map(get), last = (win) => { for (let i = v.length - 1; i >= win - 1; i--) { const w = v.slice(i - win + 1, i + 1); if (w.every((y) => y !== null && y !== undefined && Number.isFinite(+y))) return { avg: w.reduce((a, y) => a + +y, 0) / win, date: days[i].date }; } return null; };
    const one = (win, cls) => { const l = last(win); return `<span><i class="ma" style="background:var(${cls})"></i>${win}-day average of new fire starts${l ? `: <b>${l.avg.toFixed(1)}</b>/day <span class="muted">(to ${esc(fmtDate(l.date).replace(/, \d{4}$/, ""))})</span>` : ""}</span>`; };
    return `<span class="ma-legend">${one(3, "--ma3")}${one(7, "--ma7")}</span>`;
  }
  /* Draws the 3-day and 7-day moving-average lines of new fire starts on a chart. */
  function startsAverages(days, x, ys, get) {
    const vals = days.map(get);
    const one = (win, color, width) => {
      const segs = []; let cur = [];
      vals.forEach((_, i) => {
        const w = vals.slice(Math.max(0, i - win + 1), i + 1);
        const ok = i >= win - 1 && w.every((v) => v !== null && v !== undefined && Number.isFinite(+v));
        if (!ok) { if (cur.length > 1) segs.push(cur); cur = []; return; }
        const avg = w.reduce((a, v) => a + +v, 0) / win;
        cur.push(`${x(i).toFixed(1)},${ys(avg).toFixed(1)}`);
      });
      if (cur.length > 1) segs.push(cur);
      return segs.map((p) => `<polyline points="${p.join(" ")}" fill="none" stroke="var(${color})" stroke-width="${width}" stroke-linejoin="round"><title>${win}-day average of new starts</title></polyline>`).join("");
    };
    return one(3, "--ma3", 1.75) + one(7, "--ma7", 2.5);
  }
  /* History chart date range: the last 4 months unless a start/end date is picked (kept until the page reloads) */
  const hist = { from: "", to: "" };
  /* History chart: the default range is the last 4 months of the archive. */
  function histDefault(days) {
    const last = days.length ? days[days.length - 1].date : new Date().toISOString().slice(0, 10);
    const d = new Date(`${last}T12:00:00`); d.setMonth(d.getMonth() - 4);
    return [d.toISOString().slice(0, 10), last];
  }
  function histRange(days) { const [f0, t0] = histDefault(days); return [hist.from || f0, hist.to || t0]; }
  function histRangeBar(days) {
    const [f, t] = histRange(days), first = days.length ? days[0].date : "", last = days.length ? days[days.length - 1].date : "";
    return `<div class="row rv-row no-print">
      <label class="field"><span>Start date</span><input type="date" id="hist-from" value="${esc(f)}" min="${esc(first)}" max="${esc(last)}"></label>
      <label class="field"><span>End date</span><input type="date" id="hist-to" value="${esc(t)}" min="${esc(first)}" max="${esc(last)}"></label>
      <div class="btn-row"><button class="btn" data-act="hist-4mo">Last 4 months</button><button class="btn" data-act="hist-all">Everything</button></div></div>`;
  }
  function histChartFor(days) {
    const [f, t] = histRange(days);
    const pick = days.filter((d) => d.date >= f && d.date <= t);
    return pick.length > 1 ? historyChart(pick) : `<p class="muted">No archived days between ${esc(f)} and ${esc(t)}.</p>`;
  }
  function redrawHistChart() { const days = joinedDays(); const fig = $("#hist-chart"); if (fig) fig.innerHTML = histChartFor(days); const ml = document.querySelector("#hist-legend .ma-legend"); if (ml) { const [f0, t0] = histRange(days); ml.outerHTML = maLegend(days.filter((d) => d.date >= f0 && d.date <= t0), (d) => (d.starts ? n0(d.starts.total) : null)); } const a = $("#hist-from"), b = $("#hist-to"); const [f, t] = histRange(days); if (a) a.value = f; if (b) b.value = t; }
  /* Official PL by date: the SWCC published list, overridden by NICC/SWCC readings (data/archive/actual_pl.csv). */
  function officialPl() {
    const out = {};
    for (const r of archive.imported || []) if (/^[1-5]$/.test(String(r.pl))) out[r.date] = { pl: +r.pl, source: "published list" };
    for (const r of archive.actual || []) if (/^[1-5]$/.test(String(r.pl))) out[r.date] = { pl: +r.pl, source: r.source || "NICC" };
    return out;
  }
  function historyChart(days) {
    if (!days.length) return "";
    const W = 760, H = 292, L = 44, R = 44, T = 30, B = 46;
    const n = days.length, bw = Math.max(2, ((W - L - R) / n) * 0.7);
    const x = (i) => L + ((i + 0.5) * (W - L - R)) / n;
    const maxS = Math.max(4, ...days.map((d) => n0(d.starts && d.starts.total) || 0));
    const ys = (v) => T + (1 - v / maxS) * (H - T - B), yp = (v) => T + (1 - v) * (H - T - B);
    const bands = C.plLevels.map((l, i) => { const top = (C.plLevels[i + 1] || { min: 1 }).min;
      return `<rect class="pl-band" x="${L}" width="${W - L - R}" y="${yp(top)}" height="${yp(l.min) - yp(top)}" fill="var(--pl${l.pl})"/>`; }).join("");
    const bars = days.map((d, i) => { if (!d.starts) return "";
      let y0 = H - B; const parts = [["lightning", "var(--c-light)"], ["human", "var(--c-human)"], ["unknown", "var(--c-unk)"]];
      return parts.map(([k, c]) => { const v = n0(d.starts[k]) || 0; if (!v) return ""; const h = (H - T - B) * (v / maxS); y0 -= h;
        return `<rect x="${x(i) - bw / 2}" y="${y0}" width="${bw}" height="${h}" fill="${c}"><title>${d.date}: ${v} ${k}</title></rect>`; }).join(""); }).join("");
    const pts = days.map((d, i) => (d.run ? `${x(i)},${yp(nowScore(d.run) || 0)}` : null)).filter(Boolean);
    const line = pts.length > 1 ? `<polyline points="${pts.join(" ")}" fill="none" stroke="var(--ink)" stroke-width="2"/>` : "";
    const dots = days.map((d, i) => (d.run ? `<circle cx="${x(i)}" cy="${yp(nowScore(d.run) || 0)}" r="3" fill="var(--ink)"><title>${d.date}: PL${nowPl(d.run)} (${nowScore(d.run).toFixed(3)})${esc(wasNote(d.run))}</title></circle>` : "")).join("");
    const yl = [0, 0.25, 0.5, 0.75, 1].map((v) => `<text x="${L - 6}" y="${yp(v) + 4}" text-anchor="end">${v}</text>`).join("");
    const yr = [0, Math.round(maxS / 2), maxS].map((v) => `<text x="${W - R + 6}" y="${ys(v) + 4}">${v}</text>`).join("");
    // published PL as a coloured strip under the plot
    const cw = (W - L - R) / n;
    // the official SW PL each day (NICC / SWCC; the published list before the archive started) as a coloured strip
    const off = officialPl();
    const strip = days.map((d, i) => { const o = off[d.date]; return o ? `<rect x="${(L + i * cw).toFixed(2)}" y="${H - B + 4}" width="${(cw + 0.4).toFixed(2)}" height="9" fill="var(--pl${o.pl})"><title>${d.date}: official PL${o.pl} (${esc(o.source)})</title></rect>` : ""; }).join("");
    const step = Math.ceil(n / 8);
    const xl = days.map((d, i) => (i % step === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 12}" text-anchor="middle">${+d.date.slice(5, 7)}/${+d.date.slice(8)}</text>` : "")).join("");
    const ma = startsAverages(days, x, ys, (d) => (d.starts ? n0(d.starts.total) : null));
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="PL score and daily new fire starts">${bands}${bars}${ma}${line}${dots}${strip}${yl}${yr}${xl}
      <text x="4" y="14" class="axis">PL score</text><text x="${W - R + 6}" y="14" class="axis">Starts</text></svg>`;
  }
  /* History & Data: groups archived runs by PL or by an element's rating and shows the fire that followed. */
  function calibration(days) {
    const groups = {
      pl: { label: "PL", key: (r) => `PL${r.pl}`, order: ["PL1", "PL2", "PL3", "PL4", "PL5"] },
      fire_rating: { label: "Fire Activity rating", key: (r) => r.fire_rating },
      crews_rating: { label: "Crew availability rating", key: (r) => crewsRatingShown(r) },
      outlook_rating: { label: "7-Day trend rating", key: (r) => r.outlook_rating },
      danger_rating: { label: "ERCy rating", key: (r) => r.danger_rating },
    };
    const g = groups[archive.groupBy] || groups.pl;
    const order = g.order || ["Minimum", "Low", "Moderate", "High", "Maximum", "Extreme"];
    const paired = days.filter((d) => d.run && d.starts);
    const by = {};
    for (const d of paired) (by[g.key(d.run)] = by[g.key(d.run)] || []).push(d);
    const avg = (list, k) => (list.reduce((a, d) => a + (n0(d.starts[k]) || 0), 0) / list.length).toFixed(1);
    const rows = order.filter((k) => by[k]).map((k) => { const list = by[k];
      return `<tr><td>${g === groups.pl ? `<b>${k}</b>` : chip(k)}</td><td class="num">${list.length}</td><td class="num"><b>${avg(list, "total")}</b></td><td class="num">${avg(list, "lightning")}</td><td class="num">${avg(list, "human")}</td><td class="num">${avg(list, "unknown")}</td><td class="num">${Math.max(...list.map((d) => n0(d.starts.total) || 0))}</td><td class="num">${avg(list, "acres")}</td></tr>`; }).join("");
    // correlation between morning score and that day's starts
    let r = "";
    if (paired.length >= 5) {
      const xs = paired.map((d) => n0(d.run.score) || 0), ysv = paired.map((d) => n0(d.starts.total) || 0);
      const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ysv.reduce((a, b) => a + b, 0) / ysv.length;
      const cov = xs.reduce((a, v, i) => a + (v - mx) * (ysv[i] - my), 0), vx = xs.reduce((a, v) => a + (v - mx) ** 2, 0), vy = ysv.reduce((a, v) => a + (v - my) ** 2, 0);
      if (vx && vy) r = (cov / Math.sqrt(vx * vy)).toFixed(2);
    }
    return `<div class="panel-head"><h3>Does the PL track fire activity?</h3>
        <label class="field row-inline"><span>Group days by</span><select id="hist-group">${Object.entries(groups).map(([k, v]) => `<option value="${k}" ${k === archive.groupBy ? "selected" : ""}>${v.label}</option>`).join("")}</select></label></div>
      ${rows ? `<div class="table-wrap"><table><thead><tr><th>${esc(g.label)}</th><th class="num">Days</th><th class="num">Avg starts/day</th><th class="num">Lightning</th><th class="num">Human</th><th class="num">Unknown</th><th class="num">Most in a day</th><th class="num">Avg acres/day</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<p class="muted">Needs days that have both a morning run and a fire-start count.</p>`}
      <p class="muted small">${paired.length} day${paired.length === 1 ? "" : "s"} with both a morning PL and fire starts.${r !== "" ? ` Correlation between the morning PL score and that day's starts: <b>${r}</b> (1 = moves together, 0 = no relation).` : " A correlation appears after 5 such days."} If higher PLs don't line up with more starts over a season, the weights or thresholds in <code>js/config.js</code> are worth revisiting.</p>`;
  }
  /* History & Data: table of the latest archived runs (all of them when "show all" is on). */
  /* History shows every archived run re-scored with today's criteria (the job refreshes the model_* columns every
     run), so a rule fixed later (e.g. the off-season quiet rule, Dec 14 and Dec 17, 2026) doesn't leave old bumps in
     the chart. What was published at the time stays in history.csv (pl, score, fire_rating) and in the downloads,
     and shows in the tooltip / as "was …" when it differs. */
  const has = (v) => v !== "" && v !== undefined && v !== null;
  const nowScore = (h) => (h.origin !== "imported" && has(h.model_score) ? +h.model_score : +h.score);
  const nowPl = (h) => (h.origin !== "imported" && has(h.model_pl) ? +h.model_pl : +h.pl);
  const nowFire = (h) => (h.origin !== "imported" && has(h.model_fire_rating) ? h.model_fire_rating : h.fire_rating);
  const wasNote = (h) => (Math.abs(nowScore(h) - +h.score) > 1e-9 || nowPl(h) !== +h.pl ? ` (published at the time: PL${h.pl}, ${(+h.score).toFixed(3)})` : "");
  function recentRuns() {
    if (!archive.history.length) return "";
    const list = archive.allRuns ? archive.history.slice().reverse() : archive.history.slice(-14).reverse();
    const rows = list.map((h) => `<tr${wasNote(h) ? ` title="Re-scored with today's criteria${esc(wasNote(h))}"` : ""}><td>${fmtDate(h.run_time, true)}</td><td><span class="pl-mini" data-pl="${nowPl(h)}">PL${nowPl(h)}</span></td><td class="num">${nowScore(h).toFixed(3)}${wasNote(h) ? `<span class="was">was ${(+h.score).toFixed(3)}</span>` : ""}</td>
      <td>${chip(nowFire(h))}</td><td>${chip(crewsRatingShown(h), false, true)}</td><td>${chip(h.outlook_rating)}</td><td>${chip(h.danger_rating)}</td>
      <td class="num">${h.starts_total || "–"}</td><td>${h.snapshot && !archive.example ? `<a href="${esc(h.snapshot)}" target="_blank" rel="noopener">data</a>` : ""}</td></tr>`).join("");
    const more = archive.history.length > 14 ? `<button class="btn" data-act="all-runs">${archive.allRuns ? "Show the last 14 only" : `Show all ${archive.history.length} runs`}</button>` : "";
    return `<div class="panel-head"><h3>${archive.allRuns ? `All ${archive.history.length} runs` : "Recent runs"}</h3>${more}</div><div class="table-wrap${archive.allRuns ? " tall" : ""}"><table><thead><tr><th>Run</th><th>PL</th><th class="num">Score</th><th>Fire / Complexity</th><th>Crews</th><th>7-Day</th><th>ERCy</th><th class="num">Starts (prev. day)</th><th>Snapshot</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  /* Workbooks with one tab per crew, team or station, each tab listed by day (the last run of each day). */
  const BOOKS = {
    "crews-swa": { label: "SWA Type 1 IHC", file: "crews_daily.csv", out: "SWA_Type1_IHC_by_crew", filter: (r) => r.list === "SWA Type 1 IHC", key: (r) => r.crew,
      cols: [["date", "Date"], ["status", "Status"], ["location", "Location"], ["incident", "Incident"], ["date_committed", "Date committed"], ["remarks", "Remarks"], ["type", "Type"], ["home_state", "Home state"], ["home_dispatch", "Home dispatch"], ["home_unit", "Home unit"], ["day_off", "Day off"], ["sheet_update", "Sheet updated"]] },
    "crews-ooa": { label: "OOA Type 1 IHC in SWA", file: "crews_daily.csv", out: "OOA_Type1_IHC_by_crew", filter: (r) => r.list === "OOA Type 1 IHC", key: (r) => r.crew },
    "crews-t2ia": { label: "SWA Type 2IA", file: "crews_daily.csv", out: "SWA_Type2IA_by_crew", filter: (r) => r.list === "SWA Type 2IA", key: (r) => r.crew },
    "imts-cimt": { label: "CIMTs", file: "imts_daily.csv", out: "CIMTs_by_team", filter: (r) => r.type === "CIMT", key: (r) => `CIMT ${r.team} ${r.incident_commander || ""}`.trim(),
      cols: [["date", "Date"], ["status", "Status"], ["incident", "Incident"], ["date_committed", "Date committed"], ["remarks", "Remarks"], ["incident_commander", "Incident Commander"], ["zone", "Zone"], ["home", "Home"], ["sheet_update", "Sheet updated"]] },
    "imts-t3": { label: "Type 3 IMTs", file: "imts_daily.csv", out: "Type3_IMTs_by_team", filter: (r) => r.type === "3", key: (r) => `${r.team}${r.incident_commander ? ` (${r.incident_commander})` : ""}` },
    "imts-other": { label: "Other IMTs", file: "imts_daily.csv", out: "Other_IMTs_by_team", filter: (r) => r.type !== "CIMT" && r.type !== "3", key: (r) => `${r.type} ${r.team}${r.incident_commander ? ` (${r.incident_commander})` : ""}` },
    "ercy-stations": { label: "FEMS ERC/BI stations", file: "ercy_stations_daily.csv", out: "ERC_BI_by_station", key: (r) => `${r.station} ${r.station_id}`, perDay: "first",
      cols: [["date", "Date"], ["psa", "PSA"], ["erc", "ERC (daily max)"], ["bi", "BI (daily max)"], ["reported", "Reported"], ["source", "Source"]] },
    "wx-raws": { label: "RAWS weather stations", file: "raws_stations_daily.csv", out: "RAWS_by_station", filter: (r) => r.network === "RAWS", key: (r) => `${r.station} ${r.station_id}`,
      cols: [["date", "Date"], ["psa", "PSA"], ["hours", "Hours reported"], ["max_temp_f", "Max temp °F"], ["min_rh", "Min RH %"], ["max_gust_mph", "Max gust mph"], ["precip_in", "Precip in"], ["checks", "Readings removed"]] },
    "wx-asos": { label: "ASOS/AWOS weather stations", file: "raws_stations_daily.csv", out: "ASOS_AWOS_by_station", filter: (r) => r.network !== "RAWS", key: (r) => { const c = String(r.station_id).replace(/^ASOS:/, ""); return String(r.station).includes(`(${c})`) ? r.station : `${r.station} (${c})`; } },
  };
  BOOKS["crews-ooa"].cols = BOOKS["crews-t2ia"].cols = BOOKS["crews-swa"].cols;
  BOOKS["imts-t3"].cols = BOOKS["imts-other"].cols = BOOKS["imts-cimt"].cols;
  BOOKS["wx-asos"].cols = BOOKS["wx-raws"].cols;
  async function downloadBook(id, btn) {
    const B = BOOKS[id]; if (!B) return;
    const was = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Building…"; }
    try {
      const rows = (await archive.getFile(B.file)).filter((r) => r.date && (!B.filter || B.filter(r)));
      if (!rows.length) { toast(`Nothing archived yet for ${B.label}`); return; }
      const by = new Map();
      for (const r of rows) {
        const k = String(B.key(r) || "").trim() || "(no name)";
        const days = by.get(k) || by.set(k, new Map()).get(k);
        const prev = days.get(r.date); // one row per day: the last run that day
        if (!prev || (B.perDay !== "first" && String(r.run_time || "") >= String(prev.run_time || ""))) days.set(r.date, r);
      }
      const used = new Set(), safe = (n) => { let b = n.replace(/[\[\]:*?/\\]/g, "-").slice(0, 31) || "Sheet", out = b, i = 2; while (used.has(out.toLowerCase())) out = `${b.slice(0, 27)} (${i++})`; used.add(out.toLowerCase()); return out; };
      const names = [...by.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const numCol = (k) => /^(erc|bi|hours|max_temp_f|min_rh|max_gust_mph|precip_in|checks)$/.test(k);
      const sheets = [{ name: "About", cols: [30, 60], rows: [[{ v: `${B.label}: one tab per ${/crews/.test(id) ? "crew" : /imts/.test(id) ? "team" : "station"}`, s: "title" }],
        ["Tabs", names.length], ["Days", `${rows.reduce((a, r) => (a < r.date ? a : r.date), "9999")} to ${rows.reduce((a, r) => (a > r.date ? a : r.date), "")}`],
        ["Each tab", "One row per day, newest first (the last scheduled run of the day)"], ["From", `data/archive/${B.file}`], ["Made", nowLocal().replace("T", " ")]] }];
      for (const n of names) {
        const days = [...by.get(n).values()].sort((a, b) => (a.date < b.date ? 1 : -1));
        sheets.push({ name: safe(n), cols: B.cols.map(([k]) => (k === "remarks" || k === "source" ? 34 : k === "incident" ? 24 : 13)),
          rows: [B.cols.map(([, h]) => ({ v: h, s: "head" })), ...days.map((r) => B.cols.map(([k]) => (numCol(k) && r[k] !== "" && Number.isFinite(+r[k]) ? +r[k] : r[k] ?? "")))] });
      }
      downloadBytes(window.PL_XLSX(sheets), `${B.out}_${todayIso()}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } finally { if (btn) { btn.disabled = false; btn.textContent = was; } }
  }
  const bookButtons = (ids) => `<div class="btn-row">${ids.map((id) => `<button class="btn" data-act="book" data-book="${id}">${esc(BOOKS[id].label)}</button>`).join("")}</div>`;
  const RESOURCE_FILES = [["crews_daily.csv", "Every crew (SWA Type 1 IHC, OOA Type 1 IHC, SWA Type 2IA) with its status, location and incident, every run"],
    ["imts_daily.csv", "Every IMT with its status and incident, every run"]];
  function downloads() {
    const files = [["history.csv", "Every run: PL, score, each element's rating and inputs, previous-day starts and RAWS"],
      ["fire_starts_daily.csv", "New starts per day by cause, acres, and per PSA"], ["fire_starts.csv", "Every fire: date, cause, acres, PSA, location"],
      ["outlook_psa_daily.csv", "7-Day Day 1–7 levels per PSA for every issue date"],
      ["ercy_psa_daily.csv", "PSA ERCy/BIy value and percentile for every date (FEMS, worked out like the NFDRSy workbook)"],
      ["ercy_stations_daily.csv", "Each FEMS station's daily ERC and BI behind those values"],
      ["forecast_pl.csv", "Every PL forecast (today + 4 days) made by each run"],
      ["actual_pl.csv", "The actual SW PL each day (NICC / SWCC)"],
      ["published_pl.csv", "PLs published before the archive started (Jan 1 – Nov 16, 2026)"],
      ["raws_daily.csv", "Weather per day and PSA (RAWS + ASOS/AWOS): max temp, min RH, max gust, precip, wind event"],
      ["raws_stations_daily.csv", "The same per station (RAWS and ASOS/AWOS), after the quality checks"],
      ["raws_checks.csv", "Every weather reading the quality checks removed, kept as a wind event, or flagged, and why"],
      ["fems_erc_bi_daily.csv", "FEMS fuel model Y ERC and BI per day and PSA (13:00 reading and daily max)"],
      ["fems_erc_bi_stations.csv", "The same per station, for the SWCC ERC station list"],
      ...RESOURCE_FILES];
    return `<h3>Download the database</h3>
      <p class="small"><b>One tab per station</b> (Excel, each tab listed by day):</p>${bookButtons(["ercy-stations", "wx-raws", "wx-asos"])}
      <p class="small"><b>One tab per crew or team:</b> on <a href="#model">Model &amp; Data</a>.</p>
      <p class="small"><b>Everything as CSV:</b></p><ul class="dl-list">${files.map(([f, d]) => `<li><a href="data/archive/${f}" download>${f}</a> <span class="muted small">${d}</span></li>`).join("")}</ul>
      <p class="muted small">Nothing is ever deleted: every run's full data is kept in <code>data/archive/snapshots/</code> and every CSV keeps all its rows. The CSVs open in Excel. <code>history.csv</code> has, for every run, the PL published at the time and <code>model_pl</code>: what the current criteria in js/config.js give for that run (re-scored on every update).</p>`;
  }

  /* ---------- Model & Data ---------- */
  VIEW.model = () => {
    const custom = state.preset === "custom";
    const w = calc.weightsFor(state);
    return `
    ${head("Model &amp; Data", "Choose element weights, move data in and out, and see how the PL is calculated.")}
    <section class="panel"><h3>Crew and IMT archive</h3>
      <p class="small">Every scheduled run saves every crew's and IMT's status, so availability over a season can be looked back on and compared with fire activity.</p>
      <p class="small"><b>Excel, one tab per crew</b> (each tab listed by day, newest first):</p>${bookButtons(["crews-swa", "crews-ooa", "crews-t2ia"])}
      <p class="small"><b>Excel, one tab per team:</b></p>${bookButtons(["imts-cimt", "imts-t3", "imts-other"])}
      <p class="small"><b>Everything as one CSV:</b></p>
      <ul class="dl-list">${RESOURCE_FILES.map(([f, d]) => `<li><a href="data/archive/${f}" download>${f}</a> <span class="muted small">${d}</span></li>`).join("")}</ul>
      <p class="muted small">The whole database (weather, fire starts, ERC/BI, forecasts) is under <a href="#history">History &amp; Data</a>.</p></section>
    <div class="grid-2">
      <section class="panel">
        <h3>Year-round weights</h3>
        <p class="small">One weighting all year (there are no shoulder or fire season settings). ${esc(C.weightPresets[C.defaultPreset].source)}.${custom ? ` <b>Showing your own trial weights</b> (this browser only). <button class="btn" data-act="weights-reset">Back to year-round</button>` : ""}</p>
        <div class="table-wrap"><table><thead><tr><th>Element</th><th class="num">Max contribution</th></tr></thead><tbody>
          ${C.elements.filter((e) => e.inPl !== false).map((e) => `<tr><td>${esc(e.name)}</td><td class="num">${EDIT ? `<input type="number" step="0.05" min="0" max="1" id="w-${e.key}" data-path="weights.${e.key}" data-num value="${w[e.key]}">` : fmt2(w[e.key])}</td></tr>`).join("")}
        </tbody></table></div>
        <p class="muted small">IMTs aren't a separate element: they count inside Fire Activity. ${EDIT ? "Changing a weight here tries it in this browser only." : "Weights are set in <code>js/config.js</code>; Season Review → Try different criteria tests other weights on past days."}</p>
        <div id="summary"></div>
      </section>
      <section class="panel">
        <h3>Save and share data</h3>
        <p class="muted small">Your edits are saved automatically in this browser. To share a PL with others, download the data file and commit it to the repository as <code>data/current.json</code>. Everyone opening the site then starts from it.</p>
        <div class="btn-row">
          <button class="btn primary" data-act="export">Download data file</button>
          <button class="btn" data-act="copy-json">Copy data as JSON</button>
          <label class="btn" for="import-file">Open data file…</label>
          <input type="file" id="import-file" accept=".json,application/json" hidden>
        </div>
        <div class="btn-row">
          <button class="btn danger" data-act="reset-ask" ${published ? "" : "disabled"}>Discard my edits, reload published data</button>
        </div>
        <div id="reset-confirm"></div>
        <details class="help"><summary>How the PL is calculated</summary>
          <div class="prose small">
            <p>Each element is rated Minimum, Low, Moderate, High or Maximum (ERCy can also be Extreme). The rating maps to a multiplier:</p>
            <ul><li>Fire Activity, 7-Day trend, ERCy: Minimum 0 · Low 0.25 · Moderate 0.5 · High 0.75 · Maximum/Extreme 1</li>
              <li>IMT and crew availability (inverted): Maximum 0 · High 0.25 · Moderate 0.5 · Low 0.75 · Minimum 1</li></ul>
            <p>Contribution = weight × multiplier. The PL score is the sum of contributions:</p>
            <ul>${C.plLevels.map((l, i) => `<li>PL${l.pl}: ${i ? `${l.min} and up` : "0"}${C.plLevels[i + 1] ? ` to below ${C.plLevels[i + 1].min}` : " to 1.0"}</li>`).join("")}</ul>
            <p>Thresholds, rosters and status codes are set in <code>js/config.js</code>.</p>
          </div>
        </details>
      </section>
    </div>`;
  };
  SUMMARY.model = () => {
    const t = result.weightTotal;
    return (Math.abs(t - 1) > 0.001 ? `<p class="warn">Weights add up to ${fmt2(t)}. They should add up to 1.00.</p>` : `<p class="muted small">Weights add up to 1.00.</p>`) +
      `<p class="muted small">PL3 and above need fire on the ground: with Fire Activity at Minimum the PL is held at PL${C.plGate.maxPlWithoutFire}.</p>`;
  };


  /* ---------- Season Review: is the criteria working? ---------- */
  const rv = { range: "all", from: "", to: "", method: "model", trial: null };
  VIEW.review = () => `
    ${head("Season Review", "Checks the PL criteria against what actually happened, over every day ever archived. Pick a range (a whole year, a fire season, or any dates), see whether higher PLs and ratings were followed by more fire, and try different criteria against the whole record before changing them for the next season.")}
    <section class="panel no-print" id="rv-controls"></section>
    <div id="summary"><p class="muted">Loading the archive…</p></div>`;
  AFTER.review = [async () => {
    await loadArchive();
    await loadHealthExtras();
    if (view !== "review") return;
    renderReviewControls();
    const sm = $("#summary"); if (sm) sm.innerHTML = SUMMARY.review();
  }];
  function rerenderReview() { renderReviewControls(); const sm = $("#summary"); if (sm) sm.innerHTML = SUMMARY.review(); }
  function reviewDays() { return Review.buildDays(archive, Review.criteria(rv.trial || {})); }
  function rangeOf(all) {
    const last = all.length ? all[all.length - 1].date : new Date().toISOString().slice(0, 10);
    const F = C.review || { fireSeason: ["04-01", "07-31"] };
    if (rv.range === "all") return [all.length ? all[0].date : "", last];
    if (rv.range === "last30") return [Review.addDays(last, -29), last];
    if (rv.range === "last90") return [Review.addDays(last, -89), last];
    if (rv.range === "custom") return [rv.from, rv.to];
    const m = rv.range.match(/^(year|season)-(\d{4})$/);
    if (m) return m[1] === "year" ? [`${m[2]}-01-01`, `${m[2]}-12-31`] : [`${m[2]}-${F.fireSeason[0]}`, `${m[2]}-${F.fireSeason[1]}`];
    return ["", last];
  }
  // Judge the published PLs when most days in the range only have an imported PL (nothing to re-score).
  function autoMethod(days) {
    if (rv.methodChosen) return;
    const withPl = days.filter((d) => d.run).length, scorable = days.filter((d) => d.run && d.run.origin !== "imported").length;
    rv.method = scorable >= withPl / 2 ? (rv.trial ? rv.method : "model") : "published";
  }
  function renderReviewControls() {
    const box = $("#rv-controls"); if (!box) return;
    const all = reviewDays();
    { const [f0, t0] = rangeOf(all); autoMethod(Review.inRange(all, f0, t0)); }
    const years = [...new Set(all.map((d) => d.date.slice(0, 4)))].sort().reverse();
    const F = C.review || { fireSeason: ["04-01", "07-31"] };
    const fs = `${+F.fireSeason[0].slice(0, 2)}/${+F.fireSeason[0].slice(3)}–${+F.fireSeason[1].slice(0, 2)}/${+F.fireSeason[1].slice(3)}`;
    const opts = [["all", "Everything archived"], ["last30", "Last 30 days"], ["last90", "Last 90 days"],
      ...years.flatMap((y) => [[`year-${y}`, `${y} (whole year)`], [`season-${y}`, `${y} fire season (${fs})`]]), ["custom", "Pick dates…"]];
    const [f, t] = rangeOf(all);
    box.innerHTML = `<div class="row rv-row">
      <label class="field"><span>Range</span><select id="rv-range">${opts.map(([k, l]) => `<option value="${k}" ${rv.range === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
      <label class="field"><span>From</span><input type="date" id="rv-from" value="${esc(f)}"></label>
      <label class="field"><span>To</span><input type="date" id="rv-to" value="${esc(t)}"></label>
      <label class="field"><span>Judge which PL</span><select id="rv-method">${Object.entries(Review.methodsFor(Boolean(rv.trial))).map(([k, m]) => `<option value="${k}" ${rv.method === k ? "selected" : ""}>${esc(m.label)}</option>`).join("")}</select></label>
      <div class="btn-row"><button class="btn" data-act="rv-xlsx">Download this review (Excel)</button></div></div>
      ${trialPanel()}`;
  }
  function onReviewInput(el) {
    if (el.id === "rv-range") rv.range = el.value;
    if (el.id === "rv-from" || el.id === "rv-to") { rv.range = "custom"; rv.from = $("#rv-from").value; rv.to = $("#rv-to").value; }
    if (el.id === "rv-method") { rv.method = el.value; rv.methodChosen = true; }
    rerenderReview();
  }
  /* what-if criteria */
  function trialPanel() {
    const c = Review.criteria(rv.trial || {}), M = c.fireActivityModel;
    const n = (id, v, step = "1", w = "w-xs") => `<input type="number" class="${w}" id="rv-t-${id}" value="${v}" step="${step}" min="0">`;
    return `<details class="help rv-trial" ${rv.trial ? "open" : ""}><summary>Try different criteria${rv.trial ? " · <b>trial applied</b>" : ""}</summary>
      <p class="small muted">Change any of these and press <b>Apply</b>: every archived run is re-scored with them, and the tables below add a "Trial criteria" column next to the current criteria. Nothing changes on the live site until the numbers are put in <code>js/config.js</code>.</p>
      <div class="trial-grid">
        <div><h4>Weights</h4><div class="row">
          <label class="field"><span>Fire Activity</span>${n("w-fire", c.weights.fire, "0.05")}</label>
          <label class="field"><span>7-Day</span>${n("w-outlook", c.weights.outlook, "0.05")}</label>
          <label class="field"><span>ERCy</span>${n("w-danger", c.weights.danger, "0.05")}</label>
          <label class="field"><span>Crews</span>${n("w-crews", c.weights.crews, "0.05")}</label></div></div>
        <div><h4>PL lines (score at which each PL starts)</h4><div class="row">${c.plLevels.slice(1).map((l) => `<label class="field"><span>PL${l.pl}</span>${n(`pl-${l.pl}`, l.min, "0.005")}</label>`).join("")}</div>
          <label class="field"><span>Hold PL without fire on the ground at (0 = no hold)</span>${n("gate", c.plGate.maxPlWithoutFire || 0)}</label></div>
        <div><h4>Starts per day (3-day avg) for Low / Mod / High / Max</h4><div class="row">${M.startsPerDay.map((b, i) => `<label class="field"><span>${b.rating}</span>${n(`s-${i}`, b.atLeast, "0.5")}</label>`).join("")}</div></div>
        <div><h4>Escapes for Low / Mod / High / Max</h4><div class="row">${M.escapes.map((b, i) => `<label class="field"><span>${b.rating}</span>${n(`e-${i}`, b.atLeast)}</label>`).join("")}</div></div>
        <div><h4>IMTs on Southwest incidents (Fire Activity levels)</h4><div class="row">
          <label class="field"><span>+1: CIMTs ≥</span>${n("cap-cimt", (M.capacity.imtLevels[0] || {}).cimt || 0)}</label>
          <label class="field"><span>+1: or Type 3 teams ≥</span>${n("cap-t3", (M.capacity.imtLevels[0] || {}).t3 || 0)}</label>
          <label class="field"><span>+2: CIMTs ≥</span>${n("cap-cimt2", (M.capacity.imtLevels[1] || {}).cimt || 0)}</label></div></div>
        <div><h4>7-Day rating: average score below…</h4><div class="row">${c.outlookBands.filter((b) => Number.isFinite(b.below)).map((b, i) => `<label class="field"><span>${b.rating}</span>${n(`ob-${i}`, b.below)}</label>`).join("")}</div></div>
        <div><h4>ERCy Extreme when PSAs at 97th+ ≥</h4>${n("ex", c.extremeCount)}</div>
        <div><h4>SWA Type 2IA crews</h4><select id="rv-t-t2ia">${[["", "As each run had it"], ["yes", "Count them"], ["no", "Don't count them"]].map(([v, l]) => `<option value="${v}" ${(c.includeT2IA === true ? "yes" : c.includeT2IA === false ? "no" : "") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
          <p class="muted small">Uses each run's crew availability worked out both ways (archived from Nov 19, 2026 on).</p></div>
      </div>
      <div class="btn-row"><button class="btn primary" data-act="rv-apply">Apply to the whole archive</button>${rv.trial ? `<button class="btn" data-act="rv-clear">Clear the trial</button><button class="btn" data-act="rv-copy">Copy as js/config.js settings</button>` : ""}</div>
      ${rv.trial ? `<textarea id="rv-snippet" class="snippet" readonly>${esc(trialSnippet())}</textarea>` : ""}
    </details>`;
  }
  /* Season Review → Try different criteria: reads the trial boxes into a criteria object for Review.scoreRun(). */
  function readTrial() {
    const v = (id) => { const e = $(`#rv-t-${id}`); const x = e ? parseFloat(e.value) : NaN; return Number.isFinite(x) ? x : 0; };
    const base = Review.criteria();
    const R4 = ["Low", "Moderate", "High", "Maximum"];
    return {
      weights: { fire: v("w-fire"), outlook: v("w-outlook"), danger: v("w-danger"), imt: 0, crews: v("w-crews") },
      plLevels: base.plLevels.map((l) => (l.pl === 1 ? l : { ...l, min: v(`pl-${l.pl}`) })),
      plGate: { maxPlWithoutFire: v("gate") },
      fireActivityModel: {
        startsPerDay: R4.map((r, i) => ({ rating: r, atLeast: v(`s-${i}`) })),
        escapes: R4.map((r, i) => ({ rating: r, atLeast: v(`e-${i}`) })),
        capacity: { imtLevels: [{ levels: 1, cimt: v("cap-cimt"), t3: v("cap-t3") }, { levels: 2, cimt: v("cap-cimt2") }].filter((l) => l.cimt || l.t3) },
      },
      outlookBands: base.outlookBands.map((b, i) => (Number.isFinite(b.below) ? { ...b, below: v(`ob-${i}`) } : b)),
      extremeCount: v("ex"),
      includeT2IA: ($("#rv-t-t2ia") || {}).value === "yes" ? true : ($("#rv-t-t2ia") || {}).value === "no" ? false : undefined,
    };
  }
  /* The trial criteria written out as js/config.js lines, to copy into the config if they're adopted. */
  function trialSnippet() {
    const c = Review.criteria(rv.trial || {}), M = c.fireActivityModel;
    return `// Trial criteria from the Season Review (${new Date().toLocaleDateString()}). Put these in js/config.js:
weightPresets.standard.weights = ${JSON.stringify(c.weights)};
plLevels = ${JSON.stringify(c.plLevels)};
plGate = ${JSON.stringify(c.plGate)};
fireActivityModel.startsPerDay = ${JSON.stringify(M.startsPerDay)};
fireActivityModel.escapes = ${JSON.stringify(M.escapes)};
fireActivityModel.capacity = ${JSON.stringify(M.capacity)};
outlook.bands = ${JSON.stringify(c.outlookBands).replace(/null/g, "Infinity")};
danger.extremeCount = ${c.extremeCount};${c.includeT2IA !== undefined ? `\ncrewAvailability.includeT2IA = ${c.includeT2IA};` : ""}`;
  }
  /* Season Review: gathers the days in the chosen range and works out every table (uses js/review.js). */
  function reviewData() {
    const all = reviewDays();
    const [from, to] = rangeOf(all);
    let days = Review.inRange(all, from, to);
    if (rv.trial) days = Review.withTrial(days, Review.criteria(rv.trial));
    const methods = Review.methodsFor(Boolean(rv.trial));
    if (!methods[rv.method]) rv.method = "model";
    autoMethod(days);
    const m = methods[rv.method];
    const plOf = (d) => m.pl(d), scoreOf = (d) => m.score(d);
    const cri = Review.criteria(rv.trial || {});
    return { all, days, from, to, methods, m, plOf, scoreOf, cri,
      outcomes: Review.plOutcomes(days, methods), elements: Review.elementOutcomes(days, Boolean(rv.trial)),
      th: Review.thresholds(days, cri), outlook: Review.outlookCheck(archive, from, to), ercy: Review.ercyCheck(archive, from, to),
      wx: Review.weatherCheck(archive, from, to), miss: Review.misses(days, plOf), stab: Review.stability(days, plOf),
      corr: Review.correlation(days, (d) => scoreOf(d) ?? plOf(d)) };
  }
  const pctS = (v) => (v === null || v === undefined ? "–" : `${Math.round(v * 100)}%`);
  const dash = (v) => (v === null || v === undefined ? "–" : v);
  const verdict = (v) => (v ? `<p class="verdict ${v.status}">${v.status === "ok" ? "✓" : v.status === "warn" ? "⚠" : "…"} ${esc(v.text)}</p>` : "");
  SUMMARY.review = () => {
    if (!archive.loaded) return `<p class="muted">Loading the archive…</p>`;
    if (!archive.history.length && !archive.daily.length) return `<section class="panel"><div class="chart-empty"><p><b>Nothing archived yet.</b></p><p class="muted small">The review fills in from the scheduled runs. Run the job once from <b>Actions → Update PL data → Run workflow</b>; it also fills in this year's fire starts.</p></div></section>`;
    const D = reviewData(), { days } = D;
    if (!days.length) return `<section class="panel"><p class="muted">No archived days in that range.</p></section>`;
    const runDays = days.filter((d) => d.run);
    const sum = (k) => days.reduce((a, d) => a + (d[k] || 0), 0);
    const tiles = `<div class="stats rv-stats">
      <div class="stat"><span class="k">Days</span><span class="v">${days.length}</span><span class="small muted">${runDays.length} with a PL${runDays.some((d) => d.run.origin === "imported") ? ` (${runDays.filter((d) => d.run.origin === "imported").length} from the imported published PLs)` : ""}</span></div>
      <div class="stat"><span class="k">New starts</span><span class="v">${sum("total")}</span><span class="small muted">${sum("lightning")} lightning · ${sum("human")} human</span></div>
      <div class="stat"><span class="k">Acres (new starts)</span><span class="v">${Math.round(sum("acres")).toLocaleString()}</span></div>
      <div class="stat"><span class="k">Highest PL</span><span class="v">${D.stab.highest ? `PL${D.stab.highest}` : "–"}</span><span class="small muted">${esc(D.m.label)}</span></div>
      <div class="stat"><span class="k">PL changes</span><span class="v">${D.stab.changes}</span><span class="small muted">${D.stab.flips} quick reversal${D.stab.flips === 1 ? "" : "s"}</span></div>
      <div class="stat"><span class="k">PL vs next 7 days' starts</span><span class="v">${D.corr ?? "–"}</span><span class="small muted">correlation (1 = moves together)</span></div>
    </div>`;
    const sec = (title, body, cls = "") => `<section class="panel rv-sec ${cls}"><h3>${title}</h3>${body}</section>`;

    // 1. timeline
    const s1 = sec(`PL score and new fire starts · ${fmtDate(D.from)} – ${fmtDate(D.to)}`, `
      <div class="legend rv-legend"><span><i style="background:var(--ink)"></i>${esc(D.methods.model.label)}</span>${rv.trial ? `<span><i style="background:#0e9f9a"></i>Trial criteria</span>` : ""}<span><i style="background:linear-gradient(90deg,var(--pl1),var(--pl2),var(--pl3),var(--pl4))"></i>Published PL (strip under the chart)</span><span><i style="background:var(--c-light)"></i>Lightning</span><span><i style="background:var(--c-human)"></i>Human</span><span><i style="background:var(--c-unk)"></i>Unknown</span>${maLegend(days, (d) => (d.starts ? n0(d.total) : null))}</div>
      <figure class="chart">${reviewChart(days)}</figure>`);

    // 2. PL by method
    const mrows = Object.entries(D.outcomes).map(([k, o]) => `<tr${k === rv.method ? ' class="on"' : ""}><td>${esc(o.label)}</td>${o.rows.map((r) => `<td class="num">${r.days ? `${r.days} <span class="muted small">(${pctS(r.share)})</span>` : "–"}</td>`).join("")}<td class="num">${o.n}</td></tr>`).join("");
    const sel = D.outcomes[rv.method];
    const orows = sel.rows.map((r) => `<tr><td><span class="pl-mini" data-pl="${r.pl}">PL${r.pl}</span></td><td class="num">${r.days}</td><td class="num">${dash(r.sameDay)}</td><td class="num"><b>${dash(r.next7)}</b></td><td class="num">${dash(r.maxNext7)}</td><td class="num">${r.next7Acres === null ? "–" : r.next7Acres.toLocaleString()}</td><td class="num">${dash(r.largeFires)}</td><td class="num">${pctS(r.escapeDays)}</td></tr>`).join("");
    const s2 = sec("Does a higher PL mean more fire?", `
      <h4>Days at each PL</h4>
      <div class="table-wrap"><table><thead><tr><th>Method</th>${[1, 2, 3, 4, 5].map((p) => `<th class="num">PL${p}</th>`).join("")}<th class="num">Days</th></tr></thead><tbody>${mrows}</tbody></table></div>
      <h4>What followed each PL · ${esc(sel.label)}</h4>
      <div class="table-wrap"><table><thead><tr><th>PL</th><th class="num">Days</th><th class="num">Starts that day</th><th class="num">Starts next 7 days (avg)</th><th class="num">Most in 7 days</th><th class="num">Acres next 7 days (avg)</th><th class="num">Active T3+ fires (avg)</th><th class="num">Days with an escape</th></tr></thead><tbody>${orows}</tbody></table></div>
      ${verdict(sel.verdict)}
      <p class="small muted">"Current criteria" re-scores every archived run with today's js/config.js, so a season run under older settings can still be judged against the new ones.</p>`);

    // Side by side: each version of the PL over the same days (current, the two-signal test, Type 2IA on/off, published, official)
    const cmpKeys = ["model", "twoSignal", "withT2IA", "withoutT2IA", "published", "actual", ...(rv.trial ? ["trial"] : [])];
    const offPl = (d) => (d.actual && d.actual.pl ? +d.actual.pl : d.run && d.run.origin === "imported" ? +d.run.pl || null : null); // NICC/SWCC, else the published list
    const cmpRows = cmpKeys.filter((k) => D.methods[k]).map((k) => {
      const m = D.methods[k], ds = days.filter((d) => d.run || d.actual).map((d) => ({ d, pl: (() => { try { return m.pl(d); } catch (e) { return null; } })() })).filter((x) => x.pl !== null && x.pl !== undefined);
      const n = ds.length, pl1 = ds.filter((x) => x.pl === 1).length, pl3 = ds.filter((x) => x.pl >= 3).length;
      const both = ds.filter((x) => offPl(x.d) !== null), same = both.filter((x) => x.pl === offPl(x.d)).length;
      const avg = (arr) => { const v = arr.map((x) => x.d.next7).filter((y) => y !== null && y !== undefined); return v.length ? (v.reduce((a, y) => a + y, 0) / v.length).toFixed(1) : "–"; };
      const r = Review.correlation(ds.map((x) => x.d), (d) => { const y = ds.find((z) => z.d === d); return y ? y.pl : null; });
      return `<tr${k === rv.method ? ' class="on"' : ""}><td>${esc(m.label)}</td><td class="num">${n || "–"}</td><td class="num">${n ? pctS(pl1 / n) : "–"}</td><td class="num">${n ? pctS(pl3 / n) : "–"}</td>
        <td class="num">${k === "actual" ? "–" : both.length ? `${pctS(same / both.length)} <span class="muted small">of ${both.length}</span>` : "–"}</td>
        <td class="num">${avg(ds.filter((x) => x.pl === 1))}</td><td class="num">${avg(ds.filter((x) => x.pl >= 2))}</td><td class="num">${r === null ? "–" : r.toFixed(2)}</td></tr>`;
    }).join("");
    const sCmp = sec("Side by side: which version of the PL tracks fire best?", `
      <p class="small">The same days scored each way. Use this through the season and at the end of it: the <b>two-signal test</b> (leaving PL1 needs two elements adding to the score) and <b>Type 2IA counted vs not counted</b> are tracked every run but don't change the published PL.</p>
      <div class="table-wrap"><table class="center-cols"><thead><tr><th>Version</th><th class="num">Days</th><th class="num">At PL1</th><th class="num">At PL3+</th><th class="num">Same as official PL</th><th class="num">Fire starts, next 7 days, after a PL1 day (avg)</th><th class="num">…after a PL2+ day</th><th class="num">Tracks fire (r)</th></tr></thead><tbody>${cmpRows}</tbody></table></div>
      <p class="muted small">A good version has quiet weeks after PL1 days (few new starts), busier weeks after PL2+ days, and a higher <i>r</i> (how closely the PL follows fire starts over the next 7 days, 0 to 1). "Same as official PL" counts days with an official PL (NICC/SWCC, or the published list before the archive started).</p>`);

    // Type 2IA crews: does counting them change the PL? (both are archived every run)
    const sT2 = (() => {
      const nOf = (v) => (v === "" || v === null || v === undefined || !Number.isFinite(+v) ? null : +v);
      const t2 = days.filter((d) => d.run && nOf(d.run.pl_with_t2ia) !== null && nOf(d.run.pl_without_t2ia) !== null)
        .map((d) => ({ date: d.date, w: nOf(d.run.pl_with_t2ia), wo: nOf(d.run.pl_without_t2ia), rw: crewsRatingShown(d.run, "with"), rwo: crewsRatingShown(d.run, "without") }));
      const n = t2.length, diff = t2.filter((x) => x.w !== x.wo), up = diff.filter((x) => x.w > x.wo).length, ratingDiff = t2.filter((x) => x.rw !== x.rwo).length;
      const dist = (k) => [1, 2, 3, 4, 5].map((p) => { const c = t2.filter((x) => x[k] === p).length; return `<td class="num">${c ? `${c} <span class="muted small">(${pctS(c / n)})</span>` : "–"}</td>`; }).join("");
      const verdictText = !n ? "No archived days in this range have both versions yet."
        : !diff.length ? `Counting Type 2IA crews <b>didn't change the PL</b> on any of the ${n} day${n === 1 ? "" : "s"} in this range${ratingDiff ? ` (it changed the crew rating on ${ratingDiff})` : ""}.`
        : `Counting Type 2IA crews <b>changed the PL on ${diff.length} of ${n} days</b> (${pctS(diff.length / n)}): ${diff.length - up} lower, ${up} higher.`;
      const c = result.crews, on = c.includeT2IA, other = calc.compute(state, { includeT2IA: !on }), official = Boolean(C.crewAvailability.includeT2IA);
      const today = `<div class="t2ia-box">
          <label class="switch"><input type="checkbox" id="t2ia-toggle" ${on ? "checked" : ""}> <span>Count SWA Type 2IA crews in today's PL (this browser only)</span></label>
          <p class="small">Today: ${c.t2iaTotal} Type 2IA crews, ${c.t2iaAvail} available. ${on ? "Counted" : "Not counted"}: crews ${chip(c.rating, false, true)}, PL${result.pl} (${fmt3(result.score)}).
            ${on ? "Not counted" : "Counted"}: crews ${chip(other.crews.rating, false, true)}, PL${other.pl} (${fmt3(other.score)}).${other.pl === result.pl ? " Same PL either way today." : ""}</p>
          <p class="muted small">The published PL ${official ? "counts" : "doesn't count"} them.${on !== official ? " <b>You're looking at the other way</b> on every tab until you switch it back." : ""}</p>
        </div>`;
      return sec(`Type 2IA crews: do they change the PL?${info("Every run works out the PL twice, once counting the SWA Type 2IA crews in crew availability and once without them. This compares the two over the range picked above, so you can see whether adding them actually makes a difference.", "About the Type 2IA comparison")}`, `
        <p class="verdict ${!n ? "few" : diff.length ? "info" : "ok"}">${verdictText}</p>
        ${n ? `<div class="table-wrap"><table class="center-cols"><thead><tr><th>PL</th>${[1, 2, 3, 4, 5].map((p) => `<th class="num">PL${p}</th>`).join("")}<th class="num">Days</th></tr></thead><tbody>
          <tr><td>Without Type 2IA${official ? "" : " <span class=\"muted small\">(published)</span>"}</td>${dist("wo")}<td class="num">${n}</td></tr>
          <tr><td>With Type 2IA${official ? " <span class=\"muted small\">(published)</span>" : ""}</td>${dist("w")}<td class="num">${n}</td></tr>
        </tbody></table></div>` : ""}
        ${diff.length ? `<h4>Days the PL was different</h4><div class="table-wrap"><table class="center-cols"><thead><tr><th>Date</th><th class="num">Without</th><th class="num">With</th><th>Crew rating (without → with)</th></tr></thead><tbody>
          ${diff.slice().reverse().slice(0, 20).map((x) => `<tr><td>${fmtDate(x.date)}</td><td class="num"><span class="pl-mini" data-pl="${x.wo}">PL${x.wo}</span></td><td class="num"><span class="pl-mini" data-pl="${x.w}">PL${x.w}</span></td><td>${esc(x.rwo)} → ${esc(x.rw)}</td></tr>`).join("")}
        </tbody></table></div>${diff.length > 20 ? `<p class="muted small">Showing the latest 20 of ${diff.length}.</p>` : ""}` : ""}
        ${today}`);
    })();

    // 3. elements
    const thin = D.elements.filter((e) => e.rows.reduce((a, r) => a + r.days, 0) < 10);
    const s3 = sec(`Does each element line up with fire?${rv.trial ? " · trial criteria" : ""}`, (thin.length ? `<p class="verdict few">… ${thin.map((e) => esc(e.label.replace(/ \(.*\)$/, ""))).join(", ")}: ${(() => { const k = Math.max(0, ...thin.map((e) => e.rows.reduce((a, r) => a + r.days, 0))); return k ? `only ${k} archived day${k === 1 ? "" : "s"}` : "no archived days"; })()} with these ratings in this range, so they're left out until there are 10+. They come from the tool's own runs; the imported PLs don't have them.</p>` : "") + D.elements.filter((e) => !thin.includes(e)).map((e) => `
      <h4>${esc(e.label)}${e.inverted ? ` <span class="muted small">(availability: fewer available = higher PL)</span>` : ""}</h4>
      <div class="table-wrap"><table><thead><tr><th>Rating</th><th class="num">Days</th><th class="num">Share of days</th><th class="num">Starts next 7 days (avg)</th><th class="num">Acres next 7 days (avg)</th><th class="num">Active T3+ (avg)</th></tr></thead><tbody>
        ${e.rows.map((r) => `<tr><td>${chip(r.rating, false, e.inverted)}</td><td class="num">${r.days}</td><td class="num">${pctS(r.share)}</td><td class="num"><b>${dash(r.next7)}</b></td><td class="num">${r.next7Acres === null ? "–" : r.next7Acres.toLocaleString()}</td><td class="num">${dash(r.largeFires)}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">No runs in this range.</td></tr>`}
      </tbody></table></div>${e.notes.map(verdict).join("")}`).join(""));

    // 4. Fire Activity thresholds
    const T = D.th, M = D.cri.fireActivityModel;
    const bandTable = (counts, cur, what) => { const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
      return `<div class="table-wrap"><table><thead><tr><th>Rating</th><th class="num">${what}</th><th class="num">Days with this rating</th><th class="num">Share of days</th></tr></thead><tbody>
      ${["Minimum", "Low", "Moderate", "High", "Maximum"].map((r, i) => `<tr><td>${chip(r)}</td><td class="num">${i ? `${cur[i - 1]}${cur[i] !== undefined ? ` to under ${cur[i]}` : " or more"}` : `under ${cur[0]}`}</td><td class="num">${counts[r] || 0}</td><td class="num">${Math.round(((counts[r] || 0) / total) * 100)}%</td></tr>`).join("")}</tbody></table></div>`; };
    const s4 = sec("Fire Activity criteria against this range", `
      <div class="grid-2">
        <div><h4>New starts per day (3-day average)</h4>
          <p class="small">Half the days had ${dash(T.startsAvg3.p50)} or more; the busiest quarter ${dash(T.startsAvg3.p75)}+, the busiest 10% ${dash(T.startsAvg3.p90)}+, the busiest 3% ${dash(T.startsAvg3.p97)}+; highest ${dash(T.startsAvg3.max)}.</p>
          ${bandTable(T.startsBands, M.startsPerDay.map((b) => b.atLeast), "New starts per day")}
          ${T.suggested ? `<p class="verdict info">Lines set at the 50th / 75th / 90th / 97th percentile of the ${T.fireDayCount} days with fire would be <b>${T.suggested.join(" / ")}</b> (now ${M.startsPerDay.map((b) => b.atLeast).join(" / ")}). Try them under "Try different criteria".</p>` : `<p class="small muted">A suggested set of lines appears once the range has 30+ days with fire.</p>`}</div>
        <div><h4>Escapes (fires found in the last 3 days, still uncontained, 100+ acres or T3+)</h4>
          <p class="small">${T.escapes.n ? `Recorded on ${T.escapes.n} runs; the busiest 10% had ${dash(T.escapes.p90)}+, highest ${dash(T.escapes.max)}.` : "Not recorded in this range yet (it's counted from the Nov 16, 2026 version on)."}</p>
          ${T.escapes.n ? bandTable(T.escapeBands, M.escapes.map((b) => b.atLeast), "Escapes") : ""}
          <h4>Steps and the PL2 hold</h4>
          <p class="small">IMTs-busy-in-the-Southwest levels added on <b>${T.steps.capacity}</b> run days.${T.steps.outlook ? ` 7-Day step (older criteria) on <b>${T.steps.outlook}</b>.` : ""} PL held at PL2 (no fire on the ground) on <b>${T.steps.held}</b> days${T.steps.heldStarts.length ? `; those days were followed by ${(T.steps.heldStarts.reduce((a, b) => a + b, 0) / T.steps.heldStarts.length).toFixed(1)} starts over the next 7 days on average (most ${Math.max(...T.steps.heldStarts)})` : ""}. If held days were often followed by a busy week, the hold may be holding the PL down too long.</p></div>
      </div>`);

    // 5. per-PSA checks
    const psaRows = (rows) => rows.map((r) => `<tr><td>${esc(String(r.level))}</td><td class="num">${r.psaDays}</td><td class="num">${pctS(r.anyStart)}</td><td class="num"><b>${dash(r.avg)}</b></td>${"busy" in r ? `<td class="num">${pctS(r.busy)}</td>` : ""}</tr>`).join("");
    const psaHead = (first, busy = true) => `<thead><tr><th>${first}</th><th class="num">PSA-days</th><th class="num">With a start</th><th class="num">Starts (avg)</th>${busy ? `<th class="num">3+ starts</th>` : ""}</tr></thead>`;
    const anyPsa = (rows) => rows.some((r) => r.psaDays);
    const haveO = anyPsa(D.outlook.rows), haveE = anyPsa(D.ercy.rows), haveW = anyPsa(D.wx.rh) || anyPsa(D.wx.wind);
    const s5 = !(haveO || haveE || haveW) ? sec("PSA by PSA: did the 7-Day and ERCy point to the right places?", `<p class="verdict few">… No archived 7-Day issues, ERCy files or weather with a following 2 days of fire starts in this range yet. These checks fill in from the scheduled runs (7-Day and weather) and the uploaded ERC/BI files.</p>`) : sec("PSA by PSA: did the 7-Day and ERCy point to the right places?", `
      <div class="grid-2">
        <div><h4>7-Day Day 1 level vs starts in that PSA (that day and the next 2)</h4>
          <div class="table-wrap"><table>${psaHead("Day 1 level")}<tbody>${psaRows(D.outlook.rows.map((r) => ({ ...r, level: ["", "1 Little/No", "2 Low", "3 Moderate", "4 High"][r.level] })))}</tbody></table></div>
          ${D.outlook.rows.some((r) => r.psaDays) ? verdict(D.outlook.verdict.startsWith("Not enough") ? { status: "few", text: D.outlook.verdict } : { status: /followed by less/.test(D.outlook.verdict) ? "warn" : "ok", text: D.outlook.verdict }) : `<p class="small muted">Fills in from the archived 7-Day issues (outlook_psa_daily.csv).</p>`}</div>
        <div><h4>ERCy percentile vs starts in that PSA (that day and the next 2)</h4>
          <div class="table-wrap"><table>${psaHead("ERCy")}<tbody>${psaRows(D.ercy.rows)}</tbody></table></div>
          ${D.ercy.rows.some((r) => r.psaDays) ? verdict(D.ercy.verdict.startsWith("Not enough") ? { status: "few", text: D.ercy.verdict } : { status: /followed by less/.test(D.ercy.verdict) ? "warn" : "ok", text: D.ercy.verdict }) : `<p class="small muted">Fills in from the uploaded ERC/BI files (ercy_psa_daily.csv).</p>`}</div>
      </div>
      <h4>Weather vs starts in that PSA the next 2 days (RAWS + ASOS/AWOS)</h4>
      <div class="grid-3">
        <div class="table-wrap"><table>${psaHead("Lowest RH", false)}<tbody>${psaRows(D.wx.rh)}</tbody></table></div>
        <div class="table-wrap"><table>${psaHead("Wind", false)}<tbody>${psaRows(D.wx.wind)}</tbody></table></div>
        <div class="table-wrap"><table>${psaHead("Rain", false)}<tbody>${psaRows(D.wx.rain)}</tbody></table></div>
      </div>
      <p class="small muted">Weather isn't part of the PL score; these show whether it would add something the current elements miss (for example, if dry, windy PSA-days lead to many more starts than the 7-Day or ERCy pick up).</p>`);

    // 5b. forecast vs actual
    const FC = Review.forecastCheck(archive, D.from, D.to);
    const fcRows = FC.rows.map((r) => `<tr><td>${r.lead === 0 ? "Today (this tool's PL)" : `${r.lead} day${r.lead > 1 ? "s" : ""} ahead`}</td><td class="num">${r.n}</td><td class="num"><b>${pctS(r.exact)}</b></td><td class="num">${pctS(r.within1)}</td>
      <td class="num">${r.bias > 0 ? "+" : ""}${r.bias}</td><td class="num">${r.mae}</td><td class="num">${r.lead === 0 ? "–" : pctS(r.persistExact)}</td><td class="num">${r.lead === 0 ? "–" : dash(r.persistMae)}</td></tr>`).join("");
    const sFc = sec("Forecast vs actual PL", FC.rows.length ? `
      <div class="table-wrap"><table class="center-cols"><thead><tr><th>Lead</th><th class="num">Forecasts</th><th class="num">Exactly right</th><th class="num">Within 1 PL</th><th class="num">Average error</th><th class="num">Average miss (PLs)</th><th class="num">"No change" exactly right</th><th class="num">"No change" average miss</th></tr></thead><tbody>${fcRows}</tbody></table></div>
      <p class="small muted">Actual PL: NICC (or the SWCC page) each day from Nov 19, 2026 on, and the published PLs before that. Average error above 0 means the forecast ran high. "No change" is the actual PL on the day the forecast was made, carried forward: the forecast is adding something when it beats that.</p>
      ${FC.misses.length ? `<details class="day-more"><summary>Forecasts that missed (${FC.misses.length} most recent)</summary><div class="table-wrap"><table class="center-cols"><thead><tr><th>For</th><th>Made</th><th class="num">Lead</th><th class="num">Forecast</th><th class="num">Actual</th><th>Fire Activity</th><th>7-Day</th><th>ERCy</th></tr></thead><tbody>
        ${FC.misses.map((m) => `<tr><td>${fmtDate(m.target)}</td><td>${esc(String(m.issued).slice(5, 16).replace("T", " "))}</td><td class="num">${m.lead}</td><td class="num">PL${m.forecast}</td><td class="num">PL${m.actual}</td><td>${m.fire ? chip(m.fire) : ""}</td><td>${m.outlook ? chip(m.outlook) : ""}</td><td>${m.danger ? chip(m.danger) : ""}</td></tr>`).join("")}</tbody></table></div></details>` : ""}`
      : `<p class="verdict few">… Forecasts are archived from Nov 19, 2026 on (forecast_pl.csv), and checked once the actual PL for their day is in. This fills in over the coming days.</p>`);

    // 5c. days the official PL differed from the tool, with the reasons
    const diffs = (health.compare || []).filter((r) => r.differs === "yes" && (!D.from || r.date >= D.from) && (!D.to || r.date <= D.to));
    const rmap = Object.fromEntries((health.reasons || []).map((r) => [String(r.date).slice(0, 10), r]));
    const sDiff = diffs.length ? sec("When the official PL differed from the tool", `<div class="table-wrap"><table class="center-cols"><thead><tr><th>Date</th><th class="num">Official</th><th class="num">Tool</th><th>Reason</th></tr></thead><tbody>
      ${diffs.map((r) => `<tr><td>${fmtDate(r.date)}</td><td class="num">PL${r.official_pl}</td><td class="num">PL${r.tool_pl}</td><td>${rmap[r.date] && rmap[r.date].reason ? esc(rmap[r.date].reason) : `<span class="warn-t">no reason yet</span>`}</td></tr>`).join("")}</tbody></table></div>
      <p class="small muted">${diffs.length} day${diffs.length > 1 ? "s" : ""} in this range. The reasons are the best guide to what the criteria are missing.</p>`) : "";
    // criteria versions in the range
    const vers = [...new Set(days.filter((d) => d.run && d.run.criteria_version).map((d) => `${d.run.criteria_version}|${d.run.criteria_fingerprint}`))];
    const verNote = vers.length > 1 ? `<p class="warn small">This range mixes ${vers.length} versions of the criteria (${vers.map((v) => { const [l, fp] = v.split("|"); const ds = days.filter((d) => d.run && d.run.criteria_version === l && d.run.criteria_fingerprint === fp).map((d) => d.date); return `${esc(l || "unlabelled")} ${fmtDate(ds[0])}–${fmtDate(ds[ds.length - 1])}`; }).join("; ")}). "Published at the time" changes criteria partway; "Current criteria" re-scores every run with today's.</p>` : "";

    // 6. days to look at
    const ch = (r) => (r ? chip(r) : `<span class="muted">–</span>`);
    const mr = (list) => list.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>PL</th><th>New-starts load</th><th>Fire Activity</th><th>7-Day</th><th>ERCy</th><th class="num">Starts that day</th><th class="num">Lightning</th><th class="num">Next 7 days</th><th class="num">Acres next 7</th></tr></thead><tbody>
      ${list.map((d) => `<tr><td>${fmtDate(d.date)}</td><td><span class="pl-mini" data-pl="${D.plOf(d)}">PL${D.plOf(d)}</span></td><td>${ch(d.iaStarts)}${d.starts3 !== null ? ` <span class="muted small">${d.starts3}/day</span>` : ""}</td><td>${ch((d.trial && d.trial.ratings.fire) || d.run.model_fire_rating || d.run.fire_rating)}</td><td>${ch(d.run.outlook_rating)}</td><td>${ch(d.run.danger_rating)}</td><td class="num">${dash(d.total)}</td><td class="num">${dash(d.lightning)}</td><td class="num"><b>${d.next7}</b></td><td class="num">${d.next7Acres === null ? "–" : Math.round(d.next7Acres).toLocaleString()}</td></tr>`).join("")}</tbody></table></div>` : `<p class="small muted">None.</p>`;
    const s6 = sec(`Days to look at · ${esc(D.m.label)}`, D.miss.cut ? `
      <h4>PL looked low: PL1–2, but the next 7 days were among the busiest 10% (${D.miss.cut.hi}+ starts)</h4>${mr(D.miss.low)}
      <h4>PL looked high: PL3+, but the next 7 days were among the quietest quarter (${D.miss.cut.lo} or fewer starts)</h4>${mr(D.miss.high)}
      <p class="small muted">These are the days worth pulling up in a season review: what was known that morning, and which element should have moved.</p>` : `<p class="muted small">Needs 10+ days with a PL run and a full following week.</p>`);

    return `${archive.example ? `<p class="warn small">Example data for this preview. The real review fills in from the scheduled runs.</p>` : ""}
      ${verNote}${tiles}${s1}${sCmp}${sT2}${s2}${sFc}${sDiff}${s3}${s4}${s5}${s6}`;
  };
  function reviewChart(days) {
    const W = 760, H = 290, L = 44, R = 44, T = 20, B = 44;
    const n = days.length, bw = Math.max(1, ((W - L - R) / n) * 0.75);
    const x = (i) => L + ((i + 0.5) * (W - L - R)) / n;
    const maxS = Math.max(4, ...days.map((d) => d.total || 0));
    const ys = (v) => T + (1 - v / maxS) * (H - T - B), yp = (v) => T + (1 - v) * (H - T - B);
    const bands = C.plLevels.map((l, i) => { const top = (C.plLevels[i + 1] || { min: 1 }).min;
      return `<rect class="pl-band" x="${L}" width="${W - L - R}" y="${yp(top)}" height="${yp(l.min) - yp(top)}" fill="var(--pl${l.pl})"/>`; }).join("");
    const bars = days.map((d, i) => { if (!d.starts) return "";
      let y0 = H - B;
      return [["lightning", "var(--c-light)"], ["human", "var(--c-human)"], ["unknown", "var(--c-unk)"]].map(([k, c]) => { const v = n0(d.starts[k]) || 0; if (!v) return ""; const h = (H - T - B) * (v / maxS); y0 -= h;
        return `<rect x="${x(i) - bw / 2}" y="${y0}" width="${bw}" height="${h}" fill="${c}"><title>${d.date}: ${v} ${k}</title></rect>`; }).join(""); }).join("");
    const line = (get, style) => { const segs = []; let cur = [];
      days.forEach((d, i) => { const v = d.run ? get(d) : null; if (v === null || v === undefined || !Number.isFinite(+v)) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i).toFixed(1)},${yp(+v).toFixed(1)}`); });
      if (cur.length) segs.push(cur);
      return segs.map((p) => (p.length > 1 ? `<polyline points="${p.join(" ")}" fill="none" ${style}/>` : `<circle cx="${p[0].split(",")[0]}" cy="${p[0].split(",")[1]}" r="2.5" ${style.replace("stroke=", "fill=")}/>`)).join(""); };
    const lines = startsAverages(days, x, ys, (d) => (d.starts ? n0(d.total) : null))
      + (rv.trial ? line((d) => d.trial && d.trial.score, `stroke="#0e9f9a" stroke-width="2.25"`) : "")
      + line((d) => n0(d.run.model_score !== "" && d.run.model_score !== undefined ? d.run.model_score : d.run.score), `stroke="var(--ink)" stroke-width="2"`);
    const yl = [0, 0.25, 0.5, 0.75, 1].map((v) => `<text x="${L - 6}" y="${yp(v) + 4}" text-anchor="end">${v}</text>`).join("");
    const yr = [0, Math.round(maxS / 2), maxS].map((v) => `<text x="${W - R + 6}" y="${ys(v) + 4}">${v}</text>`).join("");
    // published PL as a coloured strip under the plot
    const cw = (W - L - R) / n;
    const strip = days.map((d, i) => (d.run && n0(d.run.pl) ? `<rect x="${(L + i * cw).toFixed(2)}" y="${H - B + 3}" width="${(cw + 0.4).toFixed(2)}" height="7" fill="var(--pl${n0(d.run.pl)})"><title>${d.date}: published PL${d.run.pl}</title></rect>` : "")).join("");
    const step = Math.ceil(n / 8);
    const xl = days.map((d, i) => (i % step === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 12}" text-anchor="middle">${n > 400 ? d.date.slice(0, 7) : `${+d.date.slice(5, 7)}/${+d.date.slice(8)}${n > 200 ? `/${d.date.slice(2, 4)}` : ""}`}</text>` : "")).join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="PL score and daily new fire starts">${bands}${bars}${lines}${strip}${yl}${yr}${xl}
      <text x="4" y="12" class="axis">PL score</text><text x="${W - R + 6}" y="12" class="axis">Starts</text></svg>`;
  }
  function exportReview() {
    const D = reviewData();
    const H = (v) => ({ v, s: "head" }), B = (v) => ({ v, s: "bold" });
    const sheets = [];
    sheets.push({ name: "Summary", cols: [34, 18], rows: [
      [{ v: "SWA PL Season Review", s: "title" }], [{ v: `${D.from} to ${D.to} · judged on: ${D.m.label}${rv.trial ? " (trial criteria applied)" : ""}`, s: "sub" }], [],
      [B("Days"), D.days.length], [B("Days with a PL run"), D.days.filter((d) => d.run).length],
      [B("New starts"), D.days.reduce((a, d) => a + (d.total || 0), 0)], [B("Highest PL"), D.stab.highest ? `PL${D.stab.highest}` : ""],
      [B("PL changes"), D.stab.changes], [B("Quick reversals"), D.stab.flips], [B("Correlation: score vs next-7-day starts"), D.corr ?? ""],
      [], [B("Verdict: does a higher PL mean more fire?"), D.outcomes[rv.method].verdict.text],
      ...D.elements.flatMap((e) => e.notes.map((nt) => [B(e.label), nt.text])),
      ...(rv.trial ? [[], [B("Trial criteria (for js/config.js)")], ...trialSnippet().split("\n").map((l) => [l])] : []) ] });
    sheets.push({ name: "PL by method", cols: [28, 10, 10, 10, 10, 10, 10], rows: [
      [H("Method"), H("PL1"), H("PL2"), H("PL3"), H("PL4"), H("PL5"), H("Days")],
      ...Object.values(D.outcomes).map((o) => [o.label, ...o.rows.map((r) => r.days), o.n]), [],
      [H("Method"), H("PL"), H("Days"), H("Starts that day"), H("Starts next 7 days"), H("Most in 7 days"), H("Acres next 7 days"), H("Active T3+"), H("Days with escape")],
      ...Object.values(D.outcomes).flatMap((o) => o.rows.map((r) => [o.label, `PL${r.pl}`, r.days, r.sameDay ?? "", r.next7 ?? "", r.maxNext7 ?? "", r.next7Acres ?? "", r.largeFires ?? "", r.escapeDays === null ? "" : Math.round(r.escapeDays * 100) / 100])) ] });
    sheets.push({ name: "Elements", cols: [20, 12, 8, 12, 18, 18, 12], rows: [
      [H("Element"), H("Rating"), H("Days"), H("Share"), H("Starts next 7 days"), H("Acres next 7 days"), H("Active T3+")],
      ...D.elements.flatMap((e) => e.rows.map((r) => [e.label, { v: r.rating, s: r.rating }, r.days, Math.round(r.share * 100) / 100, r.next7 ?? "", r.next7Acres ?? "", r.largeFires ?? ""])) ] });
    const T = D.th;
    sheets.push({ name: "Fire Activity lines", cols: [36, 12, 12, 12, 12, 12], rows: [
      [H("Starts/day (3-day avg)"), H("50th"), H("75th"), H("90th"), H("97th"), H("Max")],
      ["All days", T.startsAvg3.p50, T.startsAvg3.p75, T.startsAvg3.p90, T.startsAvg3.p97, T.startsAvg3.max],
      [B("Current lines Low/Mod/High/Max"), ...T.current], ...(T.suggested ? [[B("Percentile lines (days with fire)"), ...T.suggested]] : []), [],
      [H("Band"), H("Days")], ...Object.entries(T.startsBands).map(([k, v]) => [{ v: k, s: k }, v]), [],
      [B("IMT level days"), T.steps.capacity], [B("Days held at PL2"), T.steps.held] ] });
    const psa = (title, rows) => [[H(title), H("PSA-days"), H("With a start"), H("Starts (avg)")], ...rows.map((r) => [String(r.level), r.psaDays, r.anyStart === null ? "" : Math.round(r.anyStart * 100) / 100, r.avg ?? ""]), []];
    sheets.push({ name: "PSA checks", cols: [22, 12, 14, 14], rows: [...psa("7-Day Day 1 level", D.outlook.rows), ...psa("ERCy percentile", D.ercy.rows), ...psa("Lowest RH", D.wx.rh), ...psa("Wind", D.wx.wind), ...psa("Rain", D.wx.rain)] });
    const dayRow = (d) => [d.date, D.plOf(d) || "", d.run ? d.run.pl : "", d.run ? d.run.model_pl : "", d.trial ? d.trial.pl : "",
      d.run ? (d.trial ? d.trial.ratings.fire : d.run.model_fire_rating || d.run.fire_rating) : "", d.run ? d.run.outlook_rating : "", d.run ? d.run.danger_rating : "", d.run ? crewsRatingShown(d.run) : "",
      d.total ?? "", d.lightning ?? "", d.human ?? "", d.acres ?? "", d.starts3 ?? "", d.next7 ?? "", d.next7Acres ?? ""];
    sheets.push({ name: "Days to look at", cols: [12, 8, 10, 10, 10, 14, 12, 12, 12, 10, 10, 10, 10, 10, 12, 12], rows: [
      [B("PL looked low")], [H("Date"), H("PL judged"), H("Published"), H("Current"), H("Trial"), H("Fire Activity"), H("7-Day"), H("ERCy"), H("Crews"), H("Starts"), H("Lightning"), H("Human"), H("Acres"), H("3-day avg"), H("Next 7 days"), H("Acres next 7")],
      ...D.miss.low.map(dayRow), [], [B("PL looked high")], ...D.miss.high.map(dayRow) ] });
    sheets.push({ name: "Every day", cols: [12, 8, 10, 10, 10, 14, 12, 12, 12, 10, 10, 10, 10, 10, 12, 12], rows: [
      [H("Date"), H("PL judged"), H("Published"), H("Current"), H("Trial"), H("Fire Activity"), H("7-Day"), H("ERCy"), H("Crews"), H("Starts"), H("Lightning"), H("Human"), H("Acres"), H("3-day avg"), H("Next 7 days"), H("Acres next 7")],
      ...D.days.map(dayRow) ] });
    downloadBytes(window.PL_XLSX(sheets), `SWA_PL_Season_Review_${D.from}_to_${D.to}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }

  /* ---------- Data Health: everything that isn't working right, in one place ---------- */
  // Times in the data are Mountain Time (America/Denver) without a zone; compare them in that zone.
  const mtNow = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
  const hoursSince = (t) => (t ? (Date.parse(mtNow() + ":00Z") - Date.parse(String(t).slice(0, 16).padEnd(16, "T00:00").replace(/^(\d{4}-\d{2}-\d{2})$/, "$1T00:00") + ":00Z")) / 36e5 : Infinity);
  const ago = (t) => { const h = hoursSince(t); if (!Number.isFinite(h)) return "never"; if (h < 1) return "under an hour ago"; if (h < 48) return `${Math.round(h)} hours ago`; return `${Math.round(h / 24)} days ago`; };
  const inFireSeason = (iso) => { const md = String(iso).slice(5, 10), F = (C.health || {}).fireSeason || ["04-01", "09-30"]; return md >= F[0] && md <= F[1]; };
  // "11/12/2026 07:00", "0700 11/18/2026 DH", "11/3/26 7:00 AM" → "2026-11-12"
  const sheetDate = (txt) => { const m = String(txt || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (!m) return ""; const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`; };
  const health = { reasons: null, compare: null, loading: false };
  function loadHealthExtras() { return (health.loading = health.loading || loadHealthExtras1()); }
  async function loadHealthExtras1() {
    const W = window.PL_ARCHIVE || {};
    const get = async (url) => { try { const r = await fetch(url, { cache: "no-store" }); return r.ok ? csvObjects(await r.text()) : []; } catch (e) { return []; } };
    [health.reasons, health.compare, health.ercStations] = await Promise.all([W.reasons || get("decisions/pl_reasons.csv"), W.plCompare || get("data/archive/pl_compare.csv"), get("data/archive/ercy_stations_daily.csv")]);
    refreshHealthBadge();
    if (view === "health") { const s = $("#summary"); if (s) s.innerHTML = SUMMARY.health(); }
    const mb = $("#mia-box"); if (mb) mb.innerHTML = miaBox();
  }
  /* Every check: { area, level: "bad" | "warn" | "info" | "ok", title, detail } */
  /* How many days in a row (ending with the current ERC/BI day) an ERC station hasn't reported */
  function miaStreak(id) {
    const rows = health.ercStations; if (!rows || !rows.length) return 1;
    const seen = new Map(); // date → reported?
    for (const r of rows) if (String(r.station_id) === String(id)) seen.set(r.date, r.reported === "yes" || r.reported === "true");
    let n = 0, d = state.danger.date;
    while (d && seen.has(d) && !seen.get(d)) { n++; d = Review.addDays(d, -1); }
    return Math.max(1, n);
  }
  /* MIA (not reporting) ERC stations for the current ERC/BI day, for the ERC/BI tab and Data Health */
  function miaStations() {
    const st = (state.danger && state.danger.stations) || [];
    return [...new Map(st.filter((x) => !x.reported).map((x) => [x.id, x])).values()].map((x) => ({ ...x, psas: st.filter((y) => y.id === x.id).map((y) => y.psa), days: miaStreak(x.id) }));
  }
  function miaBox() {
    const m = miaStations();
    if (!(state.danger && state.danger.stations && state.danger.stations.length)) return "";
    if (!m.length) return `<p class="import-ok small">All ${new Set(state.danger.stations.map((x) => x.id)).size} ERC stations reported for ${fmtDate(state.danger.date)}.</p>`;
    return `<div class="mia-box"><p><b>MIA: ${m.length} ERC station${m.length > 1 ? "s" : ""} didn't report for ${fmtDate(state.danger.date)}</b> and ${m.length > 1 ? "are" : "is"} left out of ${m.length > 1 ? "their PSAs'" : "its PSA's"} ERCy/BIy.</p>
      <ul class="small">${m.map((x) => `<li><b>${esc(x.name)}</b> ${x.id} · ${esc(x.psas.join(", "))}${x.days > 1 ? ` · <b>${x.days} days in a row</b>` : ""}</li>`).join("")}</ul>
      <p class="muted small">If a station stays MIA for days, check it in FEMS or with the station owner. Each day's list is archived (ercy_stations_daily.csv, "reported").</p></div>`;
  }
  /* Data Health: every check (late runs, failed sources, MIA stations, stale sheets, criteria changes),
     each as { area, level: ok | info | warn | bad, title, detail }. */
  /* FEMS problems: why ERC/BI (and RAWS weather) may be down or late. Used by the red banner on PL Outcome, ERC/BI and
     Data Health, and by the Data Health list. Sources: the FEMS "System Status" line the job reads every run
     (state.femsStatus, scripts/lib/femsstatus.cjs), whether the job's FEMS pulls worked, how old the ERC/BI is and how
     many of the ERC stations reported. Returns [{ title, detail }] (empty when all is well). */
  const FEMS_STEPS = ["PSA ERCy/BI (FEMS daily summary, 40 stations)", "FEMS ERC/BI (fuel model Y)", "FEMS forecast ERC/BI (next 6 days)", "RAWS + ASOS/AWOS weather obs"];
  function femsProblems() {
    const out = [], S = state.femsStatus || {}, steps = (state.health || {}).steps || {}, d = state.danger || {};
    // If the scheduled job itself hasn't run for 14+ hours, everything below is out of date too: Data Health's
    // "Updates" warning is the problem to fix, so don't blame FEMS for it.
    if (hoursSince((state.health || {}).run || state.meta.asOf) >= 14) return out;
    if (S.operational === false) out.push({ title: `FEMS reports: ${S.status}`, detail: `From the FEMS system status (checked ${fmtDate(S.checkedAt, true)}). ERC/BI and RAWS weather may be missing or late until FEMS is back.` });
    for (const n of S.notices || []) out.push({ title: `FEMS notice: ${n}`, detail: `Posted on the FEMS page (checked ${fmtDate(S.checkedAt, true)}).` });
    const firstPull = out.length; // what FEMS itself says comes first, then what the data shows, then failed pulls
    const what = ["Yesterday's ERC/BI (daily summary)", "The FEMS station ERC/BI (live pull)", "The forecast ERC/BI used by the PL forecast", "RAWS weather"];
    for (const [i, label] of FEMS_STEPS.entries()) {
      const st = steps[label];
      if (st && !st.ok) out.push({ title: `${what[i]} couldn't be pulled from FEMS on the ${fmtDate(st.at, true)} update`, detail: `${st.msg || ""}${st.lastOk ? ` Last worked ${fmtDate(st.lastOk, true)}.` : ""} The site is using the last values it got.` });
    }
    const now = mtNow(), today = now.slice(0, 10), hour = +now.slice(11, 13);
    // ERC/BI older than it should be. Only when the job itself has run lately: if the job stopped, Data Health
    // says so under "Updates" and that's the problem to fix, not FEMS.
    if (d.date) {
      const behind = Math.round((new Date(`${today}T12:00:00Z`) - new Date(`${d.date}T12:00:00Z`)) / 864e5);
      if (behind > 2 || (behind === 2 && hour >= 10)) out.splice(firstPull, 0, { title: `ERC/BI is from ${fmtDate(d.date)}, ${behind} days ago`, detail: "It should be yesterday's. The PL is using these older values until FEMS has newer ones." });
    }
    const ids = new Set((d.stations || []).map((x) => x.id)), rep = new Set((d.stations || []).filter((x) => x.reported).map((x) => x.id));
    const share = ((C.autoData.femsStatus || {}).minStationShare) ?? 0.75;
    if (ids.size && rep.size / ids.size < share) out.splice(firstPull, 0, { title: rep.size ? `Only ${rep.size} of ${ids.size} ERC stations reported for ${fmtDate(d.date)}` : `No ERC stations reported for ${fmtDate(d.date)}`,
      detail: rep.size ? "PSAs with missing stations are averaged from the ones that reported; see the station list on the ERC/BI tab." : "No PSA has an ERCy, so fire danger has no data and the off-season quiet rule can't apply." });
    return out;
  }
  /* The red banner. compact: one line with a link to ERC/BI (PL Outcome). */
  function femsAlert(compact = false) {
    const p = femsProblems();
    if (!p.length) return "";
    if (compact) return `<div class="fems-alert" role="alert"><b>FEMS data may be down or late.</b> ${esc(p[0].title)}${p.length > 1 ? ` (+${p.length - 1} more)` : ""}. ERC/BI and the PL may not reflect current conditions. <a href="#danger">Details</a></div>`;
    return `<div class="fems-alert" role="alert"><b>FEMS data may be down or late</b><ul>${p.map((x) => `<li><b>${esc(x.title)}</b> <span>${esc(x.detail)}</span></li>`).join("")}</ul>${(state.femsStatus || {}).url ? `<a href="${esc(state.femsStatus.url)}" target="_blank" rel="noopener">FEMS status page</a>` : ""}</div>`;
  }
  function healthChecks() {
    const out = [], add = (area, level, title, detail = "") => out.push({ area, level, title, detail });
    const H = state.health || {}, steps = H.steps || {}, now = mtNow(), today = now.slice(0, 10), yday = Review.addDays(today, -1);
    const fs = inFireSeason(today);
    // the scheduled updates themselves
    const last = H.run || state.meta.asOf;
    const lh = hoursSince(last);
    if (lh > 26) add("Updates", "bad", `No update since ${fmtDate(last, true)} (${ago(last)})`, "The job runs at 8 AM and 9 PM Mountain. Everything on the site is from that update, so the other dates below are old for the same reason. On GitHub, open Actions → Update PL data: a red or cancelled run shows what stopped it; Run workflow starts one now.");
    else if (lh > 14) add("Updates", "warn", `Last update ${ago(last)}`, "One scheduled update seems to have been skipped or delayed; the next one should catch up.");
    else add("Updates", "ok", `Last update ${ago(last)}`, `${fmtDate(last, true)}${H.trigger ? ` (${H.trigger === "schedule" ? "scheduled" : H.trigger === "push" ? "started by a change to the repository" : "started by hand"})` : ""}`);
    for (const [label, st] of Object.entries(steps)) if (!st.ok && !FEMS_STEPS.includes(label)) add(label.replace(/ \(.*\)$/, ""), "bad", `Failed on the ${fmtDate(st.at, true)} update`, `${st.msg || ""}${st.lastOk ? ` Last worked ${fmtDate(st.lastOk, true)}.` : ""} The site keeps the last good data.`);
    // FEMS (status page, pulls, age of ERC/BI, stations reporting)
    { const S = state.femsStatus || {}, fp = femsProblems();
      for (const x of fp) add("FEMS", "bad", x.title, x.detail);
      if (!fp.length && S.operational === true) add("FEMS", "ok", `FEMS system status: ${S.status}`, `Checked ${fmtDate(S.checkedAt, true)}.`);
      else if (S.error) add("FEMS", "info", "FEMS status page couldn't be read", `${S.error}. ERC/BI is still checked directly.`); }
    // 7-Day outlook
    const o = state.outlook || {};
    if (!o.startDate) add("7-Day outlook", "bad", "No 7-Day outlook");
    else if (o.startDate < today && now.slice(11) >= "11:00") add("7-Day outlook", "warn", `This morning's 7-Day isn't in (latest issued ${fmtDate(o.startDate)})`, "NPSG may be late, or the pull failed. The forecast covers only the days that outlook still reaches.");
    else add("7-Day outlook", "ok", `7-Day issued ${fmtDate(o.startDate)}`);
    if ((o.missing || []).length) add("7-Day outlook", "warn", `${o.missing.length} PSA-days missing from the 7-Day`, `Set to 1 (little or no risk): ${o.missing.slice(0, 8).join(", ")}${o.missing.length > 8 ? "…" : ""}`);
    // ERC / BI
    const d = state.danger || {};
    if (!d.date) add("ERC / BI", "bad", "No ERC/BI");
    else if (d.date < Review.addDays(yday, -1)) add("ERC / BI", "bad", `ERC/BI is from ${fmtDate(d.date)}`, `It should be yesterday's (${fmtDate(yday)}). ${esc(d.source || "")}`);
    else if (d.date < yday) add("ERC / BI", "warn", `ERC/BI is from ${fmtDate(d.date)}`, `Yesterday's (${fmtDate(yday)}) isn't in yet; FEMS posts each day after midnight.`);
    else add("ERC / BI", "ok", `ERC/BI for ${fmtDate(d.date)}`, esc(d.source || ""));
    if (Array.isArray(d.stations) && d.stations.length) {
      const N = window.PL_NFDRS, reported = new Set(d.stations.filter((x) => x.reported).map((x) => x.id)), total = N ? N.ALL_IDS.length : 40;
      const missing = d.stations.filter((x) => !x.reported);
      if (reported.size < total) add("ERC / BI", reported.size < total - 4 ? "bad" : "warn", `MIA: ${total - reported.size} of ${total} ERC stations didn't report for ${fmtDate(d.date)}`, `${[...new Map(missing.map((x) => [x.id, `${x.name} ${x.id} (${x.psa})${miaStreak(x.id) > 1 ? `, ${miaStreak(x.id)} days in a row` : ""}`])).values()].join("; ")}. Each is left out of its PSA's average (the ERC/BI tab shows which). If one stays MIA for days, check the station in FEMS or with the station owner.`);
      const empty = Object.entries(d.rows || {}).filter(([, x]) => x.stations === 0).map(([k]) => k);
      if (empty.length) add("ERC / BI", "bad", `No ERC station reported in ${empty.join(", ")}`, "Those PSAs have no ERCy today.");
    }
    if (/^Uploaded/.test(d.source || "")) add("ERC / BI", "info", "ERC/BI comes from an uploaded file", "A file uploaded for the same day or later wins over the automatic FEMS values.");
    const bpw = (window.PL_NFDRS && window.PL_NFDRS.BREAKPOINTS && window.PL_NFDRS.BREAKPOINTS.warnings) || [];
    if (bpw.length) add("ERC / BI", "warn", "Check the ERC/BI breakpoints file", bpw.join("; "));
    const fd = Object.keys(state.forecastDanger || {});
    if (!fd.length) add("PL forecast", "warn", "No FEMS forecast ERC/BI", "The forecast uses the latest observed ERC/BI for every day.");
    else if (fd.length < 6) add("PL forecast", "info", `FEMS forecast ERC/BI for ${fd.length} of the next 6 days`);
    // Fire activity
    const f = state.fire || {};
    if (f.fetchedAt && hoursSince(f.fetchedAt) > 26) add("Fire activity", "warn", `Fire activity last pulled ${ago(f.fetchedAt)}`);
    if ((f.byAcres || []).length) add("Fire activity", "info", `${f.byAcres.length} fire${f.byAcres.length > 1 ? "s" : ""} counted as Type 3 by size`, `WFIGS has no complexity for them (or still Type 4/5), but they've reached large-fire size: ${f.byAcres.map((i) => `${esc(i.name)} ${Number(i.acres).toLocaleString()} ac (${i.psa})`).join(", ")}. Worth checking with dispatch.`);
    if (f.noComplexity > 0) add("Fire activity", "info", `${f.noComplexity} active fire${f.noComplexity > 1 ? "s have" : " has"} no complexity in WFIGS`, "Small ones are normal; large ones are counted by size (above).");
    const fsData = state.fireStarts || {};
    if (fsData.to && fsData.to < Review.addDays(yday, -1)) add("Fire starts", "warn", `New fire starts only through ${fmtDate(fsData.to)}`);
    // Weather
    const w = state.raws || {};
    if (!w.date) add("Weather", "warn", "No RAWS weather yet");
    else {
      if (w.date < Review.addDays(yday, -1)) add("Weather", "warn", `Weather is from ${fmtDate(w.date)}`);
      if (w.asosError) add("Weather", "warn", "ASOS/AWOS airport stations weren't added", esc(w.asosError));
      const none = Object.entries(w.byPsa || {}).filter(([, x]) => !x.stations).map(([k]) => k);
      if (none.length) add("Weather", "warn", `No weather station reported in ${none.join(", ")}`);
      const dropped = (w.checks || []).filter((c) => c.action === "dropped").length;
      if (dropped > 40) add("Weather", "warn", `${dropped} weather readings removed by the quality checks`, "More than usual: a station or network may be sending bad data. See History & Data → yesterday's checks.");
      const kept = (w.checks || []).filter((c) => /wind event/.test(c.action || "")).length;
      if (kept) add("Weather", "info", `${kept} high gust${kept > 1 ? "s" : ""} kept as real wind events`, "Backed up by nearby stations or the station's own wind; see History & Data.");
    }
    // Crews and IMTs: the pull itself, and how old the SharePoint sheet is (only flagged in fire season)
    const cs = state.crewsSource || {}, is = state.imtsSource || {};
    for (const [area, src] of [["Crews", cs], ["IMTs", is]]) {
      if (!src.fetchedAt) { add(area, "warn", `${area} haven't been pulled from SharePoint yet`); continue; }
      if (hoursSince(src.fetchedAt) > 26) add(area, "bad", `${area} last pulled from SharePoint ${ago(src.fetchedAt)}`, "The SharePoint link may have changed or stopped allowing downloads.");
      const sd = sheetDate(src.lastUpdate);
      if (sd) {
        const days = Math.round(hoursSince(sd) / 24);
        if (fs && days > ((C.health || {}).sheetDaysInSeason || 2)) add(area, "warn", `${area} sheet last updated ${fmtDate(sd)} (${days} days ago)`, "During fire season it's normally updated daily.");
        else add(area, "ok", `${area} sheet last updated ${fmtDate(sd)}`, fs ? "" : "Off season: updated occasionally, so its age isn't flagged.");
      }
    }
    if (cs.fetchedAt && !cs.t2iaSheet) add("Crews", "warn", "The SWA Type 2IA tab wasn't found in the crews workbook");
    // Official PL
    const a = state.actualPl || {}, pc = state.plConfirm;
    if (!a.pl) add("Official PL", "warn", "Couldn't read the official SW PL", "From NICC (nifc.gov/nicc) or the SWCC page; see data/archive/actual_pl_debug.txt in the repository.");
    else if (a.carried) add("Official PL", "info", `NICC isn't listing the GACC PLs today; PL${a.pl} carried forward from ${fmtDate(a.carriedFrom)}`, `Normal in the off season (the NICC table is empty and the SWCC page shows the PL as a picture). If the SW PL changed, add a line for today to <a href="https://github.com/${(C.health || {}).repo || "SWCCFireWx/sw-pl-tool-new"}/edit/main/decisions/pl_reasons.csv" target="_blank" rel="noopener">decisions/pl_reasons.csv</a> with the official PL; it's used as the official PL that day.`);
    else if ((a.date || "") < today && now.slice(11) >= "10:00") add("Official PL", "info", `Official SW PL last read for ${fmtDate(a.date)}`);
    if (pc && pc.pending) add("PL", "info", `PL change waiting: calculated PL${pc.pending.pl}, PL stays PL${pc.pl}`, `Changes when ${Math.max(1, ((C.plConfirm || {}).runsToAgree || 2) - (pc.pending.runs || 0))} more scheduled run(s) agree.`);
    if (health.compare) {
      const have = new Set((health.reasons || []).filter((r) => String(r.reason || "").trim()).map((r) => String(r.date).slice(0, 10)));
      const need = health.compare.filter((r) => r.differs === "yes" && !have.has(r.date));
      const repo = (C.health || {}).repo || "SWCCFireWx/sw-pl-tool-new";
      if (need.length) add("Official PL", "warn", `${need.length} day${need.length > 1 ? "s" : ""} when the official PL differed from the tool, with no reason recorded`,
        `${need.slice(-8).map((r) => `${fmtDate(r.date)}: official PL${r.official_pl}, tool PL${r.tool_pl}`).join("; ")}. <a href="https://github.com/${repo}/edit/main/decisions/pl_reasons.csv" target="_blank" rel="noopener">Add the reason on GitHub</a> (one line per day: date, official PL, tool PL, reason, initials).`);
    }
    // Criteria
    const ch = (state.criteriaChanges || []).slice(-1)[0];
    if (ch && !ch.labelChanged && hoursSince(ch.at) < 24 * 30) add("Criteria", "warn", "The criteria changed but the version label didn't", `On ${fmtDate(ch.at, true)} the settings changed (${ch.fromFingerprint} → ${ch.toFingerprint}) while the label stayed "${esc(ch.to)}". Update criteriaVersion in js/config.js so the archive can tell the two apart.`);
    else if (ch && hoursSince(ch.at) < 24 * 14) add("Criteria", "info", `Criteria changed to "${esc(ch.to)}" on ${fmtDate(ch.at)}`);
    // Archive fill-in
    const bf = H.backfill;
    if (bf && (bf.ercy || bf.weather)) add("Archive", "info", `Still filling in the archive back to ${fmtDate(bf.from)}`, `${bf.ercy ? `${bf.ercy} days of ERC/BI` : ""}${bf.ercy && bf.weather ? " and " : ""}${bf.weather ? `${bf.weather} days of weather (about ${Math.ceil(bf.weather / ((C.autoData.backfill || {}).weatherDaysPerRun || 30))} more runs)` : ""} to go.`);
    const gu = H.backfillGaveUp || {};
    if ((gu.ercy || []).length || (gu.weather || []).length) add("Archive", "warn", "Some past days couldn't be filled in", `FEMS had nothing after 3 tries for: ${[...(gu.ercy || []).map((x) => `${x} ERC/BI`), ...(gu.weather || []).map((x) => `${x} weather`)].slice(0, 12).join(", ")}`);
    // When the updates themselves stopped, every source looks old for that one reason: fold those into one line.
    if (lh > 26) {
      const stale = /last pulled|is from|only through|isn't in yet|hasn't been updated/i;
      const folded = out.filter((x) => x.area !== "Updates" && x.level !== "ok" && stale.test(x.title));
      if (folded.length) {
        const keep = out.filter((x) => !folded.includes(x));
        keep.splice(1, 0, { area: "Because of that", level: "warn", title: `${[...new Set(folded.map((x) => x.area))].join(", ")}: from the last update`, detail: "They'll catch up on the next update that runs." });
        return keep;
      }
    }
    return out;
  }
  /* The red/orange count on the Data Health tab. */
  function refreshHealthBadge() {
    const b = $("#health-badge"); if (!b || !state) return;
    const c = healthChecks(), bad = c.filter((x) => x.level === "bad").length, warn = c.filter((x) => x.level === "warn").length;
    b.hidden = !(bad + warn);
    b.textContent = bad + warn;
    b.dataset.level = bad ? "bad" : "warn";
    b.title = `${bad} problem${bad === 1 ? "" : "s"}, ${warn} to check`;
  }
  VIEW.health = () => `
    ${head("Data Health", "Everything feeding the PL, and anything that isn't working right: failed pulls, old data, stations not reporting, fires counted by size, and days when the official PL differed from the tool. Checked every time the page loads.")}
    ${femsAlert()}
    <div id="summary"></div>`;
  AFTER.health = [() => { loadHealthExtras(); }];
  SUMMARY.health = () => {
    const c = healthChecks();
    const icon = { bad: "✕", warn: "!", info: "i", ok: "✓" }, word = { bad: "Problem", warn: "Check", info: "Note", ok: "OK" };
    const by = (lv) => c.filter((x) => x.level === lv);
    const item = (x) => `<li class="hc ${x.level}"><span class="hc-i" aria-label="${word[x.level]}">${icon[x.level]}</span><div><b>${esc(x.area)}:</b> ${x.title}${x.detail ? `<div class="small muted">${x.detail}</div>` : ""}</div></li>`;
    const bad = by("bad"), warn = by("warn");
    const head1 = bad.length ? `<p class="hc-sum bad">${bad.length} problem${bad.length > 1 ? "s" : ""} need${bad.length > 1 ? "" : "s"} attention${warn.length ? `, ${warn.length} more to check` : ""}.</p>`
      : warn.length ? `<p class="hc-sum warn">Nothing broken; ${warn.length} thing${warn.length > 1 ? "s" : ""} to check.</p>` : `<p class="hc-sum ok">Everything is working.</p>`;
    return `<section class="panel">${head1}
        ${bad.length || warn.length ? `<ul class="hc-list">${[...bad, ...warn].map(item).join("")}</ul>` : ""}</section>
      ${by("info").length ? `<section class="panel"><h3>Notes</h3><ul class="hc-list">${by("info").map(item).join("")}</ul></section>` : ""}
      <section class="panel"><h3>Working normally</h3><ul class="hc-list">${by("ok").map(item).join("")}</ul>
        <p class="muted small">Each update's full log is on GitHub: the repository's <b>Actions</b> tab → <b>Update PL data</b> → the run. Crew and IMT sheet dates are only flagged during fire season (${((C.health || {}).fireSeason || ["04-01", "09-30"]).map((x) => `${+x.slice(0, 2)}/${+x.slice(3)}`).join("–")}).</p></section>
      ${reasonsTable()}`;
  };
  function reasonsTable() {
    const cmp = (health.compare || []).filter((r) => r.differs === "yes");
    if (!cmp.length && !(health.reasons || []).length) return "";
    const rs = Object.fromEntries((health.reasons || []).map((r) => [String(r.date).slice(0, 10), r]));
    const days = [...new Set([...cmp.map((r) => r.date), ...Object.keys(rs)])].sort().reverse().slice(0, 60);
    return `<section class="panel"><h3>When the official PL differed from the tool</h3>
      <div class="table-wrap"><table class="center-cols"><thead><tr><th>Date</th><th class="num">Official</th><th class="num">Tool</th><th>Reason</th><th>By</th></tr></thead><tbody>
      ${days.map((d) => { const c1 = cmp.find((r) => r.date === d) || {}, r = rs[d] || {}; return `<tr><td>${fmtDate(d)}</td><td class="num">PL${c1.official_pl || r.official_pl || "?"}</td><td class="num">PL${c1.tool_pl || r.tool_pl || "?"}</td><td>${r.reason ? esc(r.reason) : `<span class="warn-t">no reason yet</span>`}</td><td>${esc(r.entered_by || "")}</td></tr>`; }).join("")}
      </tbody></table></div>
      <p class="muted small">Reasons are kept in <code>decisions/pl_reasons.csv</code> in the repository (see decisions/README.md); the scheduled job never changes that file.</p></section>`;
  }

  /* ---------- Calculations (how the PL is worked out, with today's numbers) ---------- */
  VIEW.calc = () => `
    ${head("Calculations", "How the PL is worked out, step by step, with today's numbers. The highlighted row in each table is the one that applies right now.")}
    <section class="panel calc-sec">${seasonSwitches()}</section>
    <div id="summary"></div>`;
  /* Seasons and automatic switches: what changes through the year, and where each one stands today. */
  function seasonSwitches() {
    const r = result, Q = C.fireActivityModel.offSeasonQuiet || {}, O = C.fireActivityModel.outlook || {};
    const today = todayIso(), off = calc.isOffSeason(today), md = (x) => new Date(`2026-${x}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const [fsFrom, fsTo] = Q.fireSeason || ["04-01", "09-30"];
    const W = (C.weightPresets[state.preset] || {}).weights || {};
    const wt = ["fire", "outlook", "danger", "crews"].map((k) => `${{ fire: "Fire Activity", outlook: "7-Day", danger: "ERCy", crews: "Crews" }[k]} ${W[k] ?? "–"}`).join(" · ");
    const quietNow = r.fire && r.fire.quiet;
    const crewsOff = r.crews && r.crews.notCounted;
    const row = (what, how, now, on) => `<tr${on ? ' class="on"' : ""}><td><b>${what}</b></td><td>${how}</td><td>${now}</td></tr>`;
    return `<h3>Seasons and automatic switches${info("What changes through the year and what switches on or off by itself. Nothing here needs to be changed by hand.", "About seasons and switches")}</h3>
      <div class="table-wrap"><table class="season-table"><thead><tr><th>What</th><th>How it works</th><th>Today (${fmtDate(today)})</th></tr></thead><tbody>
        ${row("Element weights", `One year-round weighting: ${wt}. They don't change with the season.`, "Year-round", false)}
        ${row("Off season", `Fire season is ${md(fsFrom)}–${md(fsTo)}; the rest of the year is the off season. Switches by calendar date.`, off ? "<b>Off season</b>" : "<b>Fire season</b>", off)}
        ${row("Off-season quiet rule", `In the off season, a little fire (up to Low: one fire or a few starts) leaves Fire Activity at Minimum, but only while fire danger (PSA ERCy) is rated Minimum and no IMTs or crews are busy on Southwest fires. Switches off by itself on ${md(fsFrom)}, or sooner when ${C.danger.lowMinPsas || 3}+ PSAs reach the 50th percentile, any PSA reaches the 90th, or fire activity reaches Moderate.`,
          quietNow ? "<b>Holding Fire Activity at Minimum</b>" : off ? `Not holding (${r.danger.rating !== "Minimum" ? `ERCy is ${esc(r.danger.rating)}` : "nothing to hold"})` : "Off (fire season)", quietNow)}
        ${row("Crews at the end of the season", "When every crew is unavailable for the season (UE), crew availability is rated Maximum and adds nothing. Follows crew status, not the calendar: it switches back as soon as crews return.", crewsOff ? "<b>All crews UE: adds nothing</b>" : "Crews rated normally", crewsOff)}
        ${row("7-Day Outlook going up", `Rated on the week's average daily risk score, so as more PSAs turn yellow, brown or red the rating and the PL rise with it, all year. A separate "outlook rising" rule (Days 4–7 at least ${O.risingBy ?? 2} points above Days 1–3 with ${O.minHighRiskPsaDays ?? 3}+ high-risk PSA-days adds a Fire Activity level) is ${O.enabled ? "<b>on</b>" : "off, because the outlook already counts as its own element"}.`, `${esc(r.outlook.rating)} (average ${r.outlook.avg ?? "–"})`, false)}
        ${row("New fire starts going up", "Fire Activity uses the 3-day average of new starts per day. The 7-day average on the charts is for reference; a rising trend on its own doesn't change the PL.", `${n1s(r.fire && r.fire.startsAvg)} starts/day (3-day avg)`, false)}
      </tbody></table></div>`;
  }
  const n1s = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(+v) ? "–" : (+v).toFixed(1));
  SUMMARY.calc = () => {
    const r = result, f = r.fire, M = C.fireActivityModel, o = r.outlook;
    const on = (b) => (b ? ` class="on"` : "");
    const n1 = (v) => (v === null || v === undefined || v === "" ? "–" : v);
    const section = (title, body) => `<section class="panel calc-sec"><h3>${title}</h3>${body}</section>`;
    const bandRows = (bands, cur, unit) => {
      const all = [{ rating: "Minimum", atLeast: 0 }, ...bands];
      return all.map((b, i) => { const hi = all[i + 1] ? all[i + 1].atLeast : null;
        return `<tr${on(cur === b.rating)}><td>${chip(b.rating)}</td><td>${i === 0 ? `under ${hi}` : hi === null ? `${b.atLeast} or more` : `${b.atLeast} to under ${hi}`} ${unit}</td></tr>`; }).join("");
    };
    // 1. PL score
    const elRows = r.elements.filter((e) => e.inPl !== false || e.weight).map((e) => `<tr><td>${esc(e.name)}</td><td>${chip(e.rating, false, e.inverted)}</td>
      <td class="num">${fmt2(e.multiplier)}</td><td class="num">× ${fmt2(e.weight)}</td><td class="num">= <b>${fmt3(e.contribution)}</b></td></tr>`).join("");
    const plRows = C.plLevels.map((p, i) => { const nx = C.plLevels[i + 1];
      return `<tr${on(r.scorePl === p.pl)}><td><b>PL${p.pl}</b></td><td>${nx ? `${p.min} to under ${nx.min}` : `${p.min} or more`}</td></tr>`; }).join("");
    const s1 = section("1 · PL score", `
      <p>Each element gets an adjective rating. The rating's multiplier times the element's weight is its contribution, and the contributions add up to the PL score.</p>
      <div class="table-wrap"><table><thead><tr><th>Element</th><th>Rating</th><th class="num">Multiplier</th><th class="num">Weight</th><th class="num">Contribution</th></tr></thead>
        <tbody>${elRows}<tr class="total-row"><td colspan="4">PL score</td><td class="num"><b>${fmt3(r.score)}</b></td></tr></tbody></table></div>
      <p class="small muted">Multipliers: Minimum 0 · Low 0.25 · Moderate 0.5 · High 0.75 · Maximum/Extreme 1. Crew availability uses the inverted scale (fewer available = higher). Four elements make the PL: Fire Activity ${fmt2(r.weights.fire)}, crew availability ${fmt2(r.weights.crews)}, 7-Day ${fmt2(r.weights.outlook)}, ERCy ${fmt2(r.weights.danger)}: the spreadsheet's fire-season weights with the IMT weight (0.2) moved into Fire Activity, because IMTs now count there (step 2d). IMTs aren't scored separately: they're counted once, inside Fire Activity (step 2d). Crews have their own weight and are also a small part of Fire Activity (+1 level at most, step 2e).</p>
      <div class="grid-2"><div class="table-wrap"><table><thead><tr><th>PL</th><th>Score</th></tr></thead><tbody>${plRows}</tbody></table></div>
      <div><h4>PL3 and above need fire on the ground</h4>
        <p>If Fire Activity is Minimum, the PL is held at PL${C.plGate.maxPlWithoutFire} however high the 7-Day and ERCy are.</p>
        <p class="calc-result">Score ${fmt3(r.score)} → PL${r.scorePl}; Fire Activity ${chip(f.rating)} → ${r.held ? `<b>held at PL${r.pl}</b>` : `no hold`} → <b>PL${r.pl}</b></p></div></div>
      <h4>When the PL changes</h4>
      <p class="small">The PL only moves to a new level when <b>two scheduled updates in a row</b> (8 AM and 9 PM Mountain) calculate it, so one odd update can't move it. Updates started by hand or by an upload are shown but don't count. ${(() => { const c = state.plConfirm; return c && c.pl ? (c.pending ? `Today: calculated PL${c.pending.pl}, the PL stays <b>PL${c.pl}</b> until the next scheduled update agrees.` : `Today: <b>PL${c.pl}</b>, unchanged since ${fmtDate(c.since, true)}.`) : ""; })()}</p>`);

    // 2. Fire Activity
    const lgRows = C.fireActivity.map((g) => `<tr${on(f.large === g.rating)}><td>${chip(g.rating)}</td><td>${g.maxIncidents === 0 ? "no T3+ incidents" : Number.isFinite(g.maxIncidents) ? `up to ${g.maxIncidents} T3+ incidents, no more than ${g.maxComplex} T2/complex` : "more than that"}</td></tr>`).join("");
    const cap = M.capacity, im = r.imt, cr = r.crews;
    const capHit = f.steps.some((x) => x.kind === "imt");
    const front = o.daily.length === 7 ? (o.daily[0].score + o.daily[1].score + o.daily[2].score) / 3 : NaN;
    const back = o.daily.length === 7 ? (o.daily[3].score + o.daily[4].score + o.daily[5].score + o.daily[6].score) / 4 : NaN;
    const highDays = o.daily.reduce((a, d) => a + d.counts[4], 0);
    const s2 = section("2 · Fire Activity / Complexity: how much fire, how complex, how busy", `
      <div class="grid-2">
        <div><h4>a. Large fires</h4><p class="small">Active, uncontained T3+ incidents in the SW PSAs (WFIGS). When WFIGS has no complexity for a fire (or still lists it as Type 4/5), it counts as a Type 3 once it reaches NWCG large-fire size: ${(C.autoData.fireActivity || {}).largeFireAcresTimber || 100} acres in timber, ${(C.autoData.fireActivity || {}).largeFireAcresOther || 300} acres in grass/brush or when the fuel isn't given. Today: <b>${f.complex}</b> T2/complex, <b>${f.t3}</b> T3${(state.fire.byAcres || []).length ? ` (${state.fire.byAcres.length} counted by size: ${state.fire.byAcres.map((x) => esc(x.name)).join(", ")})` : ""}.</p>
          <div class="table-wrap"><table><tbody>${lgRows}</tbody></table></div></div>
        <div><h4>b. Initial attack</h4><p class="small">The higher of new starts per day (3-day average) and escapes. Today: <b>${n1(f.startsAvg)}</b> starts/day → ${chip(f.startsRating)}, <b>${n1(f.escapes)}</b> escapes → ${chip(f.escapeRating)}.</p>
          <div class="grid-2 tight"><div class="table-wrap"><table><thead><tr><th colspan="2">Starts per day</th></tr></thead><tbody>${bandRows(M.startsPerDay, f.startsRating, "a day")}</tbody></table></div>
          <div class="table-wrap"><table><thead><tr><th colspan="2">Escapes</th></tr></thead><tbody>${bandRows(M.escapes, f.escapeRating, "")}</tbody></table></div></div>
          <p class="small muted">An escape is a fire found in the last 3 days that is still uncontained and is 100+ acres or T3 and up.</p></div>
      </div>
      <p class="calc-result">c. Demand = higher of large fires ${chip(f.large)} and initial attack ${chip(f.ia)} = ${chip(f.demand)}</p>
      <div class="grid-2">
        <div${capHit ? ` class="hit"` : ""}><h4>d. IMTs busy in the Southwest: +1 or +2 levels</h4>
          <p class="small">${imtRuleText(cap)}. Only teams on Southwest incidents count; teams out of area, off rotation or unavailable for the season don't, so they never raise the PL. (IMT availability is no longer its own element: IMTs count here.)</p>
          <p class="small">Today: ${im.commCimtSw} CIMT${im.commCimtSw === 1 ? "" : "s"} and ${im.commT3Sw} Type 3 team${im.commT3Sw === 1 ? "" : "s"} on Southwest incidents${im.commOut ? ` (${im.commOut} out of area, not counted)` : ""} → <b>${capHit ? `+${f.steps.filter((x) => x.kind === "imt").length}` : f.demand === "Minimum" && calc.imtLevels(im.commCimtSw, im.commT3Sw, cap) ? "would add a level, but no fire on the ground" : "no level added"}</b></p></div>
        <div${f.steps.some((x) => x.kind === "crews") ? ` class="hit"` : ""}><h4>e. Crews: a small part (+1 level at most)</h4>
          <p class="small">Crews are mainly their own element (crew availability, weight ${fmt2(r.weights.crews)} in section 1). They add to Fire Activity only when most of them are working Southwest fires: <b>+1 level when ${Math.round((cap.minCrewShareCommittedInSw || 0) * 100)}%+ of the crews in the Southwest are committed on Southwest incidents</b> (crews out of area and done for the season are left out of the count). Today: ${pct(cr.committedSwShare)} (${cr.committedSw} of ${cr.pool}) → <b>${f.steps.some((x) => x.kind === "crews") ? "+1" : "no level added"}</b>.</p>
          <p class="small muted">The 7-Day Fire Potential Outlook isn't part of Fire Activity; it has its own weight.</p></div>
        <div${f.quiet ? ` class="hit"` : ""}><h4>f. Off-season quiet</h4>
        <p class="small">From ${(() => { const q = C.fireActivityModel.offSeasonQuiet || {}; const [a, b] = q.fireSeason || ["04-01", "09-30"]; const md = (x) => new Date(`2026-${x}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }); return `the day after ${md(b)} to the day before ${md(a)}`; })()}, when <b>fire danger (PSA ERCy) is rated Minimum</b> (fewer than ${C.danger.lowMinPsas || 1} PSAs at the 50th, none at the 90th), a little fire (demand up to ${esc((C.fireActivityModel.offSeasonQuiet || {}).holdUpTo || "Low")}, like one fire or a few starts) leaves Fire Activity at Minimum. Moderate or bigger fire activity, or IMTs or crews busy on Southwest fires, still counts. Today: <b>${f.quiet ? "applies, held at Minimum" : calc.isOffSeason(todayIso()) ? "off season, but doesn't apply" : "fire season, doesn't apply"}</b>.</p></div>
      </div>
      <p class="calc-result">Fire Activity = demand ${chip(f.demand)} ${f.steps.map(() => "+ 1").join(" ")}${f.quiet ? " → held (off-season quiet)" : ""} = ${chip(f.computed)}${f.mode === "override" ? ` · set by hand to ${chip(f.rating)}` : ""}</p>
      <p class="small muted">IMT and crew levels only apply when there is fire on the ground (demand above Minimum), and the result stops at Maximum. At most +3 (2 for IMTs, 1 for crews). All thresholds are starting values in <code>fireActivityModel</code> in js/config.js, to be tuned against the archive.</p>`);
    // 3. Fire potential
    const out = C.outlook || {};
    const s3 = section("3 · 7-Day Fire Potential Trend and PSA ERCy", `
      <div class="grid-2">
        <div><h4>7-Day trend</h4><p class="small">Each day's score is the sum of the 15 PSA levels (1–4, so 15–60). The 7-day average sets the rating: under 25 Minimum, under 37 Low, under 46 Moderate, under 52 High, otherwise Maximum.</p>
          <p class="calc-result">Daily scores ${o.daily.map((d) => d.score).join(", ")} → average ${o.avg.toFixed(2)} → ${chip(o.rating)}</p></div>
        <div><h4>PSA ERCy</h4><p class="small">From yesterday's FEMS daily summary (fuel model Y, each station's daily maximum) for the 40 SWCC stations, worked out like the NFDRSy processing workbook: each station's ERC rounded to one decimal; a PSA's ERCy = its stations' ERC added up, rounded up to a whole number, divided by the stations that reported, to one decimal (a station that didn't report is left out). BI is the plain average, to one decimal. The percentile comes from the ERC/BI BREAK POINTS (data/erc_bi_breakpoints.csv, shown on the PSA ERCy page): ERCy 97 / 90 / 85 / 75 / 50, otherwise 45. Then: 8+ PSAs at the 97th percentile or above → Extreme; any at 97+ → High; any 90–96 → Moderate; <b>${C.danger.lowMinPsas || 1} or more PSAs at the 50th or above → Low</b> (one or two alone isn't enough: in 2026 those days averaged about 2.5 new starts a day the next week and were always published PL1); otherwise Minimum. A percentile under the 50th shows as &lt;50 (the workbook writes 45).</p>
          <p class="calc-result">97+: ${r.danger.bins.p97plus} · 90–96: ${r.danger.bins.p90to96} · 50–89: ${r.danger.bins.p50to89} · under 50: ${r.danger.bins.below50} → ${chip(r.danger.rating)}</p></div>
      </div>
      <div class="grid-2">
        <div><h4>Crew availability</h4><p class="small">(Available + prepositioned at SWCC) ÷ crews in the Southwest: SWA crews (plus Type 2IA crews if they're switched on) minus those committed out of area (C-O). 20 crews with 5 out of area means 15 in the Southwest. Crews done for the season (UE) are left out too. With every crew UE (the off season) there are no crews in the pool, so crew availability is rated Maximum and adds nothing. Weight ${fmt2(r.weights.crews)} in the PL score (inverted: fewer available, higher PL).${cr.offSeason ? ` Today ${cr.offSeason} UE left out.` : ""} Today ${cr.totalAvail} ÷ ${cr.pool} = ${Math.round(cr.ratio * 100)}% → ${chip(cr.rating, false, true)}${cr.committedOut ? ` (${cr.committedOut} out of area left out)` : ""}. SWA Type 2IA crews: ${cr.includeT2IA ? "counted" : "not counted"} (<code>crewAvailability.includeT2IA</code>).</p></div>
      </div>`);
    // 5. Weather checks
    const s5 = section("4 · Weather data checks (RAWS + ASOS/AWOS)", `
      <p class="small">Weather is recorded in the archive to test the PL against, not used in the score. Every RAWS (FEMS) and ASOS/AWOS (Iowa Environmental Mesonet) station in a PSA is checked hour by hour before it's summarized:</p>
      <ul class="small calc-list">
        <li>Readings outside physical limits (temperature −40 to 125 °F, RH 1–100%, wind 0–80 mph, gust over 130 mph, 2+ in. of rain in one hour), FEMS "suspicious" flags, sensors stuck on one value 12+ hours, and one-hour spikes are removed.</li>
        <li>A gust that looks odd (over 75 mph, far above the sustained wind, a 40 mph jump from the hours either side, or far above every other station in the PSA) is kept only when something backs it up <b>at a similar strength</b>:
          up to 75 mph, the station's own sustained wind is 40% of the gust, the hour before or after gusted 70% of it, an outflow signature (temperature drop 10 °F, RH jump 15, rain), or another station in the PSA gusted 60% of it within 2 hours;
          over 75 mph, <b>only another station</b> counts: one gusting <b>80%</b> of it within 2 hours (75% over 90 mph). The station's own sustained wind comes from the same sensor, so it can't vouch for its own big gust. A station that had a high gust removed in the last 30 days can't back up <b>any</b> odd gust with its own data. (Tightened Dec 2026 after Hopkins 102 and Humbug Creek 80 on Dec 2, and Humbug Creek 82 on Dec 13 "backed up" by its own 60 mph wind; the whole weather archive is re-checked automatically, a month per update.)</li>
        <li>A PSA has a wind event only when 2+ stations (or a quarter of them) still have gusts of 40+ mph after the checks.</li>
        <li>Example: Nov 15, The Bowl (SW-12) reported 125 mph. The nearest backing was 43 mph at Pinery, short of the 63 needed, so it's removed.</li>
      </ul>`);
    // 6. Forecast
    const fcd = calc.forecast(state, { today: todayIso() });
    const s6 = section("5 · PL forecast (Day 1 = today to Day 7)", `
      <p class="small">On the PL Outcome page. Lined up with the 7-Day Fire Potential Outlook issued that morning: Day 1 is today, Day 2 tomorrow … Day 7 six days out. Each day is worked out with the same calculation as today's PL:</p>
      <ul class="small calc-list">
        <li><b>Fire potential:</b> the outlook from that day to Day 7 (Day 1 uses Days 1–7, Day 2 uses Days 2–7 … Day 7 uses Day 7 only), so Day 1 is today's PL.</li>
        <li><b>Fire danger:</b> the FEMS forecast ERC/BI for that day for the same 40 stations, worked out like the observed values; the latest observed values if FEMS has none.</li>
        <li><b>Fire workload:</b> today's fires and IMTs held steady (they can't be forecast); crew availability too.</li>
        <li>Every forecast is archived and checked against the official PL (Season Review → Forecast vs actual PL).</li>
      </ul>
      ${fcd.length ? "" : `<p class="small muted">No forecast yet: it needs this morning's 7-Day.</p>`}<p class="calc-result"${fcd.length ? "" : " hidden"}>${fcd.map((d) => `Day ${d.outlookDay} ${fmtDate(d.date).replace(/, \d{4}$/, "")}: PL${d.pl}`).join(" · ")}</p>`);
    // 7. The official PL, the reasons, the criteria version
    const cv = state.criteria || calc.criteriaVersion();
    const s7 = section("6 · Official PL, reasons and criteria version", `
      <ul class="small calc-list">
        <li><b>Official SW PL:</b> read every update from NICC (nifc.gov/nicc, the Geographic Area table), or the SWCC page if NICC can't be read. An official PL typed into <code>decisions/pl_reasons.csv</code> for today wins. When NICC's table is empty (off season), the last official PL carries forward. ${state.actualPl && state.actualPl.pl ? `Today: PL${state.actualPl.pl} (${esc(state.actualPl.source)}).` : ""}</li>
        <li><b>When it differs from this tool</b>, the day is listed on the Data Health tab with a link to add the reason in <code>decisions/pl_reasons.csv</code>. The reasons show on Data Health, the History calendar and Season Review.</li>
        <li><b>Criteria version:</b> every update records the label in <code>js/config.js</code> (now "${esc(cv.label || "")}") and a fingerprint of every setting that can change the PL (${esc(cv.fingerprint || "")}), including the breakpoints. A change without a new label is flagged on Data Health.</li>
        <li><b>Data checks:</b> the Data Health tab lists anything that isn't working: failed or missed updates, late 7-Day or ERC/BI, stations not reporting, fires counted by size, crews/IMTs not pulled (sheet dates only flagged April–September), and archive fill-in progress.</li>
      </ul>`);
    // 8. How to
    const repo = (C.health || {}).repo || "SWCCFireWx/sw-pl-tool-new";
    const s8 = section("7 · How to", `
      <ul class="small calc-list">
        <li><b>Update the data now:</b> on GitHub, Actions → Update PL data → Run workflow. (It also runs by itself at 8 AM and 9 PM Mountain.)</li>
        <li><b>Re-pull past days</b> (ERC/BI and weather): Run workflow with a date in <i>backfill_from</i>. The archive also fills itself in back to Jan 1, 2026, a month of weather per update.</li>
        <li><b>Change the ERC/BI breakpoints:</b> edit <a href="https://github.com/${repo}/edit/main/data/erc_bi_breakpoints.csv" target="_blank" rel="noopener">data/erc_bi_breakpoints.csv</a>, or upload the NFDRSy workbook with its updated BREAK POINTS tabs to <code>uploads</code>.</li>
        <li><b>Record why the official PL differed:</b> add a line to <a href="https://github.com/${repo}/edit/main/decisions/pl_reasons.csv" target="_blank" rel="noopener">decisions/pl_reasons.csv</a> (date, official PL, tool PL, reason, initials).</li>
        <li><b>Change weights or thresholds:</b> try them first in Season Review → Try different criteria, then edit <code>js/config.js</code> and change <code>criteriaVersion.label</code>.</li>
        <li><b>Count SWA Type 2IA crews in the PL:</b> set <code>crewAvailability.includeT2IA</code> to true in <code>js/config.js</code>; the Crews page switch only changes your own view.</li>
        <li><b>Download a crew's, team's or station's history:</b> Model &amp; Data (crews: SWA Type 1 IHC, OOA Type 1 IHC, SWA Type 2IA; teams: CIMTs, Type 3) and History &amp; Data (ERC/BI, RAWS and ASOS/AWOS stations) build Excel workbooks with one tab per crew, team or station, listed by day.</li>
        <li><b>Change the chart dates:</b> History &amp; Data → Start date / End date above the chart (the last 4 months to start).</li>
        <li><b>Look up any past day</b> (weather, ERC/BI, fires, PL, crews, IMTs): History &amp; Data → Look up a day.</li>
        <li><b>Try a different Fire Activity:</b> anyone can change the counts or pick a rating on the Fire Activity / Complexity tab, with no account. It changes the PL in that browser only; a bar at the top shows the published PL next to theirs, with <i>Clear my changes</i>, and it ends at the next scheduled update. Add <code>?edit</code> to the address to unlock every tab, also in that browser only.</li>
        <li><b>Who can change the data:</b> GitHub → Settings → Collaborators; only people with Write access can make changes.</li>
        <li><b>Something looks wrong:</b> check the Data Health tab, then the update's log on GitHub (Actions → Update PL data → the run).</li>
      </ul>`);
    return s1 + s2 + s3 + s5 + s6 + s7 + s8;
  };

  /* ================= EVENTS ================= */
  function stamp(key) {
    const map = { fire: "fire.updated", imts: "imtsUpdated", crews: "crewsUpdated", ooaCrews: "crewsUpdated" };
    if (map[key]) setPath(map[key], nowLocal());
    const f = $(`[data-path="${map[key]}"]`); if (f) f.value = map[key].split(".").reduce((o, k) => o[k], state);
  }
  /* EVENTS: one handler for every input on the page. Inputs with data-path write straight into `state`. */
  function onInput(e) {
    const el = e.target;
    if (el.id === "import-file" && e.type === "change") return importFile(el);
    if (el.id === "erc-file" && e.type === "change") { const f = el.files && el.files[0]; el.value = ""; return importErcFile(f); }
    if (el.id && /^rv-(range|from|to|method)$/.test(el.id)) { if (e.type === "change") onReviewInput(el); return; }
    if (el.id && el.id.startsWith("rv-")) return; // trial inputs: applied with the button
    if (el.id === "hist-from" || el.id === "hist-to") { if (e.type !== "change" || !el.value) return; hist[el.id === "hist-from" ? "from" : "to"] = el.value; if (hist.from && hist.to && hist.from > hist.to) [hist.from, hist.to] = [hist.to, hist.from]; redrawHistChart(); return; }
    if (el.id === "cal-date") { if (e.type !== "change" || !el.value) return; cal.date = el.value; const b = $('[data-act="cal-dl"]'); if (b) b.disabled = false; showDay(cal.date); return; }
    if (el.id === "t2ia-toggle") { if (e.type !== "change") return; state.includeT2IA = el.checked; if (EDIT) save(); renderView(); return; }
    if (el.id === "hist-group") { archive.groupBy = el.value; const s = $("#summary"); if (s) s.innerHTML = SUMMARY.history(); return; }
    if (el.dataset.path) {
      if (el.type === "radio" && !el.checked) return;
      let v = el.value;
      if (el.dataset.num !== undefined) v = v === "" ? "" : parseFloat(v);
      const prevPreset = state.preset;
      // trying other weights (?edit only): start from the year-round weights, then change the one typed in
      if (el.dataset.path.startsWith("weights.") && state.preset !== "custom") { state.weights = calc.weightsFor(state); state.preset = "custom"; }
      setPath(el.dataset.path, v);
      if (el.dataset.path.startsWith("fire.") && el.dataset.path !== "fire.updated") {
        stamp("fire");
        if (/\(auto\)/.test(state.fire.source || "")) state.fire.source = state.fire.source.replace("(auto)", "(changed by hand)");
      }
      if (el.dataset.path === "preset" && v === "custom" && prevPreset !== "custom") state.weights = calc.weightsFor({ preset: prevPreset });
      save();
      if (el.dataset.rerender !== undefined && e.type === "change") return renderView();
      return refresh();
    }
    if (el.dataset.list && el.dataset.field) {
      const row = state[el.dataset.list][+el.dataset.idx];
      row[el.dataset.field] = el.value;
      if (el.dataset.field === "status") {
        el.dataset.g = statusGroup(el.dataset.list === "imts" ? C.imtStatuses : C.crewStatuses, el.value);
        if (el.value === "P") { const loc = $(`#${el.dataset.list}-${el.dataset.idx}-loc`); if (loc) loc.placeholder = "SWCC?"; }
      }
      stamp(el.dataset.list);
      markEdited(el.dataset.list === "imts" ? "imts" : "crews");
      save(); return refresh();
    }
    if (el.dataset.erc) {
      state.danger.rows[el.dataset.erc] = state.danger.rows[el.dataset.erc] || {};
      state.danger.rows[el.dataset.erc][el.dataset.field] = el.value === "" ? "" : parseFloat(el.value);
      if (el.dataset.bin !== undefined) el.dataset.bin = binOf(el.value);
      markEdited("danger");
      save(); return refresh();
    }
  }
  function markEdited(kind) {
    const o = kind === "outlook" ? state.outlook : kind === "danger" ? state.danger
      : kind === "imts" ? (state.imtsSource = state.imtsSource || {}) : (state.crewsSource = state.crewsSource || {});
    if (/\(auto\)/.test(o.source || "")) o.source = o.source.replace("(auto)", "(edited by hand)");
    else if (/^(Uploaded file|Pasted rows)/.test(o.source || "") && !/edited/.test(o.source)) o.source += " (edited by hand)";
    else if (!o.source) o.source = "Manual entry";
  }
  function setCell(btn, v) {
    const vals = state.outlook.values[btn.dataset.psa] = state.outlook.values[btn.dataset.psa] || [1, 1, 1, 1, 1, 1, 1];
    vals[+btn.dataset.day] = v;
    markEdited("outlook");
    btn.dataset.v = v; btn.textContent = v;
    btn.setAttribute("aria-label", `${btn.dataset.psa} day ${+btn.dataset.day + 1}: level ${v}`);
    save(); refresh();
  }
  function onKey(e) {
    const btn = e.target.closest && e.target.closest(".sf-cell");
    if (btn && /^[1-4]$/.test(e.key)) { e.preventDefault(); setCell(btn, +e.key); }
  }
  /* EVENTS: one handler for every button; the button's data-act="…" says what to do. */
  function onClick(e) {
    const cell = e.target.closest(".sf-cell");
    if (cell) return setCell(cell, (+cell.dataset.v % 4) + 1);
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    const A = {
      "weights-reset": () => { state.preset = C.defaultPreset; delete state.weights; save(); renderView(); },
      "fire-auto": () => { delete state.fire.override; stamp("fire"); save(); renderView(); },
      "mine-clear": () => clearMine(),
      "book": () => downloadBook(b.dataset.book, b),
      "hist-4mo": () => { hist.from = ""; hist.to = ""; redrawHistChart(); },
      "hist-all": () => { const days = joinedDays(); hist.from = days.length ? days[0].date : ""; hist.to = days.length ? days[days.length - 1].date : ""; redrawHistChart(); },
      "copy-brief": () => copyText(briefText(), $("#f-brief")),
      "cal-dl": () => cal.date && downloadDay(cal.date),
      "all-runs": () => { archive.allRuns = !archive.allRuns; const sm = $("#summary"); if (sm) sm.innerHTML = SUMMARY.history(); },
      "rv-apply": () => { rv.trial = readTrial(); rerenderReview(); toast("Trial criteria applied to every archived run"); },
      "rv-clear": () => { rv.trial = null; rerenderReview(); },
      "rv-xlsx": exportReview,
      "rv-copy": () => copyText(trialSnippet(), $("#rv-snippet")),
      "print": printBriefing,
      "xlsx": exportXlsx,
      "email": emailDraft,
      "add-imt": () => { state.imts.push({ mob: "SW", type: "CIMT", zone: "", ic: "", home: "", status: "AN", incident: "", dateComm: "", remarks: "" }); save(); renderView(); },
      "add-crew": () => { state[b.dataset.list].push({ name: "", type: "CRW1", state: "", disp: "", unit: "", dayOff: "", status: "A", location: "", incident: "", dateCom: "", remarks: "" }); stamp(b.dataset.list); save(); renderView(); },
      "del-row": () => { state[b.dataset.list].splice(+b.dataset.idx, 1); stamp(b.dataset.list); save(); renderView(); },
      "bulk-ask": () => { const s = $("#bulk-status").value; $("#bulk-confirm").innerHTML = `<div class="confirm">Set all ${state.crews.length} SWA crews to <b>${esc(s)}</b>? <button class="btn danger" data-act="bulk-do" data-s="${esc(s)}">Set all</button><button class="btn" data-act="cancel">Cancel</button></div>`; },
      "bulk-do": () => { state.crews.forEach((c) => (c.status = b.dataset.s)); stamp("crews"); save(); renderView(); toast(`All SWA crews set to ${b.dataset.s}`); },
      "cancel": () => { b.closest(".confirm").remove(); },
      "pull-outlook": () => pullOutlook(false),
      "paste-7day": () => pasteSevenDay($("#paste-7day").value),
      "paste-nfdrs": () => pasteNfdrs($("#paste-nfdrs").value),
      "export": exportFile,
      "copy-json": () => copyText(JSON.stringify(state, null, 1)),
      "reset-ask": () => { $("#reset-confirm").innerHTML = `<div class="confirm">This replaces everything you've entered in this browser. <button class="btn danger" data-act="reset-do">Discard and reload</button><button class="btn" data-act="cancel">Cancel</button></div>`; },
      "reset-do": () => { try { localStorage.removeItem(STORE_KEY); } catch (err) { /* ignore */ } state = normalize(clone(published)); source = "published"; renderView(); toast("Published data loaded"); },
    };
    if (A[act]) { e.preventDefault(); A[act](); }
  }

  /* ---------- import / export ---------- */
  function copyText(text, fallbackEl) {
    const done = () => toast("Copied");
    const fail = () => { if (fallbackEl) { fallbackEl.focus(); fallbackEl.select(); toast("Press Ctrl+C to copy"); } else toast("Copy failed"); };
    try { navigator.clipboard.writeText(text).then(done, fail); } catch (e) { fail(); }
  }
  function exportFile() {
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `swa-pl-${(state.meta.asOf || nowLocal()).slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("Data file downloaded");
  }
  function importFile(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const s = JSON.parse(rd.result);
        if (!s || typeof s !== "object" || !s.outlook) throw new Error("bad");
        state = normalize(s); save(); renderView(); toast(`Loaded ${file.name}`);
      } catch (err) { toast("That file isn't a PL data file"); }
    };
    rd.readAsText(file);
  }
  const splitRow = (line) => line.split(/\t|,|\s{2,}|\s(?=\S)/).map((s) => s.trim()).filter(Boolean);
  function toIsoDate(tok) {
    const d = parseDate(tok);
    return d ? isoDay(d) : null;
  }
  function pasteSevenDay(text) {
    const ids = Object.fromEntries(C.psas.map((p) => [normId(p.id), p.id]));
    let n = 0, date = null;
    for (const line of text.split(/\r?\n/)) {
      const t = splitRow(line);
      if (!t.length || !ids[normId(t[0])]) continue;
      const rest = t.slice(1);
      if (rest.length && toIsoDate(rest[0]) && /[-/]/.test(rest[0])) { date = date || toIsoDate(rest[0]); rest.shift(); }
      const nums = rest.map(Number).filter((v) => Number.isFinite(v));
      const days = nums.length >= 8 ? nums.slice(1, 8) : nums.slice(0, 7);
      if (days.length < 7) continue;
      state.outlook.values[ids[normId(t[0])]] = days.map((v) => Math.max(1, Math.min(4, Math.round(v))));
      n++;
    }
    if (!n) return toast("No PSA rows found. Check the format.");
    if (date) { state.outlook.startDate = date; state.outlook.updated = date; }
    Object.assign(state.outlook, { source: "Pasted 7-Day rows", fetchedAt: "", missing: [] });
    save(); renderView(); toast(`Imported ${n} PSA rows`);
  }


  init();
})();
