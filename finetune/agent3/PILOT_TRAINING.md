# Agent 3 intent classifier — pilot LoRA training

This is the first small pilot. The formal training run and its evaluation replaced it; see
[README.md](README.md).

## Dataset

The pilot started with 11 labeled examples covering 8 intent categories.
The candidate generator retained 29 requests and rejected 4 for similar wording.
We split the retained requests by seed so variants of the same seed stayed together.
Seeds `pilot-seed-03` and `pilot-seed-10` supplied the 5 validation examples.
The other seeds supplied 24 training examples covering all 8 categories.

Each JSONL row contains the production system prompt, the user request with its
contract state, and an assistant JSON label with kind, milestoneId, and language.

## Training

We fine-tuned Qwen/Qwen3-4B-Instruct-2507 on one RTX 3090 using 4-bit NF4
quantization and a rank-16 LoRA adapter. We used a learning rate of 1e-4,
4 examples per optimizer step, and 3 epochs. All 24 training examples and
5 validation examples fit within the token limit.

On the GPU instance, train.jsonl and valid.jsonl were placed in /workspace.
From the repository root we ran:

```sh
python -u -m finetune.train --base Qwen/Qwen3-4B-Instruct-2507 --data /workspace --out /workspace/agent3-lora --epochs 3
```

## Results and artifacts

Training completed all 18 optimizer steps. Validation loss was 1.1342 before
training and 0.0198 after epoch 1. The log reports 0.0000 to four decimal
places for epochs 2 and 3. This pilot was not evaluated further; the formal run is evaluated in
`experiments/agent3-formal-v1/`.

Adapter: https://huggingface.co/luyuanxu/agent3-qwen3-4b-intent-lora
