CREATE TABLE recharge_orders (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('wechat','alipay')),
  merchant text NOT NULL,
  amount_fen integer NOT NULL CHECK (amount_fen BETWEEN 100 AND 100000 AND amount_fen % 100 = 0),
  points integer GENERATED ALWAYS AS (amount_fen / 10) STORED,
  state text NOT NULL DEFAULT 'creating' CHECK (state IN ('creating','pending','closing','closed','paid')),
  checkout jsonb,
  transaction_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes',
  paid_at timestamptz,
  UNIQUE (workspace_id,id),
  UNIQUE (channel,transaction_id),
  CHECK ((state = 'paid') = (transaction_id IS NOT NULL)),
  CHECK ((state = 'paid') = (paid_at IS NOT NULL)),
  CHECK (state <> 'pending' OR checkout IS NOT NULL)
);
CREATE UNIQUE INDEX recharge_one_active ON recharge_orders (workspace_id)
  WHERE state IN ('creating','pending','closing');
CREATE INDEX recharge_history ON recharge_orders (workspace_id,created_at DESC);
ALTER TABLE recharge_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE recharge_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON recharge_orders
  USING (workspace_id::text = current_setting('leafdraft.workspace',true))
  WITH CHECK (workspace_id::text = current_setting('leafdraft.workspace',true));

-- Only this routing index is global. Verified callbacks and the reconciliation
-- scheduler need to locate a workspace before opening an RLS-scoped transaction.
CREATE TABLE recharge_routes (
  id text PRIMARY KEY,
  workspace_id uuid NOT NULL,
  next_check_at timestamptz,
  FOREIGN KEY (workspace_id,id) REFERENCES recharge_orders(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX recharge_due ON recharge_routes (next_check_at) WHERE next_check_at IS NOT NULL;

ALTER TABLE point_ledger DROP CONSTRAINT point_ledger_kind_check;
ALTER TABLE point_ledger ADD CONSTRAINT point_ledger_kind_check CHECK (kind IN ('signup','model','recharge'));
ALTER TABLE point_ledger ADD COLUMN recharge_id text;
ALTER TABLE point_ledger ADD FOREIGN KEY (workspace_id,recharge_id) REFERENCES recharge_orders(workspace_id,id);
ALTER TABLE point_ledger ADD CHECK ((kind = 'recharge') = (recharge_id IS NOT NULL));
ALTER TABLE point_ledger ADD CHECK (kind <> 'recharge' OR (delta > 0 AND state = 'settled'));
CREATE UNIQUE INDEX point_recharge_once ON point_ledger(recharge_id) WHERE recharge_id IS NOT NULL;
