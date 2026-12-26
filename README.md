# Context autocompact

[![Test](https://github.com/andornaut/pi-roam-context-autocompact/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-context-autocompact/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Pi Roam plugin that compacts long conversations in the background, with limits scaled to each model's context window. Large context windows start background compaction around **512 KiB** and retain a later blocking threshold around **768 KiB** by default. Smaller windows scale both thresholds down.

## Features

- Learns each runtime model's provider-thing id, model id, display name and context window from Durable's existing generation and compaction hooks.
- Contributes live per-model overrides through `HarnessSettings` (`pi.harness.settings`), applying the policy across sessions without per-conversation setup.
- Supports ordered, case-insensitive model-regex threshold overrides with first-match-wins precedence and a default-pair fallback.
- Starts background compaction at a background target and keeps a later blocking threshold as a safety net.
- Scales answer reserve and recent verbatim context for smaller windows.
- Leaves invalid or tiny context windows to Durable's defaults.
- Preserves the stored transcript. Compaction summarizes older model-visible entries; it does not delete them.

For a model with a **1,048,576-token** context window, the default policy is:

| Setting            |          Value | Effect                                              |
| ------------------ | -------------: | --------------------------------------------------- |
| Background target  | 524,288 tokens | Background compaction starts above 512 KiB          |
| Blocking threshold | 786,432 tokens | Blocking compaction starts above 768 KiB            |
| `reserveTokens`    |        262,144 | Context window minus the blocking threshold         |
| `backgroundTokens` |        262,144 | Distance between blocking and background thresholds |
| `keepRecentTokens` |         20,000 | Recent context kept verbatim                        |

The general calculation, using the configured background target `B` and blocking threshold `H`, is below. All values are tokens:

```text
capped answer room = min(16,384, max(1,024, floor(5% of context window)))
blocking threshold = min(H, context window - capped answer room)
background target = min(B, floor(70% of context window), blocking threshold)
reserveTokens = context window - blocking threshold
backgroundTokens = blocking threshold - background target
keepRecentTokens = min(20,000, max(1,024, floor(5% of context window)))
```

Capped answer room is an intermediate value, not the `reserveTokens` field. The defaults are `B = 524,288` (512 KiB) and `H = 786,432` (768 KiB).

## Requirements

- Pi Roam `^1.11.0`
- Durable generation and compaction hooks with runtime model metadata
- Node.js `26.15.1` or later for development

## Installation

With Pi Roam running, install the plugin. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install npm:@andornaut/pi-roam-context-autocompact
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

This is a Pi Roam plugin. `pi install` does not load it into the `pi` CLI.

## Configuration

Open the seeded **Context autocompact** thing's **Settings** face in **Things**. Values are integer KiB (1 KiB = 1,024 tokens), from 1 through 1,048,576 KiB.

**Default thresholds** contains the permanent pair used when no override matches:

- **Background compaction target**, default **512 KiB**.
- **Blocking safety threshold**, default **768 KiB**. This is a safety threshold, not a second background schedule: Durable waits for compaction before the next request above it.

**Model override** entries add an ordered list of up to 100 rules. Each rule has a model regex, its own background and blocking pair, and an enable switch. Patterns are trimmed, case-insensitive JavaScript regexes tested against both the model id and display name. The **first matching enabled rule in list order wins**. If none matches, the default pair applies. List order is therefore significant. There is no provider field or provider regex.

Text fields commit on blur; switches, **Add model override** and **Remove** commit immediately. Every action validates and atomically replaces the complete candidate, including other unblurred edits. Blank, invalid, overlong and duplicate normalized patterns are rejected, as are threshold pairs whose background is not smaller than blocking. Invalid or failed drafts remain available for retry. Pending writes lock all controls, and Add and Remove are not applied optimistically. There are no **Save** or **Cancel** buttons and no reordering controls.

Version 1 stored pairs migrate to the same default pair with an empty override list, so existing values are preserved. Workers follow changes live and recompute policies for models they have already learned, without per-session setup or a restart. Invalid patterns already in stored data skip only their own rule.

These are advisory estimates, not a hard context-size cap. Provider token counts and Pi's estimates can differ.

## Usage

The plugin works in every session without any action.

## Privacy and safety

The plugin reads only runtime model metadata and its compaction settings: provider-thing id, model id, display name, context window, the default KiB pair and ordered model overrides. It reads no credentials or message content, makes no external network requests, and persists no transcript or model catalog. Learned model metadata stays in worker memory. It owns one seeded **Context autocompact** thing whose server value stores the default pair and override rules, not the learned catalog.

Durable performs compaction and its summarization request. That request counts toward model usage.

## Limitations

The first request after a worker reload learns the runtime catalog. Until then, Durable's default compaction policy applies; subsequent threshold checks use the learned overrides and current settings. A conversation's own model-specific override can replace a field, and another plugin contributing the top-level `compaction` setting can conflict with this plugin.

## Developing

Requires Node.js `26.15.1` or later, GNU Make, Bash, Git, GNU coreutils/findutils, POSIX awk and Docker. CI uses Docker `29.10.2`. Container checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit and browser tests
make build  # Package dry run
```

To install from a local checkout:

```bash
npm install --ignore-scripts
pi-roam plugin install .
```

CLEANUP (added 2026-12-25): Upgrade `eslint` and `@eslint/js` from 9.39.5 together in `package.json` and `package-lock.json`, and recheck every ESLint plugin before removing this note. Version 9.39.5 is no longer supported.

### Releasing

Set the new version in `package.json`, `package-lock.json` and `plugin.json`, commit it to `main` and wait for its checks. Then push a tag named after the version, which publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers):

```bash
git tag -a v1.2.3 -m v1.2.3
git push origin v1.2.3
```

## License

[MIT](./LICENSE)
