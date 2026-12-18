# Serve the formal Agent 3 LoRA on Vast.ai

This deployment runs the intent classifier on one GPU and the application on the client machine. The application sends a chat completion through an SSH tunnel. Agent 3 validates the classifier output and applies its existing planning rules.

## Live test on 2026-12-06

The application answered “How much is in escrow right now?” with HTTP 200 in **7.810 seconds**. Its plan had status `readyForConfirmation`, action `query`, and a balance of **0 test ETH**. The test escrow's transaction history contained only its setup deployment before and after the query.

The GPU produced one completion during the HTTP request, using **460 input and 20 output tokens**. In a separate run against a closed port, Agent 3 returned `blocked` with `MODEL_NETWORK` and the smoke test exited 1. All 18 Python handoff tests and 14 Node bridge tests also passed. The [machine-readable result](../../experiments/agent3-formal-v1/vast-smoke.json) includes the timestamps, model file hashes, GPU receipt and plan.

The instance was destroyed after the test. Vast.ai showed zero remaining instances and an instance charge of **US$0.18**. A new rental and tunnel are needed to repeat the run.

## Model and instance

| Component | Pinned version |
| --- | --- |
| Base | [Qwen/Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/tree/cdbee75f17c01a7cc42f958dc650907174af0554) |
| LoRA | [luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1](https://huggingface.co/luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1/tree/3fc63822835e82debd2401117d189f7f3ac8c125) |
| LoRA weights SHA-256 | `41e7e51291d2c3de28594edbe860bd55f6644827dc78dcef2d4ff67d2b4f3d50` |
| GPU | 1 × RTX 3090 with 24 GB VRAM, PyTorch (Vast) template, 50 GB instance disk |

## Start the GPU service

From the repository root, download the pinned adapter (public; the same weights are in `Agentic-AI-Group-8/agent3-qwen3-4b-intent-lora-formal-v1`). The recorded run used the local copy whose weights and tokenizer had already been verified against that revision. The GPU downloads the public base directly.

```bash
export ADAPTER_DIR="$PWD/data/private/agent3-finetune/deploy-v1/formal-adapter"
hf download luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1 \
  --revision 3fc63822835e82debd2401117d189f7f3ac8c125 --local-dir "$ADAPTER_DIR"
```

Rent the GPU, attach an instance-specific SSH public key and copy the direct SSH host and port from the Vast.ai console. Set `VAST_HOST`, `VAST_PORT` and `SSH_KEY` to that host, port and local private key path. Run these commands in Bash. Only model runtime files and the serving code are copied.

```bash
remote=(ssh -o IdentitiesOnly=yes -i "$SSH_KEY" -p "$VAST_PORT" "root@$VAST_HOST")
set -o pipefail
"${remote[@]}" 'mkdir -p /workspace/agent3-serve/formal-adapter'
tar -cf - finetune/serve.py finetune/agent3/serve_vast.sh | \
  "${remote[@]}" 'cd /workspace/agent3-serve && tar xf -'
tar -C "$ADAPTER_DIR" -cf - adapter_config.json adapter_model.safetensors \
  added_tokens.json chat_template.jinja merges.txt special_tokens_map.json \
  tokenizer.json tokenizer_config.json vocab.json | \
  "${remote[@]}" 'cd /workspace/agent3-serve/formal-adapter && tar xf -'
"${remote[@]}"
```

In the GPU shell, use the template's CUDA-enabled Python environment. The launcher verifies the LoRA hash, resolves the pinned base snapshot, loads the adapter with PEFT and starts a loopback-only HTTP server. Successful completions log their model name, ID and token counts.

```bash
cd /workspace/agent3-serve
source /venv/main/bin/activate
python -m pip install 'transformers==4.57.6' 'peft==0.18.0' 'accelerate==1.12.0' \
  'bitsandbytes==0.50.2' 'huggingface-hub==0.36.2' 'tokenizers==0.22.2'
export HF_HOME=/workspace/agent3-serve/hf-cache
nohup bash finetune/agent3/serve_vast.sh "$PWD/formal-adapter" 8001 > serve.log 2>&1 < /dev/null &
tail -f serve.log
```

Wait for `serving agent3-qwen3-4b-intent-lora-formal-v1`. On the client, keep this tunnel open while using the service.

```bash
ssh -N -o IdentitiesOnly=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -L 127.0.0.1:18031:127.0.0.1:8001 -i "$SSH_KEY" -p "$VAST_PORT" "root@$VAST_HOST"
```

## Connect Agent 3 and run the HTTP test

In another client terminal at the repository root, use Node 22, install `npm ci` and the project's Python dependencies, and set the following environment for the application.

```bash
export PYTHON_BIN="$PWD/.venv/bin/python"
export AGENT3_MODE=live
export AGENT3_MODEL=agent3-qwen3-4b-intent-lora-formal-v1
export AGENT3_BASE_URL=http://127.0.0.1:18031/v1
export AGENT3_API_KEY=''
node finetune/agent3/smoke_vast.cjs
```

The smoke test starts the application's HTTP server on an ephemeral local port, sets up a disposable Hardhat escrow, then posts one balance question to `/api/projects/:id/plans`. It checks the plan, contract address, chain ID, balance and transaction history. The setup deploys one reference contract on chain 31337. The query exercises the Node bridge, live Python worker, GPU model and planner. A nonzero exit indicates failure. To use the same endpoint from the application, run `npm run backend` in that configured shell while the tunnel and instance are up.

The server uses greedy generation with 4-bit NF4 and Agent 3's output validator. The separate [formal evaluation](../../experiments/agent3-formal-v1/summary.md) used schema-constrained MLX decoding. A deployment smoke test checks connectivity and one application result.

For a temporary deployment, save the client output and GPU completion record, select **Destroy instance** in Vast.ai, and verify that the instance has disappeared. Close the SSH tunnel. The loopback URL works only while both the tunnel and the GPU service are running.
