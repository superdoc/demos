import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const demo = path.resolve(import.meta.dirname, "../canonical-collaboration-demo");

test("the collaboration dev stack listens on this computer only and keeps secrets out of the client", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "collaboration-dev-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const directory of ["scripts", "server/src", "client", "bin"]) await mkdir(path.join(root, directory), { recursive: true });
  await copyFile(path.join(demo, "scripts/dev.mjs"), path.join(root, "scripts/dev.mjs"));
  await writeFile(path.join(root, ".env"), "OPENAI_API_KEY=test-key\nCOLLABORATION_AUTH_SECRET=test-secret\n");

  const record = (name) => `require("node:fs").writeFileSync(${JSON.stringify(path.join(root, `${name}.json`))}, JSON.stringify({ args: process.argv.slice(2), env: process.env }));`;
  // The stand-in server stays up until the launcher stops it. The stand-in client
  // waits for the server's record, then exits so the launcher finishes.
  await writeFile(path.join(root, "server/src/server.js"), `${record("server")} setInterval(() => {}, 1000);`);
  await writeFile(path.join(root, "bin/npm"), `#!${process.execPath}
${record("client")}
const wait = setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(path.join(root, "server.json"))})) clearInterval(wait); }, 20);
`, { mode: 0o755 });

  const { OPENAI_API_KEY, COLLABORATION_AUTH_SECRET, COLLABORATION_HOST, ...env } = process.env;
  const result = spawnSync(process.execPath, [path.join(root, "scripts/dev.mjs")], {
    encoding: "utf8", timeout: 30_000, env: { ...env, PATH: `${path.join(root, "bin")}${path.delimiter}${env.PATH}` },
  });
  assert.match(result.stderr, /client exited/, result.stderr);

  const server = JSON.parse(await readFile(path.join(root, "server.json"), "utf8"));
  const client = JSON.parse(await readFile(path.join(root, "client.json"), "utf8"));
  assert.equal(server.env.COLLABORATION_HOST, "127.0.0.1");
  assert.equal(server.env.OPENAI_API_KEY, "test-key");
  assert.deepEqual(client.args, ["run", "dev", "--", "--host", "127.0.0.1"]);
  assert.equal(client.env.VITE_API_URL, "http://localhost:8000");
  assert.equal(client.env.OPENAI_API_KEY, undefined);
  assert.equal(client.env.COLLABORATION_AUTH_SECRET, undefined);

  const manifest = JSON.parse(await readFile(path.join(demo, "client/package.json"), "utf8"));
  assert.doesNotMatch(manifest.scripts.dev, /--host/);
});
