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

  // ── Canada ───────────────────────────────────────────────────────
  const ca = cit.ca;
  const LEGIS = '<ActsRegsList><Acts><Act><UniqueId>C-46</UniqueId><OfficialNumber>C-46</OfficialNumber><Language>en</Language><LinkToHTMLToC>https://laws-lois.justice.gc.ca/eng/acts/C-46/</LinkToHTMLToC><Title>Criminal Code</Title></Act><Act><UniqueId>C-44</UniqueId><OfficialNumber>C-44</OfficialNumber><Title>Canada Business Corporations Act</Title><LinkToHTMLToC>https://laws-lois.justice.gc.ca/eng/acts/C-44/</LinkToHTMLToC></Act></Acts></ActsRegsList>';
  reset(); ca.__resetLegis(); delete process.env.CANLII_API_KEY;
  routes.push({ re: /Legis\.xml/, status: 200, body: LEGIS });
  r = await cit.verifyDocument('Criminal Code, RSC 1985, c C-46 and Canada Business Corporations Act, RSC 1985, c C-46, plus Old Act, RSC 1985, c X-99. R v Jordan, 2016 SCC 27.', { jurisdiction: 'Canada' });
  b = by(r);
  assert.strictEqual(b['Criminal Code, RSC 1985, c C-46'], 'verified');
  assert.strictEqual(b['Canada Business Corporations Act, RSC 1985, c C-46'], 'mismatch');
  assert.strictEqual(b['Old Act, RSC 1985, c X-99'], 'unchecked');          // never "not found": it may be repealed
  assert.strictEqual(b['2016 SCC 27'], 'unchecked');                        // no CanLII key -> listed only
  assert.ok(!routes.some(x => /canlii/.test(String(x.re))));
  // with a key: neutral citation checked, wrong name flagged, missing reported
  process.env.CANLII_API_KEY = 'k';
  reset(); ca.__resetLegis();
  routes.push({ re: /caseBrowse\/en\/csc-scc\/2016scc27/, json: { title: 'R v Jordan', citation: '2016 SCC 27', url: 'https://www.canlii.org/x' } });
  routes.push({ re: /caseBrowse\/en\/csc-scc\/2099scc1/, status: 404 });
  r = await cit.verifyDocument('R v Jordan, 2016 SCC 27. Smith v Brown, 2016 SCC 27. Ghost v Nobody, 2099 SCC 1.');
  b = by(r);
  assert.strictEqual(b['2016 SCC 27'], 'verified');
  assert.strictEqual(b['2099 SCC 1'], 'not_found');
  r = await cit.verifyDocument('Smith v Brown, 2016 SCC 27.');
  assert.strictEqual(r.items[0].status, 'mismatch');
  delete process.env.CANLII_API_KEY;
  // an unreadable Legis list -> unchecked, not an error
  reset(); ca.__resetLegis(); routes.push({ re: /Legis\.xml/, status: 500 });
  r = await cit.verifyDocument('Criminal Code, RSC 1985, c C-46.');
  assert.strictEqual(r.items[0].status, 'unchecked');

  // ── France ───────────────────────────────────────────────────────
  const fr = cit.fr;
  const FR_TEXT = "Aux termes de l'article 1240 du Code civil et de l'article L. 9999-9 du Code du travail ; Cass. civ. 1re, 5 mars 2020, n° 18-25.123 ; Cass. soc., n° 20-12.345.";
  delete process.env.PISTE_CLIENT_ID; delete process.env.PISTE_CLIENT_SECRET; fr.__resetToken();
  reset();
  r = await cit.verifyDocument(FR_TEXT);
  assert.ok(r.items.filter(i => i.jurisdiction === 'FR').length === 4 && r.items.filter(i => i.jurisdiction === 'FR').every(i => i.status === 'unchecked'));
  process.env.PISTE_CLIENT_ID = 'id'; process.env.PISTE_CLIENT_SECRET = 'secret';
  const realPost = axios.post;
  axios.post = async (url, body) => {
    if (/oauth/.test(url)) return { status: 200, data: { access_token: 'tkn', expires_in: 3600 } };
    const num = body.recherche.champs[0].criteres[0].valeur;
    if (num === '1240') return { status: 200, data: { results: [{ sections: [{ extracts: [{ id: 'LEGIARTI000032041571', num: '1240' }] }] }] } };
    return { status: 200, data: { results: [] } };
  };
  reset();
  routes.push({ re: /judilibre.*18-25\.123/, json: { results: [{ id: 'abc123', number: '18-25.123', jurisdiction: 'cc', chamber: 'civ1', decision_date: '2020-03-05' }] } });
  routes.push({ re: /judilibre.*20-12\.345/, json: { results: [{ id: 'zzz', number: '99-99.999' }] } });
  r = await cit.verifyDocument(FR_TEXT);
  b = by(r);
  assert.strictEqual(b['art. 1240 du Code civil'], 'verified');
  assert.strictEqual(b['art. L. 9999-9 du Code du travail'], 'unchecked');   // never "not found"
  assert.strictEqual(b['pourvoi n° 18-25.123'], 'verified');
  assert.strictEqual(b['pourvoi n° 20-12.345'], 'unchecked');                // a miss is not proof of absence
  assert.ok(/legifrance\.gouv\.fr\/codes\/article_lc\/LEGIARTI000032041571/.test(r.items.find(i => i.citation === 'art. 1240 du Code civil').url));
  axios.post = realPost; fr.__resetToken();
  delete process.env.PISTE_CLIENT_ID; delete process.env.PISTE_CLIENT_SECRET;

  // ── International ────────────────────────────────────────────────
  reset();
  routes.push({ re: /cases_e\/ds27_e\.htm/, status: 200, body: '<title>DS27: European Communities - Bananas</title>' });
  routes.push({ re: /cases_e\/ds999_e\.htm/, status: 404 });
  routes.push({ re: /cases_e\/ds5_e\.htm/, status: 200, body: '<html>Something went wrong</html>' });
  r = await cit.verifyDocument('Article 31 of the Vienna Convention on the Law of Treaties; Article 2(4) of the UN Charter; Rome Statute, art 200; VCLT Article 86; Article 8 bis of the Rome Statute. WTO Appellate Body: DS27, DS999 and DS5. ICJ Reports 1986, p. 14. ICSID Case No. ARB/07/5. S/RES/1973.');
  b = by(r);
  assert.strictEqual(b['Article 31, Vienna Convention on the Law of Treaties'], 'verified');
  assert.strictEqual(b['Article 2(4), UN Charter'], 'verified');
  assert.strictEqual(b['Article 200, Rome Statute'], 'not_found');
  assert.strictEqual(b['Article 86, Vienna Convention on the Law of Treaties'], 'not_found');
  assert.strictEqual(b['Article 8 bis, Rome Statute'], 'unchecked');
  assert.strictEqual(b['WTO dispute DS27'], 'verified');
  assert.strictEqual(b['WTO dispute DS999'], 'not_found');
  assert.strictEqual(b['WTO dispute DS5'], 'unchecked');                    // a page that does not name the dispute cannot pass
  assert.strictEqual(b['ICJ Reports 1986, p. 14'], 'unchecked');
  assert.strictEqual(b['ICSID Case No. ARB/07/5'], 'unchecked');
  assert.strictEqual(b['S/RES/1973'], 'unchecked');
  assert.ok(r.items.filter(i => i.jurisdiction === 'INT').length >= 11);

  // ── Ghana, Nigeria, South Africa, Kenya, India: listed, never checked ──
  reset();
  const manualText = 'Republic v High Court [2017] GHASC 21; Companies Act, 2019 (Act 992). Ibrahim v State (2019) 12 NWLR (Pt. 1700) 123. S v Makwanyane [1995] ZACC 3; Companies Act 71 of 2008. Republic v KRA [2021] KESC 12; Employment Act, 2007. AIR 2017 SC 4161; (2017) 10 SCC 1; Bharatiya Nyaya Sanhita, 2023.';
  r = await cit.verifyDocument(manualText, { jurisdiction: 'multi' });
  const mj = c => r.items.filter(i => i.jurisdiction === c).map(i => i.citation);
  assert.deepStrictEqual(mj('GH').sort(), ['Companies Act, 2019 (Act 992)', '[2017] GHASC 21'].sort());
  assert.deepStrictEqual(mj('NG'), ['(2019) 12 NWLR (Pt. 1700) 123']);
  assert.deepStrictEqual(mj('ZA'), ['[1995] ZACC 3']);                     // "Act 71 of 2008" needs a South African hint
  assert.deepStrictEqual(mj('KE'), ['[2021] KESC 12']);                    // "Employment Act, 2007" needs a Kenyan hint
  assert.deepStrictEqual(mj('IN').sort(), ['(2017) 10 SCC 1', 'AIR 2017 SC 4161', 'Bharatiya Nyaya Sanhita, 2023'].sort());
  assert.ok(['GH', 'NG', 'ZA', 'KE', 'IN'].every(c => r.items.filter(i => i.jurisdiction === c).every(i => i.status === 'unchecked' && /^https:\/\//.test(i.url))));
  r = await cit.verifyDocument('Companies Act 71 of 2008. Employment Act, 2007.', { jurisdiction: 'South Africa' });
  assert.deepStrictEqual(r.items.filter(i => i.jurisdiction === 'ZA').map(i => i.citation), ['Companies Act 71 of 2008']);
  r = await cit.verifyDocument('Employment Act, 2007.', { jurisdiction: 'Kenya' });
  assert.deepStrictEqual(r.items.filter(i => i.jurisdiction === 'KE').map(i => i.citation), ['Employment Act, 2007']);
  // none of these five countries is ever fetched
  const seen = [];
  const g0 = axios.get; axios.get = async (u, c) => { seen.push(u); return g0(u, c); };
  await cit.verifyDocument(manualText, { jurisdiction: 'Ghana' });
  axios.get = g0;
  assert.ok(!seen.some(u => /ghalii|nigerialii|saflii|lawlibrary|kenyalaw|indiankanoon|indiacode/.test(u)));

  // nothing cited -> empty
  r = await cit.verifyDocument('This Agreement is made between the parties.');
  assert.strictEqual(r.items.length, 0);
  console.log('citations: all tests passed');
})().catch(e => { console.error(e); process.exit(1); });
