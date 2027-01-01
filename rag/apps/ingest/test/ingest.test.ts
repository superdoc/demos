import { afterAll, expect, test } from "bun:test";
import { resolve } from "node:path";

const entry = resolve(import.meta.dir, "../index.ts");
const requested = Promise.withResolvers<Request>();
const api = Bun.serve({
	port: 0,
	fetch(request) {
		requested.resolve(request);
		return new Response(null, { status: 404 });
	},
});
const probe = Bun.serve({ port: 0, fetch: () => new Response() });
const port = probe.port;
await probe.stop(true);

const env = {
	...process.env,
	PORT: String(port),
	API_URL: `http://localhost:${api.port}`,
	OPENAI_API_KEY: "test",
};
const service = Bun.spawn(["bun", entry], {
	env: { ...env, AUTH_TOKEN: "service-token" },
	stdout: "ignore",
	stderr: "ignore",
});
afterAll(async () => {
	service.kill();
	await api.stop(true);
});

const ingest = (token?: string) =>
	fetch(`http://localhost:${port}/ingest`, {
		method: "POST",
		headers: token ? { Authorization: `Bearer ${token}` } : {},
		body: JSON.stringify({ documentId: 7, filename: "contract.docx" }),
	});

test("the service does not start without a shared secret", async () => {
	const child = Bun.spawn(["bun", entry], {
		env: { ...env, PORT: "0", AUTH_TOKEN: "" },
		stdout: "ignore",
		stderr: "pipe",
	});
	expect(await child.exited).toBe(1);
	expect(await new Response(child.stderr).text()).toContain("AUTH_TOKEN");
});

test("the service checks the secret and presents it to the API", async () => {
	for (let attempt = 0; attempt < 100; attempt++) {
		const ready = await fetch(`http://localhost:${port}/health`).catch(
			() => null,
		);
		if (ready?.ok) break;
		await Bun.sleep(50);
	}
	expect((await ingest()).status).toBe(401);
	expect((await ingest("wrong")).status).toBe(401);
	expect((await ingest("service-token")).status).toBe(200);
	const request = await requested.promise;
	expect(new URL(request.url).pathname).toBe("/api/documents/7/file");
	expect(request.headers.get("Authorization")).toBe("Bearer service-token");
});
