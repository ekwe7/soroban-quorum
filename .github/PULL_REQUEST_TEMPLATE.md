# Pull Request

## Description

Please include a summary of the change and which issue is fixed.

Fixes #

## Type of Change

- [ ] Bug fix (non-breaking change which fixes an issue)
- [ ] New feature (non-breaking change which adds functionality)
- [ ] Breaking change (fix or feature that would cause existing functionality to change)
- [ ] Documentation or repository metadata update
- [ ] Refactoring (no functional changes)
- [ ] Test addition or modification
- [ ] CI/CD or infrastructure change

## Verification Checklist

- [ ] Server checks pass (`pnpm typecheck && pnpm lint && pnpm format:check && pnpm test:unit && pnpm build`) if `soroban-quorum-server/` was modified
- [ ] Client checks pass (`pnpm typecheck && pnpm format:check && pnpm lint && pnpm test && pnpm build`) if `soroban-quorum-client/` was modified
- [ ] Documentation links and formatting verified if `README.md` or `docs/` were modified
- [ ] I have read [CONTRIBUTING.md](../CONTRIBUTING.md)

## Security Considerations

- [ ] No `.env` files, private keys, or Stellar secret seeds (`S...`) are included
- [ ] Zero-custody invariants and authorization checks remain intact
