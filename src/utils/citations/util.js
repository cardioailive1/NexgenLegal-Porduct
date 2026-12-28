'use strict';
const axios = require('axios');

const TIMEOUT = 8000;
const UA = 'NexGenLegal-citation-check/1.0 (+support@corverxis.com)';
const cache = new Map();
const TTL = 6 * 60 * 60 * 1000;
function cached(key) { const c = cache.get(key); return c && Date.now() - c.at < TTL ? c.value : undefined; }
function remember(key, value) { if (cache.size > 4000) cache.clear(); cache.set(key, { at: Date.now(), value }); return value; }

/**
 * One GET against an official source. Returns { v: 'ok' | 'missing' | 'error', status, location, body }.
 * 2xx/3xx = ok (3xx only when follow is false), 404 = missing, anything else (or a network error) = error.
 * Only definite answers are cached; an error is never remembered as an answer.
 */
async function probe(url, { follow = true, headers = {}, wantBody = false } = {}) {
  const key = `${follow ? 'f' : 'n'}:${wantBody ? 'b' : 'x'}:${url}`;
  const hit = cached(key);
  if (hit !== undefined) return hit;
  try {
    const r = await axios.get(url, {
      timeout: TIMEOUT, maxRedirects: follow ? 3 : 0, validateStatus: () => true,
      responseType: 'text', maxContentLength: 5 * 1024 * 1024, headers: { 'User-Agent': UA, ...headers },
    });
    const s = r.status;
    const out = { status: s, location: r.headers && r.headers.location, body: wantBody ? String(r.data || '').slice(0, 60000) : undefined };
    if (s >= 200 && s < 300) out.v = 'ok';
    else if (!follow && s >= 300 && s < 400) out.v = 'ok';
    else if (s === 404) out.v = 'missing';
    else out.v = 'error';
    return out.v === 'error' ? out : remember(key, out);
  } catch (e) { return { v: 'error', status: 0 }; }
}

async function mapLimit(list, n, fn) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k]); }
  }));
  return out;
}

function surname(name) {
  const first = String(name || '').split(/\s+v\.?\s+/i)[0].replace(/^(in re|ex parte|matter of|re|r \(on the application of)\s+/i, '');
  const words = first.replace(/[^A-Za-z0-9&' \-]/g, ' ').split(/\s+/).filter(Boolean);
  const stop = new Set(['the', 'of', 'and', 'inc', 'llc', 'co', 'corp', 'ltd', 'plc', 'et', 'al', 'state', 'people', 'united', 'states', 'city', 'county', 'secretary', 'minister']);
  const w = words.filter(x => !stop.has(x.toLowerCase()));
  return (w[0] || words[0] || '').toLowerCase();
}
function nameAppearsBefore(text, startIndex, caseName) {
  const key = surname(caseName);
  if (!key || key.length < 3) return true; // nothing reliable to compare, do not flag
  return text.slice(Math.max(0, startIndex - 160), startIndex).toLowerCase().includes(key);
}
function dedupeBy(list, keyFn) { const seen = new Set(); return list.filter(x => { const k = keyFn(x); if (seen.has(k)) return false; seen.add(k); return true; }); }
function hintHas(hint, re) { return re.test(String(hint || '').toLowerCase()); }

module.exports = { __clear: () => cache.clear(), axios, TIMEOUT, UA, probe, mapLimit, surname, nameAppearsBefore, dedupeBy, hintHas };
