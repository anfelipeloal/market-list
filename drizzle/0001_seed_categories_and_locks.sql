-- The starting Categories every new Household begins with. As a migration this runs exactly once
-- per database, on the deploy that first applies it, so it can never re-create Categories an Admin
-- deleted later. Normalized names were computed with the app's own normalizeName. ids and
-- timestamps are filled in here because the schema leaves them to the app, never to the database.
-- INSERT IGNORE skips a row whose normalized name already exists, like the ON CONFLICT DO NOTHING
-- of the Postgres version. scripts/copy-from-supabase.ts replaces these seeded rows with the
-- Supabase Categories (and their original ids) when moving existing data over.
INSERT IGNORE INTO `categories` (`id`, `name`, `normalized_name`, `created_at`) VALUES
  (UUID(), 'Frutas', 'frutas', UTC_TIMESTAMP(3)),
  (UUID(), 'Verduras', 'verduras', UTC_TIMESTAMP(3)),
  (UUID(), 'Lácteos y huevos', 'lacteos y huevos', UTC_TIMESTAMP(3)),
  (UUID(), 'Carnes', 'carnes', UTC_TIMESTAMP(3)),
  (UUID(), 'Granos y enlatados', 'granos y enlatados', UTC_TIMESTAMP(3)),
  (UUID(), 'Congelados', 'congelados', UTC_TIMESTAMP(3)),
  (UUID(), 'Bebidas', 'bebidas', UTC_TIMESTAMP(3)),
  (UUID(), 'Aseo', 'aseo', UTC_TIMESTAMP(3));
--> statement-breakpoint
-- The named application locks (see src/db/locks.ts). These rows are never updated or deleted:
-- they exist only to be locked with SELECT ... FOR UPDATE.
INSERT IGNORE INTO `app_locks` (`name`) VALUES ('sign_in'), ('admin_guard');
