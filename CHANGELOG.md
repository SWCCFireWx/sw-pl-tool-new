# Changelog: SWA PL tool, new model

Newest first. Criteria changes also bump `criteriaVersion` in `js/config.js`, which every archived run records.

## Dec 29

- **Why the site stopped updating Dec 16–29, and the fix.** GitHub was starting the scheduled runs hours late
  (runs meant for 8 AM began between 4 and 6 PM, evening ones after midnight), and the job only went ahead inside
  8–10 AM / 9–11 PM, so every late run skipped itself. The workflow now runs every hour and goes ahead whenever the
  latest due slot (8 AM or 9 PM) hasn't run yet, so a late or dropped run is made up by the next hour's.

- **FEMS warning false alarm fixed.** The status line on the FEMS page is split over two lines ("FEMS" / "is
  Operational"), so it was read as just "FEMS" and treated as not operational, and a release note ("a Hot Fix which
  addressed … Download fuel model issues") was read as an outage notice. The status is now read across lines; a
  status that isn't clear is "unknown" and never warns; release notes are ignored.
- **The FEMS banner steps aside when the job itself has stopped** (no run for 14+ hours): Data Health's "Updates"
  warning is the real problem then.
- **Time budget for catching up.** Filling in and re-checking past days stops 40 minutes into a run
  (`autoData.backfill.minutesPerRun`) and continues next run, so a slow source can't push a run past GitHub's
  120-minute limit (a run stopped at the limit saves nothing).

## Dec 17

- **FEMS warning.** Every run reads the FEMS "System Status" line on wildfire.gov (`scripts/lib/femsstatus.cjs`).
  A red "FEMS data may be down or late" banner shows on PL Outcome (one line), ERC/BI and Data Health when FEMS
  isn't "Operational" or posts an outage/maintenance notice, a FEMS pull failed, ERC/BI is more than a day old, or
  fewer than 75 % of the ERC stations reported. Data Health lists each item under "FEMS".
- **No empty ERC/BI.** On Dec 17 FEMS sent the Dec 16 daily summary with no ERC values for any SWCC station, and the
  site published an empty ERC/BI table (which also switched off the off-season quiet rule, so Fire Activity went to
  Low and the score to 0.100). Now a download with no ERC values counts as failed and the last good ERC/BI is kept.
- **Missing ERC/BI no longer switches off the off-season quiet rule.** The rule now needs only ERCy rated Minimum,
  which it is when there's no data. A FEMS outage shows the red warning but can't raise Fire Activity or the PL.
  (Same in Season Review re-scoring.)
- **History & Data shows every run re-scored with today's criteria** (chart, runs table), like Season Review's
  default "Current criteria". The Dec 12–14 and Dec 17 bumps to 0.100 came from rules fixed since, so they now show
  0.000. What was published at the time is kept in `history.csv` and the downloads, and shows as "was 0.100".

## Dec 16 (hand-off)

- **MAINTAINING.md**: a guide for whoever takes the tool over: access, how it runs, where each piece is, common
  tasks, what to do when each data source breaks, testing, and a glossary.
- **CHANGELOG.md**: the change history moved here from the README, which now starts with what the tool does.
- **js/app.js** opens with a map of the file and how a tab is drawn; the main functions have a one-line comment.
- README's tab table and file list brought up to date (everything is automatic; no uploads on the site).

## Dec 16 (presentation cleanup)

- **Logos** (SWCC and Predictive Services) at the top left; **"ad hoc"** is the term for Type 3 incidents run without a
  standing Type 3 IMT; the History and Season Review charts show the latest 3-day and 7-day averages of new fire starts.
- **Section intros are an (i) icon** next to each tab's title: hover, tap or tab to it to read what the section is. The
  Fire Activity input thresholds and the ERC/BI station notes are behind (i) icons too.
- **ERC/BI**: the station table and the ERC/BI breakpoint tables start collapsed ("Stations behind the PSA values",
  "ERC and BI breakpoints"). "Updated" dates on Fire Activity, 7-Day and ERC/BI are plain text, not form boxes.
- **Crews**: the "SWA only" rating is gone from the availability box, and the Type 2IA switch moved to Season Review.
  The Type 2IA roster stays on the Crews tab.
- **Season Review → "Type 2IA crews: do they change the PL?"**: days at each PL with and without Type 2IA crews, the
  days the PL was different, and the switch to see today's PL counted either way (this browser only).
- **Weather checks tightened (checks version 2026-12-16):** a gust over 75 mph needs another station gusting 80 % of
  it; the station's own sustained wind no longer vouches for it. Stations with a bad gust removed in the last 30
  days need another station for any odd gust. The archive is re-checked automatically. The check lists (History →
  Look up a day, and the Weather panel) are split into **Removed: not counted**, **Checked and kept: counted** and
  **Flagged to look at**.
- **Calculations → "Seasons and automatic switches"**: what changes through the year (the off season, the off-season
  quiet rule, crews at the end of the season, the 7-Day Outlook and new starts going up), how each one switches on or
  off by itself, and where each stands today. The IMTs tab no longer has a rating dot (IMTs count inside Fire Activity).
- **Type 2IA crews in the off season:** when every SWA IHC is done for the season (UE) or out of area, Type 2IA crews
  that are unavailable (U) are left out of the crew pool too, so counting them no longer rates crews Minimum in winter.
  In season, unavailable Type 2IA crews still count against availability. (Archived runs before Dec 16 kept the old
  "with Type 2IA" crew rating; the PL was the same either way.) History & Data and Season Review now read every
  off-season run (no IHCs in the pool) as crews Maximum / adding nothing, including runs archived as "Minimum" before
  the Dec 8 and Dec 16 fixes. The Excel briefing's IMT sheet no longer shows an IMT "availability" rating (IMTs count
  inside Fire Activity), and its crew line says when crews add nothing for the season.
- **Developer notes are only here now** (they were on the tabs and in the page footer); see "Settings and developer
  notes" below. Mentions of uploading files were taken off the site: everything comes in automatically.

## Dec 14

- **Off-season quiet** (Fire Activity step 7): Oct 1–Mar 31 with PSA ERCy rated Minimum (since Dec 16; was every PSA
  under the 50th), one fire or a few
  starts no longer lifts Fire Activity off Minimum. Criteria version 2026-12-14.

## Dec 7

- **Data Health:** when the scheduled updates stop, it says so once ("No update since …") and folds every source that
  is old for that reason into one line, instead of a red flag per source.
- **Updates can't hang:** every web request gives up after 4 minutes and a regular run stops after 2 hours (a
  backfill started by hand still gets almost 6), so one source that hangs fails only its own step; the rest still
  update and Data Health names the step.
- **MIA ERC stations:** stations that didn't report are flagged on the **ERC/BI** tab (a box at the top and "MIA"
  in the station table, with how many days in a row) and on Data Health.
- The **PSA ERCy** tab is now called **ERC/BI**.
- **Crews in the off season:** with every crew UE there are no crews in the Southwest pool, so crew availability is
  rated **Maximum** (green) and adds nothing to the score (`crews_counted` = no in history.csv).

## Dec 3 (second round)

- **Harder to leave PL1 on ERC alone:** ERCy is *Low* only when **3 or more PSAs** are at the 50th percentile or
  above (`danger.lowMinPsas`). In 2026, days with only 1–2 PSAs there averaged about 2.5 new starts a day the next
  week and were published PL1 every time; one PSA at the 90th+ was a real signal, so those rules are unchanged.
- **Two-signal test (tracked, not published):** leaving PL1 needs two elements adding to the score. Each run archives
  the PL this rule gives (`model_pl_two_signal` in history.csv).
- **Season Review → Side by side:** current criteria, the two-signal test, Type 2IA counted / not counted, published
  and official PL over the same days: days at PL1 / PL3+, how often each matches the official PL, fire starts in the
  week after PL1 vs PL2+ days, and how closely each tracks fire (r). This is the place to watch the season and to
  decide on the two-signal rule and Type 2IA crews at the end of it.
- **Weather checks:** a gust over 75 mph now needs another station within 80 % of it (75 % over 90 mph), and a
  station whose other sensors failed that day can't vouch for its own big gust. (Dec 2: Hopkins 102 and Humbug
  Creek 80 mph were kept on 60–62 mph next door.) The whole weather archive re-checks itself, a month per update.
- **History & Data chart:** a colored bar under the chart shows the official PL each day.
- **PL Outcome:** "How this forecast is made" is three short bullets; the Briefing details and Share boxes are gone.
- **ERC/BI percentiles under the 50th show as <50** (the workbook's 45 only means "below the 50th").
- **Briefing PDF** (Save as PDF, and the scheduled reports/SWA_PL_latest.pdf): a cleaner layout with the next 7 days
  up top.

## Dec 3 (first round)

- **History & Data chart:** Start date / End date above the chart (the last 4 months to start; *Everything* shows
  the whole archive), with 3-day and 7-day moving averages of new starts.
- **Status definitions:** the IMTs and Crews tabs each have *What the statuses mean*: every code (AN, AG, AL, C,
  O-R, U, UE; A, AL, AD, P, C, C-O, TI, R, MD, U, UD, UE, RE, RA, TP), its meaning, and how the tool counts it.
- **PSA reference map:** drawn from the current NPSG PSA boundaries, which the scheduled job saves weekly to
  `data/psa_boundaries.json` (the old map picture is no longer used).
- **Removed from the site** (all automated now): the 7-Day paste box, the ERC/BI upload and the ERC/BI paste box.
  An ERC/BI file in the repository's `uploads` folder still works as a backup.
- **Excel workbooks, one tab per crew / team / station**, each tab listed by day (the last run of each day, newest
  first): SWA Type 1 IHC, OOA Type 1 IHC and SWA Type 2IA (Model & Data); CIMTs, Type 3 IMTs (Model & Data);
  FEMS ERC/BI stations, RAWS stations and ASOS/AWOS stations (History & Data). They're built in the browser from
  the archive CSVs, which are still there for download too.

