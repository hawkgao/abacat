# Security

[简体中文](../docs/SECURITY.zh.md)

## Report a vulnerability privately

On GitHub, open **Security → Report a vulnerability**. If the option is unavailable, ask a maintainer for a private channel.
Include the revision and steps to reproduce with synthetic data. Keep vulnerability details private and omit credentials and personal logs.

## Protect the dashboard and its data

- **Access** — The dashboard binds to loopback and uses one administrator account. For public access through a trusted reverse proxy, use HTTPS and protect the browser interface with Cloudflare Access or an equivalent policy.
- **Sign-in** — Abacat uses a salted scrypt password verifier. Sessions expire on inactivity or at their maximum age. See the [dashboard guide](../docs/dashboard.md) for password and session management.
- **Session AI analysis** — Each dashboard encrypts its provider key and stores the encryption key separately. Directories use 0700 and files use 0600. Re-enter credentials when migrating. Never copy the encryption key with dashboard state. Providers require public HTTPS endpoints without redirects.
- **External API** — The API is off by default. Once enabled, it issues scoped read-only tokens. Each token appears once and the server keeps its hash. Revoke lost tokens immediately.
- **Signed uploads** — The dashboard verifies signatures from authorized senders. Keep private keys on the sending device, outside Git and sync directories.
- **Local files** — Each account stores its ledger and dashboard state locally. Restrict access to logs, ledgers, backups and snapshots. Protect backups during transfer and at their destination.
