CREATE SCHEMA IF NOT EXISTS finance;

CREATE TABLE IF NOT EXISTS finance.accounts (
  owner_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('bank', 'cash', 'wallet', 'credit_card', 'broker')),
  currency char(3) NOT NULL CHECK (currency IN ('CNY', 'HKD', 'USD')),
  opened_on date NOT NULL,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, name, currency)
);

CREATE TABLE IF NOT EXISTS finance.events (
  owner_id uuid NOT NULL,
  id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (owner_id, id)
);

CREATE TABLE IF NOT EXISTS finance.event_revisions (
  owner_id uuid NOT NULL,
  event_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  kind text NOT NULL CHECK (kind IN ('opening_cash', 'opening_security', 'income', 'expense', 'transfer', 'buy', 'sell', 'dividend')),
  occurred_on date NOT NULL,
  payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (owner_id, event_id, revision),
  FOREIGN KEY (owner_id, event_id) REFERENCES finance.events (owner_id, id)
);

CREATE TABLE IF NOT EXISTS finance.cash_movements (
  owner_id uuid NOT NULL,
  event_id uuid NOT NULL,
  revision integer NOT NULL,
  account_id uuid NOT NULL,
  amount numeric(24, 2) NOT NULL,
  settles_on date,
  PRIMARY KEY (owner_id, event_id, revision, account_id),
  FOREIGN KEY (owner_id, event_id, revision) REFERENCES finance.event_revisions (owner_id, event_id, revision),
  FOREIGN KEY (owner_id, account_id) REFERENCES finance.accounts (owner_id, id)
);

CREATE TABLE IF NOT EXISTS finance.security_movements (
  owner_id uuid NOT NULL,
  event_id uuid NOT NULL,
  revision integer NOT NULL,
  account_id uuid NOT NULL,
  market text NOT NULL CHECK (market IN ('SSE', 'SZSE', 'BSE', 'HKEX', 'NYSE', 'NASDAQ', 'AMEX')),
  symbol text NOT NULL CHECK (length(symbol) BETWEEN 1 AND 12),
  quantity numeric(24, 8) NOT NULL CHECK (quantity <> 0),
  PRIMARY KEY (owner_id, event_id, revision),
  FOREIGN KEY (owner_id, event_id, revision) REFERENCES finance.event_revisions (owner_id, event_id, revision),
  FOREIGN KEY (owner_id, account_id) REFERENCES finance.accounts (owner_id, id)
);

CREATE TABLE IF NOT EXISTS finance.operations (
  owner_id uuid NOT NULL,
  id uuid NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (owner_id, id)
);

CREATE INDEX IF NOT EXISTS references_by_date ON finance.event_revisions (owner_id, occurred_on);
CREATE INDEX IF NOT EXISTS cash_by_account ON finance.cash_movements (owner_id, account_id);
CREATE INDEX IF NOT EXISTS security_by_account ON finance.security_movements (owner_id, account_id, market, symbol);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['accounts', 'events', 'event_revisions', 'cash_movements', 'security_movements', 'operations']
  LOOP
    EXECUTE format('ALTER TABLE finance.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE finance.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS own_records ON finance.%I', table_name);
    EXECUTE format(
      'CREATE POLICY own_records ON finance.%I USING (owner_id = nullif(current_setting(''finance.owner_id'', true), '''')::uuid)
       WITH CHECK (owner_id = nullif(current_setting(''finance.owner_id'', true), '''')::uuid)', table_name
    );
  END LOOP;
END $$;
