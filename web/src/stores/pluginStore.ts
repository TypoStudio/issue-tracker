// Sidebar state for org plugins (IST-60): the plugin pages I can open.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { listMyPlugins, type PluginMenu } from '@/api/plugins'

export const usePluginStore = defineStore('plugins', () => {
  const menus = ref<PluginMenu[]>([])

  async function loadMenus() {
    try {
      const list = await listMyPlugins()
      menus.value = Array.isArray(list) ? list : []
    } catch {
      // A server without the plugin routes, or a transient failure — the section just stays hidden.
      menus.value = []
    }
  }

  function reset() {
    menus.value = []
  }

  return { menus, loadMenus, reset }
})
