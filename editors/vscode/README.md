# Jog for VS Code and Cursor (v2)

Syntax highlighting for `.jog` files, and language-server features from JogLSP **v2** (Zig server on `main`). The thin client starts the server; capabilities come from `initialize` negotiation (`vscode-languageclient`).

The client starts `bin/server` (or `bin/server.exe` on Windows) when this extension is installed, or `server/zig-out/bin/server` when running from the JogLSP checkout. Build the Zig server (`cd server && zig build`) against JogCompiler v2 / `jog-v2`.

Settings:

- `jog.serverPath` — language server executable
- `jog.compilerPath` — JogCompiler v2 `jog` / `jog-v2` (else `JOG`, else `~/.local/bin/jog-v2`, else sibling checkout)
- `jog.jogBuildPath` — `jog-build` for `deps --flags` module resolution (else `JOG_BUILD`, else `~/.local/bin/jog-build`, else sibling checkout, else PATH)
- `jog.root` — optional `JOG_ROOT` so std/core resolve for hover / go-to-definition

## Features

- **Diagnostics** — `didOpen` / debounced `didChange` / `didSave` → `jog check --diag=json` (with `--module` from `jog-build deps --flags` when available)
- **Hover** — `jog ide hover` (typed signatures + docs); concurrency builtins as fallback
- **Go to definition** — `jog ide definition` across siblings, `--module` graphs, and std/core
- **Completion** — scope names and fields/methods after `.` via `jog ide complete` (+ builtin fallback)
- **Document / workspace symbols** — `jog symbols --json` / `jog ide symbols`
- **References / rename / signature help** — via `jog ide` (name-match refs)
- **Syntax** — TextMate keywords include `go` / `yield` / `with`; support scopes for `Dispatcher` and dispatcher/coro helpers
- **Tasks** — `Jog: build`, `Jog: check`, `Jog: test` per module root (Run Task → `jog`), wired with `-o out/<module>` and `jog test` (deps flags with `--test`)
- **Build & Run** — `Jog: Build & Run` builds `out/<module>` and runs it in a terminal
- **Test Explorer** — `Jog Tests` controller: discovers `@test` in root-module `*.test.jog`, runs the module-wide `jog test`, marks all tests passed on exit 0 (or the module item failed with the summary). Per-test results await `jog test --json` (JOG-002.21); today a failing run leaves per-test items unset because `jog test` is module-wide with no per-test output.
- **Snippets** — `fn`, `struct`, `@test`, `when`, `scope`, `go`, `import`, `for` forms, and more
- **Commands** — `Jog: Check`, `Jog: Build`, `Jog: Build & Run`, `Jog: Run All Tests`, `Jog: Restart Language Server`, `Jog: Show Output`; status-bar item links to the output channel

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
