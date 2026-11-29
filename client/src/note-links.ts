import { markdown } from '@/markdown'

export const linkFormats = [
  { value: 'numeric', label: 'Numeric reference' },
  { value: 'inline', label: 'Inline' },
  { value: 'named', label: 'Named reference' },
] as const
export type LinkFormat = typeof linkFormats[number]['value']
export type LinkReference = { key: string; label: string; href: string }
export type LinkChoice = { format: LinkFormat; url: string; name: string } | { reference: LinkReference }

const defaultFormatKey = 'katavti.link-format'
let preferredFormat: LinkFormat = 'numeric'

export function defaultLinkFormat(): LinkFormat {
  try {
    const saved = localStorage.getItem(defaultFormatKey)
    return linkFormats.find(format => format.value === saved)?.value ?? preferredFormat
  } catch { return preferredFormat }
}

export function rememberLinkFormat(format: LinkFormat) {
  preferredFormat = format
  try { localStorage.setItem(defaultFormatKey, format) } catch { /* Keep the preference for this session. */ }
}

function referenceDefinitions(source: string) {
  // Use the same block parser as Preview, so code and invalid definitions aren't offered.
  const env: Parameters<typeof markdown.block.parse>[2] = {}
  const tokens: ReturnType<typeof markdown.parse> = []
  markdown.block.parse(source, markdown, env, tokens)
  return { references: env.references ?? {}, tokens }
}

export function noteLinkReferences(source: string): LinkReference[] {
  const { references, tokens } = referenceDefinitions(source)
  const lines = source.split('\n')
  const seen = new Set<string>()
  return tokens.flatMap(token => {
    if (token.type !== 'reference_definition' || !token.map) return []
    const key = token.meta?.label
    if (typeof key !== 'string' || !Object.hasOwn(references, key) || seen.has(key)) return []
    seen.add(key)
    // Keep the author's casing for single-line labels; the normalized key also works for multiline labels.
    const original = lines[token.map[0]].match(/\[((?:\\.|[^\\[\]])+)\]:/)?.[1]
    const label = original && markdown.utils.normalizeReference(original) === key ? original : key
    return [{ key, label, href: references[key].href }]
  })
}

function linkDestination(input: string): string | null {
  const url = input.trim()
  const scheme = url.match(/^([a-z][a-z\d+.-]*):/i)?.[1]?.toLowerCase()
  if (!url || /[\s<>\\\x00-\x1f\x7f]/.test(url) || (scheme && !['http', 'https', 'mailto', 'tel'].includes(scheme))) return null
  if (scheme === 'http' || scheme === 'https') {
    if (!/^https?:\/\/[^/]/i.test(url) || !URL.canParse(url)) return null
  }
  const normalized = markdown.normalizeLink(url)
  if (!markdown.validateLink(normalized)) return null
  const escaped = normalized.replace(/&/g, '&amp;')
  return /[()]/.test(escaped) ? `<${escaped}>` : escaped
}

export function noteLinkChange(source: string, from: number, to: number, references: LinkReference[], choice: LinkChoice) {
  const text = source.slice(from, to)
  if (!text.trim() || /\n[^\S\n]*\n/.test(text)) return { error: 'Select link text within one paragraph.' }
  // Escape literal brackets without double-escaping Markdown already in the selection.
  const label = text.replace(/\\[^\n]|[\[\]\\]/g, char => char.length > 1 ? char : `\\${char}`)
  const changes = [{ from, to, insert: '' }]
  const replace = (target: string) => { changes[0].insert = `[${label}]${target}` }
  if ('reference' in choice) {
    replace(`[${choice.reference.label}]`)
  } else {
    const destination = linkDestination(choice.url)
    if (!destination) return { error: 'Enter a valid web, email, phone, or relative URL.' }
    if (choice.format === 'inline') {
      replace(`(${destination})`)
    } else {
      const taken = new Set(references.map(reference => reference.key))
      let name = choice.name.trim().replace(/\s+/g, ' ')
      if (choice.format === 'numeric') {
        let number = 1
        while (taken.has(String(number))) number++
        name = String(number)
      } else {
        if (!name || name.length > 999 || /[\[\]\\\x00-\x1f\x7f]/.test(name)) return { error: 'Enter a reference name without brackets or backslashes (up to 999 characters).' }
        if (taken.has(markdown.utils.normalizeReference(name))) return { error: 'That reference name is already in use. Choose another name or reuse the existing link.' }
      }
      replace(`[${name}]`)
      const updated = source.slice(0, from) + changes[0].insert + source.slice(to)
      const separator = /\n[^\S\n]*\n$/.test(updated) ? '' : /\n[^\S\n]*$/.test(updated) ? '\n' : '\n\n'
      const insert = `${separator}[${name}]: ${destination}\n`
      const key = markdown.utils.normalizeReference(name)
      if (!Object.hasOwn(referenceDefinitions(updated + insert).references, key)) {
        return { error: 'The end of the note can’t hold a reference. Close any open code fence or use Inline.' }
      }
      changes.push({ from: source.length, to: source.length, insert })
    }
  }
  return { changes, cursor: from + changes[0].insert.length }
}
