#!/usr/bin/env node

import { createServer } from "node:http";
import { execSync, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";
import { findSymbol } from "./symbols/index.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAX_BUFFER = 10 * 1024 * 1024;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const GIT_REF_RE = /^[a-zA-Z0-9_\-./@~^{}:]+$/;
function assertSafeRef(ref) {
  if (!GIT_REF_RE.test(ref)) {
    throw new Error(`Invalid git ref: ${ref}`);
  }
}

// `linemark [base]` reviews the working tree against one base.
// `linemark ref0 ref1 ... refN` reviews a stack of branches: one tab per ref0..ref1, ref1..ref2, ...
const args = process.argv.slice(2);
const stackRefs = args.length >= 2 ? args : null;
const baseRef = args[0] || "root";
if (stackRefs) {
  for (const ref of stackRefs) {
    assertSafeRef(ref);
    if (ref.startsWith("-")) throw new Error(`Invalid git ref: ${ref}`);
  }
} else if (baseRef !== "root" && baseRef !== "empty") {
  assertSafeRef(baseRef);
}

function safePath(cwd, file) {
  const filePath = resolve(cwd, file);
  return filePath.startsWith(cwd) ? filePath : null;
}

function resolveBootstrap() {
  const cwd = process.cwd();
  const execOpts = { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER };

  let mergeBase;
  let resolvedRef = baseRef;
  if (baseRef === "root" || baseRef === "empty") {
    mergeBase = EMPTY_TREE;
    try {
      resolvedRef = execSync("git rev-list --max-parents=0 --abbrev-commit HEAD", execOpts)
        .trim()
        .split("\n")[0];
    } catch {
      resolvedRef = "root";
    }
  } else {
    try {
      mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], execOpts).trim();
    } catch {
      try {
        resolvedRef = `origin/${baseRef}`;
        mergeBase = execFileSync("git", ["merge-base", resolvedRef, "HEAD"], execOpts).trim();
      } catch {
        process.stderr.write(
          `Warning: ref '${baseRef}' (and 'origin/${baseRef}') not found, falling back to HEAD\n`,
        );
        mergeBase = "HEAD";
        resolvedRef = "HEAD";
      }
    }
  }
  process.stderr.write(`Diffing against ${resolvedRef} (merge-base: ${mergeBase.slice(0, 8)})\n`);

  let headRef = "";
  try {
    headRef = execSync("git rev-parse --short HEAD", execOpts).trim();
  } catch {}

  let branchName = "";
  try {
    branchName = execSync("git rev-parse --abbrev-ref HEAD", execOpts).trim();
  } catch {}

  let hasWorktreeChanges = false;
  try {
    execSync("git diff --quiet HEAD", execOpts);
    const untracked = execSync("git ls-files --others --exclude-standard", execOpts).trim();
    hasWorktreeChanges = untracked.length > 0;
  } catch {
    hasWorktreeChanges = true;
  }

  return { cwd, baseRef, resolvedRef, mergeBase, headRef, branchName, hasWorktreeChanges };
}

function resolveCommit(ref, execOpts) {
  for (const name of [ref, `origin/${ref}`]) {
    try {
      const commit = execFileSync("git", ["rev-parse", "--verify", `${name}^{commit}`], {
        ...execOpts,
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      return { name, commit };
    } catch {}
  }
  throw new Error(`ref '${ref}' (and 'origin/${ref}') not found`);
}

// One tab of a stack review: committed changes of `head` since its merge-base with `base`
function resolveStackBootstrap(cwd, base, head) {
  const execOpts = { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER };
  const b = resolveCommit(base, execOpts);
  const h = resolveCommit(head, execOpts);
  const mergeBase = execFileSync("git", ["merge-base", b.commit, h.commit], execOpts).trim();
  process.stderr.write(`Tab ${b.name}..${h.name} (merge-base: ${mergeBase.slice(0, 8)})\n`);
  return {
    cwd,
    baseRef: base,
    resolvedRef: b.name,
    mergeBase,
    headRef: h.commit.slice(0, 7),
    headCommit: h.commit,
    branchName: h.name,
    hasWorktreeChanges: false,
    tabTitle: head,
  };
}

// "New" side of a file: the working tree, or the head commit in stack mode
function readHeadFile(bootstrap, file, encoding = "utf8") {
  if (bootstrap.headCommit) {
    return execFileSync("git", ["show", `${bootstrap.headCommit}:${file}`], {
      cwd: bootstrap.cwd,
      encoding: encoding || "buffer",
      maxBuffer: MAX_BUFFER,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
  const filePath = safePath(bootstrap.cwd, file);
  if (!filePath) throw new Error("Invalid path");
  return readFileSync(filePath, encoding);
}

function getDiff(bootstrap, commitHash) {
  const { cwd, mergeBase, headCommit } = bootstrap;
  const execOpts = { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER };

  let patch = "";

  const includeUntracked =
    !headCommit && (commitHash === "working" || commitHash === "all" || !commitHash);

  if (commitHash === "working" && !headCommit) {
    // Working tree only: diff HEAD against working tree (staged + unstaged)
    try {
      patch = execSync("git diff HEAD", execOpts);
    } catch {
      // no tracked changes
    }
  } else if (commitHash && commitHash !== "all" && commitHash !== "working") {
    assertSafeRef(commitHash);
    try {
      patch = execFileSync("git", ["diff", `${commitHash}~1`, commitHash], {
        ...execOpts,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      try {
        patch = execFileSync("git", ["diff", EMPTY_TREE, commitHash], execOpts);
      } catch {
        // no changes
      }
    }
  } else {
    // Full branch diff: merge base to working tree
    try {
      const range = headCommit ? [mergeBase, headCommit] : [mergeBase];
      patch = execFileSync("git", ["diff", ...range], execOpts);
    } catch {
      // no tracked changes
    }
  }

  if (includeUntracked) {
    // Untracked files
    let untrackedFiles = [];
    try {
      const raw = execSync("git ls-files --others --exclude-standard", execOpts);
      untrackedFiles = raw.trim().split("\n").filter(Boolean);
    } catch {
      // ignore
    }

    for (const file of untrackedFiles) {
      try {
        const fileDiff = execFileSync("git", ["diff", "--no-index", "/dev/null", file], execOpts);
        patch += "\n" + fileDiff;
      } catch (e) {
        if (e.stdout) patch += "\n" + e.stdout;
      }
    }
  }

  return { patch: patch.trim(), ...bootstrap };
}

function getCommits(bootstrap) {
  const { cwd, mergeBase, headCommit } = bootstrap;
  const execOpts = { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER };
  try {
    const raw = execFileSync(
      "git",
      ["log", "--format=%H%x00%h%x00%s%x00%an%x00%aI", `${mergeBase}..${headCommit || "HEAD"}`],
      execOpts,
    );
    return raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, subject, author, date] = line.split("\0");
        return { hash, shortHash, subject, author, date };
      });
  } catch {
    return [];
  }
}

function imgLines(images) {
  if (!images?.length) return "";
  return images.map((img) => `![image](${img})\n`).join("");
}

function formatFeedback(data, diffData) {
  const { annotations, generalComment, generalImages, approved, cancelled, skipped } = data;
  const title = diffData.tabTitle
    ? `## Code Review Feedback: ${diffData.tabTitle} (${diffData.baseRef}..${diffData.tabTitle})`
    : "## Code Review Feedback";

  if (cancelled) {
    return `${title}\n\nReview cancelled. No feedback provided.`;
  }
  if (skipped) {
    return `${title}\n\nNot reviewed. No feedback provided.`;
  }

  const baseLabel = `${diffData.resolvedRef}@${diffData.mergeBase.slice(0, 7)}`;
  const headLabel = diffData.branchName
    ? `${diffData.branchName}@${diffData.headRef}`
    : diffData.headRef;

  let md = `${title}\n`;
  md += `> Base: ${baseLabel} → Head: ${headLabel}${diffData.headCommit ? "" : " (+ working tree)"}\n`;

  if (approved) {
    md += "\nChanges approved.";
    if (!annotations?.length && !generalComment && !generalImages?.length) {
      return md + " No further action needed.";
    }
    md += " Comments below still apply.\n";
  }

  const byFile = new Map();
  for (const a of annotations || []) {
    if (!byFile.has(a.file)) byFile.set(a.file, []);
    byFile.get(a.file).push(a);
  }

  for (const [file, anns] of byFile) {
    md += `\n### File: ${file}\n`;
    const fileComments = anns.filter((a) => a.type === "file");
    const richComments = anns.filter((a) => a.type === "rich");
    const lineComments = anns.filter((a) => a.type !== "file" && a.type !== "rich");
    for (const a of fileComments) {
      md += `**File comment**: ${a.text}\n${imgLines(a.images)}`;
    }
    for (const a of richComments.sort((x, y) => (x.blockIndex || 0) - (y.blockIndex || 0))) {
      const snippetPreview = a.snippet ? a.snippet.slice(0, 80).replace(/\n/g, " ") : "";
      const ref = snippetPreview
        ? ` "${snippetPreview}${a.snippet.length > 80 ? "…" : ""}"`
        : ` block ${(a.blockIndex || 0) + 1}`;
      md += `**Re${ref}**: ${a.text}\n`;
      if (a.snippet) {
        md += `> ${a.snippet.split("\n").join("\n> ")}\n`;
      }
      md += imgLines(a.images);
    }
    for (const a of lineComments.sort((x, y) => (x.fromLine || x.line) - (y.fromLine || y.line))) {
      const newLabel = diffData.headCommit ? ` (head: ${headLabel})` : " (working tree)";
      const sideLabel = a.side === "left" ? ` (base: ${baseLabel})` : newLabel;
      const lineRef =
        a.fromLine && a.toLine && a.fromLine !== a.toLine
          ? `Lines ${a.fromLine}-${a.toLine}${sideLabel}`
          : `Line ${a.fromLine || a.line}${sideLabel}`;
      md += `**${lineRef}**: ${a.text}\n`;
      if (a.snippet) {
        md += `\`\`\`\n${a.snippet}\n\`\`\`\n`;
      }
      md += imgLines(a.images);
    }
  }

  if (generalComment || generalImages?.length) {
    md += `\n### General Comments\n`;
    if (generalComment) md += `${generalComment}\n`;
    md += imgLines(generalImages);
  }

  return md;
}

// Every review is also written to <tmpdir>/linemark/, so feedback survives a
// truncated stdout, a crashed agent, or a closed terminal.
const SAVE_DIR = join(tmpdir(), "linemark");

function savePrefix(cwd) {
  const repo = basename(cwd).replace(/[^a-zA-Z0-9_.-]/g, "_") || "review";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return join(SAVE_DIR, `${repo}-${stamp}`);
}

function saveFiles(files) {
  try {
    mkdirSync(SAVE_DIR, { recursive: true, mode: 0o700 });
    for (const [path, content] of files) {
      writeFileSync(path, content, { mode: 0o600 });
    }
    return true;
  } catch (err) {
    process.stderr.write(`Warning: could not save feedback to ${SAVE_DIR}: ${err.message}\n`);
    return false;
  }
}

function isEmptyFeedback(data) {
  return !data?.annotations?.length && !data?.generalComment && !data?.generalImages?.length;
}

async function main() {
  const cwd = process.cwd();
  const bootstraps = stackRefs
    ? stackRefs.slice(1).map((head, i) => resolveStackBootstrap(cwd, stackRefs[i], head))
    : [resolveBootstrap()];

  // Check if there are any changes at all
  if (bootstraps.every((b) => !getDiff(b).patch)) {
    process.stderr.write("No changes to review.\n");
    process.exit(0);
  }

  const toB64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
  const htmlTemplate = readFileSync(join(__dirname, "index.html"), "utf8");
  const launchPrefix = savePrefix(cwd);
  const tabs = bootstraps.map((bootstrap, i) => ({
    bootstrap,
    html: htmlTemplate.replace(
      "<!--__DIFF_DATA__-->",
      `<script>window.__BOOTSTRAP__ = JSON.parse(atob("${toB64(bootstrap)}"));</script>`,
    ),
    prefix: stackRefs
      ? `${launchPrefix}-${String(i + 1).padStart(2, "0")}-${bootstrap.tabTitle.replace(/[^a-zA-Z0-9_.-]/g, "_")}`
      : launchPrefix,
    done: false,
  }));
  const stackTemplate = stackRefs ? readFileSync(join(__dirname, "stack.html"), "utf8") : "";
  // Built per request so a reload shows the tabs that were already sent
  const stackHtml = () =>
    stackTemplate.replace(
      "<!--__STACK_DATA__-->",
      `<script>window.__STACK__ = JSON.parse(atob("${toB64(
        tabs.map(({ bootstrap: b, done }, i) => ({
          url: `/t/${i}/`,
          title: b.tabTitle,
          base: b.baseRef,
          done,
        })),
      )}"));</script>`,
    );

  let resolveAllDone;
  const allDone = new Promise((resolve) => {
    resolveAllDone = resolve;
  });

  // Each tab's feedback goes to stdout (and the temp directory) as soon as it is
  // submitted; the process exits once every tab is done.
  let output = "";
  function emitFeedback(tab, feedback) {
    if (tab.done) return;
    tab.done = true;
    const markdown = formatFeedback(feedback, tab.bootstrap);
    const chunk = (output ? "\n" : "") + markdown + "\n";
    output += chunk;
    const files = [
      [`${tab.prefix}.json`, JSON.stringify(feedback, null, 2)],
      [`${tab.prefix}.md`, markdown + "\n"],
    ];
    if (stackRefs) files.push([`${launchPrefix}.md`, output]);
    if (saveFiles(files)) {
      try {
        rmSync(`${tab.prefix}.draft.json`, { force: true });
        rmSync(`${tab.prefix}.draft.md`, { force: true });
      } catch {}
      const label = stackRefs ? ` for ${tab.bootstrap.tabTitle}` : "";
      process.stderr.write(`Feedback${label} saved to ${tab.prefix}.md\n`);
    }
    process.stdout.write(chunk);
    if (tabs.every((t) => t.done)) resolveAllDone();
  }

  const server = createServer((req, res) => {
    // Stack mode: tab n lives under /t/n/ (the UI uses relative URLs), / is the tab shell
    let tab = stackRefs ? null : tabs[0];
    const tabMatch = req.url?.match(/^\/t\/(\d+)(\/.*)?$/);
    if (tabMatch && tabs[Number(tabMatch[1])]) {
      if (!tabMatch[2]) {
        res.writeHead(301, { Location: `/t/${tabMatch[1]}/` });
        res.end();
        return;
      }
      tab = tabs[Number(tabMatch[1])];
      req.url = tabMatch[2];
    } else if (
      stackRefs &&
      req.method === "GET" &&
      (req.url === "/" || req.url === "/index.html")
    ) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(stackHtml());
      return;
    }
    if (!tab) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const { bootstrap, html: cachedHtml, prefix } = tab;

    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(cachedHtml);
      return;
    }

    if (req.method === "GET" && (req.url === "/api/diff" || req.url?.startsWith("/api/diff?"))) {
      const params = new URLSearchParams(req.url.split("?")[1] || "");
      const commit = params.get("commit") || "all";
      const diffData = getDiff(bootstrap, commit);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(diffData));
      return;
    }

    if (req.method === "GET" && req.url === "/api/commits") {
      const commits = getCommits(bootstrap);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(commits));
      return;
    }

    if (req.method === "GET" && req.url?.startsWith("/api/context?")) {
      const params = new URLSearchParams(req.url.split("?")[1]);
      const file = params.get("file");
      const start = parseInt(params.get("start"), 10);
      const end = parseInt(params.get("end"), 10);
      if (!file || isNaN(start) || isNaN(end) || start < 1 || end < start) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid parameters" }));
        return;
      }
      try {
        const content = readHeadFile(bootstrap, file);
        const allLines = content.split("\n");
        const lines = allLines.slice(start - 1, end);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ lines, start, end: Math.min(end, allLines.length) }));
      } catch {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "File not found" }));
      }
      return;
    }

    // Declaration and usages of an identifier, in the head version of the file
    if (req.method === "GET" && req.url?.startsWith("/api/symbols?")) {
      const params = new URLSearchParams(req.url.split("?")[1]);
      const file = params.get("file");
      const name = params.get("name");
      const line = parseInt(params.get("line"), 10);
      const col = parseInt(params.get("col"), 10);
      if (!file || !name || name.length > 200) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid parameters" }));
        return;
      }
      let source;
      try {
        source = readHeadFile(bootstrap, file);
      } catch {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "File not found" }));
        return;
      }
      const result = findSymbol({
        file,
        source,
        name,
        line: line > 0 ? line : null,
        col: col >= 0 ? col : null,
        lineText: params.get("text"),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }

    if (req.method === "GET" && req.url?.startsWith("/api/file-versions?")) {
      const params = new URLSearchParams(req.url.split("?")[1]);
      const file = params.get("file");
      if (!file) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Missing file parameter" }));
        return;
      }
      let oldContent = "";
      try {
        oldContent = execFileSync("git", ["show", `${bootstrap.mergeBase}:${file}`], {
          cwd: bootstrap.cwd,
          encoding: "utf8",
          maxBuffer: MAX_BUFFER,
        });
      } catch {}
      let newContent = "";
      try {
        newContent = readHeadFile(bootstrap, file);
      } catch {}
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ old: oldContent, new: newContent }));
      return;
    }

    if (req.method === "GET" && req.url?.startsWith("/api/raw-file?")) {
      const params = new URLSearchParams(req.url.split("?")[1]);
      const file = params.get("file");
      const ref = params.get("ref"); // "old" for base version, default is working tree
      if (!file) {
        res.writeHead(400);
        res.end("Missing file parameter");
        return;
      }
      try {
        let buf;
        if (ref === "old") {
          buf = execFileSync("git", ["show", `${bootstrap.mergeBase}:${file}`], {
            cwd: bootstrap.cwd,
            encoding: "buffer",
            maxBuffer: MAX_BUFFER,
          });
        } else {
          buf = readHeadFile(bootstrap, file, null);
        }
        const ext = file.split(".").pop()?.toLowerCase();
        const mimeMap = {
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          png: "image/png",
          gif: "image/gif",
          svg: "image/svg+xml",
          webp: "image/webp",
          ico: "image/x-icon",
          bmp: "image/bmp",
        };
        const mime = mimeMap[ext] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-cache" });
        res.end(buf);
      } catch {
        res.writeHead(404);
        res.end("Not found");
      }
      return;
    }

    if (req.method === "POST" && req.url === "/api/draft") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        try {
          const data = JSON.parse(body);
          // Never overwrite a saved draft with an empty one (e.g. after a commit switch)
          if (!isEmptyFeedback(data)) {
            saveFiles([
              [`${prefix}.draft.json`, JSON.stringify(data, null, 2)],
              [`${prefix}.draft.md`, formatFeedback(data, bootstrap) + "\n"],
            ]);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid JSON" }));
        }
      });
      return;
    }

    if (req.method === "POST" && req.url === "/api/feedback") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        try {
          const data = JSON.parse(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          emitFeedback(tab, data);
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid JSON" }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}`;
    process.stderr.write(`Diff review server running at ${url}\n`);

    // Open browser (macOS)
    try {
      execSync(`open "${url}"`);
    } catch {
      process.stderr.write(`Open ${url} in your browser to review changes.\n`);
    }
  });

  await allDone;
  server.close();
  // Let stdout flush before exiting (it can be async when piped)
  process.stdout.write("", () => process.exit(0));
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
});
