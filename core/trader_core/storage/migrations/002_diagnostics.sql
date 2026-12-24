CREATE TABLE diagnostics (
    sequence INTEGER PRIMARY KEY,
    time_ms INTEGER NOT NULL,
    reference TEXT NOT NULL,
    operation TEXT NOT NULL,
    outcome TEXT NOT NULL,
    duration_ms INTEGER,
    exception TEXT,
    location TEXT,
    provider TEXT,
    provider_code INTEGER
);
CREATE INDEX diagnostics_time ON diagnostics(time_ms, sequence);
