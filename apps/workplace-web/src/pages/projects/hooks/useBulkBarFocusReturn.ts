// 일괄 작업 바가 사라질 때 초점을 목록 안에 남긴다(WP-3663, WCAG 2.4.3).
// 왜: 「선택 해제」·일괄 처리로 선택이 비면 바가 통째로 빠지고, 바 안 단추에 있던 초점이 body 로 떨어져
// 키보드·스크린리더 사용자의 다음 Tab 이 화면 처음부터 시작했다.
// 바보다 오래 사는 목록 컴포넌트에서 부른다 — 목록이 비면 바도 함께 언마운트되므로 바 안에서는 빈 상태로 옮길 수 없다.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { tryFocus } from '@/components/overlay/useMenuFocusReturn';
import { focusRow } from '@/hooks/useListFocusRescue';
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit';

import { useDeletedRowFocus } from './useDeletedRowFocus';

/** 닫히는 애니메이션 중인 확인 창·바텀 시트 — 사라질 때까지 초점을 쥐고 있다가 지워지며 body 로 떨어뜨린다. */
const CLOSING_DIALOG = '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"]';
/** 바가 연 메뉴·확인 창·바텀 시트 — 여기 있던 초점도 바의 것이다. */
const BAR_OVERLAY = '[data-bulk-overlay], [data-testid="bulk-status-picker"], [data-testid="bulk-assignee-picker"]';

/** 화면(가장 가까운 스크롤 칸, 없으면 창)에서 벗어난 거리 — 0 이면 보인다. */
function distanceFromView(el: HTMLElement): number {
  let view = { top: 0, bottom: window.innerHeight };
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if (overflowY === 'auto' || overflowY === 'scroll') {
      view = box.getBoundingClientRect();
      break;
    }
  }
  const rect = el.getBoundingClientRect();
  return Math.max(view.top - rect.top, rect.bottom - view.bottom, 0);
}

/** 그 요소에 스크롤 없이 초점을 줬으면 true — 없거나 초점을 못 받으면 false 라 다음 후보로 넘어간다. */
const focusIfVisible = (el: HTMLElement | null) => el != null && tryFocus([el]);

/**
 * @param listRoot 목록 영역 — 결과가 비어 빈 상태를 그린 때는 그 요소, 스켈레톤 중에는 null.
 * @param selected 선택된 이슈 번호 — 바가 빠진 뒤 골랐던 행을 찾는 데 쓴다.
 * @returns 바 요소의 ref 콜백. 바가 빠지면 전체선택 → 골랐던 행 체크박스 → 목록 영역 순으로 초점을 옮긴다.
 *   키보드로 다룬 때만 옮긴다. 초점이 살아 있거나(사용자가 다른 곳에 있음) 마지막 초점이 바·바의 창 밖이었으면 건드리지 않는다 —
 *   행 ⋯ 메뉴로 선택 전체를 바꾼 때는 그 메뉴의 초점 복귀가 새로 그려진 행을 따라가므로 끼어들면 안 된다.
 *   옮긴 뒤 목록 영역이 바뀌어(표 → 빈 상태) 다시 잃으면 새 영역으로 옮긴다.
 */
export function useBulkBarFocusReturn(listRoot: HTMLElement | null, selected: ReadonlySet<number>) {
  const barRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef(listRoot);
  const pickedRef = useRef<ReadonlySet<number>>(selected);
  const timerRef = useRef<number | undefined>(undefined);
  // 마지막으로 초점을 받은 곳이 바(또는 바가 연 창)인지.
  const ownedRef = useRef(false);
  // 마지막 입력이 마우스·터치인지 — 그러면 옮기지 않는다. 마우스로 누른 뒤 체크박스에 초점이 가면 Space 가 다시 전체선택하고
  // "/" 같은 단축키가 입력칸으로 보고 무시하며, 처리 중 빈 곳을 누른 사용자를 목록으로 끌어온다.
  const pointerRef = useRef(false);
  // 기다림(목록 영역·닫히는 창)이나 옮긴 초점의 지켜보기를 푸는 함수 — 있으면 목록 영역이 바뀔 때 다시 판정한다.
  const releaseRef = useRef<(() => void) | null>(null);
  // 행 체크박스로 옮긴 뒤 그 행이 재조회에서 빠지면 이웃으로 옮긴다.
  const watchRow = useDeletedRowFocus(listRoot);

  // ref cleanup 은 레이아웃 효과보다 먼저 돈다 — 선택이 비는 커밋에서도 직전 번호가 남아 있다.
  useLayoutEffect(() => {
    rootRef.current = listRoot;
    if (selected.size > 0) pickedRef.current = selected;
  }, [listRoot, selected]);

  const release = useCallback(() => {
    releaseRef.current?.();
    releaseRef.current = null;
  }, []);

  /** 사용자가 다른 곳으로 가거나 누르면 끝낸다 — 그 뒤 목록이 바뀌어도 초점을 끌어오지 않는다. */
  const watchUser = useCallback(() => {
    const placed = document.activeElement;
    const listeners = new AbortController();
    const leave = (e: Event) => {
      if (e.type === 'pointerdown' || e.target !== placed) release();
    };
    for (const type of ['focusin', 'pointerdown']) {
      document.addEventListener(type, leave, { capture: true, signal: listeners.signal });
    }
    releaseRef.current = () => listeners.abort();
  }, [release]);

  /**
   * blocked 가 풀릴 때까지 기다렸다 then 을 부른다(닫히는 창·새로 고치는 중인 목록).
   * 기다리는 사이 사용자가 다른 곳을 누르면(cancelOn 에 focusin 을 주면 초점을 옮겨도) 그만둔다.
   */
  const waitWhile = useCallback(
    (blocked: () => boolean, attribute: string, then: () => void, cancelOn: string[] = ['pointerdown']) => {
      const observer = new MutationObserver(() => {
        if (blocked()) return;
        release();
        // 창의 초점 복귀 타이머(Radix)가 먼저 돌게 미룬다.
        timerRef.current = window.setTimeout(then, 0);
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: [attribute] });
      const pressed = new AbortController();
      for (const type of cancelOn) document.addEventListener(type, release, { capture: true, signal: pressed.signal });
      releaseRef.current = () => {
        pressed.abort();
        observer.disconnect();
      };
    },
    [release],
  );

  const restore = useCallback(
    function restore() {
      release();
      // 바가 다시 생겼으면 할 일이 없다.
      if (barRef.current || !ownedRef.current || pointerRef.current) return;
      const dialog = document.activeElement?.closest(CLOSING_DIALOG);
      if (dialog) {
        // 응답이 창 닫힘보다 빠르면 아직 창 안에 초점이 있다 — 창이 지워지거나 다시 열리면 다시 판정한다.
        waitWhile(() => dialog.isConnected && dialog.matches(CLOSING_DIALOG), 'data-state', restore);
        return;
      }
      if (!focusLostOrDetached()) return;
      const root = rootRef.current;
      // 목록 영역이 아직 없으면(스켈레톤) 새 영역이 올 때 다시 본다.
      if (!root?.isConnected) return watchUser();
      // 새 조건으로 다시 불러오는 동안 목록은 inert 라 초점을 받지 못한다(RefreshingResults) — 풀리면 다시 판정한다.
      const busy = root.closest('[inert]');
      // 창 닫힘과 달리 여기서는 키보드로 다른 곳에 간 것도 그만둘 까닭이다(Radix 초점 복귀가 끼지 않는다).
      if (busy) return waitWhile(() => busy.isConnected && busy.hasAttribute('inert'), 'inert', restore, ['pointerdown', 'focusin']);
      if (!focusIfVisible(root.querySelector<HTMLElement>('[data-testid="issue-select-all"]'))) {
        // 화면에 보이는 골랐던 행을 먼저, 없으면 가장 가까운 행 — 보던 자리를 잃지 않게.
        const checkbox = Array.from(root.querySelectorAll<HTMLElement>('[data-testid^="select-issue-"]'))
          .filter((el) => pickedRef.current.has(Number(el.dataset.testid?.slice('select-issue-'.length))))
          .map((el) => ({ el, distance: distanceFromView(el) }))
          .sort((a, b) => a.distance - b.distance)
          .find(({ el }) => focusIfVisible(el))?.el;
        if (checkbox) {
          checkbox.scrollIntoView?.({ block: 'nearest' });
          watchRow(checkbox, []);
        } else focusRow(root);
      }
      watchUser();
    },
    [release, watchUser, watchRow, waitWhile],
  );

  // 목록 영역이 바뀌면(표 → 빈 상태) 기다리던 판정·옮긴 초점을 새 영역에서 다시 본다.
  useEffect(() => {
    if (releaseRef.current) restore();
  }, [listRoot, restore]);

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      release();
    },
    [release],
  );

  // 렌더마다 cleanup 이 돌지 않게 참조를 고정한다.
  return useCallback(
    (bar: HTMLElement | null) => {
      barRef.current = bar;
      ownedRef.current = false;
      pointerRef.current = false;
      release();
      const listeners = new AbortController();
      document.addEventListener(
        'focusin',
        (e) => {
          const target = e.target as Element;
          ownedRef.current = !!bar?.contains(target) || target.closest(BAR_OVERLAY) != null;
        },
        { capture: true, signal: listeners.signal },
      );
      document.addEventListener(
        'pointerdown',
        (e) => {
          pointerRef.current = true;
          // 바와 바가 연 창 밖을 눌렀으면 더는 바의 초점이 아니다 — 뒤이어 키를 눌러도 끌어오지 않는다.
          const target = e.target as Element;
          if (!bar?.contains(target) && target.closest(BAR_OVERLAY) == null) ownedRef.current = false;
        },
        { capture: true, signal: listeners.signal },
      );
      document.addEventListener(
        'keydown',
        () => {
          pointerRef.current = false;
          // 밖을 눌러도 초점이 바에 남는 때(터치 스크롤·스크롤바 끌기)가 있다 — 키를 누른 순간 바에 있으면 다시 바의 초점이다.
          const active = document.activeElement;
          if (bar?.contains(active) || active?.closest(BAR_OVERLAY)) ownedRef.current = true;
        },
        { capture: true, signal: listeners.signal },
      );
      return () => {
        listeners.abort();
        barRef.current = null;
        // 메뉴·확인 창의 초점 복귀 타이머(Radix)가 먼저 돌게 판정을 미룬다.
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(restore, 0);
      };
    },
    [release, restore],
  );
}
