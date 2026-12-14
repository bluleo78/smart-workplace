/**
 * 연락처 즐겨찾기(별) 토글 단추의 공용 크기·모양 클래스 (WP-2854).
 *
 * 목록 행(24×24)과 상세 머리(28×28)가 따로 크기를 정해 갈라져 있었다. 디자인 가이드 07 §2.12 의
 * 클릭 타깃 32×32 로 한 크기에 맞추려고 한곳에 둔다. 별 아이콘 크기와 보임·hover 규칙은
 * 쓰는 쪽(목록: 투명도 분기, 상세: hover 배경)이 각자 덧붙인다.
 */
export const FAVORITE_TOGGLE_CLASS = 'inline-flex size-8 shrink-0 items-center justify-center rounded'
