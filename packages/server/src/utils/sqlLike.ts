import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

/**
 * Escapes SQL LIKE wildcards (`%`, `_`) and the escape character itself (`\`)
 * so user-supplied search input matches literal characters only.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Builds a case-insensitive substring `LIKE` predicate in SQLite with explicit
 * `ESCAPE '\'` so `%`, `_`, and `\` in `term` are matched literally.
 */
export function likeContainsEscaped(column: AnyColumn, term: string): SQL {
  const pattern = `%${escapeLikePattern(term)}%`;
  return sql`${column} LIKE ${pattern} ESCAPE '\\'`;
}
