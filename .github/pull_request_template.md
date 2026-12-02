## Summary

<!-- Briefly describe what changed and why. Link related issue(s) if applicable. -->

## Type of Change

- [ ] Feature (`feat`)
- [ ] Bug fix (`fix`)
- [ ] Documentation (`docs`)
- [ ] Refactor / Tests / Chore (`refactor`, `test`, `chore`)

## Verification Checklist

- [ ] `pnpm lint:style` passes (zero `<style>` blocks in `.vue` files; styles in `src/styles/*.scss`)
- [ ] `pnpm lint:clean` passes (pure open-source core, no out-of-tree plugin leakage)
- [ ] `pnpm typecheck` passes (Vue + Server TypeScript)
- [ ] `pnpm test` passes (new/updated tests added where applicable)
- [ ] `pnpm build` passes (BalmJS 6 web + server compilation)
- [ ] Dual-runtime safe: zero Node-only imports in Workers-shared server modules
- [ ] Bilingual (`en` / `zh-CN`) copy updated (if UI text changed)
- [ ] DB migration (`schema.sql` + `server/db/migrations/` + idempotent upgrade helper) included (if schema changed)
