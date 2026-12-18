import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import HomeView from '../views/HomeView.vue'

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/daily' },
  { path: '/daily', name: 'daily', component: () => import('../views/DailyView.vue') },
  { path: '/cli-auth', name: 'cli-auth', component: () => import('../views/CliAuthView.vue') },
  { path: '/browse', name: 'home', component: HomeView },
  { path: '/note/:id', name: 'note', component: () => import('../views/NoteView.vue') },
]

export default createRouter({ history: createWebHistory(import.meta.env.BASE_URL), routes })
