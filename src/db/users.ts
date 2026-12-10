import "server-only";

import { eq, sql } from "drizzle-orm";
import { normalizeName } from "@/domain/catalog/names";
import { isValidId } from "@/domain/ids";
import { isValidPin } from "@/domain/access/pin";
import { hashPin } from "@/lib/pin-hash";
import { isUniqueViolation } from "./db-errors";
import { affectedRows, db, type DbOrTx, type Tx } from "./client";
import { withAppLock } from "./locks";
import { sessions, users } from "./schema";

// Every function below that a caller might need to run inside withAdminGuardLock's transaction
// (see below) accepts a DbOrTx instead of hardcoding `db`, so the same statements work whether or
// not they're serialized by that lock — exactly like src/db/sign-in-attempts.ts's functions accept
// a Tx for the same reason.

export type SignedInUser = { id: string; name: string; isAdmin: boolean };

// Every User-returning query below selects exactly these three columns, never pinHash: the
// Usuarios screen (ticket #13) lists Users by name and must never send a PIN or its hash to the
// client (see CONTEXT.md — Admins are "never shown an existing PIN").
const USER_COLUMNS = { id: users.id, name: users.name, isAdmin: users.isAdmin };

// Takes the sign-in action's transaction handle (see src/db/sign-in-attempts.ts,
// withSignInLock) rather than the plain db client, so PIN evaluation happens inside the same
// lock-serialized transaction as the lockout check and the attempt recording.
export async function findUserByPinHash(tx: Tx, pinHash: string): Promise<SignedInUser | null> {
  const [user] = await tx.select(USER_COLUMNS).from(users).where(eq(users.pinHash, pinHash)).limit(1);
  return user ?? null;
}

// Creates the first Admin from deployment configuration the moment anyone reaches the sign-in
// path while the Household has no Users yet. No manual seed step. Idempotent: if two requests
// both see an empty table, the second insert's unique constraints are violated and ignored (ON
// DUPLICATE KEY UPDATE with a no-op assignment, which unlike INSERT IGNORE swallows nothing but
// duplicate keys), so only one Admin is ever created. Runs inside the sign-in action's
// transaction for the same reason as findUserByPinHash above.
export async function ensureFirstAdminExists(tx: Tx): Promise<void> {
  const existing = await tx.select({ id: users.id }).from(users).limit(1);
  if (existing.length > 0) return;

  const name = process.env.FIRST_ADMIN_NAME;
  const pin = process.env.FIRST_ADMIN_PIN;
  if (!name || !pin) {
    throw new Error("FIRST_ADMIN_NAME and FIRST_ADMIN_PIN must both be set");
  }
  if (!isValidPin(pin)) {
    throw new Error("FIRST_ADMIN_PIN must be exactly 4 digits");
  }

  await tx
    .insert(users)
    .values({
      name,
      normalizedName: normalizeName(name),
      pinHash: hashPin(pin),
      isAdmin: true,
    })
    .onDuplicateKeyUpdate({ set: { id: sql`id` } });
}

// Runs `run` inside one transaction serialized by the "admin_guard" application lock (see
// src/db/locks.ts), so two changes to who is an Admin can never both pass the last-Admin check at
// once. Without this, removeUser's read-decide-delete (src/app/(app)/usuarios/actions.ts) is three
// unserialized round trips: two Admins removing each other at nearly the same moment could each
// read the same "two Admins" snapshot, each decide their own removal is safe, and both deletes
// commit — leaving the Household with zero Admins, breaking CONTEXT.md's invariant that it always
// has at least one. Modeled on withSignInLock (src/db/sign-in-attempts.ts), which serializes the
// sign-in lockout's own read-decide-record sequence the same way.
//
// Every caller must re-read the Users INSIDE this transaction (not before it) via the `tx` this
// hands to `run`, and write inside it too. Ticket #14 (granting/revoking the Admin role) must
// reuse this same lock: a demotion racing a removal is exactly the same failure.
export async function withAdminGuardLock<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  return withAppLock("admin_guard", run);
}

// Powers the Usuarios screen (ticket #13, Admin-only — enforced by requireAdmin before this is
// ever called) and every create/rename/removal action below, which need every User's name and
// Admin flag to run the domain core's decisions (checkNameCollision, validateUserRemoval's
// last-Admin guard). Never selects pinHash: see USER_COLUMNS above. Accepts a transaction handle
// (see DbOrTx) so removeUser can re-read the Users inside withAdminGuardLock's transaction rather
// than before it.
export async function listUsers(client: DbOrTx = db): Promise<SignedInUser[]> {
  return client.select(USER_COLUMNS).from(users);
}

// Re-reads a User by normalized name after a unique-constraint race (see src/db/db-errors.ts and
// insertUserOrDuplicate below), to build the duplicate-name message from the row that actually
// won, and as the race guard for a rename (see updateUserName's caller,
// src/app/(app)/usuarios/actions.ts#renameUser, which reuses writeUniqueOrDuplicate exactly like
// editCategory does).
export async function findUserByNormalizedName(normalizedName: string): Promise<SignedInUser | null> {
  const [user] = await db.select(USER_COLUMNS).from(users).where(eq(users.normalizedName, normalizedName)).limit(1);
  return user ?? null;
}

// Preloads the User being renamed on the edit page; an unknown OR malformed id renders a
// not-found message rather than a 500 (see src/domain/ids.ts and src/db/categories.ts's
// findCategoryById for the same pattern).
export async function findUserById(id: string): Promise<SignedInUser | null> {
  if (!isValidId(id)) return null;

  const [user] = await db.select(USER_COLUMNS).from(users).where(eq(users.id, id)).limit(1);
  return user ?? null;
}

export type InsertUserResult =
  | { outcome: "written"; user: SignedInUser }
  | { outcome: "duplicateName"; existing: SignedInUser }
  | { outcome: "duplicatePin" };

// Creates a new User (ticket #13, Admin-only), hashing the PIN with the same keyed hash sign-in
// verifies against (see src/lib/pin-hash.ts) — the plain PIN is never stored. A new User is never
// an Admin (see CONTEXT.md and src/db/schema.ts's isAdmin default).
//
// Two different unique constraints back this insert: users.normalizedName (checked by the domain
// core first, see validateNewUser in src/domain/access/create-user.ts) and users.pinHash (which
// the domain core can NEVER check itself, since hashing a PIN needs PIN_HASH_SECRET, a server-only
// value — see hashPin). This can't reuse the generic writeUniqueOrDuplicate helper
// (src/db/db-errors.ts), which only knows how to report one kind of duplicate: on a unique
// violation here, a re-read by normalized name tells the two race outcomes apart — found means the
// name lost the race, not found means the only other unique column (pinHash) must have.
export async function insertUserOrDuplicate(name: string, normalizedName: string, pin: string): Promise<InsertUserResult> {
  const id = crypto.randomUUID();
  try {
    await db.insert(users).values({ id, name, normalizedName, pinHash: hashPin(pin), isAdmin: false });
    return { outcome: "written", user: { id, name, isAdmin: false } };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await findUserByNormalizedName(normalizedName);
    return existing ? { outcome: "duplicateName", existing } : { outcome: "duplicatePin" };
  }
}

// Renames a User (ticket #13, Admin-only). Changing a User's PIN or Admin role is out of scope for
// this ticket (#14); only the name column is ever written here.
export async function updateUserName(id: string, name: string, normalizedName: string): Promise<SignedInUser> {
  if (!isValidId(id)) {
    // The caller (renameUser) only reaches here with an id it just matched against the Users it
    // read, so a malformed id is unreachable in practice; this guard keeps every by-id write
    // behind the same shape check as the reads instead of trusting the caller (see
    // src/db/categories.ts#updateCategoryName for the same pattern).
    throw new Error(`updateUserName called with a malformed id: ${JSON.stringify(id)}`);
  }

  // The UPDATE and the read-back share one transaction, so the row read back is exactly the one
  // just written (the UPDATE's row lock holds until commit).
  return db.transaction(async (tx) => {
    await tx.update(users).set({ name, normalizedName }).where(eq(users.id, id));
    const [user] = await tx.select(USER_COLUMNS).from(users).where(eq(users.id, id)).limit(1);
    return user;
  });
}

// Removes a User (ticket #13, Admin-only — the last-Admin guard is the domain core's
// validateUserRemoval, applied by the caller before this ever runs, inside withAdminGuardLock's
// transaction). Deletes that User's Sessions as a side effect of the foreign key's ON DELETE
// CASCADE (see src/db/schema.ts, sessions.userId), ending their access immediately instead of
// waiting for their session to expire on its own. Accepts a transaction handle (see DbOrTx) so the
// delete commits (or rolls back) as part of the same locked transaction as the read that decided
// it was safe; given one, the inner transaction below is a savepoint inside it.
export async function deleteUser(id: string, client: DbOrTx = db): Promise<SignedInUser | null> {
  if (!isValidId(id)) return null;

  // Locks the row, reads what is about to be deleted, then deletes it: the lock keeps the row
  // from changing in between, so the User returned is exactly the one removed.
  return client.transaction(async (tx) => {
    const [user] = await tx.select(USER_COLUMNS).from(users).where(eq(users.id, id)).for("update");
    if (!user) return null;
    await tx.delete(users).where(eq(users.id, id));
    return user;
  });
}

export type UpdateUserPinResult = { outcome: "written" } | { outcome: "duplicatePin" } | { outcome: "notFound" };

// Changes a User's PIN (ticket #14, Admin-only) and ends every one of their Sessions in the same
// transaction, so a User can never be left signed in under the old PIN, nor briefly signed in
// under neither (see CONTEXT.md's Change PIN and ADR-0001's server-side Sessions). This runs in
// its own transaction rather than inside withAdminGuardLock's: the Admin-count invariant that lock
// protects (src/db/users.ts#withAdminGuardLock) is untouched by a PIN change, which never affects
// who is an Admin.
//
// Unlike insertUserOrDuplicate, a unique violation here can only be on pin_hash: this update never
// touches normalizedName, so there is no second unique column to disambiguate and no re-read is
// needed to build the message — ticket #13's "Ese PIN ya está en uso." is returned directly. A
// notFound result (the target User no longer existing) is only reachable in practice through a
// concurrent removal of that exact User between the caller's own read and this write, since
// changePin (src/app/(app)/usuarios/actions.ts) re-validates against a fresh read of the Users
// just before calling this.
export async function updateUserPin(id: string, pin: string): Promise<UpdateUserPinResult> {
  if (!isValidId(id)) {
    throw new Error(`updateUserPin called with a malformed id: ${JSON.stringify(id)}`);
  }

  try {
    return await db.transaction(async (tx) => {
      const result = await tx.update(users).set({ pinHash: hashPin(pin) }).where(eq(users.id, id));
      if (affectedRows(result) === 0) return { outcome: "notFound" } as const;

      await tx.delete(sessions).where(eq(sessions.userId, id));
      return { outcome: "written" } as const;
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { outcome: "duplicatePin" };
  }
}

// Sets a User's Admin flag (ticket #14): the write half of granting or revoking the Admin role,
// applied only after the domain core (validateGrantAdmin / validateRevokeAdmin, see
// src/domain/access/grant-admin.ts and revoke-admin.ts) decided it's safe. Accepts a transaction
// handle (see DbOrTx) because both callers (src/app/(app)/usuarios/actions.ts#grantAdmin and
// #revokeAdmin) must run their read, decision and write inside withAdminGuardLock's transaction —
// a demotion racing a removal or another demotion is exactly the failure that lock prevents (see
// withAdminGuardLock's own comment above). Unlike updateUserPin, this never touches Sessions:
// granting or revoking the Admin role doesn't end them (see CONTEXT.md).
export async function setUserAdmin(id: string, isAdmin: boolean, client: DbOrTx = db): Promise<SignedInUser | null> {
  if (!isValidId(id)) return null;

  return client.transaction(async (tx) => {
    const result = await tx.update(users).set({ isAdmin }).where(eq(users.id, id));
    if (affectedRows(result) === 0) return null;
    const [user] = await tx.select(USER_COLUMNS).from(users).where(eq(users.id, id)).limit(1);
    return user ?? null;
  });
}
