import { undo } from '@codemirror/commands'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import MarkdownEditor from '@/components/MarkdownEditor.vue'

const linkShortcut = { key: 'k', ...(/Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }) }

describe('MarkdownEditor', () => {
  it('uses CodeMirror with markdown syntax highlighting and a darker editor surface', () => {
    const wrapper = mount(MarkdownEditor, { props: { modelValue: '# Heading\n**bold** and [link](https://example.com)' } })
    expect(wrapper.find('.cm-editor').exists()).toBe(true)
    expect(wrapper.find('.cm-line').exists()).toBe(true)
    expect(wrapper.get('.cm-content').text()).toContain('Heading')
  })

  it('exposes focus for its CodeMirror editing surface', () => {
    const wrapper = mount(MarkdownEditor, { props: { modelValue: '# Focus me' } })
    const component = wrapper.vm as any
    const focus = vi.spyOn(component.view, 'focus')
    component.focus()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('does not emit an edit when modelValue is updated externally', async () => {
    const wrapper = mount(MarkdownEditor, { props: { modelValue: '' } })

    await wrapper.setProps({ modelValue: '# Loaded note' })

    expect(wrapper.get('.cm-content').text()).toContain('Loaded note')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('opens on Mod+K, inserts into the original selection, and undoes both changes together', async () => {
    const wrapper = mount(MarkdownEditor, { attachTo: document.body, props: { modelValue: 'Read this' } })
    const view = wrapper.vm.view!
    view.dispatch({ selection: { anchor: 5, head: 9 } })
    await wrapper.get('.cm-content').trigger('keydown', linkShortcut)
    const dialog = wrapper.get('[role="dialog"]')
    expect(document.activeElement).toBe(dialog.get('input').element)
    await dialog.get('input').setValue('https://example.com')
    await dialog.get('form').trigger('submit')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toEqual([['Read [this][1]\n\n[1]: https://example.com\n']])
    expect(document.activeElement).toBe(view.contentDOM)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('Read this')
    wrapper.unmount()
  })

  it('does not open without a selection or in a read-only note, and closes if the note changes', async () => {
    const wrapper = mount(MarkdownEditor, { props: { modelValue: 'Read this', readonly: true } })
    const view = wrapper.vm.view!
    const shortcut = () => wrapper.get('.cm-content').trigger('keydown', linkShortcut)
    view.dispatch({ selection: { anchor: 5, head: 9 } })
    await shortcut()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    await wrapper.setProps({ readonly: false })
    view.dispatch({ selection: { anchor: 5 } })
    await shortcut()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    view.dispatch({ selection: { anchor: 5, head: 9 } })
    await shortcut()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    await wrapper.setProps({ modelValue: 'Updated elsewhere' })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  it('suggests only a valid clipboard URL and does not overwrite typing', async () => {
    let resolve!: (text: string) => void
    const readText = vi.fn(() => new Promise<string>(done => { resolve = done }))
    vi.stubGlobal('navigator', { ...navigator, platform: navigator.platform, clipboard: { readText } })
    const wrapper = mount(MarkdownEditor, { attachTo: document.body, props: { modelValue: 'Read this' } })
    const open = async () => {
      wrapper.vm.view!.dispatch({ selection: { anchor: 5, head: 9 } })
      await wrapper.get('.cm-content').trigger('keydown', linkShortcut)
    }
    await open()
    resolve(' https://example.com/path ')
    await flushPromises()
    expect((wrapper.get('[role=dialog] input').element as HTMLInputElement).value).toBe('https://example.com/path')
    await wrapper.get('[aria-label="Close link picker"]').trigger('click')
    await open()
    await wrapper.get('[role=dialog] input').setValue('my own URL')
    resolve('https://example.org')
    await flushPromises()
    expect((wrapper.get('[role=dialog] input').element as HTMLInputElement).value).toBe('my own URL')
    await wrapper.get('[aria-label="Close link picker"]').trigger('click')
    await open()
    resolve('not a URL')
    await flushPromises()
    expect((wrapper.get('[role=dialog] input').element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('lets Firefox users paste directly without requesting clipboard access', async () => {
    const readText = vi.fn()
    vi.stubGlobal('navigator', { platform: navigator.platform, userAgent: 'Mozilla/5.0 Firefox/145.0', clipboard: { readText } })
    const wrapper = mount(MarkdownEditor, { attachTo: document.body, props: { modelValue: 'Read this' } })
    wrapper.vm.view!.dispatch({ selection: { anchor: 5, head: 9 } })
    await wrapper.get('.cm-content').trigger('keydown', linkShortcut)
    expect(readText).not.toHaveBeenCalled()
    const dialog = wrapper.get('[role=dialog]')
    expect(dialog.text()).toContain('Paste your link')
    expect(document.activeElement).toBe(dialog.get('input').element)
    await dialog.get('input').setValue('https://example.com')
    await dialog.get('form').trigger('submit')
    expect(wrapper.vm.view!.state.doc.toString()).toContain('https://example.com')
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('intercepts image paste but leaves text paste and read-only editors alone', async () => {
    const wrapper = mount(MarkdownEditor, { props: { modelValue: 'Note' } })
    const file = new File(['image'], 'screenshot.png', { type: 'image/png' })
    const paste = (items: unknown[]) => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { items, getData: () => 'plain text' } })
      wrapper.get('.cm-content').element.dispatchEvent(event)
      return event
    }
    const image = { kind: 'file', type: 'image/png', getAsFile: () => file }
    expect(paste([image]).defaultPrevented).toBe(true)
    expect(wrapper.emitted('paste-images')).toEqual([[[file]]])
    paste([{ kind: 'string', type: 'text/plain' }])
    expect(wrapper.vm.view!.state.doc.toString()).toContain('plain text')
    await wrapper.setProps({ readonly: true })
    paste([image])
    expect(wrapper.emitted('paste-images')).toHaveLength(1)
    wrapper.unmount()
  })

  it('emits edited markdown', async () => {
    const wrapper = mount(MarkdownEditor, { props: { modelValue: '# Old' } })
    const component = wrapper.vm as any
    component.view.dispatch({ changes: { from: 0, to: component.view.state.doc.length, insert: '# New' } })
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['# New'])
  })
})
