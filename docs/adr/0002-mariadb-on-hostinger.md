# MariaDB on Hostinger instead of Supabase Postgres

The app and its database move from Vercel and Supabase to the Hostinger plan the owner already pays for, which runs Node.js apps and offers MariaDB but not Postgres. Supabase's free plan pauses a project after a week without activity, and a grocery list for one Household routinely goes a week unused, so the database had to be woken by hand. Keeping every site on one existing plan was preferred over adding another external service.

## Considered Options

- **Keep Supabase and add a scheduled keep-alive query**: rejected; it works around the free plan's pause instead of removing it, and keeps a second provider.
- **Another free Postgres provider that scales to zero instead of pausing**: rejected; no code changes, but still an external service outside the Hostinger plan.
- **Postgres on a Hostinger VPS**: rejected; needs a different plan and puts server maintenance and backups on the owner.
- **Hostinger's MariaDB**: chosen, at the cost of porting the data layer.

## Consequences

- MariaDB has no `RETURNING` for `UPDATE`. Inserts get their UUID from the app so the row is known without one. Updates and deletes read back, or lock with `SELECT ... FOR UPDATE` first, inside the same transaction, which keeps every race guard from the Postgres version.
- Postgres advisory locks are replaced by locking a named row in `app_locks` (`src/db/locks.ts`). Like `pg_advisory_xact_lock`, it is released at commit or rollback, so the sign-in lockout and the last-Admin guard keep their serialization.
- MariaDB's default collations ignore accents and treat ñ as n, so every unique text column uses `utf8mb4_bin` to keep Postgres's exact comparison ("año" and "ano" stay different Products).
- Row Level Security no longer exists. Nothing relied on it beyond defense in depth: the browser never had a path to the database, and only the Next.js server connects (ADR-0001).
- The migration history restarts at `0000` for the new dialect. Existing data is moved once with `scripts/copy-from-supabase.mts`, which keeps ids and PIN hashes, so nobody's PIN changes as long as `PIN_HASH_SECRET` stays the same.
- Local development runs MariaDB in Docker (`docker-compose.yml`), pinned to the same major version as Hostinger.
