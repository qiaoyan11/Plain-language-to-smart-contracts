// The evaluation case set: data/cases/<id>/case.json plus the agreement text. See data/cases/README.md.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseEther, parseUnits } = require('ethers');

const ROOT = path.resolve(__dirname, '..', '..');
const CASES = process.env.ACCORD_CASES_DIR ? path.resolve(process.env.ACCORD_CASES_DIR) : path.join(ROOT, 'data', 'cases');
const PRIVATE = path.join(ROOT, 'data', 'private', 'cases');
const ID = /^[a-z0-9][a-z0-9-]{1,60}$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/;
const sha256 = data => 'sha256:' + createHash('sha256').update(data).digest('hex');

function manifestIds() {
  const file = path.join(ROOT, 'data', 'manifest.csv');
  if (!fs.existsSync(file)) return new Set();
  return new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(1).map(line => line.split(',')[0].trim()).filter(Boolean));
}
function readRates(dir = CASES) {
  const file = path.join(dir, 'rates.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).unitsPerEth ?? {} : {};
}

// Where the agreement text lives: the case folder, or data/private/cases for texts that may not be committed.
function agreementPath(c, dir = CASES) {
  return c.agreement.startsWith('private:') ? path.join(dir === CASES ? PRIVATE : path.join(dir, '..', 'private', 'cases'),
    c.agreement.slice('private:'.length)) : path.join(dir, c.id, c.agreement);
}

function checkCase(c, folder, { sources, rates }) {
  const problems = [], warn = [];
  const need = (ok, message) => { if (!ok) problems.push(message); };
  need(c && typeof c === 'object', 'case.json is not an object');
  if (!c || typeof c !== 'object') return { problems, warn };
  need(c.id === folder, `id "${c.id}" must equal the folder name "${folder}"`);
  need(ID.test(folder), 'the folder name must be lowercase letters, digits and dashes');
  need(['development', 'final'].includes(c.split), 'split must be "development" or "final"');
  need(['adapted', 'real'].includes(c.origin?.kind), 'origin.kind must be "adapted" or "real"');
  need(sources.has(c.origin?.source), `origin.source "${c.origin?.source}" is not an id in data/manifest.csv`);
  need(typeof c.agreement === 'string' && c.agreement.length > 0, 'agreement must name the text file');
  if (c.origin?.kind === 'real') need(c.agreement?.startsWith('private:'), 'a real contract keeps its text in data/private/cases ("private:<file>")');
  need(c.currency === 'ETH' || Object.hasOwn(rates, c.currency), `currency "${c.currency}" needs a rate in data/cases/rates.json`);
  const g = c.gold ?? {};
  need(typeof g.name === 'string' && g.name.trim() && g.name.length <= 120, 'gold.name needs 1–120 characters');
  need(Array.isArray(g.milestones) && g.milestones.length >= 1 && g.milestones.length <= 5, 'gold.milestones needs 1–5 milestones');
  for (const [i, m] of (Array.isArray(g.milestones) ? g.milestones : []).entries()) {
    need(typeof m?.title === 'string' && m.title.trim() && m.title.length <= 120, `milestone ${i + 1} needs a title of 1–120 characters`);
    need(typeof m?.amount === 'string' && DECIMAL.test(m.amount) && Number(m.amount) > 0, `milestone ${i + 1} amount must be a positive decimal string, like "1200" or "0.5"`);
  }
  const review = g.reviewPeriodDays;
  need(review === null || review === undefined || (typeof review === 'number' && review * 86400 >= 60 && review <= 90),
    'gold.reviewPeriodDays must be null or a number of days up to 90');
  need(g.changeRequestLimit === null || g.changeRequestLimit === undefined
    || (Number.isInteger(g.changeRequestLimit) && g.changeRequestLimit >= 0 && g.changeRequestLimit <= 20 && review),
  'gold.changeRequestLimit must be null, or 0–20 with a review period (0 means no limit)');
  need(g.reviewPeriodScored === undefined || (g.reviewPeriodScored === false && typeof g.reviewPeriodNote === 'string' && g.reviewPeriodNote.trim()),
    'gold.reviewPeriodScored may only be false, with a reviewPeriodNote that says why');
  need(Array.isArray(g.unsupportedTerms) && g.unsupportedTerms.every(t => typeof t === 'string' && t.trim()),
    'gold.unsupportedTerms must be a list of strings (empty if none)');
  need(c.answers && typeof c.answers === 'object' && typeof c.answers.default === 'string'
    && Object.values(c.answers).every(a => typeof a === 'string' && a.trim()), 'answers needs a "default" answer, and every answer must be text');
  const reviewers = Array.isArray(c.reviewers) ? c.reviewers.filter(r => typeof r === 'string' && r.trim()) : [];
  if (c.split === 'final') need(reviewers.length >= 1, 'a final case needs at least one reviewer who checked the gold rules');
  else if (!reviewers.length) warn.push('no reviewer yet');
  return { problems, warn };
}

function loadCases(dir = CASES) {
  const sources = manifestIds(), rates = readRates(dir), cases = [], report = [];
  if (!fs.existsSync(dir)) return { cases, report, rates };
  for (const folder of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, folder, 'case.json');
    if (folder.startsWith('_') || !fs.existsSync(file)) continue;
    let c, result;
    try { c = JSON.parse(fs.readFileSync(file, 'utf8')); result = checkCase(c, folder, { sources, rates }); }
    catch (error) { result = { problems: [`case.json: ${error.message}`], warn: [] }; }
    const text = c?.agreement && result.problems.length === 0 ? agreementPath(c, dir) : null;
    if (text && !fs.existsSync(text)) (c.agreement.startsWith('private:') ? result.warn : result.problems)
      .push(`agreement text not found: ${path.relative(ROOT, text)}`);
    if (text && fs.existsSync(text) && c.textSha256 && createHash('sha256').update(fs.readFileSync(text, 'utf8')).digest('hex') !== c.textSha256)
      result.problems.push('the agreement text differs from the version the gold rules were written for (textSha256); run npm run cases:restore');
    if (text && fs.existsSync(text) && fs.readFileSync(text, 'utf8').length > 20000)
      result.problems.push('the agreement text is longer than 20,000 characters, the most the app accepts in one message; shorten it to the relevant sections');
    report.push({ id: folder, ...result });
    if (!result.problems.length) cases.push({ ...c, textFile: text, hasText: Boolean(text && fs.existsSync(text)) });
  }
  return { cases, report, rates };
}

// The word 5-grams of an agreement text.
function shingles(text) {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/);
  const set = new Set();
  for (let i = 0; i + 5 <= words.length; i++) set.add(words.slice(i, i + 5).join(' '));
  return set;
}

// Shared word 5-grams, as a share of both texts together (jaccard) and of the shorter text
// (containment). Two signings of one template have different project descriptions, so their
// jaccard stays low while most of the shorter text is still shared.
function overlap(a, b) {
  const x = shingles(a), y = shingles(b);
  if (!x.size || !y.size) return { jaccard: 0, containment: 0 };
  let shared = 0;
  for (const g of x) if (y.has(g)) shared++;
  return { jaccard: shared / (x.size + y.size - shared), containment: shared / Math.min(x.size, y.size) };
}
const similarity = (a, b) => overlap(a, b).jaccard;

// On the 25 real cases of 2026-11-30, signings of one template share 0.49–0.98 of the shorter
// text and unrelated contracts less than 0.1; 0.3 sits between them.
const TEMPLATE_CONTAINMENT = 0.3;
const sameTemplate = (a, b) => { const o = overlap(a, b); return o.jaccard >= 0.6 || o.containment >= TEMPLATE_CONTAINMENT; };

// The SEC filer (CIK) of an EDGAR document: one company's agreements share wording and a seller.
function filer(url) {
  const match = /\/edgar\/data\/(\d+)\//.exec(url ?? '');
  return match ? `cik:${Number(match[1])}` : null;
}

function crossSplitDuplicates(cases) {
  const dev = cases.filter(c => c.split === 'development'), fin = cases.filter(c => c.split === 'final');
  const texts = new Map(cases.filter(c => c.hasText).map(c => [c.id, fs.readFileSync(c.textFile, 'utf8')]));
  const rules = c => JSON.stringify(c.gold.milestones.map(m => [m.title.toLowerCase(), m.amount, c.currency]));
  const found = [];
  for (const a of dev) for (const b of fin) {
    const o = texts.has(a.id) && texts.has(b.id) ? overlap(texts.get(a.id), texts.get(b.id)) : null;
    const template = Boolean(o && (o.jaccard >= 0.6 || o.containment >= TEMPLATE_CONTAINMENT));
    const sameFiler = Boolean(filer(a.origin?.url) && filer(a.origin?.url) === filer(b.origin?.url));
    if (template || sameFiler || rules(a) === rules(b)) found.push({ development: a.id, final: b.id,
      textOverlap: o ? Number(o.containment.toFixed(2)) : null, sameFiler, sameRules: rules(a) === rules(b) });
  }
  return found;
}

// Amount in the agreement's currency -> wei, at the fixed experiment rate (not a market rate).
function toWei(amount, currency, rates) {
  if (currency === 'ETH') return parseEther(amount);
  return parseUnits(amount, 18) * 10n ** 18n / parseUnits(String(rates[currency]), 18);
}

// The confirmed rules Agent 2 receives in the A/B/C experiment, built from the gold rules.
function caseSpec(c, rates, { projectId, clientWallet, developerWallet }) {
  const milestones = c.gold.milestones.map((m, i) => ({ id: i + 1, title: m.title, amountWei: toWei(m.amount, c.currency, rates).toString() }));
  if (milestones.some(m => BigInt(m.amountWei) < 1n)) throw new Error(`${c.id}: an amount rounds to zero wei`);
  const days = c.gold.reviewPeriodDays;
  return { schemaVersion: 1, projectId, specVersion: 1, name: c.gold.name, clientWallet, developerWallet, milestones,
    totalAmountWei: milestones.reduce((s, m) => s + BigInt(m.amountWei), 0n).toString(),
    approvalRole: 'client', refundPolicy: 'none', deadline: null,
    ...(days ? { reviewPeriodSeconds: Math.round(days * 86400), changeRequestLimit: c.gold.changeRequestLimit ?? 0 } : {}) };
}

// Hashes of every final case file and its agreement text, so a later change is visible.
function freezeHashes(cases, dir = CASES) {
  const files = {};
  for (const c of cases.filter(x => x.split === 'final')) {
    files[`${c.id}/case.json`] = sha256(fs.readFileSync(path.join(dir, c.id, 'case.json')));
    if (c.hasText) files[`${c.id}/${c.agreement}`] = sha256(fs.readFileSync(c.textFile));
  }
  return files;
}

// Every final case.json must match the freeze. Agreement texts live in data/private, outside git, so a text is
// compared only when both the freeze and this machine have it: whoever freezes, a teammate or a cloud run without
// the texts still checks every case.json. (EDGAR and CUAD texts are also pinned by textSha256 inside case.json.)
function checkFrozen(cases, dir = CASES) {
  const file = path.join(dir, 'FROZEN.json');
  if (!fs.existsSync(file)) return { frozen: false, problems: [] };
  const frozen = JSON.parse(fs.readFileSync(file, 'utf8')), now = freezeHashes(cases, dir), problems = [];
  const isText = name => !name.endsWith('/case.json');
  let textsNotCompared = 0;
  for (const [name, hash] of Object.entries(frozen.files)) {
    if (!(name in now)) {
      if (isText(name)) textsNotCompared += 1;
      else problems.push(`${name} is missing or no longer final`);
    } else if (now[name] !== hash) problems.push(`${name} changed after the freeze`);
  }
  for (const name of Object.keys(now)) {
    if (name in frozen.files) continue;
    if (isText(name) && `${name.split('/')[0]}/case.json` in frozen.files) textsNotCompared += 1;
    else problems.push(`${name} was added after the freeze`);
  }
  return { frozen: true, version: frozen.version, frozenAt: frozen.frozenAt, problems, textsNotCompared };
}

// The prompts the agents send, frozen for the experiments: any later change is visible.
const PROMPT_FILES = ['agent1/prompts.py', 'agent2/prompts.py', 'agent3/prompts.py'];
const PROMPTS_FROZEN = path.join(ROOT, 'experiments', 'PROMPTS_FROZEN.json');
function promptHashes() { return Object.fromEntries(PROMPT_FILES.map(f => [f, sha256(fs.readFileSync(path.join(ROOT, f)))])); }
function checkPrompts() {
  if (!fs.existsSync(PROMPTS_FROZEN)) return { frozen: false, problems: [] };
  const frozen = JSON.parse(fs.readFileSync(PROMPTS_FROZEN, 'utf8')), now = promptHashes();
  const problems = Object.entries(frozen.files).filter(([f, h]) => now[f] !== h).map(([f]) => `${f} changed after the prompt freeze`);
  return { frozen: true, frozenAt: frozen.frozenAt, problems };
}
function freezePrompts() {
  if (fs.existsSync(PROMPTS_FROZEN)) throw new Error('The prompts are already frozen (experiments/PROMPTS_FROZEN.json).');
  const record = { frozenAt: new Date().toISOString(), files: promptHashes() };
  fs.mkdirSync(path.dirname(PROMPTS_FROZEN), { recursive: true });
  fs.writeFileSync(PROMPTS_FROZEN, JSON.stringify(record, null, 2) + '\n');
  return record;
}

module.exports = { ROOT, CASES, loadCases, checkPrompts, freezePrompts, checkCase, similarity, overlap, sameTemplate, filer, crossSplitDuplicates, toWei, caseSpec, freezeHashes,
  checkFrozen, readRates, sha256 };
