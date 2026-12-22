# freecode

A local-first AI coding workstation for macOS, Windows and Linux. Chat with open models running on your Mac through [Ollama](https://ollama.com), or plug in your own API key (OpenAI, Claude, OpenRouter, Groq, Gemini, DeepSeek, any OpenAI-compatible endpoint). Includes a **Code mode** that reads and edits the files of a project folder, with your approval.

> Independent project. The interface is inspired by modern terminal coding tools; no code or branding is copied. Not affiliated with OpenAI, Anthropic, DeepSeek or any provider.

## Features

- **Local models** via Ollama: install, switch and remove from the app; a catalogue of small open models (Qwen, DeepSeek, Llama, Gemma, Phi…); the model is pre-loaded so the first answer is not delayed.
- **Cloud providers** with presets, including free tiers (OpenRouter `:free` models, Groq, Gemini, Cerebras, Mistral). Keys are encrypted in the macOS Keychain.
- **Code mode**: list, read and search files, create or edit files (diff shown, you approve, one click to undo), run commands (always approved by you). Works with any model because tools are plain text tags; small local models are unreliable at it, cloud models or 7B+ models are better.
- **Write / Plan** modes and separate **Code** tabs, effort levels with visible thinking, 64 preferences, projects (folders), tabs, history and search, Markdown and syntax highlighting, regenerate/copy, session export.
- **Tokens view**: requests, tokens, cost by model and day (prices you enter), how the context window is filled, CSV export, and **token limits** (per day or month, enforced before a request is sent).
- Everything stays on your machine unless you choose a cloud model.

## Install

Download the file for your computer from the **Releases** page. You also need [Ollama](https://ollama.com) for local models.

| System | File | First launch |
|---|---|---|
| Mac Intel | `freecode-<version>-mac-x64.dmg` | right-click → Open |
| Mac Apple Silicon | `freecode-<version>-mac-arm64.dmg` | if macOS says "damaged": `xattr -cr /Applications/freecode.app` |
| Windows 10/11 (x64) | `freecode-<version>-win-x64.exe` | SmartScreen: More info → Run anyway |
| Linux (x64) | `freecode-<version>-linux-x86_64.AppImage` | `chmod +x` the file, then run it |

The builds are not code-signed.

Build from source (Node 18+): `git clone https://github.com/YOUR-NAME/freecode.git && cd freecode && npm install`, then `npm start`, `npm run dist` (both Mac builds), `npm run dist:win` or `npm run dist:linux`.

## Publishing a release
Push a tag (`git tag v0.6.0 && git push origin v0.6.0`): GitHub Actions runs the tests, builds the four files and attaches them to the release.

## Free models

Local and unlimited: use the **catalogue** in Settings (`qwen2.5-coder`, `deepseek-r1`, `deepseek-coder`, `qwen3`, `llama3.2`, `gemma3`, `phi3`). With 8 GB of RAM stay at about 4B parameters or below.
Hosted and free (limited, offers change): pick a preset in Settings → Cloud providers and paste a free key.

## Development

```bash
npm test      # 50+ tests, fake Ollama and fake OpenAI/Anthropic servers, no network
```

Layout: `main.js` (Electron) · `server/` (HTTP + SSE API, Ollama and cloud clients, agent tools, usage ledger) · `public/` (interface, no build step) · `test/`.

## Limits

The user interface has been checked by automated wiring tests, not by pixel-level review on every macOS version. Token counts for providers that do not report usage are estimates and are marked with `~`. Costs are only computed from prices you enter. An approved command runs with your permissions.

MIT licensed. See [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](CONTRIBUTING.md). Version history: [CHANGELOG.md](CHANGELOG.md).
