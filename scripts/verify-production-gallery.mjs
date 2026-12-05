import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export function galleryVersion(html) {
  const version = html.match(/<p\s+class="site-version"\s*>SuperDoc v(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)(?=[\s<])/);
  if (!version) throw new Error("Gallery is missing its SuperDoc version label");
  return version[1];
}

export async function verifyProductionGallery({
  expectedHtml,
  expectedPageless,
  fetchImpl = fetch,
  wait = sleep,
  attempts = 30,
  log = console.log,
}) {
  const expected = galleryVersion(expectedHtml);
  let failure;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const url = new URL("https://demos.superdoc.dev/");
      url.searchParams.set("release-check", `${expected}-${Date.now()}-${attempt}`);
      const response = await fetchImpl(url, {
        headers: { "cache-control": "no-cache" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Production gallery returned HTTP ${response.status}`);
      const actual = galleryVersion(await response.text());
      if (actual !== expected) throw new Error(`Production gallery serves SuperDoc ${actual}; expected ${expected}`);
      if (expectedPageless) {
        const site = new URL("/pageless-word-editing/", url);
        const read = path => fetchImpl(new URL(path, site), {
          headers: { "cache-control": "no-cache" },
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        const [page, sample, markdown, card] = await Promise.all(["", "sample.docx", "example.md", "share-v1.png"].map(read));
        if (![page, sample, markdown, card].every(result => result.ok)) throw new Error("Pageless demo or required assets did not load");
        if (/noindex/i.test(page.headers.get("x-robots-tag") ?? "")) throw new Error("Pageless demo has a noindex response");
        const html = await page.text();
        if (!html.includes(`rel="canonical" href="${site.href}"`) || !html.includes('id="editor"') || !html.includes('src="/demo-analytics.js"')) {
          throw new Error("Pageless URL did not serve the editor with the canonical identity and measurement adapter");
        }
        if (!markdown.headers.get("content-type")?.startsWith("text/markdown")
          || !(await markdown.text()).includes("viewOptions: { layout: 'web' }")) {
          throw new Error("Pageless Markdown setup is missing or served with the wrong content type");
        }
        const digest = async result => createHash("sha256").update(Buffer.from(await result.arrayBuffer())).digest("hex");
        if (await digest(sample) !== expectedPageless.sample || await digest(card) !== expectedPageless.card) {
          throw new Error("Pageless sample or share card differs from the release build");
        }
      }
      log(`Verified https://demos.superdoc.dev/ serves SuperDoc ${expected}`);
      return expected;
    } catch (error) {
      failure = error;
      log(`Production verification ${attempt}/${attempts}: ${error.message}`);
      if (attempt < attempts) await wait(10_000);
    }
  }
  throw new Error(`Production gallery verification failed: ${failure?.message}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hash = async name => createHash("sha256").update(await readFile("dist/pageless-word-editing/" + name)).digest("hex");
  await verifyProductionGallery({
    expectedHtml: await readFile("dist/index.html", "utf8"),
    expectedPageless: { sample: await hash("sample.docx"), card: await hash("share-v1.png") },
  });
}
