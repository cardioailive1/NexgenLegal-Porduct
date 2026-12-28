'use strict';
/**
 * International law.
 *  - Article numbers of six treaties whose size is fixed ("Article 31 of the Vienna Convention on the Law of Treaties").
 *    "verified" means the article exists in that treaty (it is within 1..N); "not found" means it is beyond the last
 *    article. This checks the number only, not what the article says. Articles with a letter suffix (8 bis) are left
 *    "unchecked".
 *  - WTO disputes ("DS27", "WT/DS27/AB/R") -> the WTO dispute page for that number. The page must exist AND name the
 *    dispute, so a generic error page cannot pass.
 *  - ICJ Reports, ICJ General List numbers, ICSID case numbers, ICC case numbers and UN resolutions are found and listed
 *    with a link but not checked: there is no documented lookup for them that is safe to automate.
 */
const { probe, mapLimit, dedupeBy, hintHas } = require('./util');

const TREATIES = [
  { id: 'VCLT', name: 'Vienna Convention on the Law of Treaties', max: 85, url: 'https://legal.un.org/ilc/texts/instruments/english/conventions/1_1_1969.pdf', alias: 'Vienna Convention on the Law of Treaties|VCLT' },
  { id: 'UNC', name: 'UN Charter', max: 111, url: 'https://www.un.org/en/about-us/un-charter/full-text', alias: '(?:UN|United Nations) Charter|Charter of the United Nations' },
  { id: 'RS', name: 'Rome Statute', max: 128, url: 'https://www.icc-cpi.int/sites/default/files/RS-Eng.pdf', alias: 'Rome Statute(?: of the International Criminal Court)?' },
  { id: 'ICJS', name: 'ICJ Statute', max: 70, url: 'https://www.icj-cij.org/statute', alias: '(?:ICJ|I\\.C\\.J\\.) Statute|Statute of the International Court of Justice' },
  { id: 'UNCLOS', name: 'UNCLOS', max: 320, url: 'https://www.un.org/depts/los/convention_agreements/texts/unclos/unclos_e.pdf', alias: 'UNCLOS|(?:UN |United Nations )?Convention on the Law of the Sea' },
  { id: 'ICSID', name: 'ICSID Convention', max: 75, url: undefined, alias: 'ICSID Convention|Convention on the Settlement of Investment Disputes[A-Za-z ]*' },
];
const ALT = TREATIES.map(t => `(?<${t.id}>${t.alias})`).join('|');
const ART = '(?:Articles?|Arts?\\.?|arts?\\.?)\\s*(\\d{1,3})((?:\\s*\\([^)]{1,6}\\))*)(\\s*(?:bis|ter|quater))?';
const FORWARD = new RegExp(`\\b${ART}\\s*(?:of|,)?\\s*(?:the\\s+)?(?:${ALT})`, 'g');       // "Article 31 of the VCLT"
const BACKWARD = new RegExp(`(?:${ALT})\\s*,?\\s*(?:\\(.{1,10}?\\)\\s*,?\\s*)?${ART}`, 'g'); // "VCLT, Article 31"

const WTO_RE = /\b(?:WT\/)?DS\s?(\d{1,3})\b/g;
const ICJ_REP = /\bI\.?C\.?J\.?\s+Rep(?:orts?|\.)?\s+((?:19|20)\d{2}),?\s+(?:pp?\.)\s*(\d{1,4})/g;
const ICJ_GL = /\bGeneral List No\.?\s*(\d{1,3})\b/gi;
const ICSID_RE = /\bICSID\s+Case\s+No\.?\s*((?:ARB|UNCT|CONC)(?:\(AF\))?\/\d{2}\/\d{1,3})/g;
const ICC_RE = /\bICC-\d{2}\/\d{2}(?:-\d{2,3}(?:\/\d{2})?)?\b/g;
const UNRES_RE = /\b([AS])\/RES\/(\d{1,4}(?:\/\d{1,3})?)\b/g;

function extractTreaties(text) {
  const out = []; let m;
  const add = (g, n, parens, suffix) => {
    const t = TREATIES.find(x => g[x.id]);
    if (!t) return;
    const label = `Article ${n}${(parens || '').replace(/\s+/g, '')}${suffix ? ' ' + suffix.trim() : ''}, ${t.name}`;
    out.push({ t, n: parseInt(n, 10), suffix: !!suffix, citation: label });
  };
  FORWARD.lastIndex = 0; while ((m = FORWARD.exec(text))) add(m.groups, m[1], m[2], m[3]);
  BACKWARD.lastIndex = 0; while ((m = BACKWARD.exec(text))) add(m.groups, m[m.length - 3], m[m.length - 2], m[m.length - 1]);
  return dedupeBy(out, x => x.citation).slice(0, 25);
}
function checkTreaty(x) {
  const base = { jurisdiction: 'INT', kind: 'treaty', citation: x.citation, source: `${x.t.name} (${x.t.max} articles)`, url: x.t.url };
  if (x.suffix) return { ...base, status: 'unchecked', note: 'Articles with a letter suffix, such as 8 bis, are not checked.' };
  if (x.n >= 1 && x.n <= x.t.max) return { ...base, status: 'verified', note: 'The article number exists. The wording is not checked.' };
  return { ...base, status: 'not_found', note: `The ${x.t.name} has ${x.t.max} articles. There is no Article ${x.n}.` };
}

function extractWTO(text, hint) {
  const wtoContext = /\bWTO\b|World Trade Organi[sz]ation|Appellate Body|\bpanel report|\bDSB\b|WT\/DS/i.test(text) || hintHas(hint, /wto|world trade|international/);
  if (!wtoContext) return [];
  const out = []; let m; WTO_RE.lastIndex = 0;
  while ((m = WTO_RE.exec(text))) { const n = parseInt(m[1], 10); if (n >= 1) out.push({ n, citation: `DS${n}` }); }
  return dedupeBy(out, x => x.n).slice(0, 15);
}
async function checkWTO(x) {
  const url = `https://www.wto.org/english/tratop_e/dispu_e/cases_e/ds${x.n}_e.htm`;
  const base = { jurisdiction: 'INT', kind: 'case', citation: `WTO dispute ${x.citation}`, source: 'WTO dispute settlement', url };
  const r = await probe(url, { wantBody: true });
  if (r.v === 'missing') return { ...base, status: 'not_found', note: 'The WTO has no dispute with this number.' };
  if (r.v === 'ok' && new RegExp(`\\bDS\\s?${x.n}\\b`).test(r.body || '')) return { ...base, status: 'verified' };
  return { ...base, status: 'unchecked', note: 'The WTO site could not be checked for this dispute.' };
}

function listOnly(text) {
  const items = []; let m;
  const push = (kind, citation, source, url) => items.push({ jurisdiction: 'INT', kind, citation, status: 'unchecked', source, url, note: `Not checked automatically. Open ${source} to confirm it.` });
  ICJ_REP.lastIndex = 0; while ((m = ICJ_REP.exec(text))) push('case', m[0].trim(), 'the ICJ', 'https://www.icj-cij.org/en/list-of-all-cases');
  ICJ_GL.lastIndex = 0; while ((m = ICJ_GL.exec(text))) push('case', `ICJ General List No. ${m[1]}`, 'the ICJ', `https://www.icj-cij.org/case/${m[1]}`);
  ICSID_RE.lastIndex = 0; while ((m = ICSID_RE.exec(text))) push('case', `ICSID Case No. ${m[1]}`, 'ICSID', 'https://icsid.worldbank.org/cases');
  ICC_RE.lastIndex = 0; while ((m = ICC_RE.exec(text))) push('case', m[0], 'the ICC', 'https://www.icc-cpi.int/cases');
  UNRES_RE.lastIndex = 0; while ((m = UNRES_RE.exec(text))) push('document', `${m[1]}/RES/${m[2]}`, 'the UN', `https://undocs.org/${m[1]}/RES/${m[2]}`);
  return dedupeBy(items, x => x.citation).slice(0, 25);
}

async function verifyINT(text, { hint = '' } = {}) {
  text = String(text || '');
  const items = [
    ...extractTreaties(text).map(checkTreaty),
    ...(await mapLimit(extractWTO(text, hint), 3, checkWTO)),
    ...listOnly(text),
  ];
  return { items, configured: true };
}

module.exports = { verifyINT, extractTreaties, extractWTO };
