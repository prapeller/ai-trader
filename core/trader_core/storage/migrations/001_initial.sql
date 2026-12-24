CREATE TABLE settings (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    environment TEXT NOT NULL,
    symbol TEXT NOT NULL,
    status TEXT NOT NULL,
    plan TEXT NOT NULL,
    expires INTEGER NOT NULL,
    message TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX one_active_session ON sessions ((1)) WHERE status != 'done';
CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    created INTEGER NOT NULL,
    session_id TEXT,
    message TEXT NOT NULL
);
