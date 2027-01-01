import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const publicRepositories = new Set(["superdoc/demos", "superdoc/docx-editor", "superdoc/ooxml-dev", "superdoc/docfonts", "superdoc/docx-corpus", "superdoc-dev/word-review-demo"]);

// This repository is public. Each rule names content that only makes sense inside the company.
const rules = [
  { name: "Slack workspace link", pattern: /https?:\/\/(?:(?:app|api)\.slack\.com\/(?!api\/|methods\/)|slack\.com\/(?:archives|app_redirect)|(?!app\.|api\.|docs\.|www\.)[a-z0-9-]+\.slack\.com\/)[^\s)"']*/gi },
  { name: "home directory path", pattern: /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)(?!runner\b)[A-Za-z0-9._-]+[\\/]/g },
  { name: "link to a repository that is not listed as public", pattern: /github\.com[/:]((?:superdoc|superdoc-dev|harbour-enterprises)\/[A-Za-z0-9_.-]+)/gi,
    allowed: (match) => publicRepositories.has(match[1].replace(/\.git$|\.$/g, "").toLowerCase()) },
];

function findings(text) {
  return rules.flatMap(({ name, pattern, allowed }) => [...text.matchAll(pattern)]
    .filter((match) => !allowed?.(match)).map((match) => `${name}: ${match[0]}`));
}

test("internal links and personal paths are recognized", () => {
  const user = ["", "Users", "someone", "project"].join("/");
  for (const text of [
    "https://api.slack" + ".com/apps/A0000000000",
    "https://example-team.slack" + ".com/archives/C0000000000",
    "https://app.slack" + ".com/client/T0000000000",
    user,
    "https://github.com/superdoc/" + "private-repository/blob/main/notes.md",
    "git@github.com:superdoc/" + "private-repository.git",
  ]) assert.equal(findings(text).length, 1, text);
  for (const text of [
    "https://slack.com/api/chat.postMessage",
    "https://docs.slack.dev/reference/methods/chat.postMessage/",
    "https://github.com/superdoc/demos.git",
    "https://github.com/superdoc/docx-editor/issues/1",
    "https://github.com/superdoc-dev/word-review-demo",
    "/home/runner/work/demos",
  ]) assert.deepEqual(findings(text), [], text);
});

test("tracked files contain no internal links or personal paths", () => {
  // -I skips binary files; the empty pattern matches every line of the rest.
  // The s flag keeps lines that end in a carriage return.
  const result = spawnSync("git", ["grep", "-I", "-n", "-e", ""], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  const found = result.stdout.split("\n").flatMap((line) => {
    const [, file, number, text] = line.match(/^(.*?):(\d+):(.*)$/s) ?? [];
    return file ? findings(text).map((finding) => `${file}:${number} ${finding}`) : [];
  });
  assert.deepEqual(found, []);
});
