'use strict';
// Run with: npm test   (no network needed: HTTP is stubbed)
const assert = require('assert');
const axios = require('axios');
const calls = [];
let clResponse = [], clStatus = 200, probeStatus = {};
axios.post = async (url, body) => { calls.push(['post', url, body]); return { status: clStatus, data: clResponse }; };
axios.get = async (url) => { calls.push(['get', url]); const k = Object.keys(probeStatus).find(x => url.includes(x)); return { status: k ? probeStatus[k] : 200, data: '' }; };

process.env.COURTLISTENER_TOKEN = 'test-token';
const c = require('../src/utils/citations');

(async () => {
  // extraction
  const doc = 'See 42 U.S.C. § 1983 and 29 C.F.R. § 1630.2; Brown v. Board of Education, 347 U.S. 483 (1954).';
  const st = c.extractStatutes(doc);
  assert.deepStrictEqual(st.map(x => x.citation), ['42 U.S.C. § 1983', '29 C.F.R. § 1630.2']);
  assert.ok(c.hasCaseCitations(doc));
  assert.ok(!c.hasCaseCitations('The parties agree to Section 12 of this Agreement.'));
  assert.strictEqual(c.surname('Brown v. Board of Education'), 'brown');
  assert.strictEqual(c.surname('Smith v. Jones'), 'smith');

  // verified / not found / mismatch / unchecked
  const text = 'Brown v. Board of Education, 347 U.S. 483 (1954). Smith v. Jones, 999 U.S. 1 (2020). Roe v. Wade, 410 U.S. 113 (1973). See 42 U.S.C. § 1983 and 42 U.S.C. § 99999.';
  const i1 = text.indexOf('347 U.S.'), i3 = text.indexOf('410 U.S.');
  clResponse = [
    { citation: '347 U.S. 483', normalized_citations: ['347 U.S. 483'], start_index: i1, status: 200, clusters: [{ case_name: 'Brown v. Board of Education', absolute_url: '/opinion/1/brown/' }] },
    { citation: '999 U.S. 1', normalized_citations: ['999 U.S. 1'], start_index: text.indexOf('999 U.S.'), status: 404, clusters: [] },
    { citation: '410 U.S. 113', normalized_citations: ['410 U.S. 113'], start_index: i3, status: 200, clusters: [{ case_name: 'Miranda v. Arizona', absolute_url: '/opinion/2/miranda/' }] },
  ];
  probeStatus = { '99999': 404 };
  let r = await c.verifyDocument(text);
  const by = Object.fromEntries(r.items.map(i => [i.citation, i.status]));
  assert.strictEqual(by['347 U.S. 483'], 'verified');
  assert.strictEqual(by['999 U.S. 1'], 'not_found');
  assert.strictEqual(by['410 U.S. 113'], 'mismatch');
  assert.strictEqual(by['42 U.S.C. § 1983'], 'verified');
  assert.strictEqual(by['42 U.S.C. § 99999'], 'not_found');
  assert.strictEqual(r.summary.verified, 2);
  assert.strictEqual(r.summary.notFound, 2);
  assert.strictEqual(r.summary.mismatch, 1);

  // source down -> unchecked, never verified
  clStatus = 500; probeStatus = { 'uscode': 503 };
  r = await c.verifyDocument('Brown v. Board of Education, 347 U.S. 483. 42 U.S.C. § 2000e-2.');
  assert.ok(r.items.every(i => i.status === 'unchecked'), JSON.stringify(r.items));

  // no token -> case cites unchecked, statutes still checked
  delete process.env.COURTLISTENER_TOKEN; clStatus = 200; probeStatus = {};
  r = await c.verifyDocument('Brown v. Board of Education, 347 U.S. 483. See 42 U.S.C. § 1983.');
  assert.strictEqual(r.caseLawConfigured, false);
  assert.strictEqual(r.items.find(i => i.kind === 'case').status, 'unchecked');
  assert.strictEqual(r.items.find(i => i.kind === 'usc').status, 'verified');

  // nothing cited -> empty
  r = await c.verifyDocument('This Agreement is made between the parties.');
  assert.strictEqual(r.items.length, 0);
  console.log('citations: all tests passed');
})().catch(e => { console.error(e); process.exit(1); });
