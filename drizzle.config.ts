import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

// Locally the connection string lives in .env.local; hosted environments provide it directly.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

// MariaDB (Hostinger) speaks the MySQL protocol, so Drizzle's mysql dialect drives it. See
// docs/adr/0002-mariadb-on-hostinger.md.
export default defineConfig({
  dialect: "mysql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url },
});
