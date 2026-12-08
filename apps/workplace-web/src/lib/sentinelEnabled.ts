// 메시지 스크롤 영역의 위쪽 sentinel 켜기 판정(WP-2550) — 컴포넌트 파일에서 분리(fast refresh 규칙).
/** 위쪽 sentinel 을 켤지(WP-2550) — 최초 위치 잡기·행 그리기가 모두 끝나고 앞 페이지가 있을 때만. */
export function isSentinelEnabled(args: { hasOlder: boolean; hasContainer: boolean; positioned: boolean; pageCount: number; contentReady: boolean }): boolean {
  return args.hasOlder && args.hasContainer && args.positioned && args.pageCount > 0 && args.contentReady
}
