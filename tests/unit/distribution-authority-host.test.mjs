import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { linkFixtureDirectory, tempFixture } from "../helpers/temp-fixture.mjs";
import { buildDistribution, collectRuntimeFiles } from "../../scripts/lib/distribution.mjs";

test("runtime discovery rejects nested links in the Windows project", (t) => {
  const root = tempFixture("gd-dist-linked-host-");
  const host = join(root, "authority-host", "windows", "GitHubDeliveryAuthority");
  mkdirSync(host, { recursive: true });
  const target = tempFixture("gd-dist-unrelated-");
  if (!linkFixtureDirectory(t, target, join(host, "Assets"))) return;
  assert.throws(() => collectRuntimeFiles(root), /runtime payload cannot contain a symlink/);
});

test("release distribution bundles the Windows authority host", () => {
  const root = tempFixture("github-delivery-authority-dist-");
  const host = join(root, "authority-host", "windows", "GitHubDeliveryAuthority");
  mkdirSync(host, { recursive: true });

  writeFileSync(
    join(root, "SKILL.md"),
    "---\nname: github-delivery\ndescription: GitHub shipping skill.\n---\n\nRuntime.\n",
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "github-delivery", version: "0.1.0" }) + "\n",
  );
  writeFileSync(
    join(root, "authority-host", "windows", "README.md"),
    "# Windows authority host\n",
  );
  writeFileSync(
    join(root, "authority-host", "windows", "install.ps1"),
    "dotnet publish\n",
  );
  writeFileSync(
    join(host, "GitHubDeliveryAuthority.csproj"),
    "<Project Sdk=\"Microsoft.NET.Sdk\" />\n",
  );
  writeFileSync(join(host, "Program.cs"), "Console.WriteLine(\"host\");\n");
  for (const dir of ["bin", "obj"]) {
    mkdirSync(join(host, dir, "Release"), { recursive: true });
    writeFileSync(join(host, dir, "Release", "local-build.dll"), "local build");
  }
  mkdirSync(join(root, "scripts", "bin"), { recursive: true });
  writeFileSync(join(root, "scripts", "bin", "helper.mjs"), "export {};\n");

  const result = buildDistribution({
    root,
    out: join(root, "dist"),
    sourceCommit: "a".repeat(40),
  });
  const paths = result.manifest.files.map((file) => file.path);

  assert(paths.includes("authority-host/windows/README.md"));
  assert(paths.includes("authority-host/windows/install.ps1"));
  assert(paths.includes("authority-host/windows/GitHubDeliveryAuthority/GitHubDeliveryAuthority.csproj"));
  assert(paths.includes("authority-host/windows/GitHubDeliveryAuthority/Program.cs"));
  assert(paths.includes("scripts/bin/helper.mjs"));
  assert.deepEqual(paths.filter((path) => path.endsWith("local-build.dll")), []);
});
