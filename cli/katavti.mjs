#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'

const help = `Katavti CLI (Node.js 20+)
Usage: katavti [--server URL] [--api-path PATH] COMMAND [arguments]

  login [--no-browser]        Authorize through your browser
  logout                      Revoke this CLI session
  whoami                      Show the authenticated account
  health                      Check server health
  notes list [--days N] [--label 'key: value'] [--bug VALUE]
  notes get ID
  notes save ID --file FILE [--revision REVISION]
  notes import ID --file FILE
  daily create NUM [--date YYYY-MM-DD] [--include-pins]
  pins list [--date YYYY-MM-DD]
  pins add ID --period week|month|year --date YYYY-MM-DD [--week-start sunday|monday]
  pins remove ID --date YYYY-MM-DD
  preference get
  preference set sunday|monday
  assets upload ID FILENAME --file FILE
  assets download ID FILENAME --file FILE
  api METHOD PATH [--data JSON]  Call any API endpoint (PATH relative to API base)

Responses are JSON except asset downloads. IDs may be encoded or unencoded.
Set KATAVTI_SERVER or use --server on login; credentials are stored in
$XDG_CONFIG_HOME/katavti/credentials.json (or ~/.config/katavti/credentials.json).
Use HTTPS except for loopback development servers.
`

function parse(argv) {
  const positional = [], flags = {}
  const boolean = new Set(['no-browser', 'include-pins', 'help'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const [key, inline] = arg.slice(2).split(/=(.*)/s, 2)
    if (boolean.has(key)) { flags[key] = true; continue }
    const value = inline ?? argv[++i]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`)
    flags[key] = value
  }
  return { positional, flags }
}

const configFile = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'katavti', 'credentials.json')
async function loadConfig() {
  try { return JSON.parse(await readFile(configFile, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}
async function saveConfig(config) {
  await mkdir(dirname(configFile), { recursive: true, mode: 0o700 })
  const temp = `${configFile}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(temp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, configFile)
    await chmod(configFile, 0o600)
  } finally { await unlink(temp).catch(() => {}) }
}
function serverUrl(value) {
  if (!value) throw new Error('Specify --server URL or set KATAVTI_SERVER')
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Server must be an origin without a path, credentials, query, or fragment')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Server must use HTTPS (HTTP is allowed only on loopback)')
  return url.origin
}
function segment(value) {
  if (!value) throw new Error('Missing required argument')
  try { return encodeURIComponent(decodeURIComponent(value)) } catch { throw new Error('Invalid ID encoding') }
}
function required(value, name) { if (!value) throw new Error(`Missing ${name}`); return value }
function query(values) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== false) params.set(key, String(value))
  return params.size ? `?${params}` : ''
}
function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}

async function main() {
  const { positional: p, flags: f } = parse(process.argv.slice(2))
  if (!p.length || f.help || p[0] === 'help') { console.log(help); return }
  const config = await loadConfig()
  const origin = serverUrl(f.server || process.env.KATAVTI_SERVER || config.server)
  const apiPath = f['api-path'] || config.apiPath || '/api/v1beta'
  if (!/^\/[A-Za-z0-9_/-]*[A-Za-z0-9_-]$/.test(apiPath) || apiPath.includes('//')) throw new Error('Invalid API path')
  const token = config.server === origin && config.apiPath === apiPath ? config.token : undefined
  async function request(method, path, body, contentType, anonymous = false) {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('#') || path.includes('\\')) throw new Error('API path must start with /')
    const url = new URL(`${apiPath}${path}`, origin)
    if (url.origin !== origin || !url.pathname.startsWith(`${apiPath}/`)) throw new Error('Invalid API path')
    const headers = {}
    if (token && !anonymous) headers.Authorization = `Bearer ${token}`
    if (contentType) headers['Content-Type'] = contentType
    const response = await fetch(url, { method, headers, body, redirect: 'manual' })
    if (!response.ok) {
      const text = await response.text()
      let message = text
      try { message = JSON.parse(text).error || text } catch {}
      throw new Error(`HTTP ${response.status}: ${message || response.statusText}`)
    }
    return response
  }
  async function json(method, path, body, anonymous = false) {
    const response = await request(method, path, body === undefined ? undefined : JSON.stringify(body), body === undefined ? undefined : 'application/json', anonymous)
    const text = await response.text()
    if (text) console.log(text)
  }
  if (p[0] === 'login') {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const url = new URL('/cli-auth', origin); url.searchParams.set('challenge', challenge)
    console.error(`Open this URL, sign in and authorize the CLI:\n${url}`)
    if (!f['no-browser']) openBrowser(url.toString())
    const rl = createInterface({ input: stdin, output: stdout })
    let code
    try { code = (await rl.question('Paste the authorization code: ')).trim() } finally { rl.close() }
    const response = await request('POST', '/auth/cli/exchange', JSON.stringify({ code, verifier }), 'application/json', true)
    const result = await response.json()
    await saveConfig({ server: origin, apiPath, token: result.token, user: result.user })
    console.error(`Logged in as ${result.user.email}`)
    return
  }
  if (p[0] === 'logout') {
    if (!token) throw new Error('Not logged in to this server')
    await request('POST', '/auth/logout')
    await unlink(configFile)
    console.error('Logged out')
    return
  }
  if (p[0] === 'whoami') { if (!token) throw new Error('Not logged in to this server'); return json('GET', '/auth/session') }
  if (p[0] !== 'health' && !token) throw new Error('Not logged in to this server; run login first')
  const file = async () => readFile(required(f.file, '--file'))
  const id = () => segment(required(p[2], 'ID'))
  if (p[0] === 'health') return json('GET', '/health')
  if (p[0] === 'notes' && p[1] === 'list') return json('GET', `/notes${query({ days: f.days, label: f.label, bug: f.bug })}`)
  if (p[0] === 'notes' && p[1] === 'get') return json('GET', `/notes/${id()}`)
  if (p[0] === 'notes' && p[1] === 'save') return json('POST', `/notes/${id()}`, { content: (await file()).toString('utf8'), revision: f.revision })
  if (p[0] === 'notes' && p[1] === 'import') return json('POST', '/notes/import', { id: required(p[2], 'ID'), content: (await file()).toString('utf8') })
  if (p[0] === 'daily' && p[1] === 'create') return json('PUT', `/notes/daily${query({ num: required(p[2], 'NUM'), date: f.date, includePins: f['include-pins'] })}`)
  if (p[0] === 'pins' && p[1] === 'list') return json('GET', `/notes/pins${query({ date: f.date })}`)
  if (p[0] === 'pins' && p[1] === 'add') return json('PUT', `/notes/${id()}/pin`, { period: required(f.period, '--period'), date: required(f.date, '--date'), weekStart: f['week-start'] })
  if (p[0] === 'pins' && p[1] === 'remove') return json('DELETE', `/notes/${id()}/pin${query({ date: required(f.date, '--date') })}`)
  if (p[0] === 'preference' && p[1] === 'get') return json('GET', '/notes/pin-preference')
  if (p[0] === 'preference' && p[1] === 'set') return json('PUT', '/notes/pin-preference', { weekStart: required(p[2], 'week start') })
  if (p[0] === 'assets' && p[1] === 'upload') return jsonResponse(await request('PUT', `/notes/${id()}/assets/${segment(required(p[3], 'filename'))}`, await file(), 'application/octet-stream'))
  if (p[0] === 'assets' && p[1] === 'download') {
    const response = await request('GET', `/notes/${id()}/assets/${segment(required(p[3], 'filename'))}`)
    await writeFile(required(f.file, '--file'), Buffer.from(await response.arrayBuffer()))
    return
  }
  if (p[0] === 'api') {
    const method = required(p[1], 'METHOD').toUpperCase()
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error('Unsupported HTTP method')
    return json(method, required(p[2], 'PATH'), f.data === undefined ? undefined : JSON.parse(f.data))
  }
  throw new Error('Unknown command; run katavti --help')
}
async function jsonResponse(response) { console.log(await response.text()) }
main().catch(error => { console.error(`katavti: ${error.message}`); process.exitCode = 1 })
