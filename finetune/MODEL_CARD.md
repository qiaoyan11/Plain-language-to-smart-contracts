---
base_model: Qwen/Qwen2.5-Coder-7B-Instruct
library_name: peft
license: apache-2.0
language:
- en
pipeline_tag: text-generation
tags:
- lora
- qlora
- solidity
- smart-contracts
- escrow
---

# Agent 2 escrow adapter for Qwen2.5-Coder-7B-Instruct

This repository contains a LoRA adapter. LoRA (Low-Rank Adaptation) trains a
small set of added weights and keeps the base model unchanged. The base model is
`Qwen/Qwen2.5-Coder-7B-Instruct`.

The adapter is part of a course project (Columbia IEOR 4011, Team 8). The
project changes a plain-language service agreement into a milestone escrow
contract in Solidity. Agent 2 of the project writes the Solidity source from a
confirmed specification. This adapter is a local replacement for the hosted
model of Agent 2.

Code, data and procedure:
https://github.com/qiaoyan11/Plain-language-to-smart-contracts (folder `finetune/`).

## 1. Warning

- This is a research result. Do not use the generated contracts with real funds.
- A generated contract is correct only if the independent validator of the
  project accepts it. Always run the validator.

## 2. Task

- **Input**: the Agent 2 prompt of the project. The prompt contains the
  confirmed specification (parties, milestone amounts, optional review period)
  and the contract interface.
- **Output**: one JSON object in the format `{"source": "<Solidity>"}`.

The adapter is trained for this prompt and this interface only. It is not a
general Solidity model.

## 3. Training data

- 109 training examples and 13 validation examples.
- All specifications are synthetic. A script makes them from fixed random
  seeds. None of the data is from a real agreement or from public Solidity code.
- A teacher model (`gpt-5.6-luna`) wrote the contracts. An example is in the
  data only if the validator accepted the contract (compilation, Slither,
  clause tests).
- 30 of the 109 examples are repair examples. The prompt contains a failed
  source and the validator report. The answer is the correct final source.
- The 30 test specifications are not in the training data.

## 4. Training procedure

| Item | Value |
| --- | --- |
| Method | QLoRA, base model in 4-bit (NF4) |
| LoRA rank, alpha, dropout | 16, 32, 0.05 |
| Target modules | `q_proj`, `k_proj`, `v_proj`, `o_proj`, `gate_proj`, `up_proj`, `down_proj` |
| Epochs | 3 |
| Learning rate | 1e-4, linear warm-up and linear decrease |
| Examples for each optimizer step | 4 |
| Seed | 4011 |
| Hardware | One NVIDIA L40S at Modal, approximately 10 minutes, peak GPU memory 10.1 GB |

Validation loss after epochs 1, 2 and 3: 0.0440, 0.0392, 0.0367.

## 5. Results

Test set: 30 synthetic specifications (15 v1, 15 v2). A v1 specification has
client approval for each milestone. A v2 specification adds a review period.
Each specification runs the normal flow of Agent 2: generate, validate, and a
maximum of 3 repairs. One run for each model, on 2026-12-02.

| Measure | Base model | Base model, code fence removed | This adapter |
| --- | --- | --- | --- |
| Reply accepted by the parser | 0 of 30 | 2 of 30 | 30 of 30 |
| First attempt compiles | 0 of 30 | 0 of 30 | 25 of 30 |
| Validated on the first attempt | 0 of 30 | 0 of 30 | 25 of 30 |
| Validated after repair | 0 of 30 | 0 of 30 | 25 of 30 (v1 15 of 15, v2 10 of 15) |
| Blocking Slither findings | no source | 0 | 0 |

A different training run on a different GPU (RTX 5080, 2026-11-28) gave 26 of
30 with the same data and settings. That run made a different adapter. The
numbers in the table are for the adapter in this repository.

## 6. Limits

- All 5 failures are v2 specifications. Each failed source uses a member that
  does not exist (compiler error 9582). The 3 repairs did not correct it: the
  model gave the same error each time.
- The parties and the amounts of a v1 contract are constructor arguments. A
  correct v1 contract does not depend much on the specification. Do not read
  15 of 15 as general Solidity skill.
- The base model result is a format result. In a sample of three replies, the
  base model wrote Solidity without JSON one time and wrote JSON with quotation
  marks that are not escaped one time. A server with guided decoding can give
  the base model a better result.
- The training data and the test data are synthetic and come from one
  generator. Results on real agreements are in the project repository
  (`finetune/README.md`, section 6.4) and report.
- The teacher and the training data come from one model. The adapter can copy
  faults of the teacher that the validator does not find.
- The test set is small. One run for each model.

## 7. Use

```python
import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

base = "Qwen/Qwen2.5-Coder-7B-Instruct"
adapter = "nickzhu52/agent2-escrow-qwen2.5-coder-7b-lora"
quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                           bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
tokenizer = AutoTokenizer.from_pretrained(adapter)
model = AutoModelForCausalLM.from_pretrained(base, quantization_config=quant, device_map="auto")
model = PeftModel.from_pretrained(model, adapter)
```

To use the adapter in the project, start the server of the project and set the
Agent 2 server variables:

```bash
python -m finetune.serve --base Qwen/Qwen2.5-Coder-7B-Instruct --adapter nickzhu52/agent2-escrow-qwen2.5-coder-7b-lora --name coder-ft --port 8001
export AGENT2_BASE_URL=http://127.0.0.1:8001/v1 AGENT2_MODEL=coder-ft
```

## 8. Licence

The base model has the Apache 2.0 licence. This adapter has the same licence.
