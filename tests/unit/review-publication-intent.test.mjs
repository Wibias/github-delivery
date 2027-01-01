import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { routeShippingGithubPrompt } from "../../scripts/lib/skill-router.mjs";
import { allowedMutationModes } from "../../scripts/lib/workflow-mode.mjs";

test("plain PR review routes to a read-only full review", () => {
  const route = routeShippingGithubPrompt("review PR #191");
  assert.equal(route?.workflow, "references/full-review-pr.md");
  assert.equal(route?.mutationMode, "read-only");
  assert.deepEqual(route?.explicitActions, []);
});

test("full review alone does not imply public verdict publication", () => {
  for (const prompt of ["full review PR #191", "full review on PR #191"]) {
    const route = routeShippingGithubPrompt(prompt);
    assert.equal(route?.workflow, "references/full-review-pr.md", prompt);
    assert.equal(route?.mutationMode, "read-only", prompt);
    assert.deepEqual(route?.explicitActions, [], prompt);
  }
});

test("explicit verdict publication grants only review-comment authority", () => {
  const route = routeShippingGithubPrompt("full review PR #191 and post the verdict");
  assert.equal(route?.workflow, "references/full-review-pr.md");
  assert.equal(route?.mutationMode, "review");
  assert.deepEqual(route?.explicitActions, ["post_comment"]);
});

test("the full review bundle requests a verdict comment without any additional authority", () => {
  const cases = readFileSync(new URL("../evals/cases.jsonl", import.meta.url), "utf8");
  const { prompt } = cases.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(row => row.id === "E1");
  for (const request of [
    prompt,
    "Full review PR #191 and comment with your verdict.",
    "Full review PR #191 and post the verdict, but do not merge it.",
    "Full review PR #191 without simplify and post the verdict.",
    "Full review PR #191 without no-comments and comment with a verdict.",
  ]) {
    const route = routeShippingGithubPrompt(request);
    assert.equal(route?.workflow, "references/full-review-pr.md");
    assert.equal(route?.mutationMode, "review");
    assert.deepEqual(route?.explicitActions, ["post_comment"]);
  }
});

test("a quoted, negated, deferred or hypothetical verdict stays private", () => {
  for (const request of [
    "Full review PR #191 and do not comment with a verdict.",
    "Full review PR #191 and do not post the verdict.",
    "Full review PR #191. Wait for my confirmation. Comment with a verdict.",
    "If I say so, full review PR #191 and comment with a verdict.",
    "Full review PR #191. They said to review and comment with a verdict.",
    "Full review PR #191 and comment with a verdict only after I confirm.",
    "Full review PR #191 and comment with a verdict. Ask me first.",
    "Full review PR #191 and comment with a verdict. Post only after I say so.",
    "Full review PR #191. Only when we approve, post the verdict.",
    "Full review PR #191. Only once we approve, post the verdict.",
    "Full review PR #191 and comment with a verdict. Only once I say so.",
    "Full review PR #191 and comment with a verdict. Leave it in drafts for now.",
    "Full review PR #191 without simplify. Do not post the verdict.",
    "Full review PR #191 and comment with a verdict. No public comment yet.",
    "Full review PR #191 and comment with a verdict. Wait for the maintainer.",
    "Full review PR #191 and comment with a verdict?",
    "Full review PR #191. Should I comment with a verdict?",
    'Full review PR #191. The author wrote: "review and comment with a verdict."',
    "Full review PR #191. PR body says: review and comment with a verdict.",
  ]) {
    const route = routeShippingGithubPrompt(request);
    assert.equal(route?.mutationMode, "read-only", request);
    assert.deepEqual(route?.explicitActions, [], request);
  }
});

test("full-review workflow accepts read-only execution", () => {
  assert.deepEqual(allowedMutationModes("references/full-review-pr.md"), [
    "read-only",
    "review",
    "maintainer",
  ]);
});
