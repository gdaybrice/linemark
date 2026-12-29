// Intra-line highlighting: which words differ between a deleted and an added line.
// Inlined into the page by server.mjs (no build step), so it defines a global.
(() => {
  const TOKEN_RE = /[\p{L}\p{N}_$]+|\s+|./gsu;
  const WORD_RE = /[\p{L}\p{N}_$]/u;
  const MIN_SIMILARITY = 0.4;
  const MAX_LINE_LENGTH = 2000;
  const MAX_CELLS = 250_000;

  const weight = (token) => token.replace(/\s/g, "").length;

  // Indexes of the tokens kept on both sides (longest common subsequence)
  function commonTokens(a, b) {
    const keptA = new Set();
    const keptB = new Set();
    // Trimming the common ends first keeps the highlighted range stable
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
      keptA.add(start);
      keptB.add(start++);
    }
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      keptA.add(--endA);
      keptB.add(--endB);
    }
    const n = endA - start;
    const m = endB - start;
    if (n * m > MAX_CELLS) return null;
    const lengths = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lengths[i][j] =
          a[start + i] === b[start + j]
            ? lengths[i + 1][j + 1] + 1
            : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[start + i] === b[start + j]) {
        keptA.add(start + i++);
        keptB.add(start + j++);
      } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
      else j++;
    }
    return [keptA, keptB];
  }

  // [start, end[ character ranges of the tokens that are not kept
  function changedRanges(line, tokens, kept) {
    const ranges = [];
    let offset = 0;
    tokens.forEach((token, i) => {
      const end = offset + token.length;
      if (!kept.has(i)) {
        const last = ranges[ranges.length - 1];
        // Changes separated by blanks only are shown as one
        if (last && !line.slice(last[1], offset).trim()) last[1] = end;
        else ranges.push([offset, end]);
      }
      offset = end;
    });
    return ranges;
  }

  // `{ before, after }` ranges, or null when the lines are too different to compare
  function diffWords(before, after) {
    if (before === after) return null;
    if (before.length > MAX_LINE_LENGTH || after.length > MAX_LINE_LENGTH) return null;
    const a = before.match(TOKEN_RE) || [];
    const b = after.match(TOKEN_RE) || [];
    const kept = commonTokens(a, b);
    if (!kept) return null;
    const common = a.filter((_, i) => kept[0].has(i));
    const total = weight(before) + weight(after);
    const similarity = total ? (2 * weight(common.join(""))) / total : 1;
    // Shared punctuation alone does not make two lines alike
    const hasWords = WORD_RE.test(before) || WORD_RE.test(after);
    if (similarity < MIN_SIMILARITY || (hasWords && !common.some((t) => WORD_RE.test(t))))
      return null;
    return { before: changedRanges(before, a, kept[0]), after: changedRanges(after, b, kept[1]) };
  }

  // Wraps the text ranges of highlighted HTML in spans, without breaking its tags.
  // Offsets are counted in the text: an entity such as `&amp;` is one character.
  function markRanges(html, ranges, className) {
    if (!ranges?.length) return html;
    const open = `<span class="${className}">`;
    let out = "";
    let pos = 0;
    let next = 0;
    let marking = false;
    const close = () => {
      if (marking) out += "</span>";
      marking = false;
    };
    for (const [part] of html.matchAll(/<[^>]*>|&[#\w]+;|[\s\S]/g)) {
      if (part.length > 1 && part[0] === "<") {
        // Never let a mark cross a tag: it is reopened on the other side
        close();
        out += part;
        continue;
      }
      while (next < ranges.length && pos >= ranges[next][1]) next++;
      const inside = next < ranges.length && pos >= ranges[next][0];
      if (inside && !marking) {
        out += open;
        marking = true;
      } else if (!inside) close();
      out += part;
      pos++;
    }
    close();
    return out;
  }

  globalThis.intraline = { diffWords, markRanges };
})();
