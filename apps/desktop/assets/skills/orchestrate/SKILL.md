---
name: orchestrate
description: Coordinate multi-model delegation, parallel sub-agent fan-out, isolated git worktrees, and role-based model routing using apex_orchestrator_capabilities, apex_delegate_task, and apex_task_wait.
---

# Orchestrate

Use this skill when work benefits from delegating to another model, running independent tasks in parallel, isolating risky edits in a git worktree, or dispatching an independent cross-model review. Ordinary single-focus work does not need orchestration—work directly by default.

## Choosing the right delegation path

- **Always use Apex sub-agents (`apex_delegate_task`):** Do not use the harness's internal sub-agent tools (`spawn_agent` on Codex, `invoke_subagent` / `define_subagent` / `start_subagent` on Antigravity), even for same-model shared-workspace delegation, so every sub-agent is tracked, steerable, and cancellable in Apex.
- Call `apex_orchestrator_capabilities` once per thread to inspect live providers, exact model keys, and supported thinking levels, then delegate with `apex_delegate_task`.
- Never guess model keys and never silently substitute an unavailable model—report unavailable models clearly to the user.

## Default role-to-model routing

User overrides always win. Before delegating, verify that the chosen key and `thinking` level are present in `apex_orchestrator_capabilities`:

- **Architecture / lead / performance / new UI & design:** Neon (`antigravity/gemini-4-neon`, `thinking: "high"` for new UI/design or complex architecture; `"medium"` for routine lead work or implementing existing UI)
- **Versatile implementation / fixes / existing UI:** Astra (`codex/gpt-6.3-astra`, `thinking: "medium"`; escalate to `"high"` or `"xhigh"` for new UI/design or hard multi-file debugging)
- **Adversarial code review (Oracle):** Always use an adversarial cross-model reviewer from the opposite model family to the implementer — Neon (`antigravity/gemini-4-neon`, `thinking: "high"`) when Astra or Claude implemented, or Astra (`codex/gpt-6.3-astra`, `thinking: "xhigh"`) when Neon implemented
- **Deep-context advisor (thorough, slower):** Carbon (`antigravity/gemini-4-carbon`, `thinking: "medium"`, or `"high"` for deep investigations)
- **Fast lookups / file scans / scouting:** Helium (`antigravity/gemini-helium`, `thinking: "low"`)
- **Computer use:** Sol (`codex/gpt-6.2-sol`, `thinking: "medium"`) or Terra (`codex/gpt-6.1-terra`, `thinking: "low"`)

### Thinking effort guidelines

Match `thinking` to task difficulty instead of defaulting every sub-agent to `"high"`:

- **`"low"`:** Fast lookups, file scans, and scouting.
- **`"medium"` (default):** Routine implementation, bug fixes, tests, refactors, and implementing existing UI from established designs or patterns.
- **`"high"` / `"xhigh"`:** New UI/visual design and artboards, complex architecture or hard multi-file debugging, and adversarial Oracle reviews (`"high"` on Neon, `"xhigh"` on Astra).

If a default model is not available in the live catalog, either pick a live alternative (including enabled `claude/...` models when live) when the user only requested a role/outcome, or report the unavailability when the user explicitly asked for that model.

## Parallel fan-out and workspace isolation

- Never run two concurrent writers against the same working tree.
  - Use `isolation: "worktree"` for parallel or exploratory implementation slices. Detached worktrees preserve any commits or uncommitted edits after completion, so inspect and cherry-pick or apply kept changes back into the main working tree before finishing.
  - Use `isolation: "shared"` for read-only scouts, researchers, and reviewers.
- For parallel tasks, launch each with `wait: false`, then join with `apex_task_wait({ taskIds: [...] })`.
- Never poll with `sleep` or `apex_task_status` in a loop.
- Cancel unneeded or superseded tasks with `apex_task_cancel`.

## Writing effective briefs

Delegated sub-agents start cold without the parent conversation history. Every delegated brief should specify:

1. **Goal and scope:** What to investigate, implement, or review—and what is out of scope.
2. **Concrete starting points:** Exact file paths, symbols, diffs, or reproduction commands already known.
3. **Edit permissions:** Explicitly state whether the sub-agent is read-only or owns edits to a bounded set of files.
4. **Verification and output:** What evidence to return and any required output format.
5. **Tool boundaries:** Delegated sub-agents can use `apex_browser_*` (including while the Browser pane is hidden; opening a tab also reveals the Browser pane automatically), `apex_git_*`, `apex_editor_*`, read-only MCP Hub tools, and write HTML artboards into `.apex/designs/<slug>/`, but they do **not** have `apex_design_open` or nested `apex_delegate_task`. Keep opening Design tabs and further fan-out in the parent session.

## Independent adversarial review wave (Oracle)

For substantial completed work, trust-boundary changes (auth, permissions, IPC/preload, custom schemes, public APIs), or difficult bugs:

1. Delegate an adversarial cross-model review with a concise, Title-Cased, task-specific `role` containing "Review" or "Audit" (for example, `"Auth Diff Review"`, `"IPC Security Audit"`, or `"Code Review"`, so Apex's UI reflects the task and the Inspector Readiness panel tracks the verdict) using the opposite model family from the implementer: Neon (`antigravity/gemini-4-neon`, `thinking: "high"`) for Astra-authored code, or Astra (`codex/gpt-6.3-astra`, `thinking: "xhigh"`) for Neon-authored code (verified against live levels). Avoid repeatedly re-running the same reviewer when a different cross-model reviewer is the better adversarial match.
2. Provide the changed-file list, diff summary, and verification evidence you already ran.
3. Tell the reviewer to follow the bundled `oracle` skill (when enabled, its `SKILL.md` path is already indexed in the sub-agent's system prompt, so you do not need to paste the rubric) and return a strict plain-text `Verdict: PASS`, `Verdict: BLOCK`, or `Verdict: ADVISORY`.

## Execution discipline

- Drive delegated work to resolution: inspect stalled or failed sub-agents, recover or re-scope them, and integrate worktree changes cleanly.
- Verify UI and editor fixes in a live browser or preview when feasible; use Design tab artboards for visual redesign options.
- Lead with the outcome. Keep routine updates in plain text. When a visual helps, prefer one compact ` ```apex-ui ` card for key numbers or choices. Skip repeated details and delegation recaps. Use ` ```mermaid ` only when the workflow itself needs explaining.
