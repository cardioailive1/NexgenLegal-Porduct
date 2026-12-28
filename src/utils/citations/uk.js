'use strict';
/**
 * United Kingdom.
 *  - Cases (neutral citations, e.g. "[2020] UKSC 1", "[2019] EWCA Civ 123", "[2018] EWHC 100 (QB)")
 *    -> National Archives "Find Case Law" (caselaw.nationalarchives.gov.uk), built from the neutral citation.
 *  - Acts and regulations by title ("Data Protection Act 2018", optionally "section 5") -> legislation.gov.uk
 *    (title lookup at /id?title=..., then the section, if one is cited).
 */
const { probe, mapLimit, nameAppearsBefore, dedupeBy, hintHas } = require('./util');

const CASE_RE = /\[(\d{4})\]\s+(UKSC|UKPC|UKHL|EWCA\s+(?:Civ|Crim)|EWHC|EWFC|UKUT|UKFTT)\s+(\d{1,4})(?:\s+\(([A-Za-z]{2,8})\))?/g;
const ACT_TITLE = "(?:The\\s+)?(?:[A-Z][A-Za-z'&\\-]*\\s+){0,7}?(?:Act|Regulations|Order|Rules)\\s+(?:19|20)\\d{2}";
const SEC = '(?:section|sections|s\\.|ss\\.)\\s*(\\d+[A-Z]{0,2})';
const ACT_A = new RegExp(`(${ACT_TITLE})\\s*(?:\\((?!Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)[^)]{1,30}\\))?,?\\s*${SEC}`, 'g');          // "Data Protection Act 2018, s. 5"
const ACT_B = new RegExp(`${SEC}\\s+of\\s+the\\s+(${ACT_TITLE})`, 'g');                                                              // "section 5 of the Data Protection Act 2018"
const ACT_C = new RegExp(`(${ACT_TITLE})(?!\\s*\\((?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\\))`, 'g');                                   // bare title

function caseUrlPath(m) {
  const year = m[1], court = m[2].replace(/\s+/g, ' '), num = m[3], div = (m[4] || '').toLowerCase();
  switch (court) {
    case 'UKSC': return `uksc/${year}/${num}`;
    case 'UKPC': return `ukpc/${year}/${num}`;
    case 'UKHL': return `ukhl/${year}/${num}`;
    case 'EWCA Civ': return `ewca/civ/${year}/${num}`;
    case 'EWCA Crim': return `ewca/crim/${year}/${num}`;
    case 'EWFC': return `ewfc/${year}/${num}`;
    case 'EWHC': return div ? `ewhc/${div}/${year}/${num}` : null;
    case 'UKUT': return div ? `ukut/${div}/${year}/${num}` : null;
    case 'UKFTT': return div ? `ukftt/${div}/${year}/${num}` : null;
    default: return null;
  }
}
function extractCases(text) {
  const out = []; let m; CASE_RE.lastIndex = 0;
  while ((m = CASE_RE.exec(text))) out.push({ citation: m[0].trim(), path: caseUrlPath(m), index: m.index });
  return dedupeBy(out, x => x.citation);
}
function extractActs(text) {
  const found = new Map();
  const add = (title, section) => {
    title = title.replace(/\s+/g, ' ').trim();
    const key = `${title}|${section || ''}`;
    if (!found.has(key)) found.set(key, { title, section: section || null });
  };
  let m;
  ACT_A.lastIndex = 0; while ((m = ACT_A.exec(text))) add(m[1], m[2]);
  ACT_B.lastIndex = 0; while ((m = ACT_B.exec(text))) add(m[2], m[1]);
  ACT_C.lastIndex = 0; while ((m = ACT_C.exec(text))) { const t = m[1].replace(/\s+/g, ' ').trim(); if (![...found.values()].some(f => f.title === t)) add(t, null); }
  return [...found.values()];
}
const htmlTitle = body => { const m = /<title>([^<]{3,300})<\/title>/i.exec(body || ''); return m ? m[1].replace(/\s*[-|–]\s*Find Case Law.*$/i, '').trim() : ''; };

async function checkCase(text, c, relevant) {
  const base = { jurisdiction: 'UK', kind: 'case', citation: c.citation, source: 'Find Case Law (National Archives)' };
  if (!c.path) return { ...base, status: 'unchecked', note: 'A court division or chamber is needed to look this citation up.' };
  const url = `https://caselaw.nationalarchives.gov.uk/${c.path}`;
  const r = await probe(url, { wantBody: true });
  if (r.v === 'ok') {
    const title = htmlTitle(r.body);
    const first = title.split(/\s+\[/)[0];
    if (first && /\sv\s/i.test(first) && !nameAppearsBefore(text, c.index, first)) {
      return { ...base, status: 'mismatch', url, caseName: first, note: `This neutral citation is a real judgment, but it is "${first}", not the case named beside it.` };
    }
    return { ...base, status: 'verified', url, caseName: first || undefined };
  }
  if (r.v === 'missing') return { ...base, status: relevant ? 'not_found' : 'unchecked', url, note: relevant ? 'No judgment with this neutral citation was found.' : 'Not found at the UK source. If this is not a UK case, ignore.' };
  return { ...base, status: 'unchecked', note: 'The case-law source could not be reached.' };
}

async function checkAct(a, relevant) {
  const base = { jurisdiction: 'UK', kind: 'statute', citation: a.section ? `${a.title}, s. ${a.section}` : a.title, source: 'legislation.gov.uk' };
  const lookup = `https://www.legislation.gov.uk/id?title=${encodeURIComponent(a.title)}`;
  const r = await probe(lookup, { follow: false });
  if (r.v === 'missing') return { ...base, status: relevant ? 'not_found' : 'unchecked', note: relevant ? 'No UK legislation with this title was found.' : 'Not found at the UK source. If this is not UK legislation, ignore.' };
  if (r.v !== 'ok') return { ...base, status: 'unchecked', note: 'The legislation source could not be reached.' };
  if (r.status === 300) return { ...base, status: 'ambiguous', url: lookup, note: 'More than one item has this title. Check which one is meant.' };
  const loc = String(r.location || '');
  const id = /\/id\/([a-z]+(?:\+[a-z]+)?\/(?:[A-Za-z0-9\-]+\/)?\d+(?:\/\d+)?)/.exec(loc) || /\/id\/(.+)$/.exec(loc);
  const pub = id ? `https://www.legislation.gov.uk/${id[1].replace(/\/$/, '')}` : lookup;
  if (!a.section) return { ...base, status: 'verified', url: pub };
  const s = await probe(`${pub}/section/${encodeURIComponent(a.section)}/data.xml`);
  if (s.v === 'ok') return { ...base, status: 'verified', url: `${pub}/section/${a.section}` };
  if (s.v === 'missing') return { ...base, status: 'not_found', url: pub, note: `The Act exists, but no section ${a.section} was found in it.` };
  return { ...base, status: 'unchecked', url: pub, note: 'The Act exists, but its section could not be checked.' };
}

async function verifyUK(text, { hint } = {}) {
  const hintUK = hintHas(hint, /united kingdom|\buk\b|england|wales|scotland|northern ireland|britain/);
  const cases = extractCases(text).slice(0, 30);
  const acts = extractActs(text).slice(0, 20);
  const relevantCases = true; // a "[YYYY] UKSC n" style citation is a UK citation by its form
  const items = [
    ...(await mapLimit(cases, 4, c => checkCase(text, c, relevantCases))),
    ...(await mapLimit(acts, 4, a => checkAct(a, hintUK))),
  ];
  return { items, configured: true };
}

module.exports = { verifyUK, extractCases, extractActs, caseUrlPath };
