// Fail on any high/critical production advisory.
import { execFileSync } from "node:child_process";

const [tree] = process.argv.slice(2);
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
  if (roots.length) bad.push(`${name} (${roots.map((r) => r.url).join(", ")})`);
}
if (bad.length) fail(`high/critical advisories: ${bad.join("; ")}`);
