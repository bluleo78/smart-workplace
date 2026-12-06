// src/components/filter/focusRing.ts
// 필터 막대 부품(칩·「＋ 필터」 항목·모바일 칩 줄·검색 입력)이 함께 쓰는 키보드 포커스 링 클래스(WP-2471).
// 왜: 일부 단추는 outline-none 만 있거나 링이 없어 키보드로 이동해도 어디에 초점이 있는지 보이지 않았다.
// shadcn Button 의 링(ring-ring/50 · 3px)과 같은 값으로 맞춰 한 화면에서 단추마다 링이 달라 보이지 않게 한다.

/** 단추용 — 키보드로 초점이 올 때만(focus-visible) 3px 링을 그리고 기본 outline 은 끈다. 마우스 클릭에는 링이 남지 않는다. */
export const FILTER_FOCUS_RING = 'outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]';

/** 입력을 품은 label 용 — 안쪽 input 이 초점을 받으면 label 테두리를 링 색으로 바꾸고 3px 링을 그린다(input 자체는 outline-none). */
export const FILTER_FOCUS_WITHIN_RING = 'focus-within:ring-ring/50 focus-within:ring-[3px] focus-within:border-ring';
