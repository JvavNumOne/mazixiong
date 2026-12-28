ALTER TABLE users ADD COLUMN is_admin boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN disabled_at timestamptz;
ALTER TABLE users ADD COLUMN admin_note text NOT NULL DEFAULT '' CHECK (char_length(admin_note)<=500);
CREATE INDEX sessions_user_expiry ON sessions(user_id,expires_at);

ALTER TABLE point_ledger DROP CONSTRAINT point_ledger_kind_check;
ALTER TABLE point_ledger ADD CONSTRAINT point_ledger_kind_check
  CHECK (kind IN ('signup','model','recharge','adjustment'));
ALTER TABLE point_ledger ADD COLUMN admin_id uuid;
ALTER TABLE point_ledger ADD COLUMN reason text;
ALTER TABLE point_ledger ADD CHECK (
  (kind='adjustment' AND state='settled' AND delta<>0 AND admin_id IS NOT NULL
    AND reason IS NOT NULL AND char_length(reason) BETWEEN 1 AND 200)
  OR (kind<>'adjustment' AND admin_id IS NULL AND reason IS NULL)
);
CREATE INDEX point_ledger_settled ON point_ledger(settled_at DESC,id DESC);

-- IDs are retained even if an account is later removed. Never copy request
-- bodies, auth tokens, manuscript text or provider settings into this table.
CREATE TABLE activity_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid,
  target_id uuid,
  category text NOT NULL CHECK (category IN ('account','novel','drama','points','model','admin')),
  action text NOT NULL,
  detail text NOT NULL DEFAULT '',
  status integer NOT NULL CHECK (status BETWEEN 100 AND 599),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX activity_recent ON activity_log(created_at DESC,id DESC);
CREATE INDEX activity_actor ON activity_log(user_id,created_at DESC);
CREATE INDEX activity_target ON activity_log(target_id,created_at DESC) WHERE target_id IS NOT NULL;
ALTER TABLE activity_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_log FORCE ROW LEVEL SECURITY;
CREATE POLICY append_activity ON activity_log FOR INSERT WITH CHECK (true);

-- This additional policy never grants write access. A normal workspace
-- transaction cannot broaden its scope. Only an unscoped, read-only
-- transaction with a live administrator session can see aggregate data.
DO $$
DECLARE item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['activity_log','books','chapters','drama_projects','drama_jobs',
    'point_wallets','point_ledger','recharge_orders','writing_runs']
  LOOP
    EXECUTE format($sql$
      CREATE POLICY admin_read ON %I FOR SELECT USING (
        current_setting('transaction_read_only')='on'
        AND coalesce(current_setting('leafdraft.workspace',true),'')=''
        AND EXISTS (
          SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token_hash=current_setting('leafdraft.admin_session',true)
            AND s.expires_at>now() AND u.is_admin AND u.disabled_at IS NULL
        )
      )
    $sql$, item);
  END LOOP;
END $$;
