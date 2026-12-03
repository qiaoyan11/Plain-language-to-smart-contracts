#!/usr/bin/env node
// Scores Agent 1 on the case set through the running app, the way a user would use it: the
// agreement text is the first message, and each question is answered from the case's answer
// sheet. The rules it reaches are compared with the gold rules field by field. With
// --end-to-end the confirmed rules continue through generation (setting C) and deployment, so a
// failure can be traced to reading the agreement or to writing the contract. See docs/EVALUATION.md.
//   npm run demo:live                                   (in another terminal)
//   npm run eval:cases -- --name agent1-dev --split development
//   npm run eval:cases -- --name e2e-final --split final --runs 3 --end-to-end
const fs = require('node:fs');
const path = require('node:path');
const { formatEther } = require('ethers');
const { loadCases, toWei, readRates, ROOT } = require('./lib/cases.cjs');

const api = (process.env.LOCAL_API_URL || `http://127.0.0.1:${process.env.LOCAL_API_PORT || 3001}`) + '/api';
const MAX_TURNS = 5;
const OUT = process.env.ACCORD_EXPERIMENTS_DIR ? path.resolve(process.env.ACCORD_EXPERIMENTS_DIR) : path.join(ROOT, 'experiments');
const key = label => `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`.replace(/[^A-Za-z0-9_-]/g, '');

async function call(route, body) {
  const response = await fetch(api + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status} ${data?.error ?? ''}`.trim());
  return data;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// The reply a user with the answer sheet would give to the open questions and unsupported terms.
function answerFor(c, result) {
  const lines = [];
  for (const q of result.questions ?? []) lines.push(c.answers[q.field] ?? c.answers.default);
  if ((result.unsupportedTerms ?? []).length && !result.questions?.length) lines.push(c.answers.unsupportedTerms ?? c.answers.default);
  return [...new Set(lines)].join('\n') || c.answers.default;
}

// Gold amounts are in the agreement's currency; the draft's amounts are wei at the rate it recorded.
function inCurrency(wei, c, draft) {
  if (c.currency === 'ETH') return Number(formatEther(wei));
  const rate = (draft.result?.exchangeRates ?? []).find(r => r.currency === c.currency);
  return rate ? Number(formatEther(wei)) * Number(rate.unitsPerEth) : null;
}
const close = (a, b) => a !== null && Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.0005);

function compare(c, draft) {
  const spec = draft.result?.draftSpec ?? {}, gold = c.gold, ms = spec.milestones ?? [];
  const amounts = gold.milestones.map((g, i) => ms[i]?.amountWei ? close(inCurrency(ms[i].amountWei, c, draft), Number(g.amount)) : false);
  const total = gold.milestones.reduce((s, m) => s + Number(m.amount), 0);
  const flagged = [...(draft.result?.unsupportedTerms ?? []), ...(draft.settledTerms ?? []), ...(draft.result?.separateTerms ?? [])];
  const fields = {
    ready: draft.result?.status === 'readyForConfirmation',
    milestoneCount: ms.length === gold.milestones.length,
    amounts: amounts.every(Boolean) && ms.length === gold.milestones.length,
    total: spec.totalAmountWei ? close(inCurrency(spec.totalAmountWei, c, draft), total) : false,
    // Not scored where the contract's review period cannot be written in calendar days (gold.reviewPeriodNote).
    reviewPeriod: gold.reviewPeriodScored === false ? null
      : (spec.reviewPeriodSeconds ?? null) === (gold.reviewPeriodDays ? Math.round(gold.reviewPeriodDays * 86400) : null),
    changeRequestLimit: gold.reviewPeriodScored === false ? null
      : !gold.reviewPeriodDays || (spec.changeRequestLimit ?? 0) === (gold.changeRequestLimit ?? 0),
    unsupportedFlagged: gold.unsupportedTerms.length ? flagged.length > 0 : null,
  };
  const correct = Object.values(fields).every(v => v !== false);
  // A milestone may still lack its amount while Agent 1 asks for it.
  return { fields, correct, amountsSeen: ms.map(m => m.amountWei ? inCurrency(m.amountWei, c, draft) : null), flagged };
}

async function converse(c) {
  let draft = await call('/drafts', {}), turns = 0, message = fs.readFileSync(c.textFile, 'utf8');
  const questions = [];
  let firstTurnCorrect = false;
  while (turns < MAX_TURNS) {
    draft = await call(`/drafts/${draft.id}/messages`, { message, expectedRevision: draft.revision, requestKey: key(`case-${c.id}-${turns}`) });
    turns++;
    // Every amount of a case is written in its text, so the best reading needs no question at all.
    if (turns === 1) firstTurnCorrect = compare(c, draft).correct;
    const result = draft.result;
    if (!result || result.status !== 'needsClarification' && !(result.unsupportedTerms ?? []).length) break;
    questions.push(...(result.questions ?? []).map(q => q.field));
    message = answerFor(c, result);
  }
  return { draft, turns, questions, firstTurnCorrect };
}

async function endToEnd(draft) {
  const confirmed = await call(`/drafts/${draft.id}/confirmation`, { approved: true, expectedRevision: draft.revision });
  const p = confirmed.project, agreement = confirmed.agreement;
  const ids = { specVersion: agreement.spec.specVersion, confirmationId: agreement.confirmation.confirmationId };
  const started = await call(`/projects/${p.id}/generation-runs`, { ...ids, idempotencyKey: key('e2e') });
  let run = started.run ?? started;
  for (let waited = 0; !run.finishedAt && waited < 40 * 60; waited += 5) {
    await pause(5000);
    run = await call(`/projects/${p.id}/generation-runs/${run.id}`);
  }
  const result = run.result ?? null, e2e = { projectId: p.id, runStatus: run.status, contractStatus: result?.status ?? null,
    repairs: Math.max(0, (result?.attempts?.length ?? 1) - 1), deployed: false, scoring: null };
  const artifact = result?.validationReport?.artifact;
  if (artifact) {
    const scoring = require('../scoring/harness.cjs');
    if (scoring.available()) e2e.scoring = await scoring.score({ artifact, spec: agreement.spec, caseData: null });
  }
  if (run.generatedDeploymentEnabled) {
    try { await call(`/projects/${p.id}/generation-runs/${run.id}/deployment`, { approved: true, ...ids }); e2e.deployed = true; }
    catch (error) { e2e.deployError = error.message; }
  }
  return e2e;
}

function summarize(name, config, rows) {
  const ok = rows.filter(r => !r.error), fieldNames = Object.keys(ok[0]?.fields ?? {});
  const rate = (f, list = ok) => { const vs = list.map(r => r.fields[f]).filter(v => v !== null && v !== undefined); return vs.length ? vs.filter(Boolean).length / vs.length : null; };
  const pct = x => x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`;
  const lines = [`# Agent 1 on the ${config.split} cases: ${name}`, '',
    `${new Set(rows.map(r => r.caseId)).size} agreement(s), ${config.runs} run(s) each; questions answered from each case's answer sheet.`, '',
    `- Rules fully correct: ${pct(ok.length ? ok.filter(r => r.correct).length / ok.length : null)} of ${ok.length} run(s) (adapted ${pct(ok.filter(r => r.origin === 'adapted').length ? ok.filter(r => r.origin === 'adapted' && r.correct).length / ok.filter(r => r.origin === 'adapted').length : null)}, real ${pct(ok.filter(r => r.origin === 'real').length ? ok.filter(r => r.origin === 'real' && r.correct).length / ok.filter(r => r.origin === 'real').length : null)})`,
    ...fieldNames.map(f => `- ${f}: ${pct(rate(f))}`),
    `- Question turns per run: ${(ok.reduce((s, r) => s + r.turns, 0) / (ok.length || 1)).toFixed(2)}`,
    `- Correct from the first message, without a question: ${pct(ok.length ? ok.filter(r => r.firstTurnCorrect).length / ok.length : null)}`,
    `- Runs that asked for a total or installment the agreement states: ${pct(ok.length ? ok.filter(r => r.amountQuestions > 0).length / ok.length : null)}`
      + ` (${ok.reduce((s, r) => s + (r.amountQuestions ?? 0), 0)} such question(s))`,
    ...(rows.length > ok.length ? [`- Errors (left out above): ${rows.length - ok.length}`,
      `- Rules fully correct, an error counted as wrong: ${pct(rows.filter(r => r.correct).length / rows.length)} of ${rows.length} run(s)`] : [])];
  const e2e = ok.filter(r => r.e2e);
  if (e2e.length) {
    const where = r => !r.correct ? 'reading the agreement' : r.e2e.contractStatus !== 'validated' ? 'writing the contract'
      : r.e2e.scoring && r.e2e.scoring.passed < r.e2e.scoring.total ? 'writing the contract (scoring tests)' : 'none';
    const counts = {};
    for (const r of e2e) counts[where(r)] = (counts[where(r)] ?? 0) + 1;
    lines.push('', '## End to end', '', ...Object.entries(counts).map(([k, n]) => `- Failure in ${k}: ${n} of ${e2e.length}`.replace('Failure in none', 'No failure')));
  }
  fs.writeFileSync(path.join(OUT, name, 'summary.md'), lines.join('\n') + '\n');
  return lines.join('\n');
}

async function main(argv) {
  const flags = { split: 'development', runs: '1' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (k === 'end-to-end') flags[k] = true; else flags[k] = argv[++i];
  }
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(flags.name ?? '')) throw new Error('Give the evaluation a --name.');
  const { cases: all, report } = loadCases();
  if (report.some(r => r.problems.length)) throw new Error('Fix the case set first (npm run cases:check).');
  const wanted = flags.cases ? new Set(flags.cases.split(',')) : null;
  const cases = all.filter(c => c.split === flags.split && c.hasText && (!wanted || wanted.has(c.id)));
  if (!cases.length) throw new Error(`No ${flags.split} cases with their agreement text on this machine.`);
  const context = await call('/drafts/context').catch(() => null);
  if (!context?.clarificationEnabled) throw new Error('Start the app with npm run demo:live first (Agent 1 must be on).');
  const config = { split: flags.split, runs: Number(flags.runs), endToEnd: Boolean(flags['end-to-end']), api, startedAt: new Date().toISOString() };
  const dir = path.join(OUT, flags.name), file = path.join(dir, 'results.jsonl');
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'config.json'))) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2));
  const done = new Set((fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []).filter(r => !r.error).map(r => r.key));
  for (const c of cases) for (let n = 1; n <= config.runs; n++) {
    const k = `${c.id}.${n}`;
    if (done.has(k)) continue;
    let row = { key: k, caseId: c.id, split: c.split, origin: c.origin.kind, run: n };
    try {
      const { draft, turns, questions, firstTurnCorrect } = await converse(c);
      // A question about the total or an installment asks for a figure the agreement already gives.
      const amountQuestions = questions.filter(f => /^(totalAmountWei|milestones)/.test(f)).length;
      row = { ...row, turns, questions, amountQuestions, firstTurnCorrect, status: draft.result?.status ?? null, ...compare(c, draft) };
      if (config.endToEnd && row.fields.ready) row.e2e = await endToEnd(draft);
      else await call(`/drafts/${draft.id}/discard`, {}).catch(() => {});
    } catch (error) { row.error = error.message; }
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
    console.log(`${row.error ? 'ERROR' : row.correct ? 'ok   ' : 'WRONG'} ${k} ${row.error ?? `${row.turns} turn(s)`}`
      + `${row.e2e ? `; contract ${row.e2e.contractStatus}${row.e2e.scoring ? ` score ${row.e2e.scoring.passed}/${row.e2e.scoring.total}` : ''}` : ''}`);
  }
  const rows = [...new Map(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => [r.key, r])).values()];
  console.log('\n' + summarize(flags.name, config, rows));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { answerFor, compare, inCurrency };
