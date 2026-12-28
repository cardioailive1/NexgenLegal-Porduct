'use strict';
/**
 * France. Needs a free PISTE account (piste.gouv.fr): PISTE_CLIENT_ID and PISTE_CLIENT_SECRET.
 *  - Code articles ("article 1240 du Code civil") -> Légifrance API (DILA). "verified" only when the API returns that
 *    article number inside that code.
 *  - Cour de cassation pourvoi numbers ("n° 18-25.123") -> Judilibre API. "verified" only when a decision with that
 *    number comes back.
 * Judilibre does not hold every decision and the API search is full-text, so a miss is reported as "unchecked", never as
 * "not found". The same goes for articles: this module never says "not found".
 *
 * NOT TESTED AGAINST THE LIVE API: the request and response shapes below follow the published Légifrance and Judilibre
 * documentation and open-source clients, but could not be called from the build environment. Anything unexpected falls
 * back to "unchecked". Confirm with one real document after setting the credentials.
 */
const { axios, TIMEOUT, UA, mapLimit, dedupeBy } = require('./util');

const TOKEN_URL = process.env.PISTE_OAUTH_URL || 'https://oauth.piste.gouv.fr/api/oauth/token';
const LEGI = process.env.PISTE_LEGIFRANCE_URL || 'https://api.piste.gouv.fr/dila/legifrance/lf-engine-app';
const JUDI = process.env.PISTE_JUDILIBRE_URL || 'https://api.piste.gouv.fr/cassation/judilibre/v1.0';

const CODES = ['Code civil', 'Code pénal', 'Code de commerce', 'Code du travail', 'Code de procédure civile', 'Code de procédure pénale', 'Code de la consommation', 'Code général des impôts', 'Code monétaire et financier', 'Code de la propriété intellectuelle', "Code de l'environnement", 'Code de justice administrative', 'Code des assurances', 'Code de la sécurité sociale', "Code de l'urbanisme", "Code de la construction et de l'habitation", 'Code de la santé publique', 'Code des relations entre le public et l\'administration'];
const ABBR = { 'c.civ.': 'Code civil', 'c.pén.': 'Code pénal', 'c.com.': 'Code de commerce', 'c.trav.': 'Code du travail', 'c.consom.': 'Code de la consommation', 'cpc': 'Code de procédure civile', 'cpp': 'Code de procédure pénale', 'cgi': 'Code général des impôts' };
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CODE_ALT = [...CODES].sort((a, b) => b.length - a.length).map(esc).join('|').replace(/'/g, "['’]");
const ART = "([LRD]\\.?\\s?\\d{1,4}(?:-\\d{1,3}){0,3}|\\d{1,4}(?:-\\d{1,3}){0,3})";
const ART_CODE_RE = new RegExp(`\\b(?:articles?|art\\.?)\\s+${ART}\\s+(?:du|de la|de l['’]|des)\\s*(${CODE_ALT})`, 'gi');
const ABBR_RE = new RegExp(`\\b(C\\.\\s?civ\\.|C\\.\\s?pén\\.|C\\.\\s?com\\.|C\\.\\s?trav\\.|C\\.\\s?consom\\.|CPC|CPP|CGI)\\s*,?\\s*(?:articles?|art\\.?)\\s+${ART}`, 'g');
const POURVOI_RE = /\b(?:n°|no\.?|pourvoi(?:\s+n°)?)\s*(\d{2}-\d{2}\.\d{3})\b/gi;

const num = s => String(s || '').replace(/[\s.]/g, '').toUpperCase();
const canonCode = s => CODES.find(c => c.toLowerCase().replace(/['’]/g, "'") === String(s).toLowerCase().replace(/['’]/g, "'")) || s;

const configured = () => !!(process.env.PISTE_CLIENT_ID && process.env.PISTE_CLIENT_SECRET);

let tok = null;
async function token() {
  if (tok && Date.now() < tok.exp - 30000) return tok.value;
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: process.env.PISTE_CLIENT_ID, client_secret: process.env.PISTE_CLIENT_SECRET, scope: 'openid' }).toString();
  const r = await axios.post(TOKEN_URL, body, { timeout: TIMEOUT, validateStatus: () => true, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA } });
  if (r.status !== 200 || !r.data || !r.data.access_token) throw new Error('PISTE token ' + r.status);
  tok = { value: r.data.access_token, exp: Date.now() + (Number(r.data.expires_in) || 3600) * 1000 };
  return tok.value;
}

function extractArticles(text) {
  const out = []; let m;
  ART_CODE_RE.lastIndex = 0;
  while ((m = ART_CODE_RE.exec(text))) {
    const code = canonCode(m[2]), art = m[1].replace(/\s+/g, ' ').trim();
    out.push({ code, article: art.replace(/\s+/g, ''), citation: `art. ${art} du ${code}` });
  }
  ABBR_RE.lastIndex = 0;
  while ((m = ABBR_RE.exec(text))) {
    const code = ABBR[m[1].toLowerCase().replace(/\s+/g, '')], art = m[2].replace(/\s+/g, ' ').trim();
    if (code) out.push({ code, article: art.replace(/\s+/g, ''), citation: `${m[1]}, art. ${art}` });
  }
  return dedupeBy(out, x => `${x.code}|${num(x.article)}`).slice(0, 20);
}
function extractPourvois(text) {
  const out = []; let m; POURVOI_RE.lastIndex = 0;
  while ((m = POURVOI_RE.exec(text))) out.push({ number: m[1], citation: `pourvoi n° ${m[1]}` });
  return dedupeBy(out, x => x.number).slice(0, 15);
}

// Collect every article record ({id: LEGIARTI…, num}) from a Légifrance search reply, wherever it is nested.
function collectArticles(node, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { node.forEach(n => collectArticles(n, acc)); return acc; }
  if (typeof node.id === 'string' && /^LEGIARTI/.test(node.id) && node.num != null) acc.push({ id: node.id, num: String(node.num) });
  Object.values(node).forEach(v => collectArticles(v, acc));
  return acc;
}

async function checkArticle(a, bearer) {
  const base = { jurisdiction: 'FR', kind: 'statute', citation: a.citation, source: 'Légifrance' };
  try {
    const body = {
      fond: 'CODE_ETAT',
      recherche: {
        champs: [{ typeChamp: 'NUM_ARTICLE', criteres: [{ typeRecherche: 'EXACTE', valeur: a.article.replace(/\./g, ''), operateur: 'ET' }], operateur: 'ET' }],
        filtres: [{ facette: 'NOM_CODE', valeurs: [a.code] }],
        pageNumber: 1, pageSize: 5, operateur: 'ET', sort: 'PERTINENCE', typePagination: 'ARTICLE',
      },
    };
    const r = await axios.post(`${LEGI}/search`, body, { timeout: TIMEOUT, validateStatus: () => true, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA } });
    if (r.status !== 200 || !r.data) throw new Error('status ' + r.status);
    const hit = collectArticles(r.data).find(x => num(x.num) === num(a.article));
    if (hit) return { ...base, status: 'verified', url: `https://www.legifrance.gouv.fr/codes/article_lc/${hit.id}` };
    return { ...base, status: 'unchecked', note: 'Légifrance did not return this article. Check the article number and the code.' };
  } catch (e) { return { ...base, status: 'unchecked', note: 'Légifrance could not be reached.' }; }
}

async function checkPourvoi(p, bearer) {
  const base = { jurisdiction: 'FR', kind: 'case', citation: p.citation, source: 'Judilibre (Cour de cassation)' };
  try {
    const headers = { Accept: 'application/json', 'User-Agent': UA };
    if (process.env.JUDILIBRE_KEY_ID) headers.KeyId = process.env.JUDILIBRE_KEY_ID; else headers.Authorization = `Bearer ${bearer}`;
    const r = await axios.get(`${JUDI}/search`, { params: { query: `"${p.number}"`, page_size: 10 }, timeout: TIMEOUT, validateStatus: () => true, headers });
    if (r.status !== 200 || !r.data || !Array.isArray(r.data.results)) throw new Error('status ' + r.status);
    const want = num(p.number);
    const hit = r.data.results.find(x => [x.number].concat(x.numbers || []).filter(Boolean).some(n => num(n) === want));
    if (hit) return { ...base, status: 'verified', url: hit.id ? `https://www.courdecassation.fr/decision/${hit.id}` : undefined, note: [hit.jurisdiction, hit.chamber, hit.decision_date].filter(Boolean).join(' · ') || undefined };
    return { ...base, status: 'unchecked', note: 'Not found in Judilibre. Judilibre does not hold every decision, so this does not mean it does not exist.' };
  } catch (e) { return { ...base, status: 'unchecked', note: 'Judilibre could not be reached.' }; }
}

async function verifyFR(text) {
  const arts = extractArticles(text), pourvois = extractPourvois(text);
  if (!arts.length && !pourvois.length) return { items: [], configured: true };
  if (!configured()) {
    return { configured: false, items: [
      ...arts.map(a => ({ jurisdiction: 'FR', kind: 'statute', citation: a.citation, status: 'unchecked', source: 'Légifrance', note: 'Not checked: the French legal sources are not set up on this server.' })),
      ...pourvois.map(p => ({ jurisdiction: 'FR', kind: 'case', citation: p.citation, status: 'unchecked', source: 'Judilibre (Cour de cassation)', note: 'Not checked: the French legal sources are not set up on this server.' })),
    ] };
  }
  let bearer;
  try { bearer = await token(); } catch (e) {
    const fail = (kind, c, source) => ({ jurisdiction: 'FR', kind, citation: c, status: 'unchecked', source, note: 'The French legal sources could not be reached.' });
    return { configured: true, items: [...arts.map(a => fail('statute', a.citation, 'Légifrance')), ...pourvois.map(p => fail('case', p.citation, 'Judilibre (Cour de cassation)'))] };
  }
  const items = [
    ...(await mapLimit(arts, 3, a => checkArticle(a, bearer))),
    ...(await mapLimit(pourvois, 3, p => checkPourvoi(p, bearer))),
  ];
  return { items, configured: true };
}

module.exports = { verifyFR, extractArticles, extractPourvois, __resetToken: () => { tok = null; } };
