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

/**
 * `#` 아이콘 옆에 쓸 채널 이름 — 이름이 `#` 으로 시작하면 그 `#` 하나를 뗀다.
 *
 * 사이드바·홈 대화 위젯·채널 둘러보기·보내기 받는 곳 목록은 이름 앞에 `#` 아이콘을 그려, 「#공지」 이름이 `##공지` 처럼 읽혔다
 * (WP-2581 리뷰 후속). `# 공지` 처럼 # 뒤 공백도 함께 뗀다. 떼고 나면 비는 이름(`#`·`# `)은 그대로 둔다 — 빈 칸보다 원래 이름이 낫다.
 */
export function channelBareName(name: string | null | undefined): string {
  const n = name ?? ''
  if (!n.startsWith('#')) return n
  const bare = n.slice(1).trimStart()
  return bare ? bare : n
}
