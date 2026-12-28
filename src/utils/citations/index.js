'use strict';
/**
 * Grounded citation check. Finds the authorities a generated document cites and checks each against an official source.
 * Never reports "verified" unless a source confirmed it: a source that is down, slow or not configured gives "unchecked".
 *
 *   US  case law (CourtListener), U.S. Code (Cornell LII), C.F.R. (eCFR)
 *   UK  neutral-citation cases (Find Case Law), Acts by title and section (legislation.gov.uk)
 *   EU  Regulations, Directives, Decisions and CJEU case numbers (EUR-Lex / Publications Office)
 *   AU  Commonwealth Acts (Federal Register of Legislation); cases are linked for a manual check only
 *   CA  federal Acts (Justice Laws open data); neutral case citations via CanLII when CANLII_API_KEY is set
 *   FR  code articles (Légifrance) and Cour de cassation decisions (Judilibre), when PISTE credentials are set
 *   INT treaty article numbers (VCLT, UN Charter, Rome Statute, ICJ Statute, UNCLOS, ICSID Convention), WTO disputes;
 *       ICJ, ICSID, ICC and UN documents are linked for a manual check only
 *   GH NG ZA KE IN  found and linked for a manual check only: no free source allows automated commercial lookups
 */
const us = require('./us');
const uk = require('./uk');
const eu = require('./eu');
const au = require('./au');
const ca = require('./ca');
const fr = require('./fr');
const intl = require('./intl');
const manual = require('./manual');

const SOURCES = { US: 'CourtListener, Cornell LII and eCFR', UK: 'Find Case Law and legislation.gov.uk', EU: 'EUR-Lex', AU: 'the Federal Register of Legislation', CA: 'the Justice Laws Website and CanLII', FR: 'Légifrance and Judilibre', INT: 'treaty texts and the WTO', GH: 'GhaLII', NG: 'NigeriaLII', ZA: 'SAFLII', KE: 'Kenya Law', IN: 'Indian Kanoon' };

async function verifyDocument(text, opts = {}) {
  text = String(text || '');
  const hint = String(opts.jurisdiction || '');
  const settled = await Promise.allSettled([us.verifyUS(text), uk.verifyUK(text, { hint }), eu.verifyEU(text), au.verifyAU(text, { hint }), ca.verifyCA(text, { hint }), fr.verifyFR(text), intl.verifyINT(text, { hint }), manual.verifyManual(text, { hint })]);
  let items = [], caseLawConfigured = true;
  settled.forEach((s, i) => {
    if (s.status !== 'fulfilled') return;
    items = items.concat(s.value.items);
    if (i === 0 && s.value.configured === false) caseLawConfigured = false;
  });
  const count = st => items.filter(i => i.status === st).length;
  const places = [...new Set(items.map(i => i.jurisdiction))];
  return {
    scope: places.length ? places.map(p => SOURCES[p]).join('; ') : 'US, UK, EU, Australian, Canadian, French and international primary sources',
    jurisdictions: places,
    caseLawConfigured,
    summary: { total: items.length, verified: count('verified'), notFound: count('not_found'), mismatch: count('mismatch'), ambiguous: count('ambiguous'), unchecked: count('unchecked'), overruled: items.filter(i => i.overruledBy).length },
    items,
  };
}

module.exports = { verifyDocument, us, uk, eu, au, ca, fr, intl, manual };
