CREATE TABLE family_week (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  time_zone text NOT NULL DEFAULT 'Europe/Madrid',
  sunday_at time NOT NULL DEFAULT '18:00',
  monday_at time NOT NULL DEFAULT '08:00',
  next_rollover timestamptz NOT NULL DEFAULT next_sunday(now(), 'Europe/Madrid', '18:00'),
  revision integer NOT NULL DEFAULT 0
);
INSERT INTO family_week DEFAULT VALUES;

DROP FUNCTION advance_week(text, timestamptz);
ALTER TABLE users DROP COLUMN time_zone, DROP COLUMN sunday_at, DROP COLUMN monday_at,
  DROP COLUMN next_rollover, DROP COLUMN week_revision;

ALTER TABLE reminder_deliveries DROP CONSTRAINT reminder_deliveries_user_id_item_id_fkey,
  DROP CONSTRAINT reminder_deliveries_pkey, DROP COLUMN user_id;
ALTER TABLE week_items DROP CONSTRAINT week_items_pkey, ADD PRIMARY KEY (id),
  ADD COLUMN assignee_id text REFERENCES users(uid) ON DELETE SET NULL;
ALTER TABLE week_items RENAME COLUMN user_id TO created_by;
ALTER TABLE reminder_deliveries ADD PRIMARY KEY (item_id, fid, remind_at),
  ADD FOREIGN KEY (item_id) REFERENCES week_items(id) ON DELETE CASCADE;
ALTER TABLE list_items ADD COLUMN assignee_id text REFERENCES users(uid) ON DELETE SET NULL;

CREATE FUNCTION advance_week(at_time timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  schedule family_week%ROWTYPE;
  cleanup timestamptz;
  changed boolean;
BEGIN
  SELECT * INTO STRICT schedule FROM family_week FOR UPDATE;
  UPDATE week_items SET archived_at = archive_due
    WHERE archived_at IS NULL AND archive_due <= at_time;
  changed := FOUND;
  IF schedule.next_rollover <= at_time THEN
    cleanup := (((schedule.next_rollover AT TIME ZONE schedule.time_zone)::date + 1)
                + schedule.monday_at) AT TIME ZONE schedule.time_zone;
    UPDATE week_items
      SET archive_due = cleanup, archived_at = CASE WHEN cleanup <= at_time THEN cleanup END
      WHERE archived_at IS NULL AND completed AND day <> 'Backlog';
    WITH pending AS (
      SELECT id, row_number() OVER (ORDER BY
        array_position(ARRAY['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'], day),
        position, created_at, id) AS ordinal
      FROM week_items WHERE NOT completed AND day <> 'Backlog' AND archived_at IS NULL
    ), backlog AS (
      SELECT coalesce(max(position), -1) AS last_position FROM week_items
      WHERE day = 'Backlog' AND archived_at IS NULL
    )
    UPDATE week_items w SET day = 'Backlog', position = backlog.last_position + pending.ordinal,
      archive_due = NULL
    FROM pending, backlog WHERE w.id = pending.id;
    UPDATE family_week SET next_rollover = next_sunday(at_time, time_zone, sunday_at),
      revision = revision + 1;
  ELSIF changed THEN
    UPDATE family_week SET revision = revision + 1;
  END IF;
END;
$$;
