<template>
  <main class="cli-auth">
    <section class="auth-panel" aria-labelledby="auth-title">
      <p class="eyebrow">Katavti · Command line</p>
      <h1 id="auth-title">Authorize Katavti CLI</h1>
      <p v-if="!challenge" class="notice error" role="alert">Invalid authorization request. Start login again from the CLI.</p>
      <template v-else-if="code">
        <p>Copy this one-time code into your terminal:</p>
        <input :value="code" readonly aria-label="Authorization code" @focus="($event.target as HTMLInputElement).select()">
        <p class="hint">The code expires in five minutes and can only be used by the CLI that requested it.</p>
      </template>
      <template v-else-if="!$store.state.user">
        <p>Log in using the account menu above, then return here to authorize the CLI.</p>
      </template>
      <template v-else>
        <p>Allow the CLI to access notes as <strong>{{ $store.state.user.email }}</strong>?</p>
        <p class="hint">Only authorize a login you started yourself. The CLI will have access to your notes.</p>
        <button class="authorize" :disabled="loading" @click="authorize">{{ loading ? 'Authorizing…' : 'Authorize CLI' }}</button>
        <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      </template>
    </section>
  </main>
</template>
<script lang="ts">
import { defineComponent } from 'vue'

export default defineComponent({
  data() {
    const query = new URLSearchParams(location.search).get('challenge')
    const challenge = query || localStorage.getItem('katavti.cli.challenge') || ''
    if (/^[A-Za-z0-9_-]{43}$/.test(challenge)) localStorage.setItem('katavti.cli.challenge', challenge)
    return { challenge: /^[A-Za-z0-9_-]{43}$/.test(challenge) ? challenge : '', code: '', error: '', loading: false }
  },
  methods: {
    async authorize() {
      this.loading = true; this.error = ''
      try {
        const response = await fetch('/api/v1beta/auth/cli/authorize', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge: this.challenge }),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Authorization failed')
        this.code = result.code
        localStorage.removeItem('katavti.cli.challenge')
      } catch (error) { this.error = error instanceof Error ? error.message : 'Authorization failed' }
      finally { this.loading = false }
    },
  },
})
</script>
<style scoped>
.cli-auth { flex: 1 1 auto; overflow: auto; padding: 48px 16px; }
.auth-panel { background: var(--surface); border: 1px solid var(--line); border-radius: 6px; margin: 0 auto; max-width: 520px; padding: 28px; }
.eyebrow { color: var(--accent); font-size: 11px; font-weight: 600; letter-spacing: .06em; margin: 0 0 12px; text-transform: uppercase; }
h1 { font-size: 20px; font-weight: 600; letter-spacing: -.02em; margin: 0 0 16px; }
p { font-size: 14px; line-height: 1.6; margin: 0 0 16px; overflow-wrap: anywhere; }
.hint { color: var(--muted); font-size: 12px; }
.auth-panel > :last-child { margin-bottom: 0; }
input { background: var(--editor-bg); font-family: monospace; font-size: 14px; margin: 0 0 12px; padding: 10px; width: 100%; }
#app .authorize { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-size: 13px; font-weight: 600; min-height: 36px; padding: 8px 14px; }
#app .authorize:not(:disabled):hover { filter: brightness(.92); }
.notice { background: var(--collapsed); border-left: 3px solid var(--accent); padding: 10px 12px; }
@media (max-width: 600px) { .cli-auth { padding: 24px 16px; } .auth-panel { padding: 20px; } }
</style>
