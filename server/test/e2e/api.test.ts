import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer } from '../../src/server.js'
import type { AppConfig } from '../../src/config/index.js'

let dataDir: string
let server: Server
let origin: string
let headers: Record<string, string>

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-28T12:00:00.000Z'))
  dataDir = await mkdtemp(path.join(tmpdir(), 'katavti-'))
  const config: AppConfig = {
    environmentType: 'dev',
    server: { host: '127.0.0.1', port: 0 },
    storage: { dataDir },
    sessions: { module: 'filesystem', lazy: true, cache: true, filesystem: { directory: path.join(dataDir, 'sessions') } },
    http: { cors: { origins: ['http://client.test'], allowLoopbackInDevelopment: true }, identity: { headerName: 'x-user-id' } },
    api: { basePath: '/api/v1beta' },
    auth: { googleClientId: '', magicLinkBaseUrl: 'http://katavti.local', smtpUrl: '', mailFrom: 'test@katavti.local' },
    config: { files: [], secretFiles: [] },
  }
  const running = await startServer(config)
  server = running.server
  origin = `http://127.0.0.1:${running.port}`
  headers = await login('alice@example.com')
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  await rm(dataDir, { recursive: true, force: true })
  vi.useRealTimers()
})

async function json(url: string, init?: RequestInit) {
  const response = await fetch(`${origin}${url}`, init)
  return { response, body: await response.json() }
}

async function login(email: string) {
  const requested = await json('/api/v1beta/auth/magic-link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }),
  })
  const token = new URL(requested.body.developmentUrl).searchParams.get('token')!
  const verified = await fetch(`${origin}/api/v1beta/auth/magic-link/verify?token=${token}`)
  return { cookie: verified.headers.get('set-cookie')!.split(';')[0] }
}

describe('API end to end', () => {
  it('reports health', async () => {
    const { response, body } = await json('/api/v1beta/health')
    expect(response.status).toBe(200)
    expect(body).toEqual({ status: 'ok' })
  })

  it('binds CLI authorization to a verifier, expires codes, and revokes independently', async () => {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const authorize = (cookie = headers.cookie) => json('/api/v1beta/auth/cli/authorize', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ challenge }),
    })
    const exchange = (code: string, value = verifier) => json('/api/v1beta/auth/cli/exchange', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, verifier: value }),
    })
    expect((await authorize('')).response.status).toBe(401)
    const { body: { code } } = await authorize()
    expect((await exchange(code, 'wrong')).response.status).toBe(401)
    const result = await exchange(code)
    expect(result.body.user.email).toBe('alice@example.com')
    expect((await exchange(code)).response.status).toBe(401)
    const bearer = { authorization: `Bearer ${result.body.token}` }
    expect((await json('/api/v1beta/notes', { headers: bearer })).response.status).toBe(200)
    await json('/api/v1beta/auth/logout', { method: 'POST', headers: bearer })
    expect((await json('/api/v1beta/notes', { headers: bearer })).response.status).toBe(401)
    expect((await json('/api/v1beta/notes', { headers })).response.status).toBe(200)
    const expired = await authorize()
    vi.setSystemTime(new Date('2026-09-28T12:06:00.000Z'))
    expect((await exchange(expired.body.code)).response.status).toBe(401)
  })

  it('runs CLI commands against the real API', async () => {
    const env = { ...process.env, XDG_CONFIG_HOME: dataDir }
    const cli = (...args: string[]) => new Promise<{ stdout: string; stderr: string; status: number | null }>((resolve, reject) => {
      const child = spawn(process.execPath, ['cli/katavti.mjs', ...args], { env })
      let stdout = '', stderr = ''
      child.stdout.on('data', chunk => { stdout += chunk })
      child.stderr.on('data', chunk => { stderr += chunk })
      child.on('error', reject)
      child.on('close', status => resolve({ stdout, stderr, status }))
    })
    const child = spawn(process.execPath, ['cli/katavti.mjs', '--server', origin, 'login', '--no-browser'], { env })
    let output = ''
    const url = await new Promise<string>((resolve, reject) => {
      child.stderr.on('data', chunk => {
        output += chunk
        const match = output.match(/http:\/\/[^\s]+\/cli-auth\?challenge=[^\s]+/)
        if (match) resolve(match[0])
      })
      child.on('error', reject)
      child.on('exit', status => reject(new Error(`Login exited early: ${status} ${output}`)))
    })
    const challenge = new URL(url).searchParams.get('challenge')
    const authorized = await json('/api/v1beta/auth/cli/authorize', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ challenge }),
    })
    child.stdin.end(authorized.body.code + '\n')
    const status = await new Promise(resolve => child.on('close', resolve))
    expect(status).toBe(0)
    expect(JSON.parse((await cli('health')).stdout)).toEqual({ status: 'ok' })
    expect((await cli('whoami')).stdout).toContain('alice@example.com')
    const created = await cli('daily', 'create', '1', '--date', '2026-09-25')
    expect(created.status).toBe(0)
    const id = JSON.parse(created.stdout)[0]
    const file = path.join(dataDir, 'note.md')
    await writeFile(file, 'CLI note\nLabel: KAT-7')
    expect((await cli('notes', 'save', id, '--file', file)).status).toBe(0)
    const note = JSON.parse((await cli('notes', 'get', id)).stdout)
    expect(note.content).toContain('CLI note')
    expect(JSON.parse((await cli('notes', 'list', '--label', 'Label: KAT-7')).stdout)).toContain(id)
    const imported = await cli('notes', 'import', id, '--file', file)
    expect(imported.status).toBe(0)
    expect(JSON.parse((await cli('notes', 'get', JSON.parse(imported.stdout).id)).stdout).content).toContain('CLI note')
    expect((await cli('notes', 'save', id, '--file', file, '--revision', 'stale')).status).toBe(1)
    expect((await cli('preference', 'set', 'monday')).status).toBe(0)
    expect(JSON.parse((await cli('preference', 'get')).stdout).weekStart).toBe('monday')
    expect(JSON.parse((await cli('api', 'GET', '/notes/pin-preference')).stdout).weekStart).toBe('monday')
    expect((await cli('pins', 'add', id, '--period', 'week', '--date', '2026-09-25', '--week-start', 'monday')).status).toBe(0)
    expect(JSON.parse((await cli('pins', 'list', '--date', '2026-09-25')).stdout)).toHaveLength(1)
    expect((await cli('pins', 'remove', id, '--date', '2026-09-25')).status).toBe(0)
    const filename = '12345678-1234-4234-8234-123456789abc-test.txt'
    expect((await cli('assets', 'upload', id, filename, '--file', file)).status).toBe(0)
    const download = path.join(dataDir, 'download')
    expect((await cli('assets', 'download', id, filename, '--file', download)).status).toBe(0)
    expect(await readFile(download, 'utf8')).toBe('CLI note\nLabel: KAT-7')
    expect((await cli('logout')).status).toBe(0)
    expect((await cli('notes', 'list')).status).toBe(1)
  }, 30000)

  it('creates daily notes, updates one, and finds it in the list', async () => {
    const created = await json('/api/v1beta/notes/daily?num=2&date=2026-09-25', { method: 'PUT', headers })
    expect(created.response.status).toBe(201)
    expect(created.body).toHaveLength(2)

    const id = created.body[0]
    const updated = await json(`/api/v1beta/notes/${id}`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ content: '# Sprint\nLabel: KAT-7' }),
    })
    expect(updated.response.status).toBe(200)

    const listed = await json('/api/v1beta/notes?days=5', { headers })
    expect(listed.body).toContain(id)

    const note = await json(`/api/v1beta/notes/${id}`, { headers })
    expect(note.body).toMatchObject({ content: '# Sprint\nLabel: KAT-7', ISODateString: '2026-09-25T00:00:00.000Z' })
    expect(await readFile(path.join(dataDir, 'alice@example.com', decodeURIComponent(id)), 'utf8')).toContain('KAT-7')

    const filtered = await json('/api/v1beta/notes?bug=KAT-7', { headers })
    expect(filtered.body).toEqual([id])
  })

  it('requires identity and isolates direct note references between users', async () => {
    const created = await json('/api/v1beta/notes/daily?num=1&date=2026-09-25', { method: 'PUT', headers })
    const id = created.body[0]
    await json(`/api/v1beta/notes/${id}`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Alice secret' }),
    })

    expect((await json('/api/v1beta/notes')).response.status).toBe(401)
    expect((await json(`/api/v1beta/notes/${id}`)).response.status).toBe(401)

    const bobHeaders = await login('bob@example.com')
    expect((await json('/api/v1beta/notes?days=5', { headers: bobHeaders })).body).toEqual([])
    expect((await json(`/api/v1beta/notes/${id}`, { headers: bobHeaders })).response.status).toBe(404)
    await json(`/api/v1beta/notes/${id}`, {
      method: 'POST', headers: { ...bobHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Bob content' }),
    })
    expect((await json(`/api/v1beta/notes/${id}`, { headers })).body.content).toBe('Alice secret')
  })

  it('validates daily input and blocks traversal', async () => {
    expect((await json('/api/v1beta/notes/daily?num=0', { method: 'PUT', headers })).response.status).toBe(400)
    expect((await json('/api/v1beta/notes/%2E%2E%2Fsecret.md', { headers })).response.status).toBe(400)
    expect((await json('/api/v1beta/notes/%252E%252E%252Fsecret.md', { headers })).response.status).toBe(400)
    expect((await json('/api/v1beta/notes/2026%2Fseptember.d%2Fworkspaces-2026-09-25%2F..%2F..%2Fbob@example.com%2Fsecret.md', { headers })).response.status).toBe(400)
  })
})
