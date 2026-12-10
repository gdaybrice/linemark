// JavaScript / TypeScript language provider: a dependency-free heuristic.
// Tokenizes the file (skipping strings, comments, templates, regexes), resolves the
// declaration whose scope contains the clicked identifier, then lists its usages in
// that scope, excluding property accesses and shadowing declarations.

const EXTENSIONS = new Set(["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"]);

const KEYWORDS = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends " +
    "false finally for function if import in instanceof let new null return super switch this " +
    "throw true try typeof var void while with yield await async of static get set from as " +
    "type interface namespace declare readonly public private protected abstract implements " +
    "undefined"
  ).split(" "),
);

// After these, a `/` starts a regex literal rather than a division
const REGEX_AFTER_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

const DECL_KEYWORDS = new Set(["const", "let", "var"]);
const NAMED_DECL_KEYWORDS = new Set([
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "namespace",
]);
const NOT_FUNCTION_PARENS = new Set(["if", "for", "while", "switch", "with", "return", "typeof"]);
const PARAM_MODIFIERS = new Set(["public", "private", "protected", "readonly"]);
const PUNCT3 = new Set(["..."]);
const PUNCT2 = new Set(["=>", "?."]);
const OPENERS = { "(": ")", "[": "]", "{": "}" };

const ID_START = /[A-Za-z_$ -￿]/;
const ID_PART = /[\w$ -￿]/;
// Tokens: identifiers, punctuation, and opaque string/number/template/regex chunks.
// Comments are dropped. Positions are 1-based lines and 0-based columns.
export function tokenize(src) {
  const tokens = [];
  const templateDepths = []; // brace depth inside each open `${`
  let i = 0;
  let line = 1;
  let lineStart = 0;

  const push = (t, v, start) => {
    tokens.push({ t, v, line, col: start - lineStart });
  };
  const newline = (at) => {
    line++;
    lineStart = at + 1;
  };
  const regexAllowed = () => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.t === "id") return REGEX_AFTER_KEYWORDS.has(prev.v);
    if (prev.t === "p") return ![")", "]", "}"].includes(prev.v);
    return false;
  };
  // Scans template text from i (just after ` or }) until ` or ${
  const scanTemplate = () => {
    const start = i;
    const startLine = line;
    const startCol = i - lineStart;
    while (i < src.length) {
      const c = src[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "\n") newline(i);
      if (c === "`") {
        i++;
        tokens.push({ t: "str", v: src.slice(start, i), line: startLine, col: startCol });
        return;
      }
      if (c === "$" && src[i + 1] === "{") {
        i += 2;
        tokens.push({ t: "tpl", v: "${", line: startLine, col: startCol });
        templateDepths.push(0);
        return;
      }
      i++;
    }
  };

  while (i < src.length) {
    const c = src[i];
    if (c === "\n") {
      newline(i);
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") newline(i);
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i;
      i++;
      // Unterminated strings stop at the end of the line (e.g. apostrophes in JSX text)
      while (i < src.length && src[i] !== c && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
      if (src[i] === c) i++;
      push("str", src.slice(start, i), start);
      continue;
    }
    if (c === "`") {
      i++;
      scanTemplate();
      continue;
    }
    if (c === "}" && templateDepths.length && templateDepths[templateDepths.length - 1] === 0) {
      templateDepths.pop();
      i++;
      scanTemplate();
      continue;
    }
    if (c === "/" && regexAllowed()) {
      const start = i;
      i++;
      let inClass = false;
      while (i < src.length && src[i] !== "\n") {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
        else if (src[i] === "/" && !inClass) break;
        i++;
      }
      i++;
      while (i < src.length && /[a-z]/i.test(src[i])) i++;
      push("re", src.slice(start, i), start);
      continue;
    }
    if (ID_START.test(c) || (c === "#" && ID_START.test(src[i + 1] || ""))) {
      const start = i;
      i++;
      while (i < src.length && ID_PART.test(src[i])) i++;
      push("id", src.slice(start, i), start);
      continue;
    }
    if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] || ""))) {
      const start = i;
      i++;
      while (i < src.length && /[\w.]/.test(src[i])) i++;
      push("num", src.slice(start, i), start);
      continue;
    }
    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    const v = PUNCT3.has(three) ? three : PUNCT2.has(two) ? two : c;
    if (templateDepths.length) {
      if (v === "{") templateDepths[templateDepths.length - 1]++;
      else if (v === "}") templateDepths[templateDepths.length - 1]--;
    }
    push("p", v, i);
    i += v.length;
  }
  return tokens;
}

// Bracket structure: matching closer of each opener, and the innermost open bracket of each token
function analyzeBrackets(tokens) {
  const match = new Map();
  const openOf = Array.from({ length: tokens.length }, () => -1);
  const stack = [];
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    openOf[k] = stack.length ? stack[stack.length - 1] : -1;
    if (tok.t !== "p") continue;
    if (OPENERS[tok.v]) {
      stack.push(k);
    } else if (tok.v === ")" || tok.v === "]" || tok.v === "}") {
      const top = stack[stack.length - 1];
      if (top !== undefined && OPENERS[tokens[top].v] === tok.v) {
        stack.pop();
        match.set(top, k);
        openOf[k] = stack.length ? stack[stack.length - 1] : -1;
      }
    }
  }
  return { match, openOf };
}

const isP = (tok, v) => tok?.t === "p" && tok.v === v;
const isId = (tok, v) => tok?.t === "id" && tok.v === v;

function enclosingBrace(ctx, k) {
  let o = ctx.openOf[k];
  while (o !== -1 && ctx.tokens[o].v !== "{") o = ctx.openOf[o];
  return o;
}

function rangeOfBlock(ctx, open) {
  if (open === -1) return [0, ctx.tokens.length - 1];
  return [open, ctx.match.get(open) ?? ctx.tokens.length - 1];
}

// A `{` that is a function body: `) {`, `) : T {`, `=> {`
function isFunctionBody(ctx, open) {
  const { tokens } = ctx;
  if (isP(tokens[open - 1], "=>")) return true;
  let k = open - 1;
  // Skip a simple TS return type
  while (k > 0 && !isP(tokens[k], ")") && !isP(tokens[k], "{") && !isP(tokens[k], ";")) k--;
  if (!isP(tokens[k], ")")) return false;
  const paren = [...ctx.match].find(([, close]) => close === k)?.[0];
  if (paren === undefined) return false;
  const before = tokens[paren - 1];
  return !(before?.t === "id" && NOT_FUNCTION_PARENS.has(before.v));
}

function functionScope(ctx, k) {
  let o = enclosingBrace(ctx, k);
  while (o !== -1 && !isFunctionBody(ctx, o)) o = enclosingBrace(ctx, o);
  return rangeOfBlock(ctx, o);
}

// End of an expression starting at k: first `,` / `;` at the same depth, or the closer of the enclosing bracket
function expressionEnd(ctx, k) {
  const { tokens, match } = ctx;
  let j = k;
  while (j < tokens.length) {
    const tok = tokens[j];
    if (tok.t === "p" && OPENERS[tok.v] && match.has(j)) {
      j = match.get(j) + 1;
      continue;
    }
    if (tok.t === "p" && [",", ";", ")", "]", "}"].includes(tok.v)) return j - 1;
    j++;
  }
  return tokens.length - 1;
}

// Scope of names bound in a `(` ... `)` header: params, catch, for (const x of ...)
function parenScope(ctx, paren) {
  const { tokens, match } = ctx;
  const close = match.get(paren);
  if (close === undefined) return rangeOfBlock(ctx, enclosingBrace(ctx, paren));
  let j = close + 1;
  // Skip a TS return type up to the body
  while (
    j < tokens.length &&
    !isP(tokens[j], "{") &&
    !isP(tokens[j], "=>") &&
    !isP(tokens[j], ";")
  ) {
    if (tokens[j].t === "p" && OPENERS[tokens[j].v] && match.has(j)) j = match.get(j);
    j++;
    if (j - close > 30) break;
  }
  if (isP(tokens[j], "=>")) {
    if (isP(tokens[j + 1], "{")) return [paren, match.get(j + 1) ?? tokens.length - 1];
    return [paren, expressionEnd(ctx, j + 1)];
  }
  if (isP(tokens[j], "{")) return [paren, match.get(j) ?? tokens.length - 1];
  // for (const x of xs) statement;
  return [paren, expressionEnd(ctx, close + 1)];
}

// A `(` whose content declares names: function/method/arrow params, catch, or a for header
function parenBinds(ctx, paren) {
  const { tokens, match } = ctx;
  const before = tokens[paren - 1];
  if (isId(before, "catch") || isId(before, "for")) return true;
  if (before?.t === "id" && NOT_FUNCTION_PARENS.has(before.v)) return false;
  const close = match.get(paren);
  if (close === undefined) return false;
  let j = close + 1;
  if (isP(tokens[j], ":")) {
    while (
      j < tokens.length &&
      !isP(tokens[j], "{") &&
      !isP(tokens[j], "=>") &&
      !isP(tokens[j], ";")
    )
      j++;
  }
  return isP(tokens[j], "=>") || (isP(tokens[j], "{") && before?.t === "id");
}

// Walks up destructuring brackets from a binding position; returns the bracket that starts the pattern
function patternRoot(ctx, k) {
  const { tokens, openOf } = ctx;
  let o = openOf[k];
  while (o !== -1 && (tokens[o].v === "{" || tokens[o].v === "[")) {
    const parent = openOf[o];
    const prev = tokens[o - 1];
    const nested =
      parent !== -1 &&
      (tokens[parent].v === "{" || tokens[parent].v === "[") &&
      prev?.t === "p" &&
      ["{", "[", ",", ":", "..."].includes(prev.v);
    if (!nested) return o;
    o = parent;
  }
  return o;
}

function importStatement(ctx, k) {
  const { tokens } = ctx;
  for (let j = k - 1; j >= 0 && k - j < 200; j--) {
    const tok = tokens[j];
    if (isP(tok, ";") || isId(tok, "from")) return false;
    if (isId(tok, "import")) return true;
    if (tok.t === "p" && !["{", ",", "*", "}"].includes(tok.v)) return false;
  }
  return false;
}

// Declaration of the identifier at token k, or null
function declarationAt(ctx, k) {
  const { tokens, openOf } = ctx;
  const prev = tokens[k - 1];
  const next = tokens[k + 1];

  if (prev?.t === "id" && DECL_KEYWORDS.has(prev.v)) {
    return { kind: prev.v, scope: bindingScope(ctx, k - 1, prev.v) };
  }
  if (prev?.t === "id" && NAMED_DECL_KEYWORDS.has(prev.v)) {
    return { kind: prev.v, scope: rangeOfBlock(ctx, enclosingBrace(ctx, k)) };
  }
  if (isP(prev, "*") && isId(tokens[k - 2], "function")) {
    return { kind: "function", scope: rangeOfBlock(ctx, enclosingBrace(ctx, k)) };
  }
  if (isId(next, "as") && !isP(prev, "*")) return null;
  if (
    (isId(prev, "import") ||
      isId(prev, "as") ||
      isId(prev, "type") ||
      isP(prev, "{") ||
      isP(prev, ",")) &&
    importStatement(ctx, k)
  ) {
    return { kind: "import", scope: [0, tokens.length - 1] };
  }
  // Single arrow param: x => ...
  if (isP(next, "=>") && !isP(prev, ")")) {
    return { kind: "param", scope: [k, expressionEndOrBlock(ctx, k + 1)] };
  }

  const bindingPrev =
    prev?.t === "p"
      ? ["(", ",", "...", "{", "[", ":"].includes(prev.v)
      : PARAM_MODIFIERS.has(prev?.v);
  if (!bindingPrev) return null;
  const parentOpen = openOf[k];
  if (parentOpen === -1) return null;
  const opener = tokens[parentOpen].v;
  // In `{ key: value }` patterns, the key is not a binding
  if (opener === "{" && isP(next, ":")) return null;
  if (isP(prev, ":") && opener !== "{") return null;

  const root = opener === "(" ? parentOpen : patternRoot(ctx, k);
  if (root === -1) return null;
  const rootTok = tokens[root];
  if (rootTok.v === "(") {
    if (root !== parentOpen && !["{", "["].includes(opener)) return null;
    if (!parenBinds(ctx, root)) return null;
    // for (const x of xs) is handled by the const/let/var branch
    return {
      kind: isId(tokens[root - 1], "catch") ? "catch" : "param",
      scope: parenScope(ctx, root),
    };
  }
  const beforeRoot = tokens[root - 1];
  if (beforeRoot?.t === "id" && DECL_KEYWORDS.has(beforeRoot.v)) {
    return { kind: beforeRoot.v, scope: bindingScope(ctx, root - 1, beforeRoot.v) };
  }
  // Destructured param: ({ a, b }) => ...
  const rootParent = openOf[root];
  if (rootParent !== -1 && tokens[rootParent].v === "(" && parenBinds(ctx, rootParent)) {
    return { kind: "param", scope: parenScope(ctx, rootParent) };
  }
  return null;
}

function expressionEndOrBlock(ctx, k) {
  if (isP(ctx.tokens[k], "{")) return ctx.match.get(k) ?? ctx.tokens.length - 1;
  return expressionEnd(ctx, k);
}

// Scope of a const/let/var keyword at index kw
function bindingScope(ctx, kw, kind) {
  const { tokens, openOf } = ctx;
  const parent = openOf[kw];
  // for (let i = 0; ...) / for (const x of xs)
  if (parent !== -1 && tokens[parent].v === "(" && isId(tokens[parent - 1], "for")) {
    return parenScope(ctx, parent);
  }
  if (kind === "var") return functionScope(ctx, kw);
  return rangeOfBlock(ctx, enclosingBrace(ctx, kw));
}

function isPropertyName(ctx, k) {
  const { tokens, openOf } = ctx;
  const prev = tokens[k - 1];
  if (isP(prev, ".") || isP(prev, "?.")) return true;
  // Object literal key `{ name: value }` (not a pattern binding, not a ternary)
  const next = tokens[k + 1];
  if (isP(next, ":") && (isP(prev, "{") || isP(prev, ",")) && openOf[k] !== -1) {
    return tokens[openOf[k]].v === "{";
  }
  return false;
}

function resolve(source, { name, line, col }) {
  const tokens = tokenize(source);
  const ctx = { tokens, ...analyzeBrackets(tokens) };
  const onLine = [];
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].t === "id" && tokens[k].v === name && tokens[k].line === line) onLine.push(k);
  }
  if (!onLine.length) return null;
  const clicked =
    onLine.find(
      (k) => col == null || (tokens[k].col <= col && col <= tokens[k].col + name.length),
    ) ?? onLine[0];

  const decls = [];
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].t !== "id" || tokens[k].v !== name || isPropertyName(ctx, k)) continue;
    const d = declarationAt(ctx, k);
    if (d) decls.push({ ...d, index: k });
  }
  const covering = decls
    .filter((d) => d.scope[0] <= clicked && clicked <= d.scope[1])
    .sort((a, b) => a.scope[1] - a.scope[0] - (b.scope[1] - b.scope[0]));
  const decl = covering[0];
  if (!decl) return null;

  const [start, end] = decl.scope;
  const shadows = decls.filter(
    (d) =>
      d !== decl &&
      d.scope[0] >= start &&
      d.scope[1] <= end &&
      d.scope[1] - d.scope[0] < end - start,
  );
  const usages = [];
  for (let k = start; k <= end; k++) {
    const tok = tokens[k];
    if (k === decl.index || tok.t !== "id" || tok.v !== name || isPropertyName(ctx, k)) continue;
    if (shadows.some((d) => d.scope[0] <= k && k <= d.scope[1])) continue;
    usages.push({ line: tok.line, col: tok.col });
  }
  const declTok = tokens[decl.index];
  return { declaration: { line: declTok.line, col: declTok.col, kind: decl.kind }, usages };
}

export default {
  id: "javascript",
  supports: (path) => EXTENSIONS.has(String(path).split(".").pop()?.toLowerCase()),
  isSymbol: (name) => !KEYWORDS.has(name),
  findSymbol: resolve,
};
