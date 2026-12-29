ALTER TABLE lists ADD COLUMN is_shopping boolean NOT NULL DEFAULT false;
ALTER TABLE lists ADD CONSTRAINT shopping_is_shared
  CHECK (NOT is_shopping OR (name = 'Shopping' AND access = 'Shared'));
CREATE UNIQUE INDEX one_shopping_list ON lists (is_shopping) WHERE is_shopping;

-- The old signup transaction created the user and default list at the same instant.
-- Leave independently created private lists alone, even if they have the same name.
DO $$
DECLARE
  defaults uuid[];
  shopping uuid;
BEGIN
  SELECT array_agg(l.id ORDER BY l.created_at, l.id) INTO defaults
  FROM lists l JOIN users u ON u.uid = l.owner_id
  WHERE l.name = 'Shopping' AND l.access = 'Private' AND l.created_at = u.created_at;

  shopping := defaults[1];
  IF shopping IS NOT NULL THEN
    UPDATE lists SET is_shopping = true, access = 'Shared', revision = revision + 1
      WHERE id = shopping;
    -- Preserve the canonical list's IDs and append the other lists in their original order.
    INSERT INTO list_items (list_id, id, title, completed, position, created_at, assignee_id)
    SELECT shopping,
      CASE WHEN row_number() OVER (PARTITION BY i.id ORDER BY l.created_at, l.id) > 1
        OR EXISTS (SELECT 1 FROM list_items existing WHERE existing.list_id = shopping AND existing.id = i.id)
        THEN gen_random_uuid() ELSE i.id END,
      i.title, i.completed,
      (SELECT coalesce(max(position), -1) FROM list_items WHERE list_id = shopping)
        + row_number() OVER (ORDER BY l.created_at, l.id, i.position, i.created_at, i.id),
      i.created_at, i.assignee_id
    FROM list_items i JOIN lists l ON l.id = i.list_id
    WHERE i.list_id = ANY(defaults) AND i.list_id <> shopping;
    DELETE FROM lists WHERE id = ANY(defaults) AND id <> shopping;
  ELSE
    INSERT INTO lists (owner_id, name, access, is_shopping)
      SELECT uid, 'Shopping', 'Shared', true FROM users ORDER BY created_at, uid LIMIT 1;
  END IF;
END;
$$;

-- Both the API and Firebase sign-in hook insert into users. Concurrent first
-- sign-ins converge on one list through the partial unique index.
CREATE FUNCTION ensure_shopping_list() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO lists (owner_id, name, access, is_shopping)
    VALUES (NEW.uid, 'Shopping', 'Shared', true)
    ON CONFLICT (is_shopping) WHERE is_shopping DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER create_shopping_on_signup AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION ensure_shopping_list();
