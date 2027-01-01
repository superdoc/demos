export type RetrievedChunk = {
	id: string;
	documentId: number;
	filename: string;
	blockId: string;
	targetId: string;
	targetType: string;
	content: string;
	contextType: string;
	metadata: string;
};

export type Citation = Pick<
	RetrievedChunk,
	| "blockId"
	| "targetId"
	| "targetType"
	| "documentId"
	| "filename"
	| "contextType"
> & { index: number; snippet: string; anchoredText?: unknown };

/**
 * Excerpts are labelled with the chunk id, which is unique across documents.
 * Comment ids are not: two files can both contain comment "4".
 */
export function formatExcerpts(chunks: RetrievedChunk[]): string {
	return chunks
		.map(
			(c) =>
				`[excerpt_id: ${c.id}] (${c.contextType}, ${c.targetType}, from: ${c.filename})\n${c.content}`,
		)
		.join("\n\n---\n\n");
}

/** Turns the [cite:EXCERPT_ID] markers in an answer into numbered citations. */
export function resolveCitations(rawAnswer: string, chunks: RetrievedChunk[]) {
	const seen = new Map<string, Citation>();
	const citations: Citation[] = [];

	for (const match of rawAnswer.matchAll(/\[cite:([^\]]+)\]/g)) {
		const excerptId = match[1];
		if (seen.has(excerptId)) continue;
		const chunk = chunks.find((c) => c.id === excerptId);
		if (!chunk) continue;
		let meta: Record<string, unknown> = {};
		try {
			if (chunk.metadata) meta = JSON.parse(chunk.metadata);
		} catch {}

		const citation: Citation = {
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
		seen.set(excerptId, citation);
		citations.push(citation);
	}

	const answer = rawAnswer.replace(/\[cite:([^\]]+)\]/g, (_, excerptId) => {
		const c = seen.get(excerptId);
		return c ? `[${c.index}]` : "";
	});

	return { answer, citations };
}
