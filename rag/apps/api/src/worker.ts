import { createHash, timingSafeEqual } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { createNeonClient } from "./cf/neon";
import { createR2Client } from "./cf/r2";

interface Env {
	DOCS_BUCKET: R2Bucket;
	DATABASE_URL: string;
	OPENAI_API_KEY: string;
	ANTHROPIC_API_KEY: string;
	INGEST_SERVICE_URL?: string;
	AUTH_TOKEN?: string;
	VISITOR_LIMITER: RateLimit;
	TOTAL_LIMITER: RateLimit;
}

const MAX_QUESTION_LENGTH = 1000;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const CORS_HEADERS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function json(data: unknown, status = 200): Response {
	return Response.json(data, { status, headers: CORS_HEADERS });
}

function bearerToken(request: Request): string {
	return request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
}

// Only the ingest service and the owner's own scripts hold AUTH_TOKEN. Without
// it configured, nobody can use the routes that write chunks.
function isService(request: Request, env: Env): boolean {
	if (!env.AUTH_TOKEN) return false;
	const digest = (value: string) => createHash("sha256").update(value).digest();
	return timingSafeEqual(digest(bearerToken(request)), digest(env.AUTH_TOKEN));
}

// An IPv6 visitor usually controls a whole /64, so count that as one address.
function visitorAddress(request: Request): string {
	const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
	if (!ip.includes(":")) return ip;
	const [head, tail = ""] = ip.split("::");
	const start = head ? head.split(":") : [];
	const end = tail ? tail.split(":") : [];
	const zeros = Array(Math.max(0, 8 - start.length - end.length)).fill("0");
	return [...start, ...zeros, ...end].slice(0, 4).join(":");
}

async function isOverLimit(
	route: "query" | "upload",
	request: Request,
	env: Env,
): Promise<boolean> {
	const visitor = await env.VISITOR_LIMITER.limit({
		key: `${route}:${visitorAddress(request)}`,
	});
	if (!visitor.success) return true;
	return !(await env.TOTAL_LIMITER.limit({ key: route })).success;
}

function tooManyRequests(): Response {
	return json(
		{ error: "Too many requests. Wait a minute, then try again." },
		429,
	);
}

// The browser makes up a random session and keeps it. Only its hash is stored.
function visitorIdFrom(request: Request): string | null {
	const session = bearerToken(request);
	if (!/^[a-f0-9]{64}$/.test(session)) return null;
	return createHash("sha256").update(session).digest("hex");
}

const RAG_SYSTEM_PROMPT = `You are a document analysis assistant. Answer based ONLY on the provided document excerpts.

When citing, use [cite:TARGET_ID] with the target_id from the excerpt label.
Each excerpt has a target_id that points to the exact element (paragraph, table row, comment, or tracked change).
If you cannot answer from the context, say so. Be concise.
Respond in plain text only. No markdown formatting.`;

export default {
	// Runs every hour, from the cron trigger in wrangler.toml.
	async scheduled(_event: ScheduledController, env: Env): Promise<void> {
		const db = createNeonClient(env.DATABASE_URL);
		const expired = await db.listExpiredUploads(1000);
		if (expired.length === 0) return;
		// Files go first: if that fails, the rows remain and the next run retries.
		await createR2Client(env.DOCS_BUCKET).delete(expired.map((d) => d.r2Key));
		await db.deleteDocuments(expired.map((d) => d.id));
		console.log(`[expiry] Deleted ${expired.length} uploads`);
	},

	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "OPTIONS") {
			return new Response(null, { headers: CORS_HEADERS });
		}

		try {
			// POST /api/upload
			if (url.pathname === "/api/upload" && request.method === "POST") {
				if (await isOverLimit("upload", request, env)) return tooManyRequests();
				return handleUpload(request, env);
			}

			if (url.pathname.startsWith("/api/ingest") && !isService(request, env)) {
				return json({ error: "Unauthorized" }, 401);
			}

			// POST /api/ingest — CLI: file + pre-extracted chunks in one shot
			if (url.pathname === "/api/ingest" && request.method === "POST") {
				return handleIngest(request, env);
			}

			// POST /api/ingest/chunks — ingest service callback
			if (url.pathname === "/api/ingest/chunks" && request.method === "POST") {
				return handleIngestChunks(request, env);
			}

			// POST /api/query
			if (url.pathname === "/api/query" && request.method === "POST") {
				if (await isOverLimit("query", request, env)) return tooManyRequests();
				return handleQuery(request, env);
			}

			// GET /api/documents
			if (url.pathname === "/api/documents" && request.method === "GET") {
				const db = createNeonClient(env.DATABASE_URL);
				const visitorId = visitorIdFrom(request);
				const [docs, chunkCount] = await Promise.all([
					db.listDocuments(visitorId),
					db.chunkCount(visitorId),
				]);
				const TIMEOUT_MS = 2 * 60 * 1000;
				const now = Date.now();
				for (const d of docs) {
					if (d.status === "processing") {
						const created = new Date(d.createdAt).getTime();
						if (now - created > TIMEOUT_MS) {
							await db.updateDocumentStatus(d.id, "error");
							d.status = "error";
						}
					}
				}
				return json({
					documents: docs.map((d) => ({
						id: d.id,
						filename: d.filename,
						status: d.status,
						sample: d.isSample,
					})),
					chunkCount,
				});
			}

			// DELETE /api/documents/:id
			const deleteMatch = url.pathname.match(/^\/api\/documents\/(\d+)$/);
			if (deleteMatch && request.method === "DELETE") {
				return handleDeleteDocument(Number(deleteMatch[1]), request, env);
			}

			// GET /api/documents/:id/file
			const fileMatch = url.pathname.match(/^\/api\/documents\/(\d+)\/file$/);
			if (fileMatch && request.method === "GET") {
				return handleDocFile(Number(fileMatch[1]), request, env);
			}

			return json({ error: "Not found" }, 404);
		} catch (err) {
			console.error("Worker error:", err);
			return json({ error: "Internal server error" }, 500);
		}
	},
};

async function handleUpload(request: Request, env: Env): Promise<Response> {
	if (!env.INGEST_SERVICE_URL || !env.AUTH_TOKEN) {
		console.warn("[upload] Set INGEST_SERVICE_URL and AUTH_TOKEN");
		return json({ error: "Uploads are turned off on this server" }, 503);
	}

	const visitorId = visitorIdFrom(request);
	if (!visitorId) {
		return json({ error: "Reload the page, then add the file again" }, 401);
	}

	const tooLarge = () =>
		json({ error: "Upload a file smaller than 10 MB" }, 413);
	// The form adds a little to the file, so this only skips reading a body that
	// cannot fit.
	const bodyBytes = Number(request.headers.get("Content-Length"));
	if (bodyBytes > MAX_UPLOAD_BYTES + 64 * 1024) return tooLarge();

	const formData = await request.formData();
	const file = formData.get("file") as File | null;
	const fileHash = formData.get("hash") as string | null;

	if (!file?.name.endsWith(".docx")) {
		return json({ error: "Upload a .docx file" }, 400);
	}
	if (file.size > MAX_UPLOAD_BYTES) return tooLarge();

	const db = createNeonClient(env.DATABASE_URL);
	const r2 = createR2Client(env.DOCS_BUCKET);

	if (fileHash) {
		const existing = await db.findByHash(fileHash, visitorId);
		if (existing) {
			return json(
				{
					error: "duplicate",
					documentId: existing.id,
					filename: existing.filename,
				},
				409,
			);
		}
	}

	const docId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
	const r2Key = `docs/${docId}-${file.name}`;

	// The row goes first, so the hourly run can find every stored file.
	await db.insertDocument({
		id: docId,
		filename: file.name,
		r2Key,
		status: "processing",
		fileHash,
		visitorId,
	});
	await r2.upload(r2Key, await file.arrayBuffer());

	const ingestUrl = `${env.INGEST_SERVICE_URL}/ingest`;
	console.log(`[upload] Triggering ingest: ${ingestUrl}`);
	try {
		const ingestRes = await fetch(ingestUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${env.AUTH_TOKEN}`,
			},
			body: JSON.stringify({ documentId: docId, filename: file.name }),
		});
		console.log(
			`[upload] Ingest response: ${ingestRes.status} ${await ingestRes.text()}`,
		);
	} catch (err) {
		console.error(`[upload] Ingest webhook failed:`, err);
	}

	return json({
		documentId: docId,
		filename: file.name,
		status: "processing",
	});
}

async function handleIngest(request: Request, env: Env): Promise<Response> {
	const body = (await request.json()) as {
		filename: string;
		file: string;
		chunks: Array<{
			id: string;
			blockId: string;
			targetId: string;
			targetType: string;
			nodeType: string;
			content: string;
			contextType: string;
			metadata: string;
			embedding: number[];
		}>;
	};

	if (!body.filename || !body.chunks?.length) {
		return json({ error: "filename and chunks required" }, 400);
	}

	const db = createNeonClient(env.DATABASE_URL);
	const r2 = createR2Client(env.DOCS_BUCKET);

	const docId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
	const r2Key = `docs/${docId}-${body.filename}`;

	if (body.file) {
		const fileBuffer = Uint8Array.from(atob(body.file), (c) => c.charCodeAt(0));
		await r2.upload(r2Key, fileBuffer.buffer);
	}

	await db.insertDocument({
		id: docId,
		filename: body.filename,
		r2Key,
		status: "ready",
		isSample: true,
	});
	await db.insertChunks(body.chunks.map((c) => ({ ...c, documentId: docId })));

	return json({
		documentId: docId,
		filename: body.filename,
		chunks: body.chunks.length,
	});
}

async function handleIngestChunks(
	request: Request,
	env: Env,
): Promise<Response> {
	const body = (await request.json()) as {
		documentId: number;
		chunks: Array<{
			id: string;
			blockId: string;
			targetId: string;
			targetType: string;
			nodeType: string;
			content: string;
			contextType: string;
			metadata: string;
			embedding: number[];
		}>;
	};

	if (!body.documentId || !body.chunks?.length) {
		return json({ error: "documentId and chunks required" }, 400);
	}

	const db = createNeonClient(env.DATABASE_URL);

	await db.insertChunks(
		body.chunks.map((c) => ({ ...c, documentId: body.documentId })),
	);
	console.log(
		`[ingest/chunks] ${body.chunks.length} chunks inserted for doc ${body.documentId}`,
	);

	await db.updateDocumentStatus(body.documentId, "ready");

	return json({
		documentId: body.documentId,
		chunks: body.chunks.length,
	});
}

async function handleQuery(request: Request, env: Env): Promise<Response> {
	const body = (await request.json()) as { question: string };
	const question =
		typeof body?.question === "string" ? body.question.trim() : "";

	if (!question) {
		return json({ error: "Question required" }, 400);
	}
	if (question.length > MAX_QUESTION_LENGTH) {
		return json(
			{ error: `Ask a question of up to ${MAX_QUESTION_LENGTH} characters` },
			400,
		);
	}

	const embedRes = await fetch("https://api.openai.com/v1/embeddings", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${env.OPENAI_API_KEY}`,
		},
		body: JSON.stringify({
			input: question,
			model: "text-embedding-3-small",
		}),
	});

	if (!embedRes.ok) {
		return json({ error: "Embedding failed" }, 500);
	}

	const embedData = (await embedRes.json()) as {
		data: Array<{ embedding: number[] }>;
	};
	const queryVector = embedData.data[0].embedding;

	const db = createNeonClient(env.DATABASE_URL);
	const chunks = await db.searchChunks(queryVector, visitorIdFrom(request), 8);
	console.log(`[query] pgvector returned ${chunks.length} chunks`);

	if (chunks.length === 0) {
		return json({ answer: "No relevant content found.", citations: [] });
	}

	const context = chunks
		.map(
			(c) =>
				`[target_id: ${c.targetId}] (${c.contextType}, ${c.targetType}, from: ${c.filename})\n${c.content}`,
		)
		.join("\n\n---\n\n");

	const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
	const response = await anthropic.messages.create({
		model: "claude-sonnet-4-6",
		max_tokens: 2048,
		system: RAG_SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: `Document excerpts:\n\n${context}\n\n---\n\nQuestion: ${question}`,
			},
		],
	});

	const rawAnswer =
		response.content[0].type === "text" ? response.content[0].text : "";

	const seen = new Map<string, any>();
	const citations: any[] = [];

	for (const match of rawAnswer.matchAll(/\[cite:([^\]]+)\]/g)) {
		const targetId = match[1];
		if (seen.has(targetId)) continue;
		const chunk = chunks.find((c) => c.targetId === targetId);
		if (!chunk) continue;
		let meta: Record<string, unknown> = {};
		try {
			if (chunk.metadata) meta = JSON.parse(chunk.metadata);
		} catch {}

		const citation = {
			index: citations.length + 1,
			blockId: chunk.blockId,
			targetId: chunk.targetId,
			targetType: chunk.targetType,
			documentId: chunk.documentId,
			filename: chunk.filename,
			snippet: chunk.content.slice(0, 120),
			contextType: chunk.contextType,
			anchoredText: meta.anchoredText,
		};
		seen.set(targetId, citation);
		citations.push(citation);
	}

	const answer = rawAnswer.replace(/\[cite:([^\]]+)\]/g, (_, targetId) => {
		const c = seen.get(targetId);
		return c ? `[${c.index}]` : "";
	});

	return json({ answer, citations });
}

async function handleDeleteDocument(
	id: number,
	request: Request,
	env: Env,
): Promise<Response> {
	const db = createNeonClient(env.DATABASE_URL);
	const r2 = createR2Client(env.DOCS_BUCKET);

	const doc = await db.getDocument(id, visitorIdFrom(request));
	if (!doc) return json({ error: "Not found" }, 404);
	if (doc.isSample) {
		return json({ error: "Sample documents cannot be removed" }, 403);
	}

	// The file goes first: if that fails, the row remains for another try.
	await r2.delete(doc.r2Key);
	// Chunks go with their document.
	await db.deleteDocuments([id]);

	return json({ deleted: true, id });
}

async function handleDocFile(
	id: number,
	request: Request,
	env: Env,
): Promise<Response> {
	const db = createNeonClient(env.DATABASE_URL);
	const doc = isService(request, env)
		? await db.getDocumentForService(id)
		: await db.getDocument(id, visitorIdFrom(request));
	if (!doc) return json({ error: "Not found" }, 404);

	const r2 = createR2Client(env.DOCS_BUCKET);
	const file = await r2.download(doc.r2Key);
	if (!file) return json({ error: "File not found" }, 404);

	const safeFilename = doc.filename.replace(/"/g, "");
	return new Response(file.body, {
		headers: {
			...CORS_HEADERS,
			"Content-Type":
				"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			"Content-Disposition": `inline; filename="${safeFilename}"`,
		},
	});
}
