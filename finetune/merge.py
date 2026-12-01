"""Merge a LoRA adapter into its base model and upload the result to the Hugging Face Hub, so the
app can run the fine-tuned model on a Mac (npm run models:get, then npm run demo:local).

    python -m finetune.merge --base Qwen/Qwen2.5-Coder-7B-Instruct --adapter checkpoints/agent2-7b \\
        --out merged/agent2-7b --push <your-name>/accord-agent2
    python -m finetune.merge --merged <folder of a merged model> --push <your-name>/accord-agent1

The repository is private. Log in once with `hf auth login` (or set HF_TOKEN), and give the
teammate who runs the app read access. Needs the packages in finetune/requirements-train.txt.
"""
import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', help='base model the adapter was trained on')
    parser.add_argument('--adapter', help='LoRA adapter folder written by finetune.train')
    parser.add_argument('--out', help='where to write the merged model')
    parser.add_argument('--merged', help='an already merged model folder: upload it as it is')
    parser.add_argument('--push', required=True, help='Hugging Face repository, for example <name>/accord-agent2')
    args = parser.parse_args()
    if args.merged:
        folder = Path(args.merged)
    else:
        if not (args.base and args.adapter and args.out):
            parser.error('give --base, --adapter and --out, or --merged')
        import torch
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer
        model = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.bfloat16)
        model = PeftModel.from_pretrained(model, args.adapter).merge_and_unload()
        folder = Path(args.out)
        model.save_pretrained(folder, safe_serialization=True)
        AutoTokenizer.from_pretrained(args.adapter).save_pretrained(folder)
    if not (folder / 'config.json').exists():
        raise SystemExit(f'{folder} has no config.json: not a model folder')
    from huggingface_hub import HfApi
    api = HfApi()
    api.create_repo(args.push, private=True, exist_ok=True)
    api.upload_folder(folder_path=str(folder), repo_id=args.push, commit_message='Merged fine-tuned model')
    print(f'Uploaded {folder} to https://huggingface.co/{args.push} (private). '
          f'The teammate who runs the app sets it in .env and runs npm run models:get.')


if __name__ == '__main__':
    main()
