import { CONTACT_TYPE_FILTERS, type ContactTypeFilter } from '@/types/contact'

/** 알려진 type 필터 값인지 — 타입과 같은 목록(CONTACT_TYPE_FILTERS)으로 판정한다(WP-3240). */
function isContactTypeFilter(value: string): value is ContactTypeFilter {
  return (CONTACT_TYPE_FILTERS as readonly string[]).includes(value)
}

/**
 * 주소(?type=)·위젯 인자에서 온 값을 연락처 type 필터로 읽는다 (WP-3240).
 *
 * 왜: 형변환만 하면 알려지지 않은 값(예: 'foo', 빈 값)이 목록 요청에 그대로 실린다. 백엔드는 모르는 type 을
 * 그대로 거르는 조건으로 써 빈 목록을 돌려주고, 사이드바는 아무 보기도 선택하지 않아 「연락처가 없는」 화면처럼 보인다.
 * 알려진 값이 아니면 'ALL' 로 읽어 전체 목록을 보인다. 앞뒤 공백과 대소문자는 맞춰 준다 — AI 가 만든 위젯 인자
 * (show_contacts 의 type 은 자유 문자열)가 'member' 처럼 와도 뜻대로 거르게. 주소 자체는 고치지 않는다.
 */
export function parseContactTypeFilter(value: unknown): ContactTypeFilter {
  if (typeof value !== 'string') return 'ALL'
  const normalized = value.trim().toUpperCase()
  return isContactTypeFilter(normalized) ? normalized : 'ALL'
}
