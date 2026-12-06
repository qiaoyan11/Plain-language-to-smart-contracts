#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

adapter=${1:?Pass the directory containing the formal Hugging Face adapter}
port=${2:-8001}
base_revision=cdbee75f17c01a7cc42f958dc650907174af0554
adapter_sha=41e7e51291d2c3de28594edbe860bd55f6644827dc78dcef2d4ff67d2b4f3d50
printf '%s  %s\n' "$adapter_sha" "$adapter/adapter_model.safetensors" | sha256sum --check

export HF_HUB_DISABLE_IMPLICIT_TOKEN=1 TOKENIZERS_PARALLELISM=false
base=$(python - "$base_revision" <<'PY'
import sys
from huggingface_hub import snapshot_download

print(snapshot_download("Qwen/Qwen3-4B-Instruct-2507", revision=sys.argv[1],
                        allow_patterns=["*.json", "*.safetensors", "*.txt", "*.jinja"], max_workers=3))
PY
)
export HF_HUB_OFFLINE=1
exec python -u -m finetune.serve --base "$base" --adapter "$adapter" \
    --name agent3-qwen3-4b-intent-lora-formal-v1 --port "$port" --log-usage
