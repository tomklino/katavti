import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdown } from '@/markdown'
import { noteLinkChange, noteLinkReferences, type LinkChoice } from '@/note-links'

function link(source: string, text: string, choice: LinkChoice) {
  const from = source.indexOf(text)
  const result = noteLinkChange(source, from, from + text.length, noteLinkReferences(source), choice)
  if ('error' in result) return result.error
  return EditorState.create({ doc: source }).update({ changes: result.changes }).newDoc.toString()
}

describe('note links', () => {
  it('offers renderer-recognized definitions only, in document order and with their original names', () => {
    const source = '[2]: https://example.com\n[here]: <https://example.org> "Title"\n[HERE]: https://duplicate.test\n\n'
      + '```md\n[1]: https://in-code.test\n```\n\n    [3]: https://also-in-code.test\n\n'
      + '> [In quote]:\n>   https://example.net\n\n[unsafe]: javascript:alert(1)\n\n[Two\n  Lines]: https://multiline.test'
    expect(noteLinkReferences(source)).toEqual([
      { label: '2', key: '2', href: 'https://example.com' },
      { label: 'here', key: 'HERE', href: 'https://example.org' },
      { label: 'In quote', key: 'IN QUOTE', href: 'https://example.net' },
      { label: 'TWO LINES', key: 'TWO LINES', href: 'https://multiline.test' },
    ])
  })

  it('fills the first numeric gap and appends a definition even when the selection ends at EOF', () => {
    const updated = link('[1]: https://one.test\n[3]: https://three.test\n\nSee details', 'details', { format: 'numeric', url: 'https://two.test', name: '' })
    expect(updated).toBe('[1]: https://one.test\n[3]: https://three.test\n\nSee [details][2]\n\n[2]: https://two.test\n')
    expect(markdown.render(updated!)).toContain('<a href="https://two.test">details</a>')
  })

  it('starts the new definition on a fresh line after trailing whitespace', () => {
    expect(link('Details\n\n    ', 'Details', { format: 'numeric', url: 'https://example.com', name: '' }))
      .toBe('[Details][1]\n\n    \n[1]: https://example.com\n')
  })

  it('inserts an inline link without changing the destination or unescaping existing Markdown', () => {
    const updated = link('See [**details**] and \\[examples\\]', '[**details**] and \\[examples\\]', {
      format: 'inline', url: 'https://example.com/a)b?q=1&copy;=2', name: '',
    })
    expect(updated).toBe('See [\\[**details**\\] and \\[examples\\]](<https://example.com/a)b?q=1&amp;copy;=2>)')
    expect(markdown.render(updated!)).toContain('<a href="https://example.com/a)b?q=1&amp;copy;=2">[<strong>details</strong>] and [examples]</a>')
  })

  it('appends a named reference and rejects collisions after label normalization', () => {
    const source = 'Useful docs\n\n[Other Docs]: https://other.test\n'
    const choice = { format: 'named', url: 'https://docs.test', name: ' My   Docs ' } as const
    expect(link(source, 'Useful docs', choice)).toBe('[Useful docs][My Docs]\n\n[Other Docs]: https://other.test\n\n[My Docs]: https://docs.test\n')
    expect(link(source, 'Useful docs', { ...choice, name: 'other   docs' })).toMatch(/already in use/)
    expect(link(source, 'Useful docs', { ...choice, name: '' })).toMatch(/reference name/)
  })

  it('reuses a definition without duplicating or modifying it', () => {
    const source = 'More info\n\n[here]: https://example.com "Existing title"'
    const [reference] = noteLinkReferences(source)
    const updated = link(source, 'More info', { reference })
    expect(updated).toBe('[More info][here]\n\n[here]: https://example.com "Existing title"')
    expect(markdown.render(updated!)).toContain('<a href="https://example.com" title="Existing title">More info</a>')
  })

  it.each(['', 'https://', 'a b', 'javascript:alert(1)', 'data:text/html,hello'])('rejects invalid or unsafe URLs: %s', url => {
    expect(link('details', 'details', { format: 'inline', url, name: '' })).toMatch(/valid .* URL/)
  })

  it('does not silently put a definition inside an unclosed code fence', () => {
    expect(link('details\n\n```md\ncode', 'details', { format: 'numeric', url: 'https://example.com', name: '' })).toMatch(/open code fence/)
  })
})
