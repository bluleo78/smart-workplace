// 연락처 목록 행의 키·보조 글·소속별 묶기(WP-3320) — 화면과 떼어 둔 순수 함수.
import type { ContactSummary } from '../types/contact'
import { groupConsecutive } from './groupConsecutive'

/** 연락처 행의 고유 키 — 멤버·외부 연락처는 id 공간이 달라 종류를 함께 쓴다. 합본 중복 거르기와 React key 가 같은 규칙을 쓰게 한곳에 둔다(WP-2898). */
export const contactRowKey = (c: Pick<ContactSummary, 'type' | 'id'>) => `${c.type}-${c.id}`

/** 소속 값 — 공백뿐이면 「소속 없음」(null). 글자가 있으면 원문 그대로(서버 인원 수 키와 같게). */
export const organizationOf = (c: Pick<ContactSummary, 'organization'>): string | null =>
  c.organization?.trim() ? c.organization : null

/**
 * 이름 옆 보조 글 — 외부는 「소속 · 직책」(빈 값은 뺀다), 멤버는 직책.
 * 소속별 보기(grouped)는 소속이 제목 줄에 있으므로 직책만 둔다.
 */
export function contactMeta(c: ContactSummary, grouped: boolean): string {
  const parts = c.type === 'EXTERNAL' && !grouped ? [c.organization, c.title] : [c.title]
  return parts.filter((p): p is string => !!p?.trim()).join(' · ')
}

/** 연속한 같은 소속을 묶는다 — 서버가 소속순으로 주므로 순서를 바꾸지 않아 페이지가 이어져도 제목이 하나다. */
export function groupByOrganization(items: ContactSummary[]): { organization: string | null; items: ContactSummary[] }[] {
  // 빈 문자열은 「소속 없음」 — organizationOf 는 빈 문자열을 돌려주지 않는다.
  return groupConsecutive(items, (c) => organizationOf(c) ?? '').map(({ label, entries }) => ({
    organization: label || null,
    items: entries,
  }))
}
