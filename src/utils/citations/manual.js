'use strict';
/**
 * Ghana, Nigeria, South Africa, Kenya and India: citations are FOUND and LISTED, never checked automatically.
 *
 * Why: none of these countries has a free official source that allows automated, commercial lookups.
 *   - Ghana (GhaLII): its licence allows free reuse only when "your use is not for commercial gain".
 *   - Nigeria (NigeriaLII): terms ask crawlers to follow robots.txt and point to API access by arrangement.
 *   - South Africa (SAFLII, LawLibrary): terms prohibit scraping, bulk downloading and automated collection.
 *   - Kenya (Kenya Law): terms prohibit scraping and unauthorised bots; API access is by email request.
 *   - India: Indian Kanoon's API is paid; no free official source with an API was found.
 * Each citation is therefore reported as "unchecked" with a link a person can open to confirm it. Nothing here ever
 * reports "verified" or "not found". If a licence or paid API key is obtained later, add a checker beside this file.
 */
const { dedupeBy, hintHas } = require('./util');

const enc = encodeURIComponent;
const clean = s => String(s).replace(/\s+/g, ' ').trim();
// Words of a statute title, each capitalised ("Companies and Allied Matters Act"), directly before "Act".
const TITLE_WORDS = "(?:[A-Z][A-Za-z'&\\-]*\\s+(?:(?:and|of|the|for)\\s+)?){0,8}?";

const COUNTRIES = [
  {
    code: 'GH', source: 'GhaLII', hint: /ghana/,
    search: q => `https://ghalii.org/search/?q=${enc(q)}`,
    patterns: [
      { kind: 'case', re: /\[(\d{4})\]\s+(GHASC|GHACA|GHAHC|GHACC)\s+(\d{1,4})\b/g, cite: m => m[0] },
      { kind: 'case', re: /\[(\d{4}(?:-\d{4})?)\]\s+\d{1,2}\s+(?:SCGLR|GLR)\s+\d{1,4}\b/g, cite: m => m[0] },
      // "Companies Act, 2019 (Act 992)", "Labour Decree (NRCD 157)": the bracketed number is Ghana-specific
      { kind: 'statute', re: new RegExp(`(${TITLE_WORDS}(?:Act|Law|Decree|Code),?\\s+(?:19|20)\\d{2})\\s*\\(((?:Act|PNDCL|NRCD|SMCD|NLCD|AFRCD)\\s*\\d{1,4})\\)`, 'g'), cite: m => `${clean(m[1])} (${clean(m[2])})` },
    ],
  },
  {
    code: 'NG', source: 'NigeriaLII', hint: /nigeria/,
    search: q => `https://nigerialii.org/search/?q=${enc(q)}`,
    patterns: [
      // "(2019) 12 NWLR (Pt. 1700) 123", "[2020] 5 SCNJ (Pt 3) 100"
      { kind: 'case', re: /[\(\[](\d{4})[\)\]]\s*(\d{1,3})\s*(NWLR|SCNJ|FWLR|LRCN|NSCQR|WRN)\s*\(Pt\.?\s*(\d{1,4})\)\s*(\d{1,4})\b/g, cite: m => m[0] },
      { kind: 'statute', re: /\bCap\.?\s*([A-Z]\d{1,3}),?\s*(?:Laws of the Federation of Nigeria|LFN)(?:\s*,?\s*((?:19|20)\d{2}))?/g, cite: m => clean(m[0]) },
      { kind: 'statute', re: new RegExp(`(${TITLE_WORDS}Act,?\\s+(?:19|20)\\d{2})`, 'g'), cite: m => clean(m[1]), needsHint: true },
    ],
  },
  {
    code: 'ZA', source: 'SAFLII', hint: /south africa/,
    search: q => `https://lawlibrary.org.za/search/?q=${enc(q)}`,
    patterns: [
      // "[2019] ZACC 12" -> SAFLII's own neutral-citation address
      { kind: 'case', re: /\[(\d{4})\]\s+(ZA[A-Z]{2,8})\s+(\d{1,4})\b/g, cite: m => m[0], url: m => `https://www.saflii.org/za/cases/${m[2]}/${m[1]}/${m[3]}.html` },
      { kind: 'case', re: /\b(\d{4})\s+\((\d)\)\s+(SA|SACR|BCLR|ILJ)\s+(\d{1,4})\s+\(([A-Za-z]{1,6})\)/g, cite: m => m[0] },
      // "Companies Act 71 of 2008": the same form is used in Namibia and Zimbabwe, so a South African hint is required
      { kind: 'statute', re: new RegExp(`(${TITLE_WORDS}Act)\\s+(\\d{1,3})\\s+of\\s+((?:18|19|20)\\d{2})`, 'g'), cite: m => `${clean(m[1])} ${m[2]} of ${m[3]}`, needsHint: true },
    ],
  },
  {
    code: 'KE', source: 'Kenya Law', hint: /kenya/,
    search: q => `https://kenyalaw.org/search/?q=${enc(q)}`,
    patterns: [
      { kind: 'case', re: /\[(\d{4})\]\s+(KESC|KECA|KEHC|KEELC|KEELRC|KEIC|KEMC)\s+(\d{1,5})\b/g, cite: m => m[0] },
      { kind: 'statute', re: new RegExp(`(${TITLE_WORDS}Act),?\\s+(?:No\\.?\\s*\\d{1,3}\\s+of\\s+)?((?:19|20)\\d{2})`, 'g'), cite: m => `${clean(m[1])}, ${m[2]}`, needsHint: true },
    ],
  },
  {
    code: 'IN', source: 'Indian Kanoon', hint: /india/,
    search: q => `https://indiankanoon.org/search/?formInput=${enc(q)}`,
    patterns: [
      { kind: 'case', re: /\bAIR\s+((?:19|20)\d{2})\s+(SC|[A-Z][A-Za-z&]{1,4})\s+(\d{1,5})\b/g, cite: m => m[0] },
      { kind: 'case', re: /\((\d{4})\)\s+(\d{1,2})\s+SCC\s+(\d{1,4})\b/g, cite: m => m[0] },
      { kind: 'case', re: /\b(\d{4})\s+SCC\s+OnLine\s+([A-Za-z]{2,6})\s+(\d{1,5})\b/g, cite: m => m[0] },
      { kind: 'case', re: /\b(\d{4})\s+INSC\s+(\d{1,4})\b/g, cite: m => m[0] },
      // the three 2023 codes are unmistakably Indian
      { kind: 'statute', re: /\b(Bharatiya Nyaya Sanhita|Bharatiya Nagarik Suraksha Sanhita|Bharatiya Sakshya Adhiniyam),?\s+2023\b/g, cite: m => `${m[1]}, 2023` },
      { kind: 'statute', re: new RegExp(`(${TITLE_WORDS}Act,?\\s+(?:18|19|20)\\d{2})`, 'g'), cite: m => clean(m[1]), needsHint: true },
    ],
  },
];

function extractFor(country, text, hint) {
  const out = [];
  const hinted = hintHas(hint, country.hint);
  for (const p of country.patterns) {
    if (p.needsHint && !hinted) continue;
    let m; p.re.lastIndex = 0;
    while ((m = p.re.exec(text))) {
      const citation = p.cite(m);
      out.push({ kind: p.kind, citation, url: p.url ? p.url(m) : country.search(citation) });
      if (m[0].length === 0) p.re.lastIndex++;
    }
  }
  return dedupeBy(out, x => x.citation).slice(0, 20);
}

/** Returns the unchecked, link-only items for all five countries. Never touches the network. */
function verifyManual(text, { hint = '' } = {}) {
  text = String(text || '');
  const items = [];
  for (const c of COUNTRIES) {
    for (const x of extractFor(c, text, hint)) {
      items.push({
        jurisdiction: c.code, kind: x.kind === 'case' ? 'case' : 'statute', citation: x.citation, status: 'unchecked',
        source: c.source, url: x.url,
        note: `Not checked automatically. Open ${c.source} to confirm it.`,
      });
    }
  }
  return { items, configured: true };
}

module.exports = { verifyManual, extractFor, COUNTRIES };
