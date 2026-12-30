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

## Remote MCP with ChatGPT or Claude

The API can serve the nine Worganizer tools over Streamable HTTP. Set the following values in the server's private runtime environment. The lowercase variable `origin` enables remote MCP and defines the public address for discovery, sign-in and token validation. Leave it unset to disable remote access.

| Variable | Value |
|---|---|
| `origin` | Public HTTPS origin of the API, including the scheme and hostname. Omit paths, query strings and credentials. |
| `WORGANIZER_FIREBASE_API_KEY` | Web API key for the same Firebase project the iPhone app uses |
| `WORGANIZER_FIREBASE_AUTH_DOMAIN` | Optional custom Firebase Auth domain. Defaults to the project's `firebaseapp.com` domain. |

1. Keep the existing `FIREBASE_PROJECT_ID`, Google sign-in provider and `FAMILY_EMAILS` settings. In Firebase Authentication, add the hostname from `origin` to **Authorized domains**. Use the Firebase web app configuration for the API key.
2. Apply the migrations with `rtk bun run migrate` and restart the API. The Docker startup command runs migrations automatically. Route HTTPS requests for `/mcp`, `/.well-known/*`, `/register`, `/authorize`, `/token` and `/revoke` to this API. Preserve the authorization and origin headers.
3. Use the value of `origin` followed by `/mcp` as the remote connector URL. Choose **OAuth** with **dynamic client registration** in ChatGPT or **Automatic registration (DCR)** in Claude. The server accepts the stable ChatGPT and Claude web callback URLs. Each person signs in with their invited Google account and explicitly approves access.

The `worganizer` scope allows reading and changing the signed-in member's accessible data, including private checklists and family settings. Worganizer checks the Firebase ID token during consent and issues its own MCP tokens. The browser sends the Firebase token only to Worganizer. The connector receives a one-hour access token and a rotating refresh token that expires after 30 days of inactivity. Removing an email from `FAMILY_EMAILS` and restarting the server blocks that account's MCP access. A connector can revoke its grant at `/revoke`.

## Local MCP server

The assistant runs a local stdio process that uses the same API and family permissions as the iPhone app. Install dependencies with `rtk bun install` in `server/`. For a live account, set these variables in the terminal using the Firebase web app configuration and your Worganizer API address.

```sh
rtk env WORGANIZER_API_URL=https://organizer.example.test FIREBASE_PROJECT_ID=your-project-id WORGANIZER_FIREBASE_API_KEY=your-web-api-key bun run mcp:login
```

Replace the example values. If you use a custom Firebase auth domain, set `WORGANIZER_FIREBASE_AUTH_DOMAIN` too. Add `127.0.0.1` to Firebase Authentication's authorized domains for the browser sign-in. Open the printed address within five minutes and choose your invited Google account. The login page uses the Firebase web SDK and the API verifies your access before the command saves a refresh token in `~/.config/worganizer/mcp.json` with owner-only permissions. Keep that file private.

Point your MCP client at the absolute paths for Bun and the server entry point. Use `rtk which bun` to find Bun.

```json
{
  "mcpServers": {
    "worganizer": {
      "command": "/absolute/path/to/bun",
      "args": ["--no-env-file", "/absolute/path/to/worganizer/server/src/mcp.ts"]
    }
  }
}
```

The client starts the process on demand. For a terminal launch, run `rtk bun run mcp` from `server/`. To switch accounts, repeat sign-in and restart the MCP client. To remove local access, stop the client and delete the saved session file.

For emulator testing, follow the local setup below and add `"env": {"WORGANIZER_LOCAL_USER": "alpha"}` to the server entry. Use `bravo` for the other account. This connects to the local API on port 3101 and the Auth emulator on port 9099. For managed credentials, supply `WORGANIZER_API_URL` and either `WORGANIZER_ID_TOKEN` or both `WORGANIZER_FIREBASE_API_KEY` and `WORGANIZER_REFRESH_TOKEN` through the MCP client's secret environment. These modes override the saved session.

| Tool | Action |
|---|---|
| `get_organizer` | Read the current UID, family members, Week schedule, active tasks and accessible lists. Shopping comes first. |
| `add_items` | Add one or more items. Omit `listId` for Week. New Week tasks default to Backlog. |
| `update_item` | Change a title, completion, assignment, day or reminder. Use `beforeId` to reorder or null to move to the end. |
| `delete_item` | Remove the specified item by ID. |
| `create_list`, `update_list` | Create, rename or share a checklist. Shared lists include the whole family. Private lists are the default. |
| `delete_list` | Delete an owned list with the revision from `get_organizer`. Shopping is permanent. |
| `set_week_schedule`, `set_assignment_color` | Change the family rollover schedule or your own assignment color. |

Use the list ID for checklist items, including Shopping. Set `assignedTo` to a family UID and `remindAt` to a future ISO 8601 timestamp with an offset. Use null to clear either field. Reminders use the app's existing delivery settings. Device registration and iOS notification permissions stay on the phone.

Each item edit reads the latest collection and submits its revision. If another edit wins, call `get_organizer` again and review the changes before retrying.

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
| GET | `/v1/changes` | Upgrade to a read-only WebSocket for live updates |
| GET | `/v1/revisions` | Read visible revisions for older app builds |
| PUT | `/v1/week` | Replace active items with `{revision, items}` |
| PUT | `/v1/week/schedule` | Set `{revision, timeZone, sundayAt, mondayAt}` |
| PUT | `/v1/lists/:id` | Save `{revision, name, access, items}`. Use revision 0 for a new list |
| DELETE | `/v1/lists/:id` | Owner only. Send the quoted revision in `If-Match` |
| PUT / DELETE | `/v1/devices/:fid` | Register or remove the current Firebase installation ID |

Use stable client-generated UUIDs for lists and rows. Each write replaces one collection. Omitting an active row deletes it. A stale revision returns 409. Fetch `/v1/sync` again and merge local edits before retrying. Week and schedule share a revision. Each list has its own.

An item has `id`, `title`, `completed`, a zero-based `position` and optional `assignedTo` (Firebase UID or null). Week items also have `day` (Monday through Sunday or Backlog) and optional `remindAt` (ISO 8601 with an offset or null).

Every family account can see and edit all `Shared` lists, including those created before the account first signed in. Shared items can be assigned to any family member. Only the owner can rename a list, change its access or delete it. `Private` lists are visible only to the owner and have no assignees. For compatibility, reads include `ownerUid` and `memberUids`. The latter lists the other family members for shared lists and is empty for private lists.

## Rollover and reminders

The family Week defaults to `Europe/Madrid`, Sunday `18:00` and Monday `08:00`. Times use the selected IANA zone. Sunday appends unfinished day items to Backlog. Monday hides completed day items from that rollover and preserves them in Postgres. Existing Backlog items and rows created after the cutoff stay visible. The server checks deadlines every 15 seconds and on sync, including after downtime.

Run `rtk bun run migrate` before deploying the server. Set `FCM_ENABLED=true` and configure Firebase Admin application credentials and the app’s APNs key in Firebase for reminder alerts. The app registers its installation ID after sign-in and removes it on sign-out.

## Live updates

The app fetches `/v1/sync` at sign-in, on returning to the foreground and after a dropped connection. It then opens `/v1/changes` with the same Firebase bearer token. The server registers the socket before sending a `ready` message with the week revision, visible list revisions and family members. The app compares these with its snapshot to catch edits made during connection setup.

After a committed change the server sends `{"type":"organizer-changed"}`. The app fetches and merges the latest snapshot over REST. Private list changes reach only the owner’s devices. Making a shared list private also refreshes other devices so they remove it. The app closes the socket in the background and catches up on reopening. Live updates work locally with FCM disabled.

Deploy the server before updating the phones. Use one API process because it keeps the active connections in memory. Configure the reverse proxy to forward WebSocket upgrades and the Authorization header on `/v1/changes` over TLS. Verify an authenticated connection receives `ready` and then `organizer-changed` after an edit on the second device. Older builds can still check `/v1/revisions` in the foreground.

Reminders go to devices with reminders enabled for the assignee or, when unassigned, the creator. Completed, deleted and archived items are skipped. The worker tracks delivery by item, timestamp and device, with up to five attempts. Live push delivery is disabled by default.
