# pi-roam-context-autocompact

[![Test](https://github.com/andornaut/pi-roam-context-autocompact/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-context-autocompact/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Keep model contexts from growing too large with catalog-aware, advisory compaction. Large context windows start background compaction around **512 KiB** and retain a later blocking threshold around **768 KiB** by default. Smaller windows scale both thresholds down.

## Behavior

- Learns each runtime model's provider-thing id, model id and context window from Durable's existing generation and compaction hooks.
- Contributes live per-model overrides through `HarnessSettings` (`pi.harness.settings`), applying the policy across sessions without per-conversation setup.
- Starts background compaction at a soft target and keeps a later hard threshold as a safety net.
- Scales answer reserve and recent verbatim context for smaller windows.
- Leaves invalid or tiny context windows to Durable's defaults.
- Preserves the stored transcript. Compaction summarizes older model-visible entries; it does not delete them.

For a model with a **1,048,576-token** context window, the default policy is:

| Setting | Value | Effect |
| --- | ---: | --- |
| Soft background target | 524,288 tokens | Background compaction starts above 512 KiB |
| Blocking threshold | 786,432 tokens | Blocking compaction starts above 768 KiB |
| `reserveTokens` | 262,144 | Context window minus the blocking threshold |
| `backgroundTokens` | 262,144 | Distance between blocking and background thresholds |
| `keepRecentTokens` | 20,000 | Recent context kept verbatim |

The general calculation, using the configured background target `B` and blocking threshold `H`, is:

```text
answer reserve = min(16,384 tokens, max(1 KiB, 5% of context window))
hard threshold = min(H, context window - answer reserve)
soft threshold = min(B, 70% of context window, hard threshold)
recent context = min(20,000 tokens, max(1 KiB, 5% of context window))
```

The defaults are `B = 512 KiB` and `H = 768 KiB`.

## Settings

Open the seeded **Compaction thresholds** thing and choose **Settings** to edit two integer values in KiB (1 KiB = 1,024 tokens):

- **Background compaction target**, default **512 KiB**.
- **Blocking safety threshold**, default **768 KiB**. This is a safety threshold, not a second background schedule: Durable waits for compaction before the next request above it.

Each field saves on blur. The background target must be smaller than the blocking threshold; the server validates every update and writes the pair atomically. Values range from 1 through 1,048,576 KiB. Workers follow changes live and recompute overrides for models they have already learned, without per-session setup or a restart.

These are advisory estimates, not a hard context-size cap. Provider token counts and Pi's estimates can differ.

## Requirements

- Pi Roam `^1.11.0`
- Durable generation and compaction hooks with runtime model metadata
- Node.js `26.15.1` or later for development

## Installation

With Pi Roam running, install the plugin from this repository. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install git:github.com/andornaut/pi-roam-context-autocompact
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

## Privacy and safety

The plugin reads only runtime model metadata and its two numeric threshold settings: provider-thing id, model id, context window, background KiB and blocking KiB. It reads no credentials or message content, makes no external network requests, and keeps no transcript or model catalog of its own. It owns one seeded **Compaction thresholds** thing whose server value stores only the two KiB numbers.

Durable performs compaction and its summarization request. That request counts toward model usage.

The first request after a worker reload learns the runtime catalog. Until then, Durable's default compaction policy applies; subsequent threshold checks use the learned overrides and current settings. A conversation's own model-specific override can replace a field, and another plugin contributing the top-level `compaction` setting can conflict with this plugin.

## Developing

Checks require Make, Bash, Git, GNU coreutils/findutils and Docker. CI uses Docker `29.10.2`. The [container check contract](./docs/container-checks.md) defines command direction, isolation, image choice and ownership.

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit and browser tests
make build  # Package dry run
```

The full gate runs in isolated containers with a read-only public source view and writable container copy. Artifacts remain in scratch. The tests cover large and small context windows, default and custom targets, threshold ordering and validation, exact runtime provider/model keys, atomic server updates, live worker refreshes, catalog removal, worker hook wiring, and the Settings form.

Source | Purpose
--- | ---
`policy.ts` | Pure threshold calculation and policy constants
`catalog.ts` | Live runtime-model catalog and compaction settings
`contract.ts` | The seeded Settings kind's schema, ticks and method
`server.ts` | Atomic threshold storage and validation
`worker.ts` | Settings contribution, live watches and Durable catalog-refresh hooks
`compaction-settings.tsx` | The two-field Settings form
`web.tsx` | The Settings thing's page registration
`messages.ts` | Settings and form texts
`plugin.ts` | The plugin's name maker
`test/policy.test.ts` | Pure policy tests
`test/catalog.test.ts` | Catalog and target-change tests
`test/settings.test.ts` | Server defaults, updates and validation tests
`test/worker.test.ts` | Worker contribution, hook and live-watch tests
`test/compaction-settings.test.tsx` | Settings form page tests
`tests/container/stock` | Canonical container isolation and cleanup
`tests/container/check-stock` | Make-target entry point
`tests/container/checks` | Project-owned check commands
`tests/container/markdown` | Frozen markdownlint invocation

## License

[MIT](./LICENSE)
