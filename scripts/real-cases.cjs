#!/usr/bin/env node
// Real-contract cases from two public sources: CUAD v1 (510 EDGAR contracts, CC BY 4.0) and SEC
// EDGAR full-text search. Each contract is cut to the text the app's upload step would send to
// Agent 1 (frontend/src/lib/contractFile.ts), so a case shows Agent 1 exactly what a user's upload
// would. Two strong models from different vendors then read that text independently. A contract
// becomes a case only when both say it is a milestone escrow, every amount is quoted word for word
// from the text, the amounts add up, and the two readings agree. Nobody edits the gold rules by
// hand. See data/cases/README.md.
//   npm run cases:cuad -- prepare | gold | write
//   npm run cases:edgar -- fetch | prepare | gold | write
//   npm run cases:restore     (a teammate rebuilds the texts the committed cases need)
// "prepare" and "restore" need Node 22.18 or later, which loads the app's TypeScript upload code
// directly; the other steps work on any supported Node.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { parseUnits, formatUnits } = require('ethers');
const { readEnvFile } = require('../backend/sepolia.cjs');
const { readRates, sameTemplate, filer, ROOT } = require('./lib/cases.cjs');

const SOURCES = {
  cuad: { id: 'cuad-v1', prefix: 'cuad', dirEnv: 'CUAD_DIR' },
  edgar: { id: 'sec-edgar', prefix: 'edgar', dirEnv: 'EDGAR_DIR' },
};
const CUAD_REPO = 'https://github.com/TheAtticusProject/cuad.git';
const workDir = from => process.env[SOURCES[from].dirEnv] ? path.resolve(process.env[SOURCES[from].dirEnv]) : path.join(ROOT, 'data', 'private', from);
const CASES = process.env.ACCORD_CASES_DIR ? path.resolve(process.env.ACCORD_CASES_DIR) : path.join(ROOT, 'data', 'cases');
const PRIVATE_CASES = process.env.ACCORD_CASES_DIR ? path.join(CASES, '..', 'private', 'cases') : path.join(ROOT, 'data', 'private', 'cases');
const DEFAULT_MODELS = ['anthropic:claude-opus-5-5', 'openai:gpt-6.1-sol'];
const MESSAGE_LIMIT = 20000;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function env() {
  const file = readEnvFile(path.join(ROOT, '.env'));
  return name => String(process.env[name] || file[name] || '').trim();
}

// ------------------------------------------------------------------ Choosing contracts

const SERVICE = /servic|consult|develop|outsourc|maintenance|hosting|marketing|promotion|sponsor|endorse/i;
const PAYMENT = /milestone|upon (?:completion|acceptance|delivery)|payable (?:upon|on|within)|instal(?:l)?ments?|deliverables?/i;
const MONEY = /\$\s?\d[\d,]*(?:\.\d+)?|\bUSD\s?\d|\d[\d,]*\s?(?:dollars|US\$)/i;

/** A first, cheap filter: service-type title, payment-event words and a money amount. */
function isCandidate(title, text) {
  return SERVICE.test(title) && PAYMENT.test(text) && MONEY.test(text);
}

function caseId(title, taken, prefix = 'cuad') {
  const room = 58 - prefix.length;
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, room).replace(/-+$/, '');
  let id = `${prefix}-${slug || 'contract'}`, n = 2;
  while (taken.has(id)) id = `${prefix}-${slug.slice(0, room - 4).replace(/-+$/, '')}-${n++}`;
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
const textHash = text => createHash('sha256').update(text).digest('hex');

function fetchCuad(work) {
  const repo = path.join(work, 'repo');
  if (!fs.existsSync(path.join(repo, 'data.zip'))) {
    fs.mkdirSync(work, { recursive: true });
    execFileSync('git', ['clone', '--depth', '1', '-q', CUAD_REPO, repo], { stdio: 'inherit' });
  }
  const json = path.join(work, 'CUADv1.json');
  if (!fs.existsSync(json)) {
    try { execFileSync('unzip', ['-o', '-q', path.join(repo, 'data.zip'), 'CUADv1.json', '-d', work]); }
    catch { execFileSync('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extract("CUADv1.json", sys.argv[2])', path.join(repo, 'data.zip'), work]); }
  }
  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { json, source: { repo: CUAD_REPO, commit, dataZipSha256: sha256File(path.join(repo, 'data.zip')) } };
}

// ------------------------------------------------------------------ SEC EDGAR full-text search

// Phrases for fixed-fee service work paid in stages. The first eight were the first search; the
// rest widen it. Documents already downloaded, and repeated texts, are skipped.
const EDGAR_QUERIES = ['"website development agreement"', '"web development agreement"', '"web design agreement"',
  '"software development agreement"', '"app development agreement"', '"application development agreement"',
  '"development services agreement"', '"statement of work" "milestone"',
  '"website design and development agreement"', '"web site development agreement"', '"website design agreement"',
  '"website development contract"', '"software development contract"', '"mobile application development agreement"',
  '"game development agreement"', '"design services agreement"', '"video production agreement"',
  '"independent contractor agreement" "website"', '"web design and development agreement"',
  '"software development services agreement"', '"website development services"'];
// Not searched: "milestone payment" or "upon completion" with "services", "development" or
// "consulting" agreement return thousands of hits, mostly drug licensing and retainers, which never
// fit a fixed-fee escrow (checked on CUAD).
const EDGAR_FORMS = '8-K,S-1,S-1/A,10-Q,10-K,10-12G,F-1';

/** Plain text from an EDGAR exhibit (HTML or text). */
function htmlToText(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|title)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function edgarSettings() {
  const get = env();
  const agent = get('SEC_USER_AGENT');
  if (!/\S+@\S+/.test(agent)) throw new Error('SEC asks every request to name who sends it. Add SEC_USER_AGENT="Your Name your@email" to .env.');
  return { agent, search: (get('EDGAR_SEARCH_URL') || 'https://efts.sec.gov/LATEST/search-index').replace(/\/+$/, ''),
    archive: (get('EDGAR_ARCHIVE_URL') || 'https://www.sec.gov/Archives/edgar/data').replace(/\/+$/, '') };
}

async function secGet(url, agent, as) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': agent, Accept: as === 'json' ? 'application/json' : 'text/html,text/plain' },
      signal: AbortSignal.timeout(30000) }).catch(error => ({ ok: false, status: 0, error }));
    await pause(150); // SEC allows at most 10 requests a second
    if (response.ok) return as === 'json' ? response.json() : response.text();
    if ([0, 429, 500, 502, 503].includes(response.status) && attempt < 3) { await pause(2000 * attempt); continue; }
    throw new Error(`${url}: ${response.status ? `HTTP ${response.status}` : response.error?.cause?.code || 'no answer'}`);
  }
}

/** Searches EDGAR and downloads each matching exhibit once into raw/. */
async function fetchEdgar({ queries = EDGAR_QUERIES, perQuery = 1000, forms = EDGAR_FORMS } = {}) {
  const work = workDir('edgar'), sec = edgarSettings();
  fs.mkdirSync(path.join(work, 'raw'), { recursive: true });
  const indexFile = path.join(work, 'fetched.json');
  const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : { documents: [] };
  const known = new Set(index.documents.map(d => d.key)), hashes = new Set(index.documents.map(d => d.sha256));
  let found = 0, added = 0, duplicates = 0, failed = 0;
  for (const query of queries) {
    const before = added;
    for (let from = 0; from < perQuery; from += 100) {
      const data = await secGet(`${sec.search}?q=${encodeURIComponent(query)}&forms=${encodeURIComponent(forms)}&from=${from}`, sec.agent, 'json');
      const hits = data?.hits?.hits ?? [];
      for (const hit of hits) {
        const [adsh, file] = String(hit._id ?? '').split(':');
        const cik = hit._source?.ciks?.[0];
        if (!adsh || !file || !cik || !/\.(htm|html|txt)$/i.test(file)) continue;
        found++;
        const key = `${adsh}:${file}`;
        if (known.has(key)) continue;
        known.add(key);
        const url = `${sec.archive}/${Number(cik)}/${adsh.replace(/-/g, '')}/${file}`;
        let text;
        try { text = htmlToText(await secGet(url, sec.agent, 'text')); } catch (error) { failed++; console.log(`  could not download ${url}: ${error.message}`); continue; }
        const sha256 = createHash('sha256').update(text.replace(/\s+/g, ' ')).digest('hex');
        if (hashes.has(sha256)) { duplicates++; continue; }
        hashes.add(sha256);
        const company = (hit._source?.display_names?.[0] ?? '').replace(/\s*\(CIK.*$/, '').trim();
        const name = `${company} ${file.replace(/\.[a-z]+$/i, '')}`.trim();
        const rawFile = `${createHash('sha256').update(key).digest('hex').slice(0, 16)}.txt`;
        fs.writeFileSync(path.join(work, 'raw', rawFile), text);
        index.documents.push({ key, url, company, form: hit._source?.form ?? null, filed: hit._source?.file_date ?? null, name, query, rawFile, sha256 });
        added++;
      }
      fs.writeFileSync(indexFile, JSON.stringify(index, null, 1) + '\n');
      if (hits.length < 100 || from + 100 >= (data?.hits?.total?.value ?? 0)) break;
    }
    console.log(`  ${query}: ${added - before} new`);
  }
  return { found, added, duplicates, failed, total: index.documents.length };
}

/**
 * The EDGAR document type written at the top of a downloaded document: "EX-10.2" for an exhibit,
 * "8-K" or "S-1/A" for the filing itself. A filing only describes an agreement in a paragraph
 * ("the Company agreed to pay $7,500 upon execution"), so it is not a contract a user would upload.
 */
function edgarDocType(message) {
  const lines = message.split('\n').slice(1).map(l => l.trim()).filter(Boolean).slice(0, 6);
  return lines.find(l => /^(?:EX-[\w.()-]+|8-K(?:\/A)?|S-1(?:\/A)?|F-1(?:\/A)?|10-Q(?:\/A)?|10-K(?:\/A)?|10-12G(?:\/A)?|424B\d|DEF 14A)$/i.test(l)) ?? null;
}
const isFilingBody = message => { const type = edgarDocType(message); return Boolean(type) && !/^EX-/i.test(type); };

/** Writes texts/<id>.txt (the upload message) and candidates.json for one source. */
async function prepare(from, { sourceJson } = {}) {
  const work = workDir(from), taken = new Set(), candidates = [];
  let documents, source;
  if (from === 'cuad') {
    const fetched = sourceJson ? { json: sourceJson, source: { file: sourceJson } } : fetchCuad(work);
    source = fetched.source;
    documents = JSON.parse(fs.readFileSync(fetched.json, 'utf8')).data.map(c => ({ name: c.title, text: c.paragraphs?.[0]?.context ?? '',
      keep: t => isCandidate(c.title, t), meta: {} }));
  } else {
    const index = JSON.parse(fs.readFileSync(path.join(work, 'fetched.json'), 'utf8'));
    source = { search: 'SEC EDGAR full-text search', fetchedDocuments: index.documents.length };
    documents = index.documents.map(d => ({ name: d.name, text: fs.readFileSync(path.join(work, 'raw', d.rawFile), 'utf8'),
      keep: t => PAYMENT.test(t) && MONEY.test(t), meta: { url: d.url, company: d.company, form: d.form, filed: d.filed } }));
  }
  fs.mkdirSync(path.join(work, 'texts'), { recursive: true });
  for (const doc of documents) {
    if (!doc.keep(doc.text)) continue;
    const { message, fullLength, condensed } = await uploadText(doc.name, doc.text);
    if (message.length > MESSAGE_LIMIT) continue;
    const id = caseId(doc.name, taken, SOURCES[from].prefix);
    fs.writeFileSync(path.join(work, 'texts', `${id}.txt`), message);
    candidates.push({ id, title: doc.name, fullLength, sentLength: message.length, condensed, ...doc.meta });
  }
  fs.writeFileSync(path.join(work, 'candidates.json'), JSON.stringify({ source, contracts: documents.length, candidates }, null, 1) + '\n');
  return { contracts: documents.length, candidates };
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
- Do not put people's names, addresses, phone numbers or bank details in the fields you write
  yourself (name, title, unsupportedTerms). Company names are fine. Quotes are copied as written.
- When "fits" is false, still give "reason"; the other fields may be null.`;
const PROMPT_SHA = createHash('sha256').update(GOLD_INSTRUCTIONS).digest('hex').slice(0, 12);

function parseModelJson(text) {
  const body = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = body.indexOf('{'), end = body.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON object in the answer');
  return JSON.parse(body.slice(start, end + 1));
}

function settings() {
  const get = env();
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

/**
 * Two readings per contract. With screening (the default) the second model reads first, and a
 * contract it rejects is not sent to the first: a case needs both to accept it anyway.
 */
// Whole registration statements and annual reports (hundreds of pages) almost never hold one
// fixed-fee service agreement: on EDGAR, 1 of 1,666 documents over 150,000 characters fitted, and it
// was a repeat. They are not read unless asked for with --max-chars.
const MAX_CHARS = 150000;

async function gold(from, { models = DEFAULT_MODELS, limit = Infinity, ids = null, jobs = 3, screen = true, maxChars = MAX_CHARS, config = settings() } = {}) {
  const work = workDir(from);
  const { candidates } = JSON.parse(fs.readFileSync(path.join(work, 'candidates.json'), 'utf8'));
  const filing = c => from === 'edgar' && isFilingBody(fs.readFileSync(path.join(work, 'texts', `${c.id}.txt`), 'utf8'));
  const chosen = candidates.filter(c => (!ids || ids.includes(c.id)) && !(c.fullLength > maxChars) && !filing(c)).slice(0, limit);
  fs.mkdirSync(path.join(work, 'gold'), { recursive: true });
  const fileFor = (c, model) => path.join(work, 'gold', `${c.id}.${label(model)}.json`);
  const todo = chosen.filter(c => models.some(m => !fs.existsSync(fileFor(c, m))));
  const order = screen ? [models[1], models[0]] : models;
  const usage = {};
  let next = 0, asked = 0, failed = 0, screened = 0;
  const ask = async (c, model) => {
    const file = fileFor(c, model);
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    const message = fs.readFileSync(path.join(work, 'texts', `${c.id}.txt`), 'utf8');
    asked++;
    const { text, usage: u } = await read(model, message, config);
    const entry = { model, prompt: PROMPT_SHA, at: new Date().toISOString(), usage: u, text };
    try { entry.reading = parseModelJson(text); } catch (error) { entry.error = error.message; }
    fs.writeFileSync(file, JSON.stringify(entry, null, 1) + '\n');
    usage[model] = { input: (usage[model]?.input ?? 0) + u.input, output: (usage[model]?.output ?? 0) + u.output };
    console.log(`${c.id}  ${label(model)}  ${entry.reading ? (entry.reading.fits ? 'fits' : 'does not fit') : 'unreadable answer'}`);
    return entry;
  };
  const worker = async () => {
    while (next < todo.length) {
      const c = todo[next++];
      try {
        const first = await ask(c, order[0]);
        if (screen && first.reading?.fits === false && !fs.existsSync(fileFor(c, order[1]))) {
          fs.writeFileSync(fileFor(c, order[1]), JSON.stringify({ model: order[1], skipped: `${label(order[0])} found it does not fit` }, null, 1) + '\n');
          screened++;
          continue;
        }
        await ask(c, order[1]);
      } catch (error) {
        failed++;
        console.log(`${c.id}  failed: ${error.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  return { asked, failed, screened, usage };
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

/**
 * Whether two checked readings give the same rules: currency, amounts, review period and change
 * requests. Titles and wording may differ. Unenforceable terms are merged, not compared.
 */
function agree(a, b) {
  const differences = [];
  if (a.currency !== b.currency) differences.push(`currency ${a.currency} vs ${b.currency}`);
  if (a.milestones.length !== b.milestones.length) differences.push(`${a.milestones.length} vs ${b.milestones.length} payments`);
  else a.milestones.forEach((m, i) => { if (units(m.amount) !== units(b.milestones[i].amount)) differences.push(`payment ${i + 1}: ${m.amount} vs ${b.milestones[i].amount}`); });
  if ((a.reviewPeriodDays ?? null) !== (b.reviewPeriodDays ?? null)) differences.push(`review period ${a.reviewPeriodDays} vs ${b.reviewPeriodDays}`);
  if ((a.changeRequestLimit ?? null) !== (b.changeRequestLimit ?? null)) differences.push(`change requests ${a.changeRequestLimit} vs ${b.changeRequestLimit}`);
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

/** The first reading's unenforceable terms, or the second's when only it found any. Two lists of
 * the same terms in different words are not joined: the score only asks whether any were flagged. */
function mergeTerms(a, b) {
  return a.length ? a : b;
}

// Decisions a person made after reading the original documents (data/cases/review-decisions.json):
// contracts that are not staged service agreements, and review periods that calendar days cannot express.
function reviewDecisions() {
  const file = path.join(CASES, 'review-decisions.json');
  const d = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  return { excluded: d.excluded ?? {}, reviewPeriodNotScored: d.reviewPeriodNotScored ?? {} };
}

function write(from, { models = DEFAULT_MODELS, final = null, reassign = false } = {}) {
  const work = workDir(from), sourceId = SOURCES[from].id;
  const { candidates, source } = JSON.parse(fs.readFileSync(path.join(work, 'candidates.json'), 'utf8'));
  const rates = readRates(CASES);
  const frozenFile = path.join(CASES, 'FROZEN.json');
  const frozen = new Set(fs.existsSync(frozenFile) ? Object.keys(JSON.parse(fs.readFileSync(frozenFile, 'utf8')).files ?? {}).map(f => f.split('/')[0]) : []);
  const report = [], accepted = [], decisions = reviewDecisions();
  for (const c of candidates) {
    const files = models.map(model => path.join(work, 'gold', `${c.id}.${label(model)}.json`));
    if (!files.every(f => fs.existsSync(f))) continue;
    if (decisions.excluded[c.id]) { report.push({ id: c.id, title: c.title, excluded: decisions.excluded[c.id] }); continue; }
    const text = fs.readFileSync(path.join(work, 'texts', `${c.id}.txt`), 'utf8');
    const checks = files.map(f => {
      const e = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (e.skipped) return { ok: false, problems: [`not read: ${e.skipped}`] };
      return e.reading ? verifyReading(e.reading, text, rates) : { ok: false, problems: [e.error ?? 'no reading'] };
    });
    const row = { id: c.id, title: c.title, readings: checks.map((r, i) => ({ model: models[i], ok: r.ok, problems: r.problems })) };
    if (from === 'edgar' && isFilingBody(text)) row.notAgreement = `${edgarDocType(text)} filing that only describes the agreement`;
    else if (checks.every(r => r.ok)) {
      row.differences = agree(checks[0].gold, checks[1].gold);
      if (!row.differences.length) {
        row.accepted = true;
        accepted.push({ c, gold: { ...checks[0].gold, unsupportedTerms: mergeTerms(checks[0].gold.unsupportedTerms, checks[1].gold.unsupportedTerms) } });
      }
    }
    report.push(row);
  }
  accepted.sort((x, y) => order(x.c.id).localeCompare(order(y.c.id)));
  // One agreement, one case. The same amounts mean the same contract filed twice (an exhibit and
  // its 8-K, an S-1 and its amendment, or CUAD and EDGAR): only the first is kept. Different amounts
  // in nearly the same text (overlap of 0.6 or more, as npm run cases:check measures it) are one
  // template signed several times: all are kept, in the same split, so no template appears on both
  // sides. Final cases are drawn only from agreements that share their text with no other case.
  const ruleKey = g => JSON.stringify([g.currency, g.milestones.map(m => m.amount)]);
  const caseFiles = fs.existsSync(CASES) ? fs.readdirSync(CASES).filter(f => fs.existsSync(path.join(CASES, f, 'case.json'))) : [];
  const existing = caseFiles.map(f => JSON.parse(fs.readFileSync(path.join(CASES, f, 'case.json'), 'utf8')))
    .filter(c => c.origin?.source !== sourceId || frozen.has(c.id));
  const textOf = c => { const file = c.agreement?.startsWith('private:') ? path.join(PRIVATE_CASES, c.agreement.slice(8)) : path.join(CASES, c.id, c.agreement ?? '');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; };
  const fixed = existing.map(c => ({ id: c.id, key: c.gold ? ruleKey({ currency: c.currency, milestones: c.gold.milestones }) : null,
    text: textOf(c), filer: filer(c.origin?.url), split: c.split }));
  const kept = [];
  for (const item of accepted) {
    const key = ruleKey(item.gold);
    const same = [...fixed, ...kept].find(x => x.key === key);
    if (same) { report.find(r => r.id === item.c.id).duplicateOf = same.id; continue; }
    kept.push({ ...item, id: item.c.id, key, filer: filer(item.c.url), text: fs.readFileSync(path.join(work, 'texts', `${item.c.id}.txt`), 'utf8') });
  }
  // Templates: one group per shared template (most of the shorter text in common) or per SEC
  // filer (one company reuses its wording and is the same seller), among the new cases and the
  // cases that stay.
  const all = [...fixed, ...kept], parent = all.map((_, i) => i);
  const root = i => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++)
    if (i >= fixed.length || j >= fixed.length)
      if ((all[i].filer && all[i].filer === all[j].filer) || sameTemplate(all[i].text, all[j].text)) parent[root(i)] = root(j);
  const groups = new Map();
  all.forEach((x, i) => { const r = root(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(x); });
  // A case keeps the split it was first written with, so a teammate who trained on a development
  // case never finds it in the final set later. Only new cases are assigned.
  // --reassign ignores earlier splits; use it only before any case has been shared.
  const previous = new Map(reassign ? [] : caseFiles.map(f => JSON.parse(fs.readFileSync(path.join(CASES, f, 'case.json'), 'utf8')))
    .filter(c => c.origin?.source === sourceId).map(c => [c.id, c.split]));
  const splitOf = x => x.split ?? previous.get(x.id);
  const finalCount = Math.min(final ?? 15, Math.floor(kept.length / 2));
  let finals = kept.filter(x => previous.get(x.id) === 'final').length;
  for (const item of [...kept.filter(x => previous.has(x.id)), ...kept.filter(x => !previous.has(x.id))]) {
    const group = groups.get(root(all.indexOf(item)));
    const anchor = group.find(x => x !== item && splitOf(x));
    if (group.length > 1) report.find(r => r.id === item.id).sameTemplateAs = group.filter(x => x !== item).map(x => x.id);
    // A group with any development case is all development: a final case may move there (no one
    // trained on it), never the other way.
    if (group.some(x => x !== item && (x.split ?? previous.get(x.id)) === 'development')) {
      if (previous.get(item.id) === 'final') finals--;
      item.split = 'development';
    } else if (previous.has(item.id)) item.split = previous.get(item.id);
    else if (anchor) item.split = splitOf(anchor);
    else if (group.length > 1 || finals >= finalCount) item.split = 'development';
    else { item.split = 'final'; finals++; }
  }
  const written = { final: 0, development: 0, skipped: [], duplicates: accepted.length - kept.length, removed: 0 };
  fs.mkdirSync(PRIVATE_CASES, { recursive: true });
  // A case this source wrote before that is no longer kept (and not frozen) is removed.
  const keep = new Set(kept.map(k => k.c.id));
  for (const folder of caseFiles) {
    const file = path.join(CASES, folder, 'case.json');
    if (!fs.existsSync(file) || keep.has(folder) || frozen.has(folder)) continue;
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (old.origin?.source !== sourceId) continue;
    fs.rmSync(path.join(CASES, folder), { recursive: true, force: true });
    if (old.agreement?.startsWith('private:')) fs.rmSync(path.join(PRIVATE_CASES, old.agreement.slice(8)), { force: true });
    written.removed++;
  }
  kept.forEach(({ c, gold: g, split }) => {
    const folder = path.join(CASES, c.id), file = path.join(folder, 'case.json');
    if (frozen.has(c.id)) { written.skipped.push(`${c.id} (frozen)`); return; }
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).origin?.source !== sourceId) { written.skipped.push(`${c.id} (another source)`); return; }
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(path.join(work, 'texts', `${c.id}.txt`), path.join(PRIVATE_CASES, `${c.id}.txt`));
    fs.writeFileSync(file, JSON.stringify({
      id: c.id, split, origin: { kind: 'real', source: sourceId, document: c.title, ...(c.url ? { url: c.url, filed: c.filed } : {}) },
      agreement: `private:${c.id}.txt`, textSha256: textHash(fs.readFileSync(path.join(work, 'texts', `${c.id}.txt`), 'utf8')), currency: g.currency,
      gold: { name: g.name, milestones: g.milestones, reviewPeriodDays: g.reviewPeriodDays, changeRequestLimit: g.changeRequestLimit,
        ...(decisions.reviewPeriodNotScored[c.id] ? { reviewPeriodScored: false, reviewPeriodNote: decisions.reviewPeriodNotScored[c.id] } : {}),
        unsupportedTerms: g.unsupportedTerms },
      answers: answers(g),
      reviewers: models.map(m => `${label(m)} (independent reading; both agreed and every amount was checked against the text)`),
      goldMethod: 'two-model agreement',
    }, null, 2) + '\n');
    written[split]++;
  });
  written.filings = report.filter(r => r.notAgreement).length;
  written.excluded = report.filter(r => r.excluded).length;
  const summary = { source, candidates: candidates.length, read: report.length,
    fitBoth: report.filter(r => r.readings?.every(x => x.ok)).length, accepted: kept.length, written };
  fs.writeFileSync(path.join(work, 'report.json'), JSON.stringify({ summary, report }, null, 1) + '\n');
  return summary;
}

// ------------------------------------------------------------------ Rebuilding the texts

/**
 * Rebuilds data/private/cases/<id>.txt for every committed real-contract case from its source:
 * the CUAD contract named in origin.document, or the EDGAR exhibit at origin.url, cut the same way
 * as before. A text is saved only when its fingerprint equals the case's textSha256, so a
 * teammate gets exactly the text the gold rules were checked against.
 */
async function restore({ sourceJson } = {}) {
  const result = { present: 0, restored: 0, mismatched: [], failed: [] };
  const folders = fs.existsSync(CASES) ? fs.readdirSync(CASES).filter(f => fs.existsSync(path.join(CASES, f, 'case.json'))) : [];
  const cases = folders.map(f => JSON.parse(fs.readFileSync(path.join(CASES, f, 'case.json'), 'utf8')))
    .filter(c => [SOURCES.cuad.id, SOURCES.edgar.id].includes(c.origin?.source) && c.agreement?.startsWith('private:'));
  let cuad = null, sec = null;
  fs.mkdirSync(PRIVATE_CASES, { recursive: true });
  for (const c of cases) {
    const file = path.join(PRIVATE_CASES, c.agreement.slice('private:'.length));
    if (fs.existsSync(file) && (!c.textSha256 || textHash(fs.readFileSync(file, 'utf8')) === c.textSha256)) { result.present++; continue; }
    try {
      let raw;
      if (c.origin.source === SOURCES.cuad.id) {
        if (!cuad) {
          const json = sourceJson ?? fetchCuad(workDir('cuad')).json;
          cuad = new Map(JSON.parse(fs.readFileSync(json, 'utf8')).data.map(d => [d.title, d.paragraphs?.[0]?.context ?? '']));
        }
        raw = cuad.get(c.origin.document);
        if (raw === undefined) throw new Error(`"${c.origin.document}" is not in CUAD`);
      } else {
        sec ??= edgarSettings();
        raw = htmlToText(await secGet(c.origin.url, sec.agent, 'text'));
      }
      const { message } = await uploadText(c.origin.document, raw);
      if (c.textSha256 && textHash(message) !== c.textSha256) { result.mismatched.push(c.id); continue; }
      fs.writeFileSync(file, message);
      result.restored++;
    } catch (error) {
      result.failed.push(`${c.id}: ${error.message}`);
    }
  }
  return { cases: cases.length, ...result };
}

// ------------------------------------------------------------------ Command line

function parseArgs(argv) {
  const flags = {}, words = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { words.push(arg); continue; }
    const key = arg.slice(2), value = argv[i + 1];
    if (['limit', 'jobs', 'final', 'per-query', 'max-chars'].includes(key)) { flags[key] = Number(value); i++; }
    else if (['ids', 'models', 'source', 'from', 'queries', 'forms'].includes(key)) { flags[key] = value; i++; }
    else if (key === 'no-screen') flags.noScreen = true;
    else if (key === 'reassign') flags.reassign = true;
    else throw new Error(`Unknown option --${key}`);
  }
  if (words.length !== 1) throw new Error('Give one command.');
  return { command: words[0], flags };
}

function priceOf(model) {
  const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'experiments', 'prices.json'), 'utf8')).models;
  return prices[model.split(':')[1]] ?? null;
}

async function main(argv) {
  const { command, flags } = parseArgs(argv);
  const from = flags.from ?? 'cuad';
  if (!SOURCES[from]) throw new Error('--from must be cuad or edgar');
  const models = flags.models ? flags.models.split(',') : DEFAULT_MODELS;
  if (models.length !== 2) throw new Error('Give exactly two models, from different vendors.');
  if (command === 'restore') {
    const r = await restore({ sourceJson: flags.source });
    console.log(`${r.cases} real-contract cases: ${r.present} texts already in place, ${r.restored} rebuilt.`);
    if (r.mismatched.length) console.log(`Not saved, the rebuilt text differs from the one the gold rules were checked against: ${r.mismatched.join(', ')}`);
    if (r.failed.length) console.log(`Failed: ${r.failed.join('; ')}`);
    if (r.mismatched.length || r.failed.length) process.exitCode = 1;
    return;
  }
  const known = ['fetch', 'prepare', 'gold', 'write', 'all'];
  if (!known.includes(command) || (command === 'fetch' && from !== 'edgar'))
    throw new Error('Usage: npm run cases:cuad -- prepare | gold [--limit N] [--jobs N] [--no-screen] [--max-chars N] | write [--final N] [--reassign] | all\n'
      + '       npm run cases:edgar -- fetch [--per-query N] | prepare | gold | write | all\n'
      + '       npm run cases:restore   (rebuild the private texts of the committed real-contract cases)');
  if (from === 'edgar' && (command === 'fetch' || command === 'all')) {
    const queries = flags.queries ? flags.queries.split('|') : EDGAR_QUERIES;
    const r = await fetchEdgar({ queries, perQuery: flags['per-query'] ?? 1000, forms: flags.forms ?? EDGAR_FORMS });
    console.log(`EDGAR: ${r.found} matching exhibits, ${r.added} new, ${r.duplicates} duplicate texts, ${r.failed} failed; ${r.total} downloaded in all.`);
  }
  if (command === 'prepare' || command === 'all') {
    const { contracts, candidates } = await prepare(from, { sourceJson: flags.source });
    console.log(`${contracts} contracts; ${candidates.length} candidates written to ${path.relative(ROOT, workDir(from))}/texts.`);
  }
  if (command === 'gold' || command === 'all') {
    const { asked, failed, screened, usage } = await gold(from, { models, limit: flags.limit ?? Infinity, jobs: flags.jobs ?? 3,
      ids: flags.ids ? flags.ids.split(',') : null, screen: !flags.noScreen, maxChars: flags['max-chars'] ?? MAX_CHARS });
    console.log(`${asked} readings asked, ${failed} failed, ${screened} contracts screened out by ${label(models[1])}.`);
    for (const [model, u] of Object.entries(usage)) {
      const p = priceOf(model);
      const cost = p ? ` about $${((u.input * p.inputPerMillion + u.output * p.outputPerMillion) / 1e6).toFixed(2)}` : '';
      console.log(`  ${model}: ${u.input} input and ${u.output} output tokens${cost}`);
    }
  }
  if (command === 'write' || command === 'all') {
    const s = write(from, { models, final: flags.final ?? null, reassign: Boolean(flags.reassign) });
    console.log(`${s.read} contracts with both readings; ${s.fitBoth} passed both checks; ${s.accepted} agreed and are new.`);
    console.log(`Wrote ${s.written.final} final and ${s.written.development} development cases.`
      + (s.written.duplicates ? ` ${s.written.duplicates} duplicate(s) skipped (same amounts as another case).` : '')
      + (s.written.removed ? ` ${s.written.removed} older case(s) from this source removed.` : '')
      + (s.written.filings ? ` ${s.written.filings} filing(s) that only describe an agreement left out.` : '')
      + (s.written.excluded ? ` ${s.written.excluded} excluded after review (data/cases/review-decisions.json).` : '')
      + (s.written.skipped.length ? ` Skipped: ${s.written.skipped.join(', ')}.` : ''));
    console.log(`Details: ${path.relative(ROOT, path.join(workDir(from), 'report.json'))}. Next: npm run cases:check`);
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(process.env.DEBUG ? error.stack : error.message); process.exitCode = 1; });

module.exports = { isCandidate, caseId, uploadText, htmlToText, edgarDocType, isFilingBody, verifyReading, agree, mergeTerms, answers, parseModelJson, post, fetchEdgar, prepare, gold, write, restore, GOLD_INSTRUCTIONS };
