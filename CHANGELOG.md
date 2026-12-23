# Changelog

## [0.1.0]

### Added

- The plugin and repository name `pi-roam-context-autocompact`.
- Advisory background compaction around 512 KiB for large context windows.
- A later blocking threshold around 768 KiB and proportional policies for smaller windows.
- Live runtime-model catalog learning through Durable's generation and compaction hooks.
- Harness-wide settings with exact runtime provider/model overrides.
- A seeded **Compaction thresholds** Settings thing with editable background (512 KiB) and blocking (768 KiB) targets.
- Atomic server validation, live worker recomputation and a two-field Settings form.
- MIT licensing, publication metadata, documentation, CI and policy, server, worker and page tests.
- Canonical Make and container checks with frozen Markdown tools.
- Raise the minimum Pi Roam version to 1.11.0.
- A central **Preferences → Context autocompact** section reusing the Settings form, with file-managed settings read-only.
- The friendly **Context autocompact** display title.
