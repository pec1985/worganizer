# Worganizer

Worganizer is a personal, open source project I built to help my family plan the week and keep track of to-dos on our iPhones.

The **Week** view lets us assign tasks to family members, pick a day, and set reminders. We can leave tasks in the backlog until we know when to do them. Unfinished tasks return to the backlog at the end of the week.

We also share a shopping list and can create private or shared checklists for other things we need to remember.

## How it works

- The [iPhone app](iphone/) uses SwiftUI for the interface and SwiftData for local storage.
- [Firebase Authentication](functions/README.md) handles Google sign-in. Only invited family members can access the shared workspace.
- A [simple REST API](server/README.md) built with TypeScript, Bun, and Fastify verifies Firebase ID tokens and syncs tasks and lists across devices.
- PostgreSQL stores the shared schedule, lists, assignments, and reminders.

## Run it locally

Follow the [server and iPhone simulator setup](server/README.md) to start PostgreSQL, the API, and the Firebase Auth emulator. Open `iphone/worganizer.xcodeproj` in Xcode and launch the Debug build with `--local` to try both test accounts.

For Google sign-in, use your own Firebase project and follow the [family sign-in setup](functions/README.md). Replace the example project ID in the setup commands with your own and keep `iphone/GoogleService-Info.plist` local.

## License

Worganizer is released under the [MIT License](LICENSE).
