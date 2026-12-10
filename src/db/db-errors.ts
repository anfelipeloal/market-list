import "server-only";

// https://mariadb.com/kb/en/mariadb-error-code-reference/
const DUPLICATE_ENTRY = "ER_DUP_ENTRY"; // 1062
// Postgres reported both directions of a foreign-key violation as one code (23503); MariaDB
// splits them: deleting a parent that still has children, and writing a child whose parent
// doesn't exist. Both are covered so the check means the same thing it did before.
const FOREIGN_KEY_VIOLATIONS = new Set(["ER_ROW_IS_REFERENCED_2", "ER_NO_REFERENCED_ROW_2"]); // 1451, 1452

// Drizzle never lets the driver's own error surface directly: a failed query is wrapped in its own
// DrizzleQueryError, with the real mysql2 error attached as `.cause` (see drizzle-orm/errors.js).
// Checking `error` alone never matches, silently rethrowing every constraint violation instead of
// handling it. Unwrapping `.cause` one level is enough: DrizzleQueryError never nests further.
// Shared by every error-code check below so the unwrapping itself is written once.
function driverErrorCode(error: unknown): string | undefined {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (!(cause instanceof Error) || !("code" in cause)) return undefined;
  return typeof cause.code === "string" ? cause.code : undefined;
}

// True when `error` is a unique constraint violation. Query modules that insert a Category or
// Product name rely on this as the final race guard: the domain core already checked for a
// duplicate against the rows it read, but a concurrent insert can still win the same name between
// that read and this insert, so the unique constraint is what actually prevents two rows with the
// same normalized name (see src/app/actions.ts). Invisible for Category/Product names, since the
// domain core's own duplicate check almost always catches those first and this path is only a
// rarely-hit race guard, but always hit for a duplicate PIN (ticket #13), which the domain core can
// never check itself (see src/domain/access/create-user.ts).
export function isUniqueViolation(error: unknown): boolean {
  return driverErrorCode(error) === DUPLICATE_ENTRY;
}

// True when `error` is a foreign-key constraint violation. deleteCategory (src/db/categories.ts)
// relies on this as the final race guard for ticket #15: the domain core
// (validateCategoryDeletion, src/domain/catalog/delete-category.ts) already checked the Category
// has no Products against the rows it read, but a concurrent create-Product could still land in
// that Category between that read and this delete; the products.categoryId "on delete restrict"
// constraint (src/db/schema.ts) is what actually prevents an orphaned Product, and a violation here
// is mapped back to the same "hasProducts" refusal the domain core would have returned itself,
// instead of surfacing as an uncaught error.
export function isForeignKeyViolation(error: unknown): boolean {
  const code = driverErrorCode(error);
  return code !== undefined && FOREIGN_KEY_VIOLATIONS.has(code);
}

export type UniqueWriteResult<TWrite, TExisting> =
  | { outcome: "written"; value: TWrite }
  | { outcome: "duplicate"; existing: TExisting };

// Shared shape for every create/edit action that inserts or updates a uniquely-named row: attempt
// the write, and if it loses a race to a unique constraint, re-read the row that won so the
// caller can build its duplicate message from it (see src/app/actions.ts, which used to repeat
// this try/catch/re-read block once per action). If the constraint was violated but the
// supposedly-winning row can't be found (the race guard's own edge case), the original error is
// rethrown rather than swallowed.
export async function writeUniqueOrDuplicate<TWrite, TExisting>(params: {
  write: () => Promise<TWrite>;
  findExisting: () => Promise<TExisting | null>;
}): Promise<UniqueWriteResult<TWrite, TExisting>> {
  try {
    const value = await params.write();
    return { outcome: "written", value };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await params.findExisting();
    if (!existing) throw error;
    return { outcome: "duplicate", existing };
  }
}
