import MarkdownIt from 'markdown-it'

// Keep the browser and server label grammar in sync.
const parser = new MarkdownIt()
const labelPattern = /^([a-z0-9][a-z0-9_-]*): (\S+)\r?$/i

export function parseLabels(content: string): Array<[string, string]> {
  const lines = content.split('\n')
  return parser.parse(content, {}).flatMap(token => {
    if (token.type !== 'inline' || !token.map) return []
    return lines.slice(token.map[0], token.map[1]).flatMap(line => {
      const match = labelPattern.exec(line)
      return match ? [[match[1], match[2]]] : []
    })
  })
}

export function matchesLabel(content: string, label: string): boolean {
  const requested = parseLabels(label)
  if (requested.length !== 1) return false
  const [key, value] = requested[0].map(part => part.toLowerCase())
  return parseLabels(content).some(([k, v]) => k.toLowerCase() === key && v.toLowerCase() === value)
}
