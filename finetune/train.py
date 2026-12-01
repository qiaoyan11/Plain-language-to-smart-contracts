"""LoRA fine-tuning of an open code model on the Agent 2 examples (NVIDIA GPU).

The loss covers only the assistant answer, so the model learns to write {"source": ...} for a
given prompt and does not learn to repeat the prompt.
Usage: python -m finetune.train --base Qwen/Qwen2.5-Coder-7B-Instruct --out checkpoints/agent2-7b
"""
import argparse
import json
import math
import random
from pathlib import Path

DATA = Path(__file__).resolve().parent / 'data'


def load(name, data=DATA):
    return [json.loads(line)['messages'] for line in (Path(data) / name).read_text().splitlines() if line.strip()]


def encode(tokenizer, messages, max_tokens):
    """Token ids and labels; labels are -100 for the prompt part. None if the example is too long."""
    prompt = tokenizer.apply_chat_template(messages[:-1], tokenize=False, add_generation_prompt=True)
    answer = messages[-1]['content'] + tokenizer.eos_token
    prompt_ids = tokenizer(prompt, add_special_tokens=False)['input_ids']
    answer_ids = tokenizer(answer, add_special_tokens=False)['input_ids']
    if len(prompt_ids) + len(answer_ids) > max_tokens:
        return None
    return {'input_ids': prompt_ids + answer_ids, 'answer_len': len(answer_ids)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', default='Qwen/Qwen2.5-Coder-7B-Instruct')
    parser.add_argument('--out', required=True)
    parser.add_argument('--data', default=str(DATA), help='folder with train.jsonl and valid.jsonl (Agent 1: data/private/agent1-finetune)')
    parser.add_argument('--epochs', type=int, default=3)
    parser.add_argument('--lr', type=float, default=1e-4)
    parser.add_argument('--rank', type=int, default=16)
    parser.add_argument('--accumulate', type=int, default=4, help='examples per optimizer step')
    parser.add_argument('--max-tokens', type=int, default=8192)
    parser.add_argument('--no-4bit', action='store_true', help='load full precision (small models, large GPUs)')
    parser.add_argument('--seed', type=int, default=4011)
    args = parser.parse_args()

    import time
    import torch
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    tokenizer = AutoTokenizer.from_pretrained(args.base)
    quant = None if args.no_4bit else BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
    model = AutoModelForCausalLM.from_pretrained(args.base, quantization_config=quant, device_map='auto',
                                                 dtype=torch.bfloat16)
    # Not prepare_model_for_kbit_training: it casts the embedding and lm_head to float32 (about 4.4 GB
    # instead of 2.2 GB for a 7B model), which leaves too little room on a 16 GB GPU.
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={'use_reentrant': False})
    model.enable_input_require_grads()
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(
        r=args.rank, lora_alpha=2 * args.rank, lora_dropout=0.05, task_type='CAUSAL_LM',
        target_modules=['q_proj', 'k_proj', 'v_proj', 'o_proj', 'gate_proj', 'up_proj', 'down_proj']))
    model.print_trainable_parameters()
    print(flush=True)

    sets = {}
    for name in ('train', 'valid'):
        rows = [encode(tokenizer, m, args.max_tokens) for m in load(name + '.jsonl', args.data)]
        sets[name] = [r for r in rows if r]
        print(f'{name}: {len(sets[name])} examples used, {len(rows) - len(sets[name])} too long, '
              f'longest {max(len(r["input_ids"]) for r in sets[name])} tokens', flush=True)

    def loss_of(row):
        """Mean cross-entropy over the answer tokens. Logits are computed only for the positions that
        predict the answer: full-vocabulary logits for a 6k-token prompt need several GB."""
        ids = torch.tensor([row['input_ids']], device=model.device)
        n = row['answer_len']
        logits = model(input_ids=ids, logits_to_keep=n + 1).logits[0, :-1].float()
        return torch.nn.functional.cross_entropy(logits, ids[0, -n:])

    def valid_loss():
        model.eval()
        with torch.no_grad():
            value = sum(loss_of(r).item() for r in sets['valid']) / len(sets['valid'])
        model.train()
        return value

    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=args.lr, weight_decay=0.0)
    total = math.ceil(len(sets['train']) / args.accumulate) * args.epochs
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda step: min(1.0, (step + 1) / max(1, total // 10)) * max(0.0, 1 - step / total))
    out = Path(args.out)
    log, best, step = [], None, 0
    model.train()
    started = time.monotonic()
    print(f'valid loss before training: {valid_loss():.4f} ({time.monotonic() - started:.0f}s)', flush=True)
    for epoch in range(args.epochs):
        order = random.sample(sets['train'], len(sets['train']))
        running = 0.0
        started = time.monotonic()
        for i, row in enumerate(order, 1):
            loss = loss_of(row)
            (loss / args.accumulate).backward()
            running += loss.item()
            if i % args.accumulate == 0 or i == len(order):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad()
                step += 1
                print(f'epoch {epoch + 1} step {step}/{total} examples {i}/{len(order)} '
                      f'mean train loss {running / i:.4f} {time.monotonic() - started:.0f}s', flush=True)
        entry = {'epoch': epoch + 1, 'trainLoss': round(running / len(order), 4), 'validLoss': round(valid_loss(), 4),
                 'seconds': round(time.monotonic() - started), 'peakGpuGB': round(torch.cuda.max_memory_allocated() / 2**30, 2)}
        log.append(entry)
        print(entry, flush=True)
        if best is None or entry['validLoss'] < best:  # keep the epoch with the lowest validation loss
            best = entry['validLoss']
            model.save_pretrained(out)
            tokenizer.save_pretrained(out)
    (out / 'training.json').write_text(json.dumps({'args': vars(args), 'log': log, 'bestValidLoss': best}, indent=1) + '\n')
    print('saved adapter to', out)


if __name__ == '__main__':
    main()
