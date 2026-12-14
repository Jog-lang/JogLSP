"use strict";

// Jog task provider: jog:build, jog:check, jog:test per workspace-folder
// module root. Module flags come from `jog-build deps --flags` (fallback
// `jog deps --flags`) exactly like the LSP server's diagnostics pipeline.
// No problem matcher: build/check errors carry no file:line on v2 and LSP
// diagnostics already track the open file.

const vscode = require("vscode");

function makeTask(folder, command, commandLine, group) {
  const name = "Jog: " + command;
  const definition = { type: "jog", command };
  const execution = new vscode.ShellExecution(commandLine, { cwd: folder.uri.fsPath });
  const task = new vscode.Task(definition, folder, name, "jog", execution);
  task.group = group;
  task.problemMatchers = [];
  return task;
}

function registerTaskProvider(context, toolchain, output) {
  const provider = {
    async provideTasks() {
      const tasks = [];
      const workspaceFolders = vscode.workspace.workspaceFolders || [];
      const jog = vscode.workspace.getConfiguration("jog").get("compilerPath") || "";
      const jogBuildConfig = vscode.workspace.getConfiguration("jog").get("jogBuildPath") || "";
      const jogBin = toolchain.resolveJogBin(jog, process.env.JOG);
      if (!jogBin) {
        output.appendLine("Jog tasks: no jog compiler found (jog.compilerPath / JOG).");
        return tasks;
      }
      for (const folder of workspaceFolders) {
        const root = toolchain.moduleRootOf(folder.uri.fsPath);
        if (!root) continue;
        const jogBuild = toolchain.resolveJogBuild(jogBuildConfig, root);
        const flags = await toolchain.fetchModuleFlags(jogBin, jogBuild, root, false);
        const testFlags = await toolchain.fetchModuleFlags(jogBin, jogBuild, root, true);

        const buildLine = toolchain.buildCommandLine(
          jogBin,
          ["build", "-o", toolchain.exePath(root)],
          flags
        );
        tasks.push(makeTask(folder, "build", buildLine, vscode.TaskGroup.Build));

        const checkLine = toolchain.buildCommandLine(jogBin, ["check", "--diag=json"], flags);
        tasks.push(makeTask(folder, "check", checkLine, vscode.TaskGroup.Build));

        const testLine = toolchain.buildCommandLine(jogBin, ["test"], testFlags);
        tasks.push(makeTask(folder, "test", testLine, vscode.TaskGroup.Test));
      }
      return tasks;
    },
    resolveTask(task) {
      // User-configured "jog" tasks in tasks.json: rebuild the shell execution.
      if (task.definition && task.definition.type === "jog") {
        const folder = typeof task.scope === "object" && task.scope !== null ? task.scope : undefined;
        const root = folder
          ? toolchain.moduleRootOf(folder.uri.fsPath)
          : (vscode.workspace.workspaceFolders || []).length > 0
            ? toolchain.moduleRootOf(vscode.workspace.workspaceFolders[0].uri.fsPath)
            : null;
        if (root) {
          const jog = vscode.workspace.getConfiguration("jog").get("compilerPath") || "";
          const jogBin = toolchain.resolveJogBin(jog, process.env.JOG);
          if (jogBin) {
            const command = task.definition.command || "check";
            const args =
              command === "build"
                ? ["build", "-o", toolchain.exePath(root)]
                : command === "test"
                  ? ["test"]
                  : ["check", "--diag=json"];
            const line = toolchain.buildCommandLine(jogBin, args, []);
            task.execution = new vscode.ShellExecution(line, { cwd: root });
          }
        }
      }
      return task;
    },
  };
  context.subscriptions.push(vscode.tasks.registerTaskProvider("jog", provider));
  return provider;
}

module.exports = { registerTaskProvider };