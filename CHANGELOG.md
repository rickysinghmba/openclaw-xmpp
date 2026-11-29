# Changelog

Notable changes to this project. Versions follow [semantic versioning](https://semver.org).

## Unreleased

- New `xmpp-server` skill (`skills/xmpp-server`): sets up a private Prosody server for this
  channel. CI now follows the skill's steps on Ubuntu and runs the live tests against the result.
- `xmpp-server` skill 0.1.1, after a scan of the skill: the agent's password is passed to Prosody
  on standard input instead of the command line, the certificate script no longer touches a
  serial-number file in the output directory and requires an empty directory, and commands are
  run one at a time, with the config written to a file for review before it is installed.

## 0.2.0 - 2026-11-29

### Added

- **Voice messages and files from people.** A file sent as an attachment (XEP-0066) is downloaded
  and given to the agent. With speech-to-text set up in OpenClaw, a voice message reaches the agent
  as a transcript.
- **Files from the agent.** Files are uploaded to the server's upload service (XEP-0363) and sent
  as attachments. If the server has no upload service, links are sent as text as before.
- `media.enabled`, `media.maxBytes` and `media.privateHosts` settings.

### Security

- Files are fetched only after the sender has passed the access rules, only from links the client
  marked as attachments, only over https, and within a size limit.
- Hosts on a private network or on this machine are refused unless listed in
  `media.privateHosts`. Downloads and uploads go through OpenClaw's guarded fetch.
- Upload links from the server must be https, and only the three request headers the standard
  allows are passed on.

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
