/*
 * FEMS system status: reads the "System Status:" line (and any outage or maintenance notice) that the FEMS team
 * posts on the FEMS page at wildfire.gov, so the site can warn when ERC/BI and RAWS data may be down or late.
 *
 * The page normally says "System Status: FEMS is Operational". Anything else in that line (for example
 * "FEMS is experiencing an outage" or "FEMS is down for maintenance"), or a sentence on the page that mentions FEMS
 * together with an outage word, is reported. If the page itself can't be read, that is NOT treated as FEMS being
 * down: the status is just "unknown", and the ERC/BI pull is still checked directly (see js/app.js femsAlert()).
 *
 * The address is autoData.femsStatus.url in js/config.js. If the FEMS team moves the status line, change the
 * address there; if they reword it, parseStatus() below is the only place to adjust.
 */
"use strict";

const OUTAGE = /\b(outage|outages|maintenance|unavailable|degraded|disruption|disrupted|interrupt\w*|offline|down|delay\w*|not operational|non-operational|intermittent|issues?)\b/i;

// HTML → plain text, one space between words.
function toText(html) {
  return String(html || "")
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|section|article|header|footer|tr)>/gi, " \n ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/* Returns { operational: true | false | null, status: "FEMS is Operational", notices: [sentences] }.
   operational is null when no "System Status:" line was found. */
function parseStatus(html) {
  const text = toText(html);
  let status = "";
  const m = text.match(/System Status\s*:?\s*([^\n]{0,240})/i);
  if (m) {
    status = m[1]
      .split(/\b(?:Contacts|For information|Click to|Top trending)\b/i)[0]
      .replace(/\s+/g, " ")
      .trim();
    const end = status.search(/[.!](\s|$)/);
    if (end > 0) status = status.slice(0, end + 1).trim();
  }
  let operational = null;
  if (status) operational = /\boperational\b/i.test(status) && !/\b(not|non-?|partially|partly)\s*operational\b|degraded|limited|outage|down\b|maintenance|issue/i.test(status);
  // Other notices: sentences that mention FEMS and an outage word (the status line itself is left out).
  const notices = [];
  for (const sentence of text.replace(/\n/g, " ").split(/(?<=[.!?])\s+/)) {
    const s = sentence.trim();
    if (s.length < 12 || s.length > 400 || !/\bFEMS\b/.test(s) || !OUTAGE.test(s)) continue;
    if (/System Status/i.test(s)) continue; // the status line is reported on its own
    if (/Report an Error|Feedback/i.test(s)) continue; // the standing "report an error/bug" link
    if (!notices.includes(s)) notices.push(s.length > 240 ? `${s.slice(0, 237)}…` : s);
    if (notices.length >= 3) break;
  }
  return { operational, status, notices };
}

async function fetchStatus(url, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl(url, { headers: { "User-Agent": "SWA-PL-tool (SWCC predictive services)", Accept: "text/html,*/*" } });
  if (!r.ok) throw new Error(`status page answered ${r.status}`);
  return parseStatus(await r.text());
}

module.exports = { parseStatus, fetchStatus, toText };
