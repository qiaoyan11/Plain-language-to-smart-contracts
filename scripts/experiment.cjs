#!/usr/bin/env node
// The A/B/C experiment. Every setting gets the same confirmed rules (built from the gold rules), the
// same model and the same first prompt; only the repair feedback differs. The final scoring tests
// run afterwards on the finished contract and their results never reach Agent 2. See docs/EVALUATION.md.
//   npm run experiment -- run --name dev-try --split development --runs 1
//   npm run experiment -- run --name final-v1 --split final            (A,B,C x 3 runs, at most 3 repairs)
//   npm run experiment -- report --name final-v1
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { loadCases, caseSpec, checkFrozen, checkPrompts, sha256, ROOT } = require('./lib/cases.cjs');

const DEFAULT_MODEL = 'gpt-5.4-mini-2026-03-17';
const SETTINGS = ['A', 'B', 'C'];
const PYTHON = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';

function parseArgs(argv) {
  const [command = 'help', ...rest] = argv, flags = { settings: 'A,B,C', runs: '3', 'max-repairs': '3', jobs: '2', split: 'development' };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected ${arg}`);
    const key = arg.slice(2);
    if (['allow-unfrozen', 'retry-errors', 'no-scoring'].includes(key)) flags[key] = true;
    else { flags[key] = rest[++i]; if (flags[key] === undefined) throw new Error(`${arg} needs a value`); }
  }
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(flags.name ?? '')) throw new Error('Give the experiment a --name (letters, digits, . _ -).');
  return { command, flags };
}

const EXPERIMENTS = process.env.ACCORD_EXPERIMENTS_DIR ? path.resolve(process.env.ACCORD_EXPERIMENTS_DIR) : path.join(ROOT, 'experiments');
const dirOf = name => path.join(EXPERIMENTS, name);
const readJsonl = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
function gitCommit() { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return null; } }

function runProcess(args, { timeoutMs, env }) {
  return new Promise(resolve => {
    const child = spawn(PYTHON, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  });
}

// Facts from one validation report, as the validator wrote them.
function reportFacts(report) {
  if (!report) return null;
  const check = name => report.checks.find(c => c.name === name);
  const summary = (name, code) => check(name)?.findings.find(f => f.code === code)?.message ?? '';
  const blocking = summary('staticAnalysis', 'STATIC_SUMMARY').match(/(\d+) blocking/);
  const clauses = summary('clauseTests', 'CLAUSE_SUMMARY').match(/(\d+)\/(\d+)/);
  return { status: report.status, compiled: check('compilation')?.status === 'passed',
    slitherBlocking: blocking ? Number(blocking[1]) : null,
    devClauses: clauses ? { passed: Number(clauses[1]), total: Number(clauses[2]) } : null };
}

// The contract Agent 2 finished with, compiled with the pinned compiler (also when its checks failed).
function compileFinal(request, response) {
  if (!response.result.sourceBundle) return null;
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/compile-generated.cjs')],
    { input: JSON.stringify({ request, response }), encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  const build = JSON.parse(out);
  return build.status === 'passed' ? build.artifact : null;
}

let chainLock = Promise.resolve();
const onChain = task => { const next = chainLock.then(task, task); chainLock = next.catch(() => {}); return next; };

async function deployCheck(artifact, spec, chain) {
  const { ContractFactory } = require('ethers');
  try {
    const factory = new ContractFactory(artifact.abi, artifact.bytecode, chain.client);
    const contract = await factory.deploy(spec.clientWallet, spec.developerWallet, spec.milestones.map(m => BigInt(m.amountWei)));
    const receipt = await contract.deploymentTransaction().wait();
    return receipt?.status === 1;
  } catch { return false; }
}

async function runJob(job, ctx) {
  const projectId = randomUUID(), started = Date.now();
  const spec = caseSpec(job.case, ctx.rates, { projectId, clientWallet: ctx.wallets.client, developerWallet: ctx.wallets.provider });
  const request = { interfaceVersion: 1, requestId: randomUUID(), operation: 'generate', payload: { spec,
    confirmation: { projectId, specVersion: 1, confirmationId: randomUUID(), confirmedAt: new Date().toISOString() },
    runConfig: { validationMode: 'development', maxRepairs: job.setting === 'A' ? 0 : ctx.maxRepairs, feedbackSetting: job.setting, model: ctx.model } } };
  const file = path.join(ctx.dir, 'requests', `${job.key}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(request, null, 2));
  const base = { key: job.key, caseId: job.case.id, split: job.case.split, origin: job.case.origin.kind, setting: job.setting,
    run: job.run, model: ctx.modelLabel, startedAt: new Date(started).toISOString() };
  const repairs = request.payload.runConfig.maxRepairs;
  const proc = await runProcess(['-m', 'agent2', file, '--live'], { timeoutMs: (1 + repairs) * 8 * 60 * 1000, env: process.env });
  let summary = null;
  try { summary = JSON.parse(proc.stdout.slice(proc.stdout.indexOf('{'))); } catch { /* reported below */ }
  if (!summary?.runDirectory || !fs.existsSync(path.join(summary.runDirectory, 'run.json')))
    return { ...base, status: 'toolError', toolError: true, error: proc.timedOut ? 'Agent 2 timed out' : (proc.stderr.trim().split('\n').at(-1) || 'Agent 2 failed').slice(0, 300),
      finishedAt: new Date().toISOString(), elapsedSeconds: (Date.now() - started) / 1000 };
  const run = JSON.parse(fs.readFileSync(path.join(summary.runDirectory, 'run.json'), 'utf8'));
  const result = run.response.result;
  const reports = (run.history ?? []).map(h => h.validationReport).filter(Boolean);
  const first = reportFacts(reports[0]), final = reportFacts(result.validationReport ?? reports.at(-1));
  let artifact = null;
  try { artifact = compileFinal(request, run.response); } catch { artifact = null; }
  const outcome = await onChain(async () => {
    const deployed = artifact ? await deployCheck(artifact, spec, ctx.chain) : false;
    let scoring = null;
    if (ctx.scoring) {
      scoring = artifact ? await ctx.scoring.score({ artifact, spec, caseData: job.case })
        : { suiteVersion: ctx.scoring.suiteVersion(), total: null, passed: 0, criticalFailed: null, results: [], notCompiled: true };
    }
    return { deployed, scoring };
  });
  return { ...base, status: result.status, toolError: result.status === 'toolError',
    runDirectory: path.relative(ROOT, summary.runDirectory), promptVersion: run.modelCalls?.[0]?.prompts?.version ?? null,
    suiteVersion: reports[0]?.suiteVersion ?? null, stopReason: summary.stopReason ?? null,
    usage: { input: summary.usage?.input_tokens ?? summary.usage?.prompt_tokens ?? 0, output: summary.usage?.output_tokens ?? summary.usage?.completion_tokens ?? 0 }, apiCalls: summary.apiCalls ?? null,
    attempts: result.attempts.length, repairs: Math.max(0, result.attempts.length - 1),
    first, final, compiled: Boolean(artifact), deployed: outcome.deployed, scoring: outcome.scoring,
    finishedAt: new Date().toISOString(), elapsedSeconds: summary.elapsedSeconds ?? (Date.now() - started) / 1000 };
}

async function run(flags) {
  const { cases: all, report, rates } = loadCases();
  const broken = report.filter(r => r.problems.length);
  if (broken.length) throw new Error(`Fix the case set first (npm run cases:check): ${broken.map(b => b.id).join(', ')}`);
  const wanted = flags.cases ? new Set(flags.cases.split(',')) : null;
  const cases = all.filter(c => c.split === flags.split && (!wanted || wanted.has(c.id)));
  if (!cases.length) throw new Error(`No ${flags.split} cases to run.`);
  const settings = flags.settings.split(',');
  if (settings.some(s => !SETTINGS.includes(s))) throw new Error('--settings takes A, B and/or C.');
  const runs = Number(flags.runs), maxRepairs = Number(flags['max-repairs']), jobs = Math.max(1, Number(flags.jobs));
  if (!Number.isInteger(runs) || runs < 1 || !Number.isInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 5) throw new Error('Check --runs and --max-repairs.');
  const frozen = checkFrozen(all);
  if (flags.split === 'final' && !flags['allow-unfrozen']) {
    if (!frozen.frozen) throw new Error('The final split is not frozen. Run npm run cases:freeze first (or pass --allow-unfrozen for a trial).');
    if (frozen.problems.length) throw new Error(`The final split changed after the freeze: ${frozen.problems.join('; ')}`);
  }
  const prompts = checkPrompts();
  if (prompts.problems.length && !flags['allow-unfrozen'])
    throw new Error(`The agent prompts changed after the freeze: ${prompts.problems.join('; ')}`);
  const local = Boolean(process.env.AGENT2_BASE_URL);
  const model = local ? process.env.AGENT2_MODEL : DEFAULT_MODEL;
  if (!model) throw new Error('Set AGENT2_MODEL to the model served at AGENT2_BASE_URL.');
  const scoring = flags['no-scoring'] ? null : require('../scoring/harness.cjs');
  const scoringOn = Boolean(scoring?.available());
  const config = { name: flags.name, split: flags.split, settings, runs, maxRepairs, model, modelLabel: flags['model-label'] ?? model,
    servedLocally: local, promptsFrozen: prompts.frozen ? { frozenAt: prompts.frozenAt, intact: !prompts.problems.length } : null, frozen: frozen.frozen ? { version: frozen.version, frozenAt: frozen.frozenAt, intact: !frozen.problems.length, textsNotCompared: frozen.textsNotCompared } : null,
    cases: cases.map(c => ({ id: c.id, origin: c.origin.kind, hash: sha256(JSON.stringify(c.gold) + c.currency) })),
    scoringSuite: scoringOn ? scoring.suiteVersion() : null };
  const dir = dirOf(flags.name), configFile = path.join(dir, 'config.json'), resultsFile = path.join(dir, 'results.jsonl');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(configFile)) {
    const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    for (const key of ['split', 'runs', 'maxRepairs', 'model', 'scoringSuite'])
      if (JSON.stringify(saved[key]) !== JSON.stringify(config[key])) throw new Error(`This experiment was started with a different ${key}. Use a new --name.`);
    if (JSON.stringify(saved.cases) !== JSON.stringify(config.cases)) throw new Error('The cases changed since this experiment started. Use a new --name.');
  } else fs.writeFileSync(configFile, JSON.stringify({ ...config, createdAt: new Date().toISOString(), gitCommit: gitCommit() }, null, 2));

  const done = new Map(readJsonl(resultsFile).map(r => [r.key, r]));
  const queue = [];
  for (const c of cases) for (const setting of settings) for (let r = 1; r <= runs; r++) {
    const key = `${c.id}.${setting}.${r}`, previous = done.get(key);
    if (previous && !(flags['retry-errors'] && previous.toolError)) continue;
    queue.push({ key, case: c, setting, run: r });
  }
  const hre = require('hardhat');
  const { BrowserProvider } = require('ethers');
  const provider = new BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
  const [client, developer] = await Promise.all([provider.getSigner(0), provider.getSigner(1)]);
  const ctx = { dir, rates, model, modelLabel: config.modelLabel, maxRepairs, scoring: scoringOn ? scoring : null,
    chain: { client }, wallets: { client: await client.getAddress(), provider: await developer.getAddress() } };
  console.log(`${queue.length} run(s) to do (${done.size} already recorded) for ${cases.length} ${flags.split} case(s), `
    + `settings ${settings.join(',')}, ${runs} run(s) each, model ${config.modelLabel}${scoringOn ? `, scoring ${config.scoringSuite}` : ', no scoring tests yet'}.`);
  let next = 0, finished = 0;
  async function worker() {
    while (next < queue.length) {
      const job = queue[next++];
      let line;
      try { line = await runJob(job, ctx); }
      catch (error) { line = { key: job.key, caseId: job.case.id, split: job.case.split, origin: job.case.origin.kind, setting: job.setting,
        run: job.run, model: ctx.modelLabel, status: 'toolError', toolError: true, error: String(error.message).slice(0, 300), finishedAt: new Date().toISOString() }; }
      fs.appendFileSync(resultsFile, JSON.stringify(line) + '\n');
      finished++;
      const score = line.scoring?.total ? ` score ${line.scoring.passed}/${line.scoring.total}` : '';
      console.log(`[${finished}/${queue.length}] ${line.key}: ${line.status}${line.toolError ? ` (${line.error ?? 'tool error'})` : ''}`
        + `${line.repairs !== undefined ? `, ${line.repairs} repair(s)` : ''}${score}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length || 1) }, worker));
  writeReport(flags.name);
}

// ---- report ----
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const pct = x => x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`;
const num = (x, d = 1) => x === null || x === undefined ? 'n/a' : Number(x).toFixed(d);
function seeded(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

function scoreOf(r) { // share of final scoring tests passed; a contract that does not compile scores 0
  if (!r.scoring) return null;
  if (r.scoring.notCompiled) return 0;
  return r.scoring.total ? r.scoring.passed / r.scoring.total : null;
}
const devOf = r => r.final?.devClauses?.total ? r.final.devClauses.passed / r.final.devClauses.total : (r.compiled ? null : 0);

function perAgreement(rows, value) {
  const by = new Map();
  for (const r of rows) { const v = value(r); if (v === null) continue; (by.get(r.caseId) ?? by.set(r.caseId, []).get(r.caseId)).push(v); }
  return new Map([...by].map(([id, vs]) => [id, mean(vs)]));
}

function paired(a, b) { // b minus a over the agreements both have; 95% bootstrap interval
  const ids = [...a.keys()].filter(id => b.has(id));
  if (!ids.length) return null;
  const diffs = ids.map(id => b.get(id) - a.get(id)), rnd = seeded(20261216), means = [];
  for (let i = 0; i < 10000; i++) means.push(mean(diffs.map(() => diffs[Math.floor(rnd() * diffs.length)])));
  means.sort((x, y) => x - y);
  return { n: ids.length, meanDiff: mean(diffs), low: means[249], high: means[9749],
    wins: diffs.filter(d => d > 1e-9).length, ties: diffs.filter(d => Math.abs(d) <= 1e-9).length, losses: diffs.filter(d => d < -1e-9).length };
}

function writeReport(name) {
  const dir = dirOf(name);
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const all = readJsonl(path.join(dir, 'results.jsonl'));
  const latest = [...new Map(all.map(r => [r.key, r])).values()]; // a retried tool error replaces the earlier line
  const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'experiments/prices.json'), 'utf8')).models[config.model] ?? null;
  const cost = r => prices && !config.servedLocally ? (r.usage.input * prices.inputPerMillion + r.usage.output * prices.outputPerMillion) / 1e6 : null;
  const scored = latest.some(r => r.scoring);
  const settings = {};
  for (const s of config.settings) {
    const rows = latest.filter(r => r.setting === s), ok = rows.filter(r => !r.toolError);
    const agreement = perAgreement(ok, scoreOf);
    settings[s] = { runs: rows.length, toolErrors: rows.length - ok.length,
      compileRate: mean(ok.map(r => r.compiled ? 1 : 0)), deployRate: mean(ok.map(r => r.deployed ? 1 : 0)),
      devClausePassRate: mean(ok.map(devOf).filter(v => v !== null)),
      scorePassRate: scored ? mean([...agreement.values()]) : null,
      scorePassRateAdapted: scored ? mean([...perAgreement(ok.filter(r => r.origin === 'adapted'), scoreOf).values()]) : null,
      scorePassRateReal: scored ? mean([...perAgreement(ok.filter(r => r.origin === 'real'), scoreOf).values()]) : null,
      allScoringTestsPassed: scored ? mean(ok.map(r => r.scoring && !r.scoring.notCompiled && r.scoring.total && r.scoring.passed === r.scoring.total ? 1 : 0)) : null,
      runsWithCriticalFailures: scored ? ok.filter(r => r.scoring && (r.scoring.notCompiled || r.scoring.criticalFailed > 0)).length : null,
      criticalTestFailures: scored ? ok.reduce((n, r) => n + (r.scoring?.criticalFailed ?? 0), 0) : null,
      slitherBlockingFirst: mean(ok.map(r => r.first?.slitherBlocking).filter(v => v !== null && v !== undefined)),
      slitherBlockingFinal: mean(ok.map(r => r.final?.slitherBlocking).filter(v => v !== null && v !== undefined)),
      repairs: mean(ok.map(r => r.repairs)), inputTokens: mean(ok.map(r => r.usage.input)), outputTokens: mean(ok.map(r => r.usage.output)),
      costPerRun: mean(ok.map(cost).filter(v => v !== null)), costTotal: ok.map(cost).filter(v => v !== null).reduce((a, b) => a + b, 0),
      secondsPerRun: mean(ok.map(r => r.elapsedSeconds)), agreements: Object.fromEntries(agreement) };
  }
  const comparisons = {};
  for (const [a, b] of [['A', 'B'], ['B', 'C'], ['A', 'C']]) {
    if (!settings[a] || !settings[b]) continue;
    const value = scored ? scoreOf : devOf;
    const rowsOf = s => latest.filter(r => r.setting === s && !r.toolError);
    comparisons[`${b} vs ${a}`] = { metric: scored ? 'final scoring pass rate' : 'development clause pass rate',
      ...paired(perAgreement(rowsOf(a), value), perAgreement(rowsOf(b), value)) };
  }
  const prompts = [...new Set(latest.map(r => r.promptVersion).filter(Boolean))];
  const summary = { name, config, generatedAt: new Date().toISOString(), resultLines: latest.length, promptVersions: prompts, settings, comparisons };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2));

  const lines = [`# Experiment ${name}`, '',
    `${config.split} split, ${config.cases.length} agreement(s), settings ${config.settings.join('/')}, ${config.runs} run(s) each, at most ${config.maxRepairs} repairs for B and C.`,
    `Model ${config.modelLabel}${config.servedLocally ? ' (served locally)' : ''}; prompt ${prompts.join(', ') || 'n/a'}; `
      + `case freeze ${config.frozen ? `${config.frozen.version}${config.frozen.intact ? '' : ' (CHANGED)'}` : 'none'}; scoring ${config.scoringSuite ?? 'none yet'}.`,
    `Tool outages are counted apart and left out of every rate. A contract that does not compile scores 0.`, '',
    '| Measure | ' + config.settings.join(' | ') + ' |', '|---|' + config.settings.map(() => '---|').join('')];
  const row = (label, f) => lines.push(`| ${label} | ${config.settings.map(s => f(settings[s])).join(' | ')} |`);
  row('Runs (tool outages)', s => `${s.runs} (${s.toolErrors})`);
  if (scored) {
    row('**Final scoring pass rate** (mean per agreement)', s => `**${pct(s.scorePassRate)}**`);
    row('  adapted agreements', s => pct(s.scorePassRateAdapted));
    row('  real agreements', s => pct(s.scorePassRateReal));
    row('Runs passing every scoring test', s => pct(s.allScoringTestsPassed));
    row('Runs with a critical payment error', s => String(s.runsWithCriticalFailures));
  }
  row('Development clause pass rate', s => pct(s.devClausePassRate));
  row('Compile rate', s => pct(s.compileRate));
  row('Deploy rate (local chain)', s => pct(s.deployRate));
  row('Slither High/Medium, first attempt', s => num(s.slitherBlockingFirst, 2));
  row('Slither High/Medium, final', s => num(s.slitherBlockingFinal, 2));
  row('Repair rounds per run', s => num(s.repairs, 2));
  row('Input / output tokens per run', s => `${num(s.inputTokens, 0)} / ${num(s.outputTokens, 0)}`);
  row('Cost per run (USD)', s => s.costPerRun === null ? 'n/a' : `$${s.costPerRun.toFixed(4)}`);
  row('Seconds per run', s => num(s.secondsPerRun, 1));
  lines.push('', '## Paired comparisons (per agreement)', '');
  for (const [label, c] of Object.entries(comparisons)) lines.push(c.n ? `- ${label}: ${c.metric} ${c.meanDiff >= 0 ? '+' : ''}${(100 * c.meanDiff).toFixed(1)} points `
    + `(95% bootstrap interval ${(100 * c.low).toFixed(1)} to ${(100 * c.high).toFixed(1)}); better on ${c.wins}, same on ${c.ties}, worse on ${c.losses} of ${c.n} agreements.` : `- ${label}: no paired data yet.`);
  const outages = latest.filter(r => r.toolError);
  if (outages.length) lines.push('', '## Tool outages', '', ...outages.map(r => `- ${r.key}: ${r.error ?? r.status}`));
  fs.writeFileSync(path.join(dir, 'summary.md'), lines.join('\n') + '\n');
  console.log(`Report: ${path.relative(ROOT, path.join(dir, 'summary.md'))}`);
  return summary;
}

async function main(argv) {
  const { command, flags } = parseArgs(argv);
  if (command === 'run') return run(flags);
  if (command === 'report') return writeReport(flags.name);
  console.log('Usage: npm run experiment -- run --name <name> [--split development|final] [--settings A,B,C] [--runs 3] [--max-repairs 3] [--jobs 2] [--cases a,b] [--model-label x] [--allow-unfrozen] [--retry-errors] [--no-scoring]\n       npm run experiment -- report --name <name>');
}

if (require.main === module) main(process.argv.slice(2)).then(() => process.exit(process.exitCode ?? 0), error => { console.error(error.message); process.exit(1); });
module.exports = { run, reportFacts, writeReport, paired, scoreOf, parseArgs };
