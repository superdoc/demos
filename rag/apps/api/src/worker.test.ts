import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PGlite, types } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

// The Worker runs its real SQL against an in-process Postgres with pgvector.
const pg = await PGlite.create({
	extensions: { vector },
	// Neon returns BIGINT as a string.
	parsers: { [types.INT8]: (value: string) => value },
});
await pg.exec(
	readFileSync(new URL("../schema.sql", import.meta.url).pathname, "utf8"),
);
mock.module("@neondatabase/serverless", () => ({
	neon:
		() =>
		async (strings: TemplateStringsArray, ...values: unknown[]) =>
			(await pg.sql(strings, ...values)).rows,
}));
const { default: worker } = await import("./worker");

const TOKEN = "service-token";
const files = new Map<string, unknown>();
const bucket = {
	put: async (key: string, data: unknown) => void files.set(key, data),
	get: async (key: string) =>
		files.has(key) ? { body: files.get(key) } : null,
	delete: async (key: string) => void files.delete(key),
};
const configured = {
	DOCS_BUCKET: bucket,
	DATABASE_URL: "postgres://test",
	OPENAI_API_KEY: "openai",
	ANTHROPIC_API_KEY: "anthropic",
	INGEST_SERVICE_URL: "https://ingest.test",
	AUTH_TOKEN: TOKEN,
};

const realFetch = globalThis.fetch;
const outgoing: Array<{ url: string; headers: Headers }> = [];

beforeEach(async () => {
	files.clear();
	outgoing.length = 0;
	await pg.exec("TRUNCATE documents CASCADE");
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		outgoing.push({ url: String(input), headers: new Headers(init?.headers) });
		return Response.json({ status: "processing" });
	}) as typeof fetch;
});
afterAll(async () => {
	globalThis.fetch = realFetch;
	await pg.close();
});

function call(
	method: string,
	path: string,
	{
		token,
		body,
		env = {},
	}: { token?: string; body?: BodyInit; env?: Record<string, unknown> } = {},
) {
	const headers = new Headers();
	if (token) headers.set("Authorization", `Bearer ${token}`);
	return worker.fetch(
		new Request(`https://api.test${path}`, { method, headers, body }),
		{ ...configured, ...env } as never,
	);
}

const chunk = (id: string, content = "Example") => ({
	id,
	blockId: "block",
	targetId: `target-${id}`,
	targetType: "block",
	nodeType: "paragraph",
	content,
	contextType: "body",
	metadata: "{}",
	embedding: Array(1536).fill(0.1),
});

function docx(name = "contract.docx") {
	const form = new FormData();
	form.set("file", new File(["document"], name));
	return form;
}

test("only the service can write documents and chunks", async () => {
	const ingest = JSON.stringify({
		filename: "sample.docx",
		file: btoa("document"),
		chunks: [chunk("sample")],
	});
	for (const token of [undefined, "wrong"]) {
		for (const path of ["/api/ingest", "/api/ingest/chunks"]) {
			expect((await call("POST", path, { token, body: ingest })).status).toBe(
				401,
			);
		}
	}
	// A server without a secret accepts nobody, including an empty token.
	for (const token of [undefined, TOKEN]) {
		const env = { AUTH_TOKEN: undefined };
		expect(
			(await call("POST", "/api/ingest", { token, body: ingest, env })).status,
		).toBe(401);
	}
	expect((await pg.sql`SELECT id FROM documents`).rows).toEqual([]);

	expect(
		(await call("POST", "/api/ingest", { token: TOKEN, body: ingest })).status,
	).toBe(200);
});

test("an upload is handed to the ingest service, which adds its chunks", async () => {
	const response = await call("POST", "/api/upload", { body: docx() });
	expect(response.status).toBe(200);
	const { documentId } = await response.json();
	expect(outgoing[0].url).toBe("https://ingest.test/ingest");
	expect(outgoing[0].headers.get("Authorization")).toBe(`Bearer ${TOKEN}`);

	const body = JSON.stringify({ documentId, chunks: [chunk("uploaded")] });
	expect(
		(await call("POST", "/api/ingest/chunks", { token: TOKEN, body })).status,
	).toBe(200);
	expect((await pg.sql`SELECT status FROM documents`).rows).toEqual([
		{ status: "ready" },
	]);
});

test("uploads are refused when the ingest service is not set up", async () => {
	for (const missing of ["AUTH_TOKEN", "INGEST_SERVICE_URL"]) {
		const response = await call("POST", "/api/upload", {
			body: docx(),
			env: { [missing]: undefined },
		});
		expect(response.status).toBe(503);
	}
	expect(files.size).toBe(0);
	expect((await pg.sql`SELECT id FROM documents`).rows).toEqual([]);
});
