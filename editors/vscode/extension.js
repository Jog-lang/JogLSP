"use strict";

const path = require("path");
const vscode = require("vscode");
const {
  resolveServerExecutable,
  resolveCompilerExecutable,
} = require("./paths");
const toolchain = require("./toolchain");
const { registerTaskProvider } = require("./tasks");
const { registerTestController } = require("./tests");

let client = null;
let output = null;

function serverExecutable(context) {
  const configured = vscode.workspace.getConfiguration("jog").get("serverPath");
  return resolveServerExecutable(context.extensionPath, configured);
}

function compilerExecutable() {
  const inspected = vscode.workspace.getConfiguration("jog").inspect("compilerPath");
  const explicit = inspected
    ? (inspected.workspaceFolderValue || inspected.workspaceValue || inspected.globalValue || "")
    : "";
  return resolveCompilerExecutable(explicit, process.env.JOG);
}

function jogBuildConfig() {
  return vscode.workspace.getConfiguration("jog").get("jogBuildPath") || "";
}

// Module root for the active editor, else the first workspace folder that is
// inside a jog.mod tree, else null.
function moduleRootFor(uri) {
  if (uri) {
    const root = toolchain.moduleRootOf(uri.fsPath);
    if (root) return root;
  }
  for (const folder of vscode.workspace.workspaceFolders || []) {
    const root = toolchain.moduleRootOf(folder.uri.fsPath);
    if (root) return root;
  }
  return null;
}

function activeUri() {
  const editor = vscode.window.activeTextEditor;
  return editor ? editor.document.uri : null;
}

async function runJog(command, root, extraArgs, moduleFlagsIncludeTest) {
  const jog = compilerExecutable();
  if (!jog) {
    vscode.window.showErrorMessage("Jog: jog not found. Set jog.compilerPath or the JOG environment variable.");
    return null;
  }
  const jogBuild = toolchain.resolveJogBuild(jogBuildConfig(), root);
  const flags = await toolchain.fetchModuleFlags(jog, jogBuild, root, moduleFlagsIncludeTest);
  const args = [command].concat(extraArgs, flags, [root]);
  output.appendLine("$ " + toolchain.buildCommandLine(jog, args, []));
  const res = await toolchain.runCapture(jog, args, root);
  if (res.stdout) output.append(res.stdout);
  if (res.stderr) output.append(res.stderr);
  if (res.code !== 0) {
    output.appendLine("jog " + command + " exited with status " + res.code);
  }
  return res;
}

function activate(context) {
  let LanguageClient;
  try {
    LanguageClient = require("vscode-languageclient/node").LanguageClient;
  } catch (err) {
    vscode.window.showErrorMessage("Jog: the language client is missing. Run npm install in editors/vscode and reinstall the extension.");
    return;
  }

  const server = serverExecutable(context);
  const jog = compilerExecutable();
  output = vscode.window.createOutputChannel("Jog");
  context.subscriptions.push(output);

  if (!server) {
    vscode.window.showErrorMessage("Jog: language server not found. Build server/zig-out/bin/server (or set jog.serverPath).");
    return;
  }
  if (!jog) {
    vscode.window.showErrorMessage("Jog: jog not found. Set jog.compilerPath or the JOG environment variable.");
    return;
  }

  output.appendLine("server: " + server);
  output.appendLine("compiler: " + jog);

  // In-process analyze uses argv[0] (the server) for locate_roots, not the
  // jog binary. Forward JOG_ROOT so std/core/runtime resolve like the CLI.
  const jogRoot =
    vscode.workspace.getConfiguration("jog").get("root") ||
    process.env.JOG_ROOT ||
    "";
  if (jogRoot) {
    output.appendLine("JOG_ROOT: " + jogRoot);
  }
  const serverEnv = Object.assign({}, process.env, { JOG: jog });
  if (jogRoot) {
    serverEnv.JOG_ROOT = jogRoot;
  }

  const serverOptions = {
    command: server,
    args: [jog],
    options: { env: serverEnv },
  };
  const clientOptions = {
    documentSelector: [{ scheme: "file", language: "jog" }],
    outputChannel: output,
  };
  client = new LanguageClient("jog", "Jog", serverOptions, clientOptions);
  client.start().catch(function (err) {
    output.appendLine(String(err));
    vscode.window.showErrorMessage("Jog: the language server failed to start. See the Jog output channel.");
  });
  context.subscriptions.push({
    dispose: function () {
      if (client) {
        return client.stop();
      }
      return undefined;
    },
  });

  // Commands
  context.subscriptions.push(
    vscode.commands.registerCommand("jog.check", async function () {
      const root = moduleRootFor(activeUri());
      if (!root) {
        vscode.window.showWarningMessage("Jog: no jog.mod found for this file.");
        return;
      }
      await runJog("check", root, ["--diag=json"], false);
    }),
    vscode.commands.registerCommand("jog.build", async function () {
      const root = moduleRootFor(activeUri());
      if (!root) {
        vscode.window.showWarningMessage("Jog: no jog.mod found for this file.");
        return;
      }
      const exe = toolchain.exePath(root);
      await runJog("build", root, ["-o", exe], false);
    }),
    vscode.commands.registerCommand("jog.buildAndRun", async function () {
      const root = moduleRootFor(activeUri());
      if (!root) {
        vscode.window.showWarningMessage("Jog: no jog.mod found for this file.");
        return;
      }
      const exe = toolchain.exePath(root);
      const res = await runJog("build", root, ["-o", exe], false);
      if (res && res.code === 0) {
        const terminal = vscode.window.createTerminal("Jog: Run");
        terminal.sendText('"' + exe + '"');
        terminal.show();
      }
    }),
    vscode.commands.registerCommand("jog.test", async function () {
      await vscode.commands.executeCommand("testing.runAll");
    }),
    vscode.commands.registerCommand("jog.restartServer", async function () {
      if (!client) {
        vscode.window.showWarningMessage("Jog: no language server is running.");
        return;
      }
      await client.stop();
      await client.start();
      output.appendLine("language server restarted");
    }),
    vscode.commands.registerCommand("jog.showOutput", function () {
      output.show();
    })
  );

  // Task provider
  registerTaskProvider(context, toolchain, output);

  // Test controller (in the module root of the first workspace folder)
  registerTestController(context, toolchain, output);

  // Status bar
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.text = "$(beaker) Jog";
  statusBar.tooltip = "Jog";
  statusBar.command = "jog.showOutput";
  statusBar.show();
  context.subscriptions.push(statusBar);
}

function deactivate() {
  if (!client) {
    return undefined;
  }
  return client.stop();
}

module.exports = { activate, deactivate };