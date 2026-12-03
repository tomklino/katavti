<template>
  <section ref="panel" class="link-picker" popover="auto" role="dialog" aria-label="Add link"
    @beforetoggle="onToggle" @focusout="onFocusOut" @keydown.esc.stop.prevent="$emit('close', true)" @click.stop>
    <header class="link-picker-heading">
      <h2>Add link</h2>
      <button type="button" aria-label="Close link picker" @click="$emit('close', true)">×</button>
    </header>
    <form @submit.prevent="submit">
      <label>Link URL
        <input v-if="reference" :value="reference.href" type="text" readonly>
        <input v-else ref="urlInput" v-model="url" type="text" inputmode="url" placeholder="https://example.com" autocomplete="off" spellcheck="false" :aria-describedby="manualPaste ? 'link-paste-hint' : undefined" @input="error = ''">
      </label>
      <p v-if="manualPaste && !reference" id="link-paste-hint" class="link-paste-hint">Paste your link with Ctrl+V (⌘V on Mac).</p>
      <label v-if="references.length">Or reuse a reference
        <select v-model="existing" @change="chooseReference">
          <option value="">Enter a new URL</option>
          <option v-for="option in references" :key="option.key" :value="option.key">[{{ option.label }}] — {{ option.href }}</option>
        </select>
      </label>
      <label>Link format
        <select v-model="format" @change="error = ''">
          <option v-if="reference" value="reuse">Use existing reference</option>
          <option v-for="option in formats" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </label>
      <label v-if="format === 'named'">Reference name
        <input v-model="name" placeholder="e.g. docs" autocomplete="off" @input="error = ''">
      </label>
      <p v-if="error" class="link-picker-error" role="alert">{{ error }}</p>
      <footer class="link-picker-actions">
        <button v-if="format !== 'reuse'" type="button" :aria-disabled="format === preferred" @click="setDefault">
          {{ format === preferred ? 'Default format' : 'Set as default' }}
        </button>
        <button type="submit">Insert link</button>
      </footer>
    </form>
  </section>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { defaultLinkFormat, linkFormats, rememberLinkFormat, type LinkChoice, type LinkFormat, type LinkReference } from '@/note-links'

type CaretRect = { left: number; top: number; bottom: number }

export default defineComponent({
  props: {
    references: { type: Array as PropType<LinkReference[]>, required: true },
    anchor: { type: Function as PropType<() => CaretRect | null>, required: true },
    insertLink: { type: Function as PropType<(choice: LinkChoice) => string | undefined>, required: true },
    clipboardText: { type: Object as PropType<Promise<string>>, required: true },
    manualPaste: Boolean,
  },
  emits: { close: (_restoreFocus: boolean) => true },
  data: () => {
    const preferred = defaultLinkFormat()
    return { formats: linkFormats, preferred, format: preferred as LinkFormat | 'reuse', url: '', existing: '', name: '', error: '', observer: null as ResizeObserver | null }
  },
  computed: {
    reference(): LinkReference | undefined { return this.references.find(reference => reference.key === this.existing) },
  },
  mounted() {
    const panel = this.$refs.panel as HTMLElement
    const input = this.$refs.urlInput as HTMLInputElement
    panel.showPopover?.()
    this.position()
    input.focus({ preventScroll: true })
    void this.clipboardText.then(text => {
      const candidate = text.trim()
      if (this.url || this.existing || !/^https?:\/\//i.test(candidate) || /[\s<>\\]/.test(candidate)) return
      try {
        const url = new URL(candidate)
        if (url.hostname) this.url = candidate
      } catch { /* Ignore clipboard text that is not a web URL. */ }
    }).catch(() => {})
    window.addEventListener('resize', this.position)
    window.addEventListener('scroll', this.position, true)
    window.visualViewport?.addEventListener('resize', this.position)
    window.visualViewport?.addEventListener('scroll', this.position)
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.position())
      this.observer.observe(panel)
    }
  },
  beforeUnmount() {
    this.observer?.disconnect()
    window.removeEventListener('resize', this.position)
    window.removeEventListener('scroll', this.position, true)
    window.visualViewport?.removeEventListener('resize', this.position)
    window.visualViewport?.removeEventListener('scroll', this.position)
  },
  methods: {
    onToggle(event: ToggleEvent) {
      if (event.newState === 'closed') this.$emit('close', false)
    },
    onFocusOut(event: FocusEvent) {
      if (event.relatedTarget instanceof Node && !(this.$refs.panel as HTMLElement).contains(event.relatedTarget)) this.$emit('close', false)
    },
    position(event?: Event) {
      const panel = this.$refs.panel as HTMLElement
      if (event?.target instanceof Node && panel.contains(event.target)) return
      const { clientWidth, clientHeight } = document.documentElement
      if (!clientWidth || !clientHeight) return
      const anchor = this.anchor()
      if (!anchor) { this.$emit('close', false); return }
      const viewport = window.visualViewport
      const left = viewport?.offsetLeft ?? 0
      const top = viewport?.offsetTop ?? 0
      const visibleWidth = viewport?.width ?? clientWidth
      const visibleHeight = viewport?.height ?? clientHeight
      const right = left + visibleWidth
      const bottom = top + visibleHeight
      const edge = 8
      const gap = 6
      panel.style.maxWidth = `${visibleWidth - 2 * edge}px`
      panel.style.maxHeight = `${visibleHeight - 2 * edge}px`
      const { width, height } = panel.getBoundingClientRect()
      const below = anchor.bottom + gap
      const above = anchor.top - gap - height
      const y = below + height <= bottom - edge || (above < top + edge && bottom - anchor.bottom >= anchor.top - top) ? below : above
      panel.style.left = `${Math.max(left + edge, Math.min(anchor.left, right - width - edge))}px`
      panel.style.top = `${Math.max(top + edge, Math.min(y, bottom - height - edge))}px`
    },
    chooseReference() {
      this.error = ''
      this.format = this.reference ? 'reuse' : this.preferred
    },
    setDefault() {
      if (this.format === 'reuse' || this.format === this.preferred) return
      rememberLinkFormat(this.format)
      this.preferred = this.format
    },
    submit() {
      const { reference, format } = this
      const choice = format === 'reuse'
        ? reference && { reference }
        : { format, url: reference?.href ?? this.url, name: this.name }
      if (!choice) return
      const error = this.insertLink(choice)
      if (error) this.error = error
    },
  },
})
</script>

<style scoped>
.link-picker {
  background: var(--surface, #fff); border: 1px solid var(--active-line, #94a3b8); border-radius: 8px;
  box-shadow: 0 8px 24px #0003; box-sizing: border-box; color: var(--text, #1e293b);
  font-size: 13px; inset: auto; margin: 0; max-height: calc(100dvh - 16px); overflow: auto;
  padding: 12px; position: fixed; width: min(20rem, calc(100vw - 16px)); z-index: 100;
}
.link-picker-heading, .link-picker-actions { display: flex; align-items: center; gap: 8px; justify-content: space-between; }
.link-picker-heading h2 { font-size: 14px; margin: 0; }
.link-picker form, .link-picker label { display: grid; gap: 5px; min-width: 0; }
.link-picker form { gap: 9px; margin-top: 8px; }
.link-picker input, .link-picker select { box-sizing: border-box; font: inherit; min-width: 0; padding: 6px; width: 100%; }
.link-picker button { cursor: pointer; font: inherit; padding: 5px 8px; }
.link-picker .link-picker-heading button { font-size: 16px; line-height: 1; padding: 4px 7px; }
.link-picker button[aria-disabled="true"] { border-color: transparent; color: var(--muted, #475569); cursor: default; }
.link-picker button[type="submit"] { background: var(--accent, #2563eb); border-color: transparent; color: var(--on-accent, #fff); margin-left: auto; }
.link-paste-hint { color: var(--muted, #475569); margin: 0; }
.link-picker-error { color: var(--text, #1e293b); border-left: 2px solid #dc2626; margin: 0; padding-left: 6px; }
</style>
