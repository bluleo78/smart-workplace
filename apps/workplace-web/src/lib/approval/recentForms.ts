// 최근 쓴 결재 양식 기억(WP-3399) — 양식 고르기 화면의 「최근 쓴 양식」. 이 브라우저에만, 사용자·워크스페이스별로 둔다.
// 저장소가 막혀도 탭 안에서는 기억한다(storageWithFallback).
import { readStored, writeStored } from '../storageWithFallback'
import { type StorageOwner, userScopedKey } from '../userScopedKey'

export const MAX_RECENT_FORMS = 3

const BASE = 'approval-recent-forms'

/** 최근 쓴 양식 id(최신 먼저). 주인이 없거나 기록이 깨졌으면 빈 목록, 숫자가 아니거나 겹친 항목은 버린다. */
export function readRecentForms(owner: StorageOwner | null): number[] {
  if (!owner) return []
  try {
    const parsed: unknown = JSON.parse(readStored(userScopedKey(BASE, owner)) ?? '[]')
    if (!Array.isArray(parsed)) return []
    const ids = parsed.filter((v): v is number => Number.isInteger(v))
    return [...new Set(ids)].slice(0, MAX_RECENT_FORMS)
  } catch {
    return []
  }
}

/** 양식을 맨 앞에 기록한다 — 같은 양식은 하나로, 상한을 넘으면 오래된 것부터 버린다. 주인이 없으면 아무것도 하지 않는다. */
export function rememberRecentForm(owner: StorageOwner | null, formId: number): void {
  if (!owner) return
  const next = [formId, ...readRecentForms(owner).filter((id) => id !== formId)].slice(0, MAX_RECENT_FORMS)
  writeStored(userScopedKey(BASE, owner), JSON.stringify(next))
}
