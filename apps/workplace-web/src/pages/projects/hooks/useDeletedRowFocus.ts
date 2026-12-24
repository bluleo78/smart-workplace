// 이슈 삭제를 확정한 뒤 지운 행이 사라지면 이웃 행으로 초점을 옮긴다(WP-3378, WCAG 2.4.3).
// 왜: 확인 창이 먼저 닫히며 초점이 그 행의 ⋯ 로 돌아오고(WP-3302), 행은 DELETE 와 재조회 뒤에야 빠져 초점이 다시 body 로 떨어진다.
// 창이 닫히기 전에 행이 먼저 빠지는 경우도 있어, 어느 순서든 「지운 행이 없고 초점을 잃었을 때」 옮긴다.
import { useCallback, useEffect, useRef } from 'react';

import { focusCandidates, MENU_ORIGIN_ATTR, tryFocus } from '@/components/overlay/useMenuFocusReturn';
import { focusRow } from '@/hooks/useListFocusRescue';
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit';
import { inOverlayFromList } from '@/lib/escapeOverlay';

import { groupKeyOf } from './useIssueReturnFocus';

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
}

const keyOf = (row: Element) => row.getAttribute(MENU_ORIGIN_ATTR)!;
const rowsOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(`[${MENU_ORIGIN_ATTR}]`));

/** 그 이슈의 행 — 같은 이슈가 여러 묶음에 보이면 적어 둔 묶음의 행이 먼저다. */
function findRow(rows: HTMLElement[], { key, groupKey }: RowRef): HTMLElement | undefined {
  const matches = rows.filter((r) => keyOf(r) === key);
  return matches.find((r) => groupKeyOf(r) === groupKey) ?? matches[0];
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
 * @returns 삭제를 확정할 때 부르는 함수 — 메뉴를 연 요소와 함께 지우는 이슈 키들을 준다.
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
    const moved = session.candidates.some((candidate) => {
      const row = findRow(rows, candidate);
      return !!row && tryFocus(focusCandidates(null, row));
    });
    // 창 렌더링으로 후보가 그려지지 않았거나 모두 지운 때 — 목록 전체로 떨어지기 전에 지운 자리에 온 행을 쓴다.
    const near = rows[Math.min(session.at, rows.length - 1)];
    if (!moved && !(near && tryFocus(focusCandidates(null, near)))) focusRow(list);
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
      };
      sessionRef.current = session;

      // 사용자가 다른 곳으로 옮기거나 누르면 끝낸다. 지울 행(⋯ 복귀)과 열린 오버레이(확인 창·메뉴) 안은 그 삭제를 다루는 중이다.
      // 이웃으로 옮긴 뒤에는 어떤 동작(키 포함)이든 끝낸다 — 그때부터는 사용자가 쓰는 초점이다.
      const leave = (e: Event) => {
        if (session.phase === 'moving') return;
        if (session.phase === 'moved') return stop();
        if (e.type === 'keydown') return;
        const target = e.target;
        if (!(target instanceof Element)) return;
        const rowKey = target.closest(`[${MENU_ORIGIN_ATTR}]`)?.getAttribute(MENU_ORIGIN_ATTR);
        if (rowKey && deleted.has(rowKey)) return;
        // 목록을 담은 오버레이(드로어 안 목록)는 예외가 아니다 — 그 안의 다른 곳으로 간 것은 옮긴 것이다.
        if (inOverlayFromList(target, rootRef.current)) return;
        stop();
      };
      const listeners = new AbortController();
      for (const type of ['focusin', 'pointerdown', 'keydown']) {
        document.addEventListener(type, leave, { capture: true, signal: listeners.signal });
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
