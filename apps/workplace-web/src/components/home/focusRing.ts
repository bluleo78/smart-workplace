// src/components/home/focusRing.ts
// 홈 대시보드 계열이 함께 쓰는 키보드 포커스 링 클래스(WP-2923).
// 왜: 링 색에 알파 50% 를 얹어 라이트에서 카드 대비 2.05:1 로 디자인 기준(배경 대비 3:1)에 못 미쳤다.
// 알파 없이 --ring 원색을 쓰면 6개 테마 모두 4.3:1 이상(focusRingTokens.test 가 고정)이고, shadcn Button 링과 같은 톤이라 한 화면에서 링 밝기가 갈리지 않는다.
export const HOME_FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
