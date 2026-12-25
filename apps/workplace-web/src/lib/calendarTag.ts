// 캘린더 태그 순수 함수(WP-714) — 태그 피커·사이드바가 공유한다. 화면 없이 단위 테스트로 고정한다(calendarTag.test.ts).
import { PALETTE_KEYS } from '@/lib/calendarPalette'
import { hashString } from '@/lib/project-color'
import { sameIdSet } from '@/lib/sameIdSet'
import type { CalendarEvent, CalendarTagRef } from '@/types/calendar'

/**
 * 새 태그의 색을 이름에서 정한다 — 같은 이름은 항상 같은 팔레트 키.
 * 대소문자를 합쳐 해시한다(서버가 이름을 대소문자 무시로 유일 취급하므로 「Ops」「ops」가 다른 색이 되지 않게).
 * 사용자가 따로 고르지 않은 새 태그의 기본 색이고, 나중에 사이드바에서 바꾼다.
 */
export function pickTagColor(name: string): string {
  return PALETTE_KEYS[hashString(name.trim().toLowerCase()) % PALETTE_KEYS.length]
}

/** 검색어로 태그를 거른다 — 부분 일치, 대소문자 무시(찾기는 관대하게). 빈 검색어는 전부. */
export function filterTagsByName<T extends { name: string }>(tags: T[], search: string): T[] {
  const q = search.trim().toLowerCase()
  return q ? tags.filter((t) => t.name.toLowerCase().includes(q)) : tags
}

/**
 * 「태그 만들기」로 만들 이름 — 만들 수 없으면 null.
 * 서버 유일 제약이 사용자 안에서 이름 대소문자 무시(lower(name))라, 대소문자만 다른 이름도 「이미 있음」이다
 * (라벨 피커의 labelNameToCreate 는 대소문자를 구분하므로 그대로 쓰지 않는다). 앞뒤 공백은 지운다.
 */
export function tagNameToCreate(search: string, existing: { name: string }[]): string | null {
  const name = search.trim()
  if (name.length === 0) return null
  const lower = name.toLowerCase()
  return existing.some((t) => t.name.toLowerCase() === lower) ? null : name
}

/**
 * 일정에 붙일 태그 id 집합을 토글한 새 배열 — 이미 있으면 빼고 없으면 끝에 더한다.
 * 피커는 이 배열 전체를 바꾸기 전 배열(baseTagIds)과 함께 PUT 으로 보내고, 서버는 그 차이만 반영한다(WP-3527).
 * 요청이 겹쳐 순서가 뒤바뀌면 마지막 선택이 남지 않을 수 있어, 피커가 한 번에 하나씩만 보낸다(CalendarTagPicker 의 drain).
 */
export function toggleTagId(selected: number[], id: number): number[] {
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]
}

/**
 * 두 태그 id 목록이 같은 집합인지 — 순서는 따지지 않는다. 피커가 이미 서버에 있는 집합을 다시 보내지 않으려고 쓴다.
 * 비교는 sameIdSet 과 공용이다(WP-3072).
 */
export function sameTagIds(a: number[], b: number[]): boolean {
  return sameIdSet(a, b)
}

/**
 * 편집 폼에서 고른 태그가 처음과 달라졌으면 보낼 id 목록, 같으면 null.
 * 폼의 태그는 「수정」·「저장」을 눌러야 저장되므로(일정 편집 폼 배치 B), 바뀌지 않은 일정에 쓸데없는 PUT(=Outlook 범주 재기록)을 보내지 않는다.
 */
export function changedTagIds(initial: number[], selected: number[]): number[] | null {
  return sameTagIds(initial, selected) ? null : selected
}

/** 편집 폼에서 바꾼 태그(WP-3527) — base: 처음 바꿀 때 딛고 있던 태그, touched: 한 번이라도 켜거나 끈 태그, tags: 지금 고른 태그. */
export interface TouchedTags {
  base: number[]
  touched: number[]
  tags: CalendarTagRef[]
}

/** 폼의 태그를 from 에서 tags 로 바꾼 것을 더한다 — 둘의 차이가 이번에 만진 태그다. */
export function touchTags(prev: TouchedTags | null, tags: CalendarTagRef[], from: number[]): TouchedTags {
  const next = tags.map((t) => t.id)
  const toggled = [...from.filter((id) => !next.includes(id)), ...next.filter((id) => !from.includes(id))]
  return { base: prev?.base ?? from, touched: [...new Set([...(prev?.touched ?? []), ...toggled])], tags }
}

/**
 * 저장에 실을 「처음 본 태그」(baseTagIds) — 서버는 이것과 고른 태그의 차이만 반영한다.
 * 만진 태그는 지금 상세의 태그(current)와도 견준다: 골랐다가 다시 푼 태그가 그사이 붙어 왔으면 떼야 하고, 풀었다가 다시 고른 태그가 그사이
 * 빠졌으면 붙여야 한다. 처음 태그만 보면 둘 다 「안 바뀜」이라 아무것도 보내지 않는다. 만지지 않은 태그는 그사이 바뀌어도 그대로 둔다.
 * existing 은 내 태그 목록의 id(아직 안 받았으면 undefined) — 태그 자체가 지워져 빠진 것이면 다시 붙이지 않는다. 붙이려 하면 저장이 404 로 막힌다.
 */
export function savedTagBase({ base, touched, tags }: TouchedTags, current: number[], existing?: number[]): number[] {
  const picked = new Set(tags.map((t) => t.id))
  const readded = (id: number) => touched.includes(id) && picked.has(id) && !current.includes(id) && (existing?.includes(id) ?? true)
  const attachedSince = touched.filter((id) => !picked.has(id) && !base.includes(id) && current.includes(id))
  return [...base.filter((id) => !readded(id)), ...attachedSince]
}

/**
 * id 목록 → 칩에 그릴 태그(이름·색) 목록. 순서는 ids 를 따르고, 어느 출처에도 없는 id 는 뺀다.
 * 출처는 앞쪽이 이긴다 — 피커가 막 만든 태그는 목록 재조회 전이라 태그 목록에 없어 따로 넘긴다.
 */
export function tagRefsForIds(ids: number[], ...sources: CalendarTagRef[][]): CalendarTagRef[] {
  const byId = new Map<number, CalendarTagRef>()
  for (const src of sources) for (const t of src) if (!byId.has(t.id)) byId.set(t.id, { id: t.id, name: t.name, color: t.color })
  return ids.flatMap((id) => {
    const t = byId.get(id)
    return t ? [t] : []
  })
}

/** 태그를 바꾼 반복 일정 수정의 범위 선택 안내(WP-801) — 태그는 시리즈 단위라 「이 일정만」을 골라도 시리즈에 붙는다. */
export const RECURRING_TAGS_NOTE = '태그는 회차마다 따로 붙지 않고 반복 일정에 함께 붙습니다'

/** 태그 줄 아래 안내 문구 (WP-716) — 상세 보기 머리·편집 폼 태그 줄이 같은 문구를 쓴다 */
export const TAG_HINT_OUTLOOK_READ_ONLY = 'Outlook 범주에서 가져온 태그입니다 · Outlook에서 바꿀 수 있습니다'
// 새 일정에서 고른 캘린더가 공유·위임받은 Outlook 캘린더일 때(서버가 태그 있는 생성을 409 로 거절한다, WP-2172)
export const TAG_HINT_SHARED_OUTLOOK = '공유·위임받은 Outlook 캘린더라 태그를 붙일 수 없습니다 · 태그 없이 저장됩니다'
export const TAG_HINT_OUTLOOK_EVENT = 'Outlook 범주에도 함께 반영됩니다 (없던 범주는 색 없이)'
export const TAG_HINT_OUTLOOK_SERIES = '반복 일정 전체의 Outlook 범주에 함께 반영됩니다 (없던 범주는 색 없이)'

/**
 * 새 일정 창의 태그 줄 안내 — 고른 캘린더가 태그를 받지 못하면(공유·위임 Outlook, WP-2172) 그 이유를, 받으면 null.
 * 편집은 eventTagHint(상세 응답 기준)를 쓴다.
 */
export function newEventTagHint(tagsWritable: boolean): string | null {
  return tagsWritable ? null : TAG_HINT_SHARED_OUTLOOK
}

/**
 * 일정 태그 줄 아래에 둘 안내 — 없으면 null.
 * - 붙일 수 있는 M365 일정: 앱에서 바꾼 태그가 Outlook 범주에도 써 넣어진다는 것(반복 회의면 시리즈 전체). Outlook 범주 목록(masterCategories)에
 *   새로 만들지는 않아 처음 쓰는 이름은 Outlook 에서 색 없이 보인다는 것도 짧게 단다.
 * - 붙일 수 없는 일정(공유받은 읽기 전용 달력의 M365 일정 등): 태그가 있을 때만 Outlook 에서 바꾸라는 안내.
 * - 앱 일정: 안내 없음.
 * 붙일 수 없는 일정은 outlookTagScope 를 보지 않는다 — 앱 일정은 늘 붙일 수 있어, 붙일 수 없으면 Outlook 일정이다(필드가 없는 응답·모킹 호환).
 */
export function eventTagHint(event: Pick<CalendarEvent, 'tags' | 'tagsEditable' | 'outlookTagScope'>): string | null {
  if (event.tagsEditable ?? false) {
    if (event.outlookTagScope === 'SERIES') return TAG_HINT_OUTLOOK_SERIES
    if (event.outlookTagScope === 'EVENT') return TAG_HINT_OUTLOOK_EVENT
    return null
  }
  return (event.tags ?? []).length > 0 ? TAG_HINT_OUTLOOK_READ_ONLY : null
}
