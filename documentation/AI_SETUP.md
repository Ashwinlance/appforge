# AppForge – AI app generator setup

The **AI app generator** (Apps → "Generate with AI") turns a plain-language description into a working app: forms, fields, lookups, reports, a dashboard and sample records. You can ask for changes afterwards.

By default it runs a **local model** on your own computer through [Ollama](https://ollama.com). It's free, it works without an internet connection after setup, and your descriptions never leave the machine. A Claude (Anthropic API) option also exists for servers with an API key (see the end).

## Recommended model

**Qwen3-4B-Instruct-2507**, 4-bit (`Q4_K_M`), from Hugging Face: [unsloth/Qwen3-4B-Instruct-2507-GGUF](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF)

| | |
|---|---|
| Download | about 2.5 GB |
| License | Apache-2.0 |
| Runs well on | a 4 GB graphics card (e.g. RTX 3050 Ti Laptop). Also runs on the CPU with 8 GB+ RAM, but slower. |
| Why this one | It's the strongest instruction-following model that fits in 4 GB of video memory. It answers directly, with no hidden "thinking" step, and its output is constrained to AppForge's JSON schema. |

Tested on the development laptop (i7-11800H, 16 GB RAM, RTX 3050 Ti 4 GB): see "Test results" below.

## Install

1. Install and start Ollama: <https://ollama.com/download>
2. From the AppForge `source` folder:

   Windows:
   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\ollama\install-model.ps1
   ```
   Linux / macOS:
   ```bash
   bash deploy/ollama/install-model.sh
   ```

The script downloads the model, names it `qwen3-4b-instruct`, and checks that it answers. AppForge picks it automatically; no restart is needed.

With a 6 GB+ graphics card you can use better quality with `-Quant Q8_0` (Windows) or `Q8_0` (Linux/macOS).

## Which model AppForge uses

1. The model chosen in the generator dialog, if any. It lists every model installed in Ollama.
2. Otherwise `OLLAMA_MODEL` from the settings, if that model is installed.
3. Otherwise the first installed of: `qwen3-4b-instruct`, `hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M`, `qwen2.5:3b`.
4. Otherwise the smallest installed model.

Settings: `AI_PROVIDER=ollama` (default), `OLLAMA_HOST` (default `http://127.0.0.1:11434`), `OLLAMA_MODEL`. Keep Ollama local and don't expose port 11434 to the network.

## Test results

`tests/ai.test.js` runs real generations through AppForge's API with the local model. It is skipped automatically where Ollama or the model isn't installed. Results are recorded in `DEVELOPMENT_PROGRESS.md` (feature #29).

## Optional: Claude (Anthropic API)

Set `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` (a secret: keep it in `config/local.json` or the service's environment file). Descriptions are then sent to Anthropic. This path is implemented, but it has not been tested here because no API key was available.
