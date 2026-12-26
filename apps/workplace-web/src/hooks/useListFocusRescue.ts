// 목록 행의 컨트롤이 사라질 때 포커스 이어 주기(WP-832) — 이슈 코멘트를 키보드로 지우면 행이 통째로 빠지고, 채팅 메시지를 지우면
// 행이 「(삭제됨)」으로 다시 그려지며 삭제·수정 버튼이 사라져 포커스가 body 로 빠졌다. 그러면 키보드·스크린리더 사용자의 다음 Tab 이
// 화면 처음부터 시작한다(WCAG 2.4.3). 목록이 마지막에 포커스된 컨트롤과 그 행을 기억해 두고, 그것이 사라진 채 포커스가 body 면
// 지운 자리 근처로 옮긴다.
// 행 표식: 기본은 각 행의 data-message-id(채팅 메시지·이슈 코멘트 행이 길게 누르기 위임용으로 이미 단다).
// 다른 목록(알림 인박스)은 rowSelector 로 자기 표식을 넘긴다 — data-message-id 는 메시지 링크 이동(useMessageLinkJump)이 문서 전체에서
// 찾는 표식이라, 메시지가 아닌 행이 같은 값을 달면 그 행이 메시지 대신 강조된다(WP-1845).
import { useEffect, useRef, useState } from 'react';

import { MESSAGE_ROW_COLLAPSE_EVENT } from '@/lib/messageRowWindow';

/** 기본 행 표식 — 채팅 메시지·이슈 코멘트 행. */
const DEFAULT_ROW_SELECTOR = '[data-message-id]';

/**
 * 포커스가 목록 밖 이 오버레이들로 옮겨 가도 기억을 지우지 않는다 — 삭제 확인창·작업 시트·메뉴·실행 취소 토스트를 거쳐 다시 돌아오거나,
 * 그 사이 행이 지워진다.
 */
export const TRANSIENT_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], [data-sonner-toaster]';

/** 마지막에 포커스된 요소와 그 행, 행의 순번, 그때의 행 목록. */
interface LastFocus {
  el: HTMLElement;
  row: HTMLElement | null;
  index: number;
  rows: HTMLElement[];
}

function rowsOf(list: HTMLElement, rowSelector: string): HTMLElement[] {
  return Array.from(list.querySelectorAll<HTMLElement>(rowSelector));
}

/** 지금 그 요소가 있는 행과 자리. */
function snapshot(list: HTMLElement, el: HTMLElement, rowSelector: string): LastFocus {
  const row = el.closest<HTMLElement>(rowSelector);
  const rows = row ? rowsOf(list, rowSelector) : [];
  return { el, row, index: row ? rows.indexOf(row) : -1, rows };
}

/**
 * 빠진 행 대신 갈 순번 — 살아남은 가장 가까운 앞 행의 바로 다음 자리다. 원래 순번을 그대로 쓰면 앞쪽 행이 함께 빠지거나 더해졌을 때
 * 다른 행으로 어긋난다(WP-3567). 앞 행이 하나도 남지 않았으면 살아남은 뒤 행의 자리를 넘지 않는 원래 순번,
 * 모두 끊겼으면 목록이 통째로 다시 만들어진 것이라 원래 순번을 쓴다.
 */
function landingIndex({ index, rows: before }: LastFocus, rows: HTMLElement[]): number {
  const prev = before.slice(0, index).reverse().find((row) => rows.includes(row));
  if (prev) return rows.indexOf(prev) + 1;
  const next = before.slice(index + 1).find((row) => rows.includes(row));
  return next ? Math.min(index, rows.indexOf(next)) : index;
}

/**
 * 포커스가 갈 곳을 잃었는지 — body, 지워진 요소(브라우저가 body 로 돌리는 처리를 다음 렌더링 단계로 미루면 커밋 직후에는
 * 지워진 요소가 activeElement 로 남는다), 또는 목록을 담은 바깥 컨테이너(이슈 채팅 드로어: Radix 대화상자는 안의 포커스된 요소가
 * 지워지면 대화상자 자체로 포커스를 옮긴다). 사용자가 다른 곳으로 옮겼으면 빼앗지 않는다.
 */
function focusLost(list: HTMLElement): boolean {
  const el = document.activeElement;
  return el === null || el === document.body || !el.isConnected || (el !== list && el.contains(list));
}

/**
 * 탭 순서에 없는 행(·보드 열 같은 컨테이너)에 포커스를 준다 — 그동안만 tabindex=-1 을 달고 떠나면 뗀다(늘 달아 두면 빈 곳 클릭이
 * 그 요소를 포커스해 키보드 단축키 판정 등 body 포커스를 전제로 한 동작이 달라진다).
 * blur 를 받자마자 떼지 않고 마이크로태스크 뒤에 정말 떠났는지 본다 — Chromium 은 React 가 초점 둔 행을 DOM 에서 옮길 때도
 * blur 를 낸다. 그때 바로 떼면 React 가 초점을 되돌리지 못해 body 로 떨어진다(WP-3423).
 */
export function focusRow(row: HTMLElement) {
  if (!row.hasAttribute('tabindex')) {
    row.setAttribute('tabindex', '-1');
    const onBlur = () => {
      queueMicrotask(() => {
        if (document.activeElement === row) return;
        row.removeEventListener('blur', onBlur);
        // 그사이 다른 쪽(채팅 로빙 정지점의 tabindex=0)이 값을 바꿨으면 그쪽 것이니 두고 간다.
        if (row.getAttribute('tabindex') === '-1') row.removeAttribute('tabindex');
      });
    };
    row.addEventListener('blur', onBlur);
  }
  row.focus({ preventScroll: true });
}

/**
 * 돌려준 ref 를 행(rowSelector, 기본 data-message-id)들을 담은 목록 요소에 단다. items 가 바뀌어 다시 그려진 직후, 마지막에 포커스된 컨트롤이 사라졌고
 * 포커스가 body 면:
 * - 그 행이 남아 있으면(채팅 메시지 → 「(삭제됨)」) 그 행으로,
 * - 행이 빠졌으면(코멘트 삭제) 같은 자리에 온 행(뒤 행이 당겨 온다, 마지막이었으면 바로 앞 행)으로,
 * - 남은 행이 없으면 fallback(예: 작성 입력칸)으로 옮긴다. fallback 도 잃은 컨트롤을 받는다 — 스스로 갈 곳을 정하는 컨트롤이면 null 을 돌려줘 맡긴다(WP-3567).
 * rowTarget 은 효과 의존성이라 안정된 참조(모듈 수준 함수 또는 useCallback)로 넘긴다 — 렌더마다 새로 만들면 효과가 매번 다시 돈다.
 * rowTarget 을 주면 행 대신 그 안의 요소(예: 이름 링크)로 옮긴다 — 행 자체는 탭 순서에 없고 키보드 진입점이 행 안 링크인 목록용(WP-2577).
 * 두 번째 인자는 잃은 컨트롤이다 — 화면이 통째로 다시 만들어져 같은 컨트롤이 새로 생겼으면 그것을 고를 수 있다(WP-3423).
 * forgetOnLeave 를 켜면 컨트롤이 남아 있는데 초점만 body 로 떠났을 때(빈 곳을 누름) 잊는다 — 나중에 그 컨트롤이 지워지면 지워져서 잃은 것과 구분되지 않아서다(WP-3423).
 * 사용자가 지우지 않아도 주기 갱신으로 행이 빠지는 목록용이고, 메뉴·확인창을 거쳐 지우는 목록은 켜지 않는다(여닫는 사이 초점이 잠깐 body 로 가면 잊어 복구하지 못한다).
 * scope 는 지금 목록이 무엇의 목록인지(보기·검색 조건)를 나타낸다 — 바뀐 커밋에서 기억한 컨트롤이 이미 사라졌으면 옮기지 않고 잊는다.
 * 다른 목록의 같은 자리는 상관없는 항목이라서다(WP-3567). 컨트롤이 남아 있으면 기억을 잇고, 주지 않으면 늘 같은 목록으로 본다.
 * 목록 요소는 상태로 들고 있다 — 빈 목록이면 다른 화면을 그리다 첫 메시지가 오면 목록을 그리는 곳(이슈 채팅)에서도 그때 리스너를 단다
 * (ref 객체를 효과 의존성으로 두면 마운트 때 목록이 없을 경우 영영 달지 못한다).
 */
export function useListFocusRescue(
  items: unknown,
  fallback?: (lost: HTMLElement) => HTMLElement | null,
  rowSelector: string = DEFAULT_ROW_SELECTOR,
  rowTarget?: (row: HTMLElement, lost: HTMLElement) => HTMLElement | null,
  forgetOnLeave = false,
  scope?: string,
) {
  const [list, setList] = useState<HTMLElement | null>(null);
  const last = useRef<LastFocus | null>(null);

  useEffect(() => {
    if (!list) return;
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) last.current = snapshot(list, e.target, rowSelector);
    };
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      // 목록 밖 실제 요소로 옮겨 갔으면 잊는다 — 확인창·시트·토스트 같은 오버레이는 이 행을 다루는 중이다.
      // 단, 목록 자체를 담은 오버레이(이슈 채팅 드로어)는 예외가 아니다 — 그 안의 작성칸으로 옮겨 간 것은 목록을 떠난 것이다.
      if (!(next instanceof Element) || list.contains(next)) return;
      const overlay = next.closest(TRANSIENT_OVERLAY_SELECTOR);
      if (!overlay || overlay.contains(list)) last.current = null;
    };
    // 화면에서 멀어 접힌 행(WP-3282)의 컨트롤은 사용자가 지운 것이 아니다 — 접는 순간 잊는다.
    const onCollapse = (e: Event) => {
      if (last.current && e.target === last.current.row) last.current = null;
    };
    list.addEventListener(MESSAGE_ROW_COLLAPSE_EVENT, onCollapse);
    list.addEventListener('focusin', onFocusIn);
    list.addEventListener('focusout', onFocusOut);
    // 리스너를 달기 전에 이미 초점이 안에 있으면 focusin 을 못 받는다(마운트 직후 상세에서 돌아온 초점 복귀, WP-3423) — 지금 기억한다.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== list && list.contains(active)) last.current = snapshot(list, active, rowSelector);
    return () => {
      list.removeEventListener(MESSAGE_ROW_COLLAPSE_EVENT, onCollapse);
      list.removeEventListener('focusin', onFocusIn);
      list.removeEventListener('focusout', onFocusOut);
    };
  }, [list, rowSelector]);

  // 누르는 순간이 아니라 초점이 정말 떠났을 때만 잊는다 — 터치로 굴리면 눌러도 초점은 그대로다.
  // focusout 만으로는 가를 수 없어 마이크로태스크 뒤에 본다 — 요소가 지워지거나 옮겨질 때, 창이 초점을 잃을 때도 relatedTarget 없이 온다.
  // 지워졌으면(연결 끊김) 구할 대상이고, 초점이 그대로면(옮긴 뒤 되돌아옴·창 전환) 떠난 것이 아니다.
  useEffect(() => {
    if (!list || !forgetOnLeave) return;
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget) return;
      const el = e.target;
      queueMicrotask(() => {
        if (last.current?.el === el && last.current.el.isConnected && document.activeElement !== el) last.current = null;
      });
    };
    list.addEventListener('focusout', onFocusOut);
    return () => list.removeEventListener('focusout', onFocusOut);
  }, [list, forgetOnLeave]);

  // 조건이 바뀌며 사라진 컨트롤은 지운 것이 아니다 — 새 목록이 나중에 와도 끌어가지 않게 잊는다(WP-3567).
  // 같은 커밋의 복구보다 먼저 돌아야 해 아래 복구 효과 앞에 둔다.
  useEffect(() => {
    if (last.current && !last.current.el.isConnected) last.current = null;
  }, [scope]);

  // 행 안의 더 좁은 복구가 먼저 돌게 일반 효과로 둔다 — 반응 컨트롤(useReactionFocusRestore, 레이아웃 효과)과 수정 종료 뒤
  // 「수정」 버튼 복귀(useRestoreFocusOnExit, 자식의 일반 효과)가 먼저 포커스를 잡으면 body 가 아니어서 여기선 손대지 않는다.
  useEffect(() => {
    const prev = last.current;
    if (!list || !prev) return;
    if (prev.el.isConnected) {
      // 초점은 그대로여도 다른 행이 옮겨 가면 자리가 달라진다 — 나중에 이 행이 빠질 때를 위해 지금 자리를 다시 기억한다(WP-3423).
      last.current = snapshot(list, prev.el, rowSelector);
      return;
    }
    if (!focusLost(list)) return;
    // 행에 초점을 줄 때 — rowTarget 이 가리키는 요소가 있으면 그쪽(이미 탭 순서에 있어 tabindex 를 달지 않는다), 없으면 행 자체
    // 비활성·숨김 등으로 rowTarget 에 포커스가 안 갔으면 행 자체로 되돌린다(WP-2577)
    const focusIn = (row: HTMLElement) => {
      const target = rowTarget?.(row, prev.el);
      target?.focus({ preventScroll: true });
      if (!target || document.activeElement !== target) focusRow(row);
    };
    if (prev.row?.isConnected) {
      focusIn(prev.row);
      return;
    }
    const rows = rowsOf(list, rowSelector);
    const row = prev.index >= 0 ? rows[Math.min(landingIndex(prev, rows), rows.length - 1)] : undefined;
    if (row) focusIn(row);
    else fallback?.(prev.el)?.focus({ preventScroll: true });
  }, [list, items, fallback, rowSelector, rowTarget]);

  return setList;
}
