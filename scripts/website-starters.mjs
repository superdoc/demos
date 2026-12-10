import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { compareVersions, stableVersion } from "./demo-version-policy.mjs";

export async function websiteStarterTargets(root) {
  const directory = path.join(root, "homepage-examples");
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && entry.name.startsWith("homepage-"))
    .map(({ name }) => {
      const server = name === "homepage-review-server";
      return {
        directory: path.join(directory, name),
        dependency: server ? "@superdoc/sdk" : "superdoc",
        versionLabel: server ? "Node SDK" : "Browser editor",
      };
    });
}

export async function readStarterPin({ directory, dependency }) {
  const manifest = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
  return manifest.dependencies?.[dependency];
}

export async function updateWebsiteStarters(targets, versions) {
  for (const target of targets) {
    const { directory, dependency, versionLabel } = target;
    const version = versions[dependency];
    const manifestPath = path.join(directory, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const current = manifest.dependencies?.[dependency];
    if (!stableVersion(current)) {
      throw new Error(`${directory}: expected an exact stable pin for ${dependency}`);
    }
    if (!stableVersion(version) || compareVersions(current, version) > 0) continue;
    if (current !== version) {
      manifest.dependencies[dependency] = version;
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    const readmePath = path.join(directory, "README.md");
    const readme = await readFile(readmePath, "utf8");
    const versionLine = new RegExp(`(${versionLabel}: )\\d+\\.\\d+\\.\\d+\\.`);
    if (!versionLine.test(readme)) throw new Error(`${readmePath}: missing ${versionLabel} version label`);
    const updated = readme.replace(versionLine, (_, label) => `${label}${version}.`);
    if (updated !== readme) await writeFile(readmePath, updated);
  }
}
