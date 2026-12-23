// 외부 연락처 보기 방식(이름순·소속별) 저장(WP-3320) — 사용자·워크스페이스별로 이 브라우저에 남긴다.
// 페이지와 첫 진입 미리 요청이 같은 함수로 읽어야 쿼리 키가 같다.
import type { ContactSort, ContactTypeFilter } from '../types/contact'
import { readStored, writeStored } from './storageWithFallback'
import { userScopedKey } from './userScopedKey'

const STORAGE_BASE = 'contacts-external-sort'

/** 저장한 보기 방식 — 저장값이 없거나 알 수 없거나 저장소를 못 읽으면 이름순. */
export function readContactSort(userId: number, tenantId: number | null): ContactSort {
  return readStored(userScopedKey(STORAGE_BASE, { userId, tenantId })) === 'organization' ? 'organization' : 'name'
}

/** 보기 방식을 남긴다 — 저장소가 막혀 있으면 이 탭에서만 기억한다. */
export function writeContactSort(userId: number, tenantId: number | null, sort: ContactSort): void {
  writeStored(userScopedKey(STORAGE_BASE, { userId, tenantId }), sort)
}

/** 외부 보기인지 — 그룹 보기가 아닌 「외부」. 소속순·보기 전환 단추는 여기서만 쓴다. */
export function isExternalView(groupId: number | null, type: ContactTypeFilter): boolean {
  return groupId == null && type === 'EXTERNAL'
}

/** 요청에 실을 정렬 — 외부 보기에서만 저장값을 따르고 그 밖은 이름순. */
export function effectiveContactSort(groupId: number | null, type: ContactTypeFilter, saved: ContactSort): ContactSort {
  return isExternalView(groupId, type) ? saved : 'name'
}
