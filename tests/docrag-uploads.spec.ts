import { expect, test } from "@playwright/test";

test.beforeEach(({}, testInfo) => {
	test.skip(testInfo.project.name !== "docrag", "DocRAG uploads");
});

test("DocRAG keeps one session per browser and offers to remove uploads, not samples", async ({ page }) => {
	const sessions: (string | undefined)[] = [];
	await page.route("**/api/documents", route => {
		sessions.push(route.request().headers().authorization);
		return route.fulfill({
			json: {
				documents: [
					{ id: 1, filename: "sample.docx", status: "ready", sample: true },
					{ id: 2, filename: "contract.docx", status: "ready", sample: false },
				],
				chunkCount: 2,
			},
		});
	});
	await page.goto("/");
	await expect(page.getByText("Only this browser can see files you add.")).toBeVisible();
	const items = page.locator(".file-item");
	await expect(items.filter({ hasText: "contract.docx" }).getByTitle("Remove document")).toHaveCount(1);
	await expect(items.filter({ hasText: "sample.docx" }).getByTitle("Remove document")).toHaveCount(0);

	await page.reload();
	await expect(items).toHaveCount(2);
	expect(sessions[0]).toMatch(/^Bearer [a-f0-9]{64}$/);
	expect(new Set(sessions).size).toBe(1);
});
