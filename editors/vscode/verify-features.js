"use strict";

// Headless verification for the Tier 1 feature modules (toolchain, tests).
// No VS Code API. Run: node verify-features.js (needs no server/jog binary).

const assert = require("assert");
const path = require("path");
const tests = require("./tests");
const toolchain = require("./toolchain");

const FIXTURE = path.join(__dirname, "testdata", "features", "mymod");

function verifyDiscovery() {
  const found = tests.discoverTests(FIXTURE);
  // sample.test.jog: alpha + beta(desc); nested/deep.test.jog: gamma.
  assert.strictEqual(
    found.length,
    3,
    "expected 3 tests in fixture, found " + found.length + ": " + JSON.stringify(found)
  );

  const alpha = found.find((t) => t.name === "alpha");
  assert.ok(alpha, "alpha not found");
  assert.strictEqual(alpha.label, "alpha");

  const beta = found.find((t) => t.name === "beta");
  assert.ok(beta, "beta not found");
  assert.strictEqual(beta.label, "beta does something");

  const gamma = found.find((t) => t.name === "gamma");
  assert.ok(gamma, "gamma not found");
  assert.ok(gamma.file.endsWith(path.join("util", "deep.test.jog")), "gamma file wrong: " + gamma.file);

  // lines are 0-based; alpha/gamma are just above a body line.
  assert.ok(alpha.line >= 0);
  // Ensure plain.jog produced nothing: every discovered file ends in .test.jog.
  for (const t of found) {
    assert.ok(t.file.endsWith(".test.jog"), "non-test file discovered: " + t.file);
  }
}

function verifySummary() {
  assert.deepStrictEqual(tests.parseTestSummary("3 tests, 3 passed\n"), {
    ran: 3,
    count: 3,
    kind: "passed",
  });
  assert.deepStrictEqual(tests.parseTestSummary("3 tests, 1 failed\n"), {
    ran: 3,
    count: 1,
    kind: "failed",
  });
  assert.strictEqual(tests.parseTestSummary("error: test exited with status 1"), null);
  assert.strictEqual(tests.parseTestSummary(""), null);
}

function verifyToolchain() {
  const root = toolchain.moduleRootOf(path.join(FIXTURE, "util", "deep.test.jog"));
  assert.strictEqual(root, FIXTURE, "moduleRootOf should walk up to mymod, got " + root);
  assert.strictEqual(toolchain.moduleName(FIXTURE), "mymod");
  assert.strictEqual(toolchain.moduleRootOf("/nonexistent/file.jog"), null);

  // buildCommandLine quotes paths and flags, keeps them as separate argv items.
  const line = toolchain.buildCommandLine("/opt/My Jog/jog", ["build", "-o", "out/mymod"], ["--module=std=/x y"]);
  assert.ok(line.includes('"/opt/My Jog/jog"'), "jog path not quoted: " + line);
  assert.ok(line.includes('"--module=std=/x y"'), "flag not quoted: " + line);

  // exePath is out/<module> with no .exe on non-Windows.
  if (process.platform !== "win32") {
    assert.strictEqual(toolchain.exePath(FIXTURE), path.join(FIXTURE, "out", "mymod"));
  }
}

verifyDiscovery();
verifySummary();
verifyToolchain();
console.log("verify-features: OK (" + tests.discoverTests(FIXTURE).length + " tests discovered, summary+toolchain pass)");