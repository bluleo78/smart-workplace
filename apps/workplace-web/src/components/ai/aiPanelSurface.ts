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

/**
 * 앱 셸 밖에 떠 있는 창(메일 쓰기 창·드라이브 업로드 패널)을 감싼 칸 표식 — 늘 그려 두는 칸이라 나중에 열린 창도 함께 막힌다.
 * 페이지 영역 밖이라 위 표식으로는 막히지 않는다. 막힌 동안 보이지 않게 하는 것은 칸의 `inert:invisible` 클래스가 한다.
 */
export const SHELL_FLOATING_SELECTOR = '[data-shell-floating]';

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

/** Radix outside 이벤트(CustomEvent)를 일으킨 원본 이벤트. */
export const originalEventOf = (e: Event) => (e as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent;

/** Radix outside 이벤트가 AI 표면에서 비롯됐는지. */
export function isAiPanelInteraction(e: Event): boolean {
  const original = originalEventOf(e);
  if (original && panelEvents.has(original)) return true;
  return isInAiPanelDom(e.target);
}

/** 대상이 DOM 상 AI 표면 내부인지 — Element 가 아닐 수 있어(document 등) 가드한다. */
export function isInAiPanelDom(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(AI_PANEL_SELECTOR) !== null;
}

/** inert 하지 않고 건너뛸 페이지 영역 자식 — AI 표면과 상단 가운데 틀. */
const INERT_SKIP_SELECTOR = `${AI_PANEL_SELECTOR}, ${TOP_CENTER_FRAME_SELECTOR}`;

/** 살아 있는 inert 잠금 하나 — 도킹 칸 안에서 고른 대상(dockTargets)은 keepDock 동안 풀어야 해서 따로 기억한다. */
interface InertLock {
  keepDock: boolean;
  blockFloating: boolean;
  targets: HTMLElement[];
  dockTargets: HTMLElement[];
}

/** 모듈 전체의 살아 있는 잠금 — 겹친 대화상자(바깥 창의 보통 잠금 + 안쪽 창의 keepDock)가 서로를 알아야 한다. */
const inertLocks = new Set<InertLock>();

/** 살아 있는 잠금 중 이 표시를 켠 것이 하나라도 있는가. */
const hasLock = (flag: 'keepDock' | 'blockFloating') => Array.from(inertLocks).some((lock) => lock[flag]);

/**
 * 살아 있는 잠금이 막고 있는 요소인가 — 겹친 잠금이 같은 요소를 함께 쥐게 한다(WP-3538).
 * 파일 창 위에 연 통합 검색처럼 먼저 건 쪽이 먼저 풀려도, 남은 잠금이 쥔 요소는 풀지 않는다.
 */
const isHeld = (el: HTMLElement) => {
  const dockOpen = hasLock('keepDock');
  return Array.from(inertLocks).some((lock) => lock.targets.includes(el) || (!dockOpen && lock.dockTargets.includes(el)));
};

/** 떠 있는 창 칸을 살아 있는 잠금에 맞춘다 — 막는 잠금이 하나라도 있으면 막고, 마지막 것이 풀리면 푼다. */
const syncFloating = () =>
  setInert(Array.from(document.querySelectorAll<HTMLElement>(SHELL_FLOATING_SELECTOR)), hasLock('blockFloating'));

/** 도움말 패널(포털 메뉴 포함)·도킹 칸. */
const HELP_SURFACE_SELECTOR = `${HELP_PANEL_SELECTOR}, ${AI_DOCK_SELECTOR}`;

/** keepDock 창을 닫지 않는 곳 — 도움말 패널(포털 메뉴 포함)·도킹 칸·「?」. */
const KEPT_DOCK_SELECTOR = `${HELP_SURFACE_SELECTOR}, [data-help-trigger]`;

const isInKeptDock = (target: EventTarget | null) => target instanceof Element && target.closest(KEPT_DOCK_SELECTOR) !== null;

// keepDock 잠금이 사는 동안 위 자리에서 시작한 pointerdown 모음.
// 왜: 터치면 Radix 가 바깥 판정을 click 까지 미루는데, 그 전에 React 가 탭을 처리해 누른 항목이 지워지면(목차·검색 결과·링크·「뒤로」)
// 판정 시점의 대상은 패널 밖에 떨어져 closest 가 닿지 않는다 — 누르는 순간(DOM 에 붙어 있을 때) 정해 둔다.
const keptDockPresses = new WeakSet<Event>();

/** document capture — Radix 의 바깥 pointerdown 리스너(bubble)보다 먼저 돈다. 고정 참조라 여러 번 붙여도 하나다. */
const recordKeptDockPress = (e: Event) => {
  if (isInKeptDock(e.target)) keptDockPresses.add(e);
};

const setInert = (elements: HTMLElement[], inert: boolean) =>
  elements.forEach((el) => {
    el.inert = inert;
  });

/**
 * 페이지 영역(앱 셸 컨테이너의 AI 패널 외 자식)에 inert 를 걸고, 해제 함수를 돌려준다.
 * non-modal 다이얼로그에서 Tab 이 흐린 페이지로 새거나 보조기기가 페이지를 읽는 것을 막는다.
 * 다이얼로그 포털·dim 은 body 직속이라 대상이 아니고, 상단 가운데 틀(TOP_CENTER_FRAME_SELECTOR)은 셸 안에 있어도 건너뛴다. 잠금 밖에서 원래 inert 였던 요소는 건드리지 않는다.
 *
 * keepDock(WP-3507, 도움말 옆으로 비켜서는 창): 도킹 칸을 통째로 건너뛰고, 전체 화면 AI 는 창에 덮여 있으므로 그것을 품은 본문을 통째로 막는다.
 * keepDock 잠금이 하나라도 살아 있으면 다른 잠금이 도킹 칸 안에 건 inert 도 풀고, 마지막 keepDock 잠금이 풀리면 되돌린다.
 *
 * blockFloating(WP-3630): 셸 밖에 떠 있는 창(SHELL_FLOATING_SELECTOR)도 막는다 — 쓰기 창이 도움말을 가리거나 포커스가 덮인 창으로 새지 않게.
 */
export function inertPageArea({ keepDock = false, blockFloating = false }: { keepDock?: boolean; blockFloating?: boolean } = {}): () => void {
  const lock: InertLock = { keepDock, blockFloating, targets: [], dockTargets: [] };
  // AI 표면을 품은 자식(모바일 셸 → 셸 루트의 AI 시트 레이어, WP-191)은 통째로 inert 하면 AI 까지 막히므로
  // 그 안으로 내려가 AI 표면이 아닌 형제만 inert 한다. 데스크톱은 AI 패널이 root 직속이라 기존과 같다.
  const collect = (parent: Element, inDock: boolean) => {
    for (const el of Array.from(parent.children)) {
      if (!(el instanceof HTMLElement) || el.matches(INERT_SKIP_SELECTOR)) continue;
      if (el.matches(AI_DOCK_SELECTOR)) {
        if (!keepDock) collect(el, true);
      } else if (!keepDock && el.querySelector(AI_PANEL_SELECTOR)) collect(el, inDock);
      else if (!el.inert || isHeld(el)) (inDock ? lock.dockTargets : lock.targets).push(el);
    }
  };
  const root = document.querySelector(AI_PAGE_ROOT_SELECTOR);
  if (root) collect(root, false);
  inertLocks.add(lock);
  if (keepDock) document.addEventListener('pointerdown', recordKeptDockPress, true);
  setInert(lock.targets, true);
  if (keepDock) inertLocks.forEach((other) => setInert(other.dockTargets, false));
  else if (!hasLock('keepDock')) setInert(lock.dockTargets, true);
  if (blockFloating) syncFloating();
  return () => {
    // 먼저 집합에서 빼고 자기 대상 중 다른 잠금이 쥐지 않은 것을 푼다 — 두 번 불려도 다른 잠금을 건드리지 않는다.
    if (!inertLocks.delete(lock)) return;
    setInert([...lock.targets, ...lock.dockTargets].filter((el) => !isHeld(el)), false);
    if (blockFloating) syncFloating();
    if (keepDock && !hasLock('keepDock')) {
      document.removeEventListener('pointerdown', recordKeptDockPress, true);
      inertLocks.forEach((other) => setInert(other.dockTargets, true));
    }
  };
}

/** 도움말 옆으로 비켜서는 창(keepDock)이 있는 동안, 이 바깥 상호작용이 도킹 칸·도움말·「?」에서 왔는지 — 어떤 창도 닫지 않는다. */
export function isKeptDockInteraction(e: Event): boolean {
  if (!hasLock('keepDock')) return false;
  // originalEvent 는 터치에서도 처음의 pointerdown 이다. 포커스 이동(focusin)은 미루지 않고 바로 판정해 대상이 붙어 있다.
  const original = originalEventOf(e);
  return (original !== undefined && keptDockPresses.has(original)) || isInKeptDock(e.target);
}

/** 대상이 도움말 표면·도킹 칸 안인지 — AI 표면은 호출부가 먼저 거른다. */
export function isInHelpSurface(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(HELP_SURFACE_SELECTOR) !== null;
}
