"""Greedy schema-constrained inference with identical settings for both Qwen variants."""

import hashlib
import json

import mlx.core as mx
from lmformatenforcer import JsonSchemaParser, TokenEnforcer
from lmformatenforcer.integrations.transformers import (
    build_token_enforcer_tokenizer_data,
)
from mlx.utils import tree_unflatten
from mlx_lm import load, stream_generate
from mlx_lm.tuner.lora import LoRALinear
from transformers import AutoTokenizer

from agent3.model import OUTPUT_SCHEMA, read_output
from agent3.prompts import SYSTEM
from finetune.agent3.formal_eval import ADAPTER_SHA, record
from shared.local_model import as_responses

SHARDS = [
    '75311d91bb08cf0b882913da464a1e722a31fb44db35208663487efb7a3d8ed6',
    '0b48adbb1f60e901153d91907ba11ce63bd4b8b584482e730f48808d055dfba1',
    '7dd39ccca5e4de123c74c14af44c9bf2eb75df33b4614382af0134528e060d5d',
]


def check_file(path, sha):
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != sha:
            raise ValueError(f'Unexpected weights: {path}')


def attach_formal(model, directory):
    weights_path = directory / 'adapter_model.safetensors'
    check_file(weights_path, ADAPTER_SHA)
    config = json.loads((directory / 'adapter_config.json').read_text())
    tensors = mx.load(str(weights_path))
    replacements = []
    for path, layer in model.named_modules():
        if path.rsplit('.', 1)[-1] not in config['target_modules']:
            continue
        module = LoRALinear.from_base(layer, r=config['r'], scale=config['lora_alpha'] / config['r'])
        for peft_key, mlx_key in [('lora_A', 'lora_a'), ('lora_B', 'lora_b')]:
            value = tensors.pop(f'base_model.model.{path}.{peft_key}.weight').T
            if value.shape != getattr(module, mlx_key).shape:
                raise ValueError(f'LoRA shape mismatch at {path}')
            setattr(module, mlx_key, value)
        replacements.append((path, module))
    if tensors or len(replacements) != len(model.layers) * len(config['target_modules']):
        raise ValueError('Incomplete LoRA attachment')
    model.update_modules(tree_unflatten(replacements))
    model.eval()


def schema_mask(token_data):
    enforcer = TokenEnforcer(token_data, JsonSchemaParser(OUTPUT_SCHEMA))

    def constrain(tokens, logits):
        allowed = mx.array(enforcer.get_allowed_tokens(tokens.tolist()).allowed_tokens)
        masked = mx.full(logits.shape, -float('inf'), dtype=logits.dtype)
        masked[:, allowed] = logits[:, allowed]
        return masked

    return constrain


def collect_local(name, items, base_dir, adapter_dir, mlx_dir):
    if not base_dir or not mlx_dir or (name == 'formal' and not adapter_dir):
        raise ValueError('Supply --base-dir, --mlx-dir and, for the tuned model, --adapter-dir.')
    for i, sha in enumerate(SHARDS, 1):
        check_file(base_dir / f'model-{i:05}-of-00003.safetensors', sha)
    check_file(
        mlx_dir / 'model.safetensors', '23ba892fcf00be6bf0d5db8ad608269a4c26bd99fe8f68ae89dd17dab1f1fc1c'
    )
    original = AutoTokenizer.from_pretrained(base_dir, local_files_only=True)
    token_data = build_token_enforcer_tokenizer_data(original)
    model, tokenizer = load(str(mlx_dir))
    if name == 'formal':
        attach_formal(model, adapter_dir)
    for i, item in enumerate(items, 1):
        dialogs = [{'role': 'system', 'content': SYSTEM}, {'role': 'user', 'content': item['user']}]
        prompt = original.apply_chat_template(dialogs, tokenize=True, add_generation_prompt=True)
        assert prompt == tokenizer.apply_chat_template(dialogs, tokenize=True, add_generation_prompt=True)
        chunks = list(
            stream_generate(
                model, tokenizer, prompt=prompt, max_tokens=500, logits_processors=[schema_mask(token_data)]
            )
        )
        text = ''.join(step.text for step in chunks)
        choice = {'finish_reason': chunks[-1].finish_reason, 'message': {'content': text}}
        parsed = read_output(as_responses({'choices': [choice]}))
        record(name, item, parsed, {'rawOutput': text, 'generatedTokens': chunks[-1].generation_tokens})
        if i == 1 or i % 10 == 0:
            print(f'{name} {i}/{len(items)}', flush=True)
