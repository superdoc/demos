import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { compareVersions, readVersionPolicy, stableVersion } from "./demo-version-policy.mjs";

const runCommand = (command, args, cwd) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status === 0;
};

// Tries each demo held on an older stable version against a newer one, in this
// checkout only. A failing suite means the hold is still needed, not that the run failed.
export async function retryHeldDemos({ root, version, run = runCommand }) {
  if (!stableVersion(version)) throw new Error("Expected an exact stable SuperDoc version");
  const { demos, exceptions } = await readVersionPolicy(root);
  const results = [];
  for (const [directory, exception] of exceptions) {
    if (exception.channel || !stableVersion(exception.version) || compareVersions(version, exception.version) <= 0) continue;
    const cwd = path.join(root, directory);
    const manager = existsSync(path.join(cwd, "pnpm-lock.yaml")) ? "pnpm" : "npm";
    const manifestPath = path.join(cwd, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (!manifest.scripts?.["test:browser"]) throw new Error(`${exception.id}: a held demo needs a test:browser script`);
    manifest.dependencies.superdoc = version;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    if (!run(manager, manager === "pnpm" ? ["install", "--no-frozen-lockfile"] : ["install"], cwd)) {
      throw new Error(`${exception.id}: could not install superdoc ${version}`);
    }
    // The demo's own Playwright decides the browser build. A missing browser would look like a failing suite.
    const browser = ["playwright", "install", "--with-deps", "chromium"];
    if (!run(manager, manager === "pnpm" ? ["exec", ...browser] : ["exec", "--", ...browser], cwd)) {
      throw new Error(`${exception.id}: could not install Chromium`);
    }
    const passed = run(manager, ["run", "build"], cwd) && run(manager, ["run", "test:browser"], cwd);
    const { title } = demos.find((demo) => demo.packageDirectory === directory);
    results.push({ title, held: exception.version, passed });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = process.argv[2];
  const results = await retryHeldDemos({ root: process.cwd(), version });
  const lines = results.map(({ title, held, passed }) => passed
    ? `${title} passes its browser tests on SuperDoc ${version}. Its hold on ${held} can be removed.`
    : `${title} still fails on SuperDoc ${version}. Keep its hold on ${held}.`);
  for (const line of lines) console.log(line);
  const { GITHUB_STEP_SUMMARY, GITHUB_OUTPUT } = process.env;
  if (GITHUB_STEP_SUMMARY && lines.length) await appendFile(GITHUB_STEP_SUMMARY, `## Held demos\n\n${lines.map((line) => `- ${line}`).join("\n")}\n`);
  if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, `ready=${results.filter(({ passed }) => passed).map(({ title }) => title).join(", ")}\n`);
}
