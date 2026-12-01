#!/usr/bin/env node
// Run the app on the fine-tuned models: Agent 1 and Agent 2 answer from models served on this Mac
// with MLX; Agent 3 keeps the hosted model. See docs/LOCAL_MODELS.md.
//   npm run models:get    download the fine-tuned models named in .env (AGENT1_HF_REPO,
//                         AGENT2_HF_REPO) and convert them to MLX 4-bit in data/private/models
//   npm run demo:local    start a model server for each model found there, then the app
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { readEnvFile } = require('../backend/sepolia.cjs');

const ROOT = path.join(__dirname, '..');
const MODELS = process.env.LOCAL_MODELS_DIR ? path.resolve(process.env.LOCAL_MODELS_DIR) : path.join(ROOT, 'data', 'private', 'models');
const file = readEnvFile(path.join(ROOT, '.env'));
const env = name => String(process.env[name] || file[name] || '').trim();
// Agent 1 answers with a JSON reading of the agreement; Agent 2 with a whole Solidity contract.
const AGENTS = [
  { prefix: 'AGENT1', label: 'Agent 1', dir: 'agent1-mlx4', port: 8081, maxTokens: 4096, timeout: 300 },
  { prefix: 'AGENT2', label: 'Agent 2', dir: 'agent2-mlx4', port: 8082, maxTokens: 16384, timeout: 900 },
];
const python = () => env('LOCAL_MODELS_PYTHON') || (fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3');
const rel = p => path.relative(ROOT, p);

function requireMlx(modules) {
  if (!env('LOCAL_MODELS_PYTHON') && !(process.platform === 'darwin' && process.arch === 'arm64'))
    throw new Error('MLX runs on Apple silicon Macs. Elsewhere, serve the models with vLLM and set AGENTn_BASE_URL (docs/LOCAL_MODELS.md).');
  if (spawnSync(python(), ['-c', `import ${modules}`]).status !== 0)
    throw new Error(`Install the model tools once: ${rel(python()) || python()} -m pip install mlx-lm huggingface_hub`);
}

function run(command, args, extra = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', ...extra });
  if (result.status !== 0) throw new Error(`Failed: ${path.basename(command)} ${args.slice(0, 3).join(' ')}`);
}

function get() {
  requireMlx('mlx_lm, huggingface_hub');
  fs.mkdirSync(MODELS, { recursive: true });
  let fetched = 0;
  for (const a of AGENTS) {
    const repo = env(`${a.prefix}_HF_REPO`);
    if (!repo) { console.log(`${a.label}: ${a.prefix}_HF_REPO is not set in .env; skipped.`); continue; }
    const download = path.join(MODELS, a.dir.replace('mlx4', 'download')), target = path.join(MODELS, a.dir);
    console.log(`${a.label}: downloading ${repo} ...`);
    // HF_TOKEN from .env reaches huggingface_hub through the environment, never the command line.
    run(python(), ['-c', 'import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], local_dir=sys.argv[2])', repo, download],
      { env: { ...process.env, ...(env('HF_TOKEN') ? { HF_TOKEN: env('HF_TOKEN') } : {}) } });
    fs.rmSync(target, { recursive: true, force: true });
    const config = JSON.parse(fs.readFileSync(path.join(download, 'config.json'), 'utf8'));
    if (config.quantization) fs.renameSync(download, target); // already an MLX model
    else {
      console.log(`${a.label}: converting to MLX 4-bit ...`);
      run(python(), ['-m', 'mlx_lm', 'convert', '--hf-path', download, '--mlx-path', target, '-q', '--q-bits', '4', '--q-group-size', '64']);
      fs.rmSync(download, { recursive: true, force: true });
    }
    console.log(`${a.label}: ready in ${rel(target)}`);
    fetched++;
  }
  console.log(fetched ? 'Next: npm run demo:local' : 'Nothing downloaded: set AGENT1_HF_REPO and/or AGENT2_HF_REPO in .env.');
}

async function waitFor(url, child, seconds, log) {
  for (let i = 0; i < seconds; i++) {
    if (child.exitCode !== null) throw new Error(`The model server stopped while loading; see ${rel(log)}`);
    if (await fetch(url).then(() => true).catch(() => false)) return; // any HTTP answer means it is up
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`The model server did not answer within ${seconds} seconds; see ${rel(log)}`);
}

async function start() {
  const present = AGENTS.filter(a => fs.existsSync(path.join(MODELS, a.dir, 'config.json')));
  if (!present.length) throw new Error(`No model in ${rel(MODELS)}. Run npm run models:get first.`);
  requireMlx('mlx_lm');
  const children = [], childEnv = { ...process.env };
  let stopping = false;
  const stop = code => {
    if (stopping) return;
    stopping = true;
    for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
    process.exitCode = code;
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  try {
    for (const a of AGENTS) {
      const model = path.join(MODELS, a.dir);
      if (!present.includes(a)) { console.log(`${a.label}: no model in ${rel(model)}; it uses the hosted model.`); continue; }
      const log = path.join(MODELS, `${a.dir}.log`), out = fs.openSync(log, 'w');
      const child = spawn(python(), ['-m', 'mlx_lm', 'server', '--model', model, '--host', '127.0.0.1', '--port', String(a.port),
        '--max-tokens', String(a.maxTokens)], { cwd: ROOT, stdio: ['ignore', out, out] });
      children.push(child);
      console.log(`${a.label}: loading ${rel(model)} on port ${a.port} ...`);
      await waitFor(`http://127.0.0.1:${a.port}/v1/models`, child, 600, log);
      // The request names the model by the same path the server loaded, so the server never fetches another.
      Object.assign(childEnv, { [`${a.prefix}_BASE_URL`]: `http://127.0.0.1:${a.port}/v1`, [`${a.prefix}_MODEL`]: model,
        [`${a.prefix}_TIMEOUT_SECONDS`]: env(`${a.prefix}_TIMEOUT_SECONDS`) || String(a.timeout) });
      delete childEnv[`${a.prefix}_API_KEY`];
      console.log(`${a.label}: fine-tuned model ready.`);
    }
  } catch (error) { stop(1); throw error; }
  console.log('Agent 3 uses the hosted model. Starting the app ...');
  const app = spawn(process.execPath, [path.join(ROOT, 'scripts/web-demo.cjs'), '--live'], { cwd: ROOT, env: childEnv, stdio: 'inherit' });
  children.push(app);
  app.on('exit', code => stop(code ?? 0));
  for (const child of children.slice(0, -1)) child.on('exit', () => { if (!stopping) { console.error('A model server stopped; stopping the app.'); stop(1); } });
}

const commands = { get, start };
if (require.main === module) Promise.resolve().then(() => {
  const command = commands[process.argv[2]];
  if (!command) throw new Error('Use npm run models:get or npm run demo:local');
  return command();
}).catch(error => { console.error(error.message); process.exitCode = 1; });
