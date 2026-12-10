// The list step is declared as a choice and drawn by the application from data
// (cinatra-ai/cinatra#5291).
//
// The account scope gate carries `metadata.cinatra.choice`: the application
// reads its rows from the gate input the choice names and draws the question,
// the rows, the submit button and the empty or error text itself. The
// application admits a choice only on a gate the root flow lists in its own
// nodes, whose id is the name the flow lists it by, and only with exactly the
// keys below. This package therefore declares no renderer, no binding and no
// component for the step.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components ?? {};
const GATE = "scope_gate";
const gate = refs[GATE];
const choice = gate?.metadata?.cinatra?.choice;

const CHOICE_KEYS = ["rowsFrom", "selection", "minSelected", "question", "submitLabel", "emptyText", "errorText"];

test("the list step declares a choice with exactly the keys the application reads", () => {
  assert.ok(choice && typeof choice === "object" && !Array.isArray(choice), "the gate declares no choice");
  assert.deepEqual(Object.keys(choice).sort(), [...CHOICE_KEYS].sort());
  assert.deepEqual(choice, {
    rowsFrom: "lists",
    selection: "several",
    minSelected: 1,
    question: "Which views or lists in your CRM should this run take its recipients from?",
    submitLabel: "Use the ticked lists",
    emptyText: "There are no views or lists in Twenty CRM to pick from yet. Create one in Twenty CRM.",
    errorText: "The lists in your CRM could not be shown, so none can be picked.",
  });
  for (const key of ["question", "submitLabel", "emptyText", "errorText"]) {
    assert.equal(typeof choice[key], "string");
    assert.notEqual(choice[key].trim(), "", `${key} is empty`);
  }
});

test("the gate sits in the root flow and its id is the name the flow lists it by", () => {
  assert.equal(gate?.component_type, "InputMessageNode");
  assert.equal(gate.id, GATE);
  assert.ok(oas.nodes.some((n) => n.$component_ref === GATE), "the root flow does not list the gate in its own nodes");
  // Its id is written once in the whole document.
  const ids = JSON.stringify(oas).match(new RegExp(`"id":\\s*"${GATE}"`, "g")) ?? [];
  assert.equal(ids.length, 1, "the gate's id is the value of another id key");
  // No other component holds a flow (a subflow or a tool flow) that could hold a gate.
  for (const [key, comp] of Object.entries(refs)) {
    assert.notEqual(comp?.component_type, "FlowNode", `${key} is a subflow`);
  }
});

test("rowsFrom names a declared input of the gate, fed by the fetch step's rows", () => {
  const inputs = (gate.inputs ?? []).map((i) => i.title);
  assert.deepEqual(inputs, ["lists"]);
  assert.ok(inputs.includes(choice.rowsFrom), `rowsFrom "${choice.rowsFrom}" names no declared input`);
  assert.equal(gate.inputs[0].type, "array");
  const feeding = (oas.data_flow_connections ?? []).filter(
    (e) => e.destination_node.$component_ref === GATE && e.destination_input === choice.rowsFrom,
  );
  assert.equal(feeding.length, 1, "the rows input has not exactly one data edge");
  assert.equal(feeding[0].source_node.$component_ref, "fetch_lists");
  assert.equal(feeding[0].source_output, "lists");
});

test("the gate surfaces its inputs, pauses the run, and names no renderer", () => {
  const meta = gate.metadata.cinatra;
  assert.equal(meta.surfaceGateInputs, true, "the gate's inputs do not reach the application");
  assert.equal(meta.requiresApproval, true);
  for (const key of ["renderer", "inputRenderers", "inputMessageSchema", "artifactReview"]) {
    assert.equal(Object.hasOwn(meta, key), false, `the gate still declares ${key}`);
  }
  assert.deepEqual((gate.outputs ?? []).map((o) => o.title), ["accountScope"]);
});

test("nothing in the flow or the manifest names a list picker or a refresh value", () => {
  const text = JSON.stringify(oas) + JSON.stringify(pkg);
  assert.equal(/list-picker/.test(text), false);
  assert.equal(/refreshValue/.test(text), false);
  assert.equal(/inputRenderers/.test(JSON.stringify(oas)), false);
  assert.ok(!Object.hasOwn(refs, "emit_lists"), "the step that wrote the picker's content is still defined");
  assert.ok(!Object.hasOwn(refs, "scope_branch"), "the refresh branch is still defined");
});

test("this package ships no screen code", () => {
  assert.deepEqual((pkg.cinatra?.fieldRenderers ?? []).filter((r) => r.component !== undefined), []);
  assert.equal(existsSync(join(root, "src")), false, "the package has a src folder");
  assert.deepEqual(pkg.files, ["cinatra"]);
  const deps = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies };
  for (const name of Object.keys(deps)) assert.equal(/^react(-dom)?$/.test(name), false, `the package depends on ${name}`);
  for (const file of readdirSync(join(root, "cinatra"))) {
    assert.equal(/\.(jsx|tsx|ts|js|mjs)$/.test(file), false, `cinatra/${file} is code`);
  }
});
