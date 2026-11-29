# Roadmap

Plans, not promises. Order can change with feedback, so please open an issue if something here
matters to you or is missing.

## Now: trust

- Keep the ClawHub security scan clean and fix anything it reports.
- Done: the live tests run in CI on every change, against a Prosody server set up by the
  `xmpp-server` skill.
- Add `SECURITY.md` and `CHANGELOG.md`.

## Next: 0.2

- Per-sender tool limits in rooms (`toolsBySender`). Config that sets them is rejected today.
- Test against ejabberd and Snikket, and on Linux.

## Later

- Voice messages in rooms that require a mention.
- Files encrypted with OMEMO.
- Message corrections and reactions.
- Stream Management (XEP-0198), once the counter mismatch with Prosody 13 is understood.
- End-to-end encryption (OMEMO). This comes last on purpose: a mistake in encryption does more
  harm than not having it.

## Not planned

- Web or BOSH transports. The bot connects over TCP with TLS.
