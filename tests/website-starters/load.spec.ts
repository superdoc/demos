import { expect, test } from "@playwright/test";

test("opens the example document", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("./");
  expect(response?.ok()).toBe(true);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // The starter only enables export after SuperDoc reports that the document is ready.
  await expect(page.locator("#export")).toBeEnabled({ timeout: 45_000 });
  expect(errors).toEqual([]);
});
