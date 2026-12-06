// The list step's binding is declared by the email artifacts package.
//
// The account scope gate of this flow is drawn through the binding
// "@cinatra-ai/email-outreach-agent:list-picker". The email artifacts package
// declares that binding, with its params and its component, and ships the
// component. The host manifest generator refuses two declarations of one
// binding that differ, so this package names the binding in its flow and
// declares none of its own.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const LIST_PICKER_ID = "@cinatra-ai/email-outreach-agent:list-picker";

test("this package declares no binding of the list step", () => {
  assert.deepEqual((pkg.cinatra?.fieldRenderers ?? []).filter((r) => r.id === LIST_PICKER_ID), []);
});

test("this package declares no field renderer component", () => {
  assert.deepEqual((pkg.cinatra?.fieldRenderers ?? []).filter((r) => r.component !== undefined), []);
});

test("the flow still names the binding for its account scope gate", () => {
  const text = JSON.stringify(oas);
  assert.ok(text.includes(`"renderer":"${LIST_PICKER_ID}"`), "no gate step names the list step's binding");
  assert.ok(text.includes(`"accountScope":"${LIST_PICKER_ID}"`), "the gate does not draw accountScope with the binding");
});

// The generate step's own binding declares itself a mid-run review, so the
// platform reads the flag and does not guess it from the end of the binding id.
const OUTPUT_ID = "@cinatra-ai/email-recipient-selection-agent:output";

test("the generate step draws the output binding, and the binding declares midRunHitl", () => {
  assert.equal(oas.$referenced_components.generate.metadata.cinatra.renderer, OUTPUT_ID);
  const entries = (pkg.cinatra?.fieldRenderers ?? []).filter((r) => r.id === OUTPUT_ID);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].midRunHitl, true);
});
