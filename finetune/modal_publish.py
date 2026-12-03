"""Upload the adapter from the Modal volume `agent2-finetune` to the Hugging Face Hub.

Needs a Modal secret named `huggingface` that holds HF_TOKEN (a token with write access).
finetune/MODEL_CARD.md becomes the README of the model repository.
Usage: modal run finetune/modal_publish.py --repo USER/NAME [--private]
       modal run --detach finetune/modal_publish.py::merged --repo ORG/NAME   # merged model for the Mac demo
"""
import os
from pathlib import Path

import modal

ADAPTER = '/vol/checkpoints/agent2-7b'
BASE = 'Qwen/Qwen2.5-Coder-7B-Instruct'
MERGE = Path(__file__).resolve().parent / 'merge.py'
CARD = Path(__file__).resolve().parent / 'MODEL_CARD.md'

image = modal.Image.debian_slim(python_version='3.12').pip_install('huggingface_hub')
if CARD.exists():
    image = image.add_local_file(str(CARD), '/card/README.md')
merge_image = (
    modal.Image.debian_slim(python_version='3.12')
    .pip_install('torch>=2.4', 'transformers>=4.46', 'peft>=0.13', 'accelerate>=1.0', 'huggingface_hub')
    .env({'HF_HOME': '/vol/hf', 'PYTHONUNBUFFERED': '1'})
)
if MERGE.exists():
    merge_image = merge_image.add_local_file(str(MERGE), '/repo/finetune/merge.py')
app = modal.App('agent2-publish', image=image)
volume = modal.Volume.from_name('agent2-finetune')


@app.function(timeout=30 * 60, volumes={'/vol': volume}, secrets=[modal.Secret.from_name('huggingface')])
def publish(repo: str, private: bool = False):
    from huggingface_hub import HfApi
    api = HfApi(token=os.environ['HF_TOKEN'])
    api.create_repo(repo, private=private, exist_ok=True)
    api.upload_folder(repo_id=repo, folder_path=ADAPTER, ignore_patterns=['checkpoint-*'])
    if Path('/card/README.md').exists():
        api.upload_file(repo_id=repo, path_or_fileobj='/card/README.md', path_in_repo='README.md')
    print('uploaded to https://huggingface.co/' + repo)


@app.function(image=merge_image, gpu='L40S', timeout=2 * 60 * 60, volumes={'/vol': volume},
              secrets=[modal.Secret.from_name('huggingface')])
def merged(repo: str):
    """docs/LOCAL_MODELS.md step 1: merge the adapter into the base model and upload it (private)."""
    import subprocess
    import sys
    Path('/repo/finetune/__init__.py').touch()
    out = '/vol/merged/agent2-7b'  # kept on the volume, so a failed upload does not repeat the merge
    source = ['--merged', out] if Path(out, 'config.json').exists() else ['--base', BASE, '--adapter', ADAPTER, '--out', out]
    try:
        subprocess.run([sys.executable, '-m', 'finetune.merge', *source, '--push', repo], cwd='/repo', check=True)
    finally:
        volume.commit()
