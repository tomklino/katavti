<template>
  <main class="single-note">
    <p v-if="error" role="alert">{{ error }}</p>
    <NoteCard v-else-if="loaded" :id="id" :editable="editable" :start-raw="editable" isolated />
    <p v-else>Loading note…</p>
  </main>
</template>
<script lang="ts">
import { defineComponent } from 'vue'
import NoteCard from '@/components/NoteCard.vue'
import { browserDay } from '@/store'
import type { NotePin } from '@/api/notes'

export default defineComponent({
  components: { NoteCard },
  data: () => ({ loaded: false, error: '', generation: 0 }),
  computed: {
    id(): string { return String(this.$route.params.id) },
    editable(): boolean {
      const date = this.$store.state.notes[this.id]?.ISODateString?.slice(0, 10)
      return Boolean(date && date >= browserDay()) || this.$store.state.pins.some((pin: NotePin) => pin.id === this.id)
    },
  },
  watch: { id: 'load', '$store.state.user.email': 'load' },
  created() { this.load() },
  methods: {
    async load() {
      const generation = ++this.generation
      this.loaded = false; this.error = ''
      try {
        await Promise.all([this.$store.dispatch('loadNote', this.id), this.$store.dispatch('loadPins')])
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
