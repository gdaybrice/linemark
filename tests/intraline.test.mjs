import { test } from "node:test";
import assert from "node:assert/strict";
import "../intraline.js";

const { diffWords, markRanges } = globalThis.intraline;

const texts = (line, ranges) => ranges.map(([s, e]) => line.slice(s, e));

function changed(before, after) {
  const d = diffWords(before, after);
  return d && [texts(before, d.before), texts(after, d.after)];
}

test("an argument added at the end of a call highlights only itself", () => {
  assert.deepEqual(
    changed(
      "  await sendAll(userId, batches);",
      "  await sendAll(userId, batches, timeZone);",
    ),
    [[], [", timeZone"]],
  );
  assert.deepEqual(changed("f(a)", "f(a, timeZone)"), [[], [", timeZone"]]);
});

test("a renamed word is highlighted on both sides", () => {
  assert.deepEqual(changed("const total = sum(items);", "const count = sum(items);"), [
    ["total"],
    ["count"],
  ]);
});

test("neighbouring changed words form one range", () => {
  assert.deepEqual(changed("return one two + rest;", "return three four + rest;"), [
    ["one two"],
    ["three four"],
  ]);
});

test("lines too different are not highlighted", () => {
  assert.equal(diffWords("const user = await load(id);", "if (!ready) return;"), null);
  assert.equal(diffWords("foo(a, b);", "bar(c, d);"), null);
  assert.equal(diffWords("same", "same"), null);
  assert.equal(diffWords("x".repeat(3000), "x".repeat(3001)), null);
});

test("marks ranges across syntax highlighting tags and entities", () => {
  // Text is `a && "b"`
  const html = 'a &amp;&amp; <span class="s">&quot;b&quot;</span>';
  assert.equal(
    markRanges(html, [[3, 7]], "w"),
    'a &amp;<span class="w">&amp; </span><span class="s"><span class="w">&quot;b</span>&quot;</span>',
  );
  assert.equal(markRanges(html, [], "w"), html);
});
