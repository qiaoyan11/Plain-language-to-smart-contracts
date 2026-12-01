#!/usr/bin/env node
// Real-contract cases from CUAD v1 (510 public EDGAR contracts, CC BY 4.0). Each contract is cut
// to the text the app's upload step would send to Agent 1 (frontend/src/lib/contractFile.ts), so
// a case shows Agent 1 exactly what a user's upload would. Two strong models from different
// vendors then read that text independently. A contract becomes a case only when both say it is
// a milestone escrow, every amount is quoted word for word from the text, the amounts add up, and
// the two readings agree. Nobody edits the gold rules by hand. See data/cases/README.md.
//   npm run cases:cuad -- prepare
//   npm run cases:cuad -- gold --limit 5
//   npm run cases:cuad -- write --final 15
// Preparing the texts needs Node 22.18 or later, which loads the app's TypeScript upload code
// directly; reading and writing work on any supported Node.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { parseUnits, formatUnits } = require('ethers');
const { readEnvFile } = require('../backend/sepolia.cjs');
const { readRates, ROOT } = require('./lib/cases.cjs');

const CUAD_REPO = 'https://github.com/TheAtticusProject/cuad.git';
const SOURCE_ID = 'cuad-v1';
const WORK = process.env.CUAD_DIR ? path.resolve(process.env.CUAD_DIR) : path.join(ROOT, 'data', 'private', 'cuad');
const CASES = process.env.ACCORD_CASES_DIR ? path.resolve(process.env.ACCORD_CASES_DIR) : path.join(ROOT, 'data', 'cases');
const PRIVATE_CASES = process.env.ACCORD_CASES_DIR ? path.join(CASES, '..', 'private', 'cases') : path.join(ROOT, 'data', 'private', 'cases');
const DEFAULT_MODELS = ['anthropic:claude-opus-5-5', 'openai:gpt-6.1-sol'];
const MESSAGE_LIMIT = 20000;

// ------------------------------------------------------------------ Choosing contracts

const SERVICE = /servic|consult|develop|outsourc|maintenance|hosting|marketing|promotion|sponsor|endorse/i;
const PAYMENT = /milestone|upon (?:completion|acceptance|delivery)|payable (?:upon|on|within)|instal(?:l)?ments?|deliverables?/i;
const MONEY = /\$\s?\d[\d,]*(?:\.\d+)?|\bUSD\s?\d|\d[\d,]*\s?(?:dollars|US\$)/i;

/** A first, cheap filter: service-type title, payment-event words and a money amount. */
function isCandidate(title, text) {
  return SERVICE.test(title) && PAYMENT.test(text) && MONEY.test(text);
}

function caseId(title, taken) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');
  let id = `cuad-${slug || 'contract'}`, n = 2;
  while (taken.has(id)) id = `cuad-${slug.slice(0, 46)}-${n++}`;
  taken.add(id);
  return id;
}

let uploadModule = null;
async function uploadText(title, raw) {
  if (!uploadModule) {
    try { uploadModule = await import(path.join(ROOT, 'frontend/src/lib/contractFile.ts')); }
    catch { throw new Error(`Preparing the texts needs Node 22.18 or later (this is ${process.version}); it reuses the app's upload code. Install Node 24 LTS from nodejs.org and run it again.`); }
  }
  const upload = uploadModule;
  const tidy = upload.tidy(raw);
  const fitted = upload.condense(tidy);
  const message = upload.contractMessage({ name: `${title}.txt`, kind: 'text', text: fitted.text,
    fullLength: tidy.length, condensed: fitted.condensed });
  return { message, fullLength: tidy.length, condensed: fitted.condensed };
}

function sha256File(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function fetchCuad() {
  const repo = path.join(WORK, 'repo');
  if (!fs.existsSync(path.join(repo, 'data.zip'))) {
    fs.mkdirSync(WORK, { recursive: true });
    execFileSync('git', ['clone', '--depth', '1', '-q', CUAD_REPO, repo], { stdio: 'inherit' });
  }
  const json = path.join(WORK, 'CUADv1.json');
  if (!fs.existsSync(json)) {
    try { execFileSync('unzip', ['-o', '-q', path.join(repo, 'data.zip'), 'CUADv1.json', '-d', WORK]); }
    catch { execFileSync('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extract("CUADv1.json", sys.argv[2])', path.join(repo, 'data.zip'), WORK]); }
  }
  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { json, source: { repo: CUAD_REPO, commit, dataZipSha256: sha256File(path.join(repo, 'data.zip')) } };
}

async function prepare({ sourceJson } = {}) {
  const { json, source } = sourceJson ? { json: sourceJson, source: { file: sourceJson } } : fetchCuad();
  const contracts = JSON.parse(fs.readFileSync(json, 'utf8')).data;
  const taken = new Set(), candidates = [];
  fs.mkdirSync(path.join(WORK, 'texts'), { recursive: true });
  for (const contract of contracts) {
    const raw = contract.paragraphs?.[0]?.context ?? '';
    if (!isCandidate(contract.title, raw)) continue;
    const { message, fullLength, condensed } = await uploadText(contract.title, raw);
    if (message.length > MESSAGE_LIMIT) continue;
    const id = caseId(contract.title, taken);
    fs.writeFileSync(path.join(WORK, 'texts', `${id}.txt`), message);
    candidates.push({ id, title: contract.title, fullLength, sentLength: message.length, condensed });
  }
  fs.writeFileSync(path.join(WORK, 'candidates.json'), JSON.stringify({ source, contracts: contracts.length, candidates }, null, 1) + '\n');
  return { contracts: contracts.length, candidates };
}

// ------------------------------------------------------------------ Two independent readings

const GOLD_INSTRUCTIONS = `You read a service agreement for a test of a contract-reading assistant. Your answer is the
"gold" reading: the payment rules a careful lawyer would take from the text below. A program checks
every number you give against the text, and a second reader from another company reads the same text
on its own. Read only the text you are given; it may be shortened, with left-out parts marked […].

The app turns an agreement into an escrow: the client deposits the whole fee once, and each
payment is released to the provider at one event (signing, a delivery, an acceptance, a completion).

Set "fits" to true only if ALL of these hold:
- One client pays one provider for services or deliverables.
- The fee is a fixed amount paid in 1 to 5 payments, each tied to an event. Amounts are written as
  money, or as percentages of a fee that is written as money.
- Every amount of those payments is visible in the text (not redacted like [***]).
Set "fits" to false for: hourly, daily or time-and-materials billing as the main fee; monthly or
other recurring fees; royalties, revenue shares, commissions or per-unit prices; amounts that depend
on future volume; payments from the provider to the client; more than five payments; or a schedule
you cannot read in full from this text.

Answer with one JSON object and nothing else:
{
  "fits": true,
  "reason": "one short sentence",
  "name": "a short project name, under 80 characters",
  "currency": "ISO code of the payments as written, for example USD; ETH for ether",
  "total": {"amount": "48000", "quote": "text copied exactly from the agreement that states the total"},
  "milestones": [
    {"title": "short description of the event that releases this payment",
     "amount": "12000",
     "quote": "text copied exactly from the agreement that states this payment",
     "percent": null}
  ],
  "reviewPeriodDays": null,
  "reviewQuote": null,
  "changeRequestLimit": null,
  "unsupportedTerms": ["short English phrases"]
}

Rules for the fields:
- milestones: in payment order. "amount" is a plain decimal string: no currency sign, no commas.
- "quote" is copied character for character from the text and contains the amount's digits as
  written (for example "$12,000"). When the agreement gives a percentage of the written total
  instead, quote the percentage, set "percent" to its number (for example "30"), and give the
  amount computed from the total.
- "total": the total fee if the text states it, with its quote; otherwise null. The milestone
  amounts must add up exactly to the total.
- reviewPeriodDays: only when the text says a delivery counts as accepted (or payment becomes due)
  if the client does not reject it within a number of days; then copy that sentence into
  "reviewQuote". Otherwise null.
- changeRequestLimit: the number of times the client may reject or ask for changes before the
  deemed acceptance applies, only together with reviewPeriodDays; otherwise null.
- unsupportedTerms: payment-related terms an escrow cannot enforce, such as refunds, termination
  fees, late fees or interest, expense reimbursement, hourly extras, deadlines with penalties.
  Merge terms of the same kind; at most six; empty list if none.
- When "fits" is false, still give "reason"; the other fields may be null.`;

function parseModelJson(text) {
  const body = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = body.indexOf('{'), end = body.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON object in the answer');
  return JSON.parse(body.slice(start, end + 1));
}

function settings() {
  const file = readEnvFile(path.join(ROOT, '.env'));
  const get = name => String(process.env[name] || file[name] || '').trim();
  return {
    anthropic: { key: get('ANTHROPIC_API_KEY'), base: (get('ANTHROPIC_BASE_URL') || 'https://api.anthropic.com').replace(/\/+$/, '') },
    openai: { key: get('OPENAI_API_KEY'), base: (get('GOLD_OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '') },
  };
}

async function post(url, headers, body, timeoutMs) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      if (attempt < 2) { await new Promise(r => setTimeout(r, 3000)); continue; }
      throw new Error(`no answer: ${error.cause?.code || error.name}`);
    }
    const data = await response.json().catch(() => null);
    if ([429, 500, 502, 503, 529].includes(response.status) && attempt < 3) { await new Promise(r => setTimeout(r, 5000 * attempt)); continue; }
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${data?.error?.message ?? JSON.stringify(data)?.slice(0, 200)}`);
    return data;
  }
}

/** One reading by one model; returns { text, usage }. Keys are never written to disk. */
async function read(model, message, config, { timeoutMs = 300000 } = {}) {
  const [vendor, name] = model.split(':');
  if (vendor === 'anthropic') {
    if (!config.anthropic.key) throw new Error('Add ANTHROPIC_API_KEY to .env');
    const data = await post(`${config.anthropic.base}/v1/messages`,
      { 'x-api-key': config.anthropic.key, 'anthropic-version': '2023-06-01' },
      { model: name, max_tokens: 16000, system: GOLD_INSTRUCTIONS, messages: [{ role: 'user', content: message }] }, timeoutMs);
    const text = (data.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
    return { text, usage: { input: data.usage?.input_tokens ?? 0, output: data.usage?.output_tokens ?? 0 } };
  }
  if (vendor === 'openai') {
    if (!config.openai.key) throw new Error('Add OPENAI_API_KEY to .env');
    const data = await post(`${config.openai.base}/chat/completions`, { Authorization: `Bearer ${config.openai.key}` },
      { model: name, messages: [{ role: 'system', content: GOLD_INSTRUCTIONS }, { role: 'user', content: message }],
        response_format: { type: 'json_object' } }, timeoutMs);
    return { text: data.choices?.[0]?.message?.content ?? '', usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 } };
  }
  throw new Error(`Unknown model "${model}"; use anthropic:<model> or openai:<model>`);
}

const label = model => model.split(':')[1].replace(/[^A-Za-z0-9._-]/g, '_');

async function gold({ models = DEFAULT_MODELS, limit = Infinity, ids = null, jobs = 3, config = settings() } = {}) {
  const { candidates } = JSON.parse(fs.readFileSync(path.join(WORK, 'candidates.json'), 'utf8'));
  const chosen = candidates.filter(c => !ids || ids.includes(c.id)).slice(0, limit);
  fs.mkdirSync(path.join(WORK, 'gold'), { recursive: true });
  const work = chosen.flatMap(c => models.map(model => ({ c, model, file: path.join(WORK, 'gold', `${c.id}.${label(model)}.json`) })))
    .filter(w => !fs.existsSync(w.file));
  const usage = {};
  let next = 0, failed = 0;
  const worker = async () => {
    while (next < work.length) {
      const { c, model, file } = work[next++];
      const message = fs.readFileSync(path.join(WORK, 'texts', `${c.id}.txt`), 'utf8');
      try {
        const { text, usage: u } = await read(model, message, config);
        const entry = { model, at: new Date().toISOString(), usage: u, text };
        try { entry.reading = parseModelJson(text); } catch (error) { entry.error = error.message; }
        fs.writeFileSync(file, JSON.stringify(entry, null, 1) + '\n');
        usage[model] = { input: (usage[model]?.input ?? 0) + u.input, output: (usage[model]?.output ?? 0) + u.output };
        console.log(`${c.id}  ${label(model)}  ${entry.reading ? (entry.reading.fits ? 'fits' : 'does not fit') : 'unreadable answer'}`);
      } catch (error) {
        failed++;
        console.log(`${c.id}  ${label(model)}  failed: ${error.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  return { asked: work.length, failed, usage };
}

// ------------------------------------------------------------------ Checking the readings

const norm = s => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/;
const units = amount => parseUnits(amount, 18);
const numbersIn = quote => (norm(quote).match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
  .map(n => n.replace(/,/g, '')).filter(n => DECIMAL.test(n.replace(/^0+(?=\d)/, '')))
  .map(n => units(n.replace(/^0+(?=\d)/, '')));

/**
 * Checks one model's reading against the text. Returns { ok, problems, gold } where gold is in the
 * case format. Every amount must be quoted from the text (or be a quoted percentage of a quoted
 * total), and the payments must add up to the total.
 */
function verifyReading(reading, text, rates) {
  const problems = [], need = (ok, message) => { if (!ok) problems.push(message); };
  if (!reading || typeof reading !== 'object') return { ok: false, problems: ['no reading'] };
  if (reading.fits !== true) return { ok: false, problems: [`does not fit: ${reading.reason ?? 'no reason given'}`] };
  const body = norm(text);
  const quoted = q => typeof q === 'string' && norm(q).length >= 3 && body.includes(norm(q));
  const currency = String(reading.currency ?? '').toUpperCase();
  need(currency === 'ETH' || Object.hasOwn(rates, currency), `currency "${reading.currency}" has no fixed rate`);
  const ms = Array.isArray(reading.milestones) ? reading.milestones : [];
  need(ms.length >= 1 && ms.length <= 5, 'needs 1 to 5 payments');
  let total = null;
  if (reading.total) {
    const t = reading.total;
    need(typeof t.amount === 'string' && DECIMAL.test(t.amount), 'total amount is not a decimal');
    need(quoted(t.quote), 'total quote is not in the text');
    if (DECIMAL.test(t.amount ?? '') && quoted(t.quote)) {
      need(numbersIn(t.quote).some(n => n === units(t.amount)), 'total quote does not contain the total');
      total = units(t.amount);
    }
  }
  let sum = 0n;
  for (const [i, m] of ms.entries()) {
    const n = i + 1;
    need(typeof m?.title === 'string' && m.title.trim() && m.title.length <= 120, `payment ${n} needs a title`);
    if (!(typeof m?.amount === 'string' && DECIMAL.test(m.amount) && units(m.amount) > 0n)) { need(false, `payment ${n} amount is not a positive decimal`); continue; }
    const amount = units(m.amount);
    sum += amount;
    if (!quoted(m.quote)) { need(false, `payment ${n} quote is not in the text`); continue; }
    if (m.percent !== null && m.percent !== undefined && m.percent !== '') {
      const pct = String(m.percent).replace(/%$/, '');
      need(DECIMAL.test(pct) && new RegExp(`(?<![\\d.])${pct.replace('.', '\\.')}\\s*(?:%|percent)`, 'i').test(norm(m.quote)),
        `payment ${n} quote does not state ${m.percent}%`);
      need(total !== null, `payment ${n} is a percentage but the total is not quoted`);
      if (DECIMAL.test(pct) && total !== null) need(amount * 100n * 10n ** 18n === total * units(pct), `payment ${n} is not ${pct}% of the total`);
    } else {
      need(numbersIn(m.quote).some(x => x === amount), `payment ${n} quote does not contain ${m.amount}`);
    }
  }
  if (total !== null) need(sum === total, `payments add up to ${formatUnits(sum, 18)}, not the total ${reading.total.amount}`);
  const days = reading.reviewPeriodDays;
  const review = days === null || days === undefined ? null : days;
  if (review !== null) {
    need(typeof review === 'number' && review > 0 && review <= 90, 'review period must be 1 to 90 days');
    need(quoted(reading.reviewQuote), 'review period quote is not in the text');
  }
  const limit = reading.changeRequestLimit ?? null;
  need(limit === null || (review !== null && Number.isInteger(limit) && limit >= 0 && limit <= 20), 'change-request limit needs a review period and must be 0 to 20');
  const unsupported = Array.isArray(reading.unsupportedTerms) ? reading.unsupportedTerms.filter(t => typeof t === 'string' && t.trim()) : [];
  const name = typeof reading.name === 'string' && reading.name.trim() ? reading.name.trim().slice(0, 120) : null;
  need(name, 'needs a name');
  if (problems.length) return { ok: false, problems };
  return { ok: true, problems, gold: { name, currency,
    milestones: ms.map(m => ({ title: m.title.trim(), amount: formatUnits(units(m.amount), 18).replace(/\.0$/, '') })),
    reviewPeriodDays: review, changeRequestLimit: limit, unsupportedTerms: unsupported.map(t => t.trim()) } };
}

/** Whether two checked readings give the same rules. Titles and wording may differ. */
function agree(a, b) {
  const differences = [];
  if (a.currency !== b.currency) differences.push(`currency ${a.currency} vs ${b.currency}`);
  if (a.milestones.length !== b.milestones.length) differences.push(`${a.milestones.length} vs ${b.milestones.length} payments`);
  else a.milestones.forEach((m, i) => { if (units(m.amount) !== units(b.milestones[i].amount)) differences.push(`payment ${i + 1}: ${m.amount} vs ${b.milestones[i].amount}`); });
  if ((a.reviewPeriodDays ?? null) !== (b.reviewPeriodDays ?? null)) differences.push(`review period ${a.reviewPeriodDays} vs ${b.reviewPeriodDays}`);
  if ((a.changeRequestLimit ?? null) !== (b.changeRequestLimit ?? null)) differences.push(`change requests ${a.changeRequestLimit} vs ${b.changeRequestLimit}`);
  if ((a.unsupportedTerms.length > 0) !== (b.unsupportedTerms.length > 0)) differences.push('one lists unenforceable terms, the other none');
  return differences;
}

// ------------------------------------------------------------------ Writing the cases

const order = id => createHash('sha256').update(`cuad-split:${id}`).digest('hex');
const money = (currency, amount) => `${currency} ${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 18 })}`;

function answers(g) {
  const total = formatUnits(g.milestones.reduce((s, m) => s + units(m.amount), 0n), 18).replace(/\.0$/, '');
  const words = ['One payment', 'Two payments', 'Three payments', 'Four payments', 'Five payments'][g.milestones.length - 1];
  return {
    default: 'Please use what the agreement says.',
    milestones: `${words}: ${g.milestones.map(m => `${money(g.currency, m.amount)} for ${m.title}`).join('; ')}.`,
    totalAmountWei: `The total is ${money(g.currency, total)}.`,
    reviewPeriodSeconds: g.reviewPeriodDays ? `${g.reviewPeriodDays} days.` : 'There is no review period.',
    unsupportedTerms: 'Those terms stay in our written agreement; the contract only needs to hold the milestone payments.',
  };
}

function write({ models = DEFAULT_MODELS, final = 15 } = {}) {
  const { candidates, source } = JSON.parse(fs.readFileSync(path.join(WORK, 'candidates.json'), 'utf8'));
  const rates = readRates(CASES);
  const frozenFile = path.join(CASES, 'FROZEN.json');
  const frozen = fs.existsSync(frozenFile) ? new Set(Object.keys(JSON.parse(fs.readFileSync(frozenFile, 'utf8')).cases ?? {})) : new Set();
  const report = [], accepted = [];
  for (const c of candidates) {
    const files = models.map(model => path.join(WORK, 'gold', `${c.id}.${label(model)}.json`));
    if (!files.every(f => fs.existsSync(f))) continue;
    const text = fs.readFileSync(path.join(WORK, 'texts', `${c.id}.txt`), 'utf8');
    const checks = files.map(f => { const e = JSON.parse(fs.readFileSync(f, 'utf8')); return e.reading ? verifyReading(e.reading, text, rates) : { ok: false, problems: [e.error ?? 'no reading'] }; });
    const row = { id: c.id, title: c.title, readings: checks.map((r, i) => ({ model: models[i], ok: r.ok, problems: r.problems })) };
    if (checks.every(r => r.ok)) {
      row.differences = agree(checks[0].gold, checks[1].gold);
      if (!row.differences.length) { row.accepted = true; accepted.push({ c, gold: checks[0].gold }); }
    }
    report.push(row);
  }
  accepted.sort((x, y) => order(x.c.id).localeCompare(order(y.c.id)));
  const finalCount = Math.min(final, Math.floor(accepted.length / 2));
  const written = { final: 0, development: 0, skipped: [] };
  fs.mkdirSync(PRIVATE_CASES, { recursive: true });
  accepted.forEach(({ c, gold: g }, i) => {
    const folder = path.join(CASES, c.id), file = path.join(folder, 'case.json');
    if (frozen.has(c.id)) { written.skipped.push(`${c.id} (frozen)`); return; }
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).origin?.source !== SOURCE_ID) { written.skipped.push(`${c.id} (not a CUAD case)`); return; }
    const split = i < finalCount ? 'final' : 'development';
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(path.join(WORK, 'texts', `${c.id}.txt`), path.join(PRIVATE_CASES, `${c.id}.txt`));
    fs.writeFileSync(file, JSON.stringify({
      id: c.id, split, origin: { kind: 'real', source: SOURCE_ID, document: c.title },
      agreement: `private:${c.id}.txt`, currency: g.currency,
      gold: { name: g.name, milestones: g.milestones, reviewPeriodDays: g.reviewPeriodDays, changeRequestLimit: g.changeRequestLimit, unsupportedTerms: g.unsupportedTerms },
      answers: answers(g),
      reviewers: models.map(m => `${label(m)} (independent reading; both agreed and every amount was checked against the text)`),
      goldMethod: 'two-model agreement',
    }, null, 2) + '\n');
    written[split]++;
  });
  const summary = { source, candidates: candidates.length, read: report.length,
    fitBoth: report.filter(r => r.readings.every(x => x.ok)).length, accepted: accepted.length, written };
  fs.writeFileSync(path.join(WORK, 'report.json'), JSON.stringify({ summary, report }, null, 1) + '\n');
  return summary;
}

// ------------------------------------------------------------------ Command line

function parseArgs(argv) {
  const [command, ...rest] = argv, flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    const key = arg.slice(2), value = rest[i + 1];
    if (['limit', 'jobs', 'final'].includes(key)) { flags[key] = Number(value); i++; }
    else if (['ids', 'models', 'source'].includes(key)) { flags[key] = value; i++; }
    else throw new Error(`Unknown option --${key}`);
  }
  return { command, flags };
}

function priceOf(model) {
  const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'experiments', 'prices.json'), 'utf8')).models;
  return prices[model.split(':')[1]] ?? null;
}

async function main(argv) {
  const { command, flags } = parseArgs(argv);
  const models = flags.models ? flags.models.split(',') : DEFAULT_MODELS;
  if (models.length !== 2) throw new Error('Give exactly two models, from different vendors.');
  if (command === 'prepare' || command === 'all') {
    const { contracts, candidates } = await prepare({ sourceJson: flags.source });
    console.log(`${contracts} CUAD contracts; ${candidates.length} candidates written to ${path.relative(ROOT, WORK)}/texts.`);
  }
  if (command === 'gold' || command === 'all') {
    const { asked, failed, usage } = await gold({ models, limit: flags.limit ?? Infinity, jobs: flags.jobs ?? 3,
      ids: flags.ids ? flags.ids.split(',') : null });
    console.log(`${asked} readings asked, ${failed} failed.`);
    for (const [model, u] of Object.entries(usage)) {
      const p = priceOf(model);
      const cost = p ? ` about $${((u.input * p.inputPerMillion + u.output * p.outputPerMillion) / 1e6).toFixed(2)}` : '';
      console.log(`  ${model}: ${u.input} input and ${u.output} output tokens${cost}`);
    }
  }
  if (command === 'write' || command === 'all') {
    const s = write({ models, final: flags.final ?? 15 });
    console.log(`${s.read} contracts with both readings; ${s.fitBoth} passed both checks; ${s.accepted} agreed.`);
    console.log(`Wrote ${s.written.final} final and ${s.written.development} development cases.${s.written.skipped.length ? ` Skipped: ${s.written.skipped.join(', ')}.` : ''}`);
    console.log(`Details: ${path.relative(ROOT, path.join(WORK, 'report.json'))}. Next: npm run cases:check`);
  }
  if (!['prepare', 'gold', 'write', 'all'].includes(command))
    throw new Error('Usage: npm run cases:cuad -- prepare | gold [--limit N] [--ids a,b] [--jobs N] [--models a,b] | write [--final N] | all');
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { isCandidate, caseId, uploadText, verifyReading, agree, answers, parseModelJson, prepare, gold, write, GOLD_INSTRUCTIONS };
