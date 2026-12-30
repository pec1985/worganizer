CREATE TABLE mcp_clients (
  id text PRIMARY KEY,
  redirect_uri text NOT NULL,
  auth_method text NOT NULL,
  secret_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A grant advances from browser consent to a one-use code to a rotating token pair.
CREATE TABLE mcp_grants (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
  resource text NOT NULL,
  state text,
  challenge text,
  uid text REFERENCES users(uid) ON DELETE CASCADE,
  email text,
  code_hash text UNIQUE,
  access_hash text UNIQUE,
  refresh_hash text UNIQUE,
  access_expires_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX mcp_grant_expiry ON mcp_grants (expires_at);
