// Esquema de la base de datos D1 (SQLite). Se aplica solo al arrancar el Worker:
// todas las sentencias son "IF NOT EXISTS", así que es seguro repetirlo.
// Para añadir columnas en el futuro, añade un ALTER al final de MIGRATIONS (nunca cambies las anteriores).

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT 'Rider',
    bio TEXT,
    avatar_url TEXT,
    birth_date TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    key TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS login_attempts_idx ON login_attempts(key, at)`,
  `CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bikes (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    brand TEXT NOT NULL,
    model TEXT NOT NULL,
    cc INTEGER,
    year INTEGER,
    description TEXT,
    photo_url TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bikes_owner_idx ON bikes(owner_id)`,
  `CREATE TABLE IF NOT EXISTS bike_maintenance (
    id TEXT PRIMARY KEY,
    bike_id TEXT NOT NULL REFERENCES bikes(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('aceite','rueda_delantera','rueda_trasera')),
    done_on TEXT NOT NULL,
    km INTEGER,
    interval_months INTEGER NOT NULL DEFAULT 12,
    remind INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS maintenance_owner_idx ON bike_maintenance(owner_id)`,
  `CREATE TABLE IF NOT EXISTS routes (
    id TEXT PRIMARY KEY,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    location TEXT NOT NULL,
    destination TEXT,
    difficulty TEXT NOT NULL DEFAULT 'Media' CHECK (difficulty IN ('Fácil','Media','Alta')),
    description TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS routes_starts_idx ON routes(starts_at)`,
  `CREATE TABLE IF NOT EXISTS route_signups (
    id TEXT PRIMARY KEY,
    route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE(route_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS attendance (
    id TEXT PRIMARY KEY,
    route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    confirmed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    confirmed_at TEXT NOT NULL,
    UNIQUE(route_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS attendance_user_idx ON attendance(user_id)`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    recipient_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    route_id TEXT REFERENCES routes(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS notifications_created_idx ON notifications(created_at)`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS chat_created_idx ON chat_messages(created_at)`,
  `CREATE TABLE IF NOT EXISTS chat_deletions (
    id TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS game_scores (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    best INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  // Claves internas de la app (por ejemplo, las de las notificaciones push).
  `CREATE TABLE IF NOT EXISTS app_keys (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  // Móviles/navegadores que han aceptado recibir notificaciones.
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS push_user_idx ON push_subscriptions(user_id)`,
  // Mensajes privados entre dos miembros (solo los ven ellos dos).
  `CREATE TABLE IF NOT EXISTS direct_messages (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS dm_pair_idx ON direct_messages(from_id, to_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS dm_to_idx ON direct_messages(to_id, read_at)`,
  // Marcas de cambios para que los móviles sepan cuándo recargar (sustituye al «tiempo real»).
  `CREATE TABLE IF NOT EXISTS changes (
    topic TEXT PRIMARY KEY,
    at TEXT NOT NULL
  )`,
];

// Cambios futuros del esquema: añade aquí sentencias nuevas al final.
export const MIGRATIONS = [
  // 0-3: preferencias de notificaciones de cada miembro (todas activadas por defecto)
  'ALTER TABLE users ADD COLUMN notify_chat INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE users ADD COLUMN notify_routes INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE users ADD COLUMN notify_members INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE users ADD COLUMN notify_notices INTEGER NOT NULL DEFAULT 1',
  // 4: día en que se avisó por notificación de un mantenimiento vencido (para no repetir)
  'ALTER TABLE bike_maintenance ADD COLUMN notified_on TEXT',
  // 5: notificaciones de mensajes privados
  'ALTER TABLE users ADD COLUMN notify_dm INTEGER NOT NULL DEFAULT 1',
  // 6: cuándo aceptó la política de privacidad (RGPD)
  'ALTER TABLE users ADD COLUMN privacy_accepted_at TEXT',
];
