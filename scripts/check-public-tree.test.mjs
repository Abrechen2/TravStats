import assert from "node:assert/strict";
import { test } from "node:test";
import { findViolations, parseDenylist, privateAddresses } from "./check-public-tree.mjs";

const files = (map) => [Object.keys(map), (p) => map[p] ?? ""];

test("a tracked agent file, spec or local note fails even when .gitignore covers it", () => {
  const [paths, read] = files({
    "CLAUDE.md": "",
    "backend/CLAUDE.local.md": "",
    "AGENTS.md": "",
    ".claude/agents/ts-worker.md": "",
    "docs/superpowers/specs/x.md": "",
    "handovers/2026-12-01/UEBERGABE.md": "",
    "notes.local.txt": "",
    "PENTEST_FINDINGS.md": "",
  });
  assert.equal(findViolations(paths, read, null).length, paths.length);
});

test("product files with look-alike names pass", () => {
  const [paths, read] = files({
    "backend/src/services/travplan/routeHandover.ts": "",
    "backend/src/services/sharing/__tests__/receivedTrips.local.test.ts": "",
    "frontend/src/lib/__tests__/format.local.test.ts": "",
    ".github/workflows/claude.yml": "",
    "docs/adr/0001-api-response-shape.md": "",
  });
  assert.deepEqual(findViolations(paths, read, null), []);
});

test("a private address in product code fails; tests, SVGs and listed files may carry one", () => {
  assert.deepEqual(privateAddresses("backend/src/x.ts", 'url = "http://192.168.7.5:3010"'), [
    "192.168.7.5",
  ]);
  assert.deepEqual(privateAddresses("backend/src/x.ts", "ip 172.20.0.1 and 10.1.2.3"), [
    "172.20.0.1",
    "10.1.2.3",
  ]);
  assert.deepEqual(privateAddresses("backend/src/__tests__/x.test.ts", "10.0.0.1"), []);
  assert.deepEqual(privateAddresses("frontend/public/flags/x.svg", "M10.0.0.5"), []);
  assert.deepEqual(privateAddresses("backend/src/utils/trustProxy.ts", "10.0.0.0"), []);
  // Public, out-of-range or version-like numbers are not private addresses.
  assert.deepEqual(privateAddresses("a.ts", "8.8.8.8 172.32.0.1 10.82.642.546 v110.0.0.1"), []);
});

test("a denylisted term fails at a word boundary, case-insensitively, and never echoes the term", () => {
  const deny = parseDenylist("# names\nJane Roe\nQX7K2M\n!LICENSE\n");
  const [paths, read] = files({
    "a.test.ts": 'companions: ["jane roe"]',
    "b.ts": "ref QX7K2MZ", // longer token: not the code
    LICENSE: "Copyright Jane Roe",
  });
  const out = findViolations(paths, read, deny);
  assert.deepEqual(out, ["a.test.ts: contains the term on denylist line-entry 1"]);
  assert.ok(!out.join("\n").toLowerCase().includes("jane"));
});
