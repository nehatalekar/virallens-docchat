// Guards the model's table rebuild: it may rearrange the page, never change it.

const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1") // 1,200 and 1200 are the same value
    .match(/[\p{L}\p{N}][\p{L}\p{N}.%$€£-]*/gu)
    ?.map((t) => t.replace(/[.-]+$/, "")) ?? [];

const isNumber = (t: string) => /\d/.test(t);

/** True when the rebuilt text only rearranges the source: nothing new, no number lost. */
export function isFaithful(source: string, rebuilt: string): boolean {
  const sourceTokens = new Set(tokens(source));
  const rebuiltTokens = tokens(rebuilt);
  if (rebuiltTokens.some((t) => !sourceTokens.has(t))) return false;

  const rebuiltSet = new Set(rebuiltTokens);
  const sourceNumbers = [...sourceTokens].filter(isNumber);
  return sourceNumbers.every((t) => rebuiltSet.has(t));
}
