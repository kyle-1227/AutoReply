export const normalize = (x) =>
  String(x ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();

export function searchTerms(value, mode) {
  return mode === "phrase" ? [normalize(value)] : normalize(value).split(" ").filter(Boolean);
}
