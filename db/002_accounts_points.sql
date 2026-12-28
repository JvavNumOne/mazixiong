ALTER TABLE users ADD COLUMN username text;
ALTER TABLE users ADD COLUMN password_hash text;
ALTER TABLE users ADD COLUMN phone text;
ALTER TABLE users ADD COLUMN wechat text;
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
CREATE UNIQUE INDEX users_username ON users (lower(username)) WHERE username IS NOT NULL;

CREATE TABLE point_wallets (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  balance bigint NOT NULL DEFAULT 0,
  held bigint NOT NULL DEFAULT 0 CHECK (held >= 0)
);

CREATE TABLE point_ledger (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('signup','model')),
  state text NOT NULL CHECK (state IN ('pending','settled','unreported','cancelled')),
  delta bigint NOT NULL DEFAULT 0,
  reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  model text,
  action text,
  provider_id text,
  usage jsonb,
  rates jsonb,
  balance_after bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX point_ledger_history ON point_ledger (workspace_id, settled_at DESC, id DESC);
CREATE INDEX point_ledger_pending ON point_ledger (workspace_id, created_at) WHERE state='pending';
CREATE UNIQUE INDEX point_signup_once ON point_ledger (workspace_id) WHERE kind='signup';

INSERT INTO point_wallets(workspace_id,balance) SELECT id,1000000000 FROM workspaces;
INSERT INTO point_ledger(workspace_id,kind,state,delta,balance_after,settled_at)
SELECT id,'signup','settled',1000000000,1000000000,now() FROM workspaces;

DO $$
DECLARE item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['point_wallets','point_ledger'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',item);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',item);
    EXECUTE format('CREATE POLICY workspace_isolation ON %I USING (workspace_id::text = current_setting(''leafdraft.workspace'',true)) WITH CHECK (workspace_id::text = current_setting(''leafdraft.workspace'',true))',item);
  END LOOP;
END $$;
