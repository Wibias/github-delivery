import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("issue breakdown names verified parents and omits absent parent sections", () => {
  const source = readFileSync(new URL("../../references/issue-workflows.md", import.meta.url), "utf8");
  const section = source.split("## Issue Breakdown Workflow")[1].split("## Triage Workflow")[0];
  assert.match(section, /Parent \(only when an existing parent issue is verified/);
  assert.match(section, /include its title followed by its tracker reference/);
  assert.match(section, /otherwise omit the section/);
  assert.match(section, /owner\/repo#123/);
  assert.match(section, /task list/);
  assert.match(section, /Blocked by/);
  assert.match(section, /create_issue/);
});
