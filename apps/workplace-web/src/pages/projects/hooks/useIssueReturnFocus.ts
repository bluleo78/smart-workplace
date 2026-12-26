// 이슈 상세를 닫고 돌아오면 열었던 행·카드·항목으로 초점을 돌린다(WP-3253·WP-3283, WCAG 2.4.3).
// 평면 이슈 목록·사이클 구간 목록·보드·내 작업·AI 위임 작업(WP-3344)이 함께 쓴다. 화면은 표식 속성(data-menu-origin·data-row-title·data-row-group)과 「확정 여부」만 준다.
// 왜: 상세로 가면 목록이 언마운트되고 닫기는 history 뒤로 가기라 목록이 새로 마운트돼 초점이 body 로 떨어진다(대화상자가 기억한
// 행은 끊긴 옛 요소다). 그래서 히스토리 항목별로 「연 행」을 모듈 수명에 적어 두고, 뒤로 가기(POP)로 돌아온 화면이 그 행을 다시 찾는다.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

import { MENU_ORIGIN_ATTR } from '@/components/overlay/useMenuFocusReturn';
import { useIsMobile } from '@/hooks/useIsMobile';
import { focusRow } from '@/hooks/useListFocusRescue';
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit';
import { liveHistoryKey } from '@/lib/historyParam';

/** 묶음(그룹 tbody·구간·열·레인) 루트에 다는 속성 — 값은 묶음 키. 돌아온 화면에서 열었던 묶음을 다시 찾는다. */
const ROW_GROUP_ATTR = 'data-row-group';
/** 행의 제목 링크에 다는 속성 — 부모 칩 같은 다른 링크와 가른다. */
const ROW_TITLE_ATTR = 'data-row-title';

/** 열었던 행이 빠져 목록 영역·빈 상태로 초점이 올 때의 링(WP-3253) — 안쪽 outline 이라 스크롤 영역에 잘리지 않는다(알림 목록과 같은 모양). */
export const RETURN_FOCUS_RING_CLASS = 'focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2';

/** 열었던 행의 묶음을 얼마나 불러왔고 더 받을 수 있는지. loadMore 는 다음 페이지가 없으면 null. */
export interface ReturnPager {
  loaded: number;
  loadMore: (() => void) | null;
}

/** 초점을 준 뒤 행이 화면 안에 남는지 지켜보는 프레임 수 — 화면 밖 카드의 높이가 바뀌는 것은 다음 한두 프레임이다. */
const SETTLE_FRAMES = 5;

/** 화면을 굴리는 키 — 초점을 주기 전에는 휠과 같이 사용자가 떠난 것으로 본다. */
export const SCROLL_KEYS = new Set(['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' ']);

/** 무한 쿼리의 다음 페이지 받기를 ReturnPager 로 — 이미 받는 중인 자동 로드를 끊지 않게 cancelRefetch 를 끈다. */
export function toReturnPager(
  loaded: number,
  hasNextPage: boolean,
  fetchNextPage: ((options: { cancelRefetch: boolean }) => unknown) | undefined,
): ReturnPager {
  return { loaded, loadMore: hasNextPage && fetchNextPage ? () => void fetchNextPage({ cancelRefetch: false }) : null };
}

/** 연 행 — 이슈 키와 그 행이 있던 그룹(평면 목록은 null). 담당자 그룹은 같은 이슈가 여러 곳에 보인다. */
interface OpenedRow {
  issueKey: string;
  groupKey: string | null;
  /** 그 클릭이 가는 주소 — 떠날 때 주소가 다르면(체크박스만 누르고 검색으로 다른 이슈를 연 경우) 이 행에서 연 것이 아니다. */
  path: string;
  /** 열 때 그 묶음에서 불러온 건수 — 돌아왔을 때 이만큼까지 이어 받는다(pager 가 없으면 0). */
  loaded: number;
}

// 히스토리 항목(location.key) → 그 항목의 목록에서 연 행. 새로고침하면 비워진다.
const openedRows = new Map<string, OpenedRow>();

/** 테스트 전용 — 모듈 Map 을 비운다. */
export function resetIssueReturnFocusForTest(): void {
  openedRows.clear();
}

/** 행이 속한 그룹의 키 — 평면 목록이면 null. */
export function groupKeyOf(row: Element): string | null {
  return row.closest(`[${ROW_GROUP_ATTR}]`)?.getAttribute(ROW_GROUP_ATTR) ?? null;
}

/** 요소가 속한 행의 이슈 키 — 표식 밖이면 null. */
function issueKeyOf(el: Element): string | null {
  return el.closest(`[${MENU_ORIGIN_ATTR}]`)?.getAttribute(MENU_ORIGIN_ATTR) ?? null;
}

/** 행의 제목 링크 — 행이 여럿을 품으면 첫 링크. */
export function titleLinkOf(row: Element): HTMLAnchorElement | null {
  return row.querySelector<HTMLAnchorElement>(`a[${ROW_TITLE_ATTR}]`);
}

/** 잃은 링크와 같은 묶음·같은 이슈의 제목 링크, 없으면 행의 첫 링크 — 표가 카드로 바뀌는 등 같은 링크가 새로 만들어졌을 때 그 자리를 지킨다(WP-3423). */
export function sameTitleLinkOf(row: Element, lost: Element): HTMLAnchorElement | null {
  const same = Array.from(row.querySelectorAll<HTMLAnchorElement>(`a[${ROW_TITLE_ATTR}]`)).find(
    (link) => issueKeyOf(link) === issueKeyOf(lost) && groupKeyOf(link) === groupKeyOf(lost),
  );
  return same ?? titleLinkOf(row);
}

/** 뒤로 가기로 돌아온 화면이면 열었던 행이 있던 묶음 키(마운트 때 한 번 읽음), 아니면 null(초점을 옮기지 않는 모바일도 null). useIssueReturnFocus 를 부르는 같은 컴포넌트에서 부른다. */
export function useOpenedGroupKey(): string | null {
  const navigationType = useNavigationType();
  const { key: locationKey } = useLocation();
  const isMobile = useIsMobile();
  // 첫 렌더에서 읽는다 — 개발 모드(StrictMode)는 효과 정리를 한 번 돌려 기록을 지운다.
  const [groupKey] = useState(() => (navigationType === 'POP' ? (openedRows.get(locationKey)?.groupKey ?? null) : null));
  return isMobile ? null : groupKey;
}

/**
 * 목록 스크롤 영역에 돌려준 onClickCapture 를 단다. 뒤로 가기로 돌아온 화면이면 열었던 행의 제목 링크에 초점을 주고,
 * 그 이슈가 결과에서 빠졌으면 스크롤 영역(결과가 비었으면 빈 상태)에 준다.
 * 행은 요소 종류와 상관없이 표식 속성으로 찾는다. 캐시가 비어 첫 페이지만 돌아온 화면은 pager 로 열 때만큼 이어 받은 뒤 판정한다(WP-3283).
 * 초점을 준 뒤에도 지켜본다(WP-3253) — 상세에서 바꾼 저장이 늦게 끝나면 확정 결과였던 목록이 다시 조회돼 행이 빠지거나 옮겨 가므로,
 * 링크가 DOM 에서 빠지거나 다른 이슈의 것으로 바뀌거나 남은 채 초점만 잃으면 다시 준다. 끝나는 때는 사용자가 떠난 때(다른 곳 초점·누르기·휠, 준 링크 밖에서 누른 스크롤 키), 스크롤 영역에 준 때, 언마운트다.
 */
export function useIssueReturnFocus({
  root,
  settled,
  enabled,
  pinRow,
  pager,
}: {
  /** 목록 스크롤 영역 — 결과가 비어 빈 상태를 그린 때는 그 요소. */
  root: HTMLElement | null;
  /** 재조회까지 끝난 확정 결과인가. */
  settled: boolean;
  /** 모바일이면 false(터치 초점, WP-2057 선례). */
  enabled: boolean;
  /**
   * 그 묶음(평면 목록은 null, 생략하면 어느 묶음이든)에 불러온 행이 있으면 창 밖이어도 그리게 하고 true, 없으면 false
   * — 창 렌더링하는 목록만 준다. true 는 다음 렌더에 그 묶음 키를 가진 행이 그려진다는 약속이다(어기면 초점이 끝없이 기다린다).
   */
  pinRow?: (issueKey: string, groupKey?: string | null) => boolean;
  /** 그 묶음의 불러온 건수와 다음 페이지 받기 — 페이지를 나눠 받는 목록만 준다. 묶음을 모르면 null. */
  pager?: (groupKey: string | null) => ReturnPager | null;
}): { onClickCapture: (e: React.MouseEvent<HTMLElement>) => void } {
  const navigationType = useNavigationType();
  const { key: locationKey } = useLocation();
  // 돌려줄 행 — 첫 렌더의 값만 쓴다(뒤로 가기로 돌아온 경우만). StrictMode 가 아래 버리기를 한 번 돌려도 대상이 남는다. 대기가 끝나면 null.
  const pendingRef = useRef(navigationType === 'POP' ? (openedRows.get(locationKey) ?? null) : null);
  // 우리가 초점을 준 제목 링크 — 여기 남아 있는 동안은 사용자가 옮긴 것이 아니다.
  const givenRef = useRef<Element | null>(null);
  // 준 링크에서 스크롤 키로 화면을 굴렸다 — 그 뒤 초점을 다시 줄 때는 읽던 자리를 옮기지 않는다.
  const scrolledRef = useRef(false);
  // 직전에 이어 받기를 부를 때의 불러온 건수 — 늘지 않았으면(요청 실패) 다시 부르지 않는다.
  const triedLoadedRef = useRef(-1);
  // 이어 받기를 불렀지만 화면이 아직 「받는 중」을 알리지 않았다 — 그 사이 다른 까닭으로 다시 그려져도 실패로 보지 않는다.
  const awaitingLoadRef = useRef(false);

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
      const onGiven = e.target === givenRef.current;
      if (e instanceof KeyboardEvent) {
        // 키는 화면을 굴리는 것만 — 이어 받는 동안 키보드로 읽던 화면이 열었던 행으로 튀지 않게(WP-3283).
        if (!SCROLL_KEYS.has(e.key)) return;
        // 준 링크에서 굴린 것은 떠남이 아니다 — 여기서 끝내면 늦은 저장으로 행이 빠질 때 초점이 body 로 떨어진다.
        if (onGiven) {
          scrolledRef.current = true;
          return;
        }
      } else if (onGiven && e.type === 'focusin') {
        // 우리가 부른 focus() 는 떠남이 아니다.
        return;
      }
      pendingRef.current = null;
      watch.abort();
    };
    for (const type of ['focusin', 'pointerdown', 'wheel', 'keydown']) {
      document.addEventListener(type, leave, { capture: true, passive: true, signal: watch.signal });
    }
    return () => watch.abort();
  }, [enabled]);

  // 렌더마다 본다 — 행이 다시 마운트되는 계기(재조회·그룹 이동·창 범위)를 의존성으로 다 셀 수 없고, 대기가 없으면 바로 끝난다.
  useEffect(() => {
    const pending = pendingRef.current;
    // 끊긴 옛 요소(빈 상태로 바뀐 직후의 스크롤 영역)는 root 로 치지 않는다 — 새 요소가 붙은 다음 렌더를 기다린다.
    if (!pending || !root?.isConnected || !enabled) return;
    const given = givenRef.current;
    const onGiven = given?.isConnected && document.activeElement === given;
    // 준 링크에 그대로 있다 — 저장이 늦게 끝나 빠질 수 있어 계속 지켜본다. 같은 요소가 다른 이슈의 링크로 바뀌었으면
    // (「지금 하는 일」의 대표 교체, WP-3344) 행이 빠진 것과 같으므로 아래에서 다시 찾는다.
    if (onGiven && issueKeyOf(given) === pending.issueKey) return;
    // 초점이 다른 곳에 있으면 사용자가 옮긴 것 — 빼앗지 않는다.
    if (!onGiven && !focusLostOrDetached()) {
      pendingRef.current = null;
      return;
    }
    const rows = Array.from(root.querySelectorAll(`[${MENU_ORIGIN_ATTR}]`)).filter(
      (row) => row.getAttribute(MENU_ORIGIN_ATTR) === pending.issueKey,
    );
    const give = (row: Element) => {
      const link = titleLinkOf(row);
      if (!link) return;
      // focus() 가 focusin 을 바로 부르므로 먼저 적는다.
      givenRef.current = link;
      // 보던 행이 화면에 들어오게 굴린다 — 돌아온 뒤 사용자가 직접 굴렸으면 그대로 둔다.
      link.focus({ preventScroll: scrolledRef.current });
      // 보드의 화면 밖 카드는 굴린 다음 프레임에 추정 높이에서 실제 높이로 바뀌어, 방금 맞춘 카드가 화면 밖으로 밀릴 수 있다(WP-3675).
      // 자리가 잡히는 몇 프레임 동안 벗어났으면 다시 들인다 — 온전히 보이면 아무 일도 없고(일부만 가려졌으면 마저 들인다), 사용자가 떠났거나 굴렸으면 그만둔다.
      let frames = SETTLE_FRAMES;
      const keepVisible = () => {
        if (!pendingRef.current || scrolledRef.current || document.activeElement !== link) return;
        row.scrollIntoView({ block: 'nearest' });
        if (--frames > 0) requestAnimationFrame(keepVisible);
      };
      if (!scrolledRef.current) requestAnimationFrame(keepVisible);
    };
    const opened = rows.find((r) => groupKeyOf(r) === pending.groupKey);
    if (opened) {
      give(opened);
      return;
    }
    // 열었던 묶음의 행이 창 렌더링 밖 — 다른 묶음의 행보다 먼저, 그리게 한 뒤 다음 렌더에서 다시 찾는다(WP-3345).
    if (pinRow?.(pending.issueKey, pending.groupKey)) return;
    if (!settled) {
      awaitingLoadRef.current = false;
      return;
    }
    // 열 때보다 덜 불러왔으면 빠진 것이 아닐 수 있다 — 이어 받고 다음 렌더에서 다시 찾는다.
    const page = pager?.(pending.groupKey);
    if (page?.loadMore && page.loaded < pending.loaded && page.loaded > triedLoadedRef.current) {
      triedLoadedRef.current = page.loaded;
      awaitingLoadRef.current = true;
      page.loadMore();
      return;
    }
    // 방금 부른 이어 받기의 시작을 아직 못 봤다 — 확정이 옛 상태다. 건수가 이미 늘었으면 받기가 끝난 것이다.
    if (awaitingLoadRef.current && page && page.loaded <= triedLoadedRef.current) return;
    // 다른 묶음의 같은 이슈 행 — 열었던 묶음이 아직 오는 중일 수 있어 확정될 때까지 쓰지 않는다(묶음을 따로 받는 화면, WP-3283).
    const other = rows.at(0);
    if (other) {
      // 열었던 묶음에는 없는 것이 확정 — 옮겨 간 묶음의 행에 준다.
      give(other);
      return;
    }
    // 옮겨 간 묶음의 행이 창 밖 — 그리게 한 뒤 다음 렌더에서 위의 other 로 준다.
    if (pinRow?.(pending.issueKey)) return;
    // 빠진 것이 확정 — 목록 자리에 주고 마친다.
    pendingRef.current = null;
    focusRow(root);
  });

  // 행 안에서 누른(Enter 포함) 것을 이 히스토리 항목의 「연 행」으로 적는다. 링크의 새 탭 열기(수식키)는 이 화면을 떠나지 않아 적지 않는다
  // — 링크 밖 행 여백은 수식키와 상관없이 같은 탭에서 제목 링크의 주소로 이동하므로 적는다.
  const onClickCapture = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as Element;
    const clicked = target.closest<HTMLAnchorElement>('a[href]');
    if (e.button !== 0 || (clicked && (e.metaKey || e.ctrlKey || e.shiftKey))) return;
    const row = target.closest(`[${MENU_ORIGIN_ATTR}]`);
    const issueKey = row?.getAttribute(MENU_ORIGIN_ATTR);
    const path = row && (clicked ?? titleLinkOf(row))?.pathname;
    if (!row || !issueKey || !path) return;
    const groupKey = groupKeyOf(row);
    openedRows.set(liveHistoryKey(), { issueKey, groupKey, path, loaded: pager?.(groupKey)?.loaded ?? 0 });
  }, [pager]);

  return { onClickCapture };
}
