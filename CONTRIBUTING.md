# Contributing

```bash
git clone <your fork> && cd freecode
npm install --ignore-scripts   # enough to run the tests and the web version
npm test                       # node --test, no network needed
npm run serve                  # http://127.0.0.1:5173 (needs Ollama for local models)
npm install && npm start       # full Electron app
./scripts/build-dmg.sh         # builds the macOS installer
```

- The backend is plain Node (no framework) in `server/`; the interface is plain HTML/CSS/JS in `public/` with no build step. Please keep it that way unless there is a strong reason.
- Every behaviour change needs a test in `test/` (fake Ollama / fake cloud servers are provided in the existing tests).
- Never log or return API keys. Never widen what Code mode may touch without a test proving the confinement still holds.
- UI text is French; code and comments are English.
