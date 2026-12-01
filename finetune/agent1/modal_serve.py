"""Serve the merged Agent 1 model on a Modal L40S as an OpenAI-compatible endpoint (vLLM).

For evaluating long real contracts, which a laptop reads too slowly for Agent 1's time limit.
The endpoint needs a bearer key: generate one per session and pass it to both sides.

    export AGENT1_SERVE_KEY=$(openssl rand -hex 24)
    modal serve finetune/agent1/modal_serve.py        # prints the URL; stops (and stops billing) on Ctrl-C
    AGENT1_API_KEY=$AGENT1_SERVE_KEY ... AGENT1_BASE_URL=<url>/v1 AGENT1_MODEL=agent1-ft

About $2 an hour while a container is up; it shuts down after 5 idle minutes. For the untuned
baseline, set AGENT1_SERVE_MODEL=Qwen/Qwen3-4B-Instruct-2507 (downloaded from Hugging Face).
"""
import os
import subprocess
import modal

RUN = 'agent1-qwen3-4b-real'
# The merged fine-tuned model on the volume, or a Hugging Face model id; read where `modal serve` starts.
MODEL = os.environ.get('AGENT1_SERVE_MODEL', f'/vol/{RUN}/merged')
volume = modal.Volume.from_name('agent1-finetune')
image = modal.Image.debian_slim(python_version='3.12').pip_install('vllm')
app = modal.App('agent1-serve', image=image)


@app.function(gpu='L40S', volumes={'/vol': volume}, timeout=2 * 3600, scaledown_window=300,
              secrets=[modal.Secret.from_local_environ(['AGENT1_SERVE_KEY']), modal.Secret.from_dict({'AGENT1_SERVE_MODEL': MODEL})])
@modal.concurrent(max_inputs=8)
@modal.web_server(port=8000, startup_timeout=900)
def serve():
    subprocess.Popen(['vllm', 'serve', os.environ['AGENT1_SERVE_MODEL'], '--served-model-name', 'agent1-ft', '--host', '0.0.0.0',
                      '--port', '8000', '--max-model-len', '16384', '--api-key', os.environ['AGENT1_SERVE_KEY']])
