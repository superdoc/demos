import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { buildChunks, extractDocument } from "@docrag/shared";

test("extraction keeps comments and tracked changes apart from the body text", async () => {
	const extraction = await extractDocument(
		resolve(import.meta.dir, "../../../docs/demo-nexus-contract.docx"),
	);
	expect(extraction.trackChanges.map((c) => [c.type, c.excerpt])).toEqual([
		["replacement", "10 percent discount → 15 percent discount"],
		["replacement", "sixty days → ninety days"],
	]);
	expect(extraction.comments.map((c) => c.anchoredText)).toEqual([
		"reasonable care",
		"total liability under this Agreement shall not exceed",
	]);
	expect(extraction.blocks.some((b) => b.text.includes("discount10"))).toBe(
		false,
	);

	const types = buildChunks(extraction).map((c) => c.targetType);
	expect(types.filter((t) => t === "track-change")).toHaveLength(2);
	expect(types.filter((t) => t === "comment")).toHaveLength(2);
}, 30_000);
