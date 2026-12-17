import assert from "node:assert/strict";
import { test } from "node:test";
import { onlyLineMarks } from "./lineMarks.ts";

const code = (meta) => ({ type: "code", lang: "js", meta, value: "x" });
const after = (meta) => {
  const tree = { type: "root", children: [code(meta)] };
  onlyLineMarks()(tree);
  return tree.children[0].meta;
};

test("a short list of lines is passed on as written", () => {
  for (const meta of [
    "{1}",
    "{1,3-5}",
    "{1, 3-5}",
    "{999}",
    "{1-999}",
    "{1,2,3,4,5,6,7,8}",
  ]) {
    assert.equal(after(meta), meta);
  }
});

test("anything else is not passed on", () => {
  for (const meta of [
    "{1000}",
    "{1-4000000000}",
    "{1,2,3,4,5,6,7,8,9}",
    "{1-999,1-999,1-999,1-999,1-999,1-999,1-999,1-999,1-999}",
    "{1..5}",
    "{-1}",
    "{1 - 5}",
    "{1,3} showLineNumbers",
    "showLineNumbers=99999999999",
    "title {1}",
    "{}",
    "",
    null,
    undefined,
  ]) {
    assert.equal(after(meta), null, String(meta));
  }
});

test("every code block of a text is looked at, however the text is built", () => {
  const deep = { type: "root", children: [] };
  let inner = deep;
  for (let depth = 0; depth < 200000; depth += 1) {
    const quote = { type: "blockquote", children: [] };
    inner.children.push(quote);
    inner = quote;
  }
  inner.children.push(code("{1-4000000000}"));
  onlyLineMarks()(deep);
  assert.equal(inner.children[0].meta, null);

  const wide = {
    type: "root",
    children: Array.from({ length: 300000 }, () => code("{1-4000000000}")),
  };
  onlyLineMarks()(wide);
  assert.ok(wide.children.every((block) => block.meta === null));
});
