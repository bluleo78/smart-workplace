// 연락처 백엔드 DTO 와 1:1 매칭되는 TS 타입.

export type ContactType = 'MEMBER' | 'EXTERNAL'
// 연락처 목록 type 필터 값 — 타입과 실행 중 판정(parseContactTypeFilter)이 이 목록 하나를 함께 쓴다(WP-3240).
export const CONTACT_TYPE_FILTERS = ['ALL', 'MEMBER', 'EXTERNAL', 'FAVORITE'] as const
export type ContactTypeFilter = (typeof CONTACT_TYPE_FILTERS)[number]
export type ContactVisibility = 'SHARED' | 'PERSONAL'
// 연락처 목록 정렬(WP-3320) — organization 은 외부 연락처를 소속순으로 받는다.
export type ContactSort = 'name' | 'organization'

export interface ContactSummary {
  type: ContactType
  id: number
  name: string
  email: string | null
  title: string | null
  organization: string | null
  isFavorite: boolean
}

export interface ContactPage {
  items: ContactSummary[]
  nextCursor: string | null
  hasMore: boolean
}

export interface MemberDetail {
  id: number
  username: string
  name: string
  email: string | null
  title: string | null
  kind: string
  groups: string[]
  isFavorite: boolean
}

export interface ExternalContactDetail {
  id: number
  name: string
  email: string | null
  phone: string | null
  organization: string | null
  title: string | null
  notes: string | null
  visibility: ContactVisibility
  editable: boolean
  isFavorite: boolean
  createdAt: string
  updatedAt: string
}

// 외부 연락처의 소속·직책 후보 — 백엔드 ContactFacets 와 1:1.
export interface ContactFacets {
  organizations: string[]
  titles: string[]
  /** 소속별 인원 수(소속순, 소속 없음은 organization null 로 맨 끝) — 소속 칩 옵션(WP-3320). */
  organizationCounts: { organization: string | null; count: number }[]
}

// 외부 연락처 생성/수정 요청 바디 (백엔드 ExternalContactRequest 와 1:1).
export interface ExternalContactRequest {
  name: string
  email: string
  phone: string
  organization: string
  title: string
  notes: string
  visibility: ContactVisibility
}

// 외부 연락처 부분 수정 요청 바디 (백엔드 UpdateExternalContactRequest) — 생략한 필드는 현재 값을 유지한다(#839).
// 폼은 이메일이 저장된 값 그대로면 뺀다(WP-2837 리뷰 후속).
export type UpdateExternalContactRequest = Omit<ExternalContactRequest, 'email'> & { email?: string }
