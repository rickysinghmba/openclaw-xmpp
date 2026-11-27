# Changelog

Notable changes to this project. Versions follow [semantic versioning](https://semver.org).

## 0.1.3 - 2026-11-27

- README: the introduction now comes first, so the collapsed preview on ClawHub shows what the
  plugin does. No behaviour changes.

## 0.1.2 - 2026-11-27

- Clearer name and description so the plugin can be found by searching for Jabber, group chat,
  MUC, self-hosted chat or Prosody. No behaviour changes.
- The OpenClaw attribution moved from `LICENSE` to `NOTICE`, which now ships in the package.
- README adds badges and links to the roadmap.

## 0.1.1 - 2026-11-27

### Security

- Room messages and members' real addresses are now accepted only from rooms the bot has joined.
  In 0.1.0 a sender could message the bot directly, pose as a room, and appear as an allowlisted
  member when `groupPolicy` was `open`.
- Private messages routed through a joined room are dropped at the connection.

### Changed

- `toolsBySender` in room config is rejected instead of being accepted and ignored.

## 0.1.0 - 2026-11-27

- First release: direct messages and group chat rooms (XEP-0045), pairing and allowlists, TLS
  required for remote servers, a durable inbound queue, reconnects with backoff, and typing
  indicators.
