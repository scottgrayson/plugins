# Changelog

## 0.1.0

- Initial **climbing-import** plugin: scripted overnight pipeline over `osxphotos query --json` metadata.
- Place fill-in, cluster match, classification/routing, Magnus dew-point check, conditions CSV, session grouping, Practice CLI wrapper, Sessions album add (test double + untested osascript), idempotent state, review queue.
- Pluggable media fetch (stub + documented PhotoKit helper; never `osxphotos export --download-missing`).
- launchd plist template + install script (not run in this PR).
- Unit tests with fixture JSON; Node 22+.
