// 이슈 상세를 닫고 목록으로 돌아오면 열었던 행으로 초점을 돌린다(WP-3253, WCAG 2.4.3).
// 왜: 상세로 가면 목록이 언마운트되고 닫기는 history 뒤로 가기라 목록이 새로 마운트돼 초점이 body 로 떨어진다(대화상자가 기억한
// 행은 끊긴 옛 요소다). 그래서 히스토리 항목별로 「연 행」을 모듈 수명에 적어 두고, 뒤로 가기(POP)로 돌아온 목록이 그 행을 다시 찾는다.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

import { MENU_ORIGIN_ATTR } from '@/components/overlay/useMenuFocusReturn';
import { focusRow } from '@/hooks/useListFocusRescue';
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit';
import { liveHistoryKey } from '@/lib/historyParam';
import { formatIssueKey } from '@/lib/issueKey';
import type { IssueResponse } from '@/types/issue';

/** 그룹 tbody 에 다는 속성 — 값은 그룹 키. 돌아온 목록에서 열었던 그룹을 다시 찾는다. */
const ROW_GROUP_ATTR = 'data-row-group';
/** 행의 제목 링크에 다는 속성 — 부모 칩 같은 다른 링크와 가른다. */
const ROW_TITLE_ATTR = 'data-row-title';

/** 연 행 — 이슈 키와 그 행이 있던 그룹(평면 목록은 null). 담당자 그룹은 같은 이슈가 여러 곳에 보인다. */
interface OpenedRow {
  issueKey: string;
  groupKey: string | null;
  /** 그 클릭이 가는 주소 — 떠날 때 주소가 다르면(체크박스만 누르고 검색으로 다른 이슈를 연 경우) 이 행에서 연 것이 아니다. */
  path: string;
}

// 히스토리 항목(location.key) → 그 항목의 목록에서 연 행. 새로고침하면 비워진다.
const openedRows = new Map<string, OpenedRow>();

/** 테스트 전용 — 모듈 Map 을 비운다. */
export function resetIssueReturnFocusForTest(): void {
  openedRows.clear();
}

/** 행이 속한 그룹의 키 — 평면 목록이면 null. */
function groupKeyOf(row: Element): string | null {
  return row.closest(`[${ROW_GROUP_ATTR}]`)?.getAttribute(ROW_GROUP_ATTR) ?? null;
}

/** 행의 제목 링크. */
function titleLinkOf(row: Element): HTMLAnchorElement | null {
  return row.querySelector<HTMLAnchorElement>(`a[${ROW_TITLE_ATTR}]`);
}

/**
 * 목록 스크롤 영역에 돌려준 onClickCapture 를 단다. 뒤로 가기로 돌아온 목록이면 열었던 행의 제목 링크에 초점을 주고,
 * 그 이슈가 결과에서 빠졌으면 스크롤 영역(결과가 비었으면 빈 상태)에 준다.
 * 초점을 준 뒤에도 지켜본다(WP-3253) — 상세에서 바꾼 저장이 늦게 끝나면 확정 결과였던 목록이 다시 조회돼 행이 빠지거나 옮겨 가므로,
 * 링크가 DOM 에서 빠지거나 남은 채 초점만 잃으면 다시 준다. 끝나는 때는 사용자가 떠난 때(다른 곳 초점·누르기·휠), 스크롤 영역에 준 때, 언마운트다.
 */
export function useIssueReturnFocus({
  root,
  items,
  settled,
  enabled,
  pinRow,
}: {
  /** 목록 스크롤 영역 — 결과가 비어 빈 상태를 그린 때는 그 요소. */
  root: HTMLElement | null;
  /** 불러온 이슈 전부(창 밖 행 포함). */
  items: readonly IssueResponse[];
  /** 재조회까지 끝난 확정 결과인가. */
  settled: boolean;
  /** 모바일이면 false(터치 초점, WP-2057 선례). */
  enabled: boolean;
  /** 창 밖 행을 그리게 한다. */
  pinRow: (issueNumber: number) => void;
}): { onClickCapture: (e: React.MouseEvent<HTMLElement>) => void } {
  const navigationType = useNavigationType();
  const { key: locationKey } = useLocation();
  // 돌려줄 행 — 첫 렌더의 값만 쓴다(뒤로 가기로 돌아온 경우만). StrictMode 가 아래 버리기를 한 번 돌려도 대상이 남는다. 대기가 끝나면 null.
  const pendingRef = useRef(navigationType === 'POP' ? (openedRows.get(locationKey) ?? null) : null);
  // 우리가 초점을 준 제목 링크 — 여기 남아 있는 동안은 사용자가 옮긴 것이 아니다.
  const givenRef = useRef<Element | null>(null);

  // 적어 둔 행의 상세가 아닌 곳으로 떠나면 이 항목의 기록을 버린다 — 체크박스만 누르고 다른 화면에 갔다 온 경우까지 초점을 옮기지 않게.
  // 레이아웃 효과여야 개인 프로젝트의 리다이렉트(일반 효과)가 주소를 바꾸기 전에 상세 주소를 본다. 키는 렌더한 항목의 것
  // (정리 시점의 history 키는 도착지의 것이다).
  useLayoutEffect(
    () => () => {
      if (openedRows.get(locationKey)?.path !== window.location.pathname) openedRows.delete(locationKey);
    },
    [locationKey],
  );

  // 떠남은 일어난 순간 적는다(WP-3253) — 나중에 초점 위치로 추정하면 빈 곳 누르기(body)와 행이 빠진 것이 구분되지 않고,
  // 창 렌더링은 빈 곳을 누르면 행 고정이 풀려 그 행이 언마운트될 수도 있다. 처음 초점을 주기 전에도 본다.
  useEffect(() => {
    // 모바일로 돌아왔으면 대기를 버린다 — 나중에 화면을 넓혔을 때 뒤늦게 초점·스크롤이 튀지 않게.
    if (!enabled) pendingRef.current = null;
    if (!pendingRef.current) return;
    const watch = new AbortController();
    const leave = (e: Event) => {
      // 우리가 부른 focus() 는 떠남이 아니다.
      if (e.type === 'focusin' && e.target === givenRef.current) return;
      pendingRef.current = null;
      watch.abort();
    };
    for (const type of ['focusin', 'pointerdown', 'wheel']) {
      document.addEventListener(type, leave, { capture: true, passive: true, signal: watch.signal });
    }
    return () => watch.abort();
  }, [enabled]);

  // 렌더마다 본다 — 행이 다시 마운트되는 계기(재조회·그룹 이동·창 범위)를 의존성으로 다 셀 수 없고, 대기가 없으면 바로 끝난다.
  useEffect(() => {
    const pending = pendingRef.current;
    // 끊긴 옛 요소(빈 상태로 바뀐 직후의 스크롤 영역)는 root 로 치지 않는다 — 새 요소가 붙은 다음 렌더를 기다린다.
    if (!pending || !root?.isConnected || !enabled) return;
    // 준 링크에 그대로 있다 — 저장이 늦게 끝나 빠질 수 있어 계속 지켜본다.
    const given = givenRef.current;
    if (given?.isConnected && document.activeElement === given) return;
    // 초점이 다른 곳에 있으면 사용자가 옮긴 것 — 빼앗지 않는다.
    if (!focusLostOrDetached()) {
      pendingRef.current = null;
      return;
    }
    const rows = Array.from(root.querySelectorAll(`tr[${MENU_ORIGIN_ATTR}]`)).filter(
      (row) => row.getAttribute(MENU_ORIGIN_ATTR) === pending.issueKey,
    );
    const row = rows.find((r) => groupKeyOf(r) === pending.groupKey) ?? rows[0];
    if (row) {
      // preventScroll 없이 — 보던 행이 화면에 들어오게.
      const link = titleLinkOf(row);
      if (!link) return;
      // focus() 가 focusin 을 바로 부르므로 먼저 적는다.
      givenRef.current = link;
      link.focus();
      return;
    }
    const item = items.find((i) => formatIssueKey(i.projectKey, i.number) === pending.issueKey);
    if (item) {
      // 창 렌더링 밖 — 그리게 한 뒤 다음 렌더에서 다시 찾는다.
      pinRow(item.number);
      return;
    }
    if (settled) {
      // 빠진 것이 확정 — 목록 자리에 주고 마친다.
      pendingRef.current = null;
      focusRow(root);
    }
  });

  // 행 안에서 누른(Enter 포함) 것을 이 히스토리 항목의 「연 행」으로 적는다. 링크의 새 탭 열기(수식키)는 이 화면을 떠나지 않아 적지 않는다
  // — 링크 밖 행 여백은 수식키와 상관없이 같은 탭에서 제목 링크의 주소로 이동하므로 적는다.
  const onClickCapture = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as Element;
    const clicked = target.closest<HTMLAnchorElement>('a[href]');
    if (e.button !== 0 || (clicked && (e.metaKey || e.ctrlKey || e.shiftKey))) return;
    const row = target.closest(`tr[${MENU_ORIGIN_ATTR}]`);
    const issueKey = row?.getAttribute(MENU_ORIGIN_ATTR);
    const path = row && (clicked ?? titleLinkOf(row))?.pathname;
    if (!row || !issueKey || !path) return;
    openedRows.set(liveHistoryKey(), { issueKey, groupKey: groupKeyOf(row), path });
  }, []);

  return { onClickCapture };
}
