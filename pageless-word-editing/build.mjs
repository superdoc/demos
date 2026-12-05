import { cp, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const source = new URL('./public/', import.meta.url);
const output = new URL('./dist/', import.meta.url);
const sdk = new URL('./node_modules/superdoc/', import.meta.url);
const engine = new URL('./node_modules/@superdoc/docx-engine/package.json', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('package.json', sdk), 'utf8'));
const { version: engineVersion } = JSON.parse(await readFile(engine, 'utf8'));

await rm(output, { recursive: true, force: true });
await cp(source, output, { recursive: true });
await mkdir(new URL('vendor/', output));
for (const filename of ['superdoc.min.js', 'superdoc.min.css']) {
  await copyFile(new URL('dist-cdn/' + filename, sdk), new URL('vendor/' + filename, output));
}
await copyFile(new URL('LICENSE', sdk), new URL('vendor/LICENSE', output));
for (const filename of ['index.html', 'example.md']) {
  const target = new URL(filename, output);
  const text = await readFile(target, 'utf8');
  await writeFile(target, text.replaceAll('SUPERDOC_BUILD_VERSION', version)
    .replaceAll('DOCX_ENGINE_BUILD_VERSION', engineVersion));
}
