import { installDemoAnalytics } from './install-demo-analytics.mjs';
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderGallery } from "./render-gallery.mjs";
import { assembleVersionHistory } from "./version-history-release.mjs";
import { collabAssets } from "./verify-collab-assets.mjs";

const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, "dist");
const manifest = JSON.parse(await readFile(path.join(root, "demos.json"), "utf8"));

await rm(output, { recursive: true, force: true });
await cp(path.join(root, "dist-landing"), output, { recursive: true });

for (const demo of manifest) {
  if (!demo.liveDemoUri?.startsWith("/")) {
    throw new Error(`${demo.id}.liveDemoUri must be a root-relative path`);
  }
  const route = demo.liveDemoUri.replace(/^\/+|\/+$/g, "");
  if (!route || route.split("/").includes("..")) {
    throw new Error(`${demo.id}.liveDemoUri is not a safe deployment path`);
  }
  const buildOutput = path.join(root, demo.packageDirectory, "dist");
  const destination = path.join(output, route);
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(buildOutput, destination, { recursive: true });
}

await cp(
  path.join(root, "canonical-collaboration-demo", "client", "dist"),
  path.join(output, "collab"),
  { recursive: true },
);

await renderGallery({ mode: "production", output: path.join(output, "index.html") });
const canonicalOrigin = "https://demos.superdoc.dev";
const links = ["/", ...manifest.filter(demo => !demo.hidden).map(demo => demo.liveDemoUri)];
const xml = links.map(route => `  <url><loc>${new URL(route, canonicalOrigin).href.replaceAll("&", "&amp;")}</loc></url>`).join("\n");
await writeFile(path.join(output, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xml}\n</urlset>\n`);
await writeFile(path.join(output, "robots.txt"), `User-agent: *\nSitemap: ${canonicalOrigin}/sitemap.xml\n`);
await collabAssets(output);
// Attach the version-history API and WebSocket proxy to the static release.
await assembleVersionHistory({ output, backendUrl: process.env.VERSION_HISTORY_BACKEND_URL });
console.log(`Assembled ${manifest.length} demos from demos.json`);

await installDemoAnalytics(output, manifest.map(d=>d.liveDemoUri.replace(/^\/+|\/+$/g,'')));
