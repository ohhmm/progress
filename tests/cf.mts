import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

function run(args: string[], options: { installed?: boolean; nvm?: boolean; missingRuntime?: boolean; installStatus?: number; cliStatus?: number; offPath?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "progress-cf-"));
  try {
    const bin = join(root, "bin");
    const runtime = options.nvm ? join(root, "runtime") : bin;
    const prefix = join(root, "global");
    const log = join(root, "calls");
    for (const directory of [bin, runtime, join(prefix, "bin"), join(root, "nvm")]) mkdirSync(directory, { recursive: true });
    writeFileSync(log, "");
    function executable(path: string, content: string) {
      writeFileSync(path, "#!/bin/bash\n" + content);
      chmodSync(path, 0o755);
    }
    const cli = 'printf \'cf:%s\\n\' "$@"; exit "${CLI_STATUS:-0}"\n';
    executable(join(root, "cf-template"), cli);
    if (!options.missingRuntime) {
      executable(join(runtime, "node"), "exit 0\n");
      executable(join(runtime, "npm"), `printf '%s\\n' "$*" >> "$CF_TEST_LOG"
if [[ $1 == install ]]; then
    if [[ $INSTALL_STATUS != 0 ]]; then exit "$INSTALL_STATUS"; fi
    /bin/cp "$CF_TEST_TEMPLATE" "$CF_TEST_BINARY"
    echo 'installer output'
else
    printf '%s\\n' "$CF_TEST_PREFIX"
fi
`);
    }
    if (options.installed) executable(join(runtime, "cf"), cli);
    if (options.nvm) {
      writeFileSync(join(root, "nvm/nvm.sh"), 'nvm() { export PATH="$CF_TEST_RUNTIME:$PATH"; }\n');
    }
    const result = spawnSync(process.env.CF_TEST_SHELL || "/bin/sh", [fileURLToPath(new URL("../cf.sh", import.meta.url)), ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env, PATH: bin, HOME: root, NVM_DIR: join(root, "nvm"),
        CF_TEST_RUNTIME: runtime, CF_TEST_LOG: log, CF_TEST_PREFIX: prefix, CF_TEST_TEMPLATE: join(root, "cf-template"),
        CF_TEST_BINARY: options.offPath ? join(prefix, "bin/cf") : join(runtime, "cf"),
        INSTALL_STATUS: String(options.installStatus ?? 0), CLI_STATUS: String(options.cliStatus ?? 0)
      }
    });
    return { ...result, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("installed cf receives arguments unchanged and preserves its exit status", () => {
  const result = run(["cli", "search", "create D1 database", "$literal"], { installed: true, cliStatus: 7 });
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stdout, "cf:cli\ncf:search\ncf:create D1 database\ncf:$literal\n");
  assert.deepEqual(result.calls, []);
});

test("missing cf is installed globally with installer output on stderr", () => {
  const result = run(["--version"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "cf:--version\n");
  assert.match(result.stderr, /installer output/);
  assert.deepEqual(result.calls, ["install --global cf"]);
});

test("default nvm runtime is loaded before checking for cf", () => {
  const result = run(["auth", "login"], { nvm: true, installed: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "cf:auth\ncf:login\n");
  assert.deepEqual(result.calls, []);
});

test("global install works when npm's bin directory is outside PATH", () => {
  const result = run(["--help"], { offPath: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "cf:--help\n");
  assert.deepEqual(result.calls, ["install --global cf", "prefix --global"]);
});

test("failed installation stops without invoking cf", () => {
  const result = run(["auth", "login"], { installStatus: 9 });
  assert.equal(result.status, 9);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.calls, ["install --global cf"]);
});

test("missing runtime reports the prerequisite without attempting installation", () => {
  const result = run([], { missingRuntime: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Node.js.*npm/);
  assert.deepEqual(result.calls, []);
});

test("no arguments are forwarded without implicitly authenticating", () => {
  const result = run([], { installed: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "cf:\n");
  assert.deepEqual(result.calls, []);
});
