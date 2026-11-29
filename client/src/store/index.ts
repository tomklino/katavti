import { createStore as createVuexStore, type Store } from 'vuex'
import { authApi, type User } from '@/api/auth'
import { backUpLocalNotes, createLocalNotesApi, createSyncedNotesApi } from '@/api/local-notes'
import { notesApi, type ListQuery, type Note, type NotePin, type NotesApi, type WeekStart } from '@/api/notes'

export function browserDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export type State = {
  days: number; bug: string; label: string; noteIds: string[]; dailyIds: string[]; notes: Record<string, Note>
  unsavedNotes: Record<string, boolean>; saveErrors: Record<string, string | null>
  dailyDate: string; previousDayWarning: boolean; pins: NotePin[]
  loading: boolean; error: string | null; user: User | null; storageWarning: boolean; backupStatus: string
}

type SaveQueue = {
  running: boolean
  queued: string | null
  waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }>
}

export function createStore(remoteApi: NotesApi = notesApi, localApi: NotesApi = createLocalNotesApi(), storage: Storage = localStorage): Store<State> {
  const selectedApi = (state: State) => state.user ? createSyncedNotesApi(localApi, remoteApi) : localApi
  const devSaveDelay = import.meta.env.DEV
    ? Math.max(0, Number(new URLSearchParams(location.search).get('devSaveDelay')) || 0)
    : 0
  const saveQueues = new Map<string, SaveQueue>()
  let dailyLoad = 0
  let pinGeneration = 0
  return createVuexStore<State>({
    state: { pins: [], dailyDate: '', previousDayWarning: false, days: 5, bug: '', label: '', noteIds: [], dailyIds: [], notes: {}, unsavedNotes: {}, saveErrors: {}, loading: false, error: null, user: null, storageWarning: false, backupStatus: '' },
    mutations: {
      setFilter(state, query: ListQuery) { if (query.days !== undefined) state.days = query.days; state.bug = query.bug || ''; state.label = query.label || '' },
      setIds(state, ids: string[]) { state.noteIds = ids }, setDailyIds(state, ids: string[]) { state.dailyIds = ids },
      setNote(state, { id, note }: { id: string; note: Note }) { state.notes[id] = note },
      setPins(state, pins: NotePin[]) { state.pins = pins },
      addPin(state, pin: NotePin) { state.pins = [...state.pins.filter(({ id }) => id !== pin.id), pin] },
      removePin(state, id: string) { state.pins = state.pins.filter(pin => pin.id !== id) },
      setDailyDate(state, date: string) { state.dailyDate = date; state.previousDayWarning = false },
      setPreviousDayWarning(state, value: boolean) { state.previousDayWarning = value },
      setNoteContent(state, { id, content }: { id: string; content: string }) {
        if (state.dailyDate && state.dailyDate < browserDay() && state.dailyIds.includes(id)) state.previousDayWarning = true
        const previous = state.notes[id]
        state.notes[id] = { ...previous, content, ISODateString: previous?.ISODateString || new Date().toISOString(), tags: previous?.tags || [] }
      },
      setNoteUnsaved(state, { id, value }: { id: string; value: boolean }) { state.unsavedNotes[id] = value },
      setNoteRevision(state, { id, revision }: { id: string; revision: string }) { if (state.notes[id]) state.notes[id].revision = revision },
      setSaveError(state, { id, error }: { id: string; error: string | null }) { state.saveErrors[id] = error },
      setLoading(state, value: boolean) { state.loading = value }, setError(state, value: string | null) { state.error = value },
      setUser(state, user: User | null) { if (state.user?.email !== user?.email) state.pins = []; state.user = user }, setStorageWarning(state, value: boolean) { state.storageWarning = value },
      setBackupStatus(state, value: string) { state.backupStatus = value },
    },
    actions: {
      async completeLogin({ state, commit, dispatch }, user: User) {
        commit('setUser', user); commit('setStorageWarning', false); commit('setBackupStatus', 'Backing up local notes…')
        try {
          const count = await backUpLocalNotes(remoteApi, storage, user.email)
          commit('setBackupStatus', count ? `${count} local note${count === 1 ? '' : 's'} backed up.` : '')
          if (dailyLoad) await dispatch('loadDaily', Math.max(4, state.dailyIds.length))
          else await dispatch('loadNotes')
        } catch (error) {
          commit('setBackupStatus', 'Local notes are safe in this browser, but backup failed.')
          throw error
        }
      },
      async initializeAuth({ state, commit, dispatch }) {
        const token = new URLSearchParams(location.search).get('token')
        const result = token ? await authApi.verifyMagicLink(token) : await authApi.session()
        if (token && result.user) await dispatch('completeLogin', result.user)
        else {
          commit('setUser', result.user)
          // Route creation can load browser notes before the session request
          // finishes. Refresh after authentication so another device sees its
          // remote notes (and their asset links) on the first page load.
          if (result.user) {
            if (dailyLoad) await dispatch('loadDaily', Math.max(4, state.dailyIds.length))
            else await dispatch('loadNotes')
          }
        }
        if (token) history.replaceState({}, '', location.pathname)
      },
      async googleLogin({ dispatch }, credential: string) { const { user } = await authApi.google(credential); await dispatch('completeLogin', user) },
      async fakeLogin({ dispatch }, email: string) { const { user } = await authApi.fakeLogin(email); await dispatch('completeLogin', user) },
      async logout({ commit }) { await authApi.logout(); commit('setUser', null) },
      dismissStorageWarning({ commit }) { sessionStorage.setItem('katavti.storage-warning-dismissed', '1'); commit('setStorageWarning', false) },
      async loadNotes({ state, commit, dispatch }, query?: ListQuery) {
        const effective = query || (state.label ? { label: state.label } : state.bug ? { bug: state.bug } : { days: state.days })
        commit('setLoading', true); commit('setError', null)
        try {
          commit('setFilter', effective)
          const api = selectedApi(state); const ids = await api.list(effective); commit('setIds', ids)
          await Promise.all(ids.map(async id => commit('setNote', { id, note: await api.read(id) })))
          await dispatch('loadPins')
        } catch (error: any) { commit('setError', error.message); throw error }
        finally { commit('setLoading', false) }
      },
      async loadDaily({ state, commit }, count: number) {
        const api = selectedApi(state); const date = browserDay(); const user = state.user
        const generation = ++dailyLoad
        const pinsAtStart = pinGeneration
        const { ids, pins } = api.loadDaily ? await api.loadDaily(count, date) : { ids: await api.createDaily(count, date), pins: [] }
        const notes = await Promise.all([...new Set([...ids, ...pins.map(pin => pin.id)])].map(async id => {
          try { return { id, note: await api.read(id) } }
          catch (error) { if (ids.includes(id)) throw error }
        }))
        if (generation !== dailyLoad || user !== state.user) return
        const available = new Set<string>()
        for (const entry of notes) {
          if (!entry) continue
          available.add(entry.id)
          if (!state.unsavedNotes[entry.id]) commit('setNote', entry)
        }
        commit('setDailyIds', ids)
        if (pinsAtStart === pinGeneration) commit('setPins', pins.filter(pin => available.has(pin.id)))
        commit('setDailyDate', date)
      },
      async loadPins({ state, commit }) {
        const api = selectedApi(state); const user = state.user; const date = browserDay(); const generation = ++pinGeneration
        if (!api.listPins) return
        const pins = await api.listPins(date)
        if (generation === pinGeneration && state.user === user && browserDay() === date) commit('setPins', pins)
      },
      async getWeekStart({ state }): Promise<WeekStart | null> {
        return (await selectedApi(state).getWeekStart?.())?.weekStart ?? null
      },
      async setWeekStart({ state }, weekStart: WeekStart): Promise<WeekStart> {
        return (await selectedApi(state).setWeekStart?.(weekStart))?.weekStart ?? weekStart
      },
      async pinNote({ state, commit }, { id, period, weekStart }: NotePin & { weekStart?: WeekStart }) {
        const api = selectedApi(state); const user = state.user; const date = browserDay()
        if (!api.pinNote) throw new Error('Pinning is unavailable.')
        const pin = await api.pinNote(id, { period, date, weekStart })
        ++pinGeneration
        if (state.user === user && browserDay() === date) commit('addPin', pin)
      },
      async unpinNote({ state, commit }, id: string) {
        const api = selectedApi(state); const user = state.user; const date = browserDay()
        if (!api.unpinNote) throw new Error('Unpinning is unavailable.')
        await api.unpinNote(id, date)
        ++pinGeneration
        if (state.user === user && browserDay() === date) commit('removePin', id)
      },
      async loadNote({ state, commit }, id: string) {
        const user = state.user
        const note = await selectedApi(state).read(id)
        if (state.user === user && !state.unsavedNotes[id]) commit('setNote', { id, note })
      },
      async reloadNote({ state, commit }, id: string) {
        try {
          // Unlike normal offline-friendly reads, conflict recovery must fetch
          // the latest remote version, not silently return the local draft.
          const note = await (state.user ? remoteApi : localApi).read(id)
          if (state.user) await localApi.update(id, note.content, note.revision)
          commit('setNote', { id, note })
          commit('setNoteUnsaved', { id, value: false })
          commit('setSaveError', { id, error: null })
        } catch (error) {
          commit('setSaveError', { id, error: `Unable to reload this note: ${(error as Error).message || 'Please try again.'}` })
          throw error
        }
      },
      saveNote({ state, commit }, { id, content }: { id: string; content: string }) {
        commit('setNoteContent', { id, content })
        commit('setNoteUnsaved', { id, value: true })

        const existing = saveQueues.get(id)
        if (existing) {
          existing.queued = content
          return new Promise<void>((resolve, reject) => existing.waiters.push({ resolve, reject }))
        }

        const queue: SaveQueue = { running: true, queued: null, waiters: [] }
        saveQueues.set(id, queue)
        return (async () => {
          let next: string | null = content
          try {
            while (next !== null) {
              const saving = next
              queue.queued = null
              let attempts = 0
              while (true) {
                try {
                  const api = selectedApi(state)
                  const saved = state.user
                    ? await api.update(id, saving, state.notes[id]?.revision)
                    : await api.update(id, saving)
                  if (typeof saved !== 'string' && saved?.revision) commit('setNoteRevision', { id, revision: saved.revision })
                  commit('setSaveError', { id, error: null })
                  break
                } catch (error) {
                  attempts += 1
                  const status = (error as { status?: number })?.status
                  if (status === 409 || status === 412 || attempts >= 3) throw error
                  await new Promise(resolve => window.setTimeout(resolve, 500 * attempts))
                }
              }
              if (devSaveDelay) await new Promise(resolve => window.setTimeout(resolve, devSaveDelay))
              next = queue.queued
              if (next === null && state.notes[id]?.content === saving) {
                commit('setNoteUnsaved', { id, value: false })
              }
            }
            queue.waiters.forEach(waiter => waiter.resolve())
            if (!state.user && !sessionStorage.getItem('katavti.storage-warning-dismissed')) commit('setStorageWarning', true)
          } catch (error) {
            commit('setSaveError', { id, error: (error as Error).message || 'Unable to save this note. Your draft remains in this browser.' })
            queue.waiters.forEach(waiter => waiter.reject(error))
            throw error
          } finally {
            saveQueues.delete(id)
          }
        })()
      },
    },
  })
}

export default createStore()
