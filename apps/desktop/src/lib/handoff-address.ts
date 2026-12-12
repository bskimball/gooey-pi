export interface HandoffAddress {
  initialText: string
  initialTargetSessionId?: string
  initialSearch?: string
}

/** Explicit, leading routes open the host review. Normal @mentions and file paths stay in the chat. */
export function handoffAddress(text: string): HandoffAddress | undefined {
  const input = text.trim()
  const command = /^\/handoff(?:\s+|$)/i.exec(input)
  const body = command ? input.slice(command[0].length) : input
  const chief = /^@Chief of Staff(?:\s*[:,]\s*|\s+|$)/i.exec(body)
  if (chief) return { initialText: body.slice(chief[0].length), initialTargetSessionId: 'chief' }
  const address = /^@([^\r\n:/]{1,150}?)\s+\/\s+([^\r\n:]{1,250})(?:[:\n]\s*|$)/.exec(body)
  if (address) return { initialText: body.slice(address[0].length), initialSearch: `${address[1].trim()} ${address[2].trim()}` }
  return command ? { initialText: body } : undefined
}
