# Roadmap

Plans, not promises. Order can change with feedback, so please open an issue if something here
matters to you or is missing.

## Now: trust

- Keep the ClawHub security scan clean and fix anything it reports.
- Run the tests in CI on every change, including the live tests against a Prosody container.
- Add `SECURITY.md` and `CHANGELOG.md`.

## Next: 0.2

- File uploads (XEP-0363), so the agent can send images and documents instead of links.
- Receiving files: download attachments so the agent can read them.
- Per-sender tool limits in rooms (`toolsBySender`). Config that sets them is rejected today.
- Test against ejabberd and Snikket, and on Linux.

## Later

- Voice notes: transcribe voice messages locally with
  [openclaw-whisper-server](https://github.com/rickysinghmba/openclaw-whisper-server).
- Message corrections and reactions.
- Stream Management (XEP-0198), once the counter mismatch with Prosody 13 is understood.
- End-to-end encryption (OMEMO). This comes last on purpose: a mistake in encryption does more
  harm than not having it.

## Not planned

- Web or BOSH transports. The bot connects over TCP with TLS.
