<template>
  <main class="single-note">
    <p v-if="error" role="alert">{{ error }}</p>
    <NoteCard v-else-if="loaded" :id="id" editable start-raw />
    <p v-else>Loading note…</p>
  </main>
</template>
<script lang="ts">
import { defineComponent } from 'vue'
import NoteCard from '@/components/NoteCard.vue'

export default defineComponent({
  components: { NoteCard },
  data: () => ({ loaded: false, error: '', generation: 0 }),
  computed: { id(): string { return String(this.$route.params.id) } },
  watch: { id: 'load', '$store.state.user.email': 'load' },
  created() { this.load() },
  methods: {
    async load() {
      const generation = ++this.generation
      this.loaded = false; this.error = ''
      try {
        await this.$store.dispatch('loadNote', this.id)
        if (generation === this.generation) this.loaded = true
      } catch {
        if (generation === this.generation) this.error = 'Unable to open this note. Check the link and your account.'
      }
    },
  },
})
</script>
<style scoped>
.single-note { display: flex; padding: 16px; }
</style>
