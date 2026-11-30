import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { historyLines, loadNames, nameCandidates, scanText } from "./guard.mjs";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
// Fictional names stand in for the real lists, which are hashes only.
const FAKE = new Map([
  [sha256("acme widget works"), "brand data"],
  [sha256("acmewidgets com"), "brand data"],
  [sha256("phone:5550101234"), "brand data"],
  [sha256("blue heron ops"), "internal name"],
]);
// Every planted string is built from parts, so this file does not trip the guard it tests.
const j = (sep, ...parts) => parts.join(sep);

test("a brand name is found in any casing and punctuation", () => {
  assert.equal(scanText("a.md", "Built for ACME Widget-Works, Inc.", FAKE).length, 1);
});

test("an internal app id is found however it is joined", () => {
  for (const id of ["blue-heron-ops", "Blue Heron Ops", "blue_heron_ops"]) {
    assert.match(scanText("a.ts", `createInngestApp({ id: "${id}" })`, FAKE)[0] ?? "", /internal name/, id);
  }
});

test("a private instance host is found", () => {
  assert.match(scanText("a.ts", `const url = "https://chat.${j(".", "practical", "works")}";`, FAKE)[0], /private host/);
});

test("a ticket reference is found, and a standard that looks like one is not", () => {
  assert.match(scanText("a.ts", `// see ${j("-", "OPS", "42")}`, FAKE)[0], /ticket reference/);
  assert.deepEqual(scanText("a.ts", "UTF-8 and RFC-6455", FAKE), []);
});

test("a vault path, a vault tool name and a ledger id are found", () => {
  const lines = [`read ${j("/", "engineering", "canon", "a-note.md")}`, `call ${j("_", "factory", "get", "canon")}`, `from ${j("_", "led", "0057")}`];
  const names = ["vault path", "vault tool name", "ledger id"];
  lines.forEach((line, i) => assert.match(scanText("a.md", line, FAKE)[0] ?? "", new RegExp(names[i]), line));
});

test("an Inngest signing key is found, and a stub value is not", () => {
  assert.match(scanText("a.ts", `key ${j("-", "signkey", "prod", "0123456789abcdef0123")}`, FAKE)[0], /Inngest signing key/);
  assert.deepEqual(scanText("a.ts", 'INNGEST_SIGNING_KEY: "stub-signing-key"', FAKE), []);
});

test("a brand domain is found", () => {
  assert.match(scanText("a.ts", 'const url = "https://acmewidgets.com/leads";', FAKE)[0], /brand data/);
});

test("a brand phone is found however it is written", () => {
  for (const p of ["+1 (555) 010-1234", "555.010.1234", "15550101234"]) {
    assert.equal(scanText("a.md", `call ${p}`, FAKE).length, 1, p);
  }
});

test("a finding names a hash prefix, never the matched text", () => {
  const [hit] = scanText("a.md", "acme widget works", FAKE);
  assert.doesNotMatch(hit, /acme/i);
});

test("ordinary text is clean, the declared event name too", () => {
  for (const line of ["The client reads companies, people and opportunities.", 'export const DECLARED_EVENT = "factory/inngest.declared";']) {
    assert.deepEqual(scanText("a.md", line, FAKE), [], line);
  }
});

test("a run longer than the name still matches inside it", () => {
  assert.ok(nameCandidates("we work with acme widget works daily").has("acme widget works"));
});

test("a LAN address or an mDNS host is found", () => {
  const ip = (...octets) => octets.join(".");
  const lines = [`base: http://${ip(10, 0, 4, 12)}:3000`, `host ${ip(192, 168, 1, 20)}`, `at ${ip(172, 20, 0, 5)}`, `ssh ${j(".", "box", "local")}`];
  for (const line of lines) {
    assert.equal(scanText("a.md", line, FAKE).length, 1, line);
  }
});

test("public addresses and ordinary dotted words are clean", () => {
  for (const line of ["8.8.8.8", "version 10.2.3", "the .localeCompare call", "chat.example.com"]) {
    assert.deepEqual(scanText("a.md", line, FAKE), [], line);
  }
});

test("the shipped hash lists are well formed, non-empty and labelled", () => {
  const names = loadNames();
  const labels = new Set(names.values());
  assert.ok(names.size > 0);
  assert.deepEqual([...labels].sort(), ["brand data", "internal name"]);
});

test("history keeps every commit message, even one after a skipped guard-file diff", () => {
  const ref = j("-", "OPS", "42");
  const log = [
    "commit 1111", "add the guard", "diff --git a/scripts/guard.mjs b/scripts/guard.mjs", `+// matches ${j("-", "ABC", "1")}`,
    "commit 2222", `ship it, ${ref}`, "diff --git a/src/a.ts b/src/a.ts", "+const x = 1;",
  ].join("\n");
  const kept = historyLines(log);
  assert.match(kept, new RegExp(ref));
  assert.doesNotMatch(kept, new RegExp(j("-", "ABC", "1")));
  assert.match(scanText("history", kept, FAKE)[0] ?? "", /ticket reference/);
});
