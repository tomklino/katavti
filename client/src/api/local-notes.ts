import type { ListQuery, Note, NotesApi } from './notes'
import welcomeNote from '../welcome-note.md?raw'
import { matchesLabel, parseLabels } from '../labels'
import { backUpNoteAssets } from './assets'
import { localWeekStart, pinLocally, readLocalPins, writeLocalPins } from './local-pins'

const storageKey = 'katavti.notes.v1'
type StoredNotes = Record<string, Note>

function readStorage(storage: Storage): StoredNotes {
  try { return JSON.parse(storage.getItem(storageKey) || '{}') }
  catch { return {} }
}

function writeStorage(storage: Storage, notes: StoredNotes) {
  storage.setItem(storageKey, JSON.stringify(notes))
}

function dateFromId(id: string) {
  const match = decodeURIComponent(id).match(/workspaces-(\d{4}-\d{2}-\d{2})/)
  return match ? new Date(`${match[1]}T00:00:00.000Z`) : new Date(0)
}

export function createLocalNotesApi(storage: Storage = localStorage): NotesApi {
  return {
    async list(query: ListQuery) {
      const notes = readStorage(storage)
      const cutoff = new Date(); cutoff.setUTCDate(cutoff.getUTCDate() - (query.days ?? 5))
      return Object.keys(notes).filter(id => {
        const note = notes[id]
        if (query.label) return matchesLabel(note.content, query.label)
        if (query.bug) return note.content.split('\n').some(line => ['Bug', 'Label'].some(prefix => line.trim() === `${prefix}: ${query.bug}`))
        return note.content.length > 0 && dateFromId(id) >= cutoff
      }).sort((a, b) => dateFromId(b).getTime() - dateFromId(a).getTime())
    },
    async read(id: string) {
      const note = readStorage(storage)[id]
      if (!note) throw new Error('Note not found')
      return { ...note, tags: parseLabels(note.content) }
    },
    async update(id: string, content: string, revision?: string) {
      const notes = readStorage(storage)
      const previous = notes[id]
      notes[id] = { ...previous, content, revision, ISODateString: previous?.ISODateString || dateFromId(id).toISOString(), tags: parseLabels(content) }
      writeStorage(storage, notes)
      return decodeURIComponent(id)
    },
    async importNote(id: string, content: string) {
      const notes = readStorage(storage)
      const directory = decodeURIComponent(id).replace(/workspace-\d+\.md$/, '')
      let number = 1
      let importedId: string
      do { importedId = encodeURIComponent(`${directory}workspace-${number++}.md`) } while (notes[importedId])
      await this.update(importedId, content)
      return { id: importedId, note: await this.read(importedId) }
    },
    async createDaily(count: number, date: string) {
      const value = new Date(`${date}T00:00:00.000Z`)
      const month = value.toLocaleString('en', { month: 'long', timeZone: 'UTC' }).toLowerCase()
      const isFirstVisit = storage.getItem(storageKey) === null
      const notes = readStorage(storage)
      const directory = `${value.getUTCFullYear()}/${month}.d/workspaces-${date}`
      const highestExisting = Object.keys(notes).reduce((highest, id) => {
        const match = decodeURIComponent(id).match(new RegExp(`^${directory}/workspace-(\\d+)\\.md$`))
        return match ? Math.max(highest, Number(match[1])) : highest
      }, 0)
      const total = Math.max(count, highestExisting)
      const ids = Array.from({ length: total }, (_, index) => encodeURIComponent(`${directory}/workspace-${index + 1}.md`))
      for (const [index, id] of ids.entries()) {
        const content = isFirstVisit && index === 0 ? welcomeNote : ''
        notes[id] ||= { content, ISODateString: value.toISOString(), tags: parseLabels(content) }
      }
      if (ids.length) writeStorage(storage, notes)
      return ids
    },
    async loadDaily(count, date) {
      const ids = await this.createDaily(count, date)
      return { ids, pins: await this.listPins!(date) }
    },
    async listPins(date) {
      const latest = new Map(readLocalPins(storage).filter(pin => pin.date <= date).map(pin => [pin.id, pin]))
      return [...latest.values()].filter(pin => date < pin.end).map(({ id, period }) => ({ id, period }))
    },
    async getWeekStart() { return { weekStart: localWeekStart(storage) } },
    async setWeekStart(weekStart) { storage.setItem('katavti.week-start', weekStart); return { weekStart } },
    async pinNote(id, request) {
      await this.read(id)
      return pinLocally(storage, id, request)
    },
    async unpinNote(id) {
      await this.read(id)
      writeLocalPins(storage, readLocalPins(storage).filter(pin => pin.id !== id))
      return { ok: true }
    },
  }
}

export async function backUpStoredAssets(owner: string, storage: Storage = localStorage) {
  for (const [id, note] of Object.entries(readStorage(storage))) {
    await backUpNoteAssets(note.backedUpId || id, note.content, owner, id)
  }
}

export async function backUpLocalNotes(remote: NotesApi, storage: Storage = localStorage, owner = '') {
  const entries = Object.entries(readStorage(storage)).filter(([, note]) =>
    note.content.length > 0 && !note.revision && note.backedUpContent !== note.content)
  let count = 0
  for (const [id, note] of entries) {
    const imported = await remote.importNote(id, note.content)
    // Persist progress after each successful import. Keep the original local
    // draft until account reload succeeds, and don't repeat completed imports.
    const notes = readStorage(storage)
    if (notes[id]) {
      notes[id].backedUpContent = note.content
      notes[id].backedUpId = imported.id
    }
    // Server IDs are collision-free on the server, not necessarily in this
    // browser. Never replace a different pending local draft while importing.
    if (!notes[imported.id]) notes[imported.id] = imported.note
    writeStorage(storage, notes)
    count++
  }
  if (owner) {
    await backUpStoredAssets(owner, storage)
    if (remote.pinNote) {
      const pins = readLocalPins(storage)
      // Older versions allowed several pins per note. Only back up the latest.
      const latest = new Map(pins.map(pin => [pin.id, pin]))
      for (const pin of latest.values()) {
        const id = readStorage(storage)[pin.id]?.backedUpId
        if (!id || pin.backedUpTo?.[owner] === id) continue
        await remote.pinNote(id, { period: pin.period, date: pin.date, weekStart: pin.weekStart })
        pin.backedUpTo = { ...pin.backedUpTo, [owner]: id }
        writeLocalPins(storage, pins)
      }
    }
  }
  return count
}

export function createSyncedNotesApi(local: NotesApi, remote: NotesApi): NotesApi {
  return {
    async list(query) {
      const [localIds, remoteIds] = await Promise.all([local.list(query), remote.list(query)])
      return [...new Set([...localIds, ...remoteIds])]
    },
    async read(id) {
      try {
        const remoteNote = await remote.read(id)
        await local.update(id, remoteNote.content, remoteNote.revision)
        return remoteNote
      } catch { return local.read(id) }
    },
    async update(id, content, revision) {
      await local.update(id, content, revision)
      const saved = await remote.update(id, content, revision)
      if (typeof saved !== 'string' && saved?.revision) {
        // A later edit can arrive while this request is in flight. Advance the
        // base revision without replacing that newer browser draft.
        const current = await local.read(id)
        await local.update(id, current.content, saved.revision)
      }
      return saved
    },
    importNote: (id, content) => remote.importNote(id, content),
    async createDaily(count, date) {
      const [localIds, remoteIds] = await Promise.all([local.createDaily(count, date), remote.createDaily(count, date)])
      return [...new Set([...localIds, ...remoteIds])]
    },
    async loadDaily(count, date) {
      if (!remote.loadDaily) return { ids: await this.createDaily(count, date), pins: [] }
      const [localIds, remoteDaily] = await Promise.all([local.createDaily(count, date), remote.loadDaily(count, date)])
      return { ids: [...new Set([...localIds, ...remoteDaily.ids])], pins: remoteDaily.pins }
    },
    getWeekStart: remote.getWeekStart,
    setWeekStart: remote.setWeekStart,
    listPins: remote.listPins,
    pinNote: remote.pinNote,
    unpinNote: remote.unpinNote,
  }
}
