'use strict';
/**
 * Canada.
 *  - Federal Acts ("Criminal Code, RSC 1985, c C-46") -> the Department of Justice's open list of consolidated federal
 *    Acts (laws-lois.justice.gc.ca/eng/XML/Legis.xml, Open Government Licence - Canada). No key needed. A chapter number
 *    that is on the list is "verified" (and "mismatch" if the title written beside it differs). A chapter that is not on
 *    the list is only "unchecked": the Act may have been repealed, or it may be a provincial Act.
 *  - Neutral case citations ("2021 SCC 5") -> the CanLII API, ONLY when CANLII_API_KEY is set. CanLII issues keys on
 *    request and its API is read-only, metadata-only and rate-limited (about 2 requests a second, 1 at a time), so
 *    the owner must apply for a key and confirm that CanLII's terms allow this use. Without a key the citation is
 *    listed as "unchecked" with a link.
 *  - Provincial Acts are not checked.
 */
const { axios, TIMEOUT, UA, mapLimit, dedupeBy, hintHas, nameAppearsBefore } = require('./util');

const LEGIS_URL = 'https://laws-lois.justice.gc.ca/eng/XML/Legis.xml';
const CANLII = 'https://api.canlii.org/v1';
const DB = { SCC: 'csc-scc', FCA: 'fca', FC: 'fct', TCC: 'tcc', ONCA: 'onca', ONSC: 'onsc', ONCJ: 'oncj', BCCA: 'bcca', BCSC: 'bcsc', ABCA: 'abca', ABKB: 'abkb', ABQB: 'abqb', QCCA: 'qcca', SKCA: 'skca', MBCA: 'mbca', NSCA: 'nsca', NBCA: 'nbca' };
const CASE_RE = /\b(\d{4})\s+(SCC|FCA|FC|TCC|ONCA|ONSC|ONCJ|BCCA|BCSC|ABCA|ABKB|ABQB|QCCA|SKCA|MBCA|NSCA|NBCA)\s+(\d{1,4})\b/g;
const RSC_RE = /\bR\.?S\.?C\.?\s*,?\s*1985,?\s*,?\s*c\.?\s*([A-Z]{1,2}-?\d{1,3}(?:\.\d{1,2})?)\b/g;
const TITLE_BEFORE = /([A-Z][A-Za-z'&\-]*(?:\s+(?:and|of|the|for|to|in)\s+[A-Za-z'&\-]+|\s+[A-Z][A-Za-z'&\-]*){0,8})\s*,?\s*$/;
const PLAIN_RE = /((?:[A-Z][A-Za-z'&\-]*\s+(?:(?:and|of|the|for)\s+)?){0,7}?Act)\b(?!\s*,?\s*(?:RSC|R\.S\.C|SC\s+\d))/g;

// Criminal cases are styled "R v Jordan": the first party ("R", "Regina", "The King") says nothing, so use the second.
function nameOk(text, index, title) {
  const parties = String(title).split(/\s+v\.?\s+/i);
  const crown = /^(r|regina|rex|the (king|queen)|his majesty|her majesty)$/i;
  const pick = parties.length > 1 && crown.test(parties[0].trim()) ? parties[1] : parties[0];
  return nameAppearsBefore(text, index, pick);
}
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const chapKey = s => String(s || '').toUpperCase().replace(/\s+/g, '').replace(/^([A-Z]{1,2})(\d)/, '$1-$2');

let legis = null, legisAt = 0;
/** The list of current federal Acts, kept for 24 hours. Returns null if it cannot be read. */
async function loadLegis() {
  if (legis && Date.now() - legisAt < 24 * 3600 * 1000) return legis;
  try {
    const r = await axios.get(LEGIS_URL, { timeout: TIMEOUT * 2, validateStatus: () => true, responseType: 'text', maxContentLength: 20 * 1024 * 1024, headers: { 'User-Agent': UA } });
    if (r.status !== 200 || typeof r.data !== 'string') return null;
    const acts = [];
    const blocks = r.data.match(/<Act\b[\s\S]*?<\/Act>/g) || [];
    const tag = (b, name) => { const m = b.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1].replace(/<[^>]+>/g, '').trim() : ''; };
    for (const b of blocks) {
      const title = tag(b, 'Title'), id = tag(b, 'UniqueId') || tag(b, 'UniqueID'), num = tag(b, 'OfficialNumber');
      const link = tag(b, 'LinkToHTMLToC');
      if (title && (id || num)) acts.push({ title, key: chapKey(num || id), idKey: chapKey(id), link });
    }
    if (!acts.length) return null;
    legis = acts; legisAt = Date.now();
    return legis;
  } catch (e) { return null; }
}

function extractActs(text, hint) {
  const out = []; let m;
  RSC_RE.lastIndex = 0;
  while ((m = RSC_RE.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 120), m.index);
    const t = before.match(TITLE_BEFORE);
    out.push({ citation: `${t ? t[1].trim() + ', ' : ''}RSC 1985, c ${m[1]}`, title: t ? t[1].trim() : '', chapter: chapKey(m[1]) });
  }
  if (hintHas(hint, /canada|canadian/)) {
    PLAIN_RE.lastIndex = 0;
    while ((m = PLAIN_RE.exec(text))) {
      const title = m[1].trim();
      if (title.split(/\s+/).length >= 2 && !out.some(o => norm(o.title) === norm(title))) out.push({ citation: title, title, chapter: null });
    }
  }
  return dedupeBy(out, x => x.citation).slice(0, 20);
}
function extractCases(text) {
  const out = []; let m; CASE_RE.lastIndex = 0;
  while ((m = CASE_RE.exec(text))) out.push({ citation: m[0], year: m[1], court: m[2], num: m[3], index: m.index });
  return dedupeBy(out, x => x.citation).slice(0, 10);
}

function checkAct(a, list) {
  const base = { jurisdiction: 'CA', kind: 'statute', citation: a.citation, source: 'Justice Laws Website (Canada)' };
  if (!list) return { ...base, status: 'unchecked', note: 'The Justice Laws Website could not be reached.' };
  const hit = a.chapter ? list.find(x => x.key === a.chapter || x.idKey === a.chapter) : list.find(x => norm(x.title) === norm(a.title));
  if (!hit) return { ...base, status: 'unchecked', note: a.chapter ? 'This chapter is not on the list of current federal Acts. It may have been repealed.' : 'Not a current federal Act. If it is a provincial Act, it is not checked.' };
  if (a.chapter && a.title && !norm(hit.title).includes(norm(a.title)) && !norm(a.title).includes(norm(hit.title))) {
    return { ...base, status: 'mismatch', caseName: hit.title, url: hit.link, note: `Chapter ${hit.key} is the ${hit.title}, not the title written here.` };
  }
  return { ...base, status: 'verified', caseName: hit.title, url: hit.link };
}

async function checkCase(c, text, key) {
  const base = { jurisdiction: 'CA', kind: 'case', citation: c.citation, source: 'CanLII' };
  const link = `https://www.canlii.org/en/#search/text=${encodeURIComponent(c.citation)}`;
  if (!key) return { ...base, status: 'unchecked', url: link, note: 'Not checked: the CanLII connection is not set up on this server. Open CanLII to confirm it.' };
  const db = DB[c.court], id = `${c.year}${c.court.toLowerCase()}${c.num}`;
  try {
    const r = await axios.get(`${CANLII}/caseBrowse/en/${db}/${id}/`, { params: { api_key: key }, timeout: TIMEOUT, validateStatus: () => true, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (r.status === 404) return { ...base, status: 'not_found', url: link, note: 'CanLII has no decision with this neutral citation.' };
    const d = r.data;
    if (r.status !== 200 || !d || Array.isArray(d) || (!d.title && !d.citation)) throw new Error('unexpected reply ' + r.status);
    const title = String(d.title || '');
    const url = d.url ? String(d.url) : link;
    if (title && !nameOk(text, c.index, title)) return { ...base, status: 'mismatch', caseName: title, url, note: 'This neutral citation belongs to a different case from the name written beside it.' };
    return { ...base, status: 'verified', caseName: title || undefined, url };
  } catch (e) { return { ...base, status: 'unchecked', url: link, note: 'CanLII could not be reached.' }; }
}

async function verifyCA(text, { hint = '' } = {}) {
  const acts = extractActs(text, hint), cases = extractCases(text);
  if (!acts.length && !cases.length) return { items: [], configured: true };
  const key = process.env.CANLII_API_KEY || '';
  const list = acts.length ? await loadLegis() : null;
  const items = [
    ...acts.map(a => checkAct(a, list)),
    ...(await mapLimit(cases, 1, c => checkCase(c, text, key))),   // CanLII allows one request at a time
  ];
  return { items, configured: true };
}

module.exports = { verifyCA, extractActs, extractCases, loadLegis, __resetLegis: () => { legis = null; legisAt = 0; } };
