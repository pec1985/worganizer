ALTER TABLE week_items ADD COLUMN remind_at timestamptz;
CREATE INDEX week_items_reminders ON week_items (remind_at)
  WHERE archived_at IS NULL AND NOT completed AND remind_at IS NOT NULL;

CREATE TABLE devices (
  fid text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  registered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX devices_user ON devices (user_id);

CREATE TABLE reminder_deliveries (
  user_id text NOT NULL,
  item_id uuid NOT NULL,
  fid text NOT NULL REFERENCES devices(fid) ON DELETE CASCADE,
  remind_at timestamptz NOT NULL,
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  retry_at timestamptz,
  PRIMARY KEY (user_id, item_id, fid, remind_at),
  FOREIGN KEY (user_id, item_id) REFERENCES week_items(user_id, id) ON DELETE CASCADE
);
