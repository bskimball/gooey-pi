---
name: show-me
description: Help the user understand the current topic visually with concise diagrams, code-shape sketches, and focused HTML artifacts.
license: MIT
disable-model-invocation: true
---

Help the user understand the current topic of conversation visually. Skip the preamble and keep prose brief. Pick the smallest view that makes the key point clear.

- Show logic or an algorithm as pseudocode:

```text
on(save)
  if content is unchanged
    return cached result
  write new content
  return fresh result
```

- Show runtime control flow as a call tree:

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

- Show UI structure as a component tree, including state and module boundaries that matter:

```tsx
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

- Show file responsibility or a broad refactor as a shallow file tree:

```text
src/
├── commands/       # parses user actions
├── sessions/       # owns session state
└── transport/      # sends API requests
```

- Show component interaction, control flow, or data flow with Mermaid (Apex renders Mermaid natively inline in chat):

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Daemon
    User->>UI: choose command
    UI->>Daemon: send expanded prompt
    Daemon-->>UI: stream result
```

- Use `diff` when the point is what changes and the surrounding shape already exists. Match the diff shape to the topic.

For a component change:

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

For a file-layout change:

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

For a call-tree or call-stack change:

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

For a state or control-flow change:

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

- Show the whole block when most of it is new, when omitted context would hide ownership or order, or when the user needs a copyable target shape:

```ts
function expandSkill(command: string): string {
  const skillName = command.slice(1)
  return `use the ${skillName} skill`
}
```

- Show local workspace images and videos directly in chat with `![alt](relative/path.png)`, `![demo](tmp/demo.mp4)` or `![demo](tmp/demo.webm)`. Adjacent standalone media automatically form a carousel.
- Use an `apex-ui` JSON fence for themed cards. Choose `callout`, `metrics`, `comparison`, `steps`, `checklist` or `kv`.

```apex-ui
{"type":"metrics","items":[{"label":"Tests passed","value":"42"}]}
```

- For a custom interactive explanation, use an `html` fence with a self-contained document under 100,000 characters. Use inline CSS and JavaScript, keyboard-accessible controls and no network, storage or local files. Call `parent.postMessage({ type: 'apex:feedback', text }, '*')` to draft up to 4,000 characters for the user to review and send.
- For a live project component, serve the real code on a local dev server. Verify the loopback URL, keep the server running and use its actual address in an `apex-preview` JSON fence. The user clicks **Load preview**.

```apex-preview
{"title":"Component preview","url":"http://127.0.0.1:5173/preview"}
```

- For a larger design or a persistent visual artifact, write one focused HTML file — a diagram, an infographic, or a short slide deck, whichever fits the point. Match the product's colors, type, spacing, and components; use real labels and data; support desktop and mobile.
  - Inside Apex, follow the `design-tab` skill: write self-contained offline HTML (with `<meta name="apex-artboard" content="WxH" data-label="Label">`, `:root` design tokens, complete static first-paint markup, and no external CDN URLs/fetch/storage) plus any relative assets inside `.apex/designs/show-me-{description}/`, open it with workspace-relative filenames via `apex_design_open`, check `open`/`status` render diagnostics, and visually verify `apex_design_export` (`format: "png"`, `scale: 1`) before presenting. Remind the user to switch to **Preview** mode (`R`) if the artboard has interactive controls.
  - Outside Apex (or if the Design tab is unavailable), open the HTML file with the OS opener (`open` on macOS, `Start-Process` on Windows, `xdg-open` on Linux).

### Guidance

Place each visual next to the short text it supports. Keep only the calls, files, props, states, and boundaries needed to answer the user's current question or the options to resolve the current discussion point.

You may use one of these, you may use several, it is unlikely you will use all of them. Use your judgement and don't overwhelm the user.
