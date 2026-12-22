import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import * as Y from "yjs";
import { encode, decode, notePath, type Exchange } from "./shared";
import { hash } from "./dav";

type Device = { name: string; digest: string; revoked: boolean };
const safeId = (id: string) =>
  typeof id === "string" && /^[a-zA-Z0-9_-]{1,48}$/.test(id);
function save(path: string, value: unknown) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  renameSync(tmp, path);
}
const load = (path: string) => JSON.parse(readFileSync(path, "utf8"));
export class Hub {
  private peers = new Map<
    string,
    { device: string; cursor: string; at: number; room: string }
  >();
  constructor(private root: string) {
    for (const d of ["devices", "rooms", "notes", "seen"])
      mkdirSync(join(root, d), { mode: 0o700, recursive: true });
  }
  private device(name: string) {
    if (!safeId(name)) throw Error("设备名只允许英文数字、短横线和下划线");
    return join(this.root, "devices", name + ".json");
  }
  issue(name: string) {
    const token = randomBytes(32).toString("hex");
    writeFileSync(
      this.device(name),
      JSON.stringify({ name, digest: hash(token), revoked: false }),
      { flag: "wx", mode: 0o600, flush: true },
    );
    return token;
  }
  revoke(name: string) {
    const path = this.device(name);
    save(path, { ...load(path), revoked: true, digest: "" });
  }
  list() {
    return readdirSync(join(this.root, "devices"))
      .filter((x) => x.endsWith(".json"))
      .map((file) => {
        const { name, revoked } = load(join(this.root, "devices", file));
        const path = join(this.root, "seen", file);
        return {
          name,
          revoked,
          lastSeen: existsSync(path) ? statSync(path).mtimeMs : null,
        };
      });
  }
  private auth(token: string) {
    if (!/^Bearer [a-f0-9]{64}$/.test(token)) return;
    const digest = hash(token.slice(7));
    for (const f of readdirSync(join(this.root, "devices")).filter((f) =>
      f.endsWith(".json"),
    )) {
      const d: Device = load(join(this.root, "devices", f));
      if (!d.revoked && d.digest === digest && safeId(d.name)) {
        const seen = join(this.root, "seen", f);
        if (!existsSync(seen) || Date.now() - statSync(seen).mtimeMs > 30000)
          save(seen, {});
        return d.name;
      }
    }
  }
  private exchange(room: string, b: Exchange, device: string) {
    const path = join(this.root, "rooms", hash(room) + ".json");
    const doc = new Y.Doc(),
      text = doc.getText("body");
    try {
      if (existsSync(path)) Y.applyUpdate(doc, decode(load(path)));
      else {
        if (typeof b.seed !== "string" || b.seed.length > 200000)
          throw Error("room");
        text.insert(0, b.seed);
        save(path, encode(Y.encodeStateAsUpdate(doc)));
      }
      if (typeof b.update === "string" && b.update !== "AAA=") {
        Y.applyUpdate(doc, decode(b.update));
        const next = Y.encodeStateAsUpdate(doc);
        if (next.length > 1500000 || text.length > 200000) throw Error("quota");
        save(path, encode(next));
      }
      const now = Date.now();
      for (const [id, p] of this.peers)
        if (now - p.at > 6000) this.peers.delete(id);
      if (
        b.cursor &&
        b.cursor.length < 512 &&
        /^[0-9a-f-]{36}$/.test(b.session)
      ) {
        Y.decodeRelativePosition(decode(b.cursor));
        this.peers.set(b.session, { room, device, cursor: b.cursor, at: now });
      }
      return {
        update: encode(
          Y.encodeStateAsUpdate(doc, b.vector ? decode(b.vector) : undefined),
        ),
        vector: encode(Y.encodeStateVector(doc)),
        peers: [...this.peers]
          .filter(([id, p]) => id !== b.session && p.room === room)
          .map(([, p]) => ({ device: p.device, cursor: p.cursor })),
      };
    } finally {
      doc.destroy();
    }
  }
  server() {
    return createServer(async (req, res) => {
      const reply = (code: number, value: unknown = {}) => {
        res.writeHead(code, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(value));
      };
      try {
        if (
          req.method !== "POST" ||
          !["/room", "/list", "/get", "/put", "/devices"].includes(
            req.url || "",
          )
        )
          return reply(404);
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const b of req) {
          bytes += b.length;
          if (bytes > 3000000) return reply(413);
          chunks.push(b);
        }
        const who = this.auth(req.headers.authorization ?? "");
        if (!who) return reply(401);
        const b = JSON.parse(Buffer.concat(chunks).toString());
        if (req.url === "/devices") return reply(200, this.list());
        const root = join(this.root, "notes");
        if (req.url === "/list")
          return reply(
            200,
            readdirSync(root)
              .filter((k) => /^[a-f0-9]{64}$/.test(k))
              .map((k) => load(join(root, k, "head.json"))),
          );
        if (!notePath(b.path)) return reply(400);
        if (req.url === "/room")
          return reply(200, this.exchange(b.path, b, who));
        const dir = join(root, hash(b.path.normalize().toLowerCase())),
          head = join(dir, "head.json");
        const previous = existsSync(head) ? load(head) : null;
        if (previous && previous.path !== b.path) return reply(409);
        if (req.url === "/get") {
          if (!previous) return reply(404);
          const row = load(join(dir, previous.revision + ".json"));
          if (row.path !== b.path || hash(row.text) !== previous.hash)
            throw Error("damaged");
          return reply(200, row);
        }
        if (
          typeof b.text !== "string" ||
          !b.text.length ||
          b.text.length > 200000
        )
          return reply(400);
        if ((previous?.revision ?? null) !== b.base) return reply(409);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const meta = {
          path: b.path,
          device: who,
          time: Date.now(),
          revision: randomUUID(),
          parent: b.base,
          hash: hash(b.text),
        };
        save(join(dir, meta.revision + ".json"), { ...meta, text: b.text });
        save(head, meta);
        return reply(200, meta);
      } catch {
        return reply(422);
      }
    });
  }
}
if (require.main === module) {
  const [root, command, id] = process.argv.slice(2);
  if (!root || !command)
    throw Error("server <directory> issue|list|revoke|serve [device or port]");
  const hub = new Hub(resolve(root));
  if (command === "issue") console.log(hub.issue(id));
  else if (command === "revoke") hub.revoke(id);
  else if (command === "list") console.log(hub.list());
  else if (command === "serve")
    hub
      .server()
      .listen(Number(id || 8787), "127.0.0.1", () =>
        console.log("InkRelay on loopback"),
      );
  else throw Error("unknown command");
}
