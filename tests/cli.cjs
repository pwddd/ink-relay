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

const mirror = fs.mkdtempSync(path.join(os.tmpdir(), "ink-restore-"));
try {
  const { randomUUID, createHash } = require("node:crypto");
  const source = path.join(mirror, "source");
  const target = path.join(mirror, "output");
  fs.mkdirSync(source);
  const hash = createHash("sha256").update("from archive").digest("hex");
  const entry = { path: "notes/test.md", hash, time: 1 };
  const index = { id: randomUUID(), versions: [entry] };
  const save = () => fs.writeFileSync(path.join(source, "index.json"), JSON.stringify(index));
  const recover = (out) => spawnSync(process.execPath, ["dist/ink-relay-restore.cjs", source, out], {
    env: { ...process.env, INK_RELAY_KEY: "" },
  }).status;
  fs.writeFileSync(path.join(source, hash), "from archive");
  save();
  assert.equal(recover(target), 0);
  assert.equal(recover(target), 1);
  fs.writeFileSync(path.join(source, hash), "broken");
  assert.equal(recover(target + "-corrupt"), 1);
  entry.path = "../outside.md";
  save();
  assert.equal(recover(target + "-traversal"), 1);
  assert.equal(fs.existsSync(path.join(mirror, "outside.md")), false);
  assert.equal(fs.readFileSync(path.join(target, "notes/test.md"), "utf8"), "from archive");
  console.log("Offline restore CLI verified");
} finally {
  fs.rmSync(mirror, { recursive: true, force: true });
}
