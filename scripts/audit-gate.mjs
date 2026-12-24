// Fails on a high/critical production advisory, except for advisories on a dated
// allowlist (by GHSA id, backend only). The cheerio chain (domutils, parse5, ...)
// has fixed versions that are ESM-only and break Jest and cheerio's selectors at
// runtime (measured 2026-12-24: `adapter.isTag is not a function`); cheerio 1.2.0
// is the latest release. An exception expires, so it cannot outlive its reason.
import { execFileSync } from "node:child_process";

const [tree] = process.argv.slice(2);
const EXPIRES = "2027-02-01";
const ALLOWED_ADVISORIES = new Set([
  "GHSA-42h4-gpjh-8xhf",
  "GHSA-67qx-9g9r-35qr",
  "GHSA-wp8c-jm64-5g84",
]);
const allow = tree === "backend" && new Date() < new Date(EXPIRES) ? ALLOWED_ADVISORIES : new Set();
const SEVERE = ["high", "critical"];

function fail(message) {
  console.error(`audit-gate: ${message}`);
  process.exit(1);
}

let out;
try {
  out = execFileSync("npm", ["audit", "--omit=dev", "--json"], {
    cwd: tree,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
} catch (e) {
  out = e.stdout; // npm audit exits non-zero when it finds anything
}
let report;
try {
  report = JSON.parse(out);
} catch {
  fail("npm audit printed no JSON");
}
if (report.error) fail(`npm audit error: ${JSON.stringify(report.error)}`);
if (!report.vulnerabilities || typeof report.vulnerabilities !== "object")
  fail("report has no vulnerabilities object");

// A package is severe through its root advisories (object entries of `via`);
// string entries only point at another package, so they carry no advisory.
const bad = [];
for (const [name, vuln] of Object.entries(report.vulnerabilities)) {
  if (!SEVERE.includes(vuln.severity)) continue;
  const roots = vuln.via.filter((v) => typeof v === "object" && SEVERE.includes(v.severity));
  const open = roots.filter((r) => !allow.has(String(r.url).split("/").pop()));
  if (open.length) bad.push(`${name} (${open.map((r) => r.url).join(", ")})`);
  else if (roots.length) console.log(`allowed until ${EXPIRES}: ${name}`);
}
if (bad.length) fail(`high/critical advisories: ${bad.join("; ")}`);
