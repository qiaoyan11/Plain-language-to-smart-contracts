"""Serve the fine-tuned agent models for the hosted app (Railway) on Modal, as OpenAI-compatible
endpoints with a key. The weights come from the team's private Hugging Face repositories, are
saved once to a Modal volume, and are served by vLLM. A container stops after 5 idle minutes, so
nothing is billed while no one uses the app; the app wakes them when someone opens it.

Once, by the owner of the Modal account:
    pip install modal && modal setup
    KEY=$(openssl rand -hex 24); echo "$KEY"        # keep it: Railway needs it
    modal secret create accord-models HF_TOKEN=<read token of the organization> API_KEY="$KEY"
Deploy (prints one URL per agent and keeps running after the terminal closes):
    AGENT1_REPO=Agentic-AI-Group-8/<agent1 bf16 repo> AGENT2_REPO=Agentic-AI-Group-8/<agent2 repo> \\
    AGENT3_REPO=Agentic-AI-Group-8/<agent3 merged repo> modal deploy finetune/modal_deploy.py
Each repository holds a merged model in Hugging Face format, for example from
    python -m finetune.merge --base Qwen/Qwen3-4B-Instruct-2507 --adapter <LoRA folder> \\
        --out <folder> --push Agentic-AI-Group-8/accord-agent3
In Railway, and in .env for the app on your own computer (npm run demo:live), set for each agent:
AGENTn_BASE_URL=<URL>/v1, AGENTn_MODEL=accord-agent1, accord-agent2 or accord-agent3,
AGENTn_API_KEY=$KEY, AGENT1_TIMEOUT_SECONDS=300, AGENT2_TIMEOUT_SECONDS=600,
AGENT3_TIMEOUT_SECONDS=120 (a cold start can take a minute or two; Agent 3 waits 25 seconds by default).
Stop everything after grading (no further cost):
    modal app stop accord-models && modal volume delete accord-models
and remove the AGENTn_* variables from Railway, so the app returns to the hosted models.
"""
import os
import modal

# Read when `modal deploy` runs and kept in each function's secret; a container sees only the secret.
REPOS = {'agent1': os.environ.get('AGENT1_REPO', ''), 'agent2': os.environ.get('AGENT2_REPO', ''),
         'agent3': os.environ.get('AGENT3_REPO', '')}
if modal.is_local() and not all(REPOS.values()):
    raise SystemExit('Set AGENT1_REPO, AGENT2_REPO and AGENT3_REPO to the model repositories (Hugging Face format, not MLX).')

volume = modal.Volume.from_name('accord-models', create_if_missing=True)
image = modal.Image.debian_slim(python_version='3.12').pip_install('vllm', 'huggingface_hub')
app = modal.App('accord-models', image=image)


def start_vllm(name, max_len=32768):
    import subprocess
    from huggingface_hub import snapshot_download
    repo = os.environ['MODEL_REPO']
    path = f'/models/{repo}'
    if not os.path.exists(os.path.join(path, 'config.json')):  # first start only: HF_TOKEN comes from the secret
        snapshot_download(repo, local_dir=path)
        volume.commit()
    # --enforce-eager skips CUDA graph capture: a faster cold start for a few requests an hour.
    # 32,768 tokens (both models' native length) leaves room for a 20,000-character contract plus a few
    # turns of conversation (Agent 1) or a repair prompt with the previous source (Agent 2); both fit an L4.
    subprocess.Popen(['vllm', 'serve', path, '--served-model-name', name, '--host', '0.0.0.0', '--port', '8000',
                      '--max-model-len', str(max_len), '--enforce-eager', '--api-key', os.environ['API_KEY']])


def options(agent):
    return dict(gpu='L4', volumes={'/models': volume}, timeout=24 * 3600, scaledown_window=300,
                secrets=[modal.Secret.from_name('accord-models'), modal.Secret.from_dict({'MODEL_REPO': REPOS[agent]})])


@app.function(**options('agent1'))
@modal.concurrent(max_inputs=8)
@modal.web_server(port=8000, startup_timeout=900)
def agent1():
    start_vllm('accord-agent1')


@app.function(**options('agent2'))
@modal.concurrent(max_inputs=8)
@modal.web_server(port=8000, startup_timeout=900)
def agent2():
    start_vllm('accord-agent2')


@app.function(**options('agent3'))
@modal.concurrent(max_inputs=8)
@modal.web_server(port=8000, startup_timeout=900)
def agent3():
    # Agent 3 classifies one short message against the escrow state, so 4,096 tokens are plenty.
    start_vllm('accord-agent3', max_len=4096)
