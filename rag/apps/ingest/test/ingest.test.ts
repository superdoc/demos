import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const entry = resolve(import.meta.dir, "../index.ts");
const requested = Promise.withResolvers<{
	path: string;
	authorization: string | null;
}>();
const api = Bun.serve({
	port: 0,
	fetch(request) {
		// Read the request here: Bun may release it once the handler returns.
		const path = new URL(request.url).pathname;
		requested.resolve({
			path,
			authorization: request.headers.get("Authorization"),
		});
		// Only document 8 has a file, so only it gets as far as extraction.
		return path === "/api/documents/8/file"
			? new Response("not a document")
			: new Response(null, { status: 404 });
	},
});
const temp = await mkdtemp(join(tmpdir(), "rag-ingest-test-"));

const env = {
	...process.env,
	PORT: "0",
	TMPDIR: temp,
	API_URL: `http://localhost:${api.port}`,
	OPENAI_API_KEY: "test",
};
const service = Bun.spawn(["bun", entry], {
	env: { ...env, AUTH_TOKEN: "service-token" },
	stdout: "pipe",
	stderr: "ignore",
});
afterAll(async () => {
	service.kill();
	await service.exited;
	await api.stop(true);
	await rm(temp, { recursive: true, force: true });
});

const stdout = service.stdout.getReader();
const decoder = new TextDecoder();
let output = "";
async function logged(pattern: RegExp): Promise<RegExpMatchArray> {
	for (;;) {
		const match = output.match(pattern);
		if (match) return match;
		const { done, value } = await stdout.read();
		if (done) throw new Error(`The service exited before logging ${pattern}`);
		output += decoder.decode(value, { stream: true });
	}
}
const [, port] = await logged(/localhost:(\d+)\n/);

const ingest = (
	token?: string,
	document = { documentId: 7, filename: "contract.docx" },
) =>
	fetch(`http://localhost:${port}/ingest`, {
		method: "POST",
		headers: token ? { Authorization: `Bearer ${token}` } : {},
		body: JSON.stringify(document),
	});

test("the service does not start without a shared secret", async () => {
	const child = Bun.spawn(["bun", entry], {
		env: { ...env, AUTH_TOKEN: "" },
		stdout: "ignore",
		stderr: "pipe",
	});
	expect(await child.exited).toBe(1);
	expect(await new Response(child.stderr).text()).toContain("AUTH_TOKEN");
});

test("the service checks the secret and presents it to the API", async () => {
	expect((await ingest()).status).toBe(401);
	expect((await ingest("wrong")).status).toBe(401);
	expect((await ingest("service-token")).status).toBe(200);
	expect(await requested.promise).toEqual({
		path: "/api/documents/7/file",
		authorization: "Bearer service-token",
	});
});

test("the uploaded filename is not used as a path", async () => {
	// A file with this name cannot be written: its directory does not exist.
	const document = { documentId: 8, filename: "missing/contract.docx" };
	expect((await ingest("service-token", document)).status).toBe(200);
	await logged(/\[ingest\] Extracting/);
});
