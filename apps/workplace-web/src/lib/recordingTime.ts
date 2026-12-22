// 노트 회의 녹음의 시각 표기(WP-3232) — 재생 위치·녹음 시작·소리 삭제 예정일을 짧은 한국어 글자로 만든다.
import { pad2, parseUtcDate } from './formatters'

/**
 * 재생 위치(밀리초)를 「18:42」·「1:02:03」 꼴로 — 1시간 미만은 분:초, 이상은 시:분:초. 초는 내림한다(재생바가 앞서 보이지 않게).
 * 음수·NaN 은 0 으로 본다.
 */
export function formatPlaybackTime(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`
}

/** 녹음 시작 시각을 「12월 22일 14:00」(브라우저 로컬 시각)으로 — 무효한 값이면 「-」. */
export function formatRecordingDate(iso: string): string {
  const d = parseUtcDate(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 소리가 지워질 날을 「3월 22일 소리 삭제」로 — 메뉴 맨 아래 흐린 안내에 쓴다. */
export function formatAudioDeleteDate(iso: string): string {
  const d = parseUtcDate(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return `${d.getMonth() + 1}월 ${d.getDate()}일 소리 삭제`
}

/** ISO 시각을 `<input type="datetime-local">` 값(로컬 「YYYY-MM-DDTHH:mm」)으로 — 시각 고치기 창의 초기값. */
export function toDatetimeLocalValue(iso: string): string {
  const d = parseUtcDate(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** `datetime-local` 값(로컬 시각)을 서버로 보낼 ISO(UTC) 로 — 비었거나 무효하면 null. */
export function fromDatetimeLocalValue(value: string): string | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
