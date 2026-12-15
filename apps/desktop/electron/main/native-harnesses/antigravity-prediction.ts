import { predictionText } from './prompt-prediction'

const marker = '<!--apex-next:'
export const predictionInstruction = [
  'After your final answer, if a likely next user message is clear, append one separate final line in this exact format:',
  marker + ' the predicted user message -->',
  'Replace the placeholder with at most 20 plain words in the user’s language and style. No commands, mentions or tools.',
  'Omit the line when unsure. Never include it in intermediate updates or structured output.',
].join('\n')

// ACP can split the final comment anywhere. Stream the answer immediately, retaining
// only a possible marker prefix or the short trailing comment.
export class AntigravityPrediction {
  private tail = ''

  push(chunk: string): string {
    const text = this.tail + chunk
    this.tail = ''
    const start = text.indexOf(marker)
    if (start >= 0) {
      const end = text.indexOf('-->', start + marker.length)
      const rest = end < 0 ? text.indexOf('\n', start) : end + 3
      if (rest >= 0 && text.slice(rest).trim()) {
        return text.slice(0, start) + text.slice(rest)
      }
      this.tail = text.slice(start, start + 256)
      return text.slice(0, start)
    }
    const partial = text.lastIndexOf('<')
    if (partial < 0 || !marker.startsWith(text.slice(partial))) return text
    this.tail = text.slice(partial)
    return text.slice(0, partial)
  }

  finish() {
    if (!this.tail.startsWith(marker)) return { remaining: this.tail }
    const line = this.tail.trimEnd()
    const suggestion = line.endsWith('-->') ? predictionText(line.slice(marker.length, -3)) : undefined
    return { remaining: '', suggestion }
  }
}
