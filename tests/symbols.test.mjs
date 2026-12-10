import { test } from "node:test";
import assert from "node:assert/strict";
import { findSymbol, registerProvider } from "../symbols/index.mjs";
import javascript, { tokenize } from "../symbols/providers/javascript.mjs";

// Returns 1-based line and 0-based column of the nth occurrence of `name` in `source`
function at(source, name, nth = 0) {
  const lines = source.split("\n");
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const re = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
    let m;
    while ((m = re.exec(lines[i]))) {
      if (seen++ === nth) return { line: i + 1, col: m.index };
    }
  }
  throw new Error(`occurrence ${nth} of ${name} not found`);
}

function lookup(source, name, nth = 0, file = "a.ts") {
  return findSymbol({ file, source, name, ...at(source, name, nth) });
}

const lineNumbers = (entries) => entries.map((e) => e.line);

test("const: declaration and usages in its block", () => {
  const src = [
    "const total = 1;",
    "function f() {",
    "  return total + 1;",
    "}",
    "log(total);",
  ].join("\n");
  const r = lookup(src, "total", 1);
  assert.equal(r.mode, "scope");
  assert.equal(r.declaration.line, 1);
  assert.equal(r.declaration.kind, "const");
  assert.deepEqual(lineNumbers(r.usages), [3, 5]);
  assert.equal(r.usages[0].text, "  return total + 1;");
});

test("shadowing: inner declaration hides the outer one", () => {
  const src = [
    "const x = 1;", // 1
    "function f() {", // 2
    "  const x = 2;", // 3
    "  return x;", // 4
    "}", // 5
    "use(x);", // 6
  ].join("\n");
  const outer = lookup(src, "x", 3); // use(x)
  assert.equal(outer.declaration.line, 1);
  assert.deepEqual(lineNumbers(outer.usages), [6]);
  const inner = lookup(src, "x", 2); // return x
  assert.equal(inner.declaration.line, 3);
  assert.deepEqual(lineNumbers(inner.usages), [4]);
});

test("function params belong to the body scope", () => {
  const src = [
    "function add(a, b) {", // 1
    "  return a + b;", // 2
    "}", // 3
    "const a = 3;", // 4
    "add(a, 1);", // 5
  ].join("\n");
  const param = lookup(src, "a", 1);
  assert.equal(param.declaration.line, 1);
  assert.equal(param.declaration.kind, "param");
  assert.deepEqual(lineNumbers(param.usages), [2]);
  const top = lookup(src, "a", 3);
  assert.equal(top.declaration.line, 4);
  assert.deepEqual(lineNumbers(top.usages), [5]);
});

test("arrow params, with and without parens, block and expression bodies", () => {
  const src = [
    "const double = (n) => n * 2;", // 1
    "const triple = n => {", // 2
    "  return n * 3;", // 3
    "};", // 4
  ].join("\n");
  const first = lookup(src, "n", 1);
  assert.equal(first.declaration.line, 1);
  assert.deepEqual(lineNumbers(first.usages), [1]);
  const second = lookup(src, "n", 3);
  assert.equal(second.declaration.line, 2);
  assert.deepEqual(lineNumbers(second.usages), [3]);
});

test("TS typed params and destructured params", () => {
  const src = [
    "const f = ({ id, name }: Props, count: number): string => {", // 1
    "  return `${id}-${name}-${count}`;", // 2
    "};", // 3
  ].join("\n");
  assert.equal(lookup(src, "name", 1).declaration.line, 1);
  assert.deepEqual(lineNumbers(lookup(src, "name", 1).usages), [2]);
  assert.equal(lookup(src, "count", 1).declaration.kind, "param");
  assert.equal(lookup(src, "Props").mode, "text");
});

test("destructuring with renames and defaults", () => {
  const src = [
    "const { a: alias, b = alias, ...rest } = obj;", // 1
    "const [first, [second]] = list;", // 2
    "use(alias, b, rest, first, second);", // 3
  ].join("\n");
  for (const name of ["alias", "b", "rest", "first", "second"]) {
    const r = lookup(src, name, name === "alias" ? 2 : name === "b" ? 1 : 1);
    assert.equal(r.declaration?.line, name === "first" || name === "second" ? 2 : 1, name);
  }
  // `a` is a key, not a binding
  assert.equal(lookup(src, "a").mode, "text");
  assert.deepEqual(lineNumbers(lookup(src, "alias", 2).usages), [1, 3]);
});

test("imports are file-scoped", () => {
  const src = [
    'import fs, { readFile as read, join } from "node:fs";', // 1
    'import * as path from "node:path";', // 2
    "read(join(path.sep, fs.x));", // 3
  ].join("\n");
  assert.equal(lookup(src, "read", 1).declaration.kind, "import");
  assert.equal(lookup(src, "join", 1).declaration.line, 1);
  assert.equal(lookup(src, "path", 1).declaration.line, 2);
  assert.equal(lookup(src, "fs", 1).declaration.line, 1);
  // `readFile` is the imported name, not a local binding
  assert.equal(lookup(src, "readFile").mode, "text");
});

test("property accesses and object keys are not usages", () => {
  const src = [
    "const id = 1;", // 1
    "const o = { id: 2, id };", // 2
    "o.id = id;", // 3
  ].join("\n");
  const r = lookup(src, "id");
  assert.deepEqual(
    r.usages.map((u) => [u.line, u.col]),
    [
      [2, 19],
      [3, 7],
    ],
  );
});

test("var is function-scoped, let is block-scoped, for headers scope their body", () => {
  const src = [
    "function f() {", // 1
    "  if (x) {", // 2
    "    var v = 1;", // 3
    "    let l = 2;", // 4
    "  }", // 5
    "  return v + l;", // 6
    "}", // 7
    "for (const item of items) {", // 8
    "  use(item);", // 9
    "}", // 10
    "for (let i = 0; i < 3; i++) log(i);", // 11
  ].join("\n");
  assert.deepEqual(lineNumbers(lookup(src, "v").usages), [6]);
  assert.deepEqual(lineNumbers(lookup(src, "l").usages), []);
  assert.equal(lookup(src, "l", 1).mode, "text"); // outside its block: no declaration in scope
  assert.deepEqual(lineNumbers(lookup(src, "item").usages), [9]);
  assert.deepEqual(lineNumbers(lookup(src, "i").usages), [11, 11, 11]);
});

test("catch params and function/class declarations", () => {
  const src = [
    "class Store {}", // 1
    "function load() {", // 2
    "  try { return new Store(); } catch (err) { report(err); }", // 3
    "}", // 4
    "load();", // 5
  ].join("\n");
  assert.equal(lookup(src, "err", 1).declaration.kind, "catch");
  assert.deepEqual(lineNumbers(lookup(src, "Store", 1).usages), [3]);
  assert.equal(lookup(src, "load", 1).declaration.kind, "function");
});

test("strings, comments, templates and regexes are skipped", () => {
  const src = [
    "const name = 'x';", // 1
    "// name in a comment", // 2
    "const s = 'name' + \"name\" + `name ${name}`;", // 3
    "/* name */ const re = /name/g;", // 4
    "const t = `a ${`b ${name}`} c`;", // 5
  ].join("\n");
  const r = lookup(src, "name");
  assert.deepEqual(
    r.usages.map((u) => [u.line, u.col]),
    [
      [3, 36],
      [5, 20],
    ],
  );
});

test("a division is not mistaken for a regex", () => {
  const toks = tokenize("const r = a / b / c; const d = 1;");
  assert.ok(toks.some((t) => t.t === "id" && t.v === "d"));
});

test("fallbacks are flagged", () => {
  const src = "x = 1\nprint(x)\n";
  assert.equal(
    findSymbol({ file: "a.py", source: src, name: "x", line: 1, col: 0 }).reason,
    "no-provider",
  );
  assert.deepEqual(
    lineNumbers(findSymbol({ file: "a.py", source: src, name: "x", line: 1, col: 0 }).usages),
    [1, 2],
  );
  assert.equal(
    findSymbol({ file: "a.js", source: src, name: "x", line: null }).reason,
    "deleted-line",
  );
  assert.equal(
    findSymbol({ file: "a.js", source: src, name: "x", line: 2, col: 6 }).reason,
    "no-declaration",
  );
  assert.equal(
    findSymbol({ file: "a.js", source: src, name: "y", line: 1, col: 0 }).reason,
    "position-mismatch",
  );
  assert.equal(
    findSymbol({ file: "a.js", source: src, name: "const", line: 1, col: 0 }).mode,
    "none",
  );
  assert.equal(
    findSymbol({ file: "a.js", source: src, name: "a b", line: 1, col: 0 }).mode,
    "none",
  );
});

test("a displayed line that differs from head falls back to text search", () => {
  const src = "const a = 1;\nuse(a);";
  const same = findSymbol({
    file: "a.js",
    source: src,
    name: "a",
    line: 2,
    col: 4,
    lineText: "use(a);",
  });
  assert.equal(same.mode, "scope");
  const other = findSymbol({
    file: "a.js",
    source: src,
    name: "a",
    line: 2,
    col: 4,
    lineText: "a + 1;",
  });
  assert.equal(other.reason, "position-mismatch");
  assert.deepEqual(lineNumbers(other.usages), [1, 2]);
});

test("the JS/TS provider handles JS and TS files only", () => {
  for (const f of ["a.js", "b.tsx", "c.mjs", "d.cts"]) assert.ok(javascript.supports(f), f);
  for (const f of ["a.py", "b.rs", "README.md", "Makefile"]) assert.ok(!javascript.supports(f), f);
});

test("a registered provider is used for its files, without touching the server or the UI", () => {
  registerProvider({
    id: "fake",
    supports: (path) => path.endsWith(".fake"),
    isSymbol: (name) => name !== "def",
    findSymbol: (source, { name }) =>
      name === "known"
        ? { declaration: { line: 1, col: 4, kind: "def" }, usages: [{ line: 2, col: 0 }] }
        : null,
  });
  const src = "def known\nknown()";
  const r = findSymbol({ file: "x.fake", source: src, name: "known", line: 2, col: 0 });
  assert.equal(r.mode, "scope");
  assert.deepEqual(r.declaration, { line: 1, col: 4, kind: "def", text: "def known" });
  assert.deepEqual(r.usages, [{ line: 2, col: 0, text: "known()" }]);
  // Unresolved by the provider: text search, flagged
  const other = findSymbol({
    file: "x.fake",
    source: "other\nother",
    name: "other",
    line: 1,
    col: 0,
  });
  assert.equal(other.reason, "no-declaration");
  assert.equal(
    findSymbol({ file: "x.fake", source: src, name: "def", line: 1, col: 0 }).mode,
    "none",
  );
});

test("a failing provider falls back to text search", () => {
  registerProvider({
    id: "broken",
    supports: (path) => path.endsWith(".broken"),
    findSymbol: () => {
      throw new Error("boom");
    },
  });
  const r = findSymbol({ file: "x.broken", source: "a\na", name: "a", line: 1, col: 0 });
  assert.equal(r.reason, "no-declaration");
  assert.equal(r.usages.length, 2);
});

test("invalid providers are rejected", () => {
  assert.throws(() => registerProvider({ id: "nope" }));
});
