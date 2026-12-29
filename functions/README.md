# Family sign-in

Run the Firebase CLI from this directory. The project needs Google sign-in and Firebase Authentication with Identity Platform for the two blocking hooks.

1. Copy `.env.example` to `.env` and set `FAMILY_EMAILS` to the comma-separated addresses of the invited Google accounts. Use the same addresses in `server/.env`. An empty allowlist blocks sign-in.
2. Run `bun install` and `bun run build`. Apply the server migrations to the database that the functions will use.
3. For local testing, put `DATABASE_URL` in `.secret.local` using the connection string for the Docker Postgres instance on `127.0.0.1:55433`. Start the Auth and Functions emulators with `firebase emulators:start --only auth,functions --project worganizer-7afb2`.
4. For deployment, use a Postgres endpoint reachable from Cloud Functions. Set the connection string via `firebase functions:secrets:set DATABASE_URL --project worganizer-7afb2`, then deploy with `firebase deploy --only functions --project worganizer-7afb2`.

Both hooks require a verified Google email on the allowlist. The sign-in hook records the Firebase UID and updates the email if needed. The first family account triggers creation of the shared Shopping list in Postgres. Later accounts gain access automatically. A database failure blocks sign-in so the user can retry.
