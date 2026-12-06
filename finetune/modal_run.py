"""Run the Agent 2 fine-tuning procedure (README sections 5.3 to 5.5) on a rented GPU at Modal.

The steps are the same commands as on a local GPU: finetune.serve, finetune.evaluate, finetune.train.
Results and the adapter go to the Modal volume `agent2-finetune`; nothing secret is uploaded.
Usage (from the repository root, with the Modal client logged in):
  modal run finetune/modal_run.py::check                      # environment and offline tests, no GPU
  modal run --detach finetune/modal_run.py::base_evals        # base model, with and without the fence
  modal run --detach finetune/modal_run.py::train_and_eval    # train, then evaluate the adapter
  modal volume get agent2-finetune eval finetune/results/modal
  modal run --detach finetune/modal_run.py::team_experiment   # team agreements, development split
  modal run finetune/modal_publish.py --repo USER/NAME        # upload the adapter; see that file
"""
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import modal

REPO = Path(__file__).resolve().parent.parent
BASE = 'Qwen/Qwen2.5-Coder-7B-Instruct'
ADAPTER = '/vol/checkpoints/agent2-7b'
PORT = 8001
GPU = 'L40S'
HOURS = 60 * 60

# Never copied into the image: credentials, private data, local environments and outputs.
IGNORE = ['.env', '.env.*', '*.pem', '*.key', '.git', '.venv', '**/node_modules', '**/__pycache__',
          'artifacts', 'cache', 'checkpoints', 'data/private', 'data/dev_cases', '.superpowers', '.claude']

image = (
    modal.Image.debian_slim(python_version='3.12')
    .apt_install('curl', 'git')
    .run_commands('curl -fsSL https://deb.nodesource.com/setup_22.x | bash -', 'apt-get install -y nodejs')
    .pip_install_from_requirements(str(REPO / 'requirements.lock.txt'))
    .pip_install('torch>=2.4', 'transformers>=4.46', 'peft>=0.13', 'accelerate>=1.0', 'bitsandbytes>=0.44',
                 'huggingface_hub')
    .add_local_file(str(REPO / 'package.json'), '/repo/package.json', copy=True)
    .add_local_file(str(REPO / 'package-lock.json'), '/repo/package-lock.json', copy=True)
    .run_commands('cd /repo && npm ci')
    .env({'HF_HOME': '/vol/hf', 'PYTHONUNBUFFERED': '1'})
    .add_local_dir(str(REPO), '/repo', copy=True, ignore=IGNORE)
)
app = modal.App('agent2-finetune', image=image)
volume = modal.Volume.from_name('agent2-finetune', create_if_missing=True)


def run(*command, env=None):
    print('$', ' '.join(command), flush=True)
    subprocess.run(command, cwd='/repo', env={**os.environ, **(env or {})}, check=True)


def link_results():
    """evaluate.py writes to artifacts/finetune/eval and continues a partial file; keep it on the volume."""
    Path('/vol/eval').mkdir(parents=True, exist_ok=True)
    target = Path('/repo/artifacts/finetune')
    target.mkdir(parents=True, exist_ok=True)
    if not (target / 'eval').exists():
        (target / 'eval').symlink_to('/vol/eval')


def with_server(name, serve_args, command):
    """Serve one model on loopback, run one command against it, stop the server."""
    server = subprocess.Popen([sys.executable, '-m', 'finetune.serve', '--base', BASE, '--name', name,
                               '--port', str(PORT), *serve_args], cwd='/repo')
    try:
        deadline = time.monotonic() + 40 * 60
        while True:
            if server.poll() is not None:
                raise RuntimeError(f'model server stopped with code {server.returncode}')
            try:
                socket.create_connection(('127.0.0.1', PORT), timeout=2).close()
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise RuntimeError('model server did not start in 40 minutes') from None
                time.sleep(5)
        run(*command, env={'AGENT2_BASE_URL': f'http://127.0.0.1:{PORT}/v1', 'AGENT2_MODEL': name,
                           'AGENT2_TIMEOUT_SECONDS': '900'})
    finally:
        server.terminate()
        server.wait(timeout=60)
        volume.commit()


def evaluate(label, name, *serve_args):
    """The held-out evaluation of section 5.3 or 5.5 for one served model."""
    link_results()
    with_server(name, serve_args, [sys.executable, '-m', 'finetune.evaluate', '--label', label, '--max-repairs', '3'])


def experiment(name, label, served, split, runs, serve_args, extra=()):
    """The team A/B/C experiment (docs/EVALUATION.md) for one served model; results stay on the volume."""
    Path('/vol/experiments', name).mkdir(parents=True, exist_ok=True)
    link = Path('/repo/experiments', name)
    if not link.exists():
        link.symlink_to(f'/vol/experiments/{name}')
    with_server(served, serve_args, ['npm', 'run', 'experiment', '--', 'run', '--name', name, '--split', split,
                                     '--runs', str(runs), '--jobs', '1', '--model-label', label, *extra])
    run('npm', 'run', 'experiment', '--', 'report', '--name', name)
    volume.commit()


@app.function(timeout=30 * 60)
def check():
    """The offline tests that README section 5.2 requires, in the cloud environment."""
    run('node', '--version')
    run('npm', 'run', 'test:validation')
    run('npm', 'run', 'test:agent2')
    run(sys.executable, '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'finetune_test.py')


@app.function(gpu=GPU, timeout=8 * HOURS, volumes={'/vol': volume})
def base_evals():
    evaluate('base-7b', 'coder-base')
    evaluate('base-7b-nofence', 'coder-base', '--strip-fence')


@app.function(gpu=GPU, timeout=8 * HOURS, volumes={'/vol': volume})
def train_and_eval():
    if not Path(ADAPTER, 'training.json').exists():
        run(sys.executable, '-m', 'finetune.train', '--base', BASE, '--out', ADAPTER)
        link_results()
        Path('/vol/eval/train-7b.json').write_text(Path(ADAPTER, 'training.json').read_text())
        volume.commit()
    evaluate('ft-7b', 'coder-ft', '--adapter', ADAPTER)


@app.function(gpu=GPU, timeout=1 * HOURS, volumes={'/vol': volume})
def sample_replies(count: int = 3):
    """Print the raw first-attempt replies of the base model, to see why the parser refuses them."""
    import json
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    sys.path.insert(0, '/repo')
    os.chdir('/repo')
    from agent2.prompts import build_messages
    from finetune.serve import strip_fence
    from finetune.specs import make_specs
    tokenizer = AutoTokenizer.from_pretrained(BASE)
    model = AutoModelForCausalLM.from_pretrained(BASE, device_map='auto', dtype=torch.bfloat16, quantization_config=BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True))
    for spec in make_specs('test')[:count]:
        system, user = build_messages(spec)
        prompt = tokenizer.apply_chat_template([{'role': 'system', 'content': system}, {'role': 'user', 'content': user}],
                                               tokenize=False, add_generation_prompt=True)
        inputs = tokenizer(prompt, return_tensors='pt', add_special_tokens=False).to(model.device)
        with torch.no_grad():
            output = model.generate(**inputs, max_new_tokens=6144, do_sample=False, pad_token_id=tokenizer.eos_token_id)
        text = strip_fence(tokenizer.decode(output[0][inputs['input_ids'].shape[1]:], skip_special_tokens=True))
        try:
            json.loads(text)
            verdict = 'valid JSON'
        except ValueError as error:
            verdict = f'not JSON: {error}'
        print(f'--- {spec["projectId"]}: {len(text)} characters, {verdict}')
        print('START', repr(text[:300]))
        print('END', repr(text[-200:]), flush=True)


@app.function(gpu=GPU, timeout=10 * HOURS, volumes={'/vol': volume})
def team_experiment(split: str = 'development', runs: int = 1, tag: str = 'dev'):
    """Section 5.8: the fine-tuned model, then the base model, on the team agreements."""
    experiment(f'ft-7b-{tag}', 'qwen2.5-coder-7b-ft', 'coder-ft', split, runs, ['--adapter', ADAPTER])
    experiment(f'base-7b-{tag}', 'qwen2.5-coder-7b-base', 'coder-base', split, runs, [])


@app.function(gpu=GPU, timeout=20 * HOURS, volumes={'/vol': volume})
def onchain_experiment(model: str = 'ft', runs: int = 1, tag: str = 'trial', unfrozen: bool = True):
    """The on-chain escrow cases (data/cases/onchain-si-*) for one model: 'ft' or 'base'.
    A trial before the case freeze passes --allow-unfrozen; after the freeze, run with --no-unfrozen."""
    cases = sorted(p.name for p in Path('/repo/data/cases').glob('onchain-si-*') if (p / 'case.json').exists())
    extra = ['--cases', ','.join(cases)] + (['--allow-unfrozen'] if unfrozen else [])
    if model == 'ft':
        experiment(f'onchain-ft-{tag}', 'qwen2.5-coder-7b-ft', 'coder-ft', 'final', runs, ['--adapter', ADAPTER], extra)
    elif model == 'base':
        experiment(f'onchain-base-{tag}', 'qwen2.5-coder-7b-base', 'coder-base', 'final', runs, [], extra)
    else:
        raise SystemExit("model must be 'ft' or 'base'")

