import "server-only";

import { eq } from "drizzle-orm";
import { isValidId } from "@/domain/ids";
import { affectedRows, db } from "./client";
import { isForeignKeyViolation } from "./db-errors";
import { categories } from "./schema";

export type CategoryRow = { id: string; name: string };

export async function listCategories(): Promise<CategoryRow[]> {
  return db.select({ id: categories.id, name: categories.name }).from(categories);
}

// The id is generated here rather than by the database, so the inserted row is known without a
// RETURNING clause (see src/db/schema.ts).
export async function insertCategory(name: string, normalizedName: string): Promise<CategoryRow> {
  const id = crypto.randomUUID();
  await db.insert(categories).values({ id, name, normalizedName });
  return { id, name };
}

// Re-reads a Category by its normalized name after a unique-constraint race (see
// src/db/db-errors.ts), to build the duplicate message from the row that actually won.
export async function findCategoryByNormalizedName(normalizedName: string): Promise<CategoryRow | null> {
  const [category] = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.normalizedName, normalizedName))
    .limit(1);
  return category ?? null;
}

// Preloads the Category being edited on the rename page; an unknown OR malformed id renders a
// not-found message rather than a 500 (see src/domain/ids.ts).
export async function findCategoryById(id: string): Promise<CategoryRow | null> {
  if (!isValidId(id)) return null;

  const [category] = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.id, id))
    .limit(1);
  return category ?? null;
}

export async function updateCategoryName(id: string, name: string, normalizedName: string): Promise<CategoryRow> {
  if (!isValidId(id)) {
    // The caller (editCategory) only reaches here with an id it just matched against the
    // Categories it read, so a malformed id is unreachable in practice; this guard keeps every
    // by-id write behind the same shape check as the reads instead of trusting the caller.
    throw new Error(`updateCategoryName called with a malformed id: ${JSON.stringify(id)}`);
  }

  // Both columns the caller gets back are ones it just wrote, so no read-back is needed. A Category
  // deleted concurrently simply matches no row, exactly as the RETURNING version behaved.
  await db.update(categories).set({ name, normalizedName }).where(eq(categories.id, id));
  return { id, name };
}

export type DeleteCategoryResult = { outcome: "deleted" } | { outcome: "hasProducts" } | { outcome: "notFound" };

// Deletes a Category (ticket #15, Admin-only — enforced by src/lib/session.ts#requireAdmin before
// this is ever called), the same delete-by-id shape as deleteUser (src/db/users.ts): an unknown or
// malformed id, or a Category already deleted by a concurrent request for the same id, is reported
// as "notFound" because the DELETE matched no row, rather than as a database error. The domain core
// (validateCategoryDeletion, src/domain/catalog/delete-category.ts) already checked the Category
// has no Products against the rows it read, but a concurrent create-Product
// (src/db/products.ts#insertProduct) could still land in this Category between that read and this
// delete; the products.categoryId "on delete restrict" constraint (src/db/schema.ts) is the final
// guard for that race, and a foreign-key violation here is mapped back to the same "hasProducts"
// refusal the domain core would have returned itself (see
// src/db/db-errors.ts#isForeignKeyViolation) instead of surfacing as an uncaught error.
export async function deleteCategory(id: string): Promise<DeleteCategoryResult> {
  if (!isValidId(id)) return { outcome: "notFound" };

  try {
    const result = await db.delete(categories).where(eq(categories.id, id));
    return affectedRows(result) > 0 ? { outcome: "deleted" } : { outcome: "notFound" };
  } catch (error) {
    if (!isForeignKeyViolation(error)) throw error;
    return { outcome: "hasProducts" };
  }
}
