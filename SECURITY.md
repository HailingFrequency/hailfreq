# Security Policy

## Reporting a vulnerability

If you think you've found a vulnerability in Hailfreq, **report it privately**. Keep the details out of public issues, comments and pull requests.

### How to report

Email `hailfreq@pm.me` with the subject line `[hailfreq security]`. If you have the project's PGP key, use it to encrypt the report. We also accept plain text, but ordinary email doesn't guarantee end-to-end encryption.

Use made-up names and data in examples. Even by email, leave out personal details, private messages, server addresses, invitations, passwords, tokens and recovery keys. Summarize errors instead of sending raw logs or configuration files.

### What to include

- Which component is affected and which version you used. The desktop client and server kit have separate versions. For a development build, include the public commit ID if you know it.
- The shortest steps that show the problem and what it would let someone do.
- A proof of concept or suggested fix, if you already have one.

### What to expect

- We'll acknowledge your report within 7 days. If you haven't heard back by then, please follow up.
- We'll triage the report within 14 days, confirm the severity and give you an estimate of when we can fix it.
- Before publishing the fix, we'll agree with you on a public disclosure date. The default is 90 days from acknowledgement, sooner if someone is actively exploiting the vulnerability.
- If you'd like credit, we'll include it in the release notes.

## Threat model

We assume the server operator follows the protocol. Running the server alone doesn't give the operator the keys to read end-to-end encrypted content. The [original design, section 3](docs/superpowers/specs/2026-05-26-hailfreq-design.md#3-threat-model) describes the project's privacy goals, not a guarantee against a malicious server or a compromised device.

- **Voice:** The desktop client uses SFrame keys for end-to-end encryption of net audio. The voice authorization service receives your Matrix access token to check access. Treat it as a trusted service, not just a media relay.
- **Audio bridges:** A bridge operator's client holds the keys to both nets and can relay what it hears. The client names the relayed track `(via <bridge name>)`, but listeners shouldn't rely on seeing that label. Confirm where audio is relayed before speaking.
- **Server records:** Operators can see room names, membership, connection times and IP addresses. They can disclose records they hold, including metadata and encrypted content, in response to legal process.
- **Devices:** A compromised client can expose the content and keys it can access. Anyone who receives audio can record it. Removing someone from a net can't take back audio they've already received.

In the development Lounge, look for the lock icon to identify text rooms with Matrix end-to-end encryption. The server can see operation details and crew assignments. Keep confidential conversations off the experimental ship radio. See its [trust and access limits](client/radio/matrix/README.md#trust-boundaries).

## Out of scope

This policy doesn't cover:

- Ordinary bugs with no exploit potential. Use the [public bug form](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml) and leave out personal information, contact details, raw logs and secrets.
- Unsupported platforms and clients (macOS and the web client).
- Third-party dependency issues that already have an upstream patch. Report these upstream first.
- Self-XSS or clickjacking that requires the person targeted to cooperate with the attacker.
- Test server configuration, such as TLS settings or server hardening. Report these concerns directly to the operator, not in a public issue.
- Social engineering against project maintainers.
- Denial of service through excessive resource use on a self-hosted server. The operator is responsible for setting rate limits.

## Hall of Fame

We credit researchers here for responsible disclosure. No one is listed yet.
