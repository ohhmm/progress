import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function run(args: string[] = [], overrides: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "progress-pr-"));
  try {
    mkdirSync(join(root, "bin"));
    copyFileSync(new URL("../pr.sh", import.meta.url), join(root, "pr.sh"));
    const git = join(root, "bin/git");
    writeFileSync(git, `#!/bin/bash
printf 'git %s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  'symbolic-ref --quiet --short HEAD')
    if [[ $DETACHED == 1 ]]; then exit 1; fi
    printf '%s\\n' "$BRANCH" ;;
  'status --porcelain') printf '%s' "$DIRTY" ;;
  'rev-list --count origin/main..HEAD') printf '%s\\n' "$COUNT" ;;
  'log -1 --format=%s') printf 'Polish board controls\\n' ;;
  'log -1 --format=%b') printf 'Describe tested changes.\\n' ;;
  'rev-parse HEAD') printf 'abc123\\n' ;;
  'push -u origin '* ) exit "$PUSH_STATUS" ;;
esac
`);
    const gh = join(root, "gh.sh");
    writeFileSync(gh, `#!/bin/bash
printf 'gh %s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  'auth status') exit "$AUTH_STATUS" ;;
  'pr list '*) printf '%s' "$EXISTING_PR" ;;
  'pr view '*'.author.login') printf '%s\\n' "$OWNER" ;;
  'api user --jq .login') printf 'current-user\\n' ;;
  'pr create '*) printf 'https://example.invalid/pr/1\\n' ;;
  'pr view '*'.headRefOid') printf '%s\\n' "$REMOTE_SHA" ;;
  'pr checks '*) exit "$CHECK_STATUS" ;;
esac
`);
    chmodSync(git, 0o755);
    chmodSync(gh, 0o755);
    const log = join(root, "calls");
    writeFileSync(log, "");
    const result = spawnSync("/bin/bash", [join(root, "pr.sh"), ...args], {
      cwd: tmpdir(), encoding: "utf8",
      env: {
        ...process.env, PATH: join(root, "bin") + ":/usr/bin:/bin", CALL_LOG: log,
        DETACHED: "0", BRANCH: "polish-board", DIRTY: "", COUNT: "1", AUTH_STATUS: "0",
        PUSH_STATUS: "0", EXISTING_PR: "", OWNER: "current-user", REMOTE_SHA: "abc123", CHECK_STATUS: "0",
        ...overrides
      }
    });
    return { ...result, calls: readFileSync(log, "utf8") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("help and invalid arguments never access Git or GitHub", () => {
  assert.equal(run(["--help"]).status, 0);
  const invalid = run(["--unknown"]);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.calls, "");
});

test("dirty, detached, main, and multi-commit branches never push", () => {
  for (const state of [{ DIRTY: " M app.js" }, { DETACHED: "1" }, { BRANCH: "main" }, { COUNT: "2" }]) {
    const result = run([], state);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /git push|gh pr create/);
  }
});

test("authentication and push failures stop before PR creation", () => {
  for (const state of [{ AUTH_STATUS: "1" }, { PUSH_STATUS: "1" }]) {
    const result = run([], state);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /gh pr create/);
  }
});

test("new PRs synchronize before pushing, include attribution, and watch checks", () => {
  const result = run(["--draft"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.calls, /git pull --rebase --autostash origin HEAD\ngit rebase origin\/main/);
  assert.match(result.calls, /git push -u origin polish-board/);
  assert.match(result.calls, /gh pr create --base main --head polish-board --title Polish board controls/);
  assert.match(result.calls, /Generated with \[Claude Code\]/);
  assert.match(result.calls, /--draft/);
  assert.match(result.calls, /gh pr checks .* --watch --fail-fast/);
});

test("existing PRs are reused only for the current author", () => {
  const result = run([], { EXISTING_PR: "https://example.invalid/pr/1" });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.calls, /gh pr create/);
  const other = run([], { EXISTING_PR: "https://example.invalid/pr/1", OWNER: "someone-else" });
  assert.notEqual(other.status, 0);
  assert.doesNotMatch(other.calls, /git pull|git rebase|git push/);
});

test("failed checks and mismatched revisions are never reported as verified", () => {
  for (const state of [{ CHECK_STATUS: "1" }, { REMOTE_SHA: "different" }]) {
    const result = run([], state);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /Verified one commit/);
  }
});
