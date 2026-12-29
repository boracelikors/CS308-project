// Display helpers for the agent console (SCRUM-88)
import { formatDate } from '../format.js'

// "14:05" for today, "28 Aralık 2026 14:05" for any other day
export function formatDateTime(value, now = new Date()) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const time = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' }).format(date)
  return date.toDateString() === now.toDateString() ? time : `${formatDate(date)} ${time}`
}

// 2048 -> "2 KB". Files are at most 50 MB.
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
