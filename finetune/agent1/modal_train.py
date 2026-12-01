"""Train the Agent 1 LoRA on a Modal L40S and merge it into the base model.

Uses finetune/train.py unchanged (loss on the answer only, best epoch kept) on the training files
`npm run ft:agent1 -- dataset` writes to data/private/agent1-finetune/{train,valid}.jsonl. The
merged bf16 model is saved to the Modal volume `agent1-finetune`. Paid (about $2 an hour).

    modal run finetune/agent1/modal_train.py --run-name agent1-qwen3-4b-real
    D=data/private/agent1-models/agent1-qwen3-4b-real; mkdir -p $D
    for f in model.safetensors config.json generation_config.json tokenizer.json tokenizer_config.json chat_template.jinja; do
        modal volume get --force agent1-finetune agent1-qwen3-4b-real/merged/$f $D/$f; done
    python -m mlx_lm convert --hf-path $D --mlx-path $D-mlx4 -q --q-bits 4 --q-group-size 64
    python -m mlx_lm server --model $D-mlx4 --port 8081 --max-tokens 4096
    npm run ft:agent1 -- eval --label ft-qwen3-4b --base-url http://127.0.0.1:8081/v1 --model $D-mlx4

Download the files one by one: `modal volume get` of a whole folder into a path that does not
exist yet writes every file into that one path and corrupts the weights. mlx_lm.server answers
with at most 512 tokens unless --max-tokens is raised, which cuts Agent 1's JSON short.
"""
from pathlib import Path
import modal

BASE = 'Qwen/Qwen3-4B-Instruct-2507'
volume = modal.Volume.from_name('agent1-finetune', create_if_missing=True)
image = modal.Image.debian_slim(python_version='3.12').pip_install('torch', 'transformers>=5', 'peft', 'accelerate')
if modal.is_local():  # local files are attached only when launching from the repository
    ROOT = Path(__file__).resolve().parents[2]
    DATA = ROOT / 'data/private/agent1-finetune'
    image = (image
             .add_local_file(ROOT / 'finetune/train.py', '/root/finetune/train.py')
             .add_local_file(ROOT / 'finetune/__init__.py', '/root/finetune/__init__.py')
             .add_local_file(DATA / 'train.jsonl', '/root/data/train.jsonl')
             .add_local_file(DATA / 'valid.jsonl', '/root/data/valid.jsonl'))
app = modal.App('agent1-lora', image=image)


@app.function(gpu='L40S', volumes={'/vol': volume}, timeout=3 * 3600)
def train(run_name: str, epochs: int = 3, lr: float = 1e-4, rank: int = 16, max_tokens: int = 8192):
    import json
    import subprocess
    import torch
    import transformers
    import peft
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer
    out = Path('/vol') / run_name
    subprocess.run(['python', '-m', 'finetune.train', '--base', BASE, '--out', str(out / 'adapter'), '--data', '/root/data',
                    '--no-4bit', '--epochs', str(epochs), '--lr', str(lr), '--rank', str(rank), '--max-tokens', str(max_tokens)],
                   cwd='/root', check=True)
    model = AutoModelForCausalLM.from_pretrained(BASE, dtype=torch.bfloat16)
    model = PeftModel.from_pretrained(model, str(out / 'adapter')).merge_and_unload()
    model.save_pretrained(out / 'merged', safe_serialization=True)
    AutoTokenizer.from_pretrained(BASE).save_pretrained(out / 'merged')
    versions = {'torch': str(torch.__version__), 'transformers': str(transformers.__version__), 'peft': str(peft.__version__),
                'gpu': torch.cuda.get_device_name(0), 'base': BASE}
    (out / 'versions.json').write_text(json.dumps(versions, indent=1) + '\n')
    volume.commit()
    return {'versions': versions, 'training': json.loads((out / 'adapter/training.json').read_text())}


@app.local_entrypoint()
def main(run_name: str = 'agent1-qwen3-4b-real', epochs: int = 3, max_tokens: int = 8192):
    import json
    print(json.dumps(train.remote(run_name, epochs, max_tokens=max_tokens), indent=1, default=str))
