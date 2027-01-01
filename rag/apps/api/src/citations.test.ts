import { expect, test } from "bun:test";
import { formatExcerpts, resolveCitations } from "./citations";

const comment = (id: string, documentId: number, filename: string) => ({
	id,
	documentId,
	filename,
	blockId: "0C55E3E6",
	targetId: "4",
	targetType: "comment",
	content: `Comment in ${filename}`,
	contextType: "comment",
	metadata: '{"anchoredText":"reasonable care"}',
});

test("a citation opens the document it came from when comment ids repeat", () => {
	const chunks = [
		comment("1-12", 1, "contract.docx"),
		comment("2-9", 2, "review.docx"),
	];
	expect(formatExcerpts(chunks)).toContain("[excerpt_id: 2-9]");

	const { answer, citations } = resolveCitations(
		"Second [cite:2-9], first [cite:1-12], again [cite:2-9], unknown [cite:x].",
		chunks,
	);
	expect(answer).toBe("Second [1], first [2], again [1], unknown .");
	expect(citations.map((c) => [c.documentId, c.targetId])).toEqual([
		[2, "4"],
		[1, "4"],
	]);
	expect(citations[0].anchoredText).toBe("reasonable care");
});
