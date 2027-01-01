import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");

test("Dependabot covers every folder that installs packages", async () => {
  const config = await readFile(path.join(root, ".github/dependabot.yml"), "utf8");
  const folders = [...config.matchAll(/^\s+(?:- |directory: )(\/\S*)$/gm)].map((match) => match[1]);
  const covers = (directory) => folders.some((folder) => folder.endsWith("/*")
    ? path.posix.dirname(directory) === folder.slice(0, -2)
    // The rag entry is a workspace root, so it includes the packages below it.
    : directory === folder || (folder === "/rag" && directory.startsWith("/rag/")));

  const { stdout } = spawnSync("git", ["ls-files", "--", "package.json", "**/package.json"], { cwd: root, encoding: "utf8" });
  const manifests = stdout.trim().split("\n");
  assert.ok(manifests.length > 1);
  const missing = [];
  for (const manifest of manifests) {
    const { dependencies, devDependencies } = JSON.parse(await readFile(path.join(root, manifest), "utf8"));
    const directory = path.posix.join("/", path.posix.dirname(manifest));
    if ((dependencies || devDependencies) && !covers(directory)) missing.push(directory);
  }
  assert.deepEqual(missing, []);
});
