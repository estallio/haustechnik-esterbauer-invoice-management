// Helpers for case-insensitive "contains" search with ILIKE.

/** Escapes LIKE wildcards and wraps in `%…%`. */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
}

/** Splits a free-text query into words (empty → none). */
export function searchWords(q: string | undefined): string[] {
  return (q ?? '').split(/\s+/).filter(Boolean)
}

/** Trimmed non-empty string or undefined. */
export function nonEmpty(text: string | undefined): string | undefined {
  const trimmed = text?.trim()
  return trimmed ? trimmed : undefined
}
