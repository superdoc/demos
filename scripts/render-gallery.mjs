import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readBuildCommand, renderBuildDialog } from "./build-this.mjs";
import { assertExceptionVersion, versionExceptions } from "./demo-version-policy.mjs";
import { renderBuildPrompt } from "../pageless-word-editing/render-build-prompt.mjs";
import hostedDemos from "../hosted-demos.json" with { type: "json" };

const defaultRoot = path.resolve(import.meta.dirname, "..");

const escapeHtml = (value) => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll('"', "&quot;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;");

const replaceSection = (html, name, content) => html.replace(
  new RegExp(`(<!-- ${name}:START -->)[\\s\\S]*?(<!-- ${name}:END -->)`),
  (_, start, end) => `${start}\n${content}\n      ${end}`,
);

export async function renderGallery({ mode, output, root = defaultRoot }) {
  const manifest = JSON.parse(await readFile(path.join(root, "demos.json"), "utf8"));
  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw new Error("demos.json must contain a non-empty array");
  }
  const requiredFields = [
    "id",
    "screenshot",
    "title",
    "description",
    "liveDemoUri",
    "sourceUri",
    "packageDirectory",
  ];
  for (const [index, demo] of manifest.entries()) {
    for (const field of requiredFields) {
      if (!demo[field]) throw new Error(`demos.json[${index}].${field} is required`);
    }
  }

  const ids = [...manifest, ...hostedDemos].map((demo) => demo.id);
  if (new Set(ids).size !== ids.length) throw new Error("Demo ids must be unique");
  const builtDemos = manifest.filter((demo) => !demo.hidden);
  const visibleDemos = mode === "production" ? [...builtDemos, ...hostedDemos] : builtDemos;
  const pagelessDemo = visibleDemos.find((demo) => demo.id === "pageless-word-editing");
  const pagelessRoute = pagelessDemo && escapeHtml(pagelessDemo.liveDemoUri);
  const exceptions = versionExceptions(manifest);
  const buildCommands = new Map(await Promise.all(visibleDemos.filter((demo) => demo.buildCommandSource)
    .map(async (demo) => [demo.id, await readBuildCommand(root, demo)])));

  const versionEntries = mode === "local"
    ? manifest.filter((demo) => demo.localSourceDirectory)
    : manifest;
  const installed = await Promise.all(versionEntries.map(async (demo) => {
    const packageJson = await readFile(
      path.join(root, demo.packageDirectory, "node_modules", "superdoc", "package.json"),
      "utf8",
    );
    const version = JSON.parse(packageJson).version;
    assertExceptionVersion(exceptions, demo.packageDirectory, version);
    return { demo, version };
  }));
  const versions = installed.filter(({ demo }) => demo.versioned !== false && !exceptions.has(demo.packageDirectory)).map(({ version }) => version);
  if (new Set(versions).size !== 1) {
    throw new Error(`Demos resolved different SuperDoc versions: ${versions.join(", ")}`);
  }
  const checkedDemoIds = new Set(installed.map(({ demo }) => demo.id));
  for (const demo of builtDemos.filter((demo) => !checkedDemoIds.has(demo.id))) {
    const packageJson = JSON.parse(await readFile(path.join(root, demo.packageDirectory, "package.json"), "utf8"));
    const version = packageJson.dependencies?.superdoc;
    if (!version) throw new Error(`${demo.id}: missing SuperDoc dependency`);
    assertExceptionVersion(exceptions, demo.packageDirectory, version);
  }

  const backgrounds = visibleDemos.map((_, index) =>
    `    <div class="background placeholder${index === 0 ? " active" : ""}"></div>`,
  ).join("\n");
  const cards = visibleDemos.map((demo, index) => {
    const liveUri = mode === "local" && demo.localLiveDemoUri
      ? demo.localLiveDemoUri
      : demo.liveDemoUri;
    const video = demo.video
      ? `<video class="card-video" muted loop playsinline preload="metadata"><source src="/${escapeHtml(demo.video)}" type="video/mp4"></video>`
      : "";
    const buildAction = buildCommands.has(demo.id)
      ? `<button class="build-app-button" type="button" data-build-dialog="build-${escapeHtml(demo.id)}">Build this</button>`
      : demo.buildSection
        ? `<a class="build-app-button" href="${escapeHtml(liveUri)}#${escapeHtml(demo.buildSection)}">Build this</a>`
        : "";
    const promptLink = demo === pagelessDemo
      ? `<span aria-hidden="true">|</span><a href="${pagelessRoute}build-prompt.md" aria-haspopup="dialog" data-build-prompt>Prompt</a>`
      : "";
    return `      <article class="demo-slide${index === 0 ? " active" : ""}">
        <div class="demo-card">
          <a class="card-main-link" href="${escapeHtml(liveUri)}" aria-label="Open ${escapeHtml(demo.title)} demo"></a>
          <div class="card-media"><img class="card-poster" src="/${escapeHtml(demo.screenshot)}" alt="${escapeHtml(demo.title)} demo preview">${video}</div>
          <div class="card-body"><h2>${escapeHtml(demo.title)}</h2><p>${escapeHtml(demo.description)}</p><div class="card-footer"><div class="card-actions"><a href="${escapeHtml(liveUri)}">Live demo</a><span>|</span><a href="${escapeHtml(demo.sourceUri)}" target="_blank" rel="noopener noreferrer">Source</a>${promptLink}${buildAction}</div></div></div>
        </div>
      </article>`;
  }).join("\n");

  let html = await readFile(path.join(root, "dist-landing", "index.html"), "utf8");
  html = replaceSection(html, "DEMO_BACKGROUNDS", backgrounds);
  html = replaceSection(html, "DEMO_CARDS", cards);
  const dialogs = visibleDemos.filter((demo) => buildCommands.has(demo.id))
    .map((demo) => renderBuildDialog(demo, buildCommands.get(demo.id)));
  if (pagelessDemo) {
    dialogs.push(await renderBuildPrompt(path.join(root, pagelessDemo.packageDirectory, "public", "build-prompt.md")));
    html = html.replace("<!-- PAGELESS_PROMPT_ASSETS -->", () =>
      `<link rel="stylesheet" href="${pagelessRoute}build-prompt.css">\n  <script src="${pagelessRoute}build-prompt.js" defer></script>`);
  }
  html = replaceSection(html, "BUILD_DIALOGS", dialogs.join("\n"));
  html = html.replace(
    /SuperDoc v\d+\.\d+\.\d+(?:[-+][\w.-]+)?/,
    `SuperDoc v${versions[0]}`,
  );
  await writeFile(path.resolve(root, output), html);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const modeIndex = process.argv.indexOf("--mode");
  const outputIndex = process.argv.indexOf("--output");
  const mode = modeIndex >= 0 ? process.argv[modeIndex + 1] : "production";
  const output = outputIndex >= 0 ? process.argv[outputIndex + 1] : "dist/index.html";
  if (!["local", "production"].includes(mode)) throw new Error(`Unknown mode: ${mode}`);
  await renderGallery({ mode, output });
}
