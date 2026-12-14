"use strict";

// Test discovery and the VS Code TestController for Jog.
//
// Granularity note: `jog test` is module-wide — any path runs every @test in
// the root module. The tree therefore reflects execution honestly: pass marks
// every discovered test green; a failing run marks the module item red with
// the summary and leaves per-test items unset (per-test results arrive with
// jog test --json, JOG-002.21).

const fs = require("fs");
const path = require("path");

// tests.js is loaded by verify-features.js under plain node, so require
// vscode lazily (null there).
let vscode = null;
try {
  vscode = require("vscode");
} catch (_err) {
  // running headless (verify-features.js)
}

const SKIP_DIRS = new Set(["out"]);

// Host platform word matching the compiler's isForeignPlatformSource.
function hostPlatform() {
  switch (process.platform) {
    case "win32":
      return "windows";
    case "darwin":
      return "macos";
    default:
      return "linux";
  }
}

function isForeignPlatform(basename) {
  const host = hostPlatform();
  const plats = ["windows", "linux", "macos", "wasm", "posix"];
  for (const plat of plats) {
    const isPlat = basename.endsWith("." + plat + ".jog");
    const isPlatTest = basename.endsWith("." + plat + ".test.jog");
    if (!isPlat && !isPlatTest) continue;
    if (plat === "posix") {
      return !(host === "linux" || host === "macos");
    }
    return !(plat === host);
  }
  return false;
}

// Walk a directory source exactly like the compiler (mod.zig walkJogSources):
// skip hidden names, `out/`, and nested modules (subdirs with their own jog.mod).
function collectSourceTree(absDir, testPaths, nonTestFiles) {
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch (_err) {
    return;
  }
  for (const entry of entries) {
    if (entry.name.length === 0 || entry.name.startsWith(".")) continue;
    if (entry.name === "out") continue;
    const childPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      if (fs.existsSync(path.join(childPath, "jog.mod"))) continue; // nested module
      collectSourceTree(childPath, testPaths, nonTestFiles);
    } else if (entry.isFile() && entry.name.endsWith(".jog")) {
      if (isForeignPlatform(entry.name)) continue;
      if (entry.name.endsWith(".test.jog")) {
        testPaths.add(childPath);
      } else {
        nonTestFiles.add(childPath);
      }
    }
  }
}

// Mirror the compiler's manifest expansion: `root`/`source` entries from
// jog.mod, defaulting to `<module>.jog` when neither is present.
function sourceEntries(root) {
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, "jog.mod"), "utf8");
  } catch (_err) {
    return [];
  }
  const entries = [];
  let moduleName = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(root|source)\s+(\S+)/);
    if (m) {
      entries.push({ abs: path.resolve(root, m[2]) });
      continue;
    }
    const mm = line.match(/^\s*module\s+(\S+)/);
    if (mm) moduleName = mm[1];
  }
  if (entries.length === 0 && moduleName) {
    entries.push({ abs: path.join(root, moduleName + ".jog") });
  }
  return entries;
}

// Recursively discover @test functions under a module root, mirroring what
// `jog test` actually runs (mod.zig resolveSourcePathsOpts + companions).
function discoverTests(root) {
  const testPaths = new Set();
  const nonTestFiles = new Set();
  for (const entry of sourceEntries(root)) {
    let st;
    try {
      st = fs.statSync(entry.abs);
    } catch (_err) {
      continue;
    }
    if (st.isDirectory()) {
      collectSourceTree(entry.abs, testPaths, nonTestFiles);
    } else if (st.isFile() && entry.abs.endsWith(".jog")) {
      if (entry.abs.endsWith(".test.jog")) {
        testPaths.add(entry.abs);
      } else {
        nonTestFiles.add(entry.abs);
      }
    }
  }
  // Same-folder `*.test.jog` companions of every loaded non-test file
  // (mod.zig appendCompanionTestFiles), OS-filtered.
  for (const filePath of nonTestFiles) {
    const dir = path.dirname(filePath);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (_err) {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".test.jog")) continue;
      if (isForeignPlatform(name)) continue;
      testPaths.add(path.join(dir, name));
    }
  }
  const tests = [];
  for (const file of testPaths) {
    for (const t of parseTestFile(file)) tests.push(t);
  }
  return tests;
}

const TEST_FLAG_RE = /^\s*@test\b/;
const TEST_DESC_RE = /\(\s*"([^"]*)"\s*\)/;
const FN_ON_ATTR_LINE_RE = /(?:^|\s)fn\s+([A-Za-z_][A-Za-z0-9_]*)/;
const FN_LINE_RE = /^\s*(?:private\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/;

// Scan a single *.test.jog for @test functions.
function parseTestFile(file) {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!TEST_FLAG_RE.test(lines[i])) continue;
    const descMatch = lines[i].match(TEST_DESC_RE);
    let fnMatch = lines[i].match(FN_ON_ATTR_LINE_RE);
    let fnLine = i;
    if (!fnMatch) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === "") j += 1;
      if (j < lines.length) {
        fnMatch = lines[j].match(FN_LINE_RE);
        fnLine = j;
      }
    }
    if (fnMatch) {
      out.push({
        file,
        name: fnMatch[1],
        label: descMatch ? descMatch[1] : fnMatch[1],
        line: fnLine,
      });
    }
  }
  return out;
}

// "<ran> tests, <N> passed" | "<ran> tests, <N> failed" from jog test stderr.
function parseTestSummary(stderr) {
  const m = String(stderr).match(/(\d+) tests, (\d+) (passed|failed)/);
  if (!m) return null;
  return { ran: Number(m[1]), count: Number(m[2]), kind: m[3] };
}

function registerTestController(context, toolchain, output) {
  if (!vscode) {
    throw new Error("tests.js: registerTestController requires the vscode module");
  }
  const controller = vscode.tests.createTestController("jog", "Jog Tests");
  context.subscriptions.push(controller);

  // id -> item for result attribution.
  const itemIndex = new Map();
  const testIdsByRoot = new Map();

  function refresh() {
    controller.items.replace([]);
    itemIndex.clear();
    testIdsByRoot.clear();
    const roots = new Set();
    for (const folder of vscode.workspace.workspaceFolders || []) {
      const root = toolchain.moduleRootOf(folder.uri.fsPath);
      if (root) roots.add(root);
    }
    for (const root of roots) {
      const modName = toolchain.moduleName(root) || "module";
      const modItem = controller.createTestItem("jog:" + root, modName, vscode.Uri.file(root));
      modItem.range = new vscode.Range(0, 0, 0, 1);
      const testIds = [];
      const byFile = new Map();
      for (const t of discoverTests(root)) {
        if (!byFile.has(t.file)) byFile.set(t.file, []);
        byFile.get(t.file).push(t);
      }
      for (const [file, tests] of byFile) {
        const fileItem = controller.createTestItem(
          "jog:" + root + ":" + file,
          path.basename(file),
          vscode.Uri.file(file)
        );
        fileItem.range = new vscode.Range(0, 0, 0, 1);
        for (const t of tests) {
          const id = "jog:" + root + ":" + file + ":" + t.name;
          const item = controller.createTestItem(id, t.label, vscode.Uri.file(file));
          item.range = new vscode.Range(t.line, 0, t.line, Math.max(1, t.name.length));
          itemIndex.set(id, item);
          testIds.push(id);
          fileItem.children.add(item);
        }
        modItem.children.add(fileItem);
      }
      testIdsByRoot.set(root, testIds);
      controller.items.add(modItem);
    }
  }

  controller.refreshHandler = () => refresh();

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.test.jog");
  watcher.onDidCreate(() => refresh());
  watcher.onDidChange(() => refresh());
  watcher.onDidDelete(() => refresh());
  context.subscriptions.push(watcher);

  function runHandler(request) {
    const run = controller.createTestRun(request);
    const roots = new Set();
    if (request.include && request.include.length > 0) {
      for (const item of request.include) {
        // Recover the module root from the item id: "jog:<root>:<file>:<name>"
        const sep = item.id.indexOf(":", 4);
        if (sep > 0) roots.add(item.id.slice(4, sep));
      }
    } else {
      for (const root of testIdsByRoot.keys()) roots.add(root);
    }
    (async () => {
      for (const root of roots) {
        if (request.token.isCancellationRequested) break;
        await runForRoot(run, root);
      }
      run.end();
    })();
  }

  async function runForRoot(run, root) {
    const activeFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
    const folder = activeFolder ? activeFolder.uri.fsPath : root;
    const jog = vscode.workspace.getConfiguration("jog").get("compilerPath") || "";
    const jogBuildConfig = vscode.workspace.getConfiguration("jog").get("jogBuildPath") || "";
    const jogBin = toolchain.resolveJogBin(jog, process.env.JOG);
    if (!jogBin) {
      const item = itemIndex.get("jog:" + root);
      if (item) run.failed(item, new vscode.TestMessage("Jog: jog compiler not found. Set jog.compilerPath or the JOG environment variable."));
      return;
    }
    const jogBuild = toolchain.resolveJogBuild(jogBuildConfig, root);
    const flags = await toolchain.fetchModuleFlags(jogBin, jogBuild, root, true);
    output.appendLine("jog test " + root);
    const res = await toolchain.runCapture(jogBin, ["test", ...flags, root], folder);
    const outText = (res.stdout || "") + (res.stderr || "");
    if (outText) run.appendOutput(outText, undefined, vscode.Uri.file(root));
    const summary = parseTestSummary(res.stderr);
    const testIds = testIdsByRoot.get(root) || [];
    if (res.code === 0) {
      for (const id of testIds) {
        const item = itemIndex.get(id);
        if (item) run.passed(item);
      }
    } else {
      const item = itemIndex.get("jog:" + root);
      const message = summary
        ? summary.ran + " tests, " + summary.count + " " + summary.kind + " (exit " + res.code + ")"
        : "jog test exited with status " + res.code;
      if (item) run.failed(item, new vscode.TestMessage(message));
    }
  }

  controller.createRunProfile("Run", vscode.TestRunProfileKind.Run, runHandler, true);

  refresh();
  return controller;
}

module.exports = {
  parseTestFile,
  discoverTests,
  parseTestSummary,
  registerTestController,
};