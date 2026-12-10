// One-off move of the Household's data from Supabase (Postgres) to the MariaDB database the app
// now runs on (see docs/adr/0002-mariadb-on-hostinger.md). Run it once, after `pnpm db:migrate`
// has created the schema on the target and before anyone uses the app there:
//
//   SUPABASE_DATABASE_URL=postgresql://... DATABASE_URL=mysql://... pnpm db:copy-from-supabase
//
// (Both may also come from .env.local.) Copies Categories, Users and Products with their original
// ids, names, PIN hashes, statuses and creation times, so every PIN keeps working (as long as
// PIN_HASH_SECRET is the same) and every Product stays in its Category. Sessions and sign-in
// attempts are not copied: both are short-lived, so everyone simply signs in again.
//
// Supabase is only read, never written. The target is written in a single transaction, and the
// script refuses to run unless the target has no Users and no Products yet, so it can't overwrite
// or duplicate real data. The starting Categories the migrations seed are replaced by the
// Supabase ones.

import { existsSync } from "node:fs";
import mysql from "mysql2/promise";
import postgres from "postgres";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const sourceUrl = process.env.SUPABASE_DATABASE_URL;
const targetUrl = process.env.DATABASE_URL;
if (!sourceUrl) throw new Error("SUPABASE_DATABASE_URL is not set (Supabase → Connect → Session pooler)");
if (!targetUrl) throw new Error("DATABASE_URL is not set (the MariaDB database to copy into)");
if (!targetUrl.startsWith("mysql://")) throw new Error("DATABASE_URL must be the MariaDB URL (mysql://...)");

type Category = { id: string; name: string; normalized_name: string; created_at: Date };
type User = { id: string; name: string; normalized_name: string; pin_hash: string; is_admin: boolean; created_at: Date };
type Product = { id: string; name: string; normalized_name: string; category_id: string; status: string; created_at: Date };

const source = postgres(sourceUrl, { prepare: false, max: 1 });
// timezone "Z": Date values are written as UTC, matching how the app reads every DATETIME.
const target = await mysql.createConnection({ uri: targetUrl, timezone: "Z" });

try {
  const [[{ users: targetUsers, products: targetProducts }]] = (await target.query(
    "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM products) AS products",
  )) as unknown as [[{ users: number; products: number }]];
  if (Number(targetUsers) > 0 || Number(targetProducts) > 0) {
    throw new Error(
      `The target already has ${targetUsers} Users and ${targetProducts} Products; refusing to copy over existing data.`,
    );
  }

  const categories = await source<Category[]>`
    select id::text, name, normalized_name, created_at from public.categories order by created_at`;
  const users = await source<User[]>`
    select id::text, name, normalized_name, pin_hash, is_admin, created_at from public.users order by created_at`;
  const products = await source<Product[]>`
    select id::text, name, normalized_name, category_id::text, status::text, created_at
    from public.products order by created_at`;

  await target.beginTransaction();
  try {
    await target.query("DELETE FROM categories");
    for (const c of categories) {
      await target.execute("INSERT INTO categories (id, name, normalized_name, created_at) VALUES (?, ?, ?, ?)", [
        c.id,
        c.name,
        c.normalized_name,
        c.created_at,
      ]);
    }
    for (const u of users) {
      await target.execute(
        "INSERT INTO users (id, name, normalized_name, pin_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [u.id, u.name, u.normalized_name, u.pin_hash, u.is_admin, u.created_at],
      );
    }
    for (const p of products) {
      await target.execute(
        "INSERT INTO products (id, name, normalized_name, category_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [p.id, p.name, p.normalized_name, p.category_id, p.status, p.created_at],
      );
    }
    await target.commit();
  } catch (error) {
    await target.rollback();
    throw error;
  }

  // Count check after commit: what's in the target must be exactly what was read from Supabase.
  const [[counts]] = (await target.query(
    "SELECT (SELECT COUNT(*) FROM categories) AS categories, (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM products) AS products",
  )) as unknown as [[{ categories: number; users: number; products: number }]];
  const expected = { categories: categories.length, users: users.length, products: products.length };
  for (const table of ["categories", "users", "products"] as const) {
    const actual = Number(counts[table]);
    console.log(`${table}: ${actual} copied (Supabase has ${expected[table]})`);
    if (actual !== expected[table]) throw new Error(`${table} count mismatch after copy`);
  }
  console.log("Done. Sessions were not copied: everyone signs in again with their usual PIN.");
} finally {
  await target.end();
  await source.end();
}
