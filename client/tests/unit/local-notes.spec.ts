import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backUpLocalNotes, createLocalNotesApi, createSyncedNotesApi } from '@/api/local-notes'
import welcomeNote from '@/welcome-note.md?raw'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return { length: 0, clear: () => values.clear(), getItem: key => values.get(key) ?? null, key: () => null, removeItem: key => { values.delete(key) }, setItem: (key, value) => { values.set(key, value) } }
}

describe('local notes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-28T12:00:00.000Z'))
  })

  afterEach(() => vi.useRealTimers())

  it('seeds only the first note on the first visit and preserves edits on later visits', async () => {
    const storage = memoryStorage()
    const api = createLocalNotesApi(storage)
    const ids = await api.createDaily(4, '2026-09-26')

    expect((await api.read(ids[0])).content).toBe(welcomeNote)
    expect((await api.read(ids[1])).content).toBe('')
    await api.update(ids[0], '')

    const returning = createLocalNotesApi(storage)
    expect((await returning.read((await returning.createDaily(4, '2026-09-26'))[0])).content).toBe('')
    expect((await returning.read((await returning.createDaily(4, '2026-09-27'))[0])).content).toBe('')
  })

  it('does not seed an existing empty workspace, and waits for a note slot', async () => {
    const existing = memoryStorage()
    existing.setItem('katavti.notes.v1', '{}')
    const returning = createLocalNotesApi(existing)
    expect((await returning.read((await returning.createDaily(1, '2026-09-26'))[0])).content).toBe('')

    const fresh = createLocalNotesApi(memoryStorage())
    expect(await fresh.createDaily(0, '2026-09-26')).toEqual([])
    expect((await fresh.read((await fresh.createDaily(1, '2026-09-26'))[0])).content).toBe(welcomeNote)
  })

  it('creates and saves date-structured notes in browser storage', async () => {
    const api = createLocalNotesApi(memoryStorage())
    const [id] = await api.createDaily(1, '2026-09-26')
    await api.update(id, '# Local note')
    expect(decodeURIComponent(id)).toBe('2026/september.d/workspaces-2026-09-26/workspace-1.md')
    expect((await api.read(id)).content).toBe('# Local note')
    expect(await api.list({ days: 5 })).toContain(id)
  })

  it('parses and searches exact key/value labels locally', async () => {
    const api = createLocalNotesApi(memoryStorage())
    const [id] = await api.createDaily(1, '2026-09-01')
    await api.update(id, 'tag: issue\nNumber: 123\n2p: Tom\nsomething else: base\n#Title: something')
    expect((await api.read(id)).tags).toEqual([['tag', 'issue'], ['Number', '123'], ['2p', 'Tom']])
    expect(await api.list({ label: 'TAG: ISSUE' })).toEqual([id])
    expect(await api.list({ label: '2P: tom' })).toEqual([id])
    expect(await api.list({ label: 'other: issue' })).toEqual([])
  })

  it('switches one local pin between periods and removes it on unpin', async () => {
    const storage = memoryStorage()
    const api = createLocalNotesApi(storage)
    const [id] = await api.createDaily(1, '2026-09-26')
    await api.pinNote!(id, { period: 'week', date: '2026-09-28', weekStart: 'monday' })
    await api.pinNote!(id, { period: 'year', date: '2026-09-28' })
    expect(await api.listPins!('2026-09-28')).toEqual([{ id, period: 'year' }])
    expect(await createLocalNotesApi(storage).listPins!('2026-10-01')).toEqual([{ id, period: 'year' }])
    await api.unpinNote!(id, '2026-09-28')
    expect(await createLocalNotesApi(storage).listPins!('2026-09-28')).toEqual([])
  })

  it('keeps additional notes visible when the daily view reloads its initial count', async () => {
    const api = createLocalNotesApi(memoryStorage())
    const firstLoad = await api.createDaily(5, '2026-09-26')
    await api.update(firstLoad[4], '# Fifth note')

    const reloaded = await api.createDaily(4, '2026-09-26')

    expect(reloaded).toHaveLength(5)
    expect((await api.read(reloaded[4])).content).toBe('# Fifth note')
  })

  it('backs up notes written before login without removing them locally', async () => {
    const storage = memoryStorage()
    const local = createLocalNotesApi(storage)
    const first = encodeURIComponent('2026/september.d/workspaces-2026-09-26/workspace-1.md')
    const second = encodeURIComponent('2026/september.d/workspaces-2026-09-26/workspace-2.md')
    await local.update(first, '# Before login one')
    await local.update(second, '# Before login two')
    const imports: unknown[][] = []
    const remote = {
      list: async () => [], read: async () => { throw new Error('missing') },
      update: vi.fn(), createDaily: async () => [],
      importNote: async (id: string, content: string) => {
        imports.push([id, content])
        return { id: `${id}-imported`, note: { content, ISODateString: '', tags: [], revision: 'imported' } }
      },
    }

    expect(await backUpLocalNotes(remote, storage)).toBe(2)
    expect(imports).toEqual([[first, '# Before login one'], [second, '# Before login two']])
    expect(remote.update).not.toHaveBeenCalled()
    expect(await backUpLocalNotes(remote, storage)).toBe(0)
    expect((await local.read(first)).content).toBe('# Before login one')
  })

  it('skips empty slots and already synchronized notes, including notes from older weeks', async () => {
    const storage = memoryStorage()
    storage.setItem('katavti.notes.v1', JSON.stringify({
      old: { content: 'Old anonymous draft', ISODateString: '2026-09-01', tags: [] },
      empty: { content: '', ISODateString: '', tags: [] },
      synchronized: { content: 'Server copy', ISODateString: '', tags: [], revision: 'server-revision' },
    }))
    const remote = {
      list: vi.fn(), read: vi.fn(), update: vi.fn(), createDaily: vi.fn(),
      importNote: vi.fn().mockImplementation(async (_id, content) => ({ id: 'new-id', note: { content, ISODateString: '', tags: [], revision: 'new' } })),
    }
    expect(await backUpLocalNotes(remote, storage)).toBe(1)
    expect(remote.importNote).toHaveBeenCalledExactlyOnceWith('old', 'Old anonymous draft')
    expect(remote.update).not.toHaveBeenCalled()
  })

  it('keeps failed imports retryable without reimporting successful drafts', async () => {
    const storage = memoryStorage()
    const local = createLocalNotesApi(storage)
    await local.update('first', 'First draft')
    await local.update('second', 'Second draft')
    const remote = {
      list: vi.fn(), read: vi.fn(), update: vi.fn(), createDaily: vi.fn(),
      importNote: vi.fn()
        .mockResolvedValueOnce({ id: 'imported-first', note: { content: 'First draft', ISODateString: '', tags: [], revision: 'r1' } })
        .mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce({ id: 'imported-second', note: { content: 'Second draft', ISODateString: '', tags: [], revision: 'r2' } }),
    }
    await expect(backUpLocalNotes(remote, storage)).rejects.toThrow('Offline')
    expect((await local.read('first')).content).toBe('First draft')
    expect((await local.read('second')).content).toBe('Second draft')
    expect(await backUpLocalNotes(remote, storage)).toBe(1)
    expect(remote.importNote.mock.calls.map(call => call[0])).toEqual(['first', 'second', 'second'])
  })

  it('does not let a renamed import overwrite another pending browser draft on partial failure', async () => {
    const storage = memoryStorage()
    const local = createLocalNotesApi(storage)
    await local.update('first', 'First draft')
    await local.update('second', 'Second draft')
    const remote = {
      list: vi.fn(), read: vi.fn(), update: vi.fn(), createDaily: vi.fn(),
      importNote: vi.fn()
        .mockResolvedValueOnce({ id: 'second', note: { content: 'First draft', ISODateString: '', tags: [], revision: 'r1' } })
        .mockRejectedValueOnce(new Error('Offline')),
    }
    await expect(backUpLocalNotes(remote, storage)).rejects.toThrow('Offline')
    expect((await local.read('first')).content).toBe('First draft')
    expect((await local.read('second')).content).toBe('Second draft')
  })

  it('forwards the read revision and retains rejected edits locally', async () => {
    const local = createLocalNotesApi(memoryStorage())
    const remote = {
      list: vi.fn(), createDaily: vi.fn(), importNote: vi.fn(),
      read: vi.fn().mockResolvedValue({ content: 'Original', ISODateString: '', tags: [], revision: 'r1' }),
      update: vi.fn().mockRejectedValue(new Error('Stale note conflict')),
    }
    const api = createSyncedNotesApi(local, remote)
    await api.read('note')
    await expect(api.update('note', 'Laptop draft', 'r1')).rejects.toThrow('Stale note conflict')
    expect(remote.update).toHaveBeenCalledWith('note', 'Laptop draft', 'r1')
    expect((await local.read('note')).content).toBe('Laptop draft')
  })

  it('writes authenticated edits locally and remotely', async () => {
    const local = createLocalNotesApi(memoryStorage())
    const remoteUpdates: unknown[][] = []
    const remote = { list: async () => [], read: async () => { throw new Error('missing') }, update: async (...args: [string, string]) => { remoteUpdates.push(args); return { id: args[0], revision: 'r2' } }, createDaily: async () => [], importNote: vi.fn() }
    const api = createSyncedNotesApi(local, remote)
    const id = encodeURIComponent('2026/september.d/workspaces-2026-09-26/workspace-1.md')
    await api.update(id, '# Synced')
    expect((await local.read(id)).content).toBe('# Synced')
    expect(remoteUpdates).toEqual([[id, '# Synced', undefined]])
    expect((await local.read(id)).revision).toBe('r2')
  })
})
