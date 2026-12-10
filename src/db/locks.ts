import "server-only";

import { eq } from "drizzle-orm";
import { db, type Tx } from "./client";
import { appLocks } from "./schema";

// The named locks this app serializes on. Each one has a row in app_locks, created by the
// migration that created the table: locking a row that doesn't exist would lock nothing, so a
// missing row is treated as a deployment error rather than silently running unserialized.
export type AppLock = "sign_in" | "admin_guard";

// Runs `run` inside one transaction that first takes an exclusive lock on the named row in
// app_locks (SELECT ... FOR UPDATE). Any other transaction asking for the same lock waits until
// this one commits or rolls back, and the lock is released automatically either way, so there is
// no unlock step that could be skipped. This is the MariaDB equivalent of the transaction-scoped
// pg_advisory_xact_lock the app used on Postgres.
//
// The lock is taken before anything else is read, which matters under InnoDB's default REPEATABLE
// READ isolation: a transaction's snapshot is fixed at its first plain read, so taking the lock
// first guarantees every read in `run` sees whatever the previous lock holder committed.
export async function withAppLock<T>(lock: AppLock, run: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(appLocks).where(eq(appLocks.name, lock)).for("update");
    if (!row) throw new Error(`app_locks has no row named "${lock}"; run the migrations`);
    return run(tx);
  });
}
