import { afterAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PGlite, types } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import worker from "./worker";

// The Worker runs its real SQL against an in-process Postgres with pgvector. The
// Neon driver stays real: its HTTP requests are answered below, values as text.
const text = (value: unknown) => String(value);
const INT8_ARRAY = 1016;
const pg = await PGlite.create({ extensions: { vector } });
await pg.exec(
	readFileSync(new URL("../schema.sql", import.meta.url).pathname, "utf8"),
);
async function answerNeon(body: string) {
	const { query, params } = JSON.parse(body);
	const result = await pg.query(query, params, {
		rowMode: "array",
		parsers: { [types.INT8]: text, [types.BOOL]: text },
		serializers: {
			[types.BOOL]: text,
			[types.INT4]: text,
			[types.INT8]: text,
			[INT8_ARRAY]: text,
		},
	});
	return Response.json({
		fields: result.fields,
		rows: result.rows,
		rowCount: result.rows.length,
		command: "",
	});
}

const TOKEN = "service-token";
const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);
const files = new Map<string, unknown>();
const bucket = {
	put: async (key: string, data: unknown) => void files.set(key, data),
	get: async (key: string) =>
		files.has(key) ? { body: files.get(key) } : null,
	delete: async (keys: string | string[]) => {
		for (const key of [keys].flat()) files.delete(key);
	},
};
const counts = new Map<string, number>();
const limiter = (limit: number) => ({
	limit: async ({ key }: { key: string }) => {
		const id = `${limit}/${key}`;
		counts.set(id, (counts.get(id) ?? 0) + 1);
		return { success: (counts.get(id) ?? 0) <= limit };
	},
});
const configured = {
	DOCS_BUCKET: bucket,
	DATABASE_URL: "postgres://user:password@db.neon.test/docrag",
	OPENAI_API_KEY: "openai",
	ANTHROPIC_API_KEY: "anthropic",
	INGEST_SERVICE_URL: "https://ingest.test",
	AUTH_TOKEN: TOKEN,
	VISITOR_LIMITER: limiter(10),
	TOTAL_LIMITER: limiter(60),
};

const realFetch = globalThis.fetch;
const outgoing: Array<{ url: string; body: string; headers: Headers }> = [];

beforeEach(async () => {
	files.clear();
	counts.clear();
	outgoing.length = 0;
	await pg.exec("TRUNCATE documents CASCADE");
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.includes("neon.test")) return answerNeon(String(init?.body));
		outgoing.push({
			url,
			body: String(init?.body),
			headers: new Headers(init?.headers),
		});
		if (url.includes("api.openai.com")) {
			return Response.json({ data: [{ embedding: Array(1536).fill(0.1) }] });
		}
		if (url.endsWith("/v1/messages")) {
			return Response.json({
				content: [{ type: "text", text: "Answer [cite:target-alice-1]" }],
			});
		}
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
		token = ALICE,
		body,
		ip = "203.0.113.1",
		env = {},
	}: {
		token?: string;
		body?: BodyInit;
		ip?: string;
		env?: Record<string, unknown>;
	} = {},
) {
	const headers = new Headers({ "CF-Connecting-IP": ip });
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
	for (const token of ["", "wrong", ALICE]) {
		for (const path of ["/api/ingest", "/api/ingest/chunks"]) {
			expect((await call("POST", path, { token, body: ingest })).status).toBe(
				401,
			);
		}
	}
	// A server without a secret accepts nobody, including an empty token.
	for (const token of ["", TOKEN]) {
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

const ask = (ip: string, question = "") =>
	call("POST", "/api/query", { ip, body: JSON.stringify({ question }) });

test("one visitor cannot use up the demo for the others", async () => {
	for (let i = 0; i < 10; i++) {
		expect((await ask("2001:db8::1")).status).toBe(400);
	}
	expect((await ask("2001:db8::1")).status).toBe(429);
	// Another address in the same /64 is the same visitor.
	expect((await ask("2001:db8:0:0:ffff::2")).status).toBe(429);
	expect((await ask("2001:db8:0:1::1")).status).toBe(400);
	expect((await ask("203.0.113.9")).status).toBe(400);
	// Uploads have their own allowance.
	expect(
		(await call("POST", "/api/upload", { ip: "2001:db8::1", body: docx() }))
			.status,
	).toBe(200);
});

test("all visitors together have a limit", async () => {
	for (let i = 0; i < 60; i++) {
		expect((await ask(`203.0.113.${i}`)).status).toBe(400);
	}
	expect((await ask("203.0.113.200")).status).toBe(429);
});

test("long questions and large files are refused before they cost anything", async () => {
	expect((await ask("203.0.113.1", "a".repeat(1001))).status).toBe(400);
	const body = new FormData();
	body.set("file", new File([new Uint8Array(10 * 1024 * 1024 + 1)], "a.docx"));
	expect((await call("POST", "/api/upload", { body })).status).toBe(413);
	// A declared length that cannot fit is refused without reading the body.
	const declared = new Request("https://api.test/api/upload", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${ALICE}`,
			"Content-Length": String(11 * 1024 * 1024),
		},
		body: "unread",
	});
	expect((await worker.fetch(declared, configured as never)).status).toBe(413);
	expect(declared.bodyUsed).toBe(false);
	expect(outgoing).toEqual([]);
	expect(files.size).toBe(0);
});

async function addSample() {
	const body = JSON.stringify({
		filename: "sample.docx",
		file: btoa("sample"),
		chunks: [chunk("sample", "Sample text")],
	});
	return (await call("POST", "/api/ingest", { token: TOKEN, body })).json();
}

async function upload(token: string, id: string, content: string) {
	const added = await call("POST", "/api/upload", { token, body: docx() });
	const { documentId } = await added.json();
	const body = JSON.stringify({ documentId, chunks: [chunk(id, content)] });
	await call("POST", "/api/ingest/chunks", { token: TOKEN, body });
	return documentId as number;
}

const list = async (token: string) =>
	(await call("GET", "/api/documents", { token })).json();

test("a visitor reaches the samples and their own uploads only", async () => {
	const sample = await addSample();
	const contract = await upload(ALICE, "alice-1", "Alice's contract");

	expect(await list(ALICE)).toEqual({
		documents: [
			{
				id: String(contract),
				filename: "contract.docx",
				status: "ready",
				sample: false,
			},
			{
				id: String(sample.documentId),
				filename: "sample.docx",
				status: "ready",
				sample: true,
			},
		],
		chunkCount: 2,
	});
	for (const token of [BOB, "", "short"]) {
		const visible = await list(token);
		expect(visible.chunkCount).toBe(1);
		expect(visible.documents.map((d: any) => d.filename)).toEqual([
			"sample.docx",
		]);
	}

	const file = `/api/documents/${contract}/file`;
	expect((await call("GET", file)).status).toBe(200);
	expect((await call("GET", file, { token: BOB })).status).toBe(404);
	expect((await call("GET", file, { token: "" })).status).toBe(404);
	// The ingest service reads the upload to extract it.
	expect((await call("GET", file, { token: TOKEN })).status).toBe(200);
});

test("answers use the samples and the visitor's own uploads only", async () => {
	await addSample();
	await upload(ALICE, "alice-1", "Alice's contract");
	const question = JSON.stringify({ question: "What is the fee?" });
	const prompt = () => outgoing.at(-1)?.body;

	const own = await (
		await call("POST", "/api/query", { body: question })
	).json();
	expect(prompt()).toContain("Alice's contract");
	expect(own.citations).toHaveLength(1);

	const other = await (
		await call("POST", "/api/query", { token: BOB, body: question })
	).json();
	expect(prompt()).toContain("Sample text");
	expect(prompt()).not.toContain("Alice's contract");
	expect(other.citations).toEqual([]);
});

test("visitors remove their own uploads and nothing else", async () => {
	const sample = await addSample();
	const contract = await upload(ALICE, "alice-1", "Alice's contract");
	const remove = async (id: number, token: string) =>
		(await call("DELETE", `/api/documents/${id}`, { token })).status;
	expect(await remove(contract, BOB)).toBe(404);
	expect(await remove(sample.documentId, ALICE)).toBe(403);
	expect(files.size).toBe(2);
	expect(await remove(contract, ALICE)).toBe(200);
	expect(files.size).toBe(1);
});

test("the same file is a duplicate only for the visitor who added it", async () => {
	const add = async (token: string) => {
		const body = docx();
		body.set("hash", "same-file");
		return (await call("POST", "/api/upload", { token, body })).status;
	};
	expect(await add(ALICE)).toBe(200);
	expect(await add(ALICE)).toBe(409);
	expect(await add(BOB)).toBe(200);
});

test("a storage failure never leaves a file that nothing will delete", async () => {
	const contract = await upload(ALICE, "alice-1", "Alice's contract");
	const fail = async () => {
		throw new Error("storage is down");
	};
	const env = { DOCS_BUCKET: { ...bucket, put: fail, delete: fail } };
	const path = `/api/documents/${contract}`;
	await call("DELETE", path, { env }).catch(() => {});
	// The document is still there, so the visitor or the hourly run can retry.
	expect((await list(ALICE)).documents).toHaveLength(1);
	expect((await call("DELETE", path)).status).toBe(200);
	expect(files.size).toBe(0);

	await call("POST", "/api/upload", { body: docx(), env }).catch(() => {});
	expect((await pg.sql`SELECT filename FROM documents`).rows).toHaveLength(1);
});

test("an upload needs a session", async () => {
	const options = { token: "", body: docx() };
	expect((await call("POST", "/api/upload", options)).status).toBe(401);
	expect(files.size).toBe(0);
});

test("uploads disappear after a day and the hourly run deletes them", async () => {
	await addSample();
	const old = await upload(ALICE, "alice-1", "Old");
	await upload(ALICE, "alice-2", "New");
	await pg.sql`UPDATE documents SET created_at = now() - interval '25 hours' WHERE id = ${old} OR is_sample`;
	// Documents from before uploads had an owner are hidden, not deleted.
	await pg.sql`INSERT INTO documents (id, filename, r2_key, created_at) VALUES (1, 'earlier.docx', 'docs/1', now() - interval '90 days')`;

	expect((await call("GET", `/api/documents/${old}/file`)).status).toBe(404);
	expect((await list(ALICE)).documents).toHaveLength(2);

	await worker.scheduled({} as never, configured as never);
	const left = await pg.sql`SELECT filename FROM documents ORDER BY filename`;
	expect(left.rows).toEqual([
		{ filename: "contract.docx" },
		{ filename: "earlier.docx" },
		{ filename: "sample.docx" },
	]);
	expect(files.size).toBe(2);
});
