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

## AI assistant, agents and AI steps (feature #38)

These use the same local model through Ollama's chat API with tool calling. Nothing is sent outside your machine.

- **✨ Ask AI** (bottom-right corner inside any app, for everyone except portal users) answers questions about the app's data. The model never sees the database directly. It calls the same tools as MCP (`search_records`, `summarize_records`, `get_record`, `create_record`, `update_record`), always with the signed-in person's permissions: hidden fields, record rules and roles apply. When it wants to **add or change** a record, it shows the change with **Confirm / Cancel**. Nothing is written until the person confirms. It cannot delete. Confirmed changes run the form's workflows and are recorded in the audit log as `ai.create_record` / `ai.update_record`. The limit is 40 questions per person per 10 minutes.
- **Build → AI agents**: named agents with instructions. Each one either *can only read data* or *can read, create and update records* (agents never delete). Builders can **Try it** on the page.
- **Workflow actions**, which run after the record is saved, with results shown in *Recent runs*:
  - **Run an AI agent**: give it a task with `{{Field}}` placeholders. It can optionally save the agent's answer into a text field. It acts with the permissions of the person whose action ran the workflow. Scheduled workflows act as the first admin. An agent never re-runs itself for the same record while it is still working on it.
  - **AI step: fill a field**: a prompt whose answer is saved into a field. For a dropdown or radio field, the answer is forced to one of its choices (JSON schema); for number fields, to a number. An answer that doesn't fit is rejected and logged, not saved.

Settings: the same as the generator (`OLLAMA_HOST`, best installed model), plus `AI_TIMEOUT_MS` (default 300000). With `AI_PROVIDER=anthropic` the assistant is unavailable: it runs on Ollama only.

On this laptop (RTX 3050 Ti, 4 GB), Qwen3-4B answers a data question with one tool call in about 5–16 s.

Small models make mistakes. Answers come from the records, but check important numbers in the report. That's why every change waits for confirmation.

## Test results

`tests/ai.test.js` runs real generations through AppForge's API with the local model. It is skipped automatically where Ollama or the model isn't installed. Results are recorded in `DEVELOPMENT_PROGRESS.md` (feature #29).

## Optional: Claude (Anthropic API)

Set `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` (a secret: keep it in `config/local.json` or the service's environment file). Descriptions are then sent to Anthropic. This path is implemented, but it has not been tested here because no API key was available.
