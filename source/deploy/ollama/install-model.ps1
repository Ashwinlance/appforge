<#
.SYNOPSIS
  Installs AppForge's recommended local AI model into Ollama (Windows).
.DESCRIPTION
  Downloads Qwen3-4B-Instruct-2507 (4-bit, Q4_K_M, about 2.5 GB, Apache-2.0) from Hugging Face
  (https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF) through Ollama, and gives it the short name
  "qwen3-4b-instruct", which the AppForge app generator uses by default. Fits a 4 GB graphics card.
  Needs Ollama (https://ollama.com) installed and running.
    powershell -ExecutionPolicy Bypass -File deploy\ollama\install-model.ps1
.PARAMETER Quant
  Quantisation: Q4_K_M (default, 2.5 GB, best for 4 GB GPUs), Q5_K_M (2.9 GB), Q8_0 (4.3 GB, needs 6 GB+ GPU).
#>
param([ValidateSet('Q4_K_M', 'Q5_K_M', 'Q8_0')][string]$Quant = 'Q4_K_M')
$ErrorActionPreference = 'Stop'
if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) { throw 'Ollama is not installed. Get it from https://ollama.com/download, start it, then run this again.' }
$src = "hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:$Quant"
Write-Output "Downloading $src (this can take a few minutes)..."
& ollama pull $src
if ($LASTEXITCODE -ne 0) { throw 'Download failed. Is Ollama running? (Start the Ollama app or run "ollama serve".)' }
& ollama cp $src qwen3-4b-instruct
if ($LASTEXITCODE -ne 0) { throw 'Could not name the model.' }
Write-Output 'Checking the model answers...'
$out = & ollama run qwen3-4b-instruct 'Reply with exactly: ready'
Write-Output "Model says: $out"
Write-Output 'Done. AppForge uses "qwen3-4b-instruct" for the AI app generator automatically.'
