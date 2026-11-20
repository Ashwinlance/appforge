#!/usr/bin/env bash
# Installs AppForge's recommended local AI model into Ollama (Linux / macOS).
# Qwen3-4B-Instruct-2507, 4-bit (Q4_K_M, ~2.5 GB, Apache-2.0) from https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF,
# named "qwen3-4b-instruct", which the AppForge app generator uses by default. Fits a 4 GB GPU; also runs on CPU (slower).
#   bash deploy/ollama/install-model.sh [Q4_K_M|Q5_K_M|Q8_0]
set -euo pipefail
QUANT="${1:-Q4_K_M}"
case "$QUANT" in Q4_K_M|Q5_K_M|Q8_0) ;; *) echo "Quantisation must be Q4_K_M, Q5_K_M or Q8_0" >&2; exit 1;; esac
command -v ollama >/dev/null || { echo "Install Ollama first: https://ollama.com/download" >&2; exit 1; }
SRC="hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:$QUANT"
echo "Downloading $SRC (this can take a few minutes)..."
ollama pull "$SRC"
ollama cp "$SRC" qwen3-4b-instruct
echo "Model says: $(ollama run qwen3-4b-instruct 'Reply with exactly: ready')"
echo 'Done. AppForge uses "qwen3-4b-instruct" for the AI app generator automatically.'
