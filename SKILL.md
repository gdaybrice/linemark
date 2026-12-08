---
name: linemark
description: Open interactive diff review UI in browser for current changes
allowed-tools:
  - "Bash(npx*)"
---

# Review Diff

Open an interactive diff review UI in the browser showing the full diff of the current branch against a base ref.

## Instructions

Run the diff annotator server with an optional base ref argument. Defaults to `main`.

```bash
npx --yes github:gdaybrice/linemark $ARGUMENTS
```

If no argument is provided, it diffs against `main`.

**Timeout**: Allow up to 5 minutes for the user to review.

### Stack of branches

To review stacked branches, pass the refs in order: `main pr1 pr2 pr3` opens one tab per range (`main..pr1`, `pr1..pr2`, `pr2..pr3`). Reviewing a stack can take a long time, so **run the command in the background** (no timeout), never in the foreground: a killed command stops the review server. Each tab's feedback is printed as soon as the user submits that tab. Read the output as it grows and handle each new `## Code Review Feedback: …` section when it appears. The command exits once every tab is sent.

## Handling the output

In stack mode the output has one `## Code Review Feedback: <branch> (<base>..<branch>)` section per tab. Apply the rules below to each section separately, on that branch.

- If the output contains "Changes approved" → acknowledge the approval, no further action needed
- If the output contains "Review cancelled" → acknowledge the cancellation, no further action needed
- Otherwise → the output contains line-level code review comments. Address **each comment** by making the requested changes to the code. After making changes, briefly summarize what you changed for each comment.
- If the output looks truncated or incomplete → read the full feedback from the file named in the `Feedback saved to ...` line on stderr, or from the newest `.md` file in the `linemark` folder of the temp directory (`ls -t "${TMPDIR:-/tmp}"/linemark/*.md | head -1`). In stack mode, `<repo>-<timestamp>.md` (the name without a `-NN-<branch>` suffix) holds every section printed so far, and `<repo>-<timestamp>-NN-<branch>.md` holds one tab.
