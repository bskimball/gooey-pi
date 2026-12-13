# AGENTS.md

## Commands

```bash
npm run dev                  # build browser-agent + launch electron-vite dev
npm run build                # build desktop app
npm run build:all            # build vscode-theme, desktop, and vscode extension
npm run typecheck            # project-wide TypeScript check
npm run check                # oxlint + oxfmt check
npm test                     # vitest unit/integration suite
npm run test:e2e:hermetic    # Playwright Electron e2e (needs built app)
npm run release:verify:package # preflight + vendor check + typecheck + check + coverage + bundle size
npm run package:win:local-qa   # local QA Windows installer (unsigned; outputs to release/win/x64/)
npm run package:mac:local-qa   # local QA macOS installer
npm run package:linux:local-qa # local QA Linux package
npm run package:win            # signed public Windows release (requires CI Authenticode env vars)
npm run package:mac            # signed public macOS release
npm run package:linux          # signed public Linux release
```

Always invoke release and packaging scripts through `npm run` rather than calling `node scripts/release/...` directly; on Windows `scripts/release/lib.mjs` relies on `npm_execpath` (set by `npm run`) to select the active npm CLI instead of falling back to Node's bundled npm.

On headless Linux, wrap GUI/e2e commands with `xvfb-run -a`. Authoritative CI/release gates live in [`docs/validation.md`](docs/validation.md).

For temporary or throw-away files use the tmp folder

## Structure

- `apps/desktop/` — Electron app
  - `electron/main/` — main-process services, IPC, Pi RPC manager, loopback brokers
  - `electron/preload/` — frozen context-isolated preload bridge
  - `src/` — React renderer (`app/`, `components/`, `hooks/`, `lib/`, `pages/`, `styles/`)
  - `assets/extensions/` — bundled Pi capability extensions
  - `browser-agent/` — Pi Durable browser sub-agent runtime
- `packages/`
  - `core/` (`apex-core`) — shared types, JSONL/session parsing, `effect/Schema` validation, collaboration/browser helpers
  - `ui/` (`apex-ui`) — shared React components, Astryx theme setup, StyleX primitives, XState questionnaire machine
  - `vscode/` & `vscode-theme/` — VS Code extension, webview, and theme
  - `browser-extension/` — browser extension integration
- `scripts/` — build, typecheck, and `scripts/release/` verification/packaging scripts
- `tests/` — Vitest (`backend/`, `frontend/`, root gate tests) and Playwright (`e2e/`)

Keep handwritten production files `<= 750` lines when practical; split by cohesive responsibility, not arbitrary wrappers.

## Astryx (`@astryxdesign/core`)

- Default to `@astryxdesign/core` primitives (or shared wrappers in `packages/ui/src/ui.tsx`) for buttons, form inputs, feedback, navigation, and overlays: `Button`, `IconButton`, `Badge`, `Banner`, `Dialog`, `DropdownMenu`, `TabList`, `SegmentedControl`, `TextInput`, `TextArea`, `NumberInput`, `DateInput`, `TimeInput`, `CheckboxInput`, `RadioList`, `Selector`, `Slider`, `EmptyState`.
- Do not introduce raw `<button>`, `<input>`, `<textarea>`, `<select>`, or `<dialog>` elements unless Astryx has no matching primitive for that native control or specialized interaction (such as `<input type="file">`, `<input type="color">`, or caret/mention-managed composer inputs).
- Theme `apex` is defined/registered in `packages/ui/src/ui.tsx` (`data-astryx-theme="apex"`).
- Import `@astryxdesign/core/astryx.css` before `apps/desktop/src/styles/astryx-tokens.css` (`layer(astryx-theme)`).

## StyleX (`@stylexjs/stylex`)

- Compiled via `stylex.vite({ runtimeInjection: false, ... })` in `electron.vite.config.ts`.
- Cascade order in `apps/desktop/src/styles.css`:
  `reset, apex-base, astryx-base, astryx-theme, apex, stylex, apex-overrides, apex-sidebar, apex-responsive`.
- Author all new component and page styles with `stylex.create(...)` (or shared `*.stylex.ts` modules) and apply them with `stylex.props(...)`.
- Do not add new legacy component stylesheets under `layer(apex)` or static inline `style={{...}}` objects. Reserve inline `style` for runtime-computed values (coordinates, zoom, measured sizes) and higher CSS layers (`apex-overrides`, `apex-sidebar`, `apex-responsive`) for contextual overrides rather than fighting StyleX specificity.

## Motion (`motion`)

- Import React components and hooks (`motion`, `AnimatePresence`, `LayoutGroup`, `useReducedMotion`) from `motion/react` (not `framer-motion` or bare `motion`).
- Animate mounting, unmounting, expanding/collapsing, and view-swapping UI elements smoothly in and out with `motion.*` + `AnimatePresence` (with `initial={false}` so initial mount does not replay) and `stylex.props(...)`, reusing shared helpers in `apps/desktop/src/components/ContentMotion.tsx` (`SurfaceSwap`, `collapseMotionProps`, `arrivalMotionProps`, `useInstantMotion`).
- Keep transitions fast, interruptible, and thoughtful: prefer compositor-friendly `opacity`/`transform` (start scale enters around `0.95`, never `0`), custom ease-out curves (`[0.23, 1, 0.32, 1]` enter, faster asymmetric `[0.2, 0, 0, 1]` exit) under `300ms` (never `ease-in` or `transition: all`), skip animation on high-frequency keyboard shortcuts (e.g. command palette) and respect reduced-motion preferences via `useInstantMotion()`.

## TanStack Query (`@tanstack/react-query`)

- Used for renderer/IPC data caching and optimistic catalog updates (`apps/desktop/src/hooks/useSidebarCatalog.ts`, `apps/desktop/src/hooks/useBootstrap.ts`).
- Set `networkMode: 'always'` for Electron IPC queries and avoid browser focus/reconnect refetching where main-process events own invalidation.

## TanStack Router (`@tanstack/react-router`)

- Use `@tanstack/react-router` for renderer routing and typed route state.
- Use `createMemoryHistory` or `createHashHistory` in Electron; pathname/search URL changes break `will-navigate` and `isTrustedRendererUrl` (`apps/desktop/electron/main/ipc.ts`).

## Effect (`effect`)

- Use `effect/Schema` for new external, IPC, network, and persisted-JSON boundary decoding instead of hand-rolled `typeof`/`require*` validation chains or unvalidated `JSON.parse` (see `packages/core/src/validation.ts` and `apps/desktop/electron/main/collaboration/handoff-ledger.ts`).
- Use `effect/Effect` with `AbortController` for cancellable async IPC pipelines (see `apps/desktop/electron/main/effective-config-ipc.ts`).
- Do not introduce Effect as a global app runtime; XState owns application lifecycle.

## XState (`xstate`, `@xstate/react`)

- v5 API: `setup`, `assign`, `fromPromise`, `initialTransition`, `transition`, `createActor`.
- Model every non-trivial lifecycle, async request/mutation flow, multi-step workflow, confirmation/modal sequence, polling/retry loop, or set of correlated status/phase/loading/error flags as an explicit XState v5 machine.
- Do not add implicit state machines built from ad-hoc `status`/`phase`/`step` unions, coordinated boolean flags (`loading`/`saving`/`error`/`busy`), or ref mutexes; keep plain `useState` for independent local values (such as a standalone search string or single disclosure toggle).
- Use pure `initialTransition` / `transition` for deterministic reducers and persisted-record transitions (e.g. `apps/desktop/src/App.tsx`, `packages/core/src/browser/extension-bridge.ts`, `packages/vscode/src/pi-rpc.ts`), `createActor` for main-process/service lifecycles, and `useMachine` / `useActorRef` / `useSelector` from `@xstate/react` for stateful UI and hooks.
