<p align="center">
  <img src="logo.svg" width="64" height="64" alt="linemark logo">
</p>

<h1 align="center">linemark</h1>

<p align="center">Review AI agent changes locally before you push.</p>

<p align="center">
  <img src="screenshot.jpg" width="720" alt="linemark diff review UI">
</p>

## The problem

AI coding agents write code fast. Reviewing it is the bottleneck.

You're staring at a terminal diff, trying to parse what changed across eight files. You spot something wrong on line 47 but there's no way to point at it. So you type "actually, on line 47 of auth.ts, the token expiry should be..." and hope the agent understands which line you mean.

This is a code review problem. We solved it years ago with pull requests. But PR review UIs are designed for commits that have already been pushed. Not for local changes from an agent sitting in your terminal waiting for feedback.

## The insight

The feedback loop between you and an AI agent should feel like a pull request review. You see the diff. You click a line. You leave a comment. The agent reads your comments and addresses each one.

That's what linemark does. Type `/linemark` in your AI coding agent, and it opens a diff review UI in your browser. You annotate. You submit. Structured feedback goes back to the agent.

No copy-pasting line numbers. No "on line 47 of auth.ts." Just click, comment, submit.

<p align="center">
  <video src="https://github.com/user-attachments/assets/d10bbac2-417b-44c2-81f2-f75809ac2514" width="720" autoplay loop muted playsinline></video>
</p>

## Install

```bash
npx skills@latest add gdaybrice/linemark
```

This registers `/linemark` as a slash command in Claude Code, Cursor, Codex, Gemini CLI, and 40+ other agents. Works in any project. Just Node.js 18+, zero other dependencies.

## Usage

1. Make changes (or let your agent make them)
2. Type `/linemark`
3. Review the diff in your browser
4. Comment on anything you want changed
5. **Submit** to send feedback, or **Approve** to accept

Your agent reads your comments and addresses each one. Run `/linemark` again to review the next round. Repeat until you're happy.

### Review a stack of branches

Pass an ordered list of refs to review stacked branches (or stacked PRs) in one launch:

```bash
/linemark main pr1 pr2 pr3
```

This opens one tab per range (`main..pr1`, `pr1..pr2`, `pr2..pr3`). Each tab shows only the commits of that branch, with its own comments. Submit a tab on its own: its feedback is printed right away, and the other tabs stay open. Or use **Submit all** to send every remaining tab at once. Tabs you never opened are reported as "not reviewed". linemark exits once every tab is sent.

## What you get

- Side-by-side and unified diff views
- Commit selector: working tree, individual commits, or all commits
- Inline comments on lines, ranges, or whole files
- Image attachments (paste, drag, or pick)
- File tree with search
- Collapsible files with "Viewed" tracking
- Syntax highlighting
- Click or select an identifier to list its declaration and usages in scope, each one a link to its line (JS/TS today, text search elsewhere)
- Light and dark themes

## How it works

`/linemark` starts a local server and opens a review UI in your browser. It defaults to showing working tree changes, and you can switch between individual commits or all commits from the dropdown. When you submit, your comments come back as structured feedback on stdout. Your agent reads them and acts on each one.

### Feedback is saved to disk

Every review is also written to your temp directory (`os.tmpdir()`), so a truncated stdout, a crashed agent or a closed terminal never loses your comments:

- `<tmpdir>/linemark/<repo>-<timestamp>.md`: the same markdown that is printed on stdout
- `<tmpdir>/linemark/<repo>-<timestamp>.json`: the raw payload from the UI
- `<tmpdir>/linemark/<repo>-<timestamp>.draft.md` / `.draft.json`: autosaved while you review, about one second after each change, and removed once you submit
- In stack mode, the same files per tab (`<repo>-<timestamp>-<NN>-<branch>.*`), plus `<repo>-<timestamp>.md` with everything printed so far

The path of the saved file is printed on stderr. Files are readable only by your user. A failed write prints a warning and never blocks the review.

### Adding a language

The declaration and usages panel is driven by language providers in `symbols/providers/`. Each `*.mjs` file there is loaded at startup, so supporting a new language means adding one file: no change to the server or the UI.

```js
// symbols/providers/python.mjs
export default {
  id: "python",
  supports: (path) => path.endsWith(".py"),
  isSymbol: (name) => !KEYWORDS.has(name), // optional
  // line is 1-based, col 0-based, in the head version of the file.
  // Return null when unresolved: the UI falls back to text search.
  findSymbol: (source, { name, line, col }) => ({
    declaration: { line, col, kind: "def" },
    usages: [{ line, col }],
  }),
};
```

The contract is documented in `symbols/index.mjs`, and `symbols/providers/javascript.mjs` is the reference implementation. For languages with real grammars, [tree-sitter](https://tree-sitter.github.io/) is a good fit: a grammar plus its `locals.scm` query gives scopes, definitions and references. Files without a provider, and lookups a provider can't resolve, fall back to a whole-word text search, flagged as such in the panel. Run `npm test` after adding a provider.

One file for the server. One file for the UI, plus a small tab shell for stacks. No build step. No dependencies beyond Node.