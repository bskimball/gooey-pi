export * from 'apex-core/specialists/status'

/** Model ids arrive as `provider/model`; tabs and sidebar rows have room for the model alone. */
export function shortModelName(model: string | undefined): string | undefined {
  const name = model?.split('/').at(-1)?.trim()
  return name || undefined
}
