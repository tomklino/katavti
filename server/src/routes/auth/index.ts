import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AuthService } from '../../services/auth-service.js'

const sessionCookie = 'katavti_session'

export function authRoutes(auth: AuthService, environmentType: 'dev' | 'prod') {
  const routes = new Hono()
  const secureCookies = environmentType === 'prod'
  const cliCodes = new Map<string, { challenge: string; user: NonNullable<Awaited<ReturnType<AuthService['userForSession']>>>; expires: number }>()
  const setSession = (c: any, session: string) => setCookie(c, sessionCookie, session, {
    httpOnly: true, sameSite: 'Lax', secure: secureCookies, path: '/', maxAge: 60 * 60 * 24 * 30,
  })

  routes.get('/session', async c => {
    const bearer = c.req.header('authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1]
    return c.json({ user: await auth.userForSession(bearer || getCookie(c, sessionCookie)) ?? null })
  })
  // Never register the authentication bypass on a production server.
  if (environmentType === 'dev') {
    routes.post('/fake-login', async c => {
      try {
        const body = await c.req.json()
        if (typeof body.email !== 'string') throw new Error('Enter a valid email address')
        const { session, user } = await auth.fakeLogin(body.email)
        setSession(c, session)
        return c.json({ user })
      } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Unable to sign in' }, 400) }
    })
  }
  routes.post('/magic-link', async c => {
    try {
      const body = await c.req.json()
      return c.json({ sent: true, ...await auth.requestMagicLink(body.email) })
    } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Unable to send magic link' }, 400) }
  })
  routes.get('/magic-link/verify', async c => {
    try {
      const { session, user } = await auth.consumeMagicLink(c.req.query('token') || '')
      setSession(c, session)
      return c.json({ user })
    } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Unable to sign in' }, 401) }
  })
  routes.post('/google', async c => {
    try {
      const body = await c.req.json()
      const { session, user } = await auth.signInWithGoogle(body.credential)
      setSession(c, session)
      return c.json({ user })
    } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Unable to sign in' }, 401) }
  })
  // The browser never receives the CLI credential. The one-time code is bound
  // to a verifier held only by the CLI and expires after five minutes.
  routes.post('/cli/authorize', async c => {
    const user = await auth.userForSession(getCookie(c, sessionCookie))
    if (!user) return c.json({ error: 'Unauthenticated' }, 401)
    if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'Expected JSON' }, 400)
    let body: any
    try { body = await c.req.json() } catch { return c.json({ error: 'Expected JSON' }, 400) }
    if (typeof body?.challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.challenge)) return c.json({ error: 'Invalid challenge' }, 400)
    for (const [code, entry] of cliCodes) if (entry.expires <= Date.now()) cliCodes.delete(code)
    if (cliCodes.size >= 1000) return c.json({ error: 'Too many pending authorizations' }, 429)
    const code = randomBytes(32).toString('base64url')
    cliCodes.set(code, { challenge: body.challenge, user, expires: Date.now() + 5 * 60_000 })
    c.header('Cache-Control', 'no-store')
    return c.json({ code })
  })
  routes.post('/cli/exchange', async c => {
    let body: any
    try { body = await c.req.json() } catch { return c.json({ error: 'Expected JSON' }, 400) }
    const entry = typeof body?.code === 'string' ? cliCodes.get(body.code) : undefined
    const challenge = typeof body?.verifier === 'string' ? createHash('sha256').update(body.verifier).digest('base64url') : ''
    if (!entry || entry.expires <= Date.now() || challenge.length !== entry.challenge.length || !timingSafeEqual(Buffer.from(challenge), Buffer.from(entry.challenge))) {
      return c.json({ error: 'Invalid or expired authorization code' }, 401)
    }
    cliCodes.delete(body.code)
    const { session, user } = await auth.createSession(entry.user)
    c.header('Cache-Control', 'no-store')
    return c.json({ token: session, user })
  })
  routes.post('/logout', async c => {
    const bearer = c.req.header('authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1]
    await auth.signOut(bearer || getCookie(c, sessionCookie))
    deleteCookie(c, sessionCookie, { path: '/' })
    return c.json({ ok: true })
  })
  return routes
}

export async function sessionUser(auth: AuthService, cookieHeader?: string) {
  const match = cookieHeader?.match(/(?:^|;\s*)katavti_session=([^;]+)/)
  return await auth.userForSession(match?.[1])
}
