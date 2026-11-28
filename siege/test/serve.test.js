import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

// serve.py is started on a free port against a throwaway folder that looks
// like the repo: the three served folders plus things that must never leave
// (.env, the recorder, docs). Requests go through node:http so that a path
// like /siege/../.env reaches the server exactly as written.

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SECRET = "SIEGE_TEST_SECRET_do_not_serve";

let root;
let server;
let port;
let constants;

const get = (path, { method = "GET", headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("error", reject);
    req.end();
  });

before(async () => {
  root = await mkdtemp(join(tmpdir(), "siege-serve-"));
  await mkdir(join(root, "siege", "src"), { recursive: true });
  await mkdir(join(root, "scenarios"));
  await mkdir(join(root, "recordings", "fixture"), { recursive: true });
  await mkdir(join(root, "recordings", "live", "2026-11-27"), { recursive: true });
  await mkdir(join(root, "docs"));
  await mkdir(join(root, "recorder"));
  await mkdir(join(root, ".git"));

  await writeFile(join(root, "siege", "index.html"), "<!doctype html><title>siege</title>");
  await writeFile(join(root, "siege", "src", "main.js"), "export const x = 1;\n");
  await writeFile(join(root, "siege", "style.css"), "body{}\n");
  await writeFile(join(root, "siege", ".env"), `KEY=${SECRET}\n`);
  await writeFile(join(root, "scenarios", "siege-v1.jsonl"), '{"id":"e0001","note":"Zinnen ü"}\n');
  await writeFile(join(root, "recordings", "fixture", "meta.json"), '{"round":"fixture"}');
  await writeFile(join(root, "recordings", "fixture", "fixture-steady.jsonl"), '{"event_id":"e0001"}\n');
  await writeFile(join(root, "recordings", "live", "2026-11-27", "meta.json"), '{"round":"2026-11-27"}');
  await writeFile(join(root, ".env"), `KEY=${SECRET}\n`);
  await writeFile(join(root, "serve.py"), `# ${SECRET}\n`);
  await writeFile(join(root, "pyproject.toml"), `# ${SECRET}\n`);
  await writeFile(join(root, "docs", "notes.md"), SECRET);
  await writeFile(join(root, "recorder", "run.py"), `# ${SECRET}\n`);
  await writeFile(join(root, ".git", "config"), SECRET);
  // A link inside a served folder that points out of it.
  await symlink(join(root, ".env"), join(root, "siege", "link.txt"));
  await symlink(join(root, "docs"), join(root, "siege", "linked-docs"));

  const script = [
    "import sys, json",
    "sys.path.insert(0, sys.argv[1])",
    "import serve",
    "srv = serve.make_server(root=sys.argv[2], port=0)",
    "print(json.dumps({'port': srv.server_address[1], 'bound': srv.server_address[0], 'HOST': serve.HOST, 'PORT': serve.PORT}), flush=True)",
    "srv.serve_forever()",
  ].join("\n");
  server = spawn("python3", ["-B", "-c", script, REPO, root], { stdio: ["ignore", "pipe", "pipe"] });

  constants = await new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    server.stdout.on("data", (chunk) => {
      out += chunk;
      const line = out.split("\n")[0];
      if (out.includes("\n")) resolve(JSON.parse(line));
    });
    server.stderr.on("data", (chunk) => (err += chunk));
    server.on("error", reject);
    server.on("exit", (code) => reject(new Error(`serve.py did not start (exit ${code}): ${err}`)));
  });
  port = constants.port;
});

after(async () => {
  server?.kill();
  if (root) await rm(root, { recursive: true, force: true });
});

test("serve.py binds 127.0.0.1:8770 by default, and the test server is on loopback too", () => {
  assert.equal(constants.HOST, "127.0.0.1");
  assert.equal(constants.PORT, 8770);
  assert.equal(constants.bound, "127.0.0.1");
});

test("the page, its modules, the scenario and the recordings are served at the agreed URLs", async () => {
  const page = await get("/siege/index.html");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /^text\/html/);
  assert.match(page.body, /<title>siege<\/title>/);

  const module = await get("/siege/src/main.js");
  assert.equal(module.status, 200);
  assert.match(module.headers["content-type"], /^text\/javascript/, "a module script needs a JavaScript type");

  const css = await get("/siege/style.css");
  assert.match(css.headers["content-type"], /^text\/css/);

  const meta = await get("/recordings/fixture/meta.json");
  assert.equal(meta.status, 200);
  assert.match(meta.headers["content-type"], /^application\/json/);
  assert.equal(meta.body, '{"round":"fixture"}');

  const nested = await get("/recordings/live/2026-11-27/meta.json");
  assert.equal(nested.status, 200);
});

test("JSONL is sent as text/plain; charset=utf-8, byte for byte", async () => {
  for (const path of ["/scenarios/siege-v1.jsonl", "/recordings/fixture/fixture-steady.jsonl"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers["content-type"], "text/plain; charset=utf-8", path);
  }
  const scenario = await get("/scenarios/siege-v1.jsonl");
  assert.equal(scenario.body, '{"id":"e0001","note":"Zinnen ü"}\n');
  assert.equal(Number(scenario.headers["content-length"]), Buffer.byteLength(scenario.body, "utf8"));
});

test("a query string does not change which file is served", async () => {
  const res = await get("/siege/index.html?round=fixture");
  assert.equal(res.status, 200);
  assert.match(res.body, /<title>siege<\/title>/);
});

test("/siege/ serves the page, / and /siege lead to it", async () => {
  const index = await get("/siege/?round=fixture");
  assert.equal(index.status, 200);
  assert.match(index.body, /<title>siege<\/title>/);

  const top = await get("/");
  assert.ok([301, 302, 307, 308].includes(top.status));
  assert.equal(top.headers.location, "/siege/");

  const bare = await get("/siege?round=fixture");
  assert.ok([301, 302, 307, 308].includes(bare.status));
  assert.equal(bare.headers.location, "/siege/?round=fixture");
});

test("HEAD gives the headers without the body", async () => {
  const res = await get("/scenarios/siege-v1.jsonl", { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(res.body, "");
});

test("responses are not cached, so a new recording shows up on reload", async () => {
  const res = await get("/recordings/fixture/meta.json");
  assert.equal(res.headers["cache-control"], "no-store");
});

test("nothing outside siege/, scenarios/ and recordings/ is served", async () => {
  for (const path of [
    "/.env",
    "/serve.py",
    "/pyproject.toml",
    "/docs/notes.md",
    "/recorder/run.py",
    "/.git/config",
    "/docs/",
    "/siege.py",
    "/siegex/index.html",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.body.includes(SECRET), path);
  }
});

test("no way of writing the path climbs out of the served folders", async () => {
  for (const path of [
    "/siege/../.env",
    "/siege/../serve.py",
    "/siege/../docs/notes.md",
    "/siege/%2e%2e/.env",
    "/siege/%2E%2E/serve.py",
    "/siege/..%2f.env",
    "/siege/..%2Fserve.py",
    "/siege/%2e%2e%2fserve.py",
    "/siege/..%5cserve.py",
    "/siege/..\\serve.py",
    "/siege/src/../../serve.py",
    "/siege/./../serve.py",
    "/scenarios/../serve.py",
    "/recordings/fixture/../../serve.py",
    "/recordings/../.env",
    "//serve.py",
    "/siege//../serve.py",
    "/siege/%252e%252e/serve.py",
    "/siege/..;/serve.py",
    "/siege/%00/../serve.py",
    "/siege/index.html/../../serve.py",
    `/siege/${encodeURIComponent(join(root, "serve.py"))}`,
    "serve.py",
    "/siege/../siege/index.html",
  ]) {
    const res = await get(path);
    assert.ok(res.status === 404 || res.status === 400, `${path} -> ${res.status}`);
    assert.ok(!res.body.includes(SECRET), path);
  }
});

test("dot files are never served, even inside a served folder", async () => {
  for (const path of ["/siege/.env", "/siege/%2eenv", "/recordings/.env", "/siege/.git/config"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.body.includes(SECRET), path);
  }
});

test("a link that points out of a served folder is not followed", async () => {
  for (const path of ["/siege/link.txt", "/siege/linked-docs/notes.md", "/siege/linked-docs/"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.body.includes(SECRET), path);
  }
});

test("folders are not listed", async () => {
  for (const path of ["/recordings/", "/recordings/fixture/", "/scenarios/", "/siege/src/"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(res.body, /meta\.json|siege-v1|main\.js/, path);
  }
});

test("only GET and HEAD are answered", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    const res = await get("/siege/index.html", { method });
    assert.ok(res.status === 405 || res.status === 501, `${method} -> ${res.status}`);
    assert.doesNotMatch(res.body, /<title>siege<\/title>/);
  }
});

test("a request that names another host is turned away", async () => {
  const res = await get("/recordings/fixture/meta.json", { headers: { Host: "evil.example" } });
  assert.equal(res.status, 403);
  assert.doesNotMatch(res.body, /fixture/);

  const local = await get("/recordings/fixture/meta.json", { headers: { Host: `localhost:${port}` } });
  assert.equal(local.status, 200);
});
