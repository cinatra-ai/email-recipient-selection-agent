// The recipient review is a declared choice, and generic steps apply it
// (cinatra-ai/cinatra#5291).
//
// The review gate carries `metadata.cinatra.choice`: the application reads its
// rows from the gate input the choice names and draws the question, the rows
// and the submit button itself. The rows come from the list generate saved:
// the host's objects_read reads it through the reference generate hands on, and
// a jq check builds one row per contact. After the review, a jq check keeps
// every recipient that was not ticked and the host's objects_update writes the
// kept recipients onto the SAME list object, so every later reader of that
// reference reads the reviewed list. No step calls a tool of its own.
//
// The stored rows carry no id of their own (generate's Step 4 builds
// { contactId, name, title, email, accountId, accountName }), so a row is
// offered by its contactId. A row without a contact is kept and not offered; a
// contact on several rows is offered once, and leaving it out removes all its
// rows. A contact without an email address is neither offered nor kept, and the
// closing sentence says how many there were (cinatra-ai/cinatra#7973). A list
// with more contacts than the choice screen draws goes on without the review,
// keeping everyone else, and the closing sentence says so. Only a list that
// cannot be read ends the run.
//
// The jq programs are run with the jq command line tool, as the runtime's
// extract step runs them: an output whose program answers null or fails keeps
// its declared default.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components ?? {};
const GATE = "approval_gate";
const gate = refs[GATE];
const choice = gate?.metadata?.cinatra?.choice;

const CHOICE_KEYS = ["rowsFrom", "selection", "minSelected", "question", "submitLabel", "emptyText", "errorText"];
const RECIPIENTS_TYPE = "@cinatra-ai/campaigns:recipients";
/** The row bound of the application's choice screen (cinatra packages/agent-ui-protocol/src/a2ui-surface-reader.ts, `items`). */
const ROW_CAP = 200;

const SENTENCES = Object.freeze({
  changed: "The list has changed. Start again.",
  unread: "The recipient list of this run could not be read, so no recipients were confirmed.",
  listGone: "The recipient list of this run could not be read again, so no recipient was left out and no recipients were confirmed.",
  answerUnread: "The answer at the recipient review could not be read, so no recipient was left out and no recipients were confirmed.",
  notOffered: "The answer at the recipient review names a recipient that was not offered, so no recipient was left out and no recipients were confirmed.",
});

// ---- the runner of the template and extract steps ----

const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

/** Jinja's `tojson` (htmlsafe_json_dumps): JSON with <, >, & and ' as \u escapes. */
const jinjaToJson = (value) =>
  JSON.stringify(value ?? null).replace(/[<>&']/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

function renderTemplate(step, inputs) {
  if (/\{\{|\{%|\{#/.test(step.template.replace(TEMPLATE_SLOT, ""))) {
    throw new Error(`${step.id}: a template form this test does not render`);
  }
  return step.template.replace(TEMPLATE_SLOT, (_, name) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`${step.id}: the slot ${name} has no input`);
    return jinjaToJson(inputs[name]).replace(/`/g, "\\u0060");
  });
}

function jq(program, text) {
  try {
    return JSON.parse(execFileSync("jq", ["-c", program], {
      input: text, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
    }));
  } catch {
    return null;
  }
}

function extract(step, text) {
  assert.equal(text.includes("```"), false, `${step.id} is given no code fence`);
  JSON.parse(text);
  const outputs = {};
  for (const output of step.outputs) {
    const answer = jq(step.output_values[output.title], text);
    outputs[output.title] = answer === null ? output.default : answer;
  }
  return outputs;
}

const reviewRef = (confirmedRecipientsRef) =>
  extract(refs.review_ref, renderTemplate(refs.review_ref_wrap, { confirmedRecipientsRef }));
const reviewRows = (type, data) => extract(refs.review_rows, renderTemplate(refs.review_rows_wrap, { type, data }));
const applyPick = (data, userResponse, review = "ok", version = 3, versionNow = 3) =>
  extract(refs.apply_pick, renderTemplate(refs.apply_wrap, { data, review, userResponse, version, versionNow }));

/** The branch a BranchingNode takes for a value. */
const branchOf = (step, value) => (Object.hasOwn(step.mapping, value) ? step.mapping[value] : "default");

const controlEdges = (oas.control_flow_connections ?? []).map((e) => ({
  from: e.from_node.$component_ref,
  branch: e.from_branch ?? null,
  to: e.to_node.$component_ref,
}));
const nextOf = (from, branch = null) =>
  controlEdges.filter((e) => e.from === from && e.branch === branch).map((e) => e.to);
const dataEdge = (from, output, to, input) =>
  (oas.data_flow_connections ?? []).filter(
    (e) =>
      e.source_node.$component_ref === from &&
      e.source_output === output &&
      e.destination_node.$component_ref === to &&
      e.destination_input === input,
  ).length;

/** The closing message as the runtime renders it: comments, `if`/`elif`/`else` and `{{ }}` of its inputs. */
function renderSummary(values) {
  const vars = { overCount: 0, reviewCap: 0, noEmailCount: 0, mailCount: 0, ...values };
  const js = (text) => text.replace(/\bnot\b/g, "!").replace(/\band\b/g, "&&");
  const read = (text) => Function(...Object.keys(vars), `return (${js(text)});`)(...Object.values(vars));
  let out = "";
  const open = []; // one entry per open if: is its block shown, and was a branch taken
  const shown = () => open.every((o) => o.shown);
  for (const part of refs.selection_summary.message.replace(/\{#[\s\S]*?#\}/g, "").split(/(\{%.*?%\}|\{\{.*?\}\})/)) {
    const [, word, rest] = /^\{% (\w+) ?(.*?) %\}$/.exec(part) ?? [];
    const last = open.at(-1);
    if (word === "if") {
      const taken = shown() && Boolean(read(rest));
      open.push({ shown: taken, taken });
    } else if (word === "elif" || word === "else") {
      last.shown = false;
      last.shown = !last.taken && (word === "else" || Boolean(read(rest)));
      last.taken ||= last.shown;
    } else if (word === "endif") open.pop();
    else if (word) throw new Error(`a template form this test does not render: ${part}`);
    else if (shown()) out += part.startsWith("{{") ? String(read(part.slice(2, -2))) : part;
  }
  assert.equal(open.length, 0);
  return out;
}

const recipient = (contactId, extra = {}) => ({
  contactId,
  name: `Name ${contactId}`,
  title: "CTO",
  email: `${contactId}@example.com`,
  accountId: `acc-${contactId}`,
  accountName: `Company ${contactId}`,
  ...extra,
});
const listData = (rows) => ({
  cinatra_agent_run_id: "run-1",
  confirmedRecipients: rows,
  recipientCount: rows.length,
  sourceListId: "list-1",
  sourceListName: "Prospects",
});
const answer = (...ids) => JSON.stringify({ selected: ids.map((id) => ({ id, title: `Name ${id}` })) });

/** The stored answer the host resumes a step with when files were attached to it (cinatra-ai/cinatra#7570). */
const withFile = (text) =>
  JSON.stringify({
    text,
    attachments: [{ artifactId: "file-1", representationRevisionId: "file-rev-1", digest: "sha256:0", mime: "text/plain", originKind: "upload" }],
  });

// ---- the declaration ----

test("the review declares a choice with exactly the keys the application reads", () => {
  assert.ok(choice && typeof choice === "object" && !Array.isArray(choice), "the gate declares no choice");
  assert.deepEqual(Object.keys(choice).sort(), [...CHOICE_KEYS].sort());
  assert.deepEqual(choice, {
    rowsFrom: "rows",
    selection: "several",
    minSelected: 0,
    question: "Which recipients should this run leave out?",
    submitLabel: "Continue",
    emptyText: "There are no recipients to review.",
    errorText: "The recipients of this run could not be shown, so none can be left out.",
  });
});

test("the gate sits in the root flow, surfaces its rows and names no screen and no decision", () => {
  assert.equal(gate?.component_type, "InputMessageNode");
  assert.equal(gate.id, GATE);
  assert.ok(oas.nodes.some((n) => n.$component_ref === GATE), "the root flow does not list the gate in its own nodes");
  const ids = JSON.stringify(oas).match(new RegExp(`"id":\\s*"${GATE}"`, "g")) ?? [];
  assert.equal(ids.length, 1, "the gate's id is the value of another id key");
  const meta = gate.metadata.cinatra;
  assert.equal(meta.surfaceGateInputs, true);
  assert.equal(meta.requiresApproval, true);
  for (const key of ["renderer", "inputRenderers", "inputMessageSchema", "artifactReview"]) {
    assert.equal(Object.hasOwn(meta, key), false, `the gate still declares ${key}`);
  }
  assert.equal(/"(decision|note)"/.test(JSON.stringify(gate)), false, "the gate still declares a decision or a note");
  assert.deepEqual((gate.inputs ?? []).map((i) => i.title), [choice.rowsFrom]);
  assert.equal(gate.inputs[0].type, "array");
  assert.deepEqual((gate.outputs ?? []).map((o) => o.title), ["userResponse"]);
});

test("the rows come from the list generate saved, read by the host's objects_read", () => {
  assert.equal(dataEdge("review_rows", "rows", GATE, "rows"), 1, "the rows input has not exactly one source");
  assert.equal(dataEdge("generate", "confirmedRecipientsRef", "review_ref_wrap", "confirmedRecipientsRef"), 1);
  assert.equal(dataEdge("review_ref", "listRef", "read_recipients", "listRef"), 1);
  assert.equal(dataEdge("read_recipients", "type", "review_rows_wrap", "type"), 1);
  assert.equal(dataEdge("read_recipients", "data", "review_rows_wrap", "data"), 1);
  const read = refs.read_recipients;
  assert.equal(read.data.tool, "objects_read");
  assert.deepEqual(read.data.input, { objectId: "{{ listRef }}" });
  assert.equal(read.metadata.cinatra.riskClass, "read_only");
  assert.deepEqual(nextOf("review_rows_branch", "ok"), [GATE]);
});

test("only a shown review reads the same list again before checking the answer", () => {
  assert.deepEqual(nextOf(GATE), ["read_recipients_again"]);
  assert.deepEqual(nextOf("read_recipients_again"), ["apply_wrap"]);
  assert.deepEqual(nextOf("review_rows_branch", "none"), ["apply_wrap"]);
  assert.deepEqual(nextOf("review_rows_branch", "over"), ["apply_wrap"]);

  const again = refs.read_recipients_again;
  assert.equal(again.component_type, "ApiNode");
  assert.equal(again.url, refs.read_recipients.url);
  assert.equal(again.http_method, refs.read_recipients.http_method);
  assert.deepEqual(again.data, refs.read_recipients.data);
  assert.deepEqual(again.inputs, refs.read_recipients.inputs);
  assert.equal(dataEdge("review_ref", "listRef", again.id, "listRef"), 1);
  for (const id of ["read_recipients", again.id]) {
    assert.equal(dataEdge("start", "agent_run_id", id, "agent_run_id"), 1);
  }
});

test("both versions reach the check and only the reviewed version reaches the write", () => {
  const version = { title: "version", type: "integer", default: 0 };
  assert.deepEqual(refs.read_recipients.outputs.find((o) => o.title === "version"), version);
  assert.deepEqual(refs.read_recipients_again.outputs, [version]);
  for (const [from, to, input] of [
    ["read_recipients", "apply_wrap", "version"],
    ["read_recipients_again", "apply_wrap", "versionNow"],
    ["read_recipients", "apply", "version"],
  ]) {
    assert.deepEqual(refs[to].inputs.find((i) => i.title === input), { ...version, title: input });
    const sources = oas.data_flow_connections.filter(
      (e) => e.destination_node.$component_ref === to && e.destination_input === input,
    );
    assert.deepEqual(sources.map((e) => [e.source_node.$component_ref, e.source_output]), [[from, "version"]]);
  }
});

test("the row cap is stated once in the flow, as the application's bound", () => {
  assert.match(refs.review_rows_wrap.template, new RegExp(`"cap": ${ROW_CAP}\\}$`));
  const outsidePrompt = JSON.stringify({ ...refs, generate: undefined });
  assert.equal((outsidePrompt.match(new RegExp(`\\b${ROW_CAP}\\b`, "g")) ?? []).length, 1);
});

// ---- the rows ----

test("each contact is one row: its contact as the id, its name as the title, title, email and company as the detail", () => {
  const out = reviewRows(RECIPIENTS_TYPE, listData([
    recipient("c1"),
    recipient("c2", { title: "", accountName: "", accountId: "acc-2" }),
    recipient("c3", { name: "  ", title: null, accountName: null, accountId: "" }),
  ]));
  assert.equal(out.verdict, "ok");
  assert.deepEqual(out.rows, [
    { id: "c1", title: "Name c1", detail: "CTO · c1@example.com · Company c1" },
    { id: "c2", title: "Name c2", detail: "c2@example.com · acc-2" },
    { id: "c3", title: "c3", detail: "c3@example.com" },
  ]);
  assert.equal(branchOf(refs.review_rows_branch, out.verdict), "ok");
});

test("a row without a contact is not offered, and a contact on several rows is offered once", () => {
  const out = reviewRows(RECIPIENTS_TYPE, listData([
    recipient("c1"),
    recipient(""),
    { name: "No contact", email: "x@example.com" },
    "not a row",
    recipient("c2"),
    recipient("c1", { email: "other@example.com" }),
  ]));
  assert.equal(out.verdict, "ok");
  assert.deepEqual(out.rows.map((r) => r.id), ["c1", "c2"]);
  assert.equal(out.rows[0].detail, "CTO · c1@example.com · Company c1", "the first row of a contact is shown");
});

test("a list with no contact to offer goes on without the review and keeps everyone", () => {
  for (const rows of [[], [recipient(""), { name: "No contact", email: "x@example.com" }]]) {
    const out = reviewRows(RECIPIENTS_TYPE, listData(rows));
    assert.equal(out.verdict, "none");
    assert.deepEqual(out.rows, []);
    assert.deepEqual(nextOf("review_rows_branch", branchOf(refs.review_rows_branch, out.verdict)), ["apply_wrap"]);
    const kept = applyPick(listData(rows), "", out.verdict);
    assert.equal(kept.verdict, "unchanged");
    assert.deepEqual(kept.kept, rows);
    assert.equal(kept.keptCount, rows.length);
    assert.equal(kept.patch, "{}");
  }
  for (const ref of ["", "   ", null]) {
    const out = reviewRef(ref);
    assert.equal(out.verdict, "none");
    assert.deepEqual(nextOf("review_ref_branch", branchOf(refs.review_ref_branch, out.verdict)), ["selection_summary"]);
  }
  const named = reviewRef(" 6f1c2a52-0d0e-4bb5-9a39-0d0c1c3f8e11 ");
  assert.deepEqual(named, { verdict: "ok", listRef: "6f1c2a52-0d0e-4bb5-9a39-0d0c1c3f8e11" });
  assert.deepEqual(nextOf("review_ref_branch", "ok"), ["read_recipients"]);
});

test("a list over the row cap goes on without the review, keeps everyone and says so", () => {
  const many = Array.from({ length: ROW_CAP + 1 }, (_, i) => recipient(`c${i}`));
  const out = reviewRows(RECIPIENTS_TYPE, listData(many));
  assert.equal(out.verdict, "over");
  assert.deepEqual(out.rows, []);
  assert.equal(out.overCount, ROW_CAP + 1);
  assert.equal(out.cap, ROW_CAP);
  assert.deepEqual(nextOf("review_rows_branch", branchOf(refs.review_rows_branch, out.verdict)), ["apply_wrap"]);
  // The gate did not run, so its answer is absent; even a stray answer is not read.
  for (const stray of ["", answer("c1")]) {
    const kept = applyPick(listData(many), stray, out.verdict);
    assert.equal(kept.verdict, "unchanged");
    assert.equal(kept.keptCount, ROW_CAP + 1);
    assert.deepEqual(kept.kept, many);
    assert.equal(kept.patch, "{}");
  }
  assert.deepEqual(nextOf("apply_branch", branchOf(refs.apply_branch, "unchanged")), ["selection_summary"]);
  // The closing sentence says why there was no review.
  assert.equal(dataEdge("review_rows", "overCount", "selection_summary", "overCount"), 1);
  assert.equal(dataEdge("review_rows", "cap", "selection_summary", "reviewCap"), 1);
  assert.equal(
    renderSummary({ overCount: out.overCount, reviewCap: out.cap, recipientCount: ROW_CAP + 1, proposedCount: ROW_CAP + 1 }),
    "This list has 201 recipients. The step to leave recipients out is offered for up to 200. 201 recipients were confirmed for the campaign.",
  );
  assert.equal(
    renderSummary({ overCount: 0, reviewCap: 0, recipientCount: 3, proposedCount: 3 }),
    "3 recipients were confirmed for the campaign.",
  );
  // A list at the cap is still offered whole; the cap counts contacts, not rows.
  assert.equal(reviewRows(RECIPIENTS_TYPE, listData(many.slice(0, ROW_CAP))).rows.length, ROW_CAP);
  const withRepeats = [...many.slice(0, ROW_CAP), recipient("c0"), recipient("")];
  assert.equal(reviewRows(RECIPIENTS_TYPE, listData(withRepeats)).verdict, "ok");
});

test("only a list that cannot be read ends the run, with its stated sentence", () => {
  const cases = [
    reviewRows("@cinatra-ai/campaigns:other", listData([recipient("c1")])),
    reviewRows(RECIPIENTS_TYPE, { recipients: [recipient("c1")] }),
    reviewRows(RECIPIENTS_TYPE, null),
  ];
  for (const out of cases) {
    assert.equal(out.verdict, "refused");
    assert.equal(out.sentence, SENTENCES.unread);
    assert.equal(branchOf(refs.review_rows_branch, out.verdict), "default");
  }
  assert.deepEqual(nextOf("review_rows_branch", "default"), ["review_refuse"]);
  assert.equal(refs.review_refuse.data.tool, "run_refuse");
  assert.deepEqual(refs.review_refuse.data.input, { sentence: "{{ sentence }}" });
  assert.equal(dataEdge("review_rows", "sentence", "review_refuse", "sentence"), 1);
  assert.equal(dataEdge("review_rows", "sentence", "review_refused", "sentence"), 1);
  assert.deepEqual(nextOf("review_refuse"), ["review_refused"]);
  assert.deepEqual(nextOf("review_refused"), ["end"]);
});

// ---- the answer ----

test("a changed or invalid list version refuses the review before reading the answer", () => {
  const data = listData([recipient("c1"), recipient("c2")]);
  for (const out of [
    applyPick(data, answer("c1"), "ok", 3, 4),
    applyPick(data, answer(), "ok", 3, 4),
    applyPick(data, "not json", "ok", 3, 4),
    applyPick(data, answer("c1"), "ok", 0, 0),
    applyPick(data, answer("c1"), "ok", 1.5, 1.5),
    applyPick(data, answer("c1"), "ok", "3", "3"),
  ]) {
    assert.equal(out.verdict, "refused");
    assert.equal(out.sentence, SENTENCES.changed);
    assert.equal(out.patch, "{}");
    assert.equal(branchOf(refs.apply_branch, out.verdict), "default");
  }
  assert.equal(applyPick(data, answer("c1"), "ok", 1, 1).verdict, "ok");
});

test("ticking nothing keeps every recipient and writes nothing", () => {
  const rows = [recipient("c1"), recipient("c2"), recipient("c3")];
  const out = applyPick(listData(rows), answer());
  assert.equal(out.verdict, "unchanged");
  assert.deepEqual(out.kept, rows);
  assert.equal(out.keptCount, 3);
  assert.equal(out.patch, "{}", "a review that ticked nothing writes nothing");
  assert.deepEqual(nextOf("apply_branch", branchOf(refs.apply_branch, out.verdict)), ["selection_summary"]);
});

test("the ticked contacts are left out of what is written, the others kept whole and in order", () => {
  const rows = [recipient("c1"), recipient("c2"), recipient("c3"), recipient("c4")];
  const out = applyPick(listData(rows), answer("c3", "c1", "c3"));
  assert.equal(out.verdict, "ok");
  assert.deepEqual(out.kept, [rows[1], rows[3]]);
  assert.equal(out.keptCount, 2);
  assert.deepEqual(JSON.parse(out.patch), { confirmedRecipients: [rows[1], rows[3]], recipientCount: 2 });
  assert.deepEqual(nextOf("apply_branch", branchOf(refs.apply_branch, out.verdict)), ["apply"]);
  // Every recipient ticked: the list is written empty.
  const all = applyPick(listData(rows), answer("c1", "c2", "c3", "c4"));
  assert.deepEqual(JSON.parse(all.patch), { confirmedRecipients: [], recipientCount: 0 });
  assert.equal(all.keptCount, 0);
});

// red-first-pin: a tick sent with an attached file ended the run as an answer that could not be read (cinatra-ai/cinatra#7570)
test("a review answered with an attached file is applied as the same answer without it", () => {
  const data = listData([recipient("c1"), recipient("c2"), recipient("c3")]);
  for (const [ids, verdict] of [[["c2"], "ok"], [[], "unchanged"], [["c9"], "refused"]]) {
    const out = applyPick(data, withFile(answer(...ids)));
    assert.equal(out.verdict, verdict);
    assert.deepEqual(out, applyPick(data, answer(...ids)));
  }
  // Another object is no answer with files: it is refused as before.
  const odd = applyPick(data, JSON.stringify({ text: answer("c2"), attachments: [], more: 1 }));
  assert.equal(odd.sentence, SENTENCES.answerUnread);
  assert.equal(odd.patch, "{}");
});

test("leaving out a contact removes all its rows; a row without a contact is kept", () => {
  const noContact = { name: "No contact", email: "x@example.com" };
  const rows = [recipient("c1"), noContact, recipient("c2"), recipient("c1", { email: "other@example.com" })];
  const out = applyPick(listData(rows), answer("c1"));
  assert.equal(out.verdict, "ok");
  assert.deepEqual(out.kept, [noContact, rows[2]]);
  assert.deepEqual(JSON.parse(out.patch), { confirmedRecipients: [noContact, rows[2]], recipientCount: 2 });
});

test("an answer that cannot be read, or ticks a recipient not offered, ends the run before anything is written", () => {
  const data = listData([recipient("c1"), recipient("c2"), recipient("c3", { email: "" })]);
  const cases = [
    [applyPick(data, ""), SENTENCES.answerUnread],
    [applyPick(data, "not json"), SENTENCES.answerUnread],
    [applyPick(data, JSON.stringify({ selected: "c1" })), SENTENCES.answerUnread],
    [applyPick(data, JSON.stringify({ selected: [{ title: "Name c1" }] })), SENTENCES.answerUnread],
    [applyPick(data, answer("c9")), SENTENCES.notOffered],
    [applyPick(data, answer("c3")), SENTENCES.notOffered],
    [applyPick(null, answer("c1")), SENTENCES.listGone],
  ];
  for (const [out, sentence] of cases) {
    assert.equal(out.verdict, "refused");
    assert.equal(out.sentence, sentence);
    assert.equal(out.patch, "{}");
    assert.equal(branchOf(refs.apply_branch, out.verdict), "default");
  }
  assert.deepEqual(nextOf("apply_branch", "default"), ["apply_refuse"]);
  assert.equal(refs.apply_refuse.data.tool, "run_refuse");
  assert.equal(dataEdge("apply_pick", "sentence", "apply_refuse", "sentence"), 1);
  assert.deepEqual(nextOf("apply_refuse"), ["apply_refused"]);
  assert.deepEqual(nextOf("apply_refused"), ["end"]);
});

test("without the review, the answer's check never answers a write", () => {
  const data = listData([recipient("c1"), recipient("c2")]);
  for (const review of ["none", "over", "", "refused"]) {
    for (const stray of ["", answer("c1"), "not json"]) {
      const out = applyPick(data, stray, review);
      assert.deepEqual(applyPick(data, stray, review, 3, 4), out);
      assert.equal(out.verdict, "unchanged", `review ${JSON.stringify(review)} with ${JSON.stringify(stray)}`);
      assert.equal(out.patch, "{}");
    }
  }
  assert.equal(dataEdge("review_rows", "verdict", "apply_wrap", "review"), 1);
});

// ---- contacts without an email address (cinatra-ai/cinatra#7973) ----

const noMail = ["", "  \u00a0", null, undefined, 7].map((email, i) => recipient(`n${i}`, { email }));

test("a contact without an email address is not offered", () => {
  const out = reviewRows(RECIPIENTS_TYPE, listData([noMail[0], recipient("c1"), ...noMail.slice(1), recipient("c2")]));
  assert.equal(out.verdict, "ok");
  assert.deepEqual(out.rows.map((r) => r.id), ["c1", "c2"]);
  assert.equal(reviewRows(RECIPIENTS_TYPE, listData(noMail)).verdict, "none", "nobody is left to offer");
  // Contacts without an address do not count towards the bound of the screen.
  const atCap = Array.from({ length: ROW_CAP }, (_, i) => recipient(`c${i}`));
  assert.equal(reviewRows(RECIPIENTS_TYPE, listData([...atCap, ...noMail])).verdict, "ok");
  const over = reviewRows(RECIPIENTS_TYPE, listData([...atCap, recipient("one-more"), ...noMail]));
  assert.deepEqual([over.verdict, over.overCount], ["over", ROW_CAP + 1]);
});

test("a contact without an email address is left out of the saved list, with and without the review", () => {
  const [c1, c2] = [recipient("c1"), recipient("c2")];
  const data = listData([noMail[0], c1, ...noMail.slice(1), c2]);
  for (const [review, userResponse, kept] of [
    ["ok", answer(), [c1, c2]], ["ok", answer("c1"), [c2]], ["over", "", [c1, c2]], ["none", "", [c1, c2]],
  ]) {
    const out = applyPick(data, userResponse, review);
    assert.equal(out.verdict, "ok", review);
    assert.deepEqual(out.kept, kept);
    assert.deepEqual(JSON.parse(out.patch), { confirmedRecipients: kept, recipientCount: kept.length });
    assert.equal(out.keptCount, kept.length);
    assert.deepEqual([out.noEmailCount, out.mailCount], [noMail.length, 2]);
  }
  assert.equal(applyPick(listData([c1, c2]), answer("c1")).noEmailCount, 0, "a ticked contact is not counted");
});

test("the closing message says how many contacts had no email address", () => {
  for (const count of ["noEmailCount", "mailCount"]) assert.equal(dataEdge("apply_pick", count, "selection_summary", count), 1);
  for (const [values, text] of [
    [{ recipientCount: 12, proposedCount: 15, noEmailCount: 3, mailCount: 12 },
      "3 contacts have no email address and were left out. 12 recipients were confirmed for the campaign."],
    [{ recipientCount: 12, proposedCount: 13, noEmailCount: 1, mailCount: 12 },
      "1 contact has no email address and was left out. 12 recipients were confirmed for the campaign."],
    [{ recipientCount: 0, proposedCount: 3, noEmailCount: 3 },
      "No recipients were confirmed: none of the 3 contacts has an email address."],
    [{ recipientCount: 0, proposedCount: 1, noEmailCount: 1 },
      "No recipients were confirmed: the contact has no email address."],
    [{ recipientCount: 0, proposedCount: 5, noEmailCount: 3, mailCount: 2 },
      "3 contacts have no email address and were left out. No recipients were confirmed: all 2 proposed recipients were removed in the review."],
    [{ recipientCount: 0, proposedCount: 2, mailCount: 2 },
      "No recipients were confirmed: all 2 proposed recipients were removed in the review."],
    [{ recipientCount: 0, proposedCount: 0 },
      "No recipients were selected: the list you picked could not be read, was larger than the recipient limit, or held no contact with a name and a company, so nothing was added to the campaign."],
  ]) assert.equal(renderSummary(values), text);
});

// ---- the write ----

test("the kept recipients are written onto the same list by the host's objects_update", () => {
  const apply = refs.apply;
  assert.equal(apply.data.tool, "objects_update");
  assert.deepEqual(apply.data.input, { objectId: "{{ listRef }}", data: "{{ patch }}", expectedVersion: "{{ version }}" });
  assert.equal(dataEdge("review_ref", "listRef", "apply", "listRef"), 1, "the write does not name the list generate saved");
  assert.equal(dataEdge("apply_pick", "patch", "apply", "patch"), 1);
  assert.equal(dataEdge("approval_gate", "userResponse", "apply_wrap", "userResponse"), 1);
  assert.equal(dataEdge("read_recipients", "data", "apply_wrap", "data"), 1);
  assert.deepEqual(nextOf("apply_branch", "ok"), ["apply"]);
  assert.deepEqual(nextOf("apply"), ["selection_summary"]);
  // The reference handed on is generate's: the write keeps it naming the reviewed list.
  assert.equal(dataEdge("generate", "confirmedRecipientsRef", "end", "confirmedRecipientsRef"), 1);
  assert.equal(dataEdge("apply_pick", "kept", "end", "confirmedRecipients"), 1);
  assert.equal(dataEdge("apply_pick", "keptCount", "end", "recipientCount"), 1);
});

test("no step calls a tool of its own: only the host's generic steps", () => {
  const text = JSON.stringify(oas) + JSON.stringify(pkg);
  assert.equal(/email_outreach_recipients_update/.test(text), false);
  assert.equal(/campaign-recipients-review/.test(JSON.stringify(oas)), false);
  const tools = Object.values(refs)
    .filter((n) => n.component_type === "ApiNode" && String(n.url).endsWith("/api/agents/passthrough"))
    .map((n) => n.data.tool);
  assert.deepEqual([...new Set(tools)].sort(), ["objects_read", "objects_update", "run_refuse"]);
});
