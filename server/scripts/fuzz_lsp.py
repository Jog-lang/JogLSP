#!/usr/bin/env python3
"""P4 fuzz: truncate Jog sources and send as didChange; server must not crash.

Corpus (Zig v2 reality): JogCompiler `examples/` + `testdata/` `*.jog`.
The retired jogc pass used `tests/jog`; that tree is gone on the Zig tip.
Gate: process stays up and answers a final hover after every truncated buffer.
"""
from __future__ import annotations

import os
import random
import sys
import tempfile
from pathlib import Path

# Reuse the smoke harness transport.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_lsp import (  # noqa: E402
    COMPILER_ROOT,
    JOG,
    Lsp,
    SERVER,
    uri_for,
)


def collect_corpus(root: Path, *, limit: int | None = None) -> list[Path]:
    files: list[Path] = []
    for sub in ("examples", "testdata"):
        base = root / sub
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*.jog")):
            if p.is_file():
                files.append(p)
    if limit is not None:
        files = files[:limit]
    return files


def main() -> int:
    if not SERVER.exists():
        print("missing server binary", SERVER, file=sys.stderr)
        return 1
    if not Path(JOG).exists():
        print("missing jog binary", JOG, file=sys.stderr)
        return 1

    seed = int(os.environ.get("JOG_LSP_FUZZ_SEED", "1"))
    truncs = int(os.environ.get("JOG_LSP_FUZZ_TRUNCS", "3"))
    limit_env = os.environ.get("JOG_LSP_FUZZ_LIMIT")
    limit = int(limit_env) if limit_env else None
    rng = random.Random(seed)

    corpus = collect_corpus(COMPILER_ROOT, limit=limit)
    if not corpus:
        print("empty corpus under", COMPILER_ROOT, file=sys.stderr)
        return 1

    print("jog:", JOG)
    print("compiler root:", COMPILER_ROOT)
    print(f"corpus: {len(corpus)} files; truncs/file={truncs}; seed={seed}")
    os.environ.setdefault("JOG_ROOT", str(COMPILER_ROOT))

    lsp = Lsp(JOG)
    try:
        iid = lsp.send(
            "initialize",
            {
                "processId": None,
                "capabilities": {},
                "rootUri": uri_for(COMPILER_ROOT),
            },
        )
        lsp.wait_response(iid, timeout=20.0)
        lsp.send("initialized", {}, as_request=False)

        cases = 0
        with tempfile.TemporaryDirectory(prefix="joglsp-fuzz-") as tmpdir:
            tmp = Path(tmpdir)
            uri = uri_for(tmp / "fuzz.jog")
            # Open once; subsequent didChange replace the buffer.
            lsp.send(
                "textDocument/didOpen",
                {
                    "textDocument": {
                        "uri": uri,
                        "languageId": "jog",
                        "version": 1,
                        "text": "fn main() {}\n",
                    }
                },
                as_request=False,
            )
            # Drain first diags if any (may timeout on slow check — ignore).
            try:
                lsp.wait_notification("textDocument/publishDiagnostics", timeout=8.0)
            except TimeoutError:
                pass

            version = 1
            for path in corpus:
                try:
                    text = path.read_text(encoding="utf-8", errors="replace")
                except OSError as exc:
                    print(f"  skip {path}: {exc}")
                    continue
                if not text:
                    continue
                offsets = sorted(
                    {0, len(text)}
                    | {rng.randrange(0, len(text) + 1) for _ in range(truncs)}
                )
                for off in offsets:
                    version += 1
                    truncated = text[:off]
                    lsp.send(
                        "textDocument/didChange",
                        {
                            "textDocument": {"uri": uri, "version": version},
                            "contentChanges": [{"text": truncated}],
                        },
                        as_request=False,
                    )
                    if lsp.proc.poll() is not None:
                        raise AssertionError(
                            f"server exited after didChange {path}@{off} "
                            f"(code={lsp.proc.returncode})"
                        )
                    cases += 1

            # Prove the loop is still responsive (flush pending diags via query).
            hid = lsp.send(
                "textDocument/hover",
                {"textDocument": {"uri": uri}, "position": {"line": 0, "character": 0}},
            )
            lsp.wait_response(hid, timeout=30.0)
            if lsp.proc.poll() is not None:
                raise AssertionError("server died before final hover")

        sid = lsp.send("shutdown")
        lsp.wait_response(sid, timeout=10.0)
        lsp.send("exit", as_request=False)
        code = lsp.proc.wait(timeout=5)
        if code not in (0, None) and lsp.proc.returncode not in (0,):
            # exit after shutdown should be 0
            if lsp.proc.returncode != 0:
                raise AssertionError(f"exit code {lsp.proc.returncode}")
        print(f"FUZZ OK ({cases} truncated didChange messages, {len(corpus)} files)")
        return 0
    except Exception as exc:
        err = b""
        if lsp.proc.stderr is not None:
            try:
                err = os.read(lsp.proc.stderr.fileno(), 8192)
            except Exception:
                pass
        print(f"FUZZ FAIL: {exc}", file=sys.stderr)
        if err:
            print(err.decode(errors="replace"), file=sys.stderr)
        if lsp.proc.poll() is None:
            lsp.proc.kill()
        return 1
    finally:
        lsp.close()


if __name__ == "__main__":
    sys.exit(main())
