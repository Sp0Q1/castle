// What `notDrawn` lets through is given to mermaid, and mermaid is asked what
// settings it took from the text. The answer has to be: none.
import assert from "node:assert/strict";
import { test } from "node:test";
import mermaid from "mermaid";
import { notDrawn } from "./diagramText.ts";

mermaid.initialize({
  startOnLoad: false,
  theme: "dark",
  securityLevel: "strict",
});

const DIAGRAM = "flowchart LR\n A-->B\n";
const settings = () => JSON.stringify(mermaid.mermaidAPI.getConfig());

/** Whether mermaid, reading this text, ends with other settings than the page's. */
async function takesSettings(text) {
  await mermaid.parse(DIAGRAM);
  const before = settings();
  await mermaid.parse(text, { suppressErrors: true });
  return settings() !== before;
}

/** Whether mermaid, reading this text, takes a node's shape from data behind the node. */
async function readsNodeData(text) {
  try {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(text);
    return [...diagram.db.getVertices().values()].some(
      (node) => node.type === "cyl",
    );
  } catch {
    return false;
  }
}

// The same numbers on every run.
function numbers(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const FOREST = "{init: {'theme':'forest'}}%%";
const READ_BY_MERMAID = {
  "a block before the diagram": `---\nconfig:\n  theme: forest\n---\n${DIAGRAM}`,
  "the block on one line": `---\nconfig: {theme: forest}\n---\n${DIAGRAM}`,
  "a form feed after the first ---": `---\f\nconfig:\n  theme: forest\n---\n${DIAGRAM}`,
  "the block indented": `  ---\n  config:\n    theme: forest\n  ---\n${DIAGRAM}`,
  "indented by a no-break space": ` ---\n config:\n   theme: forest\n ---\n${DIAGRAM}`,
  "lines ended by a carriage return": `---\rconfig:\r  theme: forest\r---\r${DIAGRAM}`,
  "a title and settings": `---\ntitle: T\nconfig:\n  theme: forest\n---\n${DIAGRAM}`,
  "a title and settings on one line": `---\ntitle: T\nconfig: {theme: forest}\n---\n${DIAGRAM}`,
  "a display mode": `---\ndisplayMode: compact\n---\n${DIAGRAM}`,
  "a settings line": `%%{init: {"theme":"forest"}}%%\n${DIAGRAM}`,
  "a settings line after the diagram": `${DIAGRAM}%%{init: {"theme":"forest"}}%%\n`,
  "a settings line with spaces": `%%{ init: {"theme":"forest"} }%%\n${DIAGRAM}`,
  initialize: `%%{initialize: {"theme":"forest"}}%%\n${DIAGRAM}`,
  wrap: `%%{wrap}%%\n${DIAGRAM}`,
  "behind a remark": `%% a %%{init: {"theme":"forest"}}%%\n${DIAGRAM}`,
  "joined by mermaid's own removal of remarks": `${DIAGRAM}%%%%}%%j\n${FOREST}\n`,
};

test("mermaid takes settings from these, and none of them is drawn", async () => {
  for (const [name, text] of Object.entries(READ_BY_MERMAID)) {
    assert.equal(await takesSettings(text), true, `mermaid: ${name}`);
    assert.notEqual(notDrawn(text), null, `drawn: ${name}`);
  }
});

const NODE_DATA_READ_BY_MERMAID = {
  "data behind a node": "flowchart LR\n A --> B@{ shape: cyl }\n",
  "a semicolon between, on a line with a style":
    "flowchart LR\n A --> B\n style A fill:#f9f ;B@;{ shape: cyl }\n",
  "a semicolon between, on a line with a class":
    "flowchart LR\n A --> B\n classDef c fill:#eee ;B@;{ shape: cyl }\n",
  "two semicolons between":
    "flowchart LR\n A --> B\n style A fill:#f9f ;classDef c fill:#eee ;B@;;{ shape: cyl }\n",
};

test("mermaid reads a node's data from these, and none of them is drawn", async () => {
  for (const [name, text] of Object.entries(NODE_DATA_READ_BY_MERMAID)) {
    assert.equal(await readsNodeData(text), true, `mermaid: ${name}`);
    assert.notEqual(notDrawn(text), null, `drawn: ${name}`);
  }
});

test("a text whose reading takes too long is not given to mermaid", () => {
  const lines = ["a: &a [x, x, x, x, x, x, x, x, x]"];
  for (const [from, to] of ["ab", "bc", "cd", "de", "ef", "fg", "gh", "hi"]) {
    lines.push(`${to}: &${to} [${Array(9).fill(`*${from}`).join(", ")}]`);
  }
  const block = `config:\n${lines.map((line) => `  ${line}`).join("\n")}`;
  for (const [open, shut] of [
    ["---\n", "\n---\n"],
    ["---\f\n", "\n---\n"],
    ["---\r", "\r---\r"],
    ["---\n\n", "\n---   \n"],
  ]) {
    assert.notEqual(notDrawn(`${open}${block}${shut}${DIAGRAM}`), null);
  }
  const indented = block.replaceAll("\n", "\n  ");
  assert.notEqual(notDrawn(`  ---\n  ${indented}\n  ---\n${DIAGRAM}`), null);

  const data = `{ ${lines.join(", ")}, h: *hi, w: *hi }`;
  assert.notEqual(notDrawn(`flowchart LR\n A@${data}\n`), null);
  assert.notEqual(
    notDrawn(`flowchart LR\n A --> B\n style A fill:#f9f ;B@;${data}\n`),
    null,
  );
});

test("what is drawn", async () => {
  const drawn = {
    "a diagram": DIAGRAM,
    "a title before it": `---\ntitle: The way in, step 1: the client's portal\n---\n${DIAGRAM}`,
    "the same from Windows": `---\r\ntitle: The way in\r\n---\r\n${DIAGRAM}`,
    "a remark": `flowchart LR\n  %% the way in, 100% of it\n A-->B\n`,
    "a remark line without words": `flowchart LR\n%%\n A-->B\n`,
    "a line between nodes": "flowchart LR\n A --- B\n",
    "one percent sign in a label": 'flowchart LR\n A["100% sure"] --> B\n',
    "an address in a label":
      'flowchart LR\n A["admin@corp.example"] --> B{open?}\n',
    "a line with a name of its own": "flowchart LR\n A e1@--> B\n",
  };
  for (const [name, text] of Object.entries(drawn)) {
    assert.equal(notDrawn(text), null, name);
    assert.equal(await takesSettings(text), false, name);
  }
});

test("what is not drawn says why", () => {
  const title = /only its title is read/;
  const remark = /%% begins a remark/;
  assert.match(notDrawn(`---\ntitle: [a, b]\n---\n${DIAGRAM}`), title);
  assert.match(notDrawn(`---\ntitle: &a x\n---\n${DIAGRAM}`), title);
  assert.match(
    notDrawn(`---\ntitle: ${"x".repeat(201)}\n---\n${DIAGRAM}`),
    title,
  );
  assert.match(notDrawn(`---\n---\n${DIAGRAM}`), title);
  assert.match(notDrawn(`\n---\ntitle: T\n---\n${DIAGRAM}`), title);
  assert.match(notDrawn(`---\ntitle: T\n---`), title);
  assert.match(notDrawn(`flowchart LR\n A["50%% off"]\n`), remark);
  assert.match(notDrawn(`flowchart LR\n%%% three\n A-->B\n`), remark);
  assert.match(notDrawn(`flowchart LR\n A-->B %% behind a line\n`), remark);
  assert.match(notDrawn(`---\ntitle: 100%% of it\n---\n${DIAGRAM}`), remark);
  assert.match(
    notDrawn("flowchart LR\n A@{ shape: cyl }\n"),
    /node's own data/,
  );
});

test("no text that begins with --- and is drawn gives mermaid settings", async () => {
  const leads = [
    "",
    " ",
    "  ",
    "\t",
    "\f",
    "\v",
    " ",
    "﻿",
    " ",
    "\n",
    "\r",
    "\r\n",
  ];
  const behind = ["", " ", "\t", "\f", " "];
  const ends = ["\n", "\r\n", "\r", "\n\n"];
  const blocks = [
    ["config:", "  theme: forest"],
    ["config: {theme: forest}"],
    ["title: T", "config:", "  theme: forest"],
    ["displayMode: compact"],
    ["title: T"],
    ["title: T", ""],
    ["title: T", "config: {theme: forest}"],
    ["title: {config: {theme: forest}}"],
    ["title: &a T"],
    ["title: T", "---", "config: {theme: forest}"],
  ];
  let drawn = 0;
  let texts = 0;
  for (const lead of leads) {
    const indent = /[\n\r]/.test(lead) ? "" : lead;
    for (const after of behind) {
      for (const end of ends) {
        for (const block of blocks) {
          for (const shut of behind) {
            const text = [
              `${lead}---${after}`,
              ...block.map((line) => indent + line),
              `${indent}---${shut}`,
              DIAGRAM,
            ].join(end);
            texts += 1;
            if (notDrawn(text) === null) {
              drawn += 1;
              assert.equal(
                await takesSettings(text),
                false,
                JSON.stringify(text),
              );
            }
          }
        }
      }
    }
  }
  assert.equal(texts, 12000);
  assert.ok(drawn >= 2, `only ${drawn} of them are drawn`);
});

test("no text with percent signs that is drawn gives mermaid settings", async () => {
  const parts = [
    "%%",
    "%%",
    "%",
    "{",
    "}",
    "}%%",
    "init",
    "wrap",
    ": ",
    " ",
    "\n",
    "\n",
    "\r",
    '{"theme":"forest"}',
    FOREST,
    "x",
    "j",
  ];
  const next = numbers(20261217);
  const pick = () => parts[Math.floor(next() * parts.length)];
  let drawn = 0;
  for (let n = 0; n < 4000 && drawn < 800; n += 1) {
    const made = Array.from({ length: 1 + Math.floor(next() * 7) }, pick).join(
      "",
    );
    const text =
      next() < 0.5 ? `${DIAGRAM}${made}\n` : `flowchart LR\n${made}\n A-->B\n`;
    if (notDrawn(text) === null) {
      drawn += 1;
      assert.equal(await takesSettings(text), false, JSON.stringify(text));
    }
  }
  assert.ok(drawn >= 400, `only ${drawn} of them are drawn`);
});

test("no text with an @ that is drawn has mermaid read a node's data", async () => {
  const before = [
    "",
    "A --> ",
    "%% x\n",
    "style A fill:#f9f ;",
    "classDef c fill:#eee ;",
    "style A fill:#f9f ;classDef c fill:#eee ;",
    "classDef c fill:#eee ;style A fill:#f9f ;",
  ];
  const between = [
    "",
    ";",
    ";;",
    ";;;",
    " ",
    "; ",
    " ;",
    "\n",
    ";\n",
    "\n%% x\n",
    "#59;",
  ];
  let drawn = 0;
  for (const start of before) {
    for (const gap of between) {
      const text = `flowchart LR\n A --> B\n ${start}B@${gap}{ shape: cyl }\n`;
      if (notDrawn(text) === null) {
        drawn += 1;
        assert.equal(await readsNodeData(text), false, JSON.stringify(text));
      }
    }
  }
  assert.ok(drawn >= 28, `only ${drawn} of them are drawn`);
});
