import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import type { Notification } from '@/types/issue'
import { get, patch, post } from '@/api/client'

export const useNotificationStore = defineStore('notification', () => {
  const notifications = ref<Notification[]>([])
  const loading = ref(false)

  const unreadCount = computed(() => notifications.value.filter(n => !n.read).length)

  const loadNotifications = async () => {
    loading.value = true
    try {
      const data = await get<any[]>('/manage/notifications')
      notifications.value = data.map((n: any) => ({
        id: n.id,
        type: n.type,
        message: n.message,
        issueId: n.issueId || '',
        projectId: n.projectId || '',
        issueCode: n.issueCode || '',
        docCode: n.docCode || '',
        senderId: n.senderId || '',
        senderName: n.senderName || '',
        read: n.read ?? false,
        createdAt: n.createdAt || '',
      }))
    } catch (e) {
      console.error('Failed to load notifications:', e)
    }
    loading.value = false
  }

  const markAsRead = async (notificationId: string) => {
    await patch(`/manage/notifications/${notificationId}/read`, {})
    const idx = notifications.value.findIndex(n => n.id === notificationId)
    if (idx !== -1) notifications.value[idx]!.read = true
  }

  const markAllAsRead = async () => {
    await post('/manage/notifications/read-all', {})
    notifications.value.forEach(n => { n.read = true })
  }

  return {
    notifications, loading, unreadCount,
    loadNotifications, markAsRead, markAllAsRead,
  }
})
