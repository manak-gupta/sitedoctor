-- 001_init: audits, their step-by-step agent timeline, and the job queue.

CREATE TABLE audits (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  url               text NOT NULL,                     -- normalized URL that was audited
  status            text NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'running', 'done', 'failed')),
  score             smallint,                          -- overall 0-100, computed in code from findings
  scores            jsonb,                             -- per-category scores
  findings          jsonb NOT NULL DEFAULT '[]',       -- every finding the tools produced (the evidence)
  report            jsonb,                             -- the agent's validated, prioritized report
  error             text,
  client_ip_hash    text,                              -- salted hash for rate limiting; raw IPs are never stored
  llm_input_tokens  integer NOT NULL DEFAULT 0,
  llm_output_tokens integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz
);
CREATE INDEX audits_ip_created_idx ON audits (client_ip_hash, created_at DESC);
CREATE INDEX audits_created_idx ON audits (created_at DESC);

-- One row per agent step, so the dashboard can replay the timeline and the report is auditable.
CREATE TABLE audit_steps (
  id          bigserial PRIMARY KEY,
  audit_id    uuid NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  seq         integer NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('thinking', 'tool', 'guardrail', 'report', 'error')),
  tool        text,
  input       jsonb,
  output      jsonb,
  summary     text NOT NULL,
  duration_ms integer,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (audit_id, seq)
);

-- Background jobs (Postgres as the queue: FOR UPDATE SKIP LOCKED; see jobs/queue.ts).
CREATE TABLE jobs (
  id           bigserial PRIMARY KEY,
  type         text NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts     integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 2,
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_at    timestamptz,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_pick_idx ON jobs (run_after) WHERE status = 'queued';

CREATE FUNCTION notify_new_job() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('jobs', NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER jobs_notify_insert AFTER INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION notify_new_job();
