# Roadmap

Plans, not promises. Order can change with feedback, so please open an issue if something here
matters to you or is missing.

## Shipped

- 0.2: voice messages and files in both directions (XEP-0066, XEP-0363).
- The `xmpp-server` skill, which sets up a private Prosody server for this channel.
- Live tests in CI on every change, on Linux, against a server set up by that skill.

## Now: real-world testing

- Test with phone clients (Conversations, Monal) and the audio formats they send.
- Test against ejabberd and Snikket, and federation between two servers.
- A live test that a file from a sender who is not allowed is never fetched.
- A live test of an agent reply that contains a file, such as a spoken reply.
- Keep the ClawHub security scan clean and fix anything it reports.

## Next: 0.3

- Per-sender tool limits in rooms (`toolsBySender`). Config that sets them is rejected today.
- Voice messages in rooms that require a mention, for example by replying to the bot.
- Message corrections: edit the last reply instead of sending a new one.
- Reactions and read markers.

## Later

- Stream Management (XEP-0198), once the counter mismatch with Prosody 13 is understood.
- Several upload services, and a clearer error when the server has none.
- End-to-end encryption (OMEMO), including encrypted files. This comes last on purpose: a
  mistake in encryption does more harm than not having it.

## The `xmpp-server` skill

- Test the macOS and Let's Encrypt paths; only Ubuntu is covered by CI today.
- A renewal reminder and script for the private certificate, which lasts about a year.
- ejabberd as a second supported server.

## Not planned

- Web or BOSH transports. The bot connects over TCP with TLS.
- A way to turn off certificate checks.
