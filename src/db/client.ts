import "server-only";

import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

// Reuse one connection pool across dev hot reloads instead of opening a new one per reload.
const globalForDb = globalThis as unknown as { pool?: mysql.Pool };

// A small pool: shared hosting caps connections per database user, and this app serves a single
// Household. Every DATETIME column is read and written as UTC by Drizzle itself (see
// src/db/schema.ts), so the pool's time zone is pinned to UTC only for consistency with that.
const pool = globalForDb.pool ?? mysql.createPool({ uri: url, connectionLimit: 5, timezone: "Z" });
if (process.env.NODE_ENV !== "production") globalForDb.pool = pool;

export const db = drizzle(pool, { schema, mode: "default" });

// The type of the transaction handle passed into a db.transaction() callback. Query modules that
// need to run inside a caller-managed transaction (e.g. src/db/sign-in-attempts.ts) accept this
// instead of importing `db` directly, so the same statements work whether or not they're wrapped
// in a transaction.
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Either the plain db client or a transaction handle.
export type DbOrTx = Tx | typeof db;

// How many rows an UPDATE or DELETE matched. MariaDB has no RETURNING for UPDATE, so callers that
// need to know whether their conditional write applied read this instead. mysql2 connects with
// the FOUND_ROWS flag by default, so an UPDATE that matched a row but left it unchanged still
// counts as 1: this is "matched", exactly like the row count Postgres's RETURNING used to give.
export function affectedRows(result: [{ affectedRows: number }, unknown]): number {
  return result[0].affectedRows;
}
