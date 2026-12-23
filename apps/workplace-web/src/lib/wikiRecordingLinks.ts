// 회의록 본문의 근거 링크(WP-3234) — 「/wiki/recordings/7?t=1122」 가 어느 녹음의 어느 시각인지 읽는다. DOM 비의존 순수 함수.
import { currentAppHosts } from '@/lib/appLinks'

/** 근거 링크가 가리키는 자리 — atMs 는 녹음 처음부터의 밀리초. */
export interface RecordingLink {
  recordingId: number
  atMs: number
}

// 상대 주소를 읽을 때만 쓰는 가짜 바탕 — 결과 호스트가 이것이 아니면 상대 주소가 아니었던 것이다(「/\\다른호스트」 꼴).
const RELATIVE_BASE = 'http://relative.invalid'

/** 「/」 로 시작하는 상대 주소 또는 우리 앱 호스트의 http(s) 절대 주소만 URL 로 읽는다. */
function appUrlOf(href: string): URL | null {
  const relative = href.startsWith('/')
  let url: URL
  try {
    url = relative ? new URL(href, RELATIVE_BASE) : new URL(href)
  } catch {
    return null
  }
  if (relative) return url.origin === RELATIVE_BASE ? url : null
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return currentAppHosts().includes(url.hostname.toLowerCase()) ? url : null
}

/** t(초) → 밀리초. 없거나 숫자가 아니면(음수 포함) 0 — 녹음 처음부터 듣는다. */
export function recordingAtMs(t: string | null): number {
  if (!t || !/^\d+(\.\d+)?$/.test(t)) return 0
  const ms = Math.floor(Number(t) * 1000)
  return Number.isSafeInteger(ms) ? ms : 0
}

/** 근거 링크면 녹음 id 와 시각을, 아니면 null. 경로는 정확히 /wiki/recordings/{양의 정수} 다. */
export function parseRecordingLink(href: string): RecordingLink | null {
  // 근거 링크 경로가 없는 주소는 바로 거른다 — 입력할 때마다 본문의 모든 링크를 URL 로 파싱하지 않게.
  if (!href.includes('/wiki/recordings/')) return null
  const url = appUrlOf(href)
  const id = url?.pathname.match(/^\/wiki\/recordings\/([1-9]\d*)\/?$/)?.[1]
  const recordingId = Number(id)
  if (!url || !Number.isSafeInteger(recordingId)) return null
  return { recordingId, atMs: recordingAtMs(url.searchParams.get('t')) }
}
