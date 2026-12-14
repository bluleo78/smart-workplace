// 이벤트 전파 차단 공용 도우미 — 행(링크·버튼·DnD 리스너를 가진 요소) 안에 놓인 메뉴·카드가 부모로 이벤트를 올리지 않게 한다.
// 왜: 메뉴·확인 창이 포털이어도 React 이벤트는 부모 트리로 올라와 행이 열리거나 행 단축키·우클릭 메뉴가 끼어든다.
// 막는 것은 React 전파뿐이라 브라우저 기본 동작(기본 컨텍스트 메뉴 등)은 그대로다.
import type { SyntheticEvent } from 'react';

/** 이벤트가 부모(React 트리)로 올라가지 않게 한다. */
export const stop = (e: SyntheticEvent) => e.stopPropagation();

/** 행 안에 놓인 요소의 감싸는 쪽에 펼쳐 붙이는 속성 — click·keydown·contextmenu 전파를 막는다. */
export const stopPropagationProps = { onClick: stop, onKeyDown: stop, onContextMenu: stop };
