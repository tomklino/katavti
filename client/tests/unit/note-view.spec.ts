import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import NoteView from '@/views/NoteView.vue'
import MarkdownEditor from '@/components/MarkdownEditor.vue'
import { browserDay, createStore } from '@/store'
import { getViewState } from '@/view-state'

function setup(date: string, pins: Array<{ id: string; period: 'week' | 'month' | 'year' }> = []) {
  const api = {
    list: vi.fn().mockResolvedValue([]),
    read: vi.fn().mockResolvedValue({ content: '# Test note\nBody', ISODateString: `${date}T00:00:00.000Z`, tags: [] }),
    update: vi.fn().mockResolvedValue('note-1'),
    createDaily: vi.fn().mockResolvedValue([]),
    listPins: vi.fn().mockResolvedValue(pins),
    importNote: vi.fn(),
  }
  const store = createStore(api, api)
  const wrapper = mount(NoteView, { global: { plugins: [store], mocks: { $route: { params: { id: 'note-1' } } } } })
  return { wrapper, store, api }
}

describe('popped-out notes', () => {
  it('opens an unpinned past note in preview and keeps Markdown read-only', async () => {
    const { wrapper, api } = setup('2000-01-01')
    try {
      await flushPromises()
      expect(api.listPins).toHaveBeenCalledWith(browserDay())
      expect(wrapper.get('.rendered h1').text()).toBe('Test note')
      expect(wrapper.find('.markdown-editor').exists()).toBe(false)
      expect(wrapper.find('input[aria-label="Upload assets"]').exists()).toBe(false)
      await wrapper.get('.mode-button').trigger('click')
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(true)
      const view = (wrapper.getComponent(MarkdownEditor).vm as any).view
      expect(view.state.readOnly).toBe(true)
      expect(wrapper.text()).toContain('Read-only')
      expect(api.update).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it.each(['week', 'month', 'year'] as const)('opens a past note pinned for this %s in editable Markdown', async period => {
    const { wrapper } = setup('2000-01-01', [{ id: 'note-1', period }])
    try {
      await flushPromises()
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(false)
      expect(wrapper.get('.mode-button').text()).toBe('Show preview')
    } finally { wrapper.unmount() }
  })

  it('ignores previously saved daily view mode when opening a past note', async () => {
    const { wrapper, store } = setup('2000-01-01')
    try {
      getViewState(store).daily.notes.set('note-1', { raw: true, rawScroll: 0, previewScroll: 0 })
      await flushPromises()
      expect(wrapper.find('.rendered').exists()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('opens today’s unpinned note in editable Markdown', async () => {
    const { wrapper } = setup(browserDay())
    try {
      await flushPromises()
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('opens an unpinned future-dated note in read-only preview', async () => {
    const { wrapper } = setup('9999-12-31')
    try {
      await flushPromises()
      expect(wrapper.find('.rendered').exists()).toBe(true)
      await wrapper.get('.mode-button').trigger('click')
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('opens a future-dated note in editable Markdown when it is an active pin', async () => {
    const { wrapper } = setup('9999-12-31', [{ id: 'note-1', period: 'month' }])
    try {
      await flushPromises()
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('updates editability when a past note is pinned or unpinned', async () => {
    const { wrapper, store } = setup('2000-01-01', [{ id: 'note-1', period: 'week' }])
    try {
      await flushPromises()
      store.commit('removePin', 'note-1')
      await wrapper.vm.$nextTick()
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(true)
      store.commit('addPin', { id: 'note-1', period: 'month' })
      await wrapper.vm.$nextTick()
      expect(wrapper.getComponent(MarkdownEditor).props('readonly')).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('does not open an editable note if current pins cannot be loaded', async () => {
    const { wrapper, api } = setup('2000-01-01')
    api.listPins.mockRejectedValue(new Error('offline'))
    // Reload to exercise a failed pin lookup.
    try {
      await flushPromises()
      await (wrapper.vm as any).load()
      expect(wrapper.get('[role="alert"]').text()).toContain('Unable to open')
      expect(wrapper.find('.markdown-editor').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })
})
