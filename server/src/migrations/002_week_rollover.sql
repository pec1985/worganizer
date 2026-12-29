-- Both the timer and sync requests use the same locked transition, including after downtime.
CREATE FUNCTION advance_week(person text, at_time timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  account users%ROWTYPE;
  cleanup timestamptz;
  changed boolean;
BEGIN
  SELECT * INTO STRICT account FROM users WHERE uid = person FOR UPDATE;
  UPDATE week_items SET archived_at = archive_due
    WHERE user_id = person AND archived_at IS NULL AND archive_due <= at_time;
  changed := FOUND;

  IF account.next_rollover <= at_time THEN
    cleanup := (((account.next_rollover AT TIME ZONE account.time_zone)::date + 1)
                + account.monday_at) AT TIME ZONE account.time_zone;
    UPDATE week_items
      SET archive_due = cleanup, archived_at = CASE WHEN cleanup <= at_time THEN cleanup END
      WHERE user_id = person AND archived_at IS NULL AND completed AND day <> 'Backlog';

    WITH pending AS (
      SELECT id, row_number() OVER (ORDER BY
        array_position(ARRAY['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'], day),
        position, created_at, id) AS ordinal
      FROM week_items WHERE user_id = person AND NOT completed AND day <> 'Backlog' AND archived_at IS NULL
    ), backlog AS (
      SELECT coalesce(max(position), -1) AS last_position FROM week_items
      WHERE user_id = person AND day = 'Backlog' AND archived_at IS NULL
    )
    UPDATE week_items w SET day = 'Backlog', position = backlog.last_position + pending.ordinal,
      archive_due = NULL
    FROM pending, backlog WHERE w.user_id = person AND w.id = pending.id;

    UPDATE users SET next_rollover = next_sunday(at_time, time_zone, sunday_at),
      week_revision = week_revision + 1 WHERE uid = person;
  ELSIF changed THEN
    UPDATE users SET week_revision = week_revision + 1 WHERE uid = person;
  END IF;
END;
$$;
