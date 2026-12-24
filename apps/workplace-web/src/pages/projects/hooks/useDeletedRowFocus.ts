// 이슈를 지우거나 상태를 바꿔 그 행이 목록에서 빠지면 이웃 행으로 초점을 옮긴다(WP-3378, WCAG 2.4.3).
// 왜: 확인 창이 먼저 닫히며 초점이 그 행의 ⋯ 로 돌아오고(WP-3302), 행은 DELETE 와 재조회 뒤에야 빠져 초점이 다시 body 로 떨어진다.
// 창이 닫히기 전에 행이 먼저 빠지는 경우도 있어, 어느 순서든 「지운 행이 없고 초점을 잃었을 때」 옮긴다.
// 상태 변경도 같다 — 완료로 바꾼 이슈는 숨김 설정에 따라 재조회에서 빠진다. 행이 남으면 아무것도 하지 않는다. 아래의 「지운 행」은 이렇게 빠진 행도 뜻한다.
import { useCallback, useEffect, useRef } from 'react';

import { focusCandidates, MENU_ORIGIN_ATTR, tryFocus } from '@/components/overlay/useMenuFocusReturn';
import { focusRow } from '@/hooks/useListFocusRescue';
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit';
import { inOverlayFromList } from '@/lib/escapeOverlay';

import { groupKeyOf, SCROLL_KEYS } from './useIssueReturnFocus';

/** 행 — 리마운트돼도 다시 찾게 요소가 아니라 (이슈 키, 묶음 키)로 적는다. */
interface RowRef {
  key: string;
  groupKey: string | null;
}

/** 확정 한 번에 대한 기다림. */
interface Session {
  /** 지운 행(메뉴를 연 행)의 이슈 키 */
  key: string;
  /** 초점을 옮길 후보 — 우선순위대로 */
  candidates: RowRef[];
  /** 확정한 순간 목록에서의 자리 — 후보가 모두 없을 때 가장 가까운 행을 고른다 */
  at: number;
  /** 이 훅이 초점을 옮기는 중(moving) → 옮긴 뒤(moved). 옮긴 뒤에는 사용자의 다음 동작까지만 지켜본다 */
  phase: 'waiting' | 'moving' | 'moved';
  /** 확정한 뒤 사용자가 화면을 굴렸다 — 초점은 옮기되 보던 자리는 그대로 둔다 */
  scrolled: boolean;
}

const keyOf = (row: Element) => row.getAttribute(MENU_ORIGIN_ATTR)!;
const rowsOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(`[${MENU_ORIGIN_ATTR}]`));

/** 그 이슈의 행 — 같은 이슈가 여러 묶음에 보이면 적어 둔 묶음의 행이 먼저다. */
function findRow(rows: HTMLElement[], { key, groupKey }: RowRef): HTMLElement | undefined {
  const matches = rows.filter((r) => keyOf(r) === key);
  return matches.find((r) => groupKeyOf(r) === groupKey) ?? matches[0];
}

/**
 * 그 행으로 초점을 옮기고 reveal 이면 화면 안에 보이게 한다. 옮겼으면 true.
 * tryFocus 는 스크롤 없이 초점을 줘서, 이웃이 화면 밖이나 고정 머리글 뒤에 있으면 초점이 어디로 갔는지 보이지 않는다.
 */
function moveTo(row: HTMLElement | undefined, reveal: boolean): boolean {
  if (!row || !tryFocus(focusCandidates(null, row))) return false;
  if (reveal) row.scrollIntoView({ block: 'nearest' });
  return true;
}

/** 확정한 순간의 DOM 순서로 후보와 자리를 적는다 — 같은 묶음 다음 → 같은 묶음 이전(가까운 순) → 목록 전체 다음 → 이전. */
function candidatesAround(
  root: HTMLElement, origin: RowRef, excluded: ReadonlySet<string>,
): Pick<Session, 'candidates' | 'at'> {
  const rows = rowsOf(root);
  const live = findRow(rows, origin);
  if (!live) return { candidates: [], at: 0 };
  const at = rows.indexOf(live);
  const around = [...rows.slice(at + 1), ...rows.slice(0, at).reverse()];
  const liveGroup = groupKeyOf(live);
  const candidates = [...around.filter((r) => groupKeyOf(r) === liveGroup), ...around]
    .map((r) => ({ key: keyOf(r), groupKey: groupKeyOf(r) }))
    .filter((c) => !excluded.has(c.key));
  return { candidates, at };
}

/**
 * @param root 목록 영역 — 결과가 비어 빈 상태를 그린 때는 그 요소.
 * @returns 삭제를 확정하거나 상태를 바꾸기 직전에 부르는 함수 — 메뉴를 연 요소와 함께 지우는(바꾸는) 이슈 키들을 준다.
 *   요청이 실패해도 따로 알리지 않는다. 행이 남으면 옮기지 않고 사용자가 다른 곳으로 가면 끝나며, 이미 지워진 이슈(404)면
 *   실패해도 재조회에서 행이 빠져 똑같이 초점을 잃기 때문이다.
 */
export function useDeletedRowFocus(root: HTMLElement | null): (origin: HTMLElement, deletedKeys: readonly string[]) => void {
  const rootRef = useRef(root);
  const sessionRef = useRef<Session | null>(null);
  // 관찰·리스너를 푸는 함수 — 기다리는 중에만 있다.
  const stopRef = useRef<(() => void) | null>(null);

  /** 기다림을 끝낸다. */
  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    sessionRef.current = null;
  }, []);

  const check = useCallback(() => {
    const session = sessionRef.current;
    const list = rootRef.current;
    // 목록 영역이 바뀌는 중(표 → 빈 상태)이면 새 영역이 올 때 다시 본다.
    // 초점이 살아 있거나(확인 창·그 행) 지운 행이 아직 있으면 더 기다린다. 화면이 바뀔 때마다 도므로 싼 초점 판정을 먼저 한다.
    if (!session || !list?.isConnected || !focusLostOrDetached()) return;
    const rows = rowsOf(list);
    if (rows.some((r) => keyOf(r) === session.key)) return;
    session.phase = 'moving';
    const moved = session.candidates.some((candidate) => moveTo(findRow(rows, candidate), !session.scrolled));
    // 창 렌더링으로 후보가 그려지지 않았거나 모두 지운 때 — 목록 전체로 떨어지기 전에 지운 자리에 온 행을 쓴다.
    const near = rows[Math.min(session.at, rows.length - 1)];
    if (!moved && !moveTo(near, !session.scrolled)) focusRow(list);
    // 끝내지 않는다 — 옮겨 간 행도 뒤이은 재조회에서 빠질 수 있다(부모와 함께 지워진 하위 — 보드 열·사이클 구간은 따로 조회한다).
    session.phase = 'moved';
  }, []);

  const begin = useCallback(
    (origin: HTMLElement, deletedKeys: readonly string[]) => {
      stop();
      const originRow = origin.closest(`[${MENU_ORIGIN_ATTR}]`);
      if (!originRow) return;
      const key = keyOf(originRow);
      const deleted = new Set([key, ...deletedKeys]);
      const list = rootRef.current;
      const session: Session = {
        key,
        ...(list ? candidatesAround(list, { key, groupKey: groupKeyOf(originRow) }, deleted) : { candidates: [], at: 0 }),
        phase: 'waiting',
        scrolled: false,
      };
      sessionRef.current = session;

      // 사용자가 다른 곳으로 옮기거나 누르면 끝낸다. 지울 행(⋯ 복귀)과 열린 오버레이(확인 창·메뉴) 안은 그 삭제를 다루는 중이다.
      // 그 행을 직접 누른 것은 옮긴 것이다 — 빈 칸을 누르면 초점이 비고 창 렌더링의 행 고정도 풀려, 굴려서 창 밖으로 나간 행을 빠진 것으로 잘못 본다.
      // 이웃으로 옮긴 뒤에는 어떤 동작(키 포함)이든 끝낸다 — 그때부터는 사용자가 쓰는 초점이다. 휠은 초점을 옮기지 않으므로 끝내지 않고 굴린 것만 적는다.
      const leave = (e: Event) => {
        if (session.phase === 'moving') return;
        if (e.type === 'wheel') {
          session.scrolled = true;
          return;
        }
        if (session.phase === 'moved') return stop();
        const target = e.target;
        if (!(target instanceof Element)) return;
        if (e instanceof KeyboardEvent) {
          // 열린 메뉴·확인 창 안의 화살표·Space 는 화면을 굴리지 않는다.
          if (SCROLL_KEYS.has(e.key) && !inOverlayFromList(target, rootRef.current)) session.scrolled = true;
          return;
        }
        const rowKey = target.closest(`[${MENU_ORIGIN_ATTR}]`)?.getAttribute(MENU_ORIGIN_ATTR);
        if (e.type === 'focusin' && rowKey && deleted.has(rowKey)) return;
        // 목록을 담은 오버레이(드로어 안 목록)는 예외가 아니다 — 그 안의 다른 곳으로 간 것은 옮긴 것이다.
        if (inOverlayFromList(target, rootRef.current)) return;
        stop();
      };
      const listeners = new AbortController();
      for (const type of ['focusin', 'pointerdown', 'wheel', 'keydown']) {
        document.addEventListener(type, leave, { capture: true, passive: true, signal: listeners.signal });
      }
      const observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true });
      stopRef.current = () => {
        listeners.abort();
        observer.disconnect();
      };
    },
    [stop, check],
  );

  // 목록 영역이 새로 오면 다시 판정한다.
  useEffect(() => {
    rootRef.current = root;
    check();
  }, [root, check]);

  useEffect(() => stop, [stop]);

  return begin;
}
