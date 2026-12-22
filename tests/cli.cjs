const { spawnSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const assert = require("node:assert/strict");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ink-cli-"));
function run(args, ok = true) {
  const r = spawnSync(
    process.execPath,
    ["dist/ink-relay-server.cjs", root, ...args],
    { encoding: "utf8" },
  );
  assert.equal(r.status, ok ? 0 : 1);
  return r.stdout.trim();
}
try {
  run(["issue"], false);
  run(["issue", "../bad"], false);
  const value = run(["issue", "MacA"]);
  assert.match(value, /^[a-f0-9]{64}$/);
  run(["issue", "MacA"], false);
  assert(!run(["list"]).includes(value));
  assert.match(run(["list"]), /revoked: false/);
  run(["revoke", "MacA"]);
  assert.match(run(["list"]), /revoked: true/);
  console.log(
    "CLI: missing/invalid/duplicate rejected; issue, list, revoke passed",
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
