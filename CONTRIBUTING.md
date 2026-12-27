# Contributing

Contributions that keep this integration clean, minimal, and faithful to upstream `@magpie-community/opencode-workbuddy-auth` are welcome.

## Development Principles

1. **Minimal diff on `index.mjs`:** Keep upstream provider logic untouched whenever possible; isolate Turing Shield logic inside `turing-token.mjs`, `turing-worker.cjs`, and `shim/`.
2. **Never commit native binaries:** `.node` files and `shim/build/` are gitignored and enforced in CI.
3. **Never include secrets or PII:** Test fixtures must use synthetic headers/directories only.

## Local Checks

```bash
npm test
bash -n install.sh scripts/setup-shim.sh scripts/uninstall-shim.sh
node --check index.mjs opencode.mjs opencode2.mjs turing-token.mjs turing-worker.cjs shim/index.cjs
```

On macOS with domestic `WorkBuddy.app` installed, you can also run:

```bash
npm run setup-shim
npm run test:live
```
