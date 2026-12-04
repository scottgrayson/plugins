# Changelog

## 0.1.0

- Initial **climbing-import** plugin: scripted overnight pipeline over `osxphotos query --json` metadata.
- Place fill-in, cluster match, classification/routing, Magnus dew-point check, conditions CSV, session grouping, Practice CLI wrapper, Sessions album add (test double + untested osascript), idempotent state, review queue.
- Pluggable media fetch: stub + PhotoKit helper (`video720` for Practice, `image` for meters/previews, mid-frame via ffmpeg). Helper Mac-tested; never `osxphotos export --download-missing`.
- launchd plist template + install script (compile helper + foreground Photos grant; not run in this PR).
- Unit tests with fixture JSON + mocked PhotoKit binary exit codes; Node 22+.
