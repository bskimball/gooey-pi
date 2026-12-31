---
name: design-tab
description: Author and verify HTML artboards for the Apex Design tab offline sandbox without rendering errors.
license: MIT
---

Follow this checklist whenever creating, updating, or verifying artboards in the Apex Design tab (`.apex/designs/<slug>/`).

## Choosing a design surface

- For the running Apex UI, use **+ → Capture Apex window** or `apex_design_capture` with the user's consent. It includes the full window and visible panels. Select or annotate a control on the snapshot to identify its original selector, label, and bounds. Edit the app source to change the actual UI. The snapshot is static.
- In **Annotate** (`C`), click an image to pin a point or drag a box around a region. Vision models receive numbered PNGs for images and unchanged snapshots. All models receive frame coordinates and notes.
- For freehand drawing, use **+ → New Whiteboard**. The board saves to a `.board.json` file and supports Pen, Box, Arrow, Text, and Eraser. **Send to chat** adds a PNG path and sketch summary to the draft. Agents can edit the board with `apex_design_draw`. Importing an image creates a separate frame. Freehand strokes stay on the whiteboard.

## 1. Workspace & Paths
- Write all HTML artboards and relative assets (`./styles.css`, `./app.js`, `./logo.svg`) inside `.apex/designs/<slug>/`.
- Pass **workspace-relative filenames** to `apex_design_open` and `apex_design_export` (for example `file: "01-option.html"` or `files: ["01-option.html", "02-option.html"]`), never `.apex/designs/<slug>/01-option.html`.
- Declare exact artboard dimensions and label in every HTML `<head>`:
  ```html
  <meta name="apex-artboard" content="920x752" data-label="A · Option Label" />
  ```
- Define theme variables in `:root { --bg: ...; --text: ...; }` inside `<style>` so the Tokens inspector works.

## 2. Strict Offline Sandbox Contract
Every HTML artboard renders inside `<iframe sandbox="allow-scripts">` (opaque `null` origin) under a strict offline Content-Security-Policy (`default-src 'none'`, `connect-src 'none'`, `frame-src 'none'`, `worker-src 'none'`).
- **No remote URLs:** Never load `https://`, `http://`, or `//` scripts, stylesheets, Google Fonts, Tailwind/icon CDNs, or images. Inline CSS and SVGs or place local files in the same workspace folder. Use system font stacks (`"Segoe UI Variable", "Segoe UI", system-ui, sans-serif`).
- **No network or storage APIs:** Never call `fetch()`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `new Worker()`, `localStorage`, `sessionStorage`, or `document.cookie` (they are blocked or throw `SecurityError` in an opaque sandbox).
- **Safe scripts:** Wrap inline scripts in an IIFE `(() => { ... })();`. Data blocks (`<script type="application/json">`) stay in the DOM untouched.

## 3. Complete First-Paint Markup
- **Never leave empty containers** (such as `<div id="root"></div>` or `<section class="panel"></section>`) that rely solely on JavaScript to render the initial view. Put the complete default state directly in static HTML + CSS so the artboard is immediately visible even before scripts run.
- **Guard layout measurements:** If a script measures DOM bounding boxes (e.g. SVG rails or connectors), check `el.getBoundingClientRect().height > 0` first and re-measure on `ResizeObserver` so a background/unlaid-out frame never overwrites static graphics with zero-length paths.
- **Design for Select mode first:** The Design tab opens in **Select** mode by default (clicks select elements for inspection/pinning). Ensure the resting initial view communicates the full proposal without requiring clicks. When an artboard includes interactive controls (tabs, Replay, theme toggle), tell the user to switch to **Preview** mode (`R`) to interact with them.

## 4. Mandatory Verification Before Presenting
Never rely solely on an external browser or dev server to verify a Design tab artboard. Before telling the user the design is ready:
1. Open or refresh the workspace with `apex_design_open` and inspect the returned **Frames** list (verify dimensions match your `<meta name="apex-artboard">`) and **Render diagnostics** (must have zero missing assets, blocked external resources, or warnings).
2. Export each artboard with `apex_design_export({ workspace, file, format: "png", scale: 1 })`, inspect the returned **Render diagnostics**, and visually read the exported PNG to confirm nothing is blank, clipped, misaligned, or unstyled.
3. Call `apex_design_status` after opening and confirm the live Design canvas reports zero JS errors, CSP violations, missing assets, or empty renders.
4. Fix every reported diagnostic and re-verify before presenting the workspace to the user.
