# Worganizer API

Run these commands from `server/` with Bun and Docker. On a new checkout, copy `.env.example` to `.env` and set a random `POSTGRES_PASSWORD` before starting Postgres. Docker stores the database in the `worganizer_data` volume.

```sh
rtk bun install
rtk docker compose up -d --wait
rtk bun run migrate
rtk bun run start
```

The API listens on `http://127.0.0.1:3100` and Postgres on `127.0.0.1:55433`. Set `DATABASE_URL` to use another database. Run `rtk bun run check` for TypeScript and `rtk bun run test` for integration tests. Tests create and remove a separate PostgreSQL schema.

## Access

`bun run start` loads `server/.env` and the repository root `.env`. For local Firebase Admin access, set `FIREBASE_PRIVATE_KEY` in the root file to the complete service-account JSON object on one line, enclosed in single quotes. Its `project_id` must match `FIREBASE_PROJECT_ID`. If omitted, Firebase uses Application Default Credentials. The Auth emulator ignores the service account.

Set `FAMILY_EMAILS` to a comma-separated list of verified Google account addresses. Every `/v1` request needs `Authorization: Bearer <Firebase ID token>` from the project in `FIREBASE_PROJECT_ID`. Firebase UIDs identify users. The first family account creates one shared Shopping list. Every family member can edit it and assign items. The API returns Shopping first and manages membership automatically.

## Local iPhone testing

Start Docker Postgres as above. From the repository root, start the Auth emulator in its own terminal.

```sh
rtk bunx firebase-tools emulators:start --only auth --project worganizer-7afb2 --config functions/firebase.json
```

In another terminal, run `rtk bun run start:local` from `server/`. It creates Alpha and Bravo in the emulator if missing, runs migrations in the separate `local` PostgreSQL schema, and serves the API on `127.0.0.1:3101`. The accounts use `alpha@example.test` and `bravo@example.test`. The local schema persists in Docker across restarts.

Before building the iPhone app, download the iOS configuration from Firebase and save it locally as `iphone/GoogleService-Info.plist`. For Google sign-in, match the URL scheme in `iphone/Info.plist` to the downloaded file’s `REVERSED_CLIENT_ID`.

Run the Debug iPhone simulator build with the `--local` launch argument. The login screen offers both test accounts. The app uses the Firebase Auth emulator and schedules reminders on the simulator for the signed-in recipient. Live FCM is disabled in this mode.

For Google sign-in, launch without `--local`. Create `iphone/worganizer/Local.plist` with a string key named `WorganizerAPIURL` and your server's HTTPS address as its value. Git ignores this file. The Xcode build setting `WORGANIZER_API_URL` takes precedence when set.

## Sync contract

| Method | Path | Behavior |
|---|---|---|
| GET | `/health` | Check database connectivity without signing in |
| GET | `/v1/sync` | Get `uid`, `users`, the shared `week` and accessible `lists` |
| PUT | `/v1/week` | Replace active items with `{revision, items}` |
| PUT | `/v1/week/schedule` | Set `{revision, timeZone, sundayAt, mondayAt}` |
| PUT | `/v1/lists/:id` | Save `{revision, name, access, memberUids, items}`. Use revision 0 for a new list |
| DELETE | `/v1/lists/:id` | Owner only. Send the quoted revision in `If-Match` |
| PUT / DELETE | `/v1/devices/:fid` | Register or remove the current Firebase installation ID |

Use stable client-generated UUIDs for lists and rows. Each write replaces one collection. Omitting an active row deletes it. A stale revision returns 409. Fetch `/v1/sync` again and merge local edits before retrying. Week and schedule share a revision. Each list has its own.

An item has `id`, `title`, `completed`, a zero-based `position` and optional `assignedTo` (Firebase UID or null). Week items also have `day` (Monday through Sunday or Backlog) and optional `remindAt` (ISO 8601 with an offset or null).

List access is `Private` or `Shared`. Only the owner may change list settings or membership. Shared-list assignments may target the owner or a member. Private lists have no members or assignees. The server supplies `ownerUid` on reads.

## Rollover and reminders

The family Week defaults to `Europe/Madrid`, Sunday `18:00` and Monday `08:00`. Times use the selected IANA zone. Sunday appends unfinished day items to Backlog. Monday hides completed day items from that rollover and preserves them in Postgres. Existing Backlog items and rows created after the cutoff stay visible. The server checks deadlines every 15 seconds and on sync, including after downtime.

To send live reminders, set `FCM_ENABLED=true` and configure Firebase Admin application credentials. The app must register its installation ID after sign-in and remove it on sign-out. Reminders go to registered devices of the assignee or, when unassigned, the creator. Completed, deleted and archived items are skipped. The worker tracks delivery by item, timestamp and device, with up to five attempts. Live push delivery is disabled by default.
