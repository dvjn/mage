// A count of tokens in a few characters: "850", "150k", "1.2M".
export function tokensLabel(tokens: number) {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(Math.max(0, Math.round(tokens)));
}
