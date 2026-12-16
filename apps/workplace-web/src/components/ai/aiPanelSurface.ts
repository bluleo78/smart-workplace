// src/components/ai/aiPanelSurface.ts
// WP-54: "AI 표면"(사이드 패널·AI 칩과 거기서 연 포털 레이어) 판별과 페이지 영역 inert 처리 공용 유틸.
// useAiPanelAwareDialog(엔티티 다이얼로그)와 AISidePanel/AppLayout 이 같은 규칙을 공유하도록 한곳에 둔다.

/** DOM 표식 — 사이드 패널 루트·AI 칩처럼 React 트리상 패널 밖이거나 패널 자체인 AI 표면. */
export const AI_PANEL_SELECTOR = '[data-ai-panel]';

/**
 * 오른쪽 도킹 칸 표식(WP-1505 RightDock) — 도움말 패널과 AI 옆 패널을 함께 담는 칸. AI 패널이 아직 없어도(열 때 불러와 뒤늦게 그려진다)
 * 칸 자체는 inert 하지 않고 안으로 내려가 AI 가 아닌 형제(도움말)만 inert 한다 — 칸을 통째로 막으면 나중에 그려진 AI 패널까지 막힌다.
 */
export const AI_DOCK_SELECTOR = '[data-ai-dock]';

/** 도움말 패널 표식 — 패널이 포털로 그리는 것(⌄ 목록·그림 확대)도 달아 패널 안으로 친다. */
export const HELP_PANEL_SELECTOR = '[data-help-panel]';

/** 「패널에 속함」 — 도움말 패널 또는 AI 표면. 이 안의 대화상자·단추는 화면(페이지) 것이 아니다. */
export const PANEL_SURFACE_SELECTOR = `${HELP_PANEL_SELECTOR}, ${AI_PANEL_SELECTOR}`;

/**
 * 「페이지가 아닌 곳」 — 도움말 패널·AI 표면·오른쪽 도킹 칸·「?」 단추·대화상자 흐린 막.
 * 여기서 일어난 포커스·클릭은 화면 칸을 만진 것이 아니라 도움말·AI 를 쓰는 것이라 도움말 신호(useHelpContextSignals)에서 무시한다.
 */
export const NON_PAGE_SELECTOR = `${PANEL_SURFACE_SELECTOR}, ${AI_DOCK_SELECTOR}, [data-help-trigger], [data-slot="dialog-overlay"]`;

/** 요소가 페이지가 아닌 곳(NON_PAGE_SELECTOR) 안인가. */
export function isNonPageSurface(el: Element): boolean {
  return el.closest(NON_PAGE_SELECTOR) !== null;
}

/**
 * 상단 가운데 틀(AI 칩·검색·「?」) 표식 — 앱 셸 페이지 영역 안(레일과 본문 사이)에 그려지지만 페이지가 아니라 도움말·AI 를 쓰는 자리라
 * 페이지 영역 inert 대상에서 뺀다(WP-2925) — body 직속 포털이던 때처럼, 떠 있는 틀의 칩·검색·「?」는 다이얼로그가 열려 있어도 쓸 수 있다.
 * 헤더 넣기(docked) 동안 단추는 본문 헤더 안으로 옮겨 가 본문과 함께 inert 된다 — WP-2925 전과 같은 동작이다.
 */
export const TOP_CENTER_FRAME_SELECTOR = '[data-ai-chip]';

/** 앱 셸의 페이지 영역 컨테이너 표식 — 자식 중 AI 패널이 아닌 것(AppRail·main)이 inert 대상. */
export const AI_PAGE_ROOT_SELECTOR = '[data-ai-page-root]';

// 사이드 패널 React 트리 안에서 발생한 네이티브 이벤트 모음.
// 왜: 패널에서 연 Tooltip/DropdownMenu/AlertDialog 등은 body 로 포털돼 DOM 상 패널 밖이지만,
// React 합성 이벤트는 포털을 넘어 React 트리(=패널)로 전파된다. 패널 루트가 capture 단계에서 원본 이벤트를
// 기록해 두면, 포털 레이어마다 data-ai-panel 을 달지 않아도 "패널에서 온 상호작용"으로 판별된다.
// (React 는 포털 컨테이너(body)에서 먼저 디스패치하므로 document 에 붙은 Radix outside 리스너보다 앞선다.)
const panelEvents = new WeakSet<Event>();

/** AISidePanel 루트의 onPointerDownCapture/onFocusCapture 에서 호출 — 원본 이벤트를 패널 발로 기록. */
export function markAiPanelEvent(e: { nativeEvent: Event }): void {
  panelEvents.add(e.nativeEvent);
}

/** Radix outside 이벤트(CustomEvent, detail.originalEvent)가 AI 표면에서 비롯됐는지. */
export function isAiPanelInteraction(e: Event): boolean {
  const original = (e as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent;
  if (original && panelEvents.has(original)) return true;
  return isInAiPanelDom(e.target);
}

/** 대상이 DOM 상 AI 표면 내부인지 — Element 가 아닐 수 있어(document 등) 가드한다. */
export function isInAiPanelDom(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(AI_PANEL_SELECTOR) !== null;
}

/** inert 하지 않고 건너뛸 페이지 영역 자식 — AI 표면과 상단 가운데 틀. */
const INERT_SKIP_SELECTOR = `${AI_PANEL_SELECTOR}, ${TOP_CENTER_FRAME_SELECTOR}`;

/**
 * 페이지 영역(앱 셸 컨테이너의 AI 패널 외 자식)에 inert 를 걸고, 해제 함수를 돌려준다.
 * non-modal 다이얼로그에서 Tab 이 흐린 페이지로 새거나 보조기기가 페이지를 읽는 것을 막는다.
 * 다이얼로그 포털·dim 은 body 직속이라 대상이 아니고, 상단 가운데 틀(TOP_CENTER_FRAME_SELECTOR)은 셸 안에 있어도 건너뛴다. 원래 inert 였던 요소는 건드리지 않는다.
 */
export function inertPageArea(): () => void {
  const root = document.querySelector(AI_PAGE_ROOT_SELECTOR);
  if (!root) return () => {};
  // AI 표면을 품은 자식(모바일 셸 → 셸 루트의 AI 시트 레이어, WP-191)은 통째로 inert 하면 AI 까지 막히므로
  // 그 안으로 내려가 AI 표면이 아닌 형제만 inert 한다. 데스크톱은 AI 패널이 root 직속이라 기존과 같다.
  const targets: HTMLElement[] = [];
  const collect = (parent: Element) => {
    for (const el of Array.from(parent.children)) {
      if (!(el instanceof HTMLElement) || el.matches(INERT_SKIP_SELECTOR)) continue;
      if (el.matches(AI_DOCK_SELECTOR) || el.querySelector(AI_PANEL_SELECTOR)) collect(el);
      else if (!el.inert) targets.push(el);
    }
  };
  collect(root);
  targets.forEach((el) => {
    el.inert = true;
  });
  return () =>
    targets.forEach((el) => {
      el.inert = false;
    });
}
