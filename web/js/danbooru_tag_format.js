/** Display only: canonical tag keys remain untouched for queries and editing. */
const protectedTagSyntax = /(<[^>\r\n]+>|embedding:[^\s,]+|__[\w./\\-]+__|\bscore_\d+\b|(?<!\w)[oOtTuUvVxX0^><=;\-]+_[oOtTuUvVxX0^><=;\-]+(?!\w))/g;

export function displayDanbooruTag(value) {
  return String(value ?? "").trim().split(protectedTagSyntax)
    .map((part, index) => index % 2 ? part : part.replace(/_/g, " "))
    .join("").replace(/\s+/g, " ").trim();
}
