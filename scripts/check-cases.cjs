#!/usr/bin/env node
// Checks the evaluation case set, or freezes the final split.
//   npm run cases:check                       every case, the split and the freeze record
//   npm run cases:freeze -- --version eval-v1 record hashes of the final cases (data/cases/FROZEN.json)
const fs = require('node:fs');
const path = require('node:path');
const { CASES, loadCases, crossSplitDuplicates, freezeHashes, checkFrozen, checkPrompts, freezePrompts } = require('./lib/cases.cjs');

function main(argv) {
  if (argv[0] === 'freeze-prompts') {
    const record = freezePrompts();
    console.log(`Froze ${Object.keys(record.files).join(', ')} at ${record.frozenAt}. Commit experiments/PROMPTS_FROZEN.json.`);
    return;
  }
  const freeze = argv[0] === 'freeze';
  const { cases, report } = loadCases();
  let failed = false;
  for (const entry of report) {
    const state = entry.problems.length ? 'FAIL' : 'ok  ';
    if (entry.problems.length) failed = true;
    console.log(`${state} ${entry.id}${[...entry.problems, ...entry.warn.map(w => `(note) ${w}`)].map(p => `\n       - ${p}`).join('')}`);
  }
  const dev = cases.filter(c => c.split === 'development'), fin = cases.filter(c => c.split === 'final');
  console.log(`\n${cases.length} valid case(s): ${dev.length} development, ${fin.length} final, `
    + `${cases.filter(c => c.origin.kind === 'real').length} real contract(s).`);
  const duplicates = crossSplitDuplicates(cases);
  for (const d of duplicates) console.log(`FAIL same source on both sides of the split: ${d.development} (development) and ${d.final} (final)`
    + [d.textOverlap !== null && `${d.textOverlap} of the shorter text shared`, d.sameFiler && 'same SEC filer',
      d.sameRules && 'same milestones and amounts'].filter(Boolean).map(x => `, ${x}`).join(''));
  const textless = cases.filter(c => !c.hasText).length;
  if (textless) console.log(`${textless} case(s) have no agreement text on this machine: their text overlap and fingerprint were not checked (npm run cases:restore).`);
  const unscored = cases.filter(c => c.gold.reviewPeriodScored === false);
  if (unscored.length) console.log(`Review period not scored in ${unscored.length} case(s) (gold.reviewPeriodNote says why).`);
  if (duplicates.length) failed = true;
  const frozen = checkFrozen(cases);
  if (frozen.frozen) {
    console.log(`Freeze ${frozen.version} (${frozen.frozenAt}): ${frozen.problems.length ? 'CHANGED' : 'unchanged'}`
      + (frozen.textsNotCompared ? ` (${frozen.textsNotCompared} agreement text(s) not compared: they are not both in the freeze and on this machine)` : ''));
    for (const p of frozen.problems) console.log(`  - ${p}`);
    if (frozen.problems.length) failed = true;
  } else console.log('The final split is not frozen yet.');
  const prompts = checkPrompts();
  console.log(prompts.frozen ? `Prompts frozen ${prompts.frozenAt}: ${prompts.problems.length ? 'CHANGED' : 'unchanged'}` : 'The prompts are not frozen.');
  for (const p of prompts.problems) console.log(`  - ${p}`);
  if (prompts.problems.length) failed = true;

  if (freeze) {
    const version = argv[argv.indexOf('--version') + 1];
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(version ?? '') || argv.indexOf('--version') < 0) throw new Error('Give a version: npm run cases:freeze -- --version eval-v1');
    if (failed) throw new Error('Fix the problems above before freezing.');
    if (frozen.frozen) throw new Error('Already frozen. A new version needs a new decision: delete FROZEN.json on purpose and say so in the report.');
    if (!fin.length) throw new Error('There are no final cases to freeze.');
    const textless = fin.filter(c => !c.hasText).length;
    if (textless) console.log(`${textless} final case(s) have no agreement text on this machine: the freeze records only their case.json.`);
    const record = { version, frozenAt: new Date().toISOString(), files: freezeHashes(cases) };
    fs.writeFileSync(path.join(CASES, 'FROZEN.json'), JSON.stringify(record, null, 2) + '\n');
    console.log(`Frozen ${fin.length} final case(s) as ${version}. Commit data/cases/FROZEN.json now.`);
  }
  process.exitCode = failed ? 1 : 0;
}

try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
