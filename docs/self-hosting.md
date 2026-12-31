# Self-hosting Apex Desktop

From the root of your `pi-desktop` checkout, run `npm run apex:live`. Work in the Apex instance launched by the supervisor. You can apply changes from that checkout without bumping the version, building an installer or reinstalling the app.

## Apply a change

Check the **Harness Status** chip in the top bar before and after applying changes. An agent can check the same live state with `apex_self_status`. Run targeted tests, `npm run typecheck` and `npm run check` before applying.

Skills bypass the build. Code changes use one of two paths depending on whether the main process must restart.

| Change | Agent action | What to expect |
| --- | --- | --- |
| Bundled skills (`apps/desktop/assets/skills/**`) only | `apex_self_reload_skills` | ~0s, no build (hot-reloads skills and refreshes the Skills catalog) |
| Renderer (`apps/desktop/src/**`, `packages/ui/**`) | `apex_self_apply` | ~3s UI reload. Active agent runtimes stay alive; open in-app terminal drawers reset cleanly. |
| Main, core, extensions or pets (`apps/desktop/electron/**`, `packages/core/**`, `apps/desktop/assets/{extensions,pets}/**`) | `apex_self_apply({ allowRestart: true })` | ~6s supervised restart after typecheck and supervisor-owned bundling (prompts for confirmation when active work, including a running agent turn, is in progress). |

If changes span both code paths, use the restart path. Before building a candidate, the supervisor preserves the previous healthy bundle in `tmp/live-supervisor/last-good-out/`. If the candidate fails to build or crashes during startup, the supervisor automatically restores `last-good-out/`. Check `tmp/live-supervisor/supervisor.log` for the failure before retrying. Confirm the changed behavior in the running app.

## Preview or install

- **Risky branch** — Run `npm run dev:preview` in the branch checkout to open a second instance alongside your live one. It copies sanitized projects and appearance settings (stripping schedules, watches, MCP hub config, credentials and `APEX_LIVE_*` variables) into an isolated `tmp/dev-preview-*` profile.
- **Windows installer** — Run `npm run package:win:fast` when you need to test installation. It builds only NSIS and skips ZIP and AppX/MSIX.

## Review recurring friction

Run `$harness-doctor` in the `pi-desktop` project for a read-only review of the past seven days. It ranks recurring problems using sessions, run receipts and logs. Pick a finding, apply a small fix and repeat the failing action. Compare incident counts in the next review.

For weekly or nightly runs, use the [Scheduled Harness Doctor recipe](../apps/desktop/assets/skills/harness-doctor/SKILL.md#scheduled-harness-doctor) in Apex's Scheduled Tasks view.
