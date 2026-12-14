"use strict";

// Toolchain helpers shared by commands, tasks and the test controller.
// Mirrors the JogLSP server's module-flag resolution (server/src/main.zig
// fetchModuleFlags / runDepsFlags / moduleRootOf / resolveJogBuild) so the
// editor runs jog the same way the diagnostics pipeline does.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const {
  firstExisting,
  withExeSuffix,
  resolveCompilerExecutable,
} = require("./paths");

const PATH_SEP = path.delimiter;

function which(bin) {
  const dirs = (process.env.PATH || "").split(PATH_SEP);
  for (const dir of dirs) {
    if (!dir) continue;
    const found = firstExisting(withExeSuffix(path.join(dir, bin)));
    if (found) return found;
  }
  return "";
}

// Start at a file or directory and walk up to the first dir containing jog.mod.
function moduleRootOf(startPath) {
  let dir;
  try {
    dir = fs.statSync(startPath).isDirectory() ? startPath : path.dirname(startPath);
  } catch (_err) {
    // nonexistent path: still walk up from its directory
    dir = path.dirname(startPath);
  }
  while (true) {
    if (fs.existsSync(path.join(dir, "jog.mod"))) {
      return dir;
    }
    const up = path.dirname(dir);
    if (up === dir) {
      return null;
    }
    dir = up;
  }
}

// First `module <name>` line of jog.mod.
function moduleName(root) {
  try {
    const text = fs.readFileSync(path.join(root, "jog.mod"), "utf8");
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*module\s+(\S+)/);
      if (m) return m[1];
    }
  } catch (_err) {
    // no jog.mod / unreadable
  }
  return null;
}

function resolveJogBuild(configured, root) {
  const envJogBuild = process.env.JOG_BUILD || "";
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const sibling = root
    ? path.resolve(root, "..", "JogBuild", "zig-out", "bin", "jog-build")
    : path.resolve(process.cwd(), "..", "JogBuild", "zig-out", "bin", "jog-build");
  const candidates = [configured, envJogBuild, path.join(home, ".local", "bin", "jog-build"), sibling];
  const found = firstExisting(candidates);
  if (found) return found;
  return which("jog-build");
}

// Resolve the jog binary the same way paths.js does (explicit setting, then
// JOG env, then well-known locations/PATH).
function resolveJogBin(explicit, envJog) {
  return resolveCompilerExecutable(explicit || "", envJog || "");
}

// A --module flag whose value points at a .jogz archive: can only be handled
// by jog-build, never by `jog deps`.
function flagPointsAtJogz(flag) {
  const eq = flag.indexOf("=");
  if (eq < 0) return false;
  return /\.jogz$/i.test(flag.slice(eq + 1));
}

function parseFlags(stdout) {
  return String(stdout)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("--module"));
}

function fetchModuleFlags(jog, jogBuild, root, includeTest) {
  function argsFor(bin) {
    const a = ["deps", "--flags"];
    if (includeTest) a.push("--test");
    a.push(root);
    return a;
  }
  // Prefer jog-build: it unpacks .jogz and emits source dirs. Fall back to
  // `jog deps --flags` for path-folder requires, dropping archive mappings.
  const prefer = jogBuild ? runCapture(jogBuild, argsFor(jogBuild), root).then((r) => parseFlags(r.stdout)) : Promise.resolve([]);
  return prefer.then((fromBuild) => {
    if (fromBuild.length > 0 && !fromBuild.some(flagPointsAtJogz)) {
      return fromBuild;
    }
    return runCapture(jog, argsFor(jog), root).then((r) => parseFlags(r.stdout).filter((f) => !flagPointsAtJogz(f)));
  });
}

// Quote each token so a jog path or flag value containing spaces stays one argv entry.
function quote(token) {
  return '"' + String(token).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function buildCommandLine(jog, args, flags) {
  return [quote(jog), ...args, ...flags.map(quote)].join(" ");
}

// Spawn a binary in cwd and resolve {code, stdout, stderr}.
function runCapture(bin, args, cwd) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { cwd: cwd || process.cwd() });
    } catch (err) {
      resolve({ code: -1, stdout: "", stderr: String(err) });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => resolve({ code: -1, stdout, stderr: String(err) }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function exePath(root) {
  const name = moduleName(root) || "app";
  return path.join(root, "out", name + (process.platform === "win32" ? ".exe" : ""));
}

module.exports = {
  which,
  moduleRootOf,
  moduleName,
  resolveJogBuild,
  resolveJogBin,
  fetchModuleFlags,
  buildCommandLine,
  runCapture,
  exePath,
};