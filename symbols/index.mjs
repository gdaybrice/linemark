// Symbol lookup: declaration and usages of the identifier clicked in the diff.
//
// Language support lives in providers (symbols/providers/*.mjs), loaded automatically.
// A provider is the default export of its module:
//
//   export default {
//     id: "python",                         // shown in logs and tests
//     supports: (path) => path.endsWith(".py"),
//     isSymbol: (name) => !KEYWORDS.has(name), // optional: reject keywords
//     // line is 1-based, col 0-based, both in the head version of the file.
//     // Return null when the position can't be resolved: the UI then falls back to text search.
//     findSymbol: (source, { name, line, col }) => ({
//       declaration: { line, col, kind },     // kind: free label ("const", "param", ...)
//       usages: [{ line, col }],
//     }),
//   };
//
// Files no provider supports, and lookups a provider can't resolve, fall back to a
// whole-word text search, flagged with a reason the UI displays.

import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WORD_CHAR = /[\p{L}\p{N}_$]/u;
export const IDENTIFIER_RE = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const MAX_USAGES = 500;

const providers = [];

export function registerProvider(provider) {
  if (typeof provider?.supports !== "function" || typeof provider.findSymbol !== "function") {
    throw new Error(`Invalid symbol provider: ${provider?.id ?? "unknown"}`);
  }
  providers.push(provider);
}

export function providerFor(file) {
  return providers.find((p) => p.supports(file)) ?? null;
}

const providersDir = join(dirname(fileURLToPath(import.meta.url)), "providers");
for (const name of readdirSync(providersDir).sort()) {
  if (!name.endsWith(".mjs")) continue;
  const mod = await import(pathToFileURL(join(providersDir, name)).href);
  registerProvider(mod.default);
}

function lineAt(lines, n) {
  return (lines[n - 1] ?? "").replace(/\s+$/, "");
}

function hasWordAt(text, name, at) {
  const before = text[at - 1];
  const after = text[at + name.length];
  return !(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after));
}

export function textSearch(source, name, reason) {
  const lines = source.split("\n");
  const usages = [];
  lines.forEach((text, idx) => {
    let from = 0;
    while (from <= text.length) {
      const at = text.indexOf(name, from);
      if (at === -1) break;
      if (hasWordAt(text, name, at))
        usages.push({ line: idx + 1, col: at, text: lineAt(lines, idx + 1) });
      from = at + name.length;
    }
  });
  return cap({ mode: "text", reason, name, declaration: null, usages });
}

function cap(result) {
  if (result.usages.length <= MAX_USAGES) return result;
  return { ...result, usages: result.usages.slice(0, MAX_USAGES), truncated: true };
}

// Finds the declaration and usages of `name`, clicked at (line, col) of the head version of `file`.
// `lineText` is the clicked line as displayed: if it differs from head, positions can't be trusted.
// `line` is null on a deleted line.
export function findSymbol({ file, source, name, line, col, lineText }) {
  const provider = providerFor(file);
  if (!IDENTIFIER_RE.test(name) || (provider?.isSymbol && !provider.isSymbol(name))) {
    return { mode: "none", reason: "not-identifier", name, declaration: null, usages: [] };
  }
  if (!line) return textSearch(source, name, "deleted-line");
  if (!provider) return textSearch(source, name, "no-provider");

  const lines = source.split("\n");
  const headLine = lineAt(lines, line);
  const shownMatches = lineText == null || headLine === lineText.replace(/\s+$/, "");
  let nameOnLine = false;
  for (let at = headLine.indexOf(name); at !== -1; at = headLine.indexOf(name, at + 1)) {
    if (hasWordAt(headLine, name, at)) nameOnLine = true;
  }
  if (!shownMatches || !nameOnLine) return textSearch(source, name, "position-mismatch");

  let resolved = null;
  try {
    resolved = provider.findSymbol(source, { name, line, col: col ?? null });
  } catch (err) {
    process.stderr.write(`Symbol provider ${provider.id ?? "?"} failed: ${err.message}\n`);
  }
  if (!resolved?.declaration) return textSearch(source, name, "no-declaration");

  const withText = (e) => ({ ...e, text: lineAt(lines, e.line) });
  return cap({
    mode: "scope",
    name,
    declaration: withText(resolved.declaration),
    usages: (resolved.usages ?? []).map(withText),
  });
}
