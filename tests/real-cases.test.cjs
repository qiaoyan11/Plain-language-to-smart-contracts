// Real-contract cases from CUAD and SEC EDGAR: the checks on a model's reading, and whole runs
// (fetch, prepare, two readings, write) against loopback stand-ins for SEC and the two model
// vendors, so no network or paid call is made.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { verifyReading, agree, isCandidate, htmlToText, mergeTerms, edgarDocType, isFilingBody } = require('../scripts/real-cases.cjs');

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
const report_sameTemplate = work => JSON.parse(fs.readFileSync(path.join(work, 'report.json'), 'utf8')).report.find(r => r.id === 'edgar-other').sameTemplateAs;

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

test('two readings agree on amounts and review period, not on wording; unenforceable terms are merged', () => {
  const a = verifyReading(READING, TEXT, RATES).gold;
  const b = { ...a, name: 'Site', milestones: a.milestones.map(m => ({ ...m, title: m.title.toUpperCase() })) };
  assert.deepEqual(agree(a, b), []);
  assert.match(agree(a, { ...b, milestones: [a.milestones[0], { title: 'Launch', amount: '36001' }] }).join(), /payment 2: 36000 vs 36001/);
  assert.match(agree(a, { ...b, reviewPeriodDays: null, changeRequestLimit: null }).join(), /review period 10 vs null/);
  assert.deepEqual(agree(a, { ...b, unsupportedTerms: [] }), []);
  assert.deepEqual(mergeTerms(['late fees'], ['late payment charges', 'expense reimbursement']), ['late fees']);
  assert.deepEqual(mergeTerms([], ['expense reimbursement']), ['expense reimbursement']);
  assert.equal(isCandidate('ACME CONSULTING AGREEMENT', 'Fees of $5,000 are payable upon completion.'), true);
  assert.equal(isCandidate('ACME LICENSE AGREEMENT', 'Fees of $5,000 are payable upon completion.'), false);
});

function run(args, env) {
  return new Promise(resolve => execFile(process.execPath, [path.join(ROOT, 'scripts/real-cases.cjs'), ...args],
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
    const first = await run(['all', '--from', 'cuad', '--source', path.join(tmp, 'CUADv1.json'), '--final', '1'], env);
    assert.equal(first.code, 0, first.stderr + first.stdout);
    assert.match(first.stdout, /3 contracts; 2 candidates/);
    assert.match(first.stdout, /2 contracts with both readings; 2 passed both checks; 1 agreed and are new/);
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
    const again = await run(['gold', '--from', 'cuad'], env);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(calls.length, 4, 'readings already on disk are not asked again');
    const textFile = path.join(tmp, 'private/cases/cuad-alpha-services-agreement.txt');
    fs.rmSync(textFile);
    const restored = await run(['restore', '--source', path.join(tmp, 'CUADv1.json')], env);
    assert.equal(restored.code, 0, restored.stderr + restored.stdout);
    assert.equal(fs.readFileSync(textFile, 'utf8'), sent);
    assert.match(written.textSha256, /^[0-9a-f]{64}$/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// A loopback model server: Sol (OpenAI format) screens, Opus (Anthropic format) reads what passes.
function modelServer(readingFor) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const request = JSON.parse(body), anthropic = req.url === '/v1/messages';
      const text = anthropic ? request.messages[0].content : request.messages[1].content;
      calls.push({ vendor: anthropic ? 'anthropic' : 'openai', text });
      const reading = readingFor(text, anthropic ? 'anthropic' : 'openai');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(anthropic
        ? { content: [{ type: 'text', text: JSON.stringify(reading) }], usage: { input_tokens: 10, output_tokens: 5 } }
        : { choices: [{ message: { content: JSON.stringify(reading) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  return { server, calls };
}

test('EDGAR: search, download once, screen with one model, and write cases with their filing link', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'edgar-'));
  const cases = path.join(tmp, 'cases'), work = path.join(tmp, 'edgar');
  fs.mkdirSync(cases, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const site = '<html><body><p>WEBSITE DEVELOPMENT AGREEMENT</p><p>Venyra Corp shall pay the Developer a total of $3,000.</p>'
    + '<p>$1,000 is payable upon approval of the design mockups.</p><p>$2,000 is payable upon launch of the website.</p>'
    + '<table><tr><td>Signed&nbsp;by</td><td>the parties</td></tr></table></body></html>';
  const hourly = '<p>Consultant is paid $150 per hour, invoiced monthly, payable upon receipt.</p>';
  const sec = [], agents = new Set();
  let changed = false;
  const edgar = http.createServer((req, res) => {
    sec.push(req.url);
    agents.add(req.headers['user-agent']);
    if (req.url.startsWith('/search')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ hits: { total: { value: 3 }, hits: [
        { _id: '0002074652-25-000002:ex10_2website.htm', _source: { ciks: ['0002074652'], display_names: ['Venyra Corp  (CIK 0002074652)'], form: 'S-1', file_date: '2025-07-18' } },
        { _id: '0002074652-25-000009:ex10_2website.htm', _source: { ciks: ['0002074652'], display_names: ['Venyra Corp  (CIK 0002074652)'], form: 'S-1/A', file_date: '2025-08-01' } },
        { _id: '0000000001-25-000001:ex10_1.htm', _source: { ciks: ['0000000001'], display_names: ['Hourly Co'], form: '8-K', file_date: '2025-01-01' } },
      ] } }));
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(req.url.includes('ex10_1') ? hourly : changed ? site.replace('$2,000 is payable', '$2,500 is payable') : site);
  });
  await new Promise(resolve => edgar.listen(0, '127.0.0.1', resolve));
  const reading = { fits: true, reason: 'Two fixed payments.', name: 'Venyra website', currency: 'USD',
    total: { amount: '3000', quote: 'a total of $3,000' },
    milestones: [{ title: 'Design approved', amount: '1000', quote: '$1,000 is payable upon approval of the design mockups', percent: null },
      { title: 'Website launched', amount: '2000', quote: '$2,000 is payable upon launch of the website', percent: null }],
    reviewPeriodDays: null, reviewQuote: null, changeRequestLimit: null, unsupportedTerms: [] };
  const { server: models, calls } = modelServer(text => (text.includes('per hour') ? { fits: false, reason: 'Hourly billing.' } : reading));
  await new Promise(resolve => models.listen(0, '127.0.0.1', resolve));
  const base = port => `http://127.0.0.1:${port}`;
  const env = { EDGAR_DIR: work, ACCORD_CASES_DIR: cases, EDGAR_SEARCH_URL: `${base(edgar.address().port)}/search`,
    EDGAR_ARCHIVE_URL: `${base(edgar.address().port)}/archive`, ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: base(models.address().port),
    OPENAI_API_KEY: 'k', GOLD_OPENAI_BASE_URL: `${base(models.address().port)}/v1` };
  try {
    const refused = await run(['fetch', '--from', 'edgar', '--queries', '"website development agreement"'], { ...env, SEC_USER_AGENT: '' });
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /SEC_USER_AGENT/);
    const done = await run(['all', '--from', 'edgar', '--queries', '"website development agreement"'], { ...env, SEC_USER_AGENT: 'Test Student test@example.edu' });
    assert.equal(done.code, 0, done.stderr + done.stdout);
    assert.match(done.stdout, /3 matching exhibits, 2 new, 1 duplicate texts/);
    assert.deepEqual([...agents], ['Test Student test@example.edu']);
    assert.ok(sec.includes('/archive/2074652/000207465225000002/ex10_2website.htm'));
    assert.match(done.stdout, /1 contracts screened out by gpt-6.1-sol/);
    assert.equal(calls.filter(c => c.vendor === 'anthropic').length, 1, 'the hourly contract never reaches the second model');
    const id = fs.readdirSync(cases).find(f => f.startsWith('edgar-venyra'));
    const written = JSON.parse(fs.readFileSync(path.join(cases, id, 'case.json'), 'utf8'));
    assert.equal(written.origin.source, 'sec-edgar');
    assert.match(written.origin.url, /ex10_2website\.htm$/);
    assert.deepEqual(written.gold.milestones.map(m => m.amount), ['1000', '2000']);
    const sent = fs.readFileSync(path.join(tmp, 'private/cases', `${id}.txt`), 'utf8');
    assert.match(sent, /^Contract file: Venyra Corp ex10_2website\.txt\./);
    assert.match(sent, /Signed by the parties/);
    const { loadCases } = require('../scripts/lib/cases.cjs');
    assert.deepEqual(loadCases(cases).report.find(r => r.id === id).problems, []);
    const report = JSON.parse(fs.readFileSync(path.join(work, 'report.json'), 'utf8'));
    assert.match(JSON.stringify(report.report), /not read: gpt-6.1-sol found it does not fit/);
    // A teammate without the texts rebuilds them from the filing, checked against the fingerprint.
    const textFile = path.join(tmp, 'private/cases', `${id}.txt`);
    fs.rmSync(textFile);
    const restored = await run(['restore'], { ...env, SEC_USER_AGENT: 'Test Student test@example.edu' });
    assert.equal(restored.code, 0, restored.stderr + restored.stdout);
    assert.match(restored.stdout, /1 real-contract cases: 0 texts already in place, 1 rebuilt/);
    assert.equal(fs.readFileSync(textFile, 'utf8'), sent);
    fs.rmSync(textFile);
    changed = true;
    const differs = await run(['restore'], { ...env, SEC_USER_AGENT: 'Test Student test@example.edu' });
    assert.notEqual(differs.code, 0);
    assert.match(differs.stdout, new RegExp(`Not saved, the rebuilt text differs.*${id}`));
    assert.equal(fs.existsSync(textFile), false);
  } finally {
    edgar.close(); models.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('EDGAR exhibits become plain text with entities and table cells kept readable', () => {
  assert.equal(htmlToText('<p>Fee:&nbsp;$1,000 &amp; costs&#8217;</p><script>x()</script><div>Next</div>'), "Fee: $1,000 & costs\u2019\nNext");
});

test('one agreement, one case: repeats are skipped, a template stays together in development, stale cases go', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dedupe-'));
  const cases = path.join(tmp, 'cases'), work = path.join(tmp, 'edgar'), priv = path.join(tmp, 'private/cases');
  for (const d of [cases, path.join(work, 'texts'), path.join(work, 'gold'), priv]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const caseFile = (id, source, amounts) => {
    fs.mkdirSync(path.join(cases, id), { recursive: true });
    fs.writeFileSync(path.join(priv, `${id}.txt`), `Contract file: ${id}.txt.\n\nSome other wording entirely.`);
    fs.writeFileSync(path.join(cases, id, 'case.json'), JSON.stringify({ id, split: 'development', origin: { kind: 'real', source },
      agreement: `private:${id}.txt`, currency: 'USD', gold: { name: 'X', milestones: amounts.map((a, i) => ({ title: `Step ${i + 1}`, amount: a })),
        reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] }, answers: { default: 'Use the agreement.' }, reviewers: ['r'] }));
  };
  caseFile('cuad-acme-site', 'cuad-v1', ['12000', '36000']);
  caseFile('edgar-stale', 'sec-edgar', ['1', '2']);
  const candidates = [{ id: 'edgar-acme-copy' }, { id: 'edgar-other' }, { id: 'edgar-other-2' }];
  fs.writeFileSync(path.join(work, 'candidates.json'), JSON.stringify({ source: {}, contracts: 2, candidates }));
  // edgar-acme-copy repeats the CUAD case's amounts; edgar-other is a different agreement.
  const otherText = TEXT.replace('$48,000', '$60,000').replace('$12,000', '$20,000').replace('$36,000', '$40,000');
  const otherReading = { ...READING, name: 'Other', total: { amount: '60000', quote: 'a total fee of $60,000' }, milestones: [
    { ...READING.milestones[0], amount: '20000', quote: 'Payment of $20,000 is due upon approval of the design' },
    { ...READING.milestones[1], amount: '40000', quote: 'The remaining $40,000 is due upon launch' }] };
  // edgar-other-2 is the same template as edgar-other with other amounts.
  const secondText = otherText.replace('$60,000', '$90,000').replace('$20,000', '$30,000').replace('$40,000', '$60,000');
  const secondReading = { ...otherReading, total: { amount: '90000', quote: 'a total fee of $90,000' }, milestones: [
    { ...otherReading.milestones[0], amount: '30000', quote: 'Payment of $30,000 is due upon approval of the design' },
    { ...otherReading.milestones[1], amount: '60000', quote: 'The remaining $60,000 is due upon launch' }] };
  const texts = { 'edgar-acme-copy': TEXT, 'edgar-other': otherText, 'edgar-other-2': secondText };
  const readings = { 'edgar-acme-copy': READING, 'edgar-other': otherReading, 'edgar-other-2': secondReading };
  for (const { id } of candidates) {
    fs.writeFileSync(path.join(work, 'texts', `${id}.txt`), texts[id]);
    for (const model of ['claude-opus-5-5', 'gpt-6.1-sol']) fs.writeFileSync(path.join(work, 'gold', `${id}.${model}.json`),
      JSON.stringify({ model, reading: readings[id] }));
  }
  const result = await run(['write', '--from', 'edgar'], { EDGAR_DIR: work, ACCORD_CASES_DIR: cases });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Wrote 0 final and 2 development cases\. 1 duplicate\(s\) skipped \(same amounts as another case\)\. 1 older case\(s\) from this source removed/);
  assert.deepEqual(fs.readdirSync(cases).filter(f => f !== 'rates.json').sort(), ['cuad-acme-site', 'edgar-other', 'edgar-other-2']);
  assert.deepEqual(report_sameTemplate(work), ['edgar-other-2']);
  const report = JSON.parse(fs.readFileSync(path.join(work, 'report.json'), 'utf8')).report;
  assert.equal(report.find(r => r.id === 'edgar-acme-copy').duplicateOf, 'cuad-acme-site');
  assert.equal(JSON.parse(fs.readFileSync(path.join(cases, 'edgar-other-2', 'case.json'), 'utf8')).split, 'development');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a case keeps its split when more contracts are added later', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stable-'));
  const cases = path.join(tmp, 'cases'), work = path.join(tmp, 'edgar');
  for (const d of [cases, path.join(work, 'texts'), path.join(work, 'gold')]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const make = (id, n) => {
    const text = `Contract file: ${id}.txt.\n\nAgreement ${id} number ${n}. ` + 'Unique clause '.repeat(n) + ` The total fee is $${n}00. $${n}00 is payable upon launch.`;
    fs.writeFileSync(path.join(work, 'texts', `${id}.txt`), text);
    const reading = { fits: true, name: id, currency: 'USD', total: { amount: `${n}00`, quote: `The total fee is $${n}00` },
      milestones: [{ title: 'Launch', amount: `${n}00`, quote: `$${n}00 is payable upon launch`, percent: null }],
      reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] };
    for (const model of ['claude-opus-5-5', 'gpt-6.1-sol']) fs.writeFileSync(path.join(work, 'gold', `${id}.${model}.json`), JSON.stringify({ model, reading }));
    return { id };
  };
  const ids = Array.from({ length: 6 }, (_, i) => make(`edgar-c${i + 1}`, (i + 1) * 7));
  const splits = () => Object.fromEntries(fs.readdirSync(cases).filter(f => f.startsWith('edgar-'))
    .map(f => [f, JSON.parse(fs.readFileSync(path.join(cases, f, 'case.json'), 'utf8')).split]));
  const env = { EDGAR_DIR: work, ACCORD_CASES_DIR: cases };
  fs.writeFileSync(path.join(work, 'candidates.json'), JSON.stringify({ source: {}, candidates: ids.slice(0, 4) }));
  assert.equal((await run(['write', '--from', 'edgar', '--final', '2'], env)).code, 0);
  const first = splits();
  assert.equal(Object.values(first).filter(x => x === 'final').length, 2);
  fs.writeFileSync(path.join(work, 'candidates.json'), JSON.stringify({ source: {}, candidates: ids }));
  assert.equal((await run(['write', '--from', 'edgar', '--final', '3'], env)).code, 0);
  const second = splits();
  for (const [id, split] of Object.entries(first)) assert.equal(second[id], split, `${id} kept its split`);
  assert.equal(Object.values(second).filter(x => x === 'final').length, 3);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('an EDGAR filing that only describes an agreement is not a contract; its exhibit is', () => {
  const exhibit = 'Contract file: Unity Forge Inc unit_ex102.txt.\n\nEX-10.2\n2\nunit_ex102.htm\nSOFTWARE DEVELOPMENT AGREEMENT';
  const filing = 'Contract file: Golf fs1a2.txt.\n\nS-1/A\n1\nfs1a2.htm\nREGISTRATION STATEMENT ... the Company agreed to pay $7,500 upon execution.';
  assert.equal(edgarDocType(exhibit), 'EX-10.2');
  assert.equal(isFilingBody(exhibit), false);
  assert.equal(edgarDocType(filing), 'S-1/A');
  assert.equal(isFilingBody(filing), true);
  assert.equal(isFilingBody('Contract file: x.txt.\n\nWEBSITE AGREEMENT\nThe Client pays $500.'), false, 'no type line: judged by the readings');
});

test('review decisions and filers: an excluded contract is left out, one company never sits on both sides, an unscorable review period is marked', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-'));
  const cases = path.join(tmp, 'cases'), work = path.join(tmp, 'edgar');
  for (const d of [cases, path.join(work, 'texts'), path.join(work, 'gold')]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const make = (id, n, cik) => {
    const text = `Contract file: ${id}.txt.\n\nAgreement ${id}. ` + `Clause ${id} `.repeat(30) + ` The total fee is $${n}00. $${n}00 is payable upon launch.`;
    fs.writeFileSync(path.join(work, 'texts', `${id}.txt`), text);
    const reading = { fits: true, name: id, currency: 'USD', total: { amount: `${n}00`, quote: `The total fee is $${n}00` },
      milestones: [{ title: 'Launch', amount: `${n}00`, quote: `$${n}00 is payable upon launch`, percent: null }],
      reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] };
    for (const model of ['claude-opus-5-5', 'gpt-6.1-sol']) fs.writeFileSync(path.join(work, 'gold', `${id}.${model}.json`), JSON.stringify({ model, reading }));
    return { id, url: `https://www.sec.gov/Archives/edgar/data/${cik}/0001/${id}.htm` };
  };
  const candidates = [make('edgar-a1', 11, 500), make('edgar-a2', 13, 500), make('edgar-b', 17, 600), make('edgar-c', 19, 700), make('edgar-d', 23, 800)];
  const env = { EDGAR_DIR: work, ACCORD_CASES_DIR: cases };
  const splits = () => Object.fromEntries(fs.readdirSync(cases).filter(f => f.startsWith('edgar-'))
    .map(f => [f, JSON.parse(fs.readFileSync(path.join(cases, f, 'case.json'), 'utf8')).split]));
  // First write without the filer rule's effect: edgar-a1 development, edgar-a2 final (as before the review).
  fs.writeFileSync(path.join(work, 'candidates.json'), JSON.stringify({ source: {}, candidates }));
  assert.equal((await run(['write', '--from', 'edgar', '--final', '2'], env)).code, 0);
  const caseFile = id => path.join(cases, id, 'case.json');
  const setSplit = (id, split) => fs.writeFileSync(caseFile(id), JSON.stringify({ ...JSON.parse(fs.readFileSync(caseFile(id), 'utf8')), split }));
  setSplit('edgar-a1', 'development'); setSplit('edgar-a2', 'final'); setSplit('edgar-b', 'final'); setSplit('edgar-c', 'final'); setSplit('edgar-d', 'development');
  fs.writeFileSync(path.join(cases, 'review-decisions.json'), JSON.stringify({
    excluded: { 'edgar-b': 'Not a staged service agreement.' }, reviewPeriodNotScored: { 'edgar-c': 'Three business days.' } }));
  const result = await run(['write', '--from', 'edgar', '--final', '2'], env);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /1 excluded after review/);
  assert.deepEqual(splits(), { 'edgar-a1': 'development', 'edgar-a2': 'development', 'edgar-c': 'final', 'edgar-d': 'development' });
  const c = JSON.parse(fs.readFileSync(caseFile('edgar-c'), 'utf8'));
  assert.equal(c.gold.reviewPeriodScored, false);
  assert.equal(c.gold.reviewPeriodNote, 'Three business days.');
  // The check finds one company on both sides even without the texts.
  const { crossSplitDuplicates, filer } = require('../scripts/lib/cases.cjs');
  assert.equal(filer(candidates[0].url), 'cik:500');
  const found = crossSplitDuplicates([{ id: 'x', split: 'development', origin: { url: candidates[0].url }, gold: { milestones: [{ title: 'a', amount: '1' }] }, currency: 'USD' },
    { id: 'y', split: 'final', origin: { url: candidates[1].url }, gold: { milestones: [{ title: 'b', amount: '2' }] }, currency: 'USD' }]);
  assert.deepEqual(found.map(f => [f.development, f.final, f.sameFiler]), [['x', 'y', true]]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a case whose text differs from the fingerprint the gold rules were written for fails the check', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fingerprint-'));
  const cases = path.join(tmp, 'cases'), priv = path.join(tmp, 'private/cases');
  for (const d of [path.join(cases, 'cuad-x'), priv]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const text = 'Contract file: x.txt.\n\nPay $100 on launch.';
  fs.writeFileSync(path.join(priv, 'cuad-x.txt'), text + ' Edited.');
  fs.writeFileSync(path.join(cases, 'cuad-x', 'case.json'), JSON.stringify({ id: 'cuad-x', split: 'development', origin: { kind: 'real', source: 'cuad-v1' },
    agreement: 'private:cuad-x.txt', textSha256: require('node:crypto').createHash('sha256').update(text).digest('hex'), currency: 'USD',
    gold: { name: 'X', milestones: [{ title: 'Launch', amount: '100' }], reviewPeriodDays: null, changeRequestLimit: null, unsupportedTerms: [] },
    answers: { default: 'Use the agreement.' }, reviewers: ['r'] }));
  const { loadCases } = require('../scripts/lib/cases.cjs');
  const { report } = loadCases(cases);
  assert.match(report[0].problems.join(), /differs from the version the gold rules were written for/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
