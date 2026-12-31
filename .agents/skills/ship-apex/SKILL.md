---
name: ship-apex
description: Apply, preview, package, or release Apex Desktop changes using the fast self-hosting loop instead of unnecessary full multi-target installer builds.
---

# Ship Apex

Default to daily iteration in `pi-desktop`. **No version bump or installer** for routine changes.

## Apply to the live checkout

1. Run targeted Vitest tests with `npm test -- <test-file>`, then `npm run typecheck` and `npm run check`.
2. Check `apex_self_status` against the intended checkout. Start `npm run apex:live` from that checkout if needed. Choose the action covering the deepest changed layer.

| Changed files | Action | Expected effect |
| --- | --- | --- |
| Bundled skills (`apps/desktop/assets/skills/**`) only | `apex_self_reload_skills` | ~0s, no build |
| Renderer UI in `apps/desktop/src/**` or `packages/ui/**` | `apex_self_apply` | ~3s renderer reload; active agent runtimes stay alive while open in-app terminals reset cleanly |
| Main, core, extensions or pets (`apps/desktop/electron/**`, `packages/core/**`, `apps/desktop/assets/{extensions,pets}/**`) | `apex_self_apply({ allowRestart: true })` | Typecheck, supervisor-owned bundle, and supervised restart with automatic rollback to the previous proven-healthy build on startup failure |

3. Check `apex_self_status` again and exercise the changed behavior. When committing daily work, commit small, focused changes directly to `main`. Leave unrelated edits alone.

## Choose a different target only when needed

| Goal | Procedure |
| --- | --- |
| Preview a risky branch side by side | Run `npm run dev:preview` from the branch checkout. It copies sanitized projects and appearance settings (excluding schedules, watches, MCP credentials and `APEX_LIVE_*` env vars) into an isolated `tmp/dev-preview-*` profile. |
| Build a local Windows installer on explicit request | Run `npm run package:win:fast` for NSIS only. It skips ZIP and AppX/MSIX. |
| Cut a formal release | Bump the version in both `package.json` and `package-lock.json`. Run `npm run release:verify:package` for local verification. For signed multi-target builds and auto-updater delivery, follow the authorized GitHub CI release push workflow. |
