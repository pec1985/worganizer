# Worganizer contributor guidance

Worganizer is an open source project. Treat every commit, including its message and author metadata, as public. Deleting a file in a later commit leaves its earlier contents in Git history.

## Keep private data local

- Keep `iphone/GoogleService-Info.plist`, Firebase Admin service account files, populated `.env` files, and `functions/.secret.local` out of Git. Never force-add ignored files.
- Use placeholders in configuration examples. Keep credentials, tokens, database connection strings, and family allowlists out of source code, documentation, and tests.
- Use fictional names and reserved example addresses such as `alpha@example.test` in fixtures and screenshots. Keep real family names, email addresses, and household data private.

## Review before committing

Prefix shell commands with `rtk`. Check `rtk git status --short`, stage only the intended paths, and read the full staged diff with `rtk proxy git diff --cached`. Check new files and binary attachments separately for private data.

Verify the author and committer identities with `rtk git var GIT_AUTHOR_IDENT` and `rtk git var GIT_COMMITTER_IDENT`. Use a public project identity or a GitHub noreply address.

If private data appears in a commit, stop before pushing and notify the maintainer without repeating the data. Remove it from history before publishing. If a credential was already shared, revoke or rotate it.
