export function renderDistributionMetadata(version) {
  return `license: MIT
compatibility: Requires Node.js 22, 24, or 26, git, GitHub network access, and an authenticated gh or brokered connector for writes.
metadata:
  author: Wibias
  version: "${version}"
  repository: "https://github.com/Wibias/github-delivery"
`;
}

// Removes only the exact block that packaging appends, so any other frontmatter
// still counts toward the authored-size budget.
export function withoutDistributionMetadata(source) {
  const text = String(source).replace(/\r\n?/g, "\n");
  const end = text.startsWith("---\n") ? text.indexOf("\n---", 4) : -1;
  if (end === -1) return text;
  const frontmatter = text.slice(0, end + 1);
  const version = frontmatter.match(/^ {2}version: "([0-9A-Za-z.+-]{1,64})"$/m)?.[1];
  const block = renderDistributionMetadata(version);
  if (!frontmatter.endsWith(`\n${block}`)) return text;
  return frontmatter.slice(0, -block.length) + text.slice(end + 1);
}
