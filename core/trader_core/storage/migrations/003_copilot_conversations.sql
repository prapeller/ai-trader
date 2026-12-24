CREATE TABLE copilot_turns (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    environment TEXT NOT NULL CHECK(environment IN ('Demo','Live')),
    symbol TEXT NOT NULL,
    interval TEXT NOT NULL,
    prompt TEXT NOT NULL,
    had_image INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','completed','failed','interrupted')),
    created INTEGER NOT NULL,
    answer TEXT,
    handled TEXT NOT NULL DEFAULT '{}',
    pinned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX copilot_workspace_turns ON copilot_turns(environment, symbol, sequence);
