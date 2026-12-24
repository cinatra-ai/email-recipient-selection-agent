// The list step's content: the flow reads the CRM's lists itself, before the
// account-scope gate, and hands them to the gate as rows of its choice
// (cinatra-ai/cinatra#5291).
//
// The application draws the gate from data: the gate declares a choice whose
// rows are its input "lists", and that input is the fetch step's "lists"
// output, one `{ id, title, detail }` row for every list the CRM connector's
// `crm_list_search` answered, in the tool's order. No screen code of this
// package draws the step.
//
// A failed read is never offered as an empty list. The runtime renders a gate
// input that is empty as null, which the application reads as an empty list,
// and the fetch step's declared output is an array, so a failed read cannot be
// told apart at the gate. The flow therefore branches on the fetch step's
// "listsRead" before the gate: only "ok" reaches it, and every other value
// ends the run with a stated sentence.
//
// The person's answer is `{"selected":[{"id","title"}]}`. It goes straight on
// to the recipient fetch, whose prompt reads the ticked list ids and titles
// from it and refuses any other answer.
//
// The fetch step itself is a model step, so this suite cannot run it. It pins
// what is deterministic: the step's declaration and wiring, the shape it is
// asked for, and the prompt's rules by their text. What the model does with a
// tool answer is the prompt's promise, not a result of this suite.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const oas = read("cinatra/oas.json");

const refs = oas.$referenced_components ?? {};

const FETCH = "fetch_lists";
const READ_BRANCH = "read_branch";
const REFUSE = "lists_refuse";
const REFUSED = "lists_refused";
const GATE = "scope_gate";
const SEARCH_CALL = 'crm_list_search({ query: "", objectType: "contact" })';
const REFUSAL =
  "The lists in your CRM could not be read, so no recipients were selected and nothing was added to the campaign.";

// The fetch step's whole prompt, word for word. A rule added anywhere in it (a
// second call, another tool) or a rule taken out fails the exact-text test.
const FETCH_SYSTEM = [
  "You are the CRM list fetch step of a campaign recipient selection. Your answer is the list of CRM lists the person picks from at the next step.",
  'Step 1: Call crm_list_search({ query: "", objectType: "contact" }) exactly once. Call no other tool. Its answer is an array of lists; each list carries an id, a name and a slug.',
  'Step 2: Return ONLY this JSON: {"lists":[{"id":"<id>","title":"<name>","detail":"<slug>"}],"listsRead":"ok"}. "lists" holds one row for every list in the tool\'s answer, in the order the tool answered them. A row\'s title is the list\'s name; its detail is the list\'s slug, and a row whose list has no text slug, or an empty one, carries no detail member. Leave out a list that has no text id or no text name, and a list whose id is the id of an earlier row; it cannot be picked. Apart from that, do not filter, sort, merge, rename or add a row. Two lists with the same name stay two rows. Copy each id, name and slug exactly as the tool answered it. When the tool answers an empty array, return {"lists":[],"listsRead":"ok"}.',
  'Step 3: When the tool call fails, or its answer is not an array, return {"lists":[],"listsRead":"failed"}. Do not describe the error and do not guess any list.',
].join("\n\n");
const FETCH_USER = "Read the CRM lists now and return the result as JSON.\nInputs:\n- agent_run_id: {{ agent_run_id }}";

// The recipient fetch's Step 1: it reads the person's answer at the list step.
const ANSWER_STEP_1 =
  "Step 1: Parse accountScope as JSON. It is the person's answer at the list step: " +
  '{"selected":[{"id":"<list id>","title":"<list name>"}]}, one entry for each list they ticked, in the order they ticked them. ' +
  "If accountScope does not parse as JSON, or parses to anything but a JSON object (for example an empty answer, null or an array), " +
  'return {"error":"unsupported_account_scope","scopeType":"unparsed","summary":"Only list-sourced recipient selection is supported; pick a saved CRM list."} and call no tool. ' +
  "Read the ticked lists from its `selected` array: selectedListIds = the `id` of each entry, in order, with duplicates removed, first occurrence kept, " +
  "and selectedListTitles = the `title` of the entry each of those ids came from. An entry that is not an object, or whose `id` is not a non-empty string, is skipped. " +
  'If `selected` is not an array, or selectedListIds is empty, return {"error":"unsupported_account_scope","scopeType":"list","summary":"Only list-sourced recipient selection is supported; pick a saved CRM list."} and call no tool.';

// The recipient fetch's save rule. Step 5 saves the recipients with
// objects_save before the step returns its JSON; an error JSON of Step 1 or of
// the recipient limit is the exception and is returned at once, without
// objects_save. Each of the two sentences names that exception, so the refusals
// of Step 1 ("call no tool") are not contradicted by a later rule.
const SAVE_EXCEPTION = ", except an error JSON of Step 1 or of the recipient limit";
const SAVE_RULE = "Step 5 — CRITICAL: Call objects_save BEFORE returning any JSON" + SAVE_EXCEPTION + ".";
const SAVE_CLOSE =
  "Do NOT return JSON before completing Step 5" + SAVE_EXCEPTION + ": such an error is returned at once, without objects_save.";

const controlEdges = (oas.control_flow_connections ?? []).map((e) => ({
  from: e.from_node.$component_ref,
  to: e.to_node.$component_ref,
  branch: e.from_branch ?? null,
}));
const successors = (id) => controlEdges.filter((e) => e.from === id).map((e) => e.to);
const predecessors = (id) => controlEdges.filter((e) => e.to === id).map((e) => e.from);
const dataEdges = (oas.data_flow_connections ?? []).map((e) => ({
  from: e.source_node.$component_ref,
  output: e.source_output,
  to: e.destination_node.$component_ref,
  input: e.destination_input,
}));
const hasDataEdge = (from, output, to, input) =>
  dataEdges.some((e) => e.from === from && e.output === output && e.to === to && e.input === input);

/** The step the run takes after the read's branch, for a given listsRead value. */
function stepAfterRead(listsRead) {
  const mapping = refs[READ_BRANCH]?.mapping ?? {};
  const name = Object.hasOwn(mapping, listsRead) ? mapping[listsRead] : "default";
  const edges = controlEdges.filter((e) => e.from === READ_BRANCH && (e.branch ?? "default") === name);
  assert.equal(edges.length, 1, `the branch "${name}" does not lead to exactly one step`);
  return edges[0].to;
}

// ---------------------------------------------------------------------------
// The fetch step
// ---------------------------------------------------------------------------

test("the run reads the lists first, and only a read that is ok reaches the list step", () => {
  const listed = new Set((oas.nodes ?? []).map((n) => n.$component_ref));
  for (const id of [FETCH, READ_BRANCH, REFUSE, REFUSED, GATE]) assert.ok(listed.has(id), `"${id}" is not a step of the flow`);
  assert.deepEqual(successors("start"), [FETCH], "the run does not read the lists first");
  assert.deepEqual(successors(FETCH), [READ_BRANCH]);
  assert.equal(refs[READ_BRANCH]?.component_type, "BranchingNode");
  assert.deepEqual(predecessors(GATE), [READ_BRANCH], "the list step is reached another way");
  assert.ok(hasDataEdge(FETCH, "listsRead", READ_BRANCH, "listsRead"), "the branch does not read listsRead");
  assert.deepEqual(refs[READ_BRANCH].mapping, { ok: "ok" });
  assert.equal(stepAfterRead("ok"), GATE);
});

test("a failed read ends the run with its sentence and never reaches the list step", () => {
  for (const value of ["failed", "", "Ok", "OK", "unknown"]) {
    assert.equal(stepAfterRead(value), REFUSE, `listsRead ${JSON.stringify(value)} does not go to the refusal`);
  }
  const refuse = refs[REFUSE];
  assert.equal(refuse?.component_type, "ApiNode");
  assert.equal(refuse.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
  assert.equal(refuse.data?.tool, "run_refuse");
  assert.equal(refuse.data?.input?.sentence, REFUSAL);
  assert.equal(refuse.metadata?.cinatra?.requiresApproval, false);
  assert.ok(hasDataEdge("start", "agent_run_id", REFUSE, "agent_run_id"), "the refusal does not get the run id");
  assert.deepEqual(successors(REFUSE), [REFUSED]);
  assert.equal(refs[REFUSED]?.component_type, "OutputMessageNode");
  assert.equal(refs[REFUSED].message, REFUSAL);
  assert.deepEqual(successors(REFUSED), ["end"]);
  // No road from the refusal leads back to the list step or the recipient fetch.
  const seen = new Set([REFUSE]);
  const queue = [REFUSE];
  while (queue.length > 0) {
    for (const next of successors(queue.shift())) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  assert.equal(seen.has(GATE), false);
  assert.equal(seen.has("generate"), false);
});

test("the fetch step is told to call crm_list_search only, on the run's model-bridge road", () => {
  const step = refs[FETCH];
  assert.ok(step, "the flow has no fetch step");
  assert.equal(step.component_type, "ApiNode");
  assert.equal(step.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
  assert.equal(step.http_method, "POST");
  assert.equal(step.data?.agent_id, "email-recipient-selection-agent");
  assert.equal(step.data?.agent_run_id, "{{ agent_run_id }}");
  assert.deepEqual(step.data?.cinatra_llm, refs.generate?.data?.cinatra_llm);
  assert.ok(hasDataEdge("start", "agent_run_id", FETCH, "agent_run_id"), "the fetch step does not get the run id");
  assert.deepEqual(step.metadata?.cinatra?.tools, ["crm_list_search"]);
  const system = String(step.data?.system ?? "");
  assert.equal(system.split(SEARCH_CALL).length, 2, `the prompt does not name ${SEARCH_CALL} exactly once`);
  // Every snake_case word, so a tool of any name (web_search) is caught.
  const toolNames = new Set(system.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? []);
  assert.deepEqual([...toolNames], ["crm_list_search"], "the prompt names another tool");
});

test("the fetch step is a read with no gate and no renderer of its own", () => {
  const meta = refs[FETCH]?.metadata?.cinatra ?? {};
  assert.equal(meta.riskClass, "read_only");
  assert.equal(meta.requiresApproval, false);
  assert.equal(Object.hasOwn(meta, "renderer"), false, "the fetch step declares a renderer, so it would be drawn as a step");
});

test("the fetch step declares choice rows: an id, a title and an optional detail", () => {
  const outputs = refs[FETCH]?.outputs ?? [];
  assert.deepEqual(outputs.map((o) => o.title), ["lists", "listsRead"]);
  const lists = outputs[0];
  assert.equal(lists.type, "array");
  const items = lists.json_schema?.items ?? {};
  assert.equal(items.type, "object");
  assert.deepEqual(items.properties, {
    id: { type: "string" },
    title: { type: "string" },
    detail: { type: "string" },
  });
  assert.deepEqual(items.required, ["id", "title"], "a row without an id or a title is not refused by the declaration");
  assert.equal(items.additionalProperties, false, "a row may carry members the choice does not read");
});

test("listsRead is declared as one of ok and failed", () => {
  const listsRead = (refs[FETCH]?.outputs ?? []).find((o) => o.title === "listsRead");
  assert.equal(listsRead?.type, "string");
  assert.deepEqual(listsRead?.json_schema?.enum, ["ok", "failed"]);
});

test("the fetch prompt is exactly its three steps, and its user text names no tool", () => {
  // One call of crm_list_search and no other tool, the row shape, each value
  // copied exactly, the order, the rows left out, the empty and the failed
  // answer. Any added or removed sentence fails here.
  const data = refs[FETCH]?.data ?? {};
  assert.equal(data.system, FETCH_SYSTEM, "the fetch prompt is not exactly its three steps");
  assert.equal(data.user, FETCH_USER, "the fetch step's user text changed");
});

test("an empty CRM is an ok read, and only a failed tool call is a failed read", () => {
  const system = String(refs[FETCH]?.data?.system ?? "");
  assert.ok(system.includes('When the tool answers an empty array, return {"lists":[],"listsRead":"ok"}.'));
  assert.ok(
    system.includes('When the tool call fails, or its answer is not an array, return {"lists":[],"listsRead":"failed"}.'),
  );
});

test("a repeated list id is left out, so the rows the list step gets have distinct ids", () => {
  // The application reads a list of rows whose ids repeat as a failed read.
  const system = String(refs[FETCH]?.data?.system ?? "");
  assert.ok(system.includes("and a list whose id is the id of an earlier row; it cannot be picked."));
});

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

test("the list step's answer goes straight on to the recipient fetch", () => {
  assert.deepEqual(successors(GATE), ["generate"]);
  assert.ok(hasDataEdge(GATE, "accountScope", "generate", "accountScope"), "the recipient fetch does not get the answer");
  assert.ok(String(refs.generate?.data?.user ?? "").includes("- accountScope: {{ accountScope }}"));
});

test("the recipient fetch reads the selected ids and titles of the answer", () => {
  const system = String(refs.generate?.data?.system ?? "");
  const step1 = system.split("\n\n").find((p) => p.startsWith("Step 1:"));
  assert.equal(step1, ANSWER_STEP_1, "Step 1 does not read the answer's selected shape exactly");
  assert.ok(step1.includes('{"selected":[{"id":"<list id>","title":"<list name>"}]}'));
  assert.ok(step1.includes("selectedListIds = the `id` of each entry"));
  assert.ok(step1.includes("selectedListTitles = the `title` of the entry"));
  assert.ok(
    system.includes("(the id's title from selectedListTitles when result.name is not a non-empty string)"),
    "the picked titles are not used to name the lists",
  );
  // The old scope shapes are gone.
  for (const old of ["type='list'", "`listIds`", "`listId`", "Refresh"]) {
    assert.equal(step1.includes(old), false, `Step 1 still reads ${old}`);
  }
});

test("no rule of the recipient fetch asks for a save before a refusal of Step 1", () => {
  // Step 1 returns its refusals before any tool call. A later rule that asks
  // for objects_save before ANY JSON would contradict that. Every sentence
  // that makes a save the condition of returning JSON must name the exception
  // for the errors of Step 1 and of the recipient limit.
  const system = String(refs.generate?.data?.system ?? "");
  assert.ok(system.includes("\n\n" + SAVE_RULE + " "), "Step 5 does not name the exception for the error JSONs");
  assert.ok(system.endsWith(" " + SAVE_CLOSE), "the closing rule does not name the exception for the error JSONs");
  const conditions = [...system.matchAll(/BEFORE returning any JSON|before completing Step 5/gi)];
  assert.ok(conditions.length >= 2, "the save rules are not there");
  for (const found of conditions) {
    const after = system.slice(found.index + found[0].length);
    assert.ok(
      after.startsWith(SAVE_EXCEPTION),
      `the rule ${JSON.stringify(found[0])} does not name the exception for the error JSONs of Step 1 and the recipient limit`,
    );
  }
});
