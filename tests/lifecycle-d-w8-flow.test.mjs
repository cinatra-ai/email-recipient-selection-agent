// Lifecycle D W8 — the email recipient-selection agent's own steps
// (cinatra#3096 items 8, 10 and 19).
//
// (8) The campaign id is plumbing on this agent: a flow supplies it, so it is
// hidden and never listed as required, and every hidden input carries a
// default so nothing hidden is also demanded.
//
// (10) The run stops for the person twice — the scope pick and the recipient
// review — and both pauses are declared: each is an input step carrying the
// approval flag, both pauses declare their choices, the flow names no
// screen, and the manifest claims the gates its flow has.
//
// (19) A run that ends closes with a plain sentence — how many recipients were
// confirmed, or that none were because the list gave nothing or every
// recipient was removed in the review — never with the raw values the run
// hands on.
//
// The last two arms re-state the runtime loader's two mount rules over this
// flow, as cinatra-ai/email-outreach-agent holds them in its own suite: (A)
// every input a step requires has a source on every path that reaches it, and
// (B) an OutputMessageNode declares only inputs its template reads.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const oas = read("cinatra/oas.json");
const pkg = read("package.json");

const refs = oas.$referenced_components;
const nodesOfType = (type) => Object.values(refs).filter((n) => n.component_type === type);
const startNode = () => {
  const [start] = nodesOfType("StartNode");
  assert.ok(start, "the flow has no start node");
  return start;
};
const controlEdges = (oas.control_flow_connections ?? []).map((e) => ({
  from: e.from_node.$component_ref,
  to: e.to_node.$component_ref,
  branch: e.from_branch,
}));
const hasEdge = (from, to) => controlEdges.some((e) => e.from === from && e.to === to);
const dataEdges = (oas.data_flow_connections ?? []).map((e) => [
  e.source_node.$component_ref + "." + e.source_output,
  e.destination_node.$component_ref + "." + e.destination_input,
]);
const countDataEdges = (from, to) => dataEdges.filter(([f, t]) => f === from && t === to).length;
const outsideComment = (message) => String(message ?? "").replace(/\{#[\s\S]*?#\}/g, "");

// ---------------------------------------------------------------------------
// (8) the campaign id stays plumbing: hidden, not required, never demanded
// ---------------------------------------------------------------------------

test("(8) nothing hidden is also demanded: every hidden input carries a default", () => {
  const start = startNode();
  const hidden = start.metadata?.cinatra?.hidden ?? [];
  assert.ok(hidden.includes("campaignId"), "the campaign id is not hidden plumbing");
  const flowInputs = new Map((oas.inputs ?? []).map((i) => [i.title, i]));
  const startInputs = new Map((start.inputs ?? []).map((i) => [i.title, i]));
  const missing = [];
  for (const title of hidden) {
    if (!Object.hasOwn(startInputs.get(title) ?? {}, "default")) missing.push(`start.${title}`);
    if (!Object.hasOwn(flowInputs.get(title) ?? {}, "default")) missing.push(`flow.${title}`);
  }
  assert.deepEqual(missing, [], "a hidden input has no default, so the run would demand it: " + missing.join(", "));
});

test("(8) the campaign id is plumbing: hidden, not required", () => {
  const meta = startNode().metadata?.cinatra ?? {};
  assert.ok((meta.hidden ?? []).includes("campaignId"), "the campaign id is not hidden");
  assert.ok(!(meta.required ?? []).includes("campaignId"), "the campaign id is still listed as required");
});

// ---------------------------------------------------------------------------
// (10) the two pauses — the scope and the recipient review — declared
// ---------------------------------------------------------------------------

test("(10) its two pauses, the scope and the recipient review, are declared and exist", () => {
  const pauses = nodesOfType("InputMessageNode");
  assert.deepEqual(pauses.map((n) => n.id).sort(), ["approval_gate", "scope_gate"]);
  // Both pauses are drawn by the application from their declared choices, so
  // the flow names no screen.
  assert.ok(refs.scope_gate.metadata.cinatra.choice, "the scope pause declares no choice");
  assert.ok(refs.approval_gate.metadata.cinatra.choice, "the review pause declares no choice");
  assert.equal(Object.hasOwn(oas.metadata.cinatra, "hitlScreens"), false, "the flow still names a screen");
  for (const gate of pauses) {
    assert.equal(gate.metadata?.cinatra?.requiresApproval, true, `the "${gate.id}" pause is not declared as a pause`);
  }
  assert.equal(pkg.cinatra.hasApprovalGates, true, "the manifest denies the pauses its flow has");
});

// ---------------------------------------------------------------------------
// (19) a plain-language ending on an empty or failed selection
// ---------------------------------------------------------------------------

test("(19) the run ends in plain language, never in the envelope", () => {
  const summary = refs.selection_summary;
  assert.ok(summary, "the run has no closing statement");
  assert.equal(summary.component_type, "OutputMessageNode");
  assert.ok(oas.nodes.some((n) => n.$component_ref === "selection_summary"), "the closing statement is not a step of the flow");
  assert.ok(hasEdge("apply", "selection_summary"), "the run's last step does not pass the closing statement");
  assert.ok(hasEdge("selection_summary", "end"), "the closing statement does not lead to the end");
  assert.ok(!hasEdge("apply", "end"), "the run still jumps straight to its end");
  assert.deepEqual(
    refs.end.outputs.map((o) => o.title),
    ["campaignId", "recipientCount", "confirmedRecipients", "userResponse", "confirmedRecipientsRef"],
    "the end node no longer carries the values the run hands on",
  );
});

test("(19) an empty or failed selection ends in plain language", () => {
  const summary = refs.selection_summary;
  assert.ok(summary, "the run has no closing statement");
  const message = String(summary.message ?? "");
  assert.equal(
    message,
    "{# pyagentspec-input-hint (do not remove): {{ recipientCount }} {{ proposedCount }} {{ overCount }} {{ reviewCap }} #}" +
      "{% if overCount %}This list has {{ overCount }} recipients. The step to leave recipients out is offered for up to {{ reviewCap }}. {% endif %}" +
      "{% if not recipientCount and not proposedCount %}No recipients were selected: the list you picked could not be read, " +
      "was larger than the recipient limit, or held no contact with a name and a company, so nothing was added to the campaign." +
      "{% elif not recipientCount %}No recipients were confirmed: all {{ proposedCount }} proposed recipients were removed in the review." +
      "{% else %}{{ recipientCount }} recipients were confirmed for the campaign.{% endif %}",
    "each outcome does not reach its own sentence: none proposed, all removed, some confirmed",
  );
  assert.match(message, /no recipients were selected/i, "an empty selection has no plain-language ending");
  assert.match(message, /removed in the review/i, "a review that removed everyone has no plain-language ending");
  assert.match(message, /recipients were confirmed/i, "a confirmed selection has no plain-language ending");
  const rendered = outsideComment(message);
  assert.match(rendered, /\brecipientCount\b/, "the sentence never reads the confirmed count");
  assert.match(rendered, /\bproposedCount\b/, "the sentence never reads the proposed count");
  assert.equal(summary.metadata?.cinatra?.purpose, "plain-language-recipient-selection-ending");
  assert.deepEqual(summary.inputs, [
    { title: "recipientCount", type: "integer", default: 0 },
    { title: "proposedCount", type: "integer", default: 0 },
    { title: "overCount", type: "integer", default: 0 },
    { title: "reviewCap", type: "integer", default: 0 },
  ]);
  assert.equal(countDataEdges("apply_pick.keptCount", "selection_summary.recipientCount"), 1);
  assert.equal(countDataEdges("generate.recipientCount", "selection_summary.proposedCount"), 1);
});

// ---------------------------------------------------------------------------
// (A) every required step input has a source on every path that reaches it
// ---------------------------------------------------------------------------

/** The inputs a node CONSUMES: an EndNode names them under `outputs`, every
 *  other node declares `inputs`. */
function consumedInputs(node) {
  if (node.component_type === "EndNode") return node.outputs ?? [];
  return node.inputs ?? [];
}

/** Walk the flow the way the runtime loader does, returning each input it
 *  would demand from the StartStep. */
function unsourcedInputs() {
  const steps = new Map();
  for (const ref of oas.nodes ?? []) steps.set(ref.$component_ref, refs[ref.$component_ref]);
  const beginId = oas.start_node.$component_ref;
  const startTitles = new Set((steps.get(beginId)?.inputs ?? []).map((i) => i.title));
  const flowDataEdges = (oas.data_flow_connections ?? []).map((e) => ({
    from: e.source_node.$component_ref,
    key: `${e.destination_node.$component_ref}.${e.destination_input}`,
  }));
  const successors = (id) => controlEdges.filter((e) => e.from === id).map((e) => e.to);

  const violations = [];
  const visited = new Map();
  const queue = [[beginId, new Set()]];
  while (queue.length > 0) {
    const [id, incoming] = queue.pop();
    let produced = incoming;
    if (visited.has(id)) {
      const seen = visited.get(id);
      if ([...seen].every((k) => produced.has(k))) continue;
      produced = new Set([...produced].filter((k) => seen.has(k)));
    }
    visited.set(id, produced);

    const node = steps.get(id);
    if (!node) continue;
    if (id !== beginId) {
      for (const descriptor of consumedInputs(node)) {
        const key = `${id}.${descriptor.title}`;
        if (produced.has(key)) continue;
        if (Object.hasOwn(descriptor, "default")) continue;
        if (startTitles.has(descriptor.title)) continue;
        violations.push(key);
      }
    }

    const next = new Set(produced);
    for (const edge of flowDataEdges) if (edge.from === id) next.add(edge.key);
    for (const child of successors(id)) queue.push([child, new Set(next)]);
  }
  return violations;
}

test("every required step input has a source on every path that reaches it", () => {
  const found = unsourcedInputs();
  assert.deepEqual(
    found,
    [],
    "the runtime refuses to mount a flow whose step requires an input the StartStep does not carry: " + found.join(", "),
  );
});

// ---------------------------------------------------------------------------
// (B) an OutputMessageNode declares only inputs its template reads
// ---------------------------------------------------------------------------

test("an output message declares only inputs its template reads", () => {
  const offenders = [];
  for (const node of nodesOfType("OutputMessageNode")) {
    const rendered = outsideComment(node.message);
    for (const { title } of node.inputs ?? []) {
      if (!new RegExp(`\\b${title}\\b`).test(rendered)) offenders.push(`${node.id}.${title}`);
    }
  }
  assert.deepEqual(offenders, [], "the runtime rejects an input the template never reads: " + offenders.join(", "));
});

// ---------------------------------------------------------------------------
// (T) every model step declares the tools it may use (cinatra#6431, #6453)
// ---------------------------------------------------------------------------
//
// A model step that declares no tool list (`metadata.cinatra.tools`) is offered
// the whole toolbox at run time. This suite pins one explicit list per model
// step, found from the flow's own `nodes` (the root flow and every sub-flow,
// recursively). A component that no flow lists is not a step. The prompt text
// is not read here: the table below is the one place that says which tools a
// step may use. A step added to the flow without an entry here fails.

const BRIDGE_ROUTE = "/api/llm-bridge";
const CRM_TOOL_PREFIX = "crm_";

// step id -> the exact list the step declares, in order.
const EXPECTED_STEP_TOOLS = {
  // Reads the CRM's lists once.
  fetch_lists: ["crm_list_search"],
  // Reads each ticked list, its members and each contact with its account, and
  // saves the recipient list through the application's own objects_save.
  generate: ["crm_list_get", "crm_list_members_get", "crm_contact_get", "crm_account_get", "objects_save"],
};

const isModelStep = (node) =>
  node?.component_type === "ApiNode" && typeof node.url === "string" && node.url.split("?")[0].endsWith(BRIDGE_ROUTE);

/** The model steps a flow lists in its `nodes`, its sub-flows included. */
function modelStepsOf(flow, inherited = {}, found = []) {
  const scope = { ...inherited, ...(flow.$referenced_components ?? {}) };
  for (const entry of flow.nodes ?? []) {
    const node = entry?.$component_ref !== undefined ? scope[entry.$component_ref] : entry;
    if (node?.component_type === "Flow") modelStepsOf(node, scope, found);
    else if (isModelStep(node)) found.push(node);
  }
  return found;
}

const declaredTools = (step) => step.metadata?.cinatra?.tools;
const stepIds = (steps) => steps.map((s) => s.id).sort();

test("(T) every model step of the flow has an entry in the expected table, and no entry is without a step", () => {
  assert.deepEqual(stepIds(modelStepsOf(oas)), Object.keys(EXPECTED_STEP_TOOLS).sort());
});

test("(T) every model step declares exactly its expected tool list", () => {
  for (const step of modelStepsOf(oas)) {
    assert.deepEqual(declaredTools(step), EXPECTED_STEP_TOOLS[step.id], `the step ${step.id} declares another list`);
  }
});

test("(T) a declared list is well formed: lower-case, distinct, no skill kind", () => {
  for (const step of modelStepsOf(oas)) {
    const list = declaredTools(step);
    assert.ok(Array.isArray(list), `the step ${step.id} declares no list`);
    for (const name of list) {
      assert.match(name, /^[a-z][a-z0-9_]*$/, `the step ${step.id} names a tool that is not lower-case: ${name}`);
    }
    assert.equal(new Set(list).size, list.length, `the step ${step.id} names a tool twice`);
    // A list that names a built-in kind (the tool of a skill) belongs to a step
    // that reads a skill; this flow has no skill edge and no toolbox ids.
    for (const kind of ["shell", "container_skills"]) {
      assert.ok(!list.includes(kind), `the step ${step.id} names the built-in tool ${kind} but reads no skill`);
    }
  }
  assert.doesNotMatch(JSON.stringify(oas), /toolbox_ids|"skills?"\s*:/, "the flow reads a skill");
});

test("(T) every CRM tool a step names is a tool the package consumes, and the package consumes no other", () => {
  const consumed = (pkg.cinatra?.consumes ?? []).map((c) => c.primitive);
  const named = new Set(
    modelStepsOf(oas)
      .flatMap((s) => declaredTools(s) ?? [])
      .filter((n) => n.startsWith(CRM_TOOL_PREFIX)),
  );
  for (const name of named) assert.ok(consumed.includes(name), `a step names ${name}, which the package does not consume`);
  assert.deepEqual([...consumed].sort(), [...named].sort());
  assert.equal(new Set(consumed).size, consumed.length, "an entry of consumes is written twice");
  for (const entry of pkg.cinatra.consumes) assert.equal(entry.requirement, "required");
  const dependency = (pkg.cinatra?.dependencies ?? []).find((d) => d.packageName === "@cinatra-ai/crm-connector");
  assert.ok(dependency && dependency.requirement === "required", "the CRM connector is not a required dependency");
});

test("(T) a step of a sub-flow is found, and a component no flow lists is not a step", () => {
  const step = (id) => ({ component_type: "ApiNode", id, url: "{{CINATRA_BASE_URL}}/api/llm-bridge" });
  const nested = {
    nodes: [{ $component_ref: "outer" }, { $component_ref: "sub" }],
    $referenced_components: {
      outer: step("outer"),
      unlisted: step("unlisted"),
      passthrough: { component_type: "ApiNode", id: "p", url: "{{CINATRA_BASE_URL}}/api/agents/passthrough" },
      sub: {
        component_type: "Flow",
        nodes: [{ $component_ref: "inner" }, { $component_ref: "passthrough" }],
        $referenced_components: { inner: step("inner") },
      },
    },
  };
  assert.deepEqual(stepIds(modelStepsOf(nested)), ["inner", "outer"]);
});

test("(T) a copy of the flow with a step removed from its nodes no longer matches the table", () => {
  for (const id of Object.keys(EXPECTED_STEP_TOOLS)) {
    const copy = structuredClone(oas);
    copy.nodes = copy.nodes.filter((n) => n.$component_ref !== id);
    assert.ok(Object.hasOwn(copy.$referenced_components, id), "the step is still a referenced component");
    assert.notDeepEqual(stepIds(modelStepsOf(copy)), Object.keys(EXPECTED_STEP_TOOLS).sort());
    assert.ok(!stepIds(modelStepsOf(copy)).includes(id), `the unlisted step ${id} was still found`);
  }
});
