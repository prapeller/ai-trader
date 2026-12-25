CREATE TABLE copilot_chats (
    id TEXT PRIMARY KEY NOT NULL,
    environment TEXT NOT NULL CHECK(environment IN ('Demo','Live')),
    symbol TEXT NOT NULL,
    interval TEXT NOT NULL,
    created INTEGER NOT NULL,
    opened INTEGER NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1))
);
CREATE INDEX copilot_chat_selection ON copilot_chats(environment, symbol, closed, opened);
ALTER TABLE copilot_turns ADD COLUMN chat_id TEXT REFERENCES copilot_chats(id) ON DELETE CASCADE;
ALTER TABLE sessions ADD COLUMN chat_id TEXT REFERENCES copilot_chats(id) ON DELETE SET NULL;

-- Each previous workspace had just one conversation and one plan draft.
INSERT INTO copilot_chats(id,environment,symbol,interval,created,opened)
SELECT lower(hex(randomblob(16))),w.environment,w.symbol,
       coalesce((SELECT t.interval FROM copilot_turns t
                 WHERE t.environment=w.environment AND t.symbol=w.symbol
                 ORDER BY t.sequence DESC LIMIT 1),'15'),
       coalesce((SELECT min(t.created) FROM copilot_turns t
                 WHERE t.environment=w.environment AND t.symbol=w.symbol),unixepoch()),
       0
FROM (SELECT environment,symbol FROM copilot_turns
      UNION SELECT environment,symbol FROM sessions WHERE status!='done') w;
UPDATE copilot_turns SET chat_id=(SELECT id FROM copilot_chats c
    WHERE c.environment=copilot_turns.environment AND c.symbol=copilot_turns.symbol);
UPDATE sessions SET chat_id=(SELECT id FROM copilot_chats c
    WHERE c.environment=sessions.environment AND c.symbol=sessions.symbol) WHERE status!='done';
CREATE INDEX copilot_chat_turns ON copilot_turns(chat_id, sequence);
CREATE INDEX sessions_chat ON sessions(chat_id);
DROP INDEX one_active_session;
CREATE UNIQUE INDEX one_active_contract ON sessions(environment,symbol) WHERE status!='done';
CREATE UNIQUE INDEX one_active_chat ON sessions(chat_id) WHERE status!='done';
