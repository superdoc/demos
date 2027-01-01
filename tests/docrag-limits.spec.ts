import { expect, test } from "@playwright/test";

test.beforeEach(({}, testInfo) => {
	test.skip(testInfo.project.name !== "docrag", "DocRAG limits");
});

test("DocRAG keeps showing why an upload was refused and lets the visitor retry it", async ({ page }) => {
	const message = "Too many requests. Wait a minute, then try again.";
	const documents = [{ id: 1, filename: "sample.docx", status: "processing" }];
	let lists = 0;
	let uploads = 0;
	// A document in progress makes the list refresh every three seconds.
	await page.route("**/api/documents", route => {
		lists++;
		return route.fulfill({ json: { documents, chunkCount: 0 } });
	});
	await page.route("**/api/upload", route => {
		uploads++;
		if (uploads === 1) return route.fulfill({ status: 429, json: { error: message } });
		documents.push({ id: 2, filename: "contract.docx", status: "processing" });
		return route.fulfill({ json: { documentId: 2, filename: "contract.docx", status: "processing" } });
	});
	await page.goto("/");
	const file = { name: "contract.docx", mimeType: "application/octet-stream", buffer: Buffer.from("document") };
	const contract = page.locator(".file-item").filter({ hasText: "contract.docx" });

	await page.locator('input[type="file"]').setInputFiles(file);
	await expect(contract).toContainText(message);
	// The reason must not squeeze out the name of the file it is about.
	expect((await contract.getByText("contract.docx").boundingBox())?.width).toBeGreaterThan(50);
	const before = lists;
	await expect.poll(() => lists, { timeout: 10_000 }).toBeGreaterThan(before + 1);
	await expect(contract).toContainText(message);

	await page.locator('input[type="file"]').setInputFiles(file);
	await expect(contract).toContainText("Processing...");
	await expect(contract).toHaveCount(1);
	expect(uploads).toBe(2);
});
