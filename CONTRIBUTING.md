# Contributing

Thanks for helping. Bug reports, test results on other setups, and small focused changes are all
welcome.

## Reporting a bug

Open an issue with the bug report form. The versions and the relevant log lines save a round of
questions. Remove passwords, tokens and private addresses from anything you paste.

For a security problem, don't open a public issue. See [SECURITY.md](SECURITY.md).

## Making a change

```bash
npm install
npm test
```

`npm test` builds the plugin and runs the unit tests. The live tests need a real XMPP server and are skipped unless `XMPP_TEST_ENV` is set; see the README.

- Keep a pull request to one change, and add or update a test for it.
- Changes to login, TLS, allowlists, pairing or room handling need a test for the refused case as well as the allowed one.
- Tests must not contact public XMPP servers.
- Update `README.md` when behaviour or settings change, and add a line to `CHANGELOG.md`.
- For anything larger than a bug fix, open an issue first so we can agree on the approach. The
  [roadmap](ROADMAP.md) shows what is planned.

## Using AI tools

AI-assisted changes are fine. Say so in the pull request, and only send code you have run and
understand.

## Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
