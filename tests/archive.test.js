// Run with: node tests/archive.test.js
// Fire starts (WFIGS), RAWS (FEMS weatherObs) and the daily archive, against simulated service responses.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const C = require("../js/config.js");
C.autoData.asos = { ...C.autoData.asos, pauseMs: 0, retryWaitMs: 1 }; // no real waiting in tests
const calc = require("../js/calc.js")(C);
const { makeFireStarts, localMidnightUtc } = require("../scripts/lib/firestarts.cjs");
const { makeRaws } = require("../scripts/lib/raws.cjs");
const A = require("../scripts/lib/archive.cjs");

const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
// Two square "PSAs": SW-01 covers lon -114..-112, SW-08 covers lon -109..-108 (lat 33..36)
const square = (x0, x1) => [[[x0, 33], [x1, 33], [x1, 36], [x0, 36], [x0, 33]]];
const polys = { "SW-01": square(-114, -112), "SW-08": square(-109, -108) };
const t = (iso, hh) => localMidnightUtc(iso, "America/Denver") + hh * 36e5;
const fire = (id, cause, ms, x, y, acres, state = "US-AZ") => ({ attributes: { UniqueFireIdentifier: id, IncidentName: id, FireCause: cause,
  FireDiscoveryDateTime: ms, IncidentSize: acres, POOState: state, POODispatchCenterID: "AZFDC", IncidentTypeCategory: "WF" }, geometry: { x, y } });

async function wfigs(url) {
  if (/FeatureServer\/0\?f=json/.test(url)) return ok({ fields: ["UniqueFireIdentifier", "IncidentName", "FireCause", "FireCauseGeneral", "FireDiscoveryDateTime",
    "IncidentSize", "POOState", "POODispatchCenterID", "IncidentTypeCategory"].map((name) => ({ name })) });
  if (/outlooks_forecast\/MapServer\/0\/query/.test(url)) return ok({ features: Object.entries(polys).map(([k, rings]) => ({ attributes: { nat_code: k.replace("-", "") }, geometry: { rings } })) });
  if (/FeatureServer\/0\/query/.test(url)) {
    const where = decodeURIComponent(url.split("where=")[1].split("&")[0].replace(/\+/g, " "));
    assert.ok(/FireDiscoveryDateTime >= TIMESTAMP/.test(where) && /POOState IN/.test(where) && /IncidentTypeCategory IN \('WF'\)/.test(where));
    return ok({ features: [
      fire("L1", "Natural", t("2026-11-08", 14), -113, 34, 0.1),
      fire("L2", "Natural", t("2026-11-08", 16), -108.5, 34, 2.5),
      fire("H1", "Human", t("2026-11-08", 10), -113, 35, 12),
      fire("U1", "Undetermined", t("2026-11-08", 23.9), -112.5, 34, 0.5),
      fire("OUT", "Human", t("2026-11-08", 12), -100, 34, 1, "US-TX"),   // outside the SW PSAs
      fire("D2", "Human", t("2026-11-07", 9), -113, 34, 1),
    ] });
  }
  throw new Error("unexpected " + url);
}

// FEMS weatherObs: hourly RAWS rows; Key RAWS layer: which station is in which PSA
const hour = (id, h, T, RH, ws, gust, pcp, extra = {}) => ({ station_id: id, station_name: `Stn ${id}`, observation_type: "O",
  observation_time: new Date(t("2026-11-08", h)).toISOString(), temperature: T, relative_humidity: RH, wind_speed: ws, peak_gust_speed: gust, hourly_precip: pcp, ...extra });
// IEM ASOS/AWOS: station list per state network and METARs (UTC). Kingman-style site in SW-01, one outside.
const asosCalls = [];
function iem(url) {
  asosCalls.push(url);
  const net = (url.match(/network\/(\w+)\.json/) || [])[1];
  if (net) return ok({ data: net === "AZ_ASOS" ? [{ id: "IGM", name: "Kingman", latitude: 34.5, longitude: -113.5, online: true, archive_end: null },
    { id: "OLD", name: "Closed", latitude: 34.6, longitude: -113.5, online: true, archive_end: "2010-01-01" },
    { id: "TUS", name: "Tucson", latitude: 32.1, longitude: -110.9, online: true }] : [] });
  // 1 PM MST = 20 UTC; 23 kt wind gust 41 kt (47 mph) with a 45 kt peak wind (52 mph) in a special
  return ok(["station,valid,tmpf,relh,sknt,gust,p01i,peak_wind_gust",
    "IGM,2026-11-08 19:56,72.0,15.2,10,,0.00,", "IGM,2026-11-08 20:20,73.0,14.0,20,41,,45", "IGM,2026-11-08 20:56,74.0,12.5,23,41,0.02,",
    "IGM,2026-11-09 08:56,50.0,40.0,5,,0.00,"].join("\n")); // next local day: left out
}
async function fems(url, opts) {
  if (/mesonet\.agron\.iastate\.edu/.test(url)) return iem(url);
  if (/outlooks_forecast\/MapServer\/0\/query/.test(url)) return ok({ features: Object.entries(polys).map(([k, rings]) => ({ attributes: { nat_code: k.replace("-", "") }, geometry: { rings } })) });
  const q = JSON.parse(opts.body).query;
  if (/stationMetaData/.test(q)) {
    assert.ok(/networkName: "RAWS"/.test(q));
    const st = q.match(/stateId: "(\w+)"/)[1];
    const meta = { AZ: [{ station_id: 20207, station_name: "Hualapai", latitude: 34, longitude: -113 }, { station_id: 20212, station_name: "Truxton", latitude: 35, longitude: -112.5 },
      { station_id: 21999, station_name: "Outside", latitude: 34, longitude: -110.5 }],
      NM: [{ station_id: 29999, station_name: "Quiet", latitude: 34, longitude: -108.5 }, { station_id: 20207, station_name: "dup", latitude: 34, longitude: -113 }] }[st] || [];
    return ok({ data: { stationMetaData: { _metadata: { page_count: 1 }, data: meta } } });
  }
  if (/nfdrsObs/.test(q)) {
    assert.ok(/fuelModels: "Y", nfdrType: "O", startDateRange: "2026-11-08", endDateRange: "2026-11-09"/.test(q), q.slice(0, 200));
    assert.ok(!/station_name/.test(q), "nfdrsObs has no station_name field");
    const nf = (id, lst, erc, bi) => ({ station_id: id, observation_time_lst: lst, nfdr_type: "O", fuel_model: "Y", energy_release_component: erc, burning_index: bi });
    return ok({ data: { nfdrsObs: { _metadata: { page_count: 1 }, data: [
      nf(20207, "2026-11-08T12:00:00-07:00", 30, 20), nf(20207, "2026-11-08T13:00:00-07:00", 32, 22), nf(20207, "2026-11-08T16:00:00-07:00", 35, 30),
      nf(20212, "2026-11-08T14:00:00-07:00", 40, 26), nf(20212, "2026-11-09T13:00:00-07:00", 99, 99), nf(20211, "2026-11-08T13:00:00-07:00", 50, 40) ] } } });
  }
  assert.ok(/weatherObs\(startDateTimeRange: "2026-11-08T07:00:00Z", endDateTimeRange: "2026-11-09T06:59:59Z"/.test(q), q.slice(0, 160));
  assert.ok(/per_page: 1000/.test(q) && /stationIds: "20207,20212,29999"/.test(q), q.slice(0, 220));
  return ok({ data: { weatherObs: { _metadata: { page_count: 1 }, data: [
    hour(20207, 13, 75, 11, 12, 31, 0), hour(20207, 15, 71, 14, 10, 20, 0.12), hour(20207, 16, 99, 2, 50, 70, 0, { t_flag: 2, rh_flag: 2, gs_flag: 2, ws_flag: 2 }),
    hour(20212, 14, 81, 9, 22, null, 0), hour(20212, 15, 80, 12, 15, null, 0),
    { ...hour(20212, 10, 90, 5, 5, 5, 0), observation_type: "F" } ] } } });
}

let state0 = {};
(async () => {
  const FS = makeFireStarts(C, wfigs);
  const f = await FS.fetchStarts({ from: "2026-11-07", to: "2026-11-08" });
  assert.strictEqual(f.placedByPsa, true);
  assert.deepStrictEqual(f.fires.map((x) => `${x.id}:${x.cause}:${x.psa}:${x.date}`),
    ["D2:human:SW-01:2026-11-07", "H1:human:SW-01:2026-11-08", "L1:lightning:SW-01:2026-11-08", "L2:lightning:SW-08:2026-11-08", "U1:unknown:SW-01:2026-11-08"]);
  assert.deepStrictEqual(f.daily["2026-11-08"], { total: 4, lightning: 2, human: 1, unknown: 1, acres: 15.1,
    byPsa: { "SW-01": { total: 3, lightning: 1, human: 1, unknown: 1 }, "SW-08": { total: 1, lightning: 1, human: 0, unknown: 0 } } });
  assert.strictEqual(f.daily["2026-11-07"].total, 1);
  console.log("ok - fire starts: by local day, cause (Natural→lightning, Undetermined→unknown) and PSA; out-of-area fire dropped");

  // Fire Activity from active incidents
  const inc = (name, cx, org, x, y, extra = {}) => ({ attributes: { IncidentName: name, IncidentComplexityLevel: cx, IncidentManagementOrganization: org, IncidentSize: 1200,
    PercentContained: 20, FireDiscoveryDateTime: t("2026-11-10", 13), POOState: "US-AZ", IncidentTypeCategory: "WF", FireCause: "Human", ...extra }, geometry: { x, y } });
  const activeMock = async (url) => {
    if (/\?f=json$/.test(url)) return ok({ fields: ["IncidentName", "IncidentComplexityLevel", "IncidentManagementOrganization", "IncidentSize", "PercentContained", "ContainmentDateTime",
      "FireOutDateTime", "IsCpxChild", "FireDiscoveryDateTime", "FireCause", "POOState", "IncidentTypeCategory", "PrimaryFuelModel"].map((name) => ({ name })) });
    assert.ok(/WFIGS_Incident_Locations_Current/.test(url) && /FireOutDateTime\+IS\+NULL|FireOutDateTime IS NULL/.test(decodeURIComponent(url)), url.slice(0, 200));
    return ok({ features: [
      inc("Big Complex", "", "Complex Incident Management Team", -113, 34),
      inc("Child Fire", "Type 3 Incident", "", -113, 34.1, { IsCpxChild: 1 }),         // counted under its complex
      inc("Rim Fire", "Type 3 Incident", "", -112.8, 35), inc("Gila T3", "Type 3 Incident", "", -108.5, 34),
      inc("Done Fire", "Type 3 Incident", "", -113, 35, { ContainmentDateTime: t("2026-11-12", 9), PercentContained: 100 }), // contained: not counted
      inc("Texas Fire", "Type 2 Incident", "", -100, 33), // outside the SW PSAs
      inc("Small One", "Type 4 Incident", "", -113, 34.5, { IncidentSize: 40 }),
      // large-fire backup by acres: blank complexity at 450 ac (grass line 300) → T3; Type 4 in timber at 150 ac (timber line 100) → T3;
      // Type 4 in grass at 150 ac → stays Type 4
      inc("Blank Fire", "", "", -112.9, 34.6, { IncidentSize: 450, PrimaryFuelModel: "Short Grass" }),
      inc("Pine Fire", "Type 4 Incident", "", -108.6, 34.1, { IncidentSize: 150, PrimaryFuelModel: "Timber (Litter and Understory)" }),
      inc("Grass Fire", "Type 4 Incident", "", -108.7, 34.2, { IncidentSize: 150, PrimaryFuelModel: "Grass" }) ] });
  };
  const act = await makeFireStarts(C, activeMock).fetchActiveIncidents({ polygons: polys });
  assert.deepStrictEqual([act.complex, act.t3, act.activeTotal], [1, 4, 7]);
  assert.deepStrictEqual(act.byAcres.map((i) => `${i.name}:${i.acres}≥${i.largeAt}`).sort(), ["Blank Fire:450≥300", "Pine Fire:150≥100"]);
  assert.strictEqual(act.noComplexity, 1);
  const noBackup = await makeFireStarts({ ...C, autoData: { ...C.autoData, fireActivity: { ...C.autoData.fireActivity, largeFireByAcres: false } } }, activeMock).fetchActiveIncidents({ polygons: polys });
  assert.deepStrictEqual([noBackup.complex, noBackup.t3], [1, 2]);
  assert.deepStrictEqual(noBackup.incidents.map((i) => `${i.name}:T${i.type}:${i.psa}`), ["Big Complex:T2:SW-01", "Rim Fire:T3:SW-01", "Gila T3:T3:SW-08"]);
  assert.strictEqual(calc.fireActivity({ complex: noBackup.complex, t3: noBackup.t3 }).suggested, "Low");
  console.log("ok - Fire Activity: active T3+ incidents in SW PSAs (complex child, contained and out-of-area fires excluded); fires with no complexity or still Type 4 count as T3 at NWCG large-fire size (100 ac timber, 300 ac other)");

  const RW = makeRaws(C, fems);
  const w = await RW.fetchRaws({ date: "2026-11-08" });
  assert.deepStrictEqual(w.byPsa["SW-01"], { stations: 3, stationsListed: 3, rawsStations: 2, asosStations: 1, avgMaxTemp: 76.7, avgMinRh: 11, lowestRh: 9, maxGust: 52, avgPrecip: 0.05, wettingRain: 1, readingsDropped: 4, windEvent: false, windyStations: 1 });
  const igm = w.stations.find((x) => x.network === "ASOS/AWOS");
  assert.deepStrictEqual([igm.name, igm.maxTemp, igm.minRh, igm.maxGust, igm.precip, igm.hours], ["Kingman (IGM)", 74, 13, 52, 0.02, 2]);
  const q = new URL(asosCalls.find((u) => /asos\.py/.test(u))).searchParams;
  assert.deepStrictEqual([q.getAll("station"), q.get("tz"), q.get("format"), q.get("year1") + "-" + q.get("month1") + "-" + q.get("day1") + " " + q.get("hour1"), q.get("day2") + " " + q.get("hour2")],
    [["IGM"], "Etc/UTC", "onlycomma", "2026-11-8 7", "9 8"]);
  const noAsos = await makeRaws(C, async (u, o) => (/mesonet/.test(u) ? { ok: false, status: 503 } : fems(u, o))).fetchRaws({ date: "2026-11-08" });
  assert.ok(noAsos.byPsa["SW-01"].rawsStations === 2 && /503/.test(noAsos.asosError), "ASOS failing doesn't stop the RAWS");
  // IEM says "too many requests" twice, then answers: the pull waits and gets the data
  let busy = 0;
  const retried = await makeRaws(C, async (u, o) => (/mesonet/.test(u) && /asos\.py/.test(u) && busy++ < 2 ? { ok: false, status: 429, headers: { get: () => null } } : fems(u, o))).fetchRaws({ date: "2026-11-08" });
  assert.strictEqual(retried.byPsa["SW-01"].asosStations, 1, "429 then success");
  assert.strictEqual(busy, 3);
  console.log("ok - ASOS/AWOS (IEM): stations placed in PSAs, closed/out-of-area left out; METARs → hourly (knots → mph, gust = max gust/peak wind); summarized with the RAWS; an IEM outage leaves the RAWS running");
  assert.strictEqual(w.byPsa["SW-02"].stations, 0);
  assert.strictEqual(w.byPsa["SW-08"].stationsListed, 1); // NM station placed by location; the out-of-area AZ station dropped
  const nfd = await RW.fetchNfdr({ date: "2026-11-08" });
  assert.deepStrictEqual(nfd.byPsa["SW-01"], { stations: 2, stationsListed: 3, erc: 36, bi: 24, ercMax: 37.5, biMax: 28 });
  assert.deepStrictEqual(nfd.stations.filter((x) => x.psa === "Other" && x.erc !== "").map((x) => `${x.name}:${x.erc}`), ["Bright Angel:50"]);
  const nq = []; await makeRaws(C, async (u, o) => { nq.push(JSON.parse(o.body).query); return fems(u, o); }).fetchNfdr({ date: "2026-11-08" });
  assert.ok(/stationIds: "20207,20212,20213,20115/.test(nq[0]), "ERC/BI uses the SWCC station list");
  console.log("ok - FEMS ERC/BI fuel model Y: SWCC station list only; 13:00 reading per station, daily max, averaged per PSA; 'Other' stations kept separately");
  state0.femsNfdr = nfd;
  const { checkStationDay, checkNeighbours } = require("../scripts/lib/wxcheck.cjs");
  const hr = (h, T, RH, ws, gust, pcp = 0) => ({ observation_time: `2026-11-08T${String(h).padStart(2, "0")}:00:00Z`, observation_time_lst: `2026-11-08T${String(h).padStart(2, "0")}:00`, temperature: T, relative_humidity: RH, wind_speed: ws, peak_gust_speed: gust, hourly_precip: pcp });
  // SW11-style bad gust: 117 mph with 10 mph sustained wind
  let d = checkStationDay([hr(12, 60, 30, 8, 18), hr(13, 62, 28, 10, 117), hr(14, 63, 27, 9, 20)]);
  assert.strictEqual(d.maxGust, 20);
  assert.ok(d.issues.some((i) => i.field === "gust" && i.value === 117), "117 mph gust removed");
  // gust far above sustained wind but within limits (95 with 12 mph wind)
  d = checkStationDay([hr(12, 60, 30, 12, 95), hr(13, 61, 29, 11, 22)]);
  assert.strictEqual(d.maxGust, 22);
  // temperature spike and 0 % RH
  d = checkStationDay([hr(11, 60, 30, 5, 10), hr(12, 95, 0, 6, 12), hr(13, 61, 28, 5, 11)]);
  assert.deepStrictEqual([d.maxTemp, d.minRh], [61, 28]);
  assert.ok(d.issues.some((i) => /spike/.test(i.reason)) && d.issues.some((i) => i.field === "RH" && /outside/.test(i.reason)));
  // stuck RH sensor (same value 14 hours)
  d = checkStationDay(Array.from({ length: 14 }, (_, i) => hr(i, 50 + i, 47, 5, 10)));
  assert.ok(Number.isNaN(d.minRh) && d.issues.some((i) => /stuck/.test(i.reason)));
  // neighbour check: one station's gust 60 mph above the others; isolated heavy rain only flagged
  const days = checkNeighbours([{ id: 1, maxTemp: 70, minRh: 15, maxGust: 25, precip: 0, issues: [] }, { id: 2, maxTemp: 72, minRh: 14, maxGust: 28, precip: 0, issues: [] },
    { id: 3, maxTemp: 71, minRh: 16, maxGust: 88, precip: 1.4, issues: [] }]);
  assert.ok(Number.isNaN(days[2].maxGust) && days[2].precip === 1.4);
  assert.deepStrictEqual(days[2].issues.map((i) => i.action), ["dropped", "kept, check"]);
  // ---- wind events are kept ----
  const named = (d, id) => Object.assign(d, { id, name: `S${id}` });
  // thunderstorm outflow: 62 mph gust with 8 mph average wind, temperature drops 12 °F → kept
  d = checkStationDay([hr(14, 88, 12, 7, 15), hr(15, 76, 30, 8, 62), hr(16, 75, 32, 6, 14)]);
  assert.strictEqual(d.maxGust, 62);
  assert.ok(d.issues.some((i) => i.action === "kept – wind event" && /temperature fell/.test(i.reason)));
  // over 75 mph the station's own sustained wind no longer backs it up (same sensor): it needs another station
  assert.strictEqual(checkStationDay([hr(12, 60, 10, 30, 35), hr(13, 60, 10, 35, 85), hr(14, 60, 10, 30, 36)]).maxGust, 36);
  // Dec 13, 2026: Humbug Creek 82 mph with its own 60 mph sustained wind, nothing nearby over 53 → removed
  const hc = named(checkStationDay([hr(13, 41, 13, 40, 50), hr(14, 41, 13, 60, 82), hr(15, 41, 13, 40, 52)]), 1);
  checkNeighbours([hc, named(checkStationDay([hr(14, 50, 20, 30, 53)]), 2), named(checkStationDay([hr(14, 55, 18, 15, 38)]), 3)]);
  assert.ok(hc.maxGust < 75 && hc.issues.some((i) => i.value === 82 && i.action === "dropped"), JSON.stringify(hc.issues));
  // …but kept when another station gusted 80% of it within 2 hours
  const hc2 = named(checkStationDay([hr(13, 41, 13, 40, 50), hr(14, 41, 13, 60, 82), hr(15, 41, 13, 40, 52)]), 1);
  checkNeighbours([hc2, named(checkStationDay([hr(14, 50, 20, 40, 70)]), 2)]);
  assert.strictEqual(hc2.maxGust, 82);
  // repeat offender (bad gust removed in the last 30 days): its own sustained wind can't back up a 62 either
  const rep = (flag) => { const a = named(checkStationDay([hr(13, 50, 20, 10, 20), hr(14, 50, 20, 30, 62), hr(15, 50, 20, 10, 20)], { repeatBadGust: flag }), 1);
    checkNeighbours([a, named(checkStationDay([hr(14, 50, 20, 10, 22)]), 2), named(checkStationDay([hr(14, 50, 20, 10, 24)]), 3)]); return a.maxGust; };
  assert.deepStrictEqual([rep(false), rep(true)], [62, 20]);
  // over 90 mph the station can't back itself up: needs another station gusting half of it
  const x1 = named(checkStationDay([hr(12, 60, 10, 30, 35), hr(13, 60, 10, 38, 96), hr(14, 60, 10, 30, 36)]), 1);
  const x2 = named(checkStationDay([hr(12, 60, 10, 20, 30), hr(13, 60, 10, 25, 30)]), 2);
  checkNeighbours([x1, x2]);
  assert.strictEqual(x1.maxGust, 36);
  const y1 = named(checkStationDay([hr(12, 60, 10, 30, 35), hr(13, 60, 10, 38, 96), hr(14, 60, 10, 30, 36)]), 1);
  const y2 = named(checkStationDay([hr(12, 60, 10, 30, 41), hr(14, 60, 10, 32, 74)]), 2);
  checkNeighbours([y1, y2]);
  assert.strictEqual(y1.maxGust, 96); // backed up by 74 mph (≥ 75% of 96)
  // Dec 2, 2026: Hopkins 102 mph "backed up" by 60 at Fort Huachuca, Humbug Creek 80 by 62 at Moss Basin → now removed
  const hop = named(checkStationDay([hr(11, 46, 100, 20, 40), hr(12, 46, 100, 22, 102), hr(13, 46, 100, 20, 42)]), 1);
  const fhu = named(checkStationDay([hr(11, 58, 50, 25, 45), hr(12, 58, 50, 30, 60), hr(13, 58, 50, 25, 48)]), 2);
  checkNeighbours([hop, fhu, named(checkStationDay([hr(12, 51, 53, 20, 55)]), 3)]);
  assert.ok(hop.maxGust < 60 && hop.issues.some((i) => i.value === 102 && i.action === "dropped"), JSON.stringify(hop.issues));
  const hum = named(checkStationDay([hr(7, 45, 100, 12, 30), hr(8, 45, 100, 14, 80), hr(9, 45, 100, 12, 32)]), 1);
  const moss = named(checkStationDay([hr(7, 43, 91, 20, 50), hr(8, 43, 91, 25, 62), hr(9, 43, 91, 22, 55)]), 2);
  checkNeighbours([hum, moss]);
  assert.ok(hum.maxGust < 62 && hum.issues.some((i) => i.value === 80 && i.action === "dropped"), JSON.stringify(hum.issues));
  // …while an 80 next to a 66 (≥ 80%) is still a wind event
  const k1 = named(checkStationDay([hr(7, 45, 30, 12, 30), hr(8, 45, 30, 14, 80), hr(9, 45, 30, 12, 32)]), 1);
  checkNeighbours([k1, named(checkStationDay([hr(7, 43, 31, 20, 50), hr(8, 43, 31, 25, 66), hr(9, 43, 31, 22, 55)]), 2)]);
  assert.strictEqual(k1.maxGust, 80);
  // The Bowl, Nov 15 2026: 125 mph with an RH jump of 17 points; Pinery gusted 43 → removed, no wind event
  const bowl = named(checkStationDay([hr(9, 45, 30, 12, 25), hr(10, 44, 47, 14, 125), hr(11, 46, 40, 12, 24)]), 1);
  const pinery = named(checkStationDay([hr(9, 58, 40, 15, 30), hr(10, 58, 40, 18, 43), hr(11, 60, 40, 15, 28)]), 2);
  const others = [3, 4, 5].map((k) => named(checkStationDay([hr(10, 55, 45, 8, 18 + k)]), k));
  const sw12 = checkNeighbours([bowl, pinery, ...others]);
  assert.strictEqual(bowl.maxGust, 25);
  assert.ok(bowl.issues.some((i) => i.value === 125 && i.action === "dropped" && /no station nearby gusted 94\+/.test(i.reason)), JSON.stringify(bowl.issues));
  assert.strictEqual(sw12.windEvent, false);
  // one-hour gust with no local support, but a nearby station gusted 48 within 2 hours → restored
  const w1 = named(checkStationDay([hr(12, 60, 20, 8, 15), hr(13, 60, 20, 9, 70), hr(14, 60, 20, 8, 16)]), 1);
  assert.ok(Number.isNaN(w1.maxGust) || w1.maxGust < 70); // held back on its own
  const w2 = named(checkStationDay([hr(12, 61, 20, 10, 20), hr(14, 61, 20, 15, 48), hr(15, 61, 20, 10, 18)]), 2);
  const w3 = named(checkStationDay([hr(12, 62, 22, 6, 12), hr(13, 62, 22, 6, 14)]), 3);
  checkNeighbours([w1, w2, w3]);
  assert.strictEqual(w1.maxGust, 70);
  assert.ok(w1.issues.some((i) => i.action === "kept – wind event" && /also gusty nearby: 48 mph at S2/.test(i.reason)));
  // the same lone gust on a calm day everywhere else → still removed
  const b1 = named(checkStationDay([hr(12, 60, 20, 8, 15), hr(13, 60, 20, 9, 70), hr(14, 60, 20, 8, 16)]), 1);
  checkNeighbours([b1, named(checkStationDay([hr(12, 61, 20, 6, 12), hr(13, 61, 20, 6, 14)]), 2), named(checkStationDay([hr(13, 62, 22, 5, 11)]), 3)]);
  assert.ok(b1.maxGust < 70 && b1.issues.some((i) => i.value === 70 && i.action === "dropped"));
  // listed in js/config.js windEvents → kept even with no support
  const c1 = named(checkStationDay([hr(12, 60, 20, 8, 15), hr(13, 60, 20, 9, 70), hr(14, 60, 20, 8, 16)]), 1);
  checkNeighbours([c1], { windEvent: true });
  assert.strictEqual(c1.maxGust, 70);
  console.log("ok - wind events kept: outflow gust, strong sustained wind, gust seen at a nearby station, listed event; a lone unsupported gust on a calm day is still removed; 90+ mph needs another station; The Bowl 125 mph removed");
  // real windy day at all stations is NOT removed
  const windy = checkNeighbours([{ id: 1, maxTemp: 70, minRh: 8, maxGust: 62, precip: 0, issues: [] }, { id: 2, maxTemp: 72, minRh: 7, maxGust: 58, precip: 0, issues: [] }, { id: 3, maxTemp: 71, minRh: 9, maxGust: 66, precip: 0, issues: [] }]);
  assert.ok(windy.every((x) => !x.issues.length));
  assert.ok(Number.isNaN(checkStationDay([1.9, 1.9, 1.9, 1.9].map((p, i) => hr(i, 50, 50, 5, 10, p))).precip), "gauge reset");
  console.log("ok - weather checks: 117 mph gust, gust far above wind, spikes, 0 % RH, stuck sensor, station far from its PSA neighbours, gauge reset; a genuinely windy day is kept");
  console.log("ok - RAWS from FEMS weatherObs: all RAWS in AZ/NM/TX/OK placed in PSAs by location; max temp, min RH, max gust (sustained wind when no gust), 24-h precip; flagged and forecast rows dropped");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plarch-"));
  const state = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/state.json"), "utf8"));
  state.fireStarts = f; state.raws = w; state.femsNfdr = state0.femsNfdr;
  const r = calc.compute(state);
  const a1 = A.archiveRun({ root: dir, state, result: r, runTime: "2026-11-09T08:02", C });
  const a2 = A.archiveRun({ root: dir, state, result: r, runTime: "2026-11-09T21:01", C });
  const again = A.archiveRun({ root: dir, state, result: r, runTime: "2026-11-09T21:01", C }); // re-run same minute: replaced, not duplicated
  const hist = A.readTable(path.join(dir, "data/archive/history.csv"));
  assert.strictEqual(hist.length, 2);
  assert.deepStrictEqual(hist.map((h) => h.run_slot), ["AM", "PM"]);
  assert.strictEqual(hist[0].starts_total, "4");
  assert.strictEqual(hist[0].raws_lowest_rh, "9");
  assert.strictEqual(hist[0].pl, String(r.pl));
  assert.ok(fs.existsSync(path.join(dir, a1.snapshot)) && a2.snapshot.endsWith("2026-11-09_2101.json"));
  const daily = A.readTable(path.join(dir, "data/archive/fire_starts_daily.csv"));
  assert.deepStrictEqual(daily.map((d) => `${d.date}:${d.total}:${d.lightning}:${d["psa_SW-01"]}`), ["2026-11-07:1:0:1", "2026-11-08:4:2:3"]);
  assert.strictEqual(A.readTable(path.join(dir, "data/archive/fire_starts.csv")).length, 5);
  assert.strictEqual(A.readTable(path.join(dir, "data/archive/raws_daily.csv")).length, C.psas.length);
  assert.strictEqual(again.runs, 2);
  assert.strictEqual(hist[0].fems_erc_avg, "36");
  const nrows = A.readTable(path.join(dir, "data/archive/fems_erc_bi_daily.csv"));
  assert.strictEqual(nrows.find((x) => x.psa === "SW-01").erc_daily_max, "37.5");
  console.log("ok - archive: snapshot per run, history.csv (AM/PM rows, no duplicates), daily starts, fire list, RAWS and FEMS ERC/BI by PSA");
  console.log("\narchive checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
