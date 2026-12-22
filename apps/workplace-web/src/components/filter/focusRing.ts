// src/components/filter/focusRing.ts
// 필터 막대 부품(칩·「＋ 필터」 항목·모바일 칩 줄·검색 입력)이 함께 쓰는 키보드 포커스 링 클래스(WP-2471).
// 왜: 일부 단추는 outline-none 만 있거나 링이 없어 키보드로 이동해도 어디에 초점이 있는지 보이지 않았다.
// shadcn Button 의 링(border-ring · ring-ring · 3px)과 같은 값으로 맞춰 한 화면에서 단추마다 링이 달라 보이지 않게 한다.
// 링 하나로만 초점을 보이는 단추용 링 색에는 알파를 얹지 않는다 — 알파를 얹으면 배경 대비가 3:1 아래로 떨어진다(WP-3186).
// FILTER_FOCUS_WITHIN_RING 은 label 테두리를 원색 border-ring 으로 바꾸는 것이 초점 표시라 반투명 링(덧댐)을 그대로 둔다.
// border-ring 은 테두리가 있는 칩(「더 보기」·모바일 칩)에서 링과 함께 테두리 색을 바꾼다 — 테두리 없는 단추에는 보이지 않는다.

/** 단추용 — 키보드로 초점이 올 때만(focus-visible) 3px 링을 그리고 기본 outline 은 끈다. 마우스 클릭에는 링이 남지 않는다. */
export const FILTER_FOCUS_RING = 'outline-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]';

/**
 * 안쪽에 그리는 단추용 — 가로 스크롤 칩 줄(overflow-x-auto 가 세로도 잘라낸다)이나 시트 가장자리처럼 바깥 링이 잘리는 자리에서 쓴다.
 * 음수 여백으로 링 자리를 만들면 이웃 줄의 터치 영역을 가리므로, 링을 단추 안쪽으로 그려 여백이 필요 없게 한다(WP-2471 리뷰 후속).
 */
export const FILTER_FOCUS_RING_INSET = `${FILTER_FOCUS_RING} focus-visible:ring-inset`;

/** 입력을 품은 label 용 — 안쪽 input 이 초점을 받으면 label 테두리를 링 색으로 바꾸고 3px 링을 그린다(input 자체는 outline-none). */
export const FILTER_FOCUS_WITHIN_RING = 'focus-within:ring-ring/50 focus-within:ring-[3px] focus-within:border-ring';
