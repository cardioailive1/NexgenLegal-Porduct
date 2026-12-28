'use strict';
// Run with: npm test   (no network needed: HTTP is stubbed)
const assert = require('assert');
const util = require('../src/utils/citations/util');
const axios = util.axios;

let clResponse = [], clStatus = 200, routes = [];
axios.post = async () => ({ status: clStatus, data: clResponse });
axios.get = async (url, cfg = {}) => {
  const full = url + (cfg.params ? '?' + Object.entries(cfg.params).map(([k, v]) => `${k}=${v}`).join('&') : '');
  const r = routes.find(x => x.re.test(full));
  if (!r) return { status: 200, data: '', headers: {} };
  if (r.json) return { status: 200, data: r.json, headers: {} };
  return { status: r.status, data: r.body || '', headers: r.location ? { location: r.location } : {} };
};
const route = (re, status, extra = {}) => routes.push({ re, status, ...extra });
const reset = () => { util.__clear && util.__clear(); routes = []; };

process.env.COURTLISTENER_TOKEN = 'test-token';
const cit = require('../src/utils/citations');
const us = cit.us, uk = cit.uk, eu = cit.eu, au = cit.au;
const by = r => Object.fromEntries(r.items.map(i => [i.citation, i.status]));

(async () => {
  // ── US ──────────────────────────────────────────────────────────
  assert.deepStrictEqual(us.extractStatutes('See 42 U.S.C. § 1983 and 29 C.F.R. § 1630.2.').map(x => x.citation), ['42 U.S.C. § 1983', '29 C.F.R. § 1630.2']);
  assert.ok(us.hasCaseCitations('Brown v. Board of Education, 347 U.S. 483'));
  assert.ok(!us.hasCaseCitations('The parties agree to Section 12 of this Agreement.'));
  assert.strictEqual(us.surname('Smith v. Jones'), 'smith');

  const text = 'Brown v. Board of Education, 347 U.S. 483 (1954). Smith v. Jones, 999 U.S. 1 (2020). Roe v. Wade, 410 U.S. 113 (1973). See 42 U.S.C. § 1983 and 42 U.S.C. § 99999.';
  clResponse = [
    { citation: '347 U.S. 483', normalized_citations: ['347 U.S. 483'], start_index: text.indexOf('347 U.S.'), status: 200, clusters: [{ case_name: 'Brown v. Board of Education', absolute_url: '/opinion/1/brown/', citation_count: 4321 }] },
    { citation: '999 U.S. 1', normalized_citations: ['999 U.S. 1'], start_index: text.indexOf('999 U.S.'), status: 404, clusters: [] },
    { citation: '410 U.S. 113', normalized_citations: ['410 U.S. 113'], start_index: text.indexOf('410 U.S.'), status: 200, clusters: [{ case_name: 'Miranda v. Arizona', absolute_url: '/opinion/2/miranda/' }] },
  ];
  route(/99999/, 404);
  let r = await cit.verifyDocument(text, { jurisdiction: 'United States — Federal' });
  let b = by(r);
  assert.strictEqual(b['347 U.S. 483'], 'verified');
  assert.strictEqual(b['999 U.S. 1'], 'not_found');
  assert.strictEqual(b['410 U.S. 113'], 'mismatch');
  assert.strictEqual(b['42 U.S.C. § 1983'], 'verified');
  assert.strictEqual(b['42 U.S.C. § 99999'], 'not_found');
  assert.deepStrictEqual(r.jurisdictions, ['US']);
  assert.strictEqual(r.items.find(i => i.citation === '347 U.S. 483').citedBy, 4321);
  assert.ok(!r.items.find(i => i.citation === '347 U.S. 483').overruledBy);
  // a real, correctly named case on the overruled list is flagged, and still counts as existing
  const roeText = 'Roe v. Wade, 410 U.S. 113 (1973).';
  clResponse = [{ citation: '410 U.S. 113', normalized_citations: ['410 U.S. 113'], start_index: roeText.indexOf('410'), status: 200, clusters: [{ case_name: 'Roe v. Wade', absolute_url: '/opinion/3/roe/', citation_count: 90000 }] }];
  r = await cit.verifyDocument(roeText, { jurisdiction: 'United States — Federal' });
  assert.ok(/Dobbs/.test(r.items[0].overruledBy), JSON.stringify(r.items[0]));
  assert.strictEqual(r.summary.overruled, 1);

  // source down -> unchecked, never verified
  reset(); clStatus = 500; route(/./, 503);
  r = await cit.verifyDocument('Brown v. Board of Education, 347 U.S. 483. 42 U.S.C. § 2000e-2.');
  assert.ok(r.items.length && r.items.every(i => i.status === 'unchecked'), JSON.stringify(r.items));

  // no token -> case cites unchecked, statutes still checked
  reset(); clStatus = 200; delete process.env.COURTLISTENER_TOKEN;
  r = await cit.verifyDocument('Brown v. Board of Education, 347 U.S. 483. See 42 U.S.C. § 1983.');
  assert.strictEqual(r.caseLawConfigured, false);
  assert.strictEqual(r.items.find(i => i.kind === 'case').status, 'unchecked');
  assert.strictEqual(r.items.find(i => i.citation.includes('U.S.C.')).status, 'verified');
  process.env.COURTLISTENER_TOKEN = 'test-token';

  // ── UK ──────────────────────────────────────────────────────────
  assert.strictEqual(uk.caseUrlPath(/\[(\d{4})\]\s+(UKSC|EWCA\s+(?:Civ|Crim)|EWHC)\s+(\d+)(?:\s+\(([A-Za-z]+)\))?/.exec('[2019] EWCA Civ 123')), 'ewca/civ/2019/123');
  assert.strictEqual(uk.caseUrlPath(/\[(\d{4})\]\s+(UKSC|EWCA\s+(?:Civ|Crim)|EWHC)\s+(\d+)(?:\s+\(([A-Za-z]+)\))?/.exec('[2018] EWHC 100 (QB)')), 'ewhc/qb/2018/100');
  const acts = uk.extractActs('Under the Data Protection Act 2018, section 5, and s. 172 of the Companies Act 2006; also the Equality Act 2010.').map(a => `${a.title}|${a.section}`);
  assert.ok(acts.includes('Data Protection Act 2018|5'), acts.join(' ; '));
  assert.ok(acts.includes('Companies Act 2006|172'), acts.join(' ; '));
  assert.ok(acts.includes('Equality Act 2010|null'), acts.join(' ; '));

  reset();
  route(/caselaw\.nationalarchives\.gov\.uk\/uksc\/2020\/1$/, 200, { body: '<title>AM v Secretary of State [2020] UKSC 1 - Find Case Law</title>' });
  route(/caselaw\.nationalarchives\.gov\.uk\/uksc\/2020\/9999/, 404);
  route(/caselaw\.nationalarchives\.gov\.uk\/ewca\/civ\/2019\/123$/, 200, { body: '<title>Barclays Bank plc v Various Claimants [2019] EWCA Civ 123 - Find Case Law</title>' });
  route(/id\?title=Data%20Protection%20Act%202018/, 301, { location: 'http://www.legislation.gov.uk/id/ukpga/2018/12' });
  route(/ukpga\/2018\/12\/section\/5\/data\.xml/, 200);
  route(/Imaginary%20Rights%20Act%202099/, 404);
  route(/ukpga\/2018\/12\/section\/9999/, 404);
  const ukText = 'AM v Secretary of State [2020] UKSC 1 applies. Smith v Jones [2020] UKSC 9999. Roe v Doe [2019] EWCA Civ 123. Data Protection Act 2018, section 5; Data Protection Act 2018, section 9999; the Imaginary Rights Act 2099.';
  r = await cit.verifyDocument(ukText, { jurisdiction: 'England and Wales' });
  b = by(r);
  assert.strictEqual(b['[2020] UKSC 1'], 'verified');
  assert.strictEqual(b['[2020] UKSC 9999'], 'not_found');
  assert.strictEqual(b['[2019] EWCA Civ 123'], 'mismatch');
  assert.strictEqual(b['Data Protection Act 2018, s. 5'], 'verified');
  assert.strictEqual(b['Data Protection Act 2018, s. 9999'], 'not_found');
  assert.strictEqual(b['Imaginary Rights Act 2099'], 'not_found');
  // an "Act" title in a US/EU document is never reported as not found
  r = await cit.verifyDocument('The Imaginary Rights Act 2099 applies.', { jurisdiction: 'United States — Federal' });
  assert.strictEqual(r.items[0].status, 'unchecked');

  // ── EU ──────────────────────────────────────────────────────────
  const ei = eu.extractInstruments('Regulation (EU) 2016/679, Directive 95/46/EC, Regulation (EC) No 1/2003 and Directive (EU) 2019/790.').map(x => x.celex).sort();
  assert.deepStrictEqual(ei, ['31995L0046', '32003R0001', '32016R0679', '32019L0790'].sort());
  assert.deepStrictEqual(eu.extractCases('See Case C-131/12 Google Spain and Case T-201/04 Microsoft.').map(x => x.citation), ['Case C-131/12', 'Case T-201/04']);
  reset();
  route(/celex\/32016R0679/, 303, { location: 'http://publications.europa.eu/resource/cellar/x' });
  route(/celex\/31995L0046/, 303);
  route(/celex\/32003R0001/, 303);
  route(/celex\/32019L0790/, 404);
  route(/celex\/62012CJ0131/, 303);
  route(/celex\/62004TJ0201/, 404); route(/celex\/62004TO0201/, 404); route(/celex\/62004TC0201/, 404);
  r = await cit.verifyDocument('Regulation (EU) 2016/679 and Directive (EU) 2019/790; Case C-131/12; Case T-201/04.');
  b = by(r);
  assert.strictEqual(b['Regulation (EU) 2016/679'], 'verified');
  assert.strictEqual(b['Directive (EU) 2019/790'], 'not_found');
  assert.strictEqual(b['Case C-131/12'], 'verified');
  assert.strictEqual(b['Case T-201/04'], 'not_found');

  // ── AU ──────────────────────────────────────────────────────────
  reset();
  routes.push({ re: /api\.prod\.legislation\.gov\.au.*Privacy Act 1988/, json: { value: [{ id: 'C2004A03712', name: 'Privacy Act 1988' }] } });
  routes.push({ re: /api\.prod\.legislation\.gov\.au.*Imaginary Act 2099/, json: { value: [] } });
  r = await cit.verifyDocument('Privacy Act 1988 (Cth); Imaginary Act 2099 (Cth); Crimes Act 1900 (NSW); Love v Commonwealth [2020] HCA 3.');
  b = by(r);
  assert.strictEqual(b['Privacy Act 1988 (Cth)'], 'verified');
  assert.strictEqual(b['Imaginary Act 2099 (Cth)'], 'not_found');
  assert.strictEqual(b['Crimes Act 1900 (NSW)'], 'unchecked');
  const auCase = r.items.find(i => i.citation === '[2020] HCA 3');
  assert.strictEqual(auCase.status, 'unchecked');
  assert.ok(/austlii\.edu\.au\/cgi-bin\/viewdoc\/au\/cases\/cth\/HCA\/2020\/3\.html/.test(auCase.url));
  // no AU case is ever looked up automatically
  assert.ok(!routes.some(x => /austlii/.test(String(x.re))));

  // nothing cited -> empty
  r = await cit.verifyDocument('This Agreement is made between the parties.');
  assert.strictEqual(r.items.length, 0);
  console.log('citations: all tests passed');
})().catch(e => { console.error(e); process.exit(1); });
