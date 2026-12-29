# Maintaining the SWA PL tool (new model)

This is a hand-off guide for whoever looks after the tool next. It assumes you can use GitHub and open a text
file, and that you can read some JavaScript. You don't need to be a developer for most tasks: day-to-day changes
are edits to one settings file (`js/config.js`) or a CSV.

- Live site: https://swccfirewx.github.io/sw-pl-tool-new/
- Repository: https://github.com/SWCCFireWx/sw-pl-tool-new (this guide is in it)
- The original model, with the hand-switched shoulder / fire season, lives in a separate repository,
  **SWCCFireWx/sw-pl-tool**. It works the same way, but its weights change by season instead of being year-round.

---

## 1. Before anyone leaves: access

Everything runs under the GitHub account **SWCCFireWx**. If that account is lost, nobody can change the site,
although it keeps running and updating by itself.

- [ ] Make sure at least two people can get into the SWCCFireWx account, or add a second person as a
      collaborator with **Admin** rights (repository → Settings → Collaborators).
- [ ] Better still, move both repositories into an organization account that the agency owns, so access doesn't
      depend on one person.
- [ ] Write down who to ask about the SWCC SharePoint crew/IMT workbooks (see section 6).

No passwords, API keys or secrets are stored in the code. Every data source is public, or reached through a
"view" link, so nothing breaks when a person's account goes away, **except** the SharePoint links if SWCC
changes them.

---

## 2. How it runs

```
GitHub Actions (8 AM and 9 PM Mountain, every day)          .github/workflows/update-data.yml
  (scheduled hourly; each run checks whether the 8 AM or 9 PM update is due and stops in seconds if not,
   so a run GitHub starts late or skips is made up the next hour)
  1. runs the tests; if a calculation test fails, it stops and the site keeps yesterday's data
  2. node scripts/update-data.mjs   pulls every source, writes data/current.json, archives the run
  3. node scripts/make-report.mjs   builds reports/SWA_PL_latest.pdf and .xlsx
  4. commits data/ and reports/  →  GitHub Pages republishes the site (a minute or two)

Browser (anyone opening the site)
  index.html loads js/config.js → js/calc.js → … → js/app.js
  app.js reads data/current.json, runs calc.compute(), and draws the tabs
```

The **same** calculation file (`js/calc.js`) runs in the scheduled job, in the tests and in the browser, so the
number on the site is the number the job archived.

There is no server, database, build step or package to install. The archive is CSV files in `data/archive/`,
which open in Excel.

---

## 3. Where things are

| File | What it does | Change it when… |
|---|---|---|
| `js/config.js` | **All the numbers**: weights, thresholds, PSAs, station lists, status codes, season dates, data-source addresses. Each setting has a comment. | You change the criteria or a source moves. This is the file you'll edit most. |
| `js/calc.js` | The PL math: ratings for each element, score → PL, the 7-day PL forecast. Pure functions, no web page code. | The *rules* change, not just the numbers. |
| `js/app.js` | The web page: every tab, table and button. The comment at the top is a map of the file. | Wording or layout changes. |
| `js/review.js` | Season Review: re-scores the archive and checks the PL against fire starts. | Season Review changes. |
| `js/nfdrs-calc.js` | ERCy/BIy per PSA from the FEMS station values, and the ERC/BI breakpoints. | The ERC/BI method changes. |
| `js/export.js`, `js/xlsx-*.js` | Excel downloads (writing and reading .xlsx without any library). | An export changes. |
| `scripts/update-data.mjs` | The scheduled job: calls each source in turn, then archives. | A source is added or removed. |
| `scripts/lib/*.cjs` | One file per source: `firestarts` (WFIGS), `raws` (FEMS weather + ERC/BI), `asos` (IEM), `resources` (SharePoint crews/IMTs), `actualpl` (NICC/SWCC official PL), `wxcheck` (weather quality checks), `archive` (CSV archive). | That source breaks or changes. |
| `scripts/make-report.mjs` | Prints the Briefing tab to PDF and writes the Excel briefing. | Rarely. |
| `tests/*.test.js` | Checks the math and the source readers with small made-up examples. | You change a rule: add or update a test. |
| `data/current.json` | Today's data (written by the job; don't edit by hand). | Never. |
| `data/archive/*.csv` | Every run, every day: PL, fire starts, weather, ERC/BI, crews, IMTs. | Never by hand. |
| `data/erc_bi_breakpoints.csv` | ERC/BI percentile breakpoints per PSA. | Once a year, when the climatology is redone. |
| `decisions/pl_reasons.csv` | Why the official PL differed from the tool, typed by people. | Whenever you want to record a reason. |
| `README.md` | What the site does, in detail. | When behavior changes. |
| `CHANGELOG.md` | What changed and when. | Every change. |

---

## 4. Common tasks

All of these are done on GitHub in the browser: open the file, click the **pencil**, edit, **Commit changes**.
The site updates in a minute or two; the PL changes at the next scheduled run (or press **Run workflow**).

| To… | Do this |
|---|---|
| Update the data now | **Actions → Update PL data → Run workflow** |
| Re-pull past days | Run workflow with **backfill_from** = a date (e.g. `2026-01-01`) and pick what to re-pull. Takes up to a few hours. |
| Change a weight or threshold | `js/config.js` → `weightPresets.standard.weights`, `fireActivity`, `fireActivityModel`, `danger`, `outlook.bands`, `crewAvailability`. **Also change `criteriaVersion.label`** and add a line to its notes, so the archive shows when the criteria changed. Try it first in **Season Review → Try different criteria**. |
| Change the season dates | `fireActivityModel.offSeasonQuiet.fireSeason` (the off-season quiet rule) and `health.fireSeason` (how stale data may get before Data Health complains). |
| Count Type 2IA crews in the published PL | `crewAvailability.includeT2IA: true`. Season Review shows whether it would have changed the PL. |
| Update ERC/BI breakpoints | Edit `data/erc_bi_breakpoints.csv` (opens in Excel). The percentiles are recalculated right away. |
| Add or remove an ERC station | `autoData.raws.nfdrStationsByPsa` in `js/config.js` (station id and name per PSA). |
| Keep a real wind event the checks removed | Add `{ date: "2026-04-12", psa: "SW-11" }` to `autoData.raws.windEvents`. |
| Record why the official PL differed | Add a line to `decisions/pl_reasons.csv` (see `decisions/README.md`). |
| Let people type into another tab | `editableTabs` in `js/config.js` (edits stay in that person's browser only). |

After changing a rule in `js/calc.js`, run the tests (section 7).

---

## 5. Checking that it's healthy

The **Data Health** tab is the first place to look. It lists failed or late updates, sources that didn't answer,
ERC stations not reporting (MIA), crews/IMTs not pulled, weather readings removed, and criteria changes. A red
badge on the tab means something needs attention.

On GitHub, **Actions** shows each run. A red X means the run failed: click it, open the failed step, and read
the last lines. Every source prints a ✓ or ✗ line saying what it got.

The job is built to keep going when one source is down: the other sources still update, the site shows the last
good value with its date, and Data Health says which source is stale.

---

## 6. When a source breaks

| Symptom (Data Health / run log) | Likely cause | Where to fix |
|---|---|---|
| Crews or IMTs not updating; "SharePoint" errors | SWCC replaced or re-shared the workbook, so the link changed, or a tab was renamed | `autoData.sharepoint.crewsUrl` / `imtUrl` and the tab names (`crewSheets`) in `js/config.js`. Get a new "anyone with the link can view" link from whoever keeps the workbook. Reader: `scripts/lib/resources.cjs`. |
| 7-Day outlook missing | NPSG moved its map service | `autoData.npsg.outlookService` in `js/config.js`. Reader: `js/sources.js`. |
| No new fire starts or large fires | NIFC renamed the WFIGS layer (it usually changes at the start of a year) | `autoData.fireStarts.service` / `fallbackService`. Reader: `scripts/lib/firestarts.cjs`. |
| Red "FEMS data may be down or late" banner | FEMS posted an outage or maintenance status, a FEMS pull failed, ERC/BI is more than a day old, or fewer than 75 % of the ERC stations reported | Usually nothing: it clears by itself at the next update after FEMS recovers. The job keeps the last good ERC/BI if FEMS sends none. Status page: `autoData.femsStatus.url` in `js/config.js`; reader: `scripts/lib/femsstatus.cjs`. |
| ERC/BI or RAWS weather missing | FEMS changed its API | `autoData.raws.endpoint`. Reader: `scripts/lib/raws.cjs`. As a stopgap, put the FEMS daily summary CSV or the NFDRSy workbook in the `uploads/` folder: the job uses it for that day. |
| ASOS/AWOS missing | Iowa Environmental Mesonet down (usually temporary) | Nothing; RAWS carries on. Reader: `scripts/lib/asos.cjs`. |
| Official PL not found | NICC or SWCC changed their page layout | `scripts/lib/actualpl.cjs`. `data/archive/actual_pl_debug.txt` saves what the pages looked like. Meanwhile, type the PL into `decisions/pl_reasons.csv`. |
| A station keeps reporting impossible values | Sensor fault | Nothing: `scripts/lib/wxcheck.cjs` removes them, and stations with a recent bad gust get stricter checks. To change the rules, edit that file, bump its `CHECKS_VERSION`, and the archive re-checks itself. |
| No runs at all for a day or more | GitHub Actions paused or failing | **Actions** tab: look for a "workflow disabled" banner (re-enable it) or a red run. Lots of green runs of ~15 seconds are normal (the hourly check finding nothing due); open the latest and read the "Check the time" step. |

Once a year or so, GitHub retires old versions of the actions used in `update-data.yml` (`actions/checkout@v4`,
`actions/setup-node@v4`, Node 20) and shows a deprecation warning on the run page. The fix is to raise the
version numbers in that file. The PDF step pins `playwright@1.48.2`; if it ever stops installing, raise that too.

---

## 7. Testing a change

The scheduled job runs the tests before it touches any data, so a broken calculation can't publish a wrong PL:
the run fails and the site keeps the last good data. To try a change before committing it, on any computer with
Node.js:

```
node tests/calc.test.js        # the PL math
node tests/review.test.js      # Season Review
node tests/archive.test.js     # archive and weather checks
node tests/sources.test.js     # readers for each source
node tests/nfdrs.test.js       # ERC/BI
python3 -m http.server 8000    # then open http://localhost:8000 to see the site with your change
```

When you change a rule, add a small test that shows it working (copy a nearby one).

---

## 8. Ground rules that keep it simple

- **Numbers live in `js/config.js`; rules live in `js/calc.js`; the page only displays.** If you're tempted to
  put a threshold in `app.js`, put it in the config instead.
- **No build step and no libraries.** Every file is plain JavaScript that runs as is, so there's nothing to
  install or upgrade except the Node version in the workflow.
- **The archive is written only by the job.** Never edit `data/archive/` by hand: re-run a backfill for the days that need fixing.
- **Criteria changes are recorded.** Change `criteriaVersion.label` with every criteria change; each run
  archives it, and Data Health warns if the criteria changed without a new label.
- **New ideas are tracked before they're published.** The two-signal test and the Type 2IA comparison are
  archived with every run but don't change the PL; Season Review shows whether they would have helped. Do the
  same with any new rule.

---

## 9. Glossary

| Term | Meaning |
|---|---|
| PL | Preparedness Level, 1–5, from the weighted score of four elements |
| PSA | Predictive Service Area (SW-01 … SW-14N) |
| ERCy / BIy | Energy Release Component / Burning Index, fuel model Y, averaged over each PSA's stations |
| NFDRS, FEMS | National Fire Danger Rating System; the Fire Environment Mapping System that serves its data |
| RAWS, ASOS/AWOS | Remote automatic weather stations; airport weather stations |
| WFIGS | Wildland Fire Interagency Geospatial Services (NIFC's incident locations, used for fire starts) |
| NPSG 7-Day | National Predictive Services 7-Day Significant Fire Potential outlook |
| IMT, CIMT | Incident Management Team; Complex IMT |
| IHC, T2IA | Interagency Hotshot Crew (Type 1); Type 2 Initial Attack crew |
| UE, U, C, C-O, P | Crew status: unavailable for the season, unavailable, committed (in the Southwest), committed out of area, prepositioned |
| Off season | Oct 1 – Mar 31 (configurable) |

---

## 10. People

Fill this in before handing over:

- Built by: ______________________ (SWCC Predictive Services), contact: ______________________
- Crew/IMT SharePoint workbooks kept by: ______________________
- GitHub account SWCCFireWx access held by: ______________________
