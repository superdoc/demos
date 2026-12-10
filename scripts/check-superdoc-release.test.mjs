import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from 'node:child_process';
import { checkRelease, decideRelease } from "./check-superdoc-release.mjs";
import { updateWebsiteStarters, websiteStarterTargets } from "./website-starters.mjs";
import { recordRelease } from './record-superdoc-release.mjs';

const installed = ["2.24.0", "2.24.0", "2.24.0", "2.24.0"];

test("new stable release updates; the same successful release is a no-op", () => {
  assert.equal(decideRelease({ latest: "2.25.0", deployed: "2.24.0", installed }).update, true);
  assert.equal(decideRelease({ latest: "2.25.0", deployed: "2.25.0", installed }).update, false);
});

test("a failed deployment is retried even when manifests were already committed", () => {
  assert.equal(decideRelease({ latest: "2.25.0", deployed: "2.24.0", installed: ["2.25.0"] }).update, true);
  assert.equal(decideRelease({ latest: "2.25.0", deployed: null, installed: ["2.25.0"] }).update, true);
});

test("prereleases and malformed npm metadata cannot trigger an update", () => {
  for (const latest of ["2.26.0-next.1", "2.26.0-rc.0", "latest", "v2.25.0", "2.25.0\nupdate=true", null]) {
    assert.equal(decideRelease({ latest, deployed: "2.24.0", installed }).update, false);
  }
});

test("version comparisons are numeric and never roll demos backward", () => {
  assert.equal(decideRelease({ latest: "2.100.0", deployed: "2.99.0", installed }).update, true);
  assert.equal(decideRelease({ latest: "2.24.0", deployed: "2.25.0", installed }).update, false);
  assert.equal(decideRelease({ latest: "2.25.0", deployed: "2.24.0", installed: ["2.26.0", "2.24.0"] }).update, false);
});

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "superdoc-release-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(`${root}/.github`);
  await mkdir(`${root}/homepage-examples`);
  await writeFile(`${root}/.github/superdoc-release.json`, JSON.stringify({ version: "2.24.0" }));
  const directories = ["rag/apps/web", "custom-word-editor", "template-builder-document-api-v2-demo", "canonical-collaboration-demo/client", "version-history"];
  await writeFile(`${root}/demos.json`, JSON.stringify(directories.map((packageDirectory) => ({ id: packageDirectory, packageDirectory }))));
  for (const directory of directories) {
    await mkdir(`${root}/${directory}`, { recursive: true });
    await writeFile(`${root}/${directory}/package.json`, JSON.stringify({ dependencies: { superdoc: "2.24.0" } }));
  }
  return root;
}

test("simulated npm latest flows into workflow outputs with dry-run forced on", async (t) => {
  const root = await fixture(t);
  const result = await checkRelease({
    root,
    env: {
      SIMULATED_LATEST: "2.25.0",
      SIMULATED_DEPLOYED: "2.24.0",
      DRY_RUN: "false",
      GITHUB_OUTPUT: `${root}/outputs`,
      GITHUB_STEP_SUMMARY: `${root}/summary`,
    },
    fetchImpl: () => { throw new Error("Simulation must not need a registry publish"); },
  });
  assert.deepEqual(result, {
    update: true, reason: "New stable npm release", version: "2.25.0", dry_run: true, simulation: true,
  });
  assert.equal(await readFile(`${root}/outputs`, "utf8"), "update=true\nversion=2.25.0\ndry_run=true\ndeploy_current=false\n");
  assert.match(await readFile(`${root}/summary`, "utf8"), /Simulation: true/);
  assert.equal(JSON.parse(await readFile(`${root}/.github/superdoc-release.json`, "utf8")).version, "2.24.0");
});

test("production checks use the npm registry and require explicit live mode", async (t) => {
  const root = await fixture(t);
  const fetchImpl = async (url) => {
    assert.equal(url, "https://registry.npmjs.org/superdoc/latest");
    return Response.json({ version: "2.25.0" });
  };
  assert.equal((await checkRelease({ root, env: {}, fetchImpl })).dry_run, true);
  assert.equal((await checkRelease({ root, env: { DRY_RUN: "false" }, fetchImpl })).dry_run, false);
  assert.equal((await checkRelease({ root, env: { DRY_RUN: "false", SIMULATED_DEPLOYED: "0.0.0" }, fetchImpl })).dry_run, true);
  assert.equal((await checkRelease({ root, env: { DRY_RUN: "false", SIMULATE_FAILURE: "true" }, fetchImpl })).dry_run, true);
});

test("registry errors fail the check instead of starting an update", async (t) => {
  const root = await fixture(t);
  await assert.rejects(checkRelease({ root, env: {}, fetchImpl: async () => new Response("unavailable", { status: 503 }) }), /HTTP 503/);
  await assert.rejects(checkRelease({ root, env: { SIMULATED_LATEST: "2.26.0-beta.1" } }), /exact stable version/);
});

test("merged source deploys the same SuperDoc version without updating dependencies or querying npm", async (t) => {
  const root = await fixture(t);
  const result = await checkRelease({ root, env: {
    DEPLOY_CURRENT: "true", DRY_RUN: "false", GITHUB_OUTPUT: `${root}/outputs`,
  }, fetchImpl: () => assert.fail("A source deployment must use committed dependencies") });
  assert.equal(result.update, true);
  assert.equal(result.version, "2.24.0");
  assert.equal(result.dry_run, false);
  assert.equal(result.simulation, false);
  assert.match(await readFile(`${root}/outputs`, "utf8"), /deploy_current=true/);
});

test("source deployment retains explicit dry runs and simulation safeguards", async (t) => {
  const root = await fixture(t);
  const fetchImpl = async () => Response.json({ version: "2.25.0" });
  assert.equal((await checkRelease({ root, env: { DEPLOY_CURRENT: "true", DRY_RUN: "true" }, fetchImpl })).dry_run, true);
  for (const simulation of [{ SIMULATED_LATEST: "2.25.0" }, { SIMULATED_DEPLOYED: "0.0.0" }, { SIMULATE_FAILURE: "true" }]) {
    const result = await checkRelease({ root, env: { DEPLOY_CURRENT: "true", DRY_RUN: "false", ...simulation }, fetchImpl });
    assert.equal(result.dry_run, true);
    assert.equal(result.simulation, true);
  }
});

test("source deployment rejects mismatched versions and SuperDoc rollbacks", async (t) => {
  const root = await fixture(t);
  const env = { DEPLOY_CURRENT: "true", DRY_RUN: "false" };
  await writeFile(`${root}/.github/superdoc-release.json`, JSON.stringify({ version: "2.25.0" }));
  await assert.rejects(checkRelease({ root, env }), /roll back/);
  await writeFile(`${root}/custom-word-editor/package.json`, JSON.stringify({ dependencies: { superdoc: "2.26.0" } }));
  await assert.rejects(checkRelease({ root, env }), /matching exact stable/);
});

async function addPrereleaseException(root) {
  const demos = JSON.parse(await readFile(`${root}/demos.json`, "utf8"));
  demos.find((demo) => demo.id === 'version-history').superdocVersionException = {
    version: '2.30.0-next.4', reason: 'Changes API is not stable yet',
  };
  await writeFile(`${root}/demos.json`, JSON.stringify(demos));
  await writeFile(`${root}/version-history/package.json`, JSON.stringify({ dependencies: { superdoc: '2.30.0-next.4' } }));
}

test("an explicit prerelease exception permits source deployment without changing the stable release version", async (t) => {
  const root = await fixture(t);
  await addPrereleaseException(root);
  const result = await checkRelease({ root, env: {
    DEPLOY_CURRENT: 'true', GITHUB_STEP_SUMMARY: `${root}/summary`,
  }, fetchImpl: () => assert.fail('Source deployment must not query npm') });
  assert.equal(result.version, '2.24.0');
  assert.equal(result.update, true);
  assert.match(await readFile(`${root}/summary`, 'utf8'), /version-history: 2\.30\.0-next\.4/);
});

test("a prerelease exception does not prevent scheduled stable updates or excuse mismatches in other demos", async (t) => {
  const root = await fixture(t);
  await addPrereleaseException(root);
  assert.equal((await checkRelease({ root, env: { SIMULATED_LATEST: '2.25.0' } })).update, true);
  await writeFile(`${root}/custom-word-editor/package.json`, JSON.stringify({ dependencies: { superdoc: '2.23.0' } }));
  await assert.rejects(checkRelease({ root, env: { DEPLOY_CURRENT: 'true' } }), /matching exact stable/);
});

test("removing an exception restores strict parity; changing its pinned version fails explicitly", async (t) => {
  const root = await fixture(t);
  await addPrereleaseException(root);
  const env = { DEPLOY_CURRENT: 'true' };
  await writeFile(`${root}/version-history/package.json`, JSON.stringify({ dependencies: { superdoc: '2.30.0-next.5' } }));
  await assert.rejects(checkRelease({ root, env }), /expected exception version/);
  const demos = JSON.parse(await readFile(`${root}/demos.json`, 'utf8'));
  delete demos.find((demo) => demo.id === 'version-history').superdocVersionException;
  await writeFile(`${root}/demos.json`, JSON.stringify(demos));
  await assert.rejects(checkRelease({ root, env }), /matching exact stable/);
});

test("scheduled checks notice Next-only SDK releases without changing the shared stable version", async (t) => {
  const root = await fixture(t);
  const demos = JSON.parse(await readFile(`${root}/demos.json`, 'utf8'));
  demos.find((demo) => demo.packageDirectory === 'canonical-collaboration-demo/client').superdocVersionException = {
    version: '2.32.0-next.14', channel: 'next', reason: 'Follow Next agent features',
  };
  await writeFile(`${root}/demos.json`, JSON.stringify(demos));
  await writeFile(`${root}/canonical-collaboration-demo/client/package.json`, JSON.stringify({ dependencies: {
    superdoc: '2.32.0-next.14', '@superdoc/react': '2.27.0-next.14',
  } }));
  await mkdir(`${root}/canonical-collaboration-demo/server`);
  await writeFile(`${root}/canonical-collaboration-demo/server/package.json`, JSON.stringify({ dependencies: {
    '@superdoc/sdk': '2.29.0-next.14',
  } }));
  const registry = {
    '/superdoc/latest': '2.24.0', '/superdoc/next': '2.32.0-next.14',
    '/@superdoc/react/next': '2.27.0-next.14', '/@superdoc/sdk/next': '2.29.0-next.14',
  };
  const fetchImpl = async (url) => {
    const version = registry[decodeURIComponent(new URL(url).pathname)];
    assert.ok(version, `Unexpected registry URL: ${url}`);
    return Response.json({ version });
  };
  const recorded = await recordRelease({ root, version: '2.24.0' });
  assert.equal(recorded.next['canonical-collaboration-demo/server']['@superdoc/sdk'], '2.29.0-next.14');
  assert.equal((await checkRelease({ root, env: {}, fetchImpl })).update, false);
  registry['/@superdoc/sdk/next'] = '2.29.0-next.15';
  const result = await checkRelease({ root, env: {}, fetchImpl });
  assert.equal(result.update, true);
  assert.equal(result.version, '2.24.0');
  assert.match(result.reason, /Next release/);
  await writeFile(`${root}/canonical-collaboration-demo/server/package.json`, JSON.stringify({ dependencies: {
    '@superdoc/sdk': '2.29.0-next.15',
  } }));
  assert.equal((await checkRelease({ root, env: {}, fetchImpl })).update, true, 'A failed Next deployment must retry after its package pins were committed.');
  await recordRelease({ root, version: '2.24.0' });
  assert.equal((await checkRelease({ root, env: {}, fetchImpl })).update, false);
  await assert.rejects(checkRelease({ root, env: {}, fetchImpl: async (url) => url.endsWith('/latest')
    ? Response.json({ version: '2.24.0' }) : new Response('unavailable', { status: 503 }) }), /Next registry returned HTTP 503/);
  const simulation = await checkRelease({ root, env: { SIMULATED_LATEST: '2.24.0' },
    fetchImpl: () => assert.fail('Simulation must not query Next tags') });
  assert.equal(simulation.simulation, true);
  assert.equal(simulation.update, false);

  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Release test', '-c', 'user.email=release@test.invalid', 'commit', '--quiet', '-m', 'Test deployed source'], { cwd: root });
  const sourceRef = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  await writeFile(`${root}/canonical-collaboration-demo/server/package.json`, JSON.stringify({ dependencies: {
    '@superdoc/sdk': '2.29.0-next.16',
  } }));
  const exactState = await recordRelease({ root, version: '2.24.0', sourceRef });
  assert.equal(exactState.next['canonical-collaboration-demo/server']['@superdoc/sdk'], '2.29.0-next.15', 'Record the deployed commit rather than a newer main checkout.');
});

test("the scheduled updater advances website browser and server pins independently without rolling them back", async (t) => {
  const root = await fixture(t);
  const stable = "2.24.0";
  const latest = { superdoc: stable, "@superdoc/sdk": "2.20.0" };
  for (const [name, dependency, pin, label] of [
    ["homepage-editor", "superdoc", "2.23.0", "Browser editor"],
    ["homepage-template", "superdoc", stable, "Browser editor"],
    ["homepage-review-server", "@superdoc/sdk", latest["@superdoc/sdk"], "Node SDK"],
  ]) {
    const directory = path.join(root, "homepage-examples", name);
    await mkdir(directory);
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ dependencies: { [dependency]: pin } }));
    await writeFile(path.join(directory, "README.md"), `${label}: ${pin}.\n`);
  }
  const fetchImpl = async (url) => {
    const dependency = decodeURIComponent(new URL(url).pathname).split("/").slice(1, -1).join("/");
    assert.ok(latest[dependency], `Unexpected registry URL: ${url}`);
    return Response.json({ version: latest[dependency] });
  };
  const targets = await websiteStarterTargets(root);
  const browser = targets.find(({ directory }) => directory.endsWith("homepage-editor"));
  const server = targets.find(({ dependency }) => dependency === "@superdoc/sdk");
  const update = async () => checkRelease({ root, env: {}, fetchImpl });
  assert.match((await update()).reason, /website starter/);
  await updateWebsiteStarters(targets, latest);
  assert.match(await readFile(path.join(browser.directory, "README.md"), "utf8"), /Browser editor: 2\.24\.0/);
  assert.equal((await update()).update, false);

  latest["@superdoc/sdk"] = "2.21.0";
  assert.match((await update()).reason, /website starter/);
  await updateWebsiteStarters(targets, latest);
  assert.match(await readFile(path.join(server.directory, "README.md"), "utf8"), /Node SDK: 2\.21\.0/);
  assert.equal((await update()).update, false);

  latest["@superdoc/sdk"] = "2.20.0";
  assert.equal((await update()).update, false);
  await updateWebsiteStarters(targets, latest);
  const manifest = JSON.parse(await readFile(path.join(server.directory, "package.json"), "utf8"));
  assert.equal(manifest.dependencies["@superdoc/sdk"], "2.21.0");
});
