# Security

freecode runs on your machine and can send your conversations to the cloud providers you configure, and (in Code mode) read, write and run things in a project folder. Please report vulnerabilities privately through GitHub's "Report a vulnerability" feature on the repository's Security tab rather than a public issue.

What the app does to limit risk:
- The local server listens on `127.0.0.1` only and rejects foreign `Host`/`Origin` headers.
- API keys are encrypted with the macOS Keychain (Electron `safeStorage`) and are never sent back to the interface or written to logs.
- Code mode is confined to the project folder (symlinks included), never reads files that look like secrets (`.env`, private keys…), never writes into `.git`, always asks before running a command (with API keys removed from the command's environment) and asks before changing a file unless you allow it for that reply. Every file change can be undone.
- The page uses a strict Content-Security-Policy and escapes all model output.

Known limits: an approved command runs with your user's permissions. Read it before you click "Autoriser".
