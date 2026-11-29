BEGIN;

ALTER TABLE finance.accounts
  DROP CONSTRAINT IF EXISTS accounts_kind_check,
  ADD CONSTRAINT accounts_kind_check CHECK (
    kind IN ('bank', 'cash', 'wallet', 'money_market', 'earmarked', 'huabei', 'jd_baitiao', 'credit_card', 'consumer_credit',
             'broker', 'fund', 'managed', 'housing_fund', 'medical')
  ),
  ALTER COLUMN opened_on DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS purpose text,
  ADD COLUMN IF NOT EXISTS bank_name text,
  ADD COLUMN IF NOT EXISTS money_market_product text,
  ADD COLUMN IF NOT EXISTS summary_mode text NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS monthly_dividend_from date,
  ADD COLUMN IF NOT EXISTS account_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

ALTER TABLE finance.accounts
  DROP CONSTRAINT IF EXISTS accounts_opening_date_check,
  ADD CONSTRAINT accounts_opening_date_check CHECK (
    opened_on IS NOT NULL OR kind IN ('fund', 'managed')
  ),
  DROP CONSTRAINT IF EXISTS accounts_purpose_check,
  ADD CONSTRAINT accounts_purpose_check CHECK (
    purpose IS NULL OR (kind = 'earmarked' AND length(purpose) BETWEEN 1 AND 120)
  ),
  DROP CONSTRAINT IF EXISTS accounts_bank_name_check,
  ADD CONSTRAINT accounts_bank_name_check CHECK (
    bank_name IS NULL OR (kind = 'bank' AND length(bank_name) BETWEEN 1 AND 40)
  ),
  DROP CONSTRAINT IF EXISTS accounts_money_market_product_check,
  ADD CONSTRAINT accounts_money_market_product_check CHECK (
    money_market_product IS NULL OR (kind = 'money_market' AND length(money_market_product) BETWEEN 1 AND 40)
  ),
  DROP CONSTRAINT IF EXISTS accounts_summary_mode_check,
  ADD CONSTRAINT accounts_summary_mode_check CHECK (summary_mode IN ('auto', 'include', 'exclude')),
  DROP CONSTRAINT IF EXISTS accounts_monthly_dividend_from_check,
  ADD CONSTRAINT accounts_monthly_dividend_from_check CHECK (
    monthly_dividend_from IS NULL OR (kind IN ('fund', 'managed') AND extract(day FROM monthly_dividend_from) = 1)
  );

CREATE UNIQUE INDEX IF NOT EXISTS active_accounts_provider_key
  ON finance.accounts (owner_id, name, currency, (coalesce(bank_name, '')), (coalesce(money_market_product, '')))
  WHERE deleted_at IS NULL;

ALTER TABLE finance.accounts DROP CONSTRAINT IF EXISTS accounts_owner_id_name_currency_key;
DROP INDEX IF EXISTS finance.accounts_identity_key;
DROP INDEX IF EXISTS finance.active_accounts_identity_key;

ALTER TABLE finance.event_revisions
  DROP CONSTRAINT IF EXISTS event_revisions_kind_check,
  ADD CONSTRAINT event_revisions_kind_check CHECK (
    kind IN ('opening_cash', 'opening_security', 'income', 'expense', 'transfer', 'buy', 'sell', 'dividend', 'valuation', 'investment_distribution')
  );

CREATE INDEX IF NOT EXISTS valuations_by_account_and_date
  ON finance.event_revisions (owner_id, (payload ->> 'accountId'), occurred_on)
  WHERE kind = 'valuation';

CREATE OR REPLACE VIEW finance.visible_events WITH (security_invoker = true) AS
SELECT e.owner_id, e.id, e.revision
FROM finance.events e
JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (e.owner_id, e.id, e.revision)
WHERE NOT EXISTS (
  SELECT 1 FROM finance.accounts a
  WHERE a.owner_id = e.owner_id AND a.deleted_at IS NOT NULL
    AND a.id::text IN (r.payload ->> 'accountId', r.payload ->> 'fromId', r.payload ->> 'toId', r.payload ->> 'investmentAccountId')
);

COMMIT;
