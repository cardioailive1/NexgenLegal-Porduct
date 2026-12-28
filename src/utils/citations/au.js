'use strict';
/**
 * Australia.
 *  - Commonwealth Acts ("Privacy Act 1988 (Cth)") -> Federal Register of Legislation OData API.
 *  - Case citations (neutral, e.g. "[2020] HCA 5") are NOT checked automatically: AustLII, which hosts Australian case
 *    law, blocks all automated access (including AI-related use). They are reported as "not checked" with a link
 *    the person can open to confirm by hand.
 *  - State and territory legislation is not checked yet.
 */
const { axios, TIMEOUT, UA, mapLimit, dedupeBy, hintHas } = require('./util');

const API = process.env.AU_LEGISLATION_API || 'https://api.prod.legislation.gov.au/v1/titles';
const CASE_RE = /\[(\d{4})\]\s+(HCA|FCAFC|FCA|FamCA|FedCFamC1A|FedCFamC2F|NSWSC|NSWCA|NSWCCA|VSCA|VSC|QCA|QSC|WASCA|WASC|SASCFC|SASC|TASSC|ACTSC|NTSC)\s+(\d{1,4})\b/g;
const TITLE = "((?:[A-Z][A-Za-z'&\\-]*\\s+){0,7}?Act\\s+(?:18|19|20)\\d{2})";
const CTH_RE = new RegExp(`${TITLE}\\s*\\(Cth\\)`, 'g');
const STATE_RE = new RegExp(`${TITLE}\\s*\\((NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\\)`, 'g');
const PLAIN_RE = new RegExp(TITLE, 'g');
const PATH = { HCA: 'cth/HCA', FCA: 'cth/FCA', FCAFC: 'cth/FCAFC', FamCA: 'cth/FamCA', FedCFamC1A: 'cth/FedCFamC1A', FedCFamC2F: 'cth/FedCFamC2F', NSWSC: 'nsw/NSWSC', NSWCA: 'nsw/NSWCA', NSWCCA: 'nsw/NSWCCA', VSC: 'vic/VSC', VSCA: 'vic/VSCA', QSC: 'qld/QSC', QCA: 'qld/QCA', WASC: 'wa/WASC', WASCA: 'wa/WASCA', SASC: 'sa/SASC', SASCFC: 'sa/SASCFC', TASSC: 'tas/TASSC', ACTSC: 'act/ACTSC', NTSC: 'nt/NTSC' };

function extractCases(text) {
  const out = []; let m; CASE_RE.lastIndex = 0;
  while ((m = CASE_RE.exec(text))) out.push({ citation: m[0], url: `https://www.austlii.edu.au/cgi-bin/viewdoc/au/cases/${PATH[m[2]]}/${m[1]}/${m[3]}.html` });
  return dedupeBy(out, x => x.citation);
}
function extractActs(text, hint) {
  const cth = [], state = [];
  let m;
  CTH_RE.lastIndex = 0; while ((m = CTH_RE.exec(text))) cth.push({ title: m[1].replace(/\s+/g, ' ').trim(), citation: `${m[1].replace(/\s+/g, ' ').trim()} (Cth)` });
  STATE_RE.lastIndex = 0; while ((m = STATE_RE.exec(text))) state.push({ citation: `${m[1].replace(/\s+/g, ' ').trim()} (${m[2]})` });
  if (hintHas(hint, /australia|\bcth\b|commonwealth of australia/)) {
    PLAIN_RE.lastIndex = 0;
    while ((m = PLAIN_RE.exec(text))) { const t = m[1].replace(/\s+/g, ' ').trim(); if (!cth.some(c => c.title === t) && !state.some(s => s.citation.startsWith(t))) cth.push({ title: t, citation: `${t} (Cth)` }); }
  }
  return { cth: dedupeBy(cth, x => x.title), state: dedupeBy(state, x => x.citation) };
}

async function checkCth(a) {
  const base = { jurisdiction: 'AU', kind: 'statute', citation: a.citation, source: 'Federal Register of Legislation' };
  try {
    const name = a.title.replace(/'/g, "''");
    const r = await axios.get(API, { params: { $filter: `name eq '${name}'` }, timeout: TIMEOUT, validateStatus: () => true, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (r.status !== 200 || !r.data) throw new Error('status ' + r.status);
    const rows = Array.isArray(r.data) ? r.data : Array.isArray(r.data.value) ? r.data.value : null;
    if (!rows) throw new Error('unexpected shape');
    const hit = rows.find(x => String(x.name || '').toLowerCase() === a.title.toLowerCase());
    if (hit && hit.id) return { ...base, status: 'verified', url: `https://www.legislation.gov.au/${hit.id}` };
    return { ...base, status: 'not_found', note: 'No Commonwealth Act with this title was found in the Federal Register of Legislation.' };
  } catch (e) { return { ...base, status: 'unchecked', note: 'The Federal Register of Legislation could not be reached.' }; }
}

async function verifyAU(text, { hint } = {}) {
  const { cth, state } = extractActs(text, hint);
  const items = [
    ...extractCases(text).slice(0, 30).map(c => ({ jurisdiction: 'AU', kind: 'case', citation: c.citation, status: 'unchecked', url: c.url, source: 'AustLII (manual check)', note: 'Australian case law cannot be checked automatically (AustLII blocks automated access). Open the link to confirm this citation.' })),
    ...(await mapLimit(cth.slice(0, 20), 3, checkCth)),
    ...state.slice(0, 10).map(s => ({ jurisdiction: 'AU', kind: 'statute', citation: s.citation, status: 'unchecked', source: 'State register', note: 'State and territory legislation is not checked yet.' })),
  ];
  return { items, configured: true };
}

module.exports = { verifyAU, extractCases, extractActs };
