import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSuperDocClient } from "@superdoc/sdk";
import { runAgent } from "../examples/review-server/agent.mjs";

test("loads the review module and opens the sample DOCX locally", { timeout: 30_000 }, async () => {
  assert.equal(typeof runAgent, "function");
  const input = fileURLToPath(new URL("../public/SuperDoc.docx", import.meta.url));
  const client = createSuperDocClient({ user: { name: "Example test", email: "test@example.com" } });
  try {
    await client.connect();
    const doc = await client.open({ doc: input });
    try {
      const title = await doc.query.match({
        select: { type: "text", pattern: "Mutual Agreement for Document Excellence" },
        require: "first",
      });
      assert.ok(title.items?.length, "The sample DOCX contains its expected title");
    } finally {
      await doc.close({ discard: true });
    }
  } finally {
    await client.dispose();
  }
});
