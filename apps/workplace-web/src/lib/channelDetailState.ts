// 채널 화면의 「찾을 수 없음」 판정 — 채널 상세 조회 상태에서 화면 전체를 안내로 갈아치울지 정한다.
// 왜: 이미 받아 둔 상세가 있는데 다시 받기(포커스 복귀·재연결 등)가 일시적으로 실패해도 화면 전체가
// 「채널을 찾을 수 없습니다」로 바뀌던 문제(WP-2455). 일시 오류면 화면을 두고 배너로만 알린다.
// 404·403 같은 영구 4xx 와 axios 가 아닌 오류는 존재 은닉을 위해 그대로 찾을 수 없음으로 둔다.
// 받아 둔 상세가 없는 첫 조회 실패도 빈 화면에 배너만 뜨지 않도록 찾을 수 없음 + 다시 시도로 둔다.

import { isTransientRequestError } from '@/lib/api-error'

/** 채널 상세 조회 상태가 「채널을 찾을 수 없음」 안내를 보여야 하는지(WP-2455). */
export function channelDetailNotFound(s: { validId: boolean; isError: boolean; hasData: boolean; error: unknown }): boolean {
  return !s.validId || (s.isError && (!s.hasData || !isTransientRequestError(s.error)))
}
