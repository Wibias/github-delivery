import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

test("autonomous watch merge uses the merge driver and waits on unknown merge state", () => {
  const watch = read("references/watch-pr.md");
  assert.match(watch, /merge-pr-driver\.mjs/);
  assert.match(watch, /explicitActions/);
  assert.match(watch, /push_code/);
  assert.match(watch, /pr_session|PR session/);
  assert.match(watch, /github_merge_state_unknown|UNKNOWN/);
});

test("watch uses a single ship decision and respects base-health ownership", () => {
  const watch = read("references/watch-pr.md");
  assert.match(watch, /scripts\/ship-gate\.mjs" OWNER\/REPO N --workflow watch-pr/);
  for (const route of [watch, read("overrides/babysit/SKILL.md"), read("overrides/babysit-pr/SKILL.md")]) {
    assert.match(route, /scripts\/ship-gate\.mjs/);
    assert.doesNotMatch(route, /scripts\/watch-wake-gate\.mjs/);
    assert.match(route, /components\.wake/);
  }
  assert.match(watch, /fix_in_pr[\s\S]+separate_follow_up[\s\S]+investigate/);
});
