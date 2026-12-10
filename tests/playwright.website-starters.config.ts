import { defineConfig } from "@playwright/test";
import { websiteStarterTargets } from "../scripts/website-starters.mjs";
import { fileURLToPath } from "node:url";
import { basename } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const browsers = (await websiteStarterTargets(root))
  .filter(({ dependency }) => dependency === "superdoc")
  .map(({ directory }, index) => {
    const slug = basename(directory).slice("homepage-".length);
    const port = 8790 + index;
    return { directory, slug, port, url: `http://127.0.0.1:${port}/examples/${slug}/` };
  });

export default defineConfig({
  testDir: "./website-starters",
  outputDir: "test-results/website-starters",
  reporter: "list",
  workers: 2,
  timeout: 60_000,
  use: { trace: "retain-on-failure" },
  webServer: browsers.map(({ directory, port, url }) => ({
    command: `npm exec vite -- preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: directory,
    url,
    timeout: 30_000,
  })),
  projects: browsers.map(({ slug, url }) => ({
    name: slug,
    use: { baseURL: url },
  })),
});
