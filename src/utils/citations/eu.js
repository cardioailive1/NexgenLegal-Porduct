'use strict';
/**
 * European Union.
 *  - Regulations, Directives, Decisions ("Regulation (EU) 2016/679", "Directive 95/46/EC") and Court of Justice /
 *    General Court case numbers ("Case C-131/12") -> converted to a CELEX number and looked up at the Publications
 *    Office resolver (publications.europa.eu/resource/celex/...), which is what EUR-Lex itself is built on.
 *  A case number is "verified" if a judgment, order or opinion with that number exists.
 */
const { probe, mapLimit, dedupeBy } = require('./util');

const INSTR_NEW = /\b(Regulation|Directive|Decision)\s*\((EU|EC|EEC|Euratom|CFSP)\)\s*(No\.?\s*)?(\d{1,4})\/(\d{2,4})\b/g;   // "Regulation (EU) 2016/679", "Regulation (EC) No 1/2003"
const DIRECTIVE_OLD = /\bDirective\s+(\d{2,4})\/(\d{1,4})\/(EC|EEC|EU|Euratom)\b/g;                                          // "Directive 95/46/EC", "Directive 2000/31/EC"
const CASE_RE = /\bCases?\s+([CT])\s?[\-\u2010\u2011\u2012\u2013]\s?(\d{1,4})\/(\d{2})\b/g;                                    // "Case C-131/12"

const year4 = y => { y = String(y); if (y.length === 4) return y; const n = +y; return String(n >= 53 ? 1900 + n : 2000 + n); };
const pad4 = n => String(n).padStart(4, '0');
const celexUrl = c => `https://publications.europa.eu/resource/celex/${c}`;
const eurlexUrl = c => `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${c}`;

function extractInstruments(text) {
  const out = []; let m;
  INSTR_NEW.lastIndex = 0;
  while ((m = INSTR_NEW.exec(text))) {
    const kind = m[1], body = m[2], hasNo = !!m[3];
    let year, num;
    if (hasNo) { num = m[4]; year = year4(m[5]); } else { year = year4(m[4]); num = m[5]; }
    const letter = kind === 'Regulation' ? 'R' : kind === 'Directive' ? 'L' : 'D';
    out.push({ citation: `${kind} (${body}) ${hasNo ? 'No ' : ''}${m[4]}/${m[5]}`, celex: `3${year}${letter}${pad4(num)}` });
  }
  DIRECTIVE_OLD.lastIndex = 0;
  while ((m = DIRECTIVE_OLD.exec(text))) out.push({ citation: `Directive ${m[1]}/${m[2]}/${m[3]}`, celex: `3${year4(m[1])}L${pad4(m[2])}` });
  return dedupeBy(out, x => x.celex);
}
function extractCases(text) {
  const out = []; let m; CASE_RE.lastIndex = 0;
  while ((m = CASE_RE.exec(text))) out.push({ citation: `Case ${m[1]}-${m[2]}/${m[3]}`, court: m[1], year: year4(m[3]), num: m[2] });
  return dedupeBy(out, x => x.citation);
}

async function checkInstrument(i) {
  const base = { jurisdiction: 'EU', kind: 'statute', citation: i.citation, source: 'EUR-Lex (Publications Office)' };
  const r = await probe(celexUrl(i.celex), { follow: false });
  if (r.v === 'ok') return { ...base, status: 'verified', url: eurlexUrl(i.celex) };
  if (r.v === 'missing') return { ...base, status: 'not_found', url: eurlexUrl(i.celex), note: 'No EU act with this number was found.' };
  return { ...base, status: 'unchecked', note: 'The EU legislation source could not be reached.' };
}
async function checkCase(c) {
  const base = { jurisdiction: 'EU', kind: 'case', citation: c.citation, source: 'EUR-Lex (Publications Office)' };
  const types = c.court === 'C' ? ['CJ', 'CO', 'CC'] : ['TJ', 'TO', 'TC'];
  let sawError = false;
  for (const t of types) {
    const celex = `6${c.year}${t}${pad4(c.num)}`;
    const r = await probe(celexUrl(celex), { follow: false });
    if (r.v === 'ok') return { ...base, status: 'verified', url: eurlexUrl(celex), note: t.endsWith('J') ? undefined : 'Found as an order or opinion, not a judgment.' };
    if (r.v === 'error') sawError = true;
  }
  if (sawError) return { ...base, status: 'unchecked', note: 'The EU case-law source could not be reached.' };
  return { ...base, status: 'not_found', note: 'No judgment, order or opinion with this case number was found.' };
}

async function verifyEU(text) {
  const items = [
    ...(await mapLimit(extractInstruments(text).slice(0, 25), 4, checkInstrument)),
    ...(await mapLimit(extractCases(text).slice(0, 25), 4, checkCase)),
  ];
  return { items, configured: true };
}

module.exports = { verifyEU, extractInstruments, extractCases };
