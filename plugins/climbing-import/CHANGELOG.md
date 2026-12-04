# Changelog

## 0.1.0

- Initial **climbing-import** plugin: scripted overnight pipeline over `osxphotos query --json` metadata.
- Place fill-in, cluster match, classification/routing, Magnus dew-point check, conditions CSV, session grouping, Practice CLI wrapper, Sessions album ensure+add (memory tested; osascript UNTESTED), resumable state + run lock, review queue.
- Keychain Infisical creds (`CLIMBING_IMPORT_KEYCHAIN_SERVICE`) injected into practice-import child only; configurable practice-import path + `CLIMBING_IMPORT_NODE_BIN`.
- Pluggable media fetch: stub + PhotoKit helper (`video720` / `image` / mid-frame). Helper Mac-tested; launchd Photos path UNTESTED.
- launchd plist: `StartCalendarInterval` 03:00 (fires on wake); `RunAtLoad` false; install script not run in this PR.
- Unit tests with fixture JSON + mocked PhotoKit binary exit codes; Node 22+.
