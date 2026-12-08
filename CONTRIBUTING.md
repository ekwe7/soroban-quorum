# Contributing to Soroban Quorum

Thank you for your interest in contributing to Soroban Quorum! This guide covers how to report issues, set up your local environment, and submit pull requests.

## Code of Conduct

Be respectful, inclusive, and collaborative in all issues, pull requests, and discussions.

## How to Contribute

### Reporting Bugs

- Use the **Bug Report** issue template (`.github/ISSUE_TEMPLATE/bug_report.md`).
- Include reproduction steps, expected vs. actual behavior, and environment details (OS, Node.js version, pnpm version, and component: server, client, or infrastructure).

### Feature Requests

- Use the **Feature Request** issue template (`.github/ISSUE_TEMPLATE/feature_request.md`).
- Describe the use case, proposed solution, and alternatives considered.

### Security Issues

- **Do NOT open a public GitHub issue** for security vulnerabilities.
- Follow the private reporting instructions in [SECURITY.md](./SECURITY.md).

## Development Setup

### Prerequisites

- **Node.js** `>= 22.12.0`
- **pnpm** `>= 9.0.0`
- **Docker & Docker Compose** (PostgreSQL 16)

### Local Setup

```bash
# 1. Start PostgreSQL 16 (host port 5437 -> container 5432)
docker compose -f infrastructure/docker-compose.yml up -d postgres --wait

# 2. Backend setup
cd soroban-quorum-server
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm build

# 3. Frontend setup
cd ../soroban-quorum-client
cp .env.example .env
pnpm install
pnpm build
```

## Verification Standards

Before opening a pull request, run the checks for each area you modified:

- **Backend (`soroban-quorum-server/`):**
  ```bash
  pnpm typecheck && pnpm lint && pnpm format:check && pnpm build
  pnpm test:unit
  pnpm test:integration
  ```
- **Frontend (`soroban-quorum-client/`):**
  ```bash
  pnpm typecheck && pnpm format:check && pnpm lint && pnpm test && pnpm build
  ```
- **Documentation & Hygiene:** Ensure no `.env` files, private keys, or Stellar secret seeds (`S...`) are tracked, and verify relative Markdown links in `README.md` and `docs/`.

## Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

- `feat(server): ...`
- `fix(client): ...`
- `docs(readme): ...`
- `test(integration): ...`
- `chore: ...`

## Pull Request Process

1. Fork the repository, create a feature branch from `main`, and push your changes to your fork.
2. Fill out the pull request template (`.github/PULL_REQUEST_TEMPLATE.md`) completely.
3. Add or update unit/integration tests for behavioral changes and update relevant documentation in `docs/` if needed.
4. Ensure all CI checks (`ci.yml`: Server CI, Client CI, Docs CI) pass before requesting review.
