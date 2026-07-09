const TRAILING_BINDERS = new Set([
  "a",
  "an",
  "the",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "his",
  "her",
  "our",
  "their",
  "its",
  "of",
  "to",
  "for",
  "with",
  "in",
  "on",
  "at",
  "from",
  "by",
  "into",
  "onto",
  "over",
  "under",
  "against",
  "off",
  "after",
  "before",
  "while",
  "when",
  "where",
  "real",
  "line",
  "and",
  "or",
  "but",
]);

function coreToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/^["'‘’“”‛`([{]+/, "")
    .replace(/[.,!?;:%"'\]})]+$/g, "")
    .trim();
}

function punctuationOnly(text: string): boolean {
  return /^[.,!?;:%]+$/.test(text.trim());
}

function meaningfulCount<T extends { text: string }>(chunk: T[]): number {
  return chunk.filter((item) => !punctuationOnly(item.text)).length;
}

function lastMeaningfulIndex<T extends { text: string }>(chunk: T[]): number {
  for (let index = chunk.length - 1; index >= 0; index--) {
    if (!punctuationOnly(chunk[index].text)) {
      return index;
    }
  }
  return -1;
}

function firstMeaningfulIndex<T extends { text: string }>(chunk: T[]): number {
  return chunk.findIndex((item) => !punctuationOnly(item.text));
}

function isTrailingBinder(text: string): boolean {
  const token = coreToken(text);
  return token.length > 0 && TRAILING_BINDERS.has(token);
}

function startsWithBinder<T extends { text: string }>(chunk: T[]): boolean {
  const index = firstMeaningfulIndex(chunk);
  return index !== -1 && isTrailingBinder(chunk[index].text);
}

function splitFirstMeaningful<T extends { text: string }>(chunk: T[]): [T[], T[]] {
  const index = firstMeaningfulIndex(chunk);
  if (index === -1) {
    return [chunk, []];
  }
  return [chunk.slice(0, index + 1), chunk.slice(index + 1)];
}

function takeLastMeaningfulWithSuffix<T extends { text: string }>(chunk: T[]): [T[], T[]] {
  const index = lastMeaningfulIndex(chunk);
  if (index === -1) {
    return [chunk, []];
  }
  return [chunk.slice(0, index), chunk.slice(index)];
}

export function formatCaptionText<T extends { text: string }>(items: T[]): string {
  return items
    .map((item) => item.text)
    .join(" ")
    .replace(/\s+([,.;:!?%])/g, "$1")
    .replace(/(["'‘’“”])\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function rebalanceReadableCaptionChunks<T extends { text: string }>(
  rawChunks: T[][],
  options: {
    displayWidth?: (chunk: T[]) => number;
    maxDisplayWidth?: number;
    maxWords?: number;
  },
): T[][] {
  const chunks = rawChunks.map((chunk) => [...chunk]).filter((chunk) => chunk.length > 0);
  const maxWords = options.maxWords ?? 4;
  const maxDisplayWidth = options.maxDisplayWidth ?? Number.POSITIVE_INFINITY;
  const displayWidth = options.displayWidth ?? ((chunk: T[]) => formatCaptionText(chunk).length);
  const fits = (chunk: T[]) =>
    meaningfulCount(chunk) <= maxWords &&
    displayWidth(chunk) <= maxDisplayWidth;

  for (let pass = 0; pass < chunks.length * 3; pass++) {
    let changed = false;
    for (let index = 1; index < chunks.length; index++) {
      while (chunks[index][0] && punctuationOnly(chunks[index][0].text)) {
        chunks[index - 1].push(chunks[index].shift()!);
        changed = true;
      }
    }

    for (let index = 0; index < chunks.length - 1; index++) {
      const chunk = chunks[index];
      const next = chunks[index + 1];
      if (!chunk.length || !next.length) {
        continue;
      }

      const lastIndex = lastMeaningfulIndex(chunk);
      const last = lastIndex === -1 ? null : chunk[lastIndex];
      if (!last || !isTrailingBinder(last.text)) {
        if (startsWithBinder(chunk) && meaningfulCount(chunk) <= 2) {
          const [borrowed, nextRemainder] = splitFirstMeaningful(next);
          const pulled = [...chunk, ...borrowed];
          if (borrowed.length > 0 && fits(pulled)) {
            chunks[index] = pulled;
            chunks[index + 1] = nextRemainder;
            changed = true;
          }
        }
      } else {
        const [borrowed, nextRemainder] = splitFirstMeaningful(next);
        const pulled = [...chunk, ...borrowed];
        if (borrowed.length > 0 && fits(pulled)) {
          chunks[index] = pulled;
          chunks[index + 1] = nextRemainder;
          changed = true;
          continue;
        }

        if (meaningfulCount(chunk) > 1) {
          const [kept, moved] = takeLastMeaningfulWithSuffix(chunk);
          const shifted = [...moved, ...next];
          if (kept.length > 0 && fits(shifted)) {
            chunks[index] = kept;
            chunks[index + 1] = shifted;
            changed = true;
          }
        }
      }
    }

    for (let index = 0; index < chunks.length; index++) {
      const chunk = chunks[index];
      if (meaningfulCount(chunk) > 1) {
        continue;
      }
      const next = chunks[index + 1];
      const previous = chunks[index - 1];
      if (next && fits([...chunk, ...next])) {
        chunks[index] = [...chunk, ...next];
        chunks.splice(index + 1, 1);
        changed = true;
        continue;
      }
      if (next) {
        const [borrowed, nextRemainder] = splitFirstMeaningful(next);
        const pulled = [...chunk, ...borrowed];
        if (borrowed.length > 0 && fits(pulled)) {
          chunks[index] = pulled;
          chunks[index + 1] = nextRemainder;
          changed = true;
          continue;
        }
      }
      if (previous && fits([...previous, ...chunk])) {
        chunks[index - 1] = [...previous, ...chunk];
        chunks.splice(index, 1);
        index -= 1;
        changed = true;
      }
    }

    for (let index = chunks.length - 1; index >= 0; index--) {
      if (chunks[index].length === 0) {
        chunks.splice(index, 1);
      }
    }

    if (!changed) {
      break;
    }
  }

  return chunks;
}
