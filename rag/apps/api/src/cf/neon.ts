import { neon } from "@neondatabase/serverless";

export type DocumentRow = {
	id: number;
	filename: string;
	r2Key: string;
	fileHash: string | null;
	status: string;
	createdAt: string;
	isSample: boolean;
};

// The README and the notice in FileSidebar.tsx also state this period.
export const UPLOAD_LIFETIME_HOURS = 24;

function toDocument(r: Record<string, any>): DocumentRow {
	return {
		id: r.id,
		filename: r.filename,
		r2Key: r.r2_key,
		fileHash: r.file_hash,
		status: r.status,
		createdAt: r.created_at,
		isSample: r.is_sample,
	};
}

export function createNeonClient(databaseUrl: string) {
	const sql = neon(databaseUrl);

	// Every read for a visitor goes through this condition.
	const visibleTo = (visitorId: string | null) =>
		sql`(d.is_sample OR (d.visitor_id = ${visitorId} AND d.created_at > now() - make_interval(hours => ${UPLOAD_LIFETIME_HOURS})))`;

	return {
		async insertDocument(document: {
			id: number;
			filename: string;
			r2Key: string;
			status: string;
			fileHash?: string | null;
			visitorId?: string;
			isSample?: boolean;
		}): Promise<void> {
			const {
				id,
				filename,
				r2Key,
				status,
				fileHash = null,
				visitorId = null,
				isSample = false,
			} = document;
			await sql`INSERT INTO documents (id, filename, r2_key, status, file_hash, visitor_id, is_sample) VALUES (${id}, ${filename}, ${r2Key}, ${status}, ${fileHash}, ${visitorId}, ${isSample})`;
		},

		async findByHash(
			hash: string,
			visitorId: string,
		): Promise<DocumentRow | null> {
			const rows =
				await sql`SELECT d.* FROM documents d WHERE d.file_hash = ${hash} AND ${visibleTo(visitorId)} LIMIT 1`;
			return rows.length === 0 ? null : toDocument(rows[0]);
		},

		async insertChunks(
			chunks: Array<{
				id: string;
				documentId: number;
				blockId: string;
				targetId: string;
				targetType: string;
				nodeType: string;
				content: string;
				contextType: string;
				metadata: string;
				embedding: number[];
			}>,
		): Promise<void> {
			for (const c of chunks) {
				const embeddingStr = `[${c.embedding.join(",")}]`;
				await sql`INSERT INTO chunks (id, document_id, block_id, target_id, target_type, node_type, content, context_type, metadata, embedding) VALUES (${c.id}, ${c.documentId}, ${c.blockId}, ${c.targetId}, ${c.targetType}, ${c.nodeType}, ${c.content}, ${c.contextType}, ${c.metadata}, ${embeddingStr}::vector)`;
			}
		},

		async searchChunks(
			queryEmbedding: number[],
			visitorId: string | null,
			limit = 8,
		): Promise<
			Array<{
				id: string;
				documentId: number;
				filename: string;
				blockId: string;
				targetId: string;
				targetType: string;
				nodeType: string;
				content: string;
				contextType: string;
				metadata: string;
			}>
		> {
			const embeddingStr = `[${queryEmbedding.join(",")}]`;
			const rows = await sql`
				SELECT c.id, c.document_id, d.filename, c.block_id, c.target_id, c.target_type, c.node_type, c.content, c.context_type, c.metadata
				FROM chunks c
				JOIN documents d ON d.id = c.document_id
				WHERE ${visibleTo(visitorId)}
				ORDER BY c.embedding <=> ${embeddingStr}::vector
				LIMIT ${limit}
			`;
			return rows.map((r: any) => ({
				id: r.id,
				documentId: r.document_id,
				filename: r.filename,
				blockId: r.block_id,
				targetId: r.target_id,
				targetType: r.target_type,
				nodeType: r.node_type,
				content: r.content,
				contextType: r.context_type,
				metadata: r.metadata,
			}));
		},

		async listDocuments(visitorId: string | null): Promise<DocumentRow[]> {
			const rows =
				await sql`SELECT d.* FROM documents d WHERE ${visibleTo(visitorId)} ORDER BY d.created_at DESC`;
			return rows.map(toDocument);
		},

		async getDocument(
			id: number,
			visitorId: string | null,
		): Promise<DocumentRow | null> {
			const rows =
				await sql`SELECT d.* FROM documents d WHERE d.id = ${id} AND ${visibleTo(visitorId)} LIMIT 1`;
			return rows.length === 0 ? null : toDocument(rows[0]);
		},

		async getDocumentForService(id: number): Promise<DocumentRow | null> {
			const rows =
				await sql`SELECT d.* FROM documents d WHERE d.id = ${id} LIMIT 1`;
			return rows.length === 0 ? null : toDocument(rows[0]);
		},

		async listExpiredUploads(limit: number): Promise<DocumentRow[]> {
			const rows =
				await sql`SELECT d.* FROM documents d WHERE NOT d.is_sample AND d.visitor_id IS NOT NULL AND d.created_at <= now() - make_interval(hours => ${UPLOAD_LIFETIME_HOURS}) ORDER BY d.created_at LIMIT ${limit}`;
			return rows.map(toDocument);
		},

		async chunkCount(visitorId: string | null): Promise<number> {
			const rows =
				await sql`SELECT COUNT(*) as count FROM chunks c JOIN documents d ON d.id = c.document_id WHERE ${visibleTo(visitorId)}`;
			return Number(rows[0].count);
		},

		async deleteDocuments(ids: number[]): Promise<void> {
			await sql`DELETE FROM documents WHERE id = ANY(${ids})`;
		},

		async updateDocumentStatus(id: number, status: string): Promise<void> {
			await sql`UPDATE documents SET status = ${status} WHERE id = ${id}`;
		},
	};
}
