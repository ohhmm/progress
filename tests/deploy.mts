import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function run(args: string[], failTests = false, dependencies = true) {
  const root = mkdtempSync(join(tmpdir(), "progress-deploy-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    copyFileSync(new URL("../deploy.sh", import.meta.url), join(root, "deploy.sh"));
    writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(bin, "npm"), `#!/bin/sh
printf '%s|%s\\n' "$PWD" "$*" >> "$DEPLOY_LOG"
if [ "$*" = 'run test:status' ] && [ "$FAIL_TESTS" = 1 ]; then
    exit 7
fi
`);
    chmodSync(join(bin, "node"), 0o755);
    chmodSync(join(bin, "npm"), 0o755);
    if (dependencies) {
      mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
      writeFileSync(join(root, "node_modules/.bin/wrangler"), "");
      chmodSync(join(root, "node_modules/.bin/wrangler"), 0o755);
    }
    const log = join(root, "calls");
    writeFileSync(log, "");
    const result = spawnSync("/bin/bash", [join(root, "deploy.sh"), ...args], {
      cwd: tmpdir(), encoding: "utf8",
      env: { ...process.env, PATH: bin + ":/usr/bin:/bin", DEPLOY_LOG: log, FAIL_TESTS: failTests ? "1" : "0" }
    });
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    for (const call of calls) assert.ok(call.startsWith(root + "|"), "Commands run in the project directory");
    return { ...result, calls: calls.map(call => call.slice(root.length + 1)) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("deploy defaults to staging and runs checks first", () => {
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, ["run test:status", "run deploy -- --name taskflow-staging"]);
});

test("explicit production and dry-run preserve the target", () => {
  for (const target of ["staging", "production"]) {
    const result = run([target, "--dry-run"]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls, ["run test:status", "run deploy -- --name " + (target === "staging" ? "taskflow-staging" : "taskflow") + " --dry-run"]);
  }
  assert.equal(run(["--dry-run"]).calls.at(-1), "run deploy -- --name taskflow-staging --dry-run");
});

test("help and invalid arguments never deploy", () => {
  assert.equal(run(["--help"]).status, 0);
  for (const args of [["prod"], ["--name", "other-worker"], ["staging", "--dry-run", "extra"]]) {
    const result = run(args);
    assert.equal(result.status, 2);
    assert.deepEqual(result.calls, []);
  }
});

test("failed checks stop deployment", () => {
  const result = run([], true);
  assert.equal(result.status, 7);
  assert.deepEqual(result.calls, ["run test:status"]);
});

test("missing deployment dependencies are installed from the lockfile", () => {
  const result = run(["--dry-run"], false, false);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, ["ci", "run test:status", "run deploy -- --name taskflow-staging --dry-run"]);
});
