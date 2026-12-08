# Security Policy

## Reporting a Vulnerability

**Please do NOT open public GitHub issues for security vulnerabilities.**

To report a security vulnerability privately:

- Use the repository's **Security** tab on GitHub (Private Vulnerability Reporting / Security Advisories).

Please include:
- A clear description of the vulnerability and affected component (`soroban-quorum-server`, `soroban-quorum-client`, `infrastructure`, or `docs`).
- Steps to reproduce or a minimal proof of concept.
- Potential impact (for example, authorization bypass, key exposure, or signature verification flaw).
- A suggested fix, if available.

## Security Practices

- Soroban Quorum is designed as a **zero-custody** coordination platform: no Stellar secret seeds (`S...`), mnemonics, or private WebAuthn credentials are stored in PostgreSQL.
- Never commit `.env` files, private keys (`*.pem`, `*.key`, `*.p12`), or Stellar secret seeds (`S...`). Automated CI checks (`docs-ci.yml`) reject tracked secret files and hardcoded secret seeds.
- See [SECURITY_MODEL.md](./docs/SECURITY_MODEL.md) and [THREAT_MODEL.md](./docs/THREAT_MODEL.md) for the full threat model and security architecture.

## Disclosure Policy

- We follow coordinated disclosure and aim to acknowledge reports promptly, validate the issue, and release a fix before public disclosure.
