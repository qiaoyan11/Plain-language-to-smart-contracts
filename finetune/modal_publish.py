"""Upload the adapter from the Modal volume `agent2-finetune` to the Hugging Face Hub.

Needs a Modal secret named `huggingface` that holds HF_TOKEN (a token with write access).
finetune/MODEL_CARD.md becomes the README of the model repository.
Usage: modal run finetune/modal_publish.py --repo USER/NAME [--private]
"""
import os
from pathlib import Path

import modal

ADAPTER = '/vol/checkpoints/agent2-7b'
CARD = Path(__file__).resolve().parent / 'MODEL_CARD.md'

image = modal.Image.debian_slim(python_version='3.12').pip_install('huggingface_hub')
if CARD.exists():
    image = image.add_local_file(str(CARD), '/card/README.md')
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
