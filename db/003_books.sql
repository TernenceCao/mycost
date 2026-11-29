BEGIN;

CREATE TABLE IF NOT EXISTS finance.books (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  deleted_at timestamptz,
  creation_request uuid,
  UNIQUE (owner_id, creation_request)
);

CREATE UNIQUE INDEX IF NOT EXISTS books_active_name
  ON finance.books (owner_id, lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS books_by_owner ON finance.books (owner_id, created_at);

ALTER TABLE finance.books ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.books FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_books ON finance.books;
CREATE POLICY own_books ON finance.books
  USING (owner_id = nullif(current_setting('finance.book_owner_id', true), '')::uuid)
  WITH CHECK (owner_id = nullif(current_setting('finance.book_owner_id', true), '')::uuid);

COMMIT;
