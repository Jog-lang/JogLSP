# Jog for VS Code and Cursor (v2)

Syntax highlighting for `.jog` files, and language-server features from JogLSP **v2** (Zig server on `main`). The thin client starts the server; capabilities come from `initialize` negotiation (`vscode-languageclient`).

The client starts `bin/server` (or `bin/server.exe` on Windows) when this extension is installed, or `server/zig-out/bin/server` when running from the JogLSP checkout. Build the Zig server (`cd server && zig build`) against JogCompiler v2 / `jog-v2`.

Settings:

- `jog.serverPath` — language server executable
- `jog.compilerPath` — JogCompiler v2 `jog` / `jog-v2` (else `JOG`, else `~/.local/bin/jog-v2`, else sibling checkout)
- `jog.root` — optional `JOG_ROOT` so std/core resolve for hover / go-to-definition

## Features

- **Diagnostics** — `didOpen` / debounced `didChange` / `didSave` → `jog check --diag=json` (with `--module` from `jog-build deps --flags` when available)
- **Hover** — `jog ide hover` (typed signatures + docs); concurrency builtins as fallback
- **Go to definition** — `jog ide definition` across siblings, `--module` graphs, and std/core
- **Completion** — scope names and fields/methods after `.` via `jog ide complete` (+ builtin fallback)
- **Document / workspace symbols** — `jog symbols --json` / `jog ide symbols`
- **References / rename / signature help** — via `jog ide` (name-match refs)
- **Syntax** — TextMate keywords include `go` / `yield` / `with`; support scopes for `Dispatcher` and dispatcher/coro helpers

See JogDocs `projects/JogLSP/P4.md` for the step checklist and “what the editor does now”.

## Install (Linux / Cursor)

```
cd ../../server && zig build && mkdir -p ../editors/vscode/bin && cp zig-out/bin/server ../editors/vscode/bin/server
cd ../editors/vscode
npm install
npx @vscode/vsce package --allow-missing-repository
cursor --install-extension jog-0.0.1.vsix --force
```

Set `JOG` or `jog.compilerPath` to your v2 `jog`. Reload the window after installing.
