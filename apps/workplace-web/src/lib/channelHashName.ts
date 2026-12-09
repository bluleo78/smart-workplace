/**
 * 채널 이름 앞에 표시용 `#` 을 붙인다.
 *
 * 채널 만들기가 `#` 으로 시작하는 이름을 허용해, 화면이 무조건 `#` 을 덧붙이면 `##이름` 으로 보였다(WP-2581).
 * 이미 `#` 으로 시작하면 그대로 두고, 아니면 한 번만 붙인다. DM 이름·이슈 번호에는 쓰지 않는다.
 * separator — `#` 과 이름 사이 글자(검색 결과·탭 제목은 「# 이름」 처럼 띄어 쓴다).
 */
export function channelHashName(name: string | null | undefined, separator = ''): string {
  // 타입은 string 이어도 DM 상세처럼 실행 중 이름이 비어 오는 자리가 있다 — 예전 `#${name}` 처럼 깨지지 않게 빈 이름으로 본다.
  const n = name ?? ''
  return n.startsWith('#') ? n : `#${separator}${n}`
}
