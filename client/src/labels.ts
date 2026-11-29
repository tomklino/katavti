import MarkdownIt from 'markdown-it'

const parser = new MarkdownIt()
const labelPattern = /^([a-z0-9][a-z0-9_-]*): (\S+)\r?$/i

// Only ordinary paragraph lines can be labels; fenced and indented code are excluded.
export function labelLines(content: string): Array<{ line: number; key: string; value: string }> {
  const lines = content.split('\n')
  return parser.parse(content, {}).flatMap(token => {
    if (token.type !== 'inline' || !token.map) return []
    const [start, end] = token.map
    return lines.slice(start, end).flatMap((line, index) => {
      const match = labelPattern.exec(line)
      return match ? [{ line: start + index, key: match[1], value: match[2] }] : []
    })
  })
}

export function parseLabels(content: string): Array<[string, string]> {
  return labelLines(content).map(({ key, value }) => [key, value])
}

export function matchesLabel(content: string, label: string): boolean {
  const requested = parseLabels(label)
  if (requested.length !== 1) return false
  const [key, value] = requested[0].map(part => part.toLowerCase())
  return parseLabels(content).some(([k, v]) => k.toLowerCase() === key && v.toLowerCase() === value)
}
