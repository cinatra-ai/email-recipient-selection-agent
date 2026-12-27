// Parity of this flow with its embedded copy - cinatra-ai/cinatra#3096 item (7).
//
// The outreach pack (@cinatra-ai/email-outreach-agent) runs this agent as an
// embedded copy of this flow. The fixture
// tests/fixtures/email-outreach-recipient-selection-subflow.json is that copy
// taken whole: the value of "email-recipient-selection-subflow" in the outreach
// pack's cinatra/oas.json at commit 383410bbc049b030de14e57c5775952893ca83d4.
// One value differs from that commit: the agent_id of the generate step is this
// agent's package slug, as in this flow (cinatra-ai/cinatra#6799).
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
// The recipient review is a declared choice too (cinatra-ai/cinatra#5291): the
// gate takes the rows that a read of the saved list builds, and generic steps
// write the answer back onto that list. So the copy's review keys that drew the
// old screen (REVIEW_GATE_OWN_KEYS and REVIEW_GATE_OWN_INPUTS below) are not
// compared, its two data edges into the review are replaced by the rows edge,
// and its control edges around the review by named roads.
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

/** The copy's review gate keys this flow does not carry: the copy's own screen and its decision fields. */
const REVIEW_GATE_OWN_KEYS = ["renderer", "inputMessageSchema", "description"];
/** The copy's review gate inputs this flow does not carry: the gate takes the rows of the review instead. */
const REVIEW_GATE_OWN_INPUTS = ["confirmedRecipients", "recipientCount"];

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

/** The copy's review gate without the keys and inputs of its own screen. */
function withoutOwnReviewKeys(gate) {
  const cinatra = { ...(gate?.metadata?.cinatra ?? {}) };
  for (const key of REVIEW_GATE_OWN_KEYS) delete cinatra[key];
  const inputs = (gate?.inputs ?? []).filter((i) => !REVIEW_GATE_OWN_INPUTS.includes(i?.title));
  return { ...gate, inputs, metadata: { ...gate?.metadata, cinatra } };
}

/** The copy's step with the keys this flow draws its own way taken out. */
function comparedCopyStep(id) {
  if (id === "scope_gate") return withoutOwnScopeKeys(copyRefs[id]);
  if (id === "approval_gate") return withoutOwnReviewKeys(copyRefs[id]);
  return copyRefs[id];
}

test("(7) the recipient review is drawn from its choice here, not by the copy's own keys", () => {
  const gate = refs.approval_gate ?? {};
  const cinatra = gate.metadata?.cinatra ?? {};
  for (const key of REVIEW_GATE_OWN_KEYS.filter((k) => k !== "description")) {
    assert.equal(Object.hasOwn(cinatra, key), false, `the review gate carries ${key}`);
  }
  for (const title of REVIEW_GATE_OWN_INPUTS) {
    assert.equal((gate.inputs ?? []).some((i) => i.title === title), false, `the review gate takes ${title}`);
  }
  assert.ok(cinatra.choice, "the review gate declares no choice");
});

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
    contains(step, comparedCopyStep(id), id, missing);
  }
  assert.deepEqual(missing, [], "this flow lacks what the embedded copy carries: " + missing.join("; "));
});

test("(7) the flow takes every input and hands on every output the copy does", () => {
  const missing = [];
  contains(oas.inputs ?? [], copy.inputs ?? [], "inputs", missing);
  contains(oas.outputs ?? [], copy.outputs ?? [], "outputs", missing);
  assert.deepEqual(missing, [], "this flow lacks the copy's inputs or outputs: " + missing.join("; "));
});

/**
 * The copy's data edges this flow replaces, each with the edges that stand in
 * for it. The replaced edge must not be in this flow.
 */
const REPLACED_DATA_EDGES = {
  // The copy's end hands on the generated count; this flow's end hands on the
  // count of the recipients the review kept.
  "generate.recipientCount -> end.recipientCount": ["apply_pick.keptCount -> end.recipientCount"],
  // The copy's review takes the generated set; this flow's review takes the
  // rows its check builds from the saved list.
  "generate.confirmedRecipients -> approval_gate.confirmedRecipients": ["review_rows.rows -> approval_gate.rows"],
  "generate.recipientCount -> approval_gate.recipientCount": ["review_rows.rows -> approval_gate.rows"],
};

test("(7) every data edge of the copy is a data edge of this flow, but the edges this flow replaces", () => {
  const have = dataEdgesOf(oas);
  const missing = [...dataEdgesOf(copy)]
    .filter((edge) => !Object.hasOwn(REPLACED_DATA_EDGES, edge))
    .filter((edge) => !have.has(edge));
  for (const [replaced, road] of Object.entries(REPLACED_DATA_EDGES)) {
    for (const edge of road) if (!have.has(edge)) missing.push(edge);
    if (have.has(replaced)) missing.push(`${replaced} must not be here`);
  }
  assert.deepEqual(missing, [], "this flow lacks the copy's data edges: " + missing.join("; "));
});

/**
 * The copy's control edges this flow replaces by a road of its own, each with
 * the edges of that road. The replaced edge must not be in this flow.
 */
const REPLACED_CONTROL_EDGES = {
  // The copy's review goes straight to its end; this flow's review goes on to
  // the version and answer checks, the write of the kept recipients, its closing
  // sentence and end (cinatra-ai/cinatra#5291).
  "approval_gate -> end": [
    "approval_gate -> read_recipients_again",
    "read_recipients_again -> apply_wrap",
    "apply_wrap -> apply_pick",
    "apply_pick -> apply_branch",
    "apply_branch[ok] -> apply",
    "apply_branch[unchanged] -> selection_summary",
    "apply_branch[default] -> apply_refuse",
    "apply -> selection_summary",
  ],
  // The copy's review follows the recipient fetch; this flow first reads the
  // saved list and builds the rows of the review, and shows no review when
  // there is no contact to offer or more than the review offers; then every
  // recipient is kept (cinatra-ai/cinatra#5291).
  "generate -> approval_gate": [
    "generate -> review_ref_wrap",
    "review_ref_wrap -> review_ref",
    "review_ref -> review_ref_branch",
    "review_ref_branch[ok] -> read_recipients",
    "review_ref_branch[default] -> selection_summary",
    "read_recipients -> review_rows_wrap",
    "review_rows_wrap -> review_rows",
    "review_rows -> review_rows_branch",
    "review_rows_branch[ok] -> approval_gate",
    "review_rows_branch[none] -> apply_wrap",
    "review_rows_branch[over] -> apply_wrap",
    "review_rows_branch[default] -> review_refuse",
  ],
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
