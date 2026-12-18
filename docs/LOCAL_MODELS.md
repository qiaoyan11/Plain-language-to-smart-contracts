# Running the agents on our fine-tuned models

Each agent can use any OpenAI-compatible model server instead of the hosted API, so switching to a fine-tuned open model is a setting, not a code change. The browser never chooses the model.

## Configure an agent

| Agent | Settings | Request sent | Output the server must return |
| --- | --- | --- | --- |
| Agent 1 (clarify) | `AGENT1_BASE_URL`, `AGENT1_MODEL`, optional `AGENT1_API_KEY` | `/chat/completions`, JSON object mode | the clarification JSON described in `agent1/prompts.py` |
| Agent 2 (generate and repair) | `AGENT2_BASE_URL`, `AGENT2_MODEL`, optional `AGENT2_API_KEY` | `/chat/completions`, strict JSON schema `solidity_source` | `{"source": "<Solidity>"}` |
| Agent 3 (plan an operation) | `AGENT3_BASE_URL`, `AGENT3_MODEL`, optional `AGENT3_API_KEY` | `/chat/completions`, strict JSON schema `agent3_intent` | `{"kind", "milestoneId", "language"}` |

Use HTTPS, or plain HTTP only on `localhost`/`127.0.0.1`. Set the values in the shell that starts `npm run demo:web` (Agent 2's model name is also recorded by the Node backend in each run's `runConfig`). Without a base URL each agent keeps its pinned hosted model.

Example with vLLM serving a fine-tuned Agent 2 model:

```sh
vllm serve ./checkpoints/agent2-escrow --served-model-name escrow-coder-ft --port 8001
AGENT2_MODE=live AGENT2_BASE_URL=http://127.0.0.1:8001/v1 AGENT2_MODEL=escrow-coder-ft npm run demo:web
```

## Run the app on the fine-tuned models (Apple silicon Mac)

Agent 1 (Qwen3-4B, `finetune/agent1/`) and Agent 2 (Qwen2.5-Coder-7B, `finetune/`) run on the Mac
with MLX; Agent 3 keeps the hosted model.

1. Each fine-tuner uploads a merged model once to a Hugging Face repository (a private one needs
   read access for the teammate who runs the app):
   `python -m finetune.merge --base <base> --adapter <adapter folder> --out <folder> --push <name>/<repo>`,
   or `--merged <folder> --push <name>/<repo>` for a model that is already merged (an MLX 4-bit
   folder works too).
2. On the Mac, once: `.venv/bin/python -m pip install mlx-lm huggingface_hub`, and in `.env`
   `AGENT1_HF_REPO=<name>/<repo>`, `AGENT2_HF_REPO=<name>/<repo>` and `HF_TOKEN=<read token>`.
3. `npm run models:get` downloads both models and converts them to MLX 4-bit in
   `data/private/models/` (skipped for a model that is already MLX).
4. `npm run demo:local` starts one `mlx_lm` server per model found there (ports 8081 and 8082),
   then the app. A model that is missing keeps the hosted model. Agent 1 waits up to 5 minutes and
   Agent 2 up to 15 minutes for a reply (`AGENT1_TIMEOUT_SECONDS`, `AGENT2_TIMEOUT_SECONDS`).

## The app on this computer, models on Modal (nothing to download)

Deploy the models on Modal (next section), then put the same four variables per agent in `.env`
(`AGENTn_BASE_URL`, `AGENTn_MODEL`, `AGENTn_API_KEY`, `AGENTn_TIMEOUT_SECONDS`) and run
`npm run demo:live`. It passes those values to the backend and prints which model each agent uses.

## The hosted app (Railway) on the fine-tuned models

Railway has no GPU, so the three fine-tuned models (Agent 1, Agent 2 and Agent 3) are served on
Modal (`finetune/modal_deploy.py`: deploy, Railway variables and the commands that stop everything).
A container stops after 5 idle minutes; opening the app wakes all three (`backend/warm-models.cjs`),
and the first reply after a long pause can still take a minute or two, so set
`AGENT3_TIMEOUT_SECONDS=120`. Stop the Modal app and delete its volume when the course is graded.

## Contracts with a review period

When `AGENT2_BASE_URL` is set, the web app still sends an agreement with a review period to the
hosted Agent 2 model (`gpt-5.4-mini-2026-03-17`). In its own test the fine-tuned Agent 2 passed 15 of 15
contracts without a review period and 10 of 15 with one (`finetune/README.md`, section 6.2). In a live run its repairs kept the same
static-analysis failure (`require(deliveredAt[id] == 0)`, a strict equality on a timestamp). The run
records which model wrote each contract. Set `AGENT2_REVIEW_LOCAL=1` to send these to the local model
too. Experiments (`npm run experiment`) are not affected: they use the model they are given.

## What stays the same

- Agents still only propose. Node checks every rule, the validator compiles and tests the source, and the user confirms each transaction. A local model gets no extra authority.
- Output validation is shared: a local reply is converted to the same shape and checked by the same parser as the hosted API, so malformed, refused or truncated output fails the same way.
- Agent 1 waits 45 seconds for a reply by default. A model on one GPU can take minutes for a long contract: set `AGENT1_TIMEOUT_SECONDS` (for example 300); the backend's limit for an Agent 1 turn follows it. `npm run ft:agent1 -- eval` sets 300 seconds for a local server.
- Agent 3 waits 25 seconds for the model (`AGENT3_TIMEOUT_SECONDS`); the backend gives the request 15 seconds more.

## Comparing hosted and fine-tuned models

Run the same fixed cases against both configurations and report them side by side: Agent 1's acceptance scenarios (`agent1/README.md`), Agent 2's compile rate, Slither findings, clause-test pass rate and repair count, and Agent 3's 32 operation sentences (`agent3/cases`). Keep hidden evaluation cases out of fine-tuning data and prompts.
