<template>
  <div class="markdown-editor">
    <div ref="host" class="markdown-editor-host" />
    <LinkPicker v-if="linkSelection" :references="linkReferences" :anchor="linkAnchor" :insert-link="insertLink" :clipboard-text="clipboardText" :manual-paste="manualPaste" @close="closeLinkPicker" />
  </div>
</template>
<script lang="ts">
import { defineComponent, markRaw } from 'vue'
import { markdown } from '@codemirror/lang-markdown'
import { Annotation, Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, drawSelection, keymap } from '@codemirror/view'
import { labelLines } from '@/labels'
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands'
import LinkPicker from '@/components/LinkPicker.vue'
import { noteLinkChange, noteLinkReferences, type LinkChoice, type LinkReference } from '@/note-links'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import type { EditorPosition } from '@/view-state'

const readonlyCompartment = new Compartment()
const externalUpdate = Annotation.define<boolean>()
const labels = ViewPlugin.fromClass(class {
  decorations
  constructor(view: EditorView) { this.decorations = this.build(view) }
  update(update: import('@codemirror/view').ViewUpdate) {
    if (update.docChanged) this.decorations = this.build(update.view)
  }
  build(view: EditorView) {
    return Decoration.set(labelLines(view.state.doc.toString()).map(({ line }) => {
      const range = view.state.doc.line(line + 1)
      return Decoration.mark({ class: 'cm-note-label' }).range(range.from, range.to)
    }))
  }
}, { decorations: plugin => plugin.decorations })

export default defineComponent({
  components: { LinkPicker },
  props: { modelValue: { type: String, required: true }, readonly: Boolean, ariaLabel: { type: String, default: 'Markdown note' } },
  emits: ['update:modelValue', 'paste-images'],
  data: () => ({
    view: undefined as ReturnType<typeof markRaw<EditorView>> | undefined,
    linkSelection: null as { anchor: number; head: number; from: number; to: number } | null,
    linkReferences: [] as LinkReference[],
    clipboardText: Promise.resolve(''),
    manualPaste: false,
  }),
  mounted() {
    this.view = markRaw(new EditorView({
      parent: this.$refs.host as HTMLElement,
      state: EditorState.create({
        doc: this.modelValue,
        extensions: [
          markdown(), labels, drawSelection(), history(), keymap.of([...defaultKeymap, ...historyKeymap]),
          Prec.highest(keymap.of([{ key: 'Mod-k', run: this.openLinkPicker }])),
          EditorView.contentAttributes.of({ 'aria-label': this.ariaLabel }),
          EditorView.domEventHandlers({
            paste: (event, view) => {
              if (view.state.readOnly) return false
              const files = Array.from(event.clipboardData?.items || [])
                .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
                .map(item => item.getAsFile()).filter((file): file is File => file !== null)
              if (!files.length) return false
              event.preventDefault()
              this.$emit('paste-images', files)
              return true
            },
          }),
          syntaxHighlighting(HighlightStyle.define([
            { tag: tags.heading, color: 'var(--syntax-heading, #0369a1)', fontWeight: '700' },
            { tag: [tags.link, tags.url], color: 'var(--syntax-link, #2563eb)', textDecoration: 'underline' },
            { tag: tags.emphasis, color: 'var(--syntax-emphasis, #7c3aed)', fontStyle: 'italic' },
            { tag: tags.strong, color: 'var(--syntax-strong, #7c2d12)', fontWeight: '700' },
            { tag: tags.monospace, color: 'var(--syntax-code, #9f1239)' },
            { tag: tags.meta, color: 'var(--muted, #64748b)' },
            { tag: tags.list, color: 'var(--accent, #047857)', fontWeight: '600' },
          ])),
          readonlyCompartment.of(EditorState.readOnly.of(this.readonly)),
          EditorView.lineWrapping,
          EditorView.updateListener.of(update => {
            const { anchor, head } = update.state.selection.main
            if (this.linkSelection && (update.docChanged || anchor !== this.linkSelection.anchor || head !== this.linkSelection.head)) this.closeLinkPicker(false)
            const external = update.transactions.some(transaction => transaction.annotation(externalUpdate))
            if (update.docChanged && !external) this.$emit('update:modelValue', update.state.doc.toString())
          }),
        ],
      }),
    }))
  },
  beforeUnmount() { this.view?.destroy() },
  methods: {
    focus() { this.view?.focus() },
    openLinkPicker(view: EditorView) {
      const selection = view.state.selection.main
      if (view.state.readOnly || selection.empty || !view.state.sliceDoc(selection.from, selection.to).trim()) return false
      // Firefox requires a browser-owned paste prompt for clipboard reads. Let the
      // user paste directly into the focused field instead of opening that menu.
      this.manualPaste = /Firefox|FxiOS/i.test(navigator.userAgent)
      this.clipboardText = Promise.resolve('')
      if (!this.manualPaste) {
        try { this.clipboardText = navigator.clipboard?.readText?.().catch(() => '') ?? Promise.resolve('') }
        catch { /* Clipboard access may be unavailable or denied. */ }
      }
      this.linkReferences = noteLinkReferences(view.state.doc.toString())
      const { anchor, head, from, to } = selection
      this.linkSelection = { anchor, head, from, to }
      return true
    },
    linkAnchor() {
      const { view, linkSelection } = this
      if (!view || !linkSelection) return null
      const rect = view.coordsAtPos(linkSelection.head, linkSelection.head === linkSelection.from ? 1 : -1)
      const editor = view.scrollDOM.getBoundingClientRect()
      return rect && rect.bottom > Math.max(editor.top, 0) && rect.top < Math.min(editor.bottom, document.documentElement.clientHeight) ? rect : null
    },
    closeLinkPicker(restoreFocus: boolean) {
      if (!this.linkSelection) return
      this.linkSelection = null
      if (restoreFocus) this.view?.focus()
    },
    insertLink(choice: LinkChoice) {
      const { view, linkSelection } = this
      if (!view || !linkSelection || view.state.readOnly) return 'The note is no longer editable.'
      const result = noteLinkChange(view.state.doc.toString(), linkSelection.from, linkSelection.to, this.linkReferences, choice)
      if ('error' in result) return result.error
      this.closeLinkPicker(true)
      view.dispatch({
        changes: result.changes,
        selection: { anchor: result.cursor },
        annotations: [Transaction.userEvent.of('input.link'), isolateHistory.of('full')],
      })
    },
    capturePosition(): EditorPosition | undefined {
      if (!this.view) return
      const { doc, selection } = this.view.state
      return { doc, selection, scroll: this.view.scrollSnapshot() }
    },
    restorePosition(position: EditorPosition) {
      // A scroll snapshot only applies to the document it was captured from.
      if (this.view?.state.doc.eq(position.doc)) {
        this.view.dispatch({ selection: position.selection, effects: position.scroll })
      }
    },
    insert(text: string) {
      if (!this.view || this.readonly) return false
      this.view.dispatch(this.view.state.replaceSelection(text))
      this.view.focus()
      return true
    },
  },
  watch: {
    modelValue(value: string) {
      if (!this.view || value === this.view.state.doc.toString()) return
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: value },
        annotations: externalUpdate.of(true),
      })
    },
    readonly(value: boolean) {
      if (value) this.closeLinkPicker(false)
      this.view?.dispatch({ effects: readonlyCompartment.reconfigure(EditorState.readOnly.of(value)) })
    },
  },
})
</script>
<style>
.markdown-editor { background: #e2e8f0; height: 100%; min-height: 12rem; overflow: hidden; }
.markdown-editor-host { height: 100%; }
.markdown-editor .cm-editor { background: #e2e8f0; color: #1e293b; height: 100%; }
.markdown-editor .cm-scroller { font: 14px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; overflow: auto; }
.markdown-editor .cm-content { caret-color: #0f766e; padding: 1rem; }
.markdown-editor .cm-note-label { background: var(--tag-bg); color: var(--tag-text); border-radius: 4px; }
.markdown-editor .cm-focused { outline: 2px solid #94a3b8; outline-offset: -2px; }
.markdown-editor .cm-gutters { background: #d8e0e7; border-right: 1px solid #cbd5e1; color: #64748b; }
</style>
