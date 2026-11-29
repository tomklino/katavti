import MarkdownIt from 'markdown-it'
import taskLists from 'markdown-it-task-lists'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdownLanguage from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

hljs.registerLanguage('bash', bash)
hljs.registerAliases(['sh', 'shell'], { languageName: 'bash' })
hljs.registerLanguage('css', css)
hljs.registerLanguage('javascript', javascript)
hljs.registerAliases(['js', 'jsx'], { languageName: 'javascript' })
hljs.registerLanguage('json', json)
hljs.registerLanguage('markdown', markdownLanguage)
hljs.registerAliases(['md'], { languageName: 'markdown' })
hljs.registerLanguage('python', python)
hljs.registerAliases(['py'], { languageName: 'python' })
hljs.registerLanguage('typescript', typescript)
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' })
hljs.registerLanguage('xml', xml)
hljs.registerAliases(['html', 'vue'], { languageName: 'xml' })
hljs.registerLanguage('yaml', yaml)
hljs.registerAliases(['yml'], { languageName: 'yaml' })

export const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
  highlight(code, language) {
    const normalized = language.trim().toLowerCase()
    if (!normalized || !hljs.getLanguage(normalized)) return ''
    return hljs.highlight(code, { language: normalized, ignoreIllegals: true }).value
  },
}).use(taskLists, { enabled: false, label: true })

// A label is a block of its own, even when adjacent to another label or paragraph.
markdown.block.ruler.before('paragraph', 'note_label', (state, startLine, _endLine, silent) => {
  const line = state.src.slice(state.bMarks[startLine], state.eMarks[startLine])
  if (!/^([a-z0-9][a-z0-9_-]*): (\S+)\r?$/i.test(line)) return false
  if (silent) return true
  const token = state.push('note_label', '', 0)
  token.content = line
  token.map = [startLine, startLine + 1]
  state.line = startLine + 1
  return true
}, { alt: ['paragraph'] })
markdown.renderer.rules.note_label = (tokens, index) => `<div class="markdown-label">${markdown.utils.escapeHtml(tokens[index].content)}</div>\n`

for (const type of ['fence', 'code_block'] as const) {
  const render = markdown.renderer.rules[type]!
  markdown.renderer.rules[type] = (tokens, index, options, env, renderer) =>
    `<div class="code-snippet"><button type="button" class="copy-code" aria-label="Copy code" title="Copy code"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button>${render(tokens, index, options, env, renderer)}</div>`
}
