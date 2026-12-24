// Fails on a high/critical production advisory, except for packages on a dated
// allowlist. The cheerio chain (domutils, parse5, ...) has fixed versions that
// are ESM-only and break Jest and cheerio's selectors at runtime (measured
// 2026-12-24: `adapter.isTag is not a function`); cheerio 1.2.0 is the latest
// release. An exception expires, so it cannot outlive the reason for it.
import { execSync } from "node:child_process";

const [tree] = process.argv.slice(2);
const EXPIRES = "2027-02-01";
const ALLOW = new Set([
  "cheerio",
  "cheerio-select",
  "css-select",
  "domutils",
  "htmlparser2",
  "parse5",
  "parse5-htmlparser2-tree-adapter",
  "parse5-parser-stream",
]);
const allow = tree === "backend" && new Date() < new Date(EXPIRES) ? ALLOW : new Set();

let out;
try {
  out = execSync("npm audit --omit=dev --json", {
    cwd: tree,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
} catch (e) {
  out = e.stdout; // npm audit exits non-zero when it finds anything
}
const vulns = Object.entries(JSON.parse(out).vulnerabilities ?? {});
const bad = vulns.filter(([n, v]) => ["high", "critical"].includes(v.severity) && !allow.has(n));
for (const [n, v] of vulns)
  if (allow.has(n) && ["high", "critical"].includes(v.severity))
    console.log(`allowed until ${EXPIRES}: ${n} (${v.severity})`);
if (bad.length) {
  console.error(`high/critical advisories: ${bad.map(([n]) => n).join(", ")}`);
  process.exit(1);
}
