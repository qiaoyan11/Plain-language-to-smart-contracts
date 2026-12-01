// Real-contract cases from CUAD: the checks on a model's reading, and the whole run (prepare, two
// readings, write) against loopback stand-ins for the two model vendors, so no paid call is made.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { verifyReading, agree, isCandidate } = require('../scripts/cuad-cases.cjs');

const ROOT = path.resolve(__dirname, '..');
const RATES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cases/rates.json'), 'utf8')).unitsPerEth;
const TEXT = 'Contract file: x.txt.\n\nThe Client shall pay the Developer a total fee of $48,000. Payment of $12,000 is due upon '
  + 'approval of the design. The remaining $36,000 is due upon launch. If Client does not reject a deliverable within ten (10) '
  + 'days, it is deemed accepted. Client may request revisions twice. Late payments accrue interest at 1.5% per month.';
const READING = {
  fits: true, reason: 'Two fixed payments.', name: 'Website build', currency: 'USD',
  total: { amount: '48000', quote: 'a total fee of $48,000' },
  milestones: [
    { title: 'Design approved', amount: '12000', quote: 'Payment of $12,000 is due upon approval of the design', percent: null },
    { title: 'Launch', amount: '36000', quote: 'The remaining $36,000 is due upon launch', percent: null }],
  reviewPeriodDays: 10, reviewQuote: 'If Client does not reject a deliverable within ten (10) days, it is deemed accepted.',
  changeRequestLimit: 2, unsupportedTerms: ['late payment interest'],
};
const copy = value => JSON.parse(JSON.stringify(value));

test('a reading is kept only when every amount is quoted from the text and the payments add up', () => {
  const ok = verifyReading(READING, TEXT, RATES);
  assert.equal(ok.ok, true, ok.problems.join('; '));
  assert.deepEqual(ok.gold.milestones, [{ title: 'Design approved', amount: '12000' }, { title: 'Launch', amount: '36000' }]);
  assert.equal(ok.gold.reviewPeriodDays, 10);
  const invented = copy(READING); invented.milestones[1].quote = 'The rest, $36,000, at launch';
  assert.match(verifyReading(invented, TEXT, RATES).problems.join(), /payment 2 quote is not in the text/);
  const wrong = copy(READING); wrong.milestones[1].amount = '35000';
  assert.match(verifyReading(wrong, TEXT, RATES).problems.join(), /does not contain 35000.*add up to 47000/);
  const noFit = { fits: false, reason: 'Hourly billing.' };
  assert.match(verifyReading(noFit, TEXT, RATES).problems.join(), /does not fit: Hourly billing/);
  const yen = copy(READING); yen.currency = 'XYZ';
  assert.match(verifyReading(yen, TEXT, RATES).problems.join(), /no fixed rate/);
});

test('a percentage counts only when the text states it and it is exactly that share of the quoted total', () => {
  const text = 'Contract file: y.txt.\n\nThe fee is $10,000, payable 30% upon signing and 70% upon delivery of the final report.';
  const reading = { fits: true, name: 'Report', currency: 'USD', total: { amount: '10000', quote: 'The fee is $10,000' },
    milestones: [{ title: 'Signing', amount: '3000', quote: '30% upon signing', percent: '30' },
      { title: 'Final report', amount: '7000', quote: '70% upon delivery of the final report', percent: '70' }],
    reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] };
  assert.equal(verifyReading(reading, text, RATES).ok, true);
  const off = copy(reading); off.milestones[0].percent = '40';
  assert.match(verifyReading(off, text, RATES).problems.join(), /does not state 40%/);
  const redacted = 'Contract file: z.txt.\n\nThe fee is $[***], payable upon signing.';
  const guess = { fits: true, name: 'X', currency: 'USD', total: null,
    milestones: [{ title: 'Signing', amount: '5000', quote: 'The fee is $[***], payable upon signing', percent: null }],
    reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] };
  assert.match(verifyReading(guess, redacted, RATES).problems.join(), /does not contain 5000/);
});

test('two readings agree on amounts, review period and whether anything is unenforceable, not on wording', () => {
  const a = verifyReading(READING, TEXT, RATES).gold;
  const b = { ...a, name: 'Site', milestones: a.milestones.map(m => ({ ...m, title: m.title.toUpperCase() })) };
  assert.deepEqual(agree(a, b), []);
  assert.match(agree(a, { ...b, milestones: [a.milestones[0], { title: 'Launch', amount: '36001' }] }).join(), /payment 2: 36000 vs 36001/);
  assert.match(agree(a, { ...b, reviewPeriodDays: null, changeRequestLimit: null }).join(), /review period 10 vs null/);
  assert.equal(isCandidate('ACME CONSULTING AGREEMENT', 'Fees of $5,000 are payable upon completion.'), true);
  assert.equal(isCandidate('ACME LICENSE AGREEMENT', 'Fees of $5,000 are payable upon completion.'), false);
});

function run(args, env) {
  return new Promise(resolve => execFile(process.execPath, [path.join(ROOT, 'scripts/cuad-cases.cjs'), ...args],
    { cwd: ROOT, env: { ...process.env, ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));
}

test('prepare, read with two vendors and write: only agreeing readings become cases, with the upload text', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuad-'));
  const cases = path.join(tmp, 'cases'), work = path.join(tmp, 'cuad');
  fs.mkdirSync(cases, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const filler = '\n\nSection 9. General. The parties agree to cooperate in good faith on all matters of this agreement.'.repeat(400);
  const contract = (title, body) => ({ title, paragraphs: [{ context: body, qas: [] }] });
  fs.writeFileSync(path.join(tmp, 'CUADv1.json'), JSON.stringify({ data: [
    contract('ALPHA SERVICES AGREEMENT', `Alpha Services Agreement.${filler}\n\n${TEXT.split('\n\n')[1]}`),
    contract('BETA CONSULTING AGREEMENT', 'Beta Consulting Agreement. The Client pays $5,000 upon signing and $5,000 upon delivery of the report.'),
    contract('GAMMA LICENSE AGREEMENT', 'Gamma License. Royalties of $1 per unit are payable upon sale.'),
  ] }));
  const beta = { fits: true, name: 'Report', currency: 'USD', total: null,
    milestones: [{ title: 'Signing', amount: '5000', quote: '$5,000 upon signing', percent: null },
      { title: 'Report', amount: '5000', quote: '$5,000 upon delivery of the report', percent: null }],
    reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] };
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const request = JSON.parse(body);
      const anthropic = req.url === '/v1/messages';
      calls.push({ url: req.url, auth: req.headers['x-api-key'] ?? req.headers.authorization });
      const text = anthropic ? request.messages[0].content : request.messages[1].content;
      let reading = text.includes('Alpha Services') ? READING : beta;
      if (!anthropic && text.includes('Beta Consulting')) reading = { ...beta, milestones: [beta.milestones[0]] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(anthropic
        ? { content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: '```json\n' + JSON.stringify(reading) + '\n```' }], usage: { input_tokens: 100, output_tokens: 20 } }
        : { choices: [{ message: { content: JSON.stringify(reading) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { CUAD_DIR: work, ACCORD_CASES_DIR: cases, ANTHROPIC_API_KEY: 'test-anthropic-key', ANTHROPIC_BASE_URL: base,
    OPENAI_API_KEY: 'test-openai-key', GOLD_OPENAI_BASE_URL: `${base}/v1` };
  try {
    const first = await run(['all', '--source', path.join(tmp, 'CUADv1.json'), '--final', '1'], env);
    assert.equal(first.code, 0, first.stderr + first.stdout);
    assert.match(first.stdout, /3 CUAD contracts; 2 candidates/);
    assert.match(first.stdout, /2 contracts with both readings; 2 passed both checks; 1 agreed/);
    assert.equal(calls.length, 4);
    assert.ok(calls.every(c => /test-(anthropic|openai)-key/.test(c.auth)));
    const written = JSON.parse(fs.readFileSync(path.join(cases, 'cuad-alpha-services-agreement/case.json'), 'utf8'));
    assert.equal(written.origin.kind, 'real');
    assert.equal(written.agreement, 'private:cuad-alpha-services-agreement.txt');
    assert.deepEqual(written.gold.milestones.map(m => m.amount), ['12000', '36000']);
    assert.match(written.answers.milestones, /Two payments: USD 12,000 for Design approved; USD 36,000 for Launch/);
    assert.equal(fs.existsSync(path.join(cases, 'cuad-beta-consulting-agreement')), false);
    const sent = fs.readFileSync(path.join(tmp, 'private/cases/cuad-alpha-services-agreement.txt'), 'utf8');
    assert.match(sent, /^Contract file: ALPHA SERVICES AGREEMENT\.txt\. Long clauses that do not mention money/);
    assert.ok(sent.length <= 20000 && sent.includes('$12,000'));
    const report = JSON.parse(fs.readFileSync(path.join(work, 'report.json'), 'utf8'));
    assert.match(report.report.find(r => r.id === 'cuad-beta-consulting-agreement').differences.join(), /2 vs 1 payments/);
    for (const file of fs.readdirSync(path.join(work, 'gold'))) assert.doesNotMatch(fs.readFileSync(path.join(work, 'gold', file), 'utf8'), /test-(anthropic|openai)-key/);
    const { loadCases } = require('../scripts/lib/cases.cjs');
    const loaded = loadCases(cases);
    assert.deepEqual(loaded.report.find(r => r.id === 'cuad-alpha-services-agreement').problems, []);
    const again = await run(['gold'], env);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(calls.length, 4, 'readings already on disk are not asked again');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
