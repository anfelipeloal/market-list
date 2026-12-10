import "server-only";

import { and, eq, gte, lt } from "drizzle-orm";
import type { FailedAttempt } from "@/domain/access/lockout";
import type { Tx } from "./client";
import { withAppLock } from "./locks";
import { signInAttempts } from "./schema";

const ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;

// Runs `run` inside one transaction serialized by the "sign_in" application lock (see
// src/db/locks.ts), so concurrent sign-in attempts are processed strictly one at a time. Without
// this, N concurrent requests from the same IP could all read the same stale failure count, all
// get their PIN evaluated, and all slip past a threshold that should have blocked everyone after
// the first N-1 (see src/app/ingresar/actions.ts, which is the only caller: it reads recent
// failures, decides, evaluates the PIN and records the outcome all inside this one lock). The lock
// is released automatically when the transaction commits or rolls back.
export async function withSignInLock<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  return withAppLock("sign_in", run);
}

// Records one sign-in attempt whose PIN was actually evaluated (see src/app/ingresar/actions.ts
// for what counts as evaluated). Opportunistically prunes attempts older than 24 hours first, so
// the table never grows unbounded from a low-traffic Household without needing a separate job.
// Must run inside the same withSignInLock transaction as the read that decided to evaluate the
// PIN, or the recorded count could race with a concurrent attempt.
export async function recordSignInAttempt(tx: Tx, ip: string, succeeded: boolean): Promise<void> {
  const cutoff = new Date(Date.now() - ATTEMPT_RETENTION_MS);
  await tx.delete(signInAttempts).where(lt(signInAttempts.attemptedAt, cutoff));
  await tx.insert(signInAttempts).values({ ip, succeeded });
}

// Loads the failed attempts recorded since `since`, for the lockout domain core to decide
// whether the current attempt is allowed. Only failures matter: a lockout is about failures,
// never successes. Must run inside the same withSignInLock transaction as the eventual
// recordSignInAttempt call for that serialization to mean anything.
export async function findFailedAttemptsSince(tx: Tx, since: Date): Promise<FailedAttempt[]> {
  return tx
    .select({ ip: signInAttempts.ip, at: signInAttempts.attemptedAt })
    .from(signInAttempts)
    .where(and(eq(signInAttempts.succeeded, false), gte(signInAttempts.attemptedAt, since)));
}
