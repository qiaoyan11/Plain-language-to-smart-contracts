// Each final agreement gets its own scoring file from its gold rules, with amounts in wei at the fixed rates.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
test('scoring:generate writes one file per final agreement and leaves development cases out', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scoring-gen-'));
  const cases = path.join(tmp, 'cases'), suite = path.join(tmp, 'suite');
  fs.mkdirSync(cases, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cases/_example/case.json'), 'utf8'));
  for (const [id, split, review] of [['shop-site', 'final', 7], ['dev-site', 'development', null]]) {
    fs.mkdirSync(path.join(cases, id));
    fs.copyFileSync(path.join(ROOT, 'data/cases/_example/agreement.md'), path.join(cases, id, 'agreement.md'));
    fs.writeFileSync(path.join(cases, id, 'case.json'), JSON.stringify({ ...example, id, split, currency: 'USD',
      gold: { ...example.gold, milestones: [{ title: 'Design', amount: '300' }, { title: 'Launch', amount: '2700' }], reviewPeriodDays: review, changeRequestLimit: review ? 0 : null } }));
  }
  execFileSync(process.execPath, [path.join(ROOT, 'scoring/generate.cjs')], { env: { ...process.env, ACCORD_CASES_DIR: cases, ACCORD_SCORING_DIR: suite } });
  assert.deepEqual(fs.readdirSync(path.join(suite, 'cases')), ['shop-site.cjs']);
  const tests = require(path.join(suite, 'cases', 'shop-site.cjs'));
  assert.deepEqual(tests.map(t => t.id), ['shop-site-payment-1', 'shop-site-payment-2', 'shop-site-total', 'shop-site-review-7-days']);
  const text = fs.readFileSync(path.join(suite, 'cases', 'shop-site.cjs'), 'utf8');
  assert.match(text, /100000000000000000n/); // 300 USD at 3000 USD per ETH
  assert.match(text, /1000000000000000000n/); // the 3000 USD total
  fs.rmSync(tmp, { recursive: true, force: true });
});
