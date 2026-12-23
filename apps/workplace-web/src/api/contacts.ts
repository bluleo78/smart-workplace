// 연락처 REST API client. 모든 함수는 AxiosResponse 반환 — 호출처에서 .data unwrap.

import type {
  ContactFacets,
  ContactPage,
  ContactType,
  ContactTypeFilter,
  ExternalContactDetail,
  ExternalContactRequest,
  MemberDetail,
  UpdateExternalContactRequest,
} from '../types/contact'
import { client } from './client'

export const contactsApi = {
  // 멤버+외부 통합 목록/검색. cursor 없으면 첫 페이지. organization(여럿이면 OR)·title 은 외부 전용 조건(정확 일치).
  list: (params: {
    search?: string
    type?: ContactTypeFilter
    favorite?: boolean
    organization?: string[]
    title?: string
    /** 생략 = 이름순. organization 이면 외부 연락처를 소속순으로(WP-3320). */
    sort?: 'organization'
    /** true 면 검색어가 외부 연락처의 소속·직책에도 맞는다(WP-3320). */
    matchProfile?: boolean
    cursor?: string
    /** 한 페이지 건수(생략 시 서버 기본 30, 최대 100) — 모바일 홈 타일 요약처럼 앞 몇 명만 필요할 때(WP-160). */
    limit?: number
  }, signal?: AbortSignal) =>
    // organization 은 `organization=a&organization=b` 로 보낸다 — 쉼표가 든 소속이 쪼개지지 않게(WP-3320).
    client.get<ContactPage>('/contacts', { params, signal, paramsSerializer: { indexes: null } }),

  // 외부 연락처의 소속·직책 distinct 목록과 소속별 인원 수.
  getFacets: () => client.get<ContactFacets>('/contacts/facets'),

  getMember: (userId: number) => client.get<MemberDetail>(`/contacts/members/${userId}`),

  getExternal: (id: number) => client.get<ExternalContactDetail>(`/contacts/external/${id}`),

  // 외부 연락처 생성 — 201 + 생성된 상세. 동일 이름+이메일 존재 시 409(소프트 경고) — force=true 로 강행 저장(#790).
  createExternal: (body: ExternalContactRequest, force = false) =>
    client.post<ExternalContactDetail>('/contacts/external', body, { params: { force } }),

  // 외부 연락처 수정. 서버는 부분 수정(생략=유지, ""=비우기, #839). 폼은 전 필드를 보내되 저장된 값 그대로인 이메일은 뺀다(WP-2837).
  // force 의미는 createExternal 과 동일.
  updateExternal: (id: number, body: UpdateExternalContactRequest, force = false) =>
    client.patch<ExternalContactDetail>(`/contacts/external/${id}`, body, { params: { force } }),

  // 외부 연락처 삭제 — 204.
  deleteExternal: (id: number) => client.delete<void>(`/contacts/external/${id}`),

  // 즐겨찾기 추가 — 201/204.
  addFavorite: (body: { targetType: ContactType; targetId: number; originId?: string }) =>
    client.post<void>('/contacts/favorites', body),

  // 즐겨찾기 해제 — 204. axios delete 바디는 { data } 옵션으로 전달.
  removeFavorite: (body: { targetType: ContactType; targetId: number; originId?: string }) =>
    client.delete<void>('/contacts/favorites', { data: body }),
}
