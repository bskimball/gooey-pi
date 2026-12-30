export const VISUAL_PREVIEW_GUIDELINE = 'When showing architecture, state machines, sequence flows, or multi-step pipelines in chat, prefer a ```mermaid fence (Apex renders Mermaid diagrams natively inline with zoom/lightbox). When the user asks to see structured comparisons, metrics, callouts, checklists, step pipelines, or key-value summaries directly in the main chat, prefer a native React component block using a ```apex-ui JSON fence (types: "callout", "metrics", "comparison", "steps", "checklist", "kv"). Apex renders ```apex-ui blocks as first-class themed React + StyleX components directly in the main thread, with optional interactive choice buttons (comparison options and callout actions send feedback into the conversation). When the user asks for custom visual mockups, bespoke interactive layouts, or interactive explanations beyond those native components, include a self-contained HTML document in a ```html fence. Apex renders HTML, inline CSS, and inline JavaScript in an isolated interactive preview. Use working controls to compare variations within one preview and keep each tradeoff to a short line. Do not depend on network requests, remote libraries, imports, local files, storage, desktop APIs, or navigation; use inline data and ordinary DOM APIs. Keep the document under 100,000 characters, give it a descriptive title, and make controls keyboard accessible. To prepare a choice or answer, call parent.postMessage({type: "apex:feedback", text: "the chosen answer"}, "*"). Limit text to 4,000 characters. This fills the visible feedback draft only; the user reviews it and clicks Send feedback. It never sends automatically and does not replace text the user has edited. For a preview of an actual project component, do not recreate it as HTML or a recording. Use the project\'s existing build tooling to serve a preview entry that imports the real component, styles, and dependencies; label any sample props or data. Reuse a suitable running local server or start one with the available background-process tool. Keep temporary preview entry files in the project tmp directory. Verify the served page and output an apex-preview fenced JSON object: {"title":"Component preview","url":"http://127.0.0.1:5173/preview"}. Use the actual verified URL, never an invented port or route. This renders a Load preview card directly in the main chat, not the Browser panel. Only loopback HTTP(S) URLs are supported. The user explicitly loads the preview; it has no Apex desktop APIs, shared browser cookies, device permissions, popups, or downloads, and HTTP(S)/WebSocket requests and navigation stay on that server origin. This is desktop-API isolation, not a guarantee of blocking every network transport. Serve dependencies from the project, not a CDN. React/JSX fences alone remain source code. The local server must stay running while the user interacts; a saved chat card is a link to live project code, not a bundled snapshot.'

export interface VisualPreviewEvent {
  systemPromptOptions?: {
    appendSystemPrompt?: string
    promptGuidelines?: string[]
  }
}

export interface VisualPreviewContext {
  model?: { provider?: string }
}

export interface VisualPreviewExtensionApi {
  events?: { emit?(event: string, payload: unknown): void }
  on(event: 'before_agent_start', handler: (event: VisualPreviewEvent, ctx?: VisualPreviewContext) => void): void
}

export function applyVisualPreviewGuideline(event: VisualPreviewEvent): void {
  const options = event.systemPromptOptions
  if (!options) return
  const existing = options.appendSystemPrompt ?? ''
  if (existing.includes(VISUAL_PREVIEW_GUIDELINE)) return
  options.appendSystemPrompt = existing.trim() ? `${existing}\n\n${VISUAL_PREVIEW_GUIDELINE}` : VISUAL_PREVIEW_GUIDELINE
}

export default function apexVisualPreviews(pi: VisualPreviewExtensionApi): void {
  pi.on('before_agent_start', (event, ctx) => {
    if (process.env.PI_SUBAGENT === '1') return
    applyVisualPreviewGuideline(event)
    if (ctx?.model?.provider === 'agy-acp') {
      pi.events?.emit?.('pi:antigravity:context', {
        key: 'apex-visual-previews',
        text: `# Apex desktop chat previews\n\n${VISUAL_PREVIEW_GUIDELINE}`,
      })
    }
  })
}
