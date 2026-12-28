'use strict';
/**
 * U.S. Supreme Court decisions that a later Supreme Court decision overruled (in whole or in the part cited).
 * Hand-curated and deliberately short: only well-known cases whose overruling is not in doubt.
 * It is NOT complete. A case missing from this list has not been checked for overruling.
 * To extend it, use the Congress.gov "Constitution Annotated: Supreme Court decisions overruled by subsequent decisions" table.
 */
const LIST = {
  '163 U.S. 537': 'Brown v. Board of Education, 347 U.S. 483 (1954)',       // Plessy v. Ferguson
  '410 U.S. 113': 'Dobbs v. Jackson Women\'s Health Organization, 597 U.S. 215 (2022)', // Roe v. Wade
  '467 U.S. 837': 'Loper Bright Enterprises v. Raimondo, 603 U.S. 369 (2024)',  // Chevron v. NRDC
  '478 U.S. 186': 'Lawrence v. Texas, 539 U.S. 558 (2003)',                  // Bowers v. Hardwick
  '431 U.S. 209': 'Janus v. AFSCME, 585 U.S. 878 (2018)',                    // Abood v. Detroit Bd. of Educ.
  '494 U.S. 652': 'Citizens United v. FEC, 558 U.S. 310 (2010)',             // Austin v. Michigan Chamber of Commerce
  '41 U.S. 1':    'Erie Railroad Co. v. Tompkins, 304 U.S. 64 (1938)',       // Swift v. Tyson
  '338 U.S. 25':  'Mapp v. Ohio, 367 U.S. 643 (1961)',                       // Wolf v. Colorado
  '316 U.S. 455': 'Gideon v. Wainwright, 372 U.S. 335 (1963)',               // Betts v. Brady
  '310 U.S. 586': 'West Virginia State Board of Education v. Barnette, 319 U.S. 624 (1943)', // Minersville v. Gobitis
};
const norm = c => String(c || '').replace(/\s+/g, ' ').replace(/\bU\.\s?S\./, 'U.S.').trim();
const overruledBy = c => LIST[norm(c)] || null;
module.exports = { overruledBy, LIST };
