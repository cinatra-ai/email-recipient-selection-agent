// Parity of this flow with its embedded copy - cinatra-ai/cinatra#3096 item (7).
//
// The outreach pack (@cinatra-ai/email-outreach-agent) runs this agent as an
// embedded copy of this flow. The fixture
// tests/fixtures/email-outreach-recipient-selection-subflow.json is that copy
// taken whole: the value of "email-recipient-selection-subflow" in the outreach
// pack's cinatra/oas.json at commit 383410bbc049b030de14e57c5775952893ca83d4.
//
// This flow is the source of truth the copy is re-inlined from, so it must
// carry everything the copy carries. The rule is CONTAINS: with the copy's id
// prefix "recipients-" stripped, and the copy's review step "review_gate" read
// as this flow's "approval_gate", every step of the copy is a step of this
// flow, and each carries every key and every titled entry the copy's step
// carries, with equal scalar values. Extra keys and extra entries are allowed:
// this flow keeps its own apply step, its closing sentence and its end, which
// hands on the reviewed count. It also reads the CRM's lists before its
// account-scope gate, so two control edges of the copy are replaced by named
// roads (REPLACED_CONTROL_EDGES below).
//
// The account-scope gate is the list step, which this flow declares as a
// choice the application draws from data (cinatra-ai/cinatra#5291). The
// application admits a choice only on a gate of the root flow, never on a gate
// of an embedded copy, so the copy keeps its own way of drawing that step: its
// gate's metadata.cinatra.inputRenderers is not compared (SCOPE_GATE_OWN_KEYS
// below), and this flow must not carry it.
//
// The generate step's prompt texts are compared like every other value, with
// named exemptions. This flow keeps its recipient limit, one paragraph of its
// system text (RECIPIENT_LIMIT below), which is taken out by its exact text
// before the comparison. Its Step 1 reads the list step's choice answer, so
// its whole Step 1 paragraph stands in for the copy's Step 1 paragraph, and
// its one sentence that names the lists by the picked titles as well
// (NAME_RULE below) is put back to the copy's sentence. Its two save rules
// name an exception for the error JSONs of Step 1 and of the recipient limit
// (SAVE_RULES below); each is put back to the copy's exact sentence before the
// comparison. Any other difference in the prompt still fails.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(join(root, "cinatra", "oas.json"), "utf8"));
const rawCopy = JSON.parse(
  readFileSync(join(root, "tests", "fixtures", "email-outreach-recipient-selection-subflow.json"), "utf8"),
);

const PREFIX = "recipients-";
/** The one step whose id differs once the prefix is gone. */
const SAME_STEP = { review_gate: "approval_gate" };
const rename = (text) => {
  const bare = text.startsWith(PREFIX) ? text.slice(PREFIX.length) : text;
  return Object.hasOwn(SAME_STEP, bare) ? SAME_STEP[bare] : bare;
};

/** The copy with the prefix stripped from every string and every key. */
function strip(value) {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [rename(key), strip(inner)]));
  return typeof value === "string" ? rename(value) : value;
}

const copy = strip(rawCopy);
const refs = oas.$referenced_components ?? {};
const copyRefs = copy.$referenced_components ?? {};

/** This flow's recipient limit: the one paragraph its generate prompt adds. */
const RECIPIENT_LIMIT =
  "Recipient limit, checked after Step 4 and before Step 5: the resolved recipient pool MUST NOT exceed the agent's " +
  "cinatra.json.limits.maxRecipients (default 200). With several ticked lists the limit applies to their total: " +
  "the unioned, filtered rows of Step 4, each contact counted once. If the count exceeds the cap, return an error " +
  'JSON before objects_save: {"error":"The ticked lists have N contacts which exceeds the maxRecipients limit of M. ' +
  'Pick fewer or smaller lists or override maxRecipients via the agent install settings."}. ' +
  "Do NOT silently truncate — fail/block, not truncate.\n\n";

/** The paragraph of the copy's prompt that the recipient limit stands before. */
const LIMIT_BEFORE = "Step 5 — CRITICAL:";

/** This flow's naming rule for the resolved lists, with the copy's text it replaces. */
const NAME_RULE = [
  "the ids that resolved and their result.name values (the id's title from selectedListTitles when result.name is not a non-empty string), both in the ticked order",
  "the ids that resolved and their result.name values, both in the ticked order",
];

/** The copy's scope gate keys this flow does not carry: the copy's own way of drawing the list step. */
const SCOPE_GATE_OWN_KEYS = ["inputRenderers"];

/** The paragraph of a system text that starts with "Step 1:", or undefined. */
const step1Of = (system) => system.split("\n\n").find((p) => p.startsWith("Step 1:"));

/**
 * This flow's two save rules, each with the copy's sentence it replaces. They
 * name the exception for the error JSONs of Step 1 and of the recipient limit,
 * so the refusals of Step 1 are not contradicted by a save rule.
 */
const SAVE_EXCEPTION = ", except an error JSON of Step 1 or of the recipient limit";
const SAVE_RULES = [
  [
    "Step 5 — CRITICAL: Call objects_save BEFORE returning any JSON" + SAVE_EXCEPTION + ".",
    "Step 5 — CRITICAL: Call objects_save BEFORE returning any JSON.",
  ],
  [
    "Do NOT return JSON before completing Step 5" + SAVE_EXCEPTION + ": such an error is returned at once, without objects_save.",
    "Do NOT return JSON before completing Step 5.",
  ],
];

/** This flow's generate step with its own rules taken out or put back, or a reason. */
function generateWithoutOwnRules(step, missing) {
  const system = step?.data?.system;
  const parts = typeof system === "string" ? system.split(RECIPIENT_LIMIT) : [];
  if (parts.length !== 2) {
    missing.push("the recipient limit sentences are not there exactly once");
    return step;
  }
  // The paragraph stands on its own, directly before the copy's Step 5.
  if (!(parts[0] === "" || parts[0].endsWith("\n\n")) || !parts[1].startsWith(LIMIT_BEFORE)) {
    missing.push(`the recipient limit sentences do not stand directly before ${LIMIT_BEFORE}`);
    return step;
  }
  let compared = parts.join("");
  const ownStep1 = step1Of(compared);
  const copyStep1 = step1Of(String(copyRefs.generate?.data?.system ?? ""));
  if (ownStep1 === undefined || copyStep1 === undefined || compared.split(ownStep1).length !== 2) {
    missing.push("a Step 1 paragraph is not there exactly once");
    return step;
  }
  compared = compared.split(ownStep1).join(copyStep1);
  for (const [own, copied] of [NAME_RULE, ...SAVE_RULES]) {
    const pieces = compared.split(own);
    if (pieces.length !== 2) {
      missing.push(`the save rule ${JSON.stringify(own)} is not there exactly once`);
      return step;
    }
    compared = pieces.join(copied);
  }
  return { ...step, data: { ...step.data, system: compared } };
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isTitledList = (list) =>
  list.length > 0 && list.every((entry) => isObject(entry) && typeof entry.title === "string");

/** Collect, into `missing`, everything `want` carries that `have` does not. */
function contains(have, want, path, missing) {
  if (Array.isArray(want)) {
    if (!Array.isArray(have)) {
      missing.push(`${path}: not a list`);
      return;
    }
    if (isTitledList(want)) {
      for (const entry of want) {
        const found = have.find((candidate) => isObject(candidate) && candidate.title === entry.title);
        if (!found) missing.push(`${path}[${entry.title}]`);
        else contains(found, entry, `${path}[${entry.title}]`, missing);
      }
      return;
    }
    want.forEach((entry, index) => {
      if (index >= have.length) missing.push(`${path}[${index}]`);
      else contains(have[index], entry, `${path}[${index}]`, missing);
    });
    return;
  }
  if (isObject(want)) {
    if (!isObject(have)) {
      missing.push(`${path}: not an object`);
      return;
    }
    for (const [key, inner] of Object.entries(want)) {
      if (!Object.hasOwn(have, key)) missing.push(`${path}.${key}`);
      else contains(have[key], inner, `${path}.${key}`, missing);
    }
    return;
  }
  if (have !== want) missing.push(`${path}: ${JSON.stringify(want)}, found ${JSON.stringify(have)}`);
}

const dataEdgesOf = (flow) =>
  new Set(
    (flow.data_flow_connections ?? []).map(
      (e) =>
        `${e.source_node.$component_ref}.${e.source_output} -> ${e.destination_node.$component_ref}.${e.destination_input}`,
    ),
  );
const controlEdgesOf = (flow) =>
  new Set(
    (flow.control_flow_connections ?? []).map(
      (e) =>
        `${e.from_node.$component_ref}${e.from_branch ? `[${e.from_branch}]` : ""} -> ${e.to_node.$component_ref}`,
    ),
  );

/** The copy's scope gate without the keys that draw the list step its own way. */
function withoutOwnScopeKeys(gate) {
  const cinatra = { ...(gate?.metadata?.cinatra ?? {}) };
  for (const key of SCOPE_GATE_OWN_KEYS) delete cinatra[key];
  return { ...gate, metadata: { ...gate?.metadata, cinatra } };
}

test("(7) the list step is drawn from its choice here, not by the copy's own keys", () => {
  const cinatra = refs.scope_gate?.metadata?.cinatra ?? {};
  for (const key of SCOPE_GATE_OWN_KEYS) assert.equal(Object.hasOwn(cinatra, key), false, `the scope gate carries ${key}`);
  assert.ok(cinatra.choice, "the scope gate declares no choice");
});

test("(7) every step of the embedded copy is a step of this flow, carrying all it carries", () => {
  const listed = new Set((oas.nodes ?? []).map((n) => n.$component_ref));
  const missing = [];
  for (const { $component_ref: id } of copy.nodes ?? []) {
    if (!listed.has(id)) missing.push(`${id}: not a step of this flow`);
    if (!refs[id]) {
      missing.push(`${id}: not defined in this flow`);
      continue;
    }
    const step = id === "generate" ? generateWithoutOwnRules(refs[id], missing) : refs[id];
    contains(step, id === "scope_gate" ? withoutOwnScopeKeys(copyRefs[id]) : copyRefs[id], id, missing);
  }
  assert.deepEqual(missing, [], "this flow lacks what the embedded copy carries: " + missing.join("; "));
});

test("(7) the flow takes every input and hands on every output the copy does", () => {
  const missing = [];
  contains(oas.inputs ?? [], copy.inputs ?? [], "inputs", missing);
  contains(oas.outputs ?? [], copy.outputs ?? [], "outputs", missing);
  assert.deepEqual(missing, [], "this flow lacks the copy's inputs or outputs: " + missing.join("; "));
});

test("(7) every data edge of the copy is a data edge of this flow, but the reviewed count at the end", () => {
  const have = dataEdgesOf(oas);
  // The copy's end hands on the generated count; this flow's end hands on the
  // count its own apply step returns after the review.
  const missing = [...dataEdgesOf(copy)]
    .filter((edge) => edge !== "generate.recipientCount -> end.recipientCount")
    .filter((edge) => !have.has(edge));
  if (!have.has("apply.reviewedCount -> end.recipientCount")) missing.push("apply.reviewedCount -> end.recipientCount");
  if (have.has("generate.recipientCount -> end.recipientCount"))
    missing.push("generate.recipientCount -> end.recipientCount must not be here");
  assert.deepEqual(missing, [], "this flow lacks the copy's data edges: " + missing.join("; "));
});

/**
 * The copy's control edges this flow replaces by a road of its own, each with
 * the edges of that road. The replaced edge must not be in this flow.
 */
const REPLACED_CONTROL_EDGES = {
  // The copy's review goes straight to its end; this flow's review goes on to
  // its own apply step, closing sentence and end.
  "approval_gate -> end": ["approval_gate -> apply"],
  // This flow reads the CRM's lists before the account-scope gate and hands
  // them to the gate as the rows of its choice; a read that is not ok ends the
  // run with a stated sentence instead (cinatra-ai/cinatra#5291).
  "start -> scope_gate": [
    "start -> fetch_lists",
    "fetch_lists -> read_branch",
    "read_branch[ok] -> scope_gate",
    "read_branch[default] -> lists_refuse",
  ],
};

test("(7) every control edge of the copy is one of this flow, but the roads this flow replaces", () => {
  const have = controlEdgesOf(oas);
  const missing = [...controlEdgesOf(copy)]
    .filter((edge) => !Object.hasOwn(REPLACED_CONTROL_EDGES, edge))
    .filter((edge) => !have.has(edge));
  for (const [replaced, road] of Object.entries(REPLACED_CONTROL_EDGES)) {
    for (const edge of road) if (!have.has(edge)) missing.push(edge);
    if (have.has(replaced)) missing.push(`${replaced} must not be here`);
  }
  assert.deepEqual(missing, [], "this flow lacks the copy's control edges: " + missing.join("; "));
});
