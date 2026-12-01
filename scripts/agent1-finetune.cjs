#!/usr/bin/env node
// Agent 1 fine-tuning: data and evaluation (finetune/agent1/README.md).
//   npm run ft:agent1 -- requests [--split train|valid|test] [--limit N] [--writer openai:gpt-6.1-sol] [--jobs 4]
//       Everyday requests with known answers, written by a model and checked by code.
//   npm run ft:agent1 -- collect --split train|valid [--teacher gpt-6.1-sol] [--base-url URL]
//       A strong model answers them as Agent 1 through the app; every model call is recorded.
//       Train also runs the development real contracts. Paid. Never the test split.
//   npm run ft:agent1 -- dataset
//       Training files from the conversations that reached the right agreement.
//   npm run ft:agent1 -- eval --label hosted-mini [--base-url URL --model NAME]
//       The test requests, the everyday requests and the final real contracts, for any model.
//   npm run ft:agent1 -- report
//       All evaluated models side by side.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readEnvFile } = require('../backend/sepolia.cjs');
const { post, parseModelJson } = require('./real-cases.cjs');
const { loadCases, ROOT } = require('./lib/cases.cjs');

const HERE = path.join(ROOT, 'finetune', 'agent1');
const REQUESTS = process.env.AGENT1_FT_REQUESTS ? path.resolve(process.env.AGENT1_FT_REQUESTS) : path.join(HERE, 'requests');
const RESULTS = process.env.AGENT1_FT_RESULTS ? path.resolve(process.env.AGENT1_FT_RESULTS) : path.join(HERE, 'results');
// Recorded calls and training files can hold real agreement text: data/private only.
const WORK = process.env.AGENT1_FT_DIR ? path.resolve(process.env.AGENT1_FT_DIR) : path.join(ROOT, 'data', 'private', 'agent1-finetune');
const SIZES = { train: 250, valid: 20, test: 30 };
const HOSTED = 'https://api.openai.com/v1';
const env = (() => { const file = readEnvFile(path.join(ROOT, '.env')); return name => String(process.env[name] || file[name] || '').trim(); })();

// ------------------------------------------------------------------ Plans (no model needed)

// A fixed random sequence per split and index, so the same plans come out on every machine.
function rng(seed) {
  let a = parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 8), 16);
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
const weighted = (r, list) => { const total = list.reduce((s, x) => s + x.w, 0); let x = r() * total; for (const item of list) { x -= item.w; if (x < 0) return item; } return list.at(-1); };

const DOMAINS = [
  ['logo and brand kit for a coffee shop', '咖啡店的logo和品牌设计', [['first concepts', '初稿'], ['final logo files', '最终源文件'], ['brand guide', '品牌手册'], ['business card design', '名片设计']]],
  ['restaurant website', '餐厅网站', [['design mockups', '设计稿'], ['homepage live', '首页上线'], ['full site launch', '全站上线'], ['two weeks of fixes', '两周修改期结束']]],
  ['wedding photography', '婚礼跟拍', [['booking the date', '定档'], ['wedding day shoot', '婚礼当天拍摄'], ['edited photos delivered', '精修照片交付'], ['printed album', '相册交付']]],
  ['kitchen renovation', '厨房翻新', [['work starts', '开工'], ['plumbing and wiring done', '水电完工'], ['cabinets installed', '橱柜安装完成'], ['final inspection', '完工验收']]],
  ['booking app for a gym', '健身房预约小程序', [['wireframes', '原型图'], ['beta build', '测试版'], ['public release', '正式上线'], ['first month of support', '首月维护']]],
  ['translation of a 40-page manual', '40页说明书翻译', [['first half translated', '前半部分译完'], ['full draft', '全文初稿'], ['proofread final', '校对定稿']]],
  ['promo video edit', '宣传片剪辑', [['rough cut', '粗剪'], ['fine cut', '精剪'], ['color and sound final', '调色混音定稿']]],
  ['math tutoring, 20 lessons', '数学家教20节课', [['first 10 lessons', '前10节课'], ['last 10 lessons', '后10节课']]],
  ['interior design for a two-bedroom flat', '两居室室内设计', [['floor plan', '平面方案'], ['3D renderings', '效果图'], ['construction drawings', '施工图']]],
  ['podcast editing, 8 episodes', '8期播客剪辑', [['first 4 episodes', '前4期'], ['last 4 episodes', '后4期']]],
  ['garden landscaping', '花园景观改造', [['design plan', '设计方案'], ['paving done', '铺装完工'], ['planting done', '绿植种完']]],
  ['online store setup', '网店搭建', [['store design', '店铺设计'], ['products uploaded', '商品上架'], ['store launch', '正式开店']]],
  ['custom dining table', '定制餐桌', [['wood ordered', '备料'], ['table finished', '做好'], ['delivered and installed', '送货安装']]],
  ['market research report', '市场调研报告', [['survey design', '问卷设计'], ['data collected', '数据收集完成'], ['final report', '最终报告']]],
  ["children's book illustrations", '童书插画', [['character sketches', '角色草图'], ['half the illustrations', '一半插画'], ['all illustrations', '全部插画']]],
  ['company event planning', '公司年会策划', [['venue booked', '场地确定'], ['program and suppliers confirmed', '流程和供应商确定'], ['event day', '活动当天'], ['wrap-up report', '活动总结']]],
];
const CURRENCIES = [{ code: 'USD', w: 30 }, { code: 'CNY', w: 22 }, { code: 'EUR', w: 10 }, { code: 'GBP', w: 9 }, { code: 'ETH', w: 10 },
  { code: 'JPY', w: 6 }, { code: 'HKD', w: 5 }, { code: 'CAD', w: 8 }];
const TOTALS = {
  USD: [400, 500, 600, 800, 1000, 1200, 1500, 2000, 2400, 3000, 3600, 4000, 5000, 6000, 8000, 10000, 12000],
  CNY: [2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000, 15000, 20000, 30000, 38000, 50000, 80000],
  HKD: [3000, 5000, 8000, 10000, 16000, 20000, 40000], JPY: [50000, 80000, 100000, 150000, 200000, 300000, 500000],
  ETH: ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.8', '1', '1.2', '1.5', '2', '3'],
};
TOTALS.EUR = TOTALS.GBP = TOTALS.CAD = TOTALS.USD;
const PATTERNS = [[100, 12], [50, 50, 16], [30, 70, 8], [40, 60, 6], [20, 80, 5], [25, 75, 5], [30, 40, 30, 8], [40, 30, 30, 6],
  [20, 30, 50, 6], [50, 25, 25, 5], [30, 30, 40, 5], [25, 25, 25, 25, 5], [10, 30, 30, 30, 4], [20, 20, 30, 30, 4]]
  .map(p => ({ shares: p.slice(0, -1), w: p.at(-1) }));
const TONES = ['a casual chat message', 'short and to the point', 'detailed, with a little background about the project',
  'a bit messy, typed quickly on a phone', 'polite and formal'];

const UNIT = 10n ** 18n;
const units = s => { const [i, f = ''] = String(s).split('.'); return BigInt(i) * UNIT + BigInt((f + '0'.repeat(18)).slice(0, 18) || '0'); };
const decimal = u => { const i = u / UNIT, f = (u % UNIT).toString().padStart(18, '0').replace(/0+$/, ''); return f ? `${i}.${f}` : `${i}`; };

function plan(split, index) {
  const r = rng(`agent1-ft:${split}:${index}`);
  const currency = weighted(r, CURRENCIES).code;
  const language = r() < (currency === 'CNY' ? 0.85 : currency === 'JPY' ? 0 : 0.2) ? 'zh' : 'en';
  const pattern = weighted(r, PATTERNS).shares, n = pattern.length;
  const domain = pick(r, DOMAINS.filter(d => d[2].length >= n));
  const total = String(pick(r, TOTALS[currency]));
  const stages = n === 1 ? [domain[2].at(-1)] : domain[2].slice(0, n);
  const amounts = pattern.map(s => decimal(units(total) * BigInt(s) / 100n));
  const mode = n === 1 ? 'amounts' : weighted(r, [{ m: 'amounts', w: 40 }, { m: 'percent', w: 25 }, { m: 'rest', w: 20 }, { m: 'missing-total', w: 15 }]).m;
  const payments = stages.map((stage, i) => ({ title: stage[language === 'zh' ? 1 : 0], amount: amounts[i], share: pattern[i],
    stated: mode === 'amounts' ? 'amount' : mode === 'rest' && i === n - 1 ? 'rest'
      : mode === 'rest' ? (r() < 0.5 ? 'amount' : 'percent') : 'percent' }));
  const reviewPeriodDays = r() < 0.2 ? pick(r, [3, 5, 7, 10, 14]) : null;
  return { id: `ft-${split}-${String(index + 1).padStart(3, '0')}`, language, tone: pick(r, TONES), deal: domain[language === 'zh' ? 1 : 0],
    currency, total, mode, totalStated: mode !== 'amounts' || r() < 0.6, payments, reviewPeriodDays };
}

// ------------------------------------------------------------------ Writing and checking a request

const WRITER = `You write test messages for an assistant that turns a service deal into milestone payments.
Write what the client would type to the assistant about the deal below, in the given language and tone, as a real person would.
Rules:
- State exactly the payment facts listed under "Must state", in that order, and nothing that changes them: no other amounts, discounts, deposits, fees, hourly rates or taxes.
- Write every amount with digits ("2,400", "2400", "$2.4k"; in Chinese "1.5万" or "15000元" is fine). Never spell an amount out in words, and never write forms like "3万8".
- Do not mention escrow, blockchain, smart contracts, wallets or crypto, unless the currency is ETH.
- Do not ask the assistant any question and do not add conditions about refunds, cancellation or deadlines.
Return JSON only: {"message": "...", "followUp": "..." or null, "quotes": {"total": "...", "payments": ["...", ...], "review": "..."}}.
Each quote is copied character for character from the message: "total" is the words that state the total (from followUp when the message must not state it; null when the total is not stated), "payments" has one quote per payment that states it, "review" the words that state the review rule (null if none).`;

function writerPrompt(p) {
  const money = a => `${a} ${p.currency}`;
  const lines = [`Language: ${p.language === 'zh' ? 'Simplified Chinese' : 'English'}`, `Tone: ${p.tone}`, `Deal: ${p.deal}`,
    `Currency: ${p.currency} (write it as a person would: a symbol, a word or the code)`, 'Must state:'];
  if (p.mode === 'missing-total') lines.push('- Do NOT state the total or any amount in the message: give every payment as a share of the price.'
    + ` The followUp is a short reply to "What is the total price?" that gives ${money(p.total)}.`);
  else if (p.totalStated) lines.push(`- The total: ${money(p.total)}`);
  else lines.push('- Do not state the total; state each payment amount.');
  p.payments.forEach((m, i) => lines.push(`- Payment ${i + 1}, when "${m.title}": ` + (m.stated === 'amount' ? `the amount ${money(m.amount)}`
    : m.stated === 'rest' ? 'the rest of the price (say it is the remaining balance; do not give its amount or share)'
      : `${m.share}% of the total${m.share === 50 ? ' (you may say "half" instead)' : ''}; do not give its amount`)));
  lines.push(p.reviewPeriodDays ? `- If the client has not objected within ${p.reviewPeriodDays} days after a delivery, it counts as approved.`
    : '- Say nothing about review periods or automatic approval.');
  return lines.join('\n');
}

const MULTIPLIER = { k: 1e3, K: 1e3, '千': 1e3, '万': 1e4, w: 1e4, W: 1e4 };
function numbersIn(text) {
  const found = [];
  // A Latin k or w multiplies only as a word of its own ("3k", "1.5w"), never as the start of the
  // next word: "£7,500 when the site is live" is 7,500, not 75 million.
  for (const m of String(text).matchAll(/(\d+(?:[,，]\d{3})*(?:\.\d+)?)\s*([千万]|[kKwW](?![A-Za-z]))?/g))
    found.push(Number(m[1].replace(/[,，]/g, '')) * (MULTIPLIER[m[2]] ?? 1));
  return found;
}
const has = (text, value) => numbersIn(text).some(n => Math.abs(n - Number(value)) <= Math.abs(Number(value)) * 1e-9);
const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const REST = /\b(rest|remaining|remainder|balance|the others?)\b|剩下|剩余|其余|余款|尾款|余下/i;
const HALF = /\bhalf\b|一半|对半|各半/i;
const OFF_TOPIC = /escrow|blockchain|smart contract|wallet|crypto|托管|区块链|智能合约|钱包|加密货币/i;

function checkRequest(p, reply) {
  const problems = [], need = (ok, message) => { if (!ok) problems.push(message); };
  const message = norm(reply?.message), followUp = reply?.followUp ? norm(reply.followUp) : null, q = reply?.quotes ?? {};
  need(message.length >= 15 && message.length <= 1500, 'message length');
  if (p.currency !== 'ETH') need(!OFF_TOPIC.test(message + ' ' + (followUp ?? '')), 'mentions escrow, wallets or crypto');
  const inMessage = s => typeof s === 'string' && norm(s).length >= 2 && message.includes(norm(s));
  if (p.mode === 'missing-total') {
    need(followUp && has(followUp, p.total), 'the follow-up does not give the total');
    need(![p.total, ...p.payments.map(m => m.amount)].some(v => has(message, v)), 'the message gives an amount it must leave out');
  } else {
    need(!followUp, 'unexpected follow-up');
    if (p.totalStated) need(inMessage(q.total) && has(q.total, p.total), 'total not quoted with its amount');
  }
  const quotes = Array.isArray(q.payments) ? q.payments : [];
  need(quotes.length === p.payments.length, 'one quote per payment');
  p.payments.forEach((m, i) => {
    const quote = quotes[i];
    if (!inMessage(quote)) return need(false, `payment ${i + 1} quote is not in the message`);
    if (m.stated === 'amount') need(has(quote, m.amount), `payment ${i + 1} quote lacks ${m.amount}`);
    else if (m.stated === 'rest') need(REST.test(quote), `payment ${i + 1} quote does not say "the rest"`);
    else need(new RegExp(`(?<![\\d.])${m.share}\\s*(%|％|percent)|百分之${m.share}(?!\\d)`, 'i').test(quote) || (m.share === 50 && HALF.test(quote)),
      `payment ${i + 1} quote does not state ${m.share}%`);
  });
  if (p.reviewPeriodDays) need(inMessage(q.review) && has(q.review, p.reviewPeriodDays) && /day|天|日/i.test(q.review), 'review rule not quoted');
  else need(!/(within|in)\s+\d+\s+(business\s+)?days?|\d+\s*(天|日)内/i.test(message), 'states a review period it must leave out');
  return { ok: !problems.length, problems, messages: followUp ? [message, followUp] : [message] };
}

function asRequest(p, messages) {
  return { id: p.id, language: p.language, plan: p, messages,
    expect: { currency: p.currency, amounts: p.payments.map(m => Number(m.amount)), total: Number(p.total),
      reviewPeriodDays: p.reviewPeriodDays, maxTurns: messages.length } };
}

async function callWriter(model, prompt) {
  const [vendor, name] = model.split(':');
  if (vendor === 'openai') {
    const key = env('OPENAI_API_KEY');
    if (!key) throw new Error('Add OPENAI_API_KEY to .env');
    const data = await post(`${(env('GOLD_OPENAI_BASE_URL') || HOSTED).replace(/\/+$/, '')}/chat/completions`, { Authorization: `Bearer ${key}` },
      { model: name, messages: [{ role: 'system', content: WRITER }, { role: 'user', content: prompt }], response_format: { type: 'json_object' } }, 120000);
    return { text: data.choices?.[0]?.message?.content ?? '', usage: [data.usage?.prompt_tokens ?? 0, data.usage?.completion_tokens ?? 0] };
  }
  if (vendor === 'anthropic') {
    const key = env('ANTHROPIC_API_KEY');
    if (!key) throw new Error('Add ANTHROPIC_API_KEY to .env');
    const data = await post('https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model: name, max_tokens: 2000, system: WRITER, messages: [{ role: 'user', content: prompt }] }, 120000);
    return { text: (data.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n'), usage: [data.usage?.input_tokens ?? 0, data.usage?.output_tokens ?? 0] };
  }
  throw new Error(`Unknown writer "${model}"; use openai:<model> or anthropic:<model>`);
}

async function requests({ split, limit, writer = 'openai:gpt-6.1-sol', jobs = 4 }) {
  const splits = split ? [split] : Object.keys(SIZES);
  fs.mkdirSync(REQUESTS, { recursive: true });
  for (const s of splits) {
    if (!SIZES[s]) throw new Error('--split must be train, valid or test');
    const file = path.join(REQUESTS, `${s}.json`);
    const done = new Map((fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []).map(x => [x.id, x]));
    const plans = Array.from({ length: SIZES[s] }, (_, i) => plan(s, i)).filter(p => !done.has(p.id)).slice(0, limit ?? Infinity);
    const usage = [0, 0], failed = [];
    let next = 0;
    const work = async () => {
      while (next < plans.length) {
        const p = plans[next++];
        let result = null, last = 'no reply';
        for (let attempt = 1; attempt <= 3 && !result; attempt++) {
          try {
            const reply = await callWriter(writer, writerPrompt(p));
            usage[0] += reply.usage[0]; usage[1] += reply.usage[1];
            const check = checkRequest(p, parseModelJson(reply.text));
            if (check.ok) result = asRequest(p, check.messages); else last = check.problems.join('; ');
          } catch (error) { last = error.message; }
        }
        if (result) done.set(p.id, result); else failed.push(`${p.id}: ${last}`);
        console.log(`${result ? 'ok  ' : 'FAIL'} ${p.id}${result ? '' : `  ${last}`}`);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Number(jobs)) }, work));
    const all = [...done.values()].sort((a, b) => a.id.localeCompare(b.id));
    fs.writeFileSync(file, JSON.stringify(all, null, 1) + '\n');
    console.log(`${s}: ${all.length} of ${SIZES[s]} requests in ${path.relative(ROOT, file)}; ${failed.length} failed this run; `
      + `writer ${writer} used ${usage[0]} input and ${usage[1]} output tokens.`);
  }
}

// ------------------------------------------------------------------ Running the app

async function startApp({ port, model, baseUrl, record, log }) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'agent1-ft-state-'));
  // A model served on one GPU answers slowly: wait up to 5 minutes for it (AGENT1_TIMEOUT_SECONDS overrides).
  const childEnv = { ...process.env, AGENT1_MODE: 'live', LOCAL_API_PORT: String(port), LOCAL_STATE_DIR: state,
    AGENT1_BASE_URL: baseUrl || HOSTED, AGENT1_MODEL: model,
    AGENT1_TIMEOUT_SECONDS: process.env.AGENT1_TIMEOUT_SECONDS || (baseUrl && baseUrl !== HOSTED ? '300' : '45') };
  if (record) childEnv.AGENT1_RECORD = record; else delete childEnv.AGENT1_RECORD;
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, 'w');
  const child = spawn(process.execPath, [path.join(ROOT, 'backend/server.cjs')], { cwd: ROOT, env: childEnv, stdio: ['ignore', out, out] });
  const url = `http://127.0.0.1:${port}`;
  for (let waited = 0; waited < 180; waited++) {
    if (child.exitCode !== null) throw new Error(`The app stopped while starting; see ${path.relative(ROOT, log)}`);
    const ok = await fetch(`${url}/api/drafts/context`).then(r => r.ok).catch(() => false);
    if (ok) return { url, stop: () => { child.kill('SIGTERM'); fs.rmSync(state, { recursive: true, force: true }); } };
    await new Promise(r => setTimeout(r, 1000));
  }
  child.kill('SIGTERM');
  throw new Error(`The app did not start within 3 minutes; see ${path.relative(ROOT, log)}`);
}

function runScript(script, args, extraEnv) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { cwd: ROOT, env: { ...process.env, ...extraEnv }, stdio: 'inherit' });
    child.on('exit', code => resolve(code));
  });
}
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const readRows = file => fs.existsSync(file) ? [...new Map(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  .map(l => JSON.parse(l)).map(r => [r.key, r])).values()] : [];

async function collect({ split, teacher = 'gpt-6.1-sol', baseUrl = null, port = 3101 }) {
  if (!['train', 'valid'].includes(split)) throw new Error('collect takes --split train or valid; the test split never becomes training data');
  const file = path.join(REQUESTS, `${split}.json`);
  if (!fs.existsSync(file)) throw new Error(`Write the requests first: npm run ft:agent1 -- requests --split ${split}`);
  const calls = path.join(WORK, `calls-${split}.jsonl`), conversations = path.join(WORK, `conversations-${split}.json`), cases = path.join(WORK, 'cases');
  // A fresh start: the recorded calls must match the conversations scored below.
  fs.rmSync(calls, { force: true }); fs.rmSync(conversations, { force: true });
  if (split === 'train') fs.rmSync(path.join(cases, 'collect-development'), { recursive: true, force: true });
  const app = await startApp({ port, model: teacher, baseUrl, record: calls, log: path.join(WORK, `app-collect-${split}.log`) });
  try {
    await runScript('eval-agent1.cjs', ['--cases', file, '--out', conversations], { LOCAL_API_URL: app.url });
    if (split === 'train') await runScript('eval-cases.cjs', ['--name', 'collect-development', '--split', 'development'],
      { LOCAL_API_URL: app.url, ACCORD_EXPERIMENTS_DIR: cases });
  } finally { app.stop(); }
  const n = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0;
  console.log(`Recorded ${n} model call(s) in ${path.relative(ROOT, calls)}. Next: npm run ft:agent1 -- dataset`);
}

// ------------------------------------------------------------------ Training files

// The first thing the user said in the conversation a call belongs to.
function firstMessage(messages) {
  const users = messages.filter(m => m.role === 'user');
  const read = content => { try { const v = JSON.parse(content); return typeof v?.message === 'string' ? v.message : content; } catch { return content; } };
  return users.length ? read(users[0].content) : null;
}
const key = text => norm(text).toLowerCase();

function dataset() {
  const { cases } = loadCases();
  const textOf = c => c.hasText ? fs.readFileSync(c.textFile, 'utf8') : null;
  // Nothing that is scored may be trained on.
  const banned = new Set([
    ...(fs.existsSync(path.join(REQUESTS, 'test.json')) ? readJson(path.join(REQUESTS, 'test.json')).flatMap(r => r.messages) : []),
    ...readJson(path.join(ROOT, 'agent1/cases/everyday.json')).flatMap(r => r.messages),
    ...cases.filter(c => c.split === 'final').map(textOf).filter(Boolean)].map(key));
  const stats = {};
  for (const split of ['train', 'valid']) {
    const callsFile = path.join(WORK, `calls-${split}.jsonl`), convFile = path.join(WORK, `conversations-${split}.json`);
    if (!fs.existsSync(callsFile) || !fs.existsSync(convFile)) { stats[split] = 'not collected'; continue; }
    const conversations = readJson(convFile).results;
    const passed = new Set(conversations.filter(r => r.passed).map(r => key(r.first)));
    let realPassed = 0, realTotal = 0;
    if (split === 'train') {
      const byId = new Map(cases.map(c => [c.id, c]));
      for (const r of readRows(path.join(WORK, 'cases', 'collect-development', 'results.jsonl'))) {
        realTotal++;
        const c = byId.get(r.caseId);
        if (r.correct && c?.split === 'development' && textOf(c)) { passed.add(key(textOf(c))); realPassed++; }
      }
    }
    const lines = fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const rows = [], seen = new Set();
    let skipped = 0, leaked = 0;
    for (const call of lines) {
      const first = key(firstMessage(call.messages));
      if (banned.has(first)) { leaked++; continue; }
      if (!passed.has(first)) { skipped++; continue; }
      const example = { messages: [...call.messages, { role: 'assistant', content: call.reply }] };
      const id = createHash('sha256').update(JSON.stringify(example)).digest('hex');
      if (!seen.has(id)) { seen.add(id); rows.push(example); }
    }
    if (leaked) throw new Error(`${leaked} recorded call(s) in ${split} come from a scored request or contract; nothing was written`);
    fs.writeFileSync(path.join(WORK, `${split}.jsonl`), rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
    stats[split] = { requests: conversations.length, requestsCorrect: conversations.filter(r => r.passed).length,
      ...(split === 'train' ? { realContracts: realTotal, realContractsCorrect: realPassed } : {}),
      examples: rows.length, callsLeftOut: skipped, teacher: [...new Set(lines.map(l => l.model))] };
  }
  fs.mkdirSync(WORK, { recursive: true });
  fs.writeFileSync(path.join(WORK, 'stats.json'), JSON.stringify(stats, null, 1) + '\n');
  console.log(JSON.stringify(stats, null, 1));
  console.log(`Training files: ${path.relative(ROOT, WORK)}/train.jsonl and valid.jsonl.`);
}

// ------------------------------------------------------------------ Evaluation

async function evaluate({ label, baseUrl = null, model = null, port = 3102 }) {
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(label ?? '')) throw new Error('Give the model a --label, for example hosted-mini or ft-7b');
  if (baseUrl && !model) throw new Error('--base-url needs --model, the name the server answers to');
  const test = path.join(REQUESTS, 'test.json');
  if (!fs.existsSync(test)) throw new Error('Write the test requests first: npm run ft:agent1 -- requests --split test');
  const dir = path.join(RESULTS, label);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const served = model ?? 'gpt-5.4-mini';
  const app = await startApp({ port, model: served, baseUrl, record: null, log: path.join(WORK, `app-eval-${label}.log`) });
  const started = Date.now();
  try {
    await runScript('eval-agent1.cjs', ['--cases', test, '--out', path.join(dir, 'test.json')], { LOCAL_API_URL: app.url });
    await runScript('eval-agent1.cjs', ['--out', path.join(dir, 'everyday.json')], { LOCAL_API_URL: app.url });
    await runScript('eval-cases.cjs', ['--name', 'final', '--split', 'final'], { LOCAL_API_URL: app.url, ACCORD_EXPERIMENTS_DIR: dir });
  } finally { app.stop(); }
  const summary = { label, model: served, baseUrl: baseUrl ?? HOSTED, finishedAt: new Date().toISOString(),
    minutes: Math.round((Date.now() - started) / 600) / 100, ...scores(dir) };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
  report();
}

function scores(dir) {
  const part = file => {
    if (!fs.existsSync(file)) return null;
    const { results } = readJson(file);
    return { total: results.length, correct: results.filter(r => r.passed).length,
      firstMessage: results.filter(r => r.passed && r.turns === 1).length, errors: results.filter(r => r.error).length };
  };
  const rows = readRows(path.join(dir, 'final', 'results.jsonl'));
  return { test: part(path.join(dir, 'test.json')), everyday: part(path.join(dir, 'everyday.json')),
    final: rows.length ? { total: rows.length, correct: rows.filter(r => r.correct).length, firstMessage: rows.filter(r => r.firstTurnCorrect).length,
      askedForStatedAmounts: rows.filter(r => r.amountQuestions > 0).length, errors: rows.filter(r => r.error).length } : null };
}

function report() {
  if (!fs.existsSync(RESULTS)) return console.log('No results yet.');
  const all = fs.readdirSync(RESULTS).map(l => path.join(RESULTS, l, 'summary.json')).filter(f => fs.existsSync(f)).map(readJson);
  const cell = p => p ? `${p.correct}/${p.total} (${p.firstMessage} at once${p.errors ? `, ${p.errors} errors` : ''})` : 'n/a';
  console.log('\n' + 'Model'.padEnd(30) + 'Synthetic test'.padEnd(26) + 'Everyday'.padEnd(26) + 'Final real contracts');
  for (const s of all) console.log(`${s.label} (${s.model})`.slice(0, 29).padEnd(30) + cell(s.test).padEnd(26) + cell(s.everyday).padEnd(26)
    + (s.final ? `${cell(s.final)}; asked for a stated amount in ${s.final.askedForStatedAmounts}` : 'n/a'));
  console.log('\ncorrect/total: the agreement reached matches the known answer. "at once": correct from the first message, no question.');
}

// ------------------------------------------------------------------ Command line

async function main(argv) {
  const [command, ...rest] = argv, flags = {};
  for (let i = 0; i < rest.length; i++) flags[rest[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = rest[++i];
  if (command === 'requests') return requests({ ...flags, limit: flags.limit ? Number(flags.limit) : undefined });
  if (command === 'collect') return collect({ ...flags, port: Number(flags.port ?? 3101) });
  if (command === 'dataset') return dataset();
  if (command === 'eval') return evaluate({ ...flags, port: Number(flags.port ?? 3102) });
  if (command === 'report') return report();
  throw new Error('Commands: requests, collect, dataset, eval, report (see the top of scripts/agent1-finetune.cjs)');
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { plan, writerPrompt, checkRequest, numbersIn, firstMessage, scores, SIZES };
