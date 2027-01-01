import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { retryHeldDemos } from "./retry-held-demos.mjs";

async function fixture(t, exceptions) {
  const root = await mkdtemp(path.join(tmpdir(), "superdoc-held-demos-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const demos = [{ id: "shared", title: "Shared", packageDirectory: "shared" }];
  for (const [id, superdocVersionException] of Object.entries(exceptions)) {
    demos.push({ id, title: `Demo ${id}`, packageDirectory: id, superdocVersionException });
    await mkdir(path.join(root, id));
    await writeFile(path.join(root, id, "pnpm-lock.yaml"), "");
    await writeFile(path.join(root, id, "package.json"), JSON.stringify({
      scripts: { "test:browser": "playwright test" }, dependencies: { superdoc: superdocVersionException.version },
    }));
  }
  await writeFile(path.join(root, "demos.json"), JSON.stringify(demos));
  return root;
}

test("held demos are tested on the newer version and report whether the hold is still needed", async (t) => {
  const root = await fixture(t, {
    fixed: { version: "2.29.0", reason: "Waiting for a fix" },
    broken: { version: "2.29.0", reason: "Waiting for a fix" },
    preview: { version: "2.45.0-next.1", channel: "next", reason: "Follows prereleases" },
    advancing: { version: "2.43.0", channel: "next", reason: "Updated by the release itself" },
    current: { version: "2.44.0", reason: "Already on this version" },
  });
  const calls = [];
  const results = await retryHeldDemos({ root, version: "2.44.0", run: (command, args, cwd) => {
    calls.push([path.basename(cwd), command, ...args].join(" "));
    return !(cwd.endsWith("broken") && args.includes("test:browser"));
  } });
  assert.deepEqual(results, [
    { title: "Demo fixed", held: "2.29.0", passed: true },
    { title: "Demo broken", held: "2.29.0", passed: false },
  ]);
  assert.deepEqual(calls, ["fixed", "broken"].flatMap((id) => [
    `${id} pnpm install --no-frozen-lockfile`, `${id} pnpm exec playwright install --with-deps chromium`,
    `${id} pnpm run build`, `${id} pnpm run test:browser`,
  ]));
  assert.equal(JSON.parse(await readFile(path.join(root, "fixed/package.json"), "utf8")).dependencies.superdoc, "2.44.0");
});

test("a version or browser that cannot be installed is an error, not a failed retry", async (t) => {
  const root = await fixture(t, { held: { version: "2.29.0", reason: "Waiting for a fix" } });
  await assert.rejects(retryHeldDemos({ root, version: "2.44.0", run: () => false }), /could not install superdoc 2\.44\.0/);
  await assert.rejects(retryHeldDemos({ root, version: "2.44.0", run: (_, args) => !args.includes("playwright") }), /could not install Chromium/);
  await assert.rejects(retryHeldDemos({ root, version: "latest" }), /exact stable/);
});
