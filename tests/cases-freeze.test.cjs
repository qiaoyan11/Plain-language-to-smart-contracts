// The final-split freeze: every case.json is compared everywhere, an agreement text only where it exists.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { freezeHashes, checkFrozen } = require('../scripts/lib/cases.cjs');

const withoutTexts = cases => cases.map(c => ({ ...c, hasText: false }));

function setup({ freezeWithTexts = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cases-freeze-'));
  const cases = ['a', 'b'].map(id => {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(path.join(dir, id, 'case.json'), JSON.stringify({ id, split: 'final' }));
    const textFile = path.join(dir, `${id}.txt`);
    fs.writeFileSync(textFile, `Agreement ${id}`);
    return { id, split: 'final', agreement: `private:${id}.txt`, hasText: true, textFile };
  });
  fs.writeFileSync(path.join(dir, 'FROZEN.json'), JSON.stringify({ version: 'test', frozenAt: 'now', files: freezeHashes(freezeWithTexts ? cases : withoutTexts(cases), dir) }));
  return { dir, cases };
}

test('a machine with the texts compares case.json and texts', () => {
  const { dir, cases } = setup();
  assert.deepEqual(checkFrozen(cases, dir).problems, []);
  assert.equal(checkFrozen(cases, dir).textsNotCompared, 0);
});

test('a machine without the texts still passes and says how many it skipped', () => {
  const { dir, cases } = setup();
  const result = checkFrozen(withoutTexts(cases), dir);
  assert.deepEqual(result.problems, []);
  assert.equal(result.textsNotCompared, 2);
});

test('a freeze made without the texts passes on a machine that has them', () => {
  const { dir, cases } = setup({ freezeWithTexts: false });
  const result = checkFrozen(cases, dir);
  assert.deepEqual(result.problems, []);
  assert.equal(result.textsNotCompared, 2);
});

test('a changed text is caught where the text exists', () => {
  const { dir, cases } = setup();
  fs.writeFileSync(cases[0].textFile, 'Agreement a, edited');
  assert.match(checkFrozen(cases, dir).problems.join('\n'), /a\/private:a\.txt changed after the freeze/);
});

test('a changed, removed or added case.json is caught without the texts', () => {
  const { dir, cases } = setup();
  fs.writeFileSync(path.join(dir, 'a', 'case.json'), JSON.stringify({ id: 'a', split: 'final', edited: true }));
  assert.match(checkFrozen(withoutTexts(cases), dir).problems.join('\n'), /a\/case\.json changed after the freeze/);
  assert.match(checkFrozen(withoutTexts(cases.slice(1)), dir).problems.join('\n'), /a\/case\.json is missing or no longer final/);
  fs.mkdirSync(path.join(dir, 'c'));
  fs.writeFileSync(path.join(dir, 'c', 'case.json'), '{}');
  const added = [...withoutTexts(cases), { id: 'c', split: 'final', agreement: 'private:c.txt', hasText: false }];
  assert.match(checkFrozen(added, dir).problems.join('\n'), /c\/case\.json was added after the freeze/);
});
