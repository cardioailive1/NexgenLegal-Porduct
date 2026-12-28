'use strict';
/**
 * Grounded citation check (US primary law, first phase).
 *
 * Takes the text of a generated document and checks every US authority it cites against a primary source:
 *   - Case citations ("Brown v. Board of Education, 347 U.S. 483") -> CourtListener citation-lookup API
 *     (needs COURTLISTENER_TOKEN; free account at courtlistener.com). A citation that exists but belongs to a
 *     case with a different name than the one written next to it is reported as "mismatch".
 *   - U.S. Code ("42 U.S.C. § 1983")      -> Cornell LII page for that section (200 = exists, 404 = not found)
 *   - C.F.R. ("29 C.F.R. § 1630.2")        -> eCFR renderer API (200 = exists, 404 = not found)
 *
 * It never says "verified" unless a source confirmed it. Any network error, timeout or missing token is
 * reported as "unchecked", never as a pass.
 */
const { overruledBy } = require('./overruled');
const { axios, probe, mapLimit, nameAppearsBefore, surname, TIMEOUT } = require('./util');

const CL_URL   = process.env.COURTLISTENER_URL || 'https://www.courtlistener.com/api/rest/v4/citation-lookup/';
const TOKEN    = () => process.env.COURTLISTENER_TOKEN || '';
const MAX_STATUTES = 30;

// ── Extraction ─────────────────────────────────────────────────────
// Common US reporters; only used to decide whether a document has case citations at all.
const REPORTERS = '(?:U\\.\\s?S\\.|S\\.\\s?Ct\\.|L\\.\\s?Ed\\.(?:\\s?2d)?|F\\.\\s?(?:2d|3d|4th)|F\\.\\s?Supp\\.(?:\\s?(?:2d|3d))?|F\\.\\s?App\'x|B\\.R\\.|Fed\\.\\s?Cl\\.|[A-Z][A-Za-z\\.]{1,10}\\s?(?:2d|3d|4th)|N\\.E\\.(?:\\s?[23]d)?|N\\.W\\.(?:\\s?2d)?|S\\.E\\.(?:\\s?2d)?|S\\.W\\.(?:\\s?[23]d)?|So\\.(?:\\s?[23]d)?|A\\.(?:\\s?[23]d)?|P\\.(?:\\s?[23]d)?|Cal\\.\\s?(?:Rptr\\.(?:\\s?[23]d)?|App\\.\\s?(?:[2-5]th)?|[2-5]th)|N\\.Y\\.(?:\\s?[23]d)?)';
const CASE_RE = new RegExp('\\b(\\d{1,4})\\s+(' + REPORTERS + ')\\s+(\\d{1,5})\\b', 'g');
const USC_RE  = /\b(\d{1,2})\s+U\.\s?S\.\s?C\.?(?:\s?A\.?)?\s*(?:§§?|sec(?:tion)?s?\.?)\s*(\d+[A-Za-z0-9\-]*(?:\-\d+)*)/g;
const CFR_RE  = /\b(\d{1,2})\s+C\.\s?F\.\s?R\.?\s*(?:§§?|parts?|sec(?:tion)?s?\.?)\s*(\d+)(?:\.(\d+[A-Za-z0-9\-]*))?/g;

function hasCaseCitations(text) { CASE_RE.lastIndex = 0; return CASE_RE.test(text); }

function extractStatutes(text) {
  const seen = new Map();
  let m;
  USC_RE.lastIndex = 0;
  while ((m = USC_RE.exec(text))) {
    const title = m[1], section = m[2].replace(/[\.\,;]+$/, '');
    const key = `usc:${title}:${section}`;
    if (!seen.has(key)) seen.set(key, { kind: 'usc', title, section, citation: `${title} U.S.C. § ${section}` });
  }
  CFR_RE.lastIndex = 0;
  while ((m = CFR_RE.exec(text))) {
    const title = m[1], part = m[2], sec = m[3];
    const key = `cfr:${title}:${part}:${sec || ''}`;
    if (!seen.has(key)) seen.set(key, { kind: 'cfr', title, part, section: sec ? `${part}.${sec}` : null, citation: `${title} C.F.R. § ${sec ? `${part}.${sec}` : part}` });
  }
  return [...seen.values()];
}

// ── Case law: CourtListener ────────────────────────────────────────
async function lookupCases(text) {
  if (!hasCaseCitations(text)) return { items: [], available: true };
  if (!TOKEN()) {
    CASE_RE.lastIndex = 0;
    const items = [];
    const seen = new Set();
    let m;
    while ((m = CASE_RE.exec(text))) {
      const c = `${m[1]} ${m[2].replace(/\s+/g, ' ')} ${m[3]}`;
      if (!seen.has(c)) { seen.add(c); items.push({ kind: 'case', citation: c, status: 'unchecked', note: 'Case-law checking is not configured on this server.' }); }
    }
    return { items, available: false };
  }
  const items = [];
  // CourtListener accepts up to 64,000 characters per call.
  const chunks = [];
  for (let i = 0; i < text.length; i += 60000) chunks.push(text.slice(i, i + 60000));
  let offset = 0;
  for (const chunk of chunks) {
    let data;
    try {
      const r = await axios.post(CL_URL, new URLSearchParams({ text: chunk }).toString(), {
        headers: { Authorization: `Token ${TOKEN()}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: TIMEOUT, validateStatus: () => true,
      });
      if (r.status === 429) { items.push({ kind: 'case', citation: '(remaining case citations)', status: 'unchecked', note: 'Rate limit reached at the case-law source. Try again shortly.' }); break; }
      if (r.status !== 200 || !Array.isArray(r.data)) throw new Error(`CourtListener ${r.status}`);
      data = r.data;
    } catch (e) {
      items.push({ kind: 'case', citation: '(case citations)', status: 'unchecked', note: 'The case-law source could not be reached.' });
      break;
    }
    for (const d of data) {
      const cite = (d.normalized_citations && d.normalized_citations[0]) || d.citation;
      const base = { kind: 'case', citation: cite || d.citation };
      const clusters = Array.isArray(d.clusters) ? d.clusters : [];
      if (d.status === 200 || d.status === 300) {
        const c = clusters[0] || {};
        const url = c.absolute_url ? `https://www.courtlistener.com${c.absolute_url}` : undefined;
        const start = typeof d.start_index === 'number' ? offset + d.start_index : -1;
        if (d.status === 200 && start >= 0 && c.case_name && !nameAppearsBefore(text, start, c.case_name)) {
          items.push({ ...base, status: 'mismatch', caseName: c.case_name, url, note: `This citation is a real case, but it is "${c.case_name}", not the case named beside it.` });
        } else {
          const it = { ...base, status: d.status === 300 ? 'ambiguous' : 'verified', caseName: c.case_name, url, note: d.status === 300 ? 'More than one case matches this citation.' : undefined };
          if (d.status === 200) {
            // Treatment signals from free data: how many later opinions cite it, and a short list of overruled Supreme Court cases.
            if (Number.isFinite(c.citation_count)) it.citedBy = c.citation_count;
            const ob = overruledBy(it.citation);
            if (ob) { it.overruledBy = ob; it.note = `Overruled by ${ob}.`; }
          }
          items.push(it);
        }
      } else if (d.status === 404) {
        items.push({ ...base, status: 'not_found', note: 'No case with this citation was found.' });
      } else {
        // 400 = unrecognised reporter / not a US case citation: nothing to conclude
        items.push({ ...base, status: 'unchecked', note: d.error_message || 'Not a citation the source can look up.' });
      }
    }
    offset += chunk.length;
  }
  return { items, available: true };
}

// ── Statutes and regulations ───────────────────────────────────────
async function checkStatute(s) {
  let url;
  if (s.kind === 'usc') url = `https://www.law.cornell.edu/uscode/text/${encodeURIComponent(s.title)}/${encodeURIComponent(s.section)}`;
  else url = s.section
    ? `https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-${encodeURIComponent(s.title)}?part=${encodeURIComponent(s.part)}&section=${encodeURIComponent(s.section)}`
    : `https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-${encodeURIComponent(s.title)}?part=${encodeURIComponent(s.part)}`;
  const pub = s.kind === 'usc' ? url : `https://www.ecfr.gov/current/title-${s.title}/part-${s.part}${s.section ? `/section-${s.section}` : ''}`;
  const r = await probe(url);
  const src = s.kind === 'usc' ? 'Cornell LII (U.S. Code)' : 'eCFR';
  if (r.v === 'ok')      return { kind: s.kind, citation: s.citation, status: 'verified', url: pub, source: src };
  if (r.v === 'missing') return { kind: s.kind, citation: s.citation, status: 'not_found', url: pub, source: src, note: 'No section with this number was found in the official text.' };
  return { kind: s.kind, citation: s.citation, status: 'unchecked', source: src, note: 'The statute source could not be reached.' };
}

// ── Public entry point ─────────────────────────────────────────────
async function verifyUS(text) {
  const statutes = extractStatutes(text).slice(0, MAX_STATUTES);
  const [cases, stat] = await Promise.all([lookupCases(text), mapLimit(statutes, 4, checkStatute)]);
  const items = [...cases.items, ...stat].map(i => ({ jurisdiction: 'US', source: i.kind === 'case' ? 'CourtListener' : undefined, ...i }));
  return { items, configured: cases.available };
}

module.exports = { verifyUS, extractStatutes, hasCaseCitations, nameAppearsBefore, surname };
