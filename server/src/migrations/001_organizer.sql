CREATE FUNCTION next_sunday(at_time timestamptz, zone text, cutoff time)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  WITH local_time AS (SELECT at_time AT TIME ZONE zone AS local_now),
  candidate AS (
    SELECT date_trunc('week', local_now)::date + 6 + cutoff AS sunday
    FROM local_time
  )
  SELECT CASE WHEN sunday AT TIME ZONE zone > at_time THEN sunday
    ELSE sunday + interval '7 days' END AT TIME ZONE zone
  FROM candidate;
$$;

CREATE TABLE users (
  uid text PRIMARY KEY,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  time_zone text NOT NULL DEFAULT 'Europe/Madrid',
  sunday_at time NOT NULL DEFAULT '18:00',
  monday_at time NOT NULL DEFAULT '08:00',
  next_rollover timestamptz NOT NULL DEFAULT next_sunday(now(), 'Europe/Madrid', '18:00'),
  week_revision integer NOT NULL DEFAULT 0
);
CREATE INDEX users_rollover ON users (next_rollover);

CREATE TABLE week_items (
  user_id text NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  id uuid NOT NULL,
  title text NOT NULL CHECK (btrim(title) <> ''),
  completed boolean NOT NULL DEFAULT false,
  position integer NOT NULL CHECK (position >= 0),
  day text NOT NULL CHECK (day IN ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday','Backlog')),
  created_at timestamptz NOT NULL DEFAULT now(),
  archive_due timestamptz,
  archived_at timestamptz,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX week_items_cleanup ON week_items (archive_due) WHERE archived_at IS NULL AND archive_due IS NOT NULL;

CREATE TABLE lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> ''),
  access text NOT NULL CHECK (access IN ('Private', 'Shared')),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lists_owner ON lists (owner_id);

CREATE TABLE list_members (
  list_id uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  PRIMARY KEY (list_id, user_id)
);
CREATE INDEX list_members_user ON list_members (user_id);

CREATE TABLE list_items (
  list_id uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  title text NOT NULL CHECK (btrim(title) <> ''),
  completed boolean NOT NULL DEFAULT false,
  position integer NOT NULL CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list_id, id)
);
