# Agent 1 fine-tuning

Replace Agent 1's hosted model (gpt-5.4-mini) with a local model, distilled from a stronger
teacher through the unchanged app and frozen prompt. Commands: `scripts/agent1-finetune.cjs`.

## Pipeline

1. `npm run cases:restore` rebuilds the private texts of the 22 real-contract cases in
   `data/cases` (16 development, 6 final; CUAD and SEC EDGAR). EDGAR needs `SEC_USER_AGENT`.
2. `npm run ft:agent1 -- requests` writes everyday requests with known answers
   (`requests/{train,valid,test}.json`: 250 / 20 / 30). Code fixes currency, split and amounts;
   gpt-6.1-sol writes the wording; code checks every amount is quoted.
3. `npm run ft:agent1 -- collect --split train|valid`: gpt-6.1-sol answers as Agent 1 through the
   app, every model call recorded to `data/private/agent1-finetune/`. Train also runs the 16
   development contracts. Never the test requests, the everyday cases or the final contracts.
4. `npm run ft:agent1 -- dataset` keeps calls from conversations that reached the right agreement
   and refuses to write anything if a scored request or contract appears ([stats.json](stats.json)).
5. `modal run finetune/agent1/modal_train.py` trains a LoRA on a Modal L40S and merges it
   ([modal_train.py](modal_train.py) has the download and MLX conversion steps).
6. `npm run ft:agent1 -- eval --label NAME [--base-url URL --model NAME]`, then `report`. Long real
   contracts can be run against a Modal endpoint ([modal_serve.py](modal_serve.py)) when a
   laptop is too slow for Agent 1's 45-second limit.

## Run of 2026-12-01

Weights and training data are private repositories of the Hugging Face organization
Agentic-AI-Group-8 (ask a member for an invitation):

- [agent1-qwen3-4b-escrow](https://huggingface.co/Agentic-AI-Group-8/agent1-qwen3-4b-escrow): merged bf16, for vLLM or transformers on a GPU
- [agent1-qwen3-4b-escrow-mlx-4bit](https://huggingface.co/Agentic-AI-Group-8/agent1-qwen3-4b-escrow-mlx-4bit): MLX 4-bit, for Apple silicon (`mlx_lm server --max-tokens 4096`)
- [agent1-escrow-distill](https://huggingface.co/datasets/Agentic-AI-Group-8/agent1-escrow-distill): the 275 train and 21 valid examples (email addresses in SEC contract texts replaced with `[email]`)

Teacher: gpt-6.1-sol, correct on 235/250 train and 18/20 valid requests and on 14/16
development contracts. Training files: 275 train examples (18 from 14 real contracts), 21 valid.

Student: Qwen/Qwen3-4B-Instruct-2507, LoRA rank 16, lr 1e-4, 3 epochs, loss on the answer only
(`finetune/train.py`). Valid loss 0.0318 → 0.0264 → 0.0256 (best: epoch 3); about 21 minutes on
an L40S, under $1.

| Model | Synthetic test (30) | Everyday (14) | Final real contracts (6) |
|---|---|---|---|
| Qwen3-4B, not fine-tuned | 24 | 7 | 2 |
| **Qwen3-4B fine-tuned** | **28** | 10 | **5** |
| gpt-5.4-mini (hosted, current Agent 1) | 25 | **14** | 4 |

Correct = the agreement reached matches the known answer; one run per item. Both Qwen models ran
the synthetic and everyday sets as MLX 4-bit on Apple silicon and the final contracts as bf16
with vLLM on a Modal L40S; gpt-5.4-mini ran on the OpenAI API. Six contracts once each cannot
separate two models one contract apart. Results: [results/](results/).

What fine-tuning fixed: the base model asked for amounts the request already gave ("milestone 1
has no amount" in 6 of its 7 everyday failures). What it did not: "X% of the total" still left
without an amount (the teacher made the same mistake on 7 training requests, which were left
out), and a weekly-hourly request reached confirmation instead of a refusal.

Known issues in the data: ten JPY requests write the amount with "¥", which also means CNY, so
Agent 1 converts at the CNY rate and every model fails them (one is in the test split,
ft-test-021). The final split is not frozen yet (`npm run cases:freeze`).
