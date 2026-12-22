# Changelog

## 0.6.0
- Previous interface restored (the Code tab, visible thinking and preferences stay).
- Display fixes: empty banner box, duplicated files in the Code tree, "hide logo" preference, small windows, long menus.
- Windows, Linux, Mac Intel and Apple Silicon builds through GitHub Actions.

## 0.5.0
- Code is now a separate tab (⌘⇧N) with a project file tree, file viewer, change list with undo, and permission levels (ask / accept edits / read-only).
- Visible thinking: effort levels (Rapide, Normal, Réfléchi, Approfondi) drive a live "Réflexion" block; native thinking models are supported.
- The model is told its real name; it no longer presents itself as "freecode".
- 64 preferences (⌘,) with search and three profiles.
- Speed: warm-up uses the same load options as chat, the context window moves in big steps so Ollama can reuse its cache, load and prompt-reading times are shown.
- Distinct look: new top bar, dot-matrix wordmark, new labels.
- Security: symlinks can no longer reach outside the project, secrets or .git; a file changed while an approval is pending is not overwritten.

## 0.4.0
- **Code mode**: the assistant can list, read and search files in the project folder, create or edit files (with a diff and your approval, undoable) and run commands (always approved by you). Works with any model because tools are plain text tags.
- Free and open models: one-click catalogue of open models for Ollama; provider presets (OpenRouter free models, Groq, Gemini, Cerebras, Mistral, Hugging Face, DeepSeek, LM Studio, custom OpenAI-compatible).
- Speed: the local model is pre-loaded in the background and kept in memory for 30 minutes; shorter answers by default; smoother rendering of long answers; faster history list.
- New app icon with correct macOS margins.
- Regenerate and copy buttons, tab renaming (double click), Markdown export (`/export`), collapsible `<think>` blocks.
- Fixes: server crash on malformed URLs, unhandled promise rejections, a reply lock that could stay stuck after an error, half-applied provider updates, ⌘W closing the window instead of the tab, italics wrongly applied to `a * b * c`.

## 0.3.0
- Usage view (tokens, requests, cost by model and by day), token limits, per-session context breakdown, CSV export.

## 0.2.0
- New interface (tabs, composer, menus), projects, Build/Plan modes, OpenAI and Claude providers with keys stored in the macOS Keychain.

## 0.1.0
- First version: local chat with Ollama, conversation history, model manager.
