// src/components/ai/useAiPanelAwareDialog.tsx
// WP-54: 엔티티 다이얼로그(일정·파일 미리보기)가 열린 채로도 AI 사이드 패널에 질문할 수 있게 하는 공통 훅.
//
// 왜: Radix modal Dialog 는 포커스 트랩·바깥 aria-hidden·body pointer-events 차단을 걸어
// "이 회의 참석자 알려줘" 처럼 모달이 열린 대상에 대한 질문을 막는다.
// 무엇을: AI 패널이 side 모드일 때만 다이얼로그를 non-modal 로 바꾸고,
//  - AI 표면(사이드 패널·AI 칩·패널에서 연 포털 레이어 — aiPanelSurface.ts) 상호작용은 다이얼로그를 닫지 않게 하고,
//  - 열린 동안 페이지 영역을 inert 로 만들어 포커스·보조기기가 흐린 페이지로 새지 않게 하고,
//  - 페이지 영역만 덮는 dim 오버레이를 직접 렌더(non-modal 이면 Radix 가 Overlay 를 그리지 않으므로)하고,
//  - 데스크톱(lg+)에서는 다이얼로그를 페이지 영역 중앙으로 옮기고 폭을 클램프해 패널을 가리지 않게 한다.
// closed/fullscreen 에서는 기존 modal 동작(접근성) 그대로다 — 단 모바일 AI 시트는 side 와 같이 취급(모바일의 유일한 AI 표면).
// 호출부 props/className 으로 적용한다. aria-modal 은 Dialog 래퍼가 modal 값으로 단다(side 모드면 없음).
//
// avoidHelp(WP-3507): 도움말 패널 옆으로 비켜서는 창. Radix 는 modal 이 바뀌면 Content 를 교체해 스크롤·재생·iframe 이 사라지므로,
// 공존(coexist)하는 열림 동안은 늘 non-modal 로 두고 modal 이 하던 일(페이지 막기·aria-modal·포커스 이동으로 닫히지 않기)을 훅이 채운다.
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useOptionalAssistant } from '@/components/ai/AIAssistantContext';
import {
  inertPageArea,
  isAiPanelInteraction,
  isInAiPanelDom,
  isInHelpSurface,
  isKeptDockInteraction,
  originalEventOf,
} from '@/components/ai/aiPanelSurface';
import { useOptionalHelpPanel } from '@/components/help/HelpPanelContext';
import { DialogPortal } from '@/components/ui/dialog';
import { useIsMobile } from '@/hooks/useIsMobile';
import { focusLost } from '@/hooks/useRestoreFocusOnExit';
import { isImeComposing } from '@/lib/imeKey';
import { cn } from '@/lib/utils';

// side 모드 데스크톱 배치 — 페이지 영역(뷰포트 - 오른쪽 도킹 칸 폭) 중앙 + 폭 클램프.
// 도킹 칸 폭은 --right-dock-width(index.css :root, AI 옆 패널 + 도움말 패널, WP-1505) 하나를 읽는다 — AI 폭만 빼면
// 도움말이 열린 채 연 대화상자·메일 크게 보기가 도움말을 가렸다.
// Tailwind 는 정적 클래스만 수집하므로 크기별 리터럴로 둔다.
//  - default: 기본 DialogContent(sm:max-w-lg=32rem) 폭을 유지하되 페이지 영역을 넘지 않게 min().
//  - form: 한 단계 넓은 폼(sm:max-w-xl=36rem)의 폭을 유지하되 페이지 영역을 넘지 않게 min() — default 로 덮으면 폼이 좁아진다.
//  - wide: 넓은 미리보기(w-[64rem]·CSS resize)도 드래그로 패널을 덮지 못하게 페이지 영역 폭으로 제한.
/** 페이지 영역(뷰포트 - 오른쪽 도킹 칸 폭) 가운데 — 패널을 가리지 않는 다른 대화상자(메일 작성 크게 보기)도 같은 축을 쓴다. */
export const AI_SIDE_CENTER_CLASS = 'lg:left-[calc((100%-var(--right-dock-width))/2)]';
/** 페이지 영역만 덮는 dim — 오른쪽 도킹 칸(AI·도움말)은 비워 AI 를 그대로 쓰게 한다.
 *  z-[49]: 다이얼로그(z-50)보다 한 단계 아래 — 같은 z 면 DOM 순서로 위아래가 갈리는데, 패널이 닫힌 채 연 다이얼로그에서 칩으로
 *  side 를 열면 다이얼로그가 non-modal 로 다시 마운트되며 오버레이가 뒤에 붙어 다이얼로그 버튼을 덮었다(WP-1261). */
export const AI_SIDE_OVERLAY_CLASS = 'fixed inset-0 z-[49] bg-black/50 lg:right-[var(--right-dock-width)]';
const SIDE_CONTENT_CLASS = {
  default: `${AI_SIDE_CENTER_CLASS} lg:max-w-[min(32rem,calc(100%-var(--right-dock-width)-2rem))]`,
  // form: 한 단계 넓은 폼(sm:max-w-xl=36rem, 일정 편집 폼 WP-801) — 기본(32rem)으로 줄이면 시작·종료 두 칸이 한 줄에 안 들어가 꺾였다.
  form: `${AI_SIDE_CENTER_CLASS} lg:max-w-[min(36rem,calc(100%-var(--right-dock-width)-2rem))]`,
  wide: `${AI_SIDE_CENTER_CLASS} lg:max-w-[calc(100%-var(--right-dock-width)-2rem)]`,
  // lightbox: 화면 전체를 덮는 뷰어(WP-277) — side 모드면 패널 폭만큼 오른쪽을 비운다.
  lightbox: 'lg:right-[var(--right-dock-width)]',
  // drawer: 오른쪽에 붙는 서랍(이슈 채팅, WP-1374) — side 모드면 패널 왼쪽에 붙어 패널을 덮지 않는다.
  drawer: 'lg:right-[var(--right-dock-width)]',
} as const;

interface Options {
  /** 다이얼로그 열림 여부 — side 모드에서 열린 동안만 페이지 영역을 inert 로 만든다. */
  open: boolean;
  /** 콘텐츠 폭 프리셋 — 기본 다이얼로그(default) / 한 단계 넓은 폼(form) / 넓은 미리보기(wide) / 전체 화면 뷰어(lightbox) / 오른쪽 서랍(drawer). */
  size?: keyof typeof SIDE_CONTENT_CLASS;
  /**
   * 호출부 자신의 콘텐츠 핸들러 — 공용 처리 뒤에 이어 붙여 contentProps 에 합친다(호출부는 펼치기만 한다).
   * 공용 처리가 기본 동작을 막았으면(AI 표면 상호작용·모드 전환 재마운트) 열기·Esc·바깥 상호작용 핸들러는 건너뛴다.
   * 닫힘 자동 포커스는 막혔어도 늘 부른다 — 호출부의 포커스 복원 훅이 이번 열림의 상태를 비워야 하므로(스스로 defaultPrevented 를 본다).
   */
  handlers?: Partial<ContentHandlers>;
  /** 도움말 패널이 열리면 그 옆으로 비켜서고, 도움말·「?」 조작으로 닫히지 않는다(WP-3507). */
  avoidHelp?: boolean;
}

/** DialogContent 에 펼칠 이벤트 핸들러 묶음. */
interface ContentHandlers {
  onInteractOutside: (e: Event) => void;
  onEscapeKeyDown: (e: KeyboardEvent) => void;
  onOpenAutoFocus: (e: Event) => void;
  onCloseAutoFocus: (e: Event) => void;
}

interface Result {
  /** `<Dialog modal>` 에 넘길 값 — side 모드이거나 도움말과 공존하면 false. */
  modal: boolean;
  /** 옆에 아무 패널도 없어 화면 전체를 덮는가 — 공존 창은 modal 이 false 라 덮음 표시는 이 값을 본다. */
  covers: boolean;
  /** `<DialogContent>` 에 펼칠 핸들러(공존하며 덮을 때는 aria-modal 도). */
  contentProps: ContentHandlers & { 'aria-modal'?: true };
  /** `<DialogContent className>` 에 cn() 으로 덧붙일 배치 클래스(side 가 아니면 빈 문자열). */
  contentClassName: string;
  /** `<Dialog>` 자식으로 DialogContent 앞에 렌더할 페이지 영역 dim(side 가 아니면 null). */
  overlay: ReactNode;
}

/** AI Provider 가 없을 때의 패널 닫기 — 고정 참조라 콜백 의존성이 렌더마다 바뀌지 않는다. */
const noopClose = () => {};

/** 열려 있는 모달 대화상자 — 그 막이 도움말을 덮으므로 그 안에서 연 창은 비켜서지 않는다. self(이 창의 Content)는 뺀다. */
function hasModalHost(self: HTMLElement | null): boolean {
  const hosts = document.querySelectorAll(
    '[role="dialog"][aria-modal="true"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])',
  );
  return Array.from(hosts).some((host) => host !== self);
}

/** AI 사이드 패널과 공존하는 다이얼로그 props 를 만든다. */
export function useAiPanelAwareDialog({ open, size = 'default', handlers, avoidHelp = false }: Options): Result {
  // 앱 셸 밖 공개 화면(공유 링크 미리보기, WP-1227)엔 AI Provider 가 없다 — AI 패널이 닫힌 것으로 보고 기존 modal 동작을 쓴다.
  const assistant = useOptionalAssistant();
  const mode = assistant?.mode ?? 'closed';
  const close = assistant?.close ?? noopClose;
  // 모바일(<lg)은 side 패널이 없고 AI 가 곧 시트(다이얼로그 위 z-[60] AI 표면, WP-191)이므로,
  // 데스크톱 side 와 같은 "다이얼로그 위 AI 질문" 흐름을 시트에 적용한다. 데스크톱 fullscreen 은 기존대로 modal.
  const isMobile = useIsMobile();
  const legacyModal = !(mode === 'side' || (isMobile && mode === 'fullscreen'));
  // 켜지 않은 창은 도움말 값을 구독하지 않는다 — 도움말 폭을 끄는 동안 창마다 다시 그리지 않게.
  const help = useOptionalHelpPanel(avoidHelp);
  // 이 창의 Content — onOpenAutoFocus 에서 기억한다. state 는 렌더 중 모달 창 판정(자신 빼기)용,
  // ref 는 포커스를 돌려줄 곳: Content 가 교체돼도 예약해 둔 프레임이 그때의 새 Content 를 읽게 한다.
  const [content, setContent] = useState<HTMLElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);

  // 도움말과 공존 — 열릴 때 정하고, 한 번 참이면 닫힐 때까지 참이다(회전으로 모바일 폭이 되어도 Content 가 다시 붙지 않게).
  // 닫히는 순간에는 값을 두고(퇴장 중 modal 이 바뀌면 포커스 복원이 막힌다) 다시 열릴 때 새로 정한다.
  const canCoexist = avoidHelp && help !== null && !isMobile;
  const [session, setSession] = useState(() => ({ open, coexist: open && canCoexist && !hasModalHost(null) }));
  if (session.open !== open) {
    setSession({ open, coexist: open ? canCoexist && !hasModalHost(content) : session.coexist });
  } else if (open && !session.coexist && canCoexist && (help.open || mode === 'side') && !hasModalHost(content)) {
    // 모바일에서 열어 데스크톱 폭이 된 창 등 — 옆 패널이 열리는 때부터 비켜선다.
    setSession({ open, coexist: true });
  }
  const coexist = session.coexist;
  const modal = legacyModal && !coexist;
  const covers = legacyModal && !(coexist && help?.open);

  // side 모드에서 열린 동안 페이지 영역(AppRail·main)을 inert — 포커스 트랩 대신 Tab 이 흐린 페이지로 새지 않고
  // 보조기기에서도 페이지가 숨겨진다(AI 패널·다이얼로그 포털은 제외). 닫힘·모드 전환·언마운트 시 cleanup 으로 해제.
  // aria-modal 은 non-modal(side·모바일 fullscreen)에서만 달지 않는다 — 달면 보조기기가 AI 패널까지 무시해 "모달 위 AI 질문"이 막힌다. modal 이면 Dialog 래퍼가 단다.
  // WP-1468: 셸이 바뀌어도 다이얼로그가 남으므로 isMobile 이 바뀌면 새 셸 DOM 에 inert 를 다시 건다(MailComposeDock 과 같은 처리).
  useEffect(() => {
    if (!open || modal) return;
    return inertPageArea({ keepDock: coexist && !isMobile, blockFloating: coexist });
  }, [open, modal, isMobile, coexist]);

  // 옆 패널을 닫거나 「?」가 헤더로 옮겨져 포커스가 body 로 떨어지면 창으로 돌린다 — 패널 열림·AI 모드가 실제로 바뀐 때만.
  // 도움말이 막 닫힌 때는 「?」에 있어도 가져온다: HelpPanel 이 안에 있던 포커스를 「?」로 돌려주는데(프레임보다 먼저),
  // 그대로 두면 창의 ←/→ 키가 듣지 않는다. 도움말을 열 때·AI 모드만 바뀔 때는 「?」의 포커스를 뺏지 않는다.
  const helpOpen = help?.open ?? false;
  const prevPanels = useRef({ helpOpen, mode });
  useEffect(() => {
    const prev = prevPanels.current;
    prevPanels.current = { helpOpen, mode };
    if (!open || !coexist || (prev.helpOpen === helpOpen && prev.mode === mode)) return;
    const helpClosed = prev.helpOpen && !helpOpen;
    const frame = requestAnimationFrame(() => {
      const target = contentRef.current;
      const onHelpTrigger = document.activeElement?.closest('[data-help-trigger]') != null;
      if ((focusLost() || (helpClosed && onHelpTrigger)) && target?.isConnected) target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, coexist, helpOpen, mode]);

  // 포커스를 쥔 창 안 요소가 사라져도(파일을 넘김, 요약 칸을 닫음) 창으로 돌린다 — modal 일 때 Radix 포커스 가둠이 하던 일이다.
  // 돌리지 않으면 포커스가 body 에 남아 다음 ←/→·확대 키가 듣지 않는다.
  useEffect(() => {
    if (!open || !coexist || !content) return;
    const observer = new MutationObserver((mutations) => {
      if (focusLost() && mutations.some((m) => m.removedNodes.length > 0)) content.focus({ preventScroll: true });
    });
    observer.observe(content, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open, coexist, content]);

  // 최신 modal 값 — Radix 가 언마운트 시 늦게(setTimeout) 부르는 포커스 콜백에서 "지금" 값을 보기 위함.
  // 커밋 직후(layout effect) 갱신하므로 그 setTimeout 콜백 시점엔 항상 최신이다.
  const modalRef = useRef(modal);
  useLayoutEffect(() => {
    modalRef.current = modal;
  }, [modal]);
  // 이번 열림 세션이 진행 중인지 + 닫힐 때 포커스를 돌려줄 요소(대개 트리거).
  // modal↔non-modal 전환은 Radix 가 Content 를 다른 컴포넌트로 교체(언마운트→마운트)하므로
  // shadcn 래퍼의 복원 대상 캡처가 교체 시점 activeElement 로 덮이거나 비워진다 → 여기서 세션 단위로 직접 관리.
  const sessionActive = useRef(false);
  const restoreTarget = useRef<HTMLElement | null>(null);

  // AI 표면을 누르거나 포커스가 그리로 가도 다이얼로그는 닫지 않는다(pointerdown·focusin 모두 이 콜백을 거친다).
  // 그 외 페이지 영역(dim 포함) 상호작용은 기본 동작 — 닫힘.
  // 도움말 옆 창이 있는 동안 도킹 칸·「?」 조작은 어떤 창도 닫지 않고, 공존 창은 포커스 이동만으로는 닫히지 않는다(modal 때와 같게).
  const onInteractOutside = useCallback(
    (e: Event) => {
      const original = originalEventOf(e);
      if (isAiPanelInteraction(e) || isKeptDockInteraction(e) || (coexist && original?.type === 'focusin')) e.preventDefault();
    },
    [coexist],
  );

  // Esc: AI 표면에서 누르면 다이얼로그가 아니라 패널만 닫는다.
  // Radix 의 Esc 리스너(document)가 AIAssistantProvider 단축키의 window 리스너보다 먼저 돌고, 여기서 preventDefault 하면
  // 전역 리스너는 defaultPrevented 라 패널을 닫지 않으므로 패널 닫기를 직접 호출한다(둘이 동시에 닫히지 않음).
  const onEscapeKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (isInAiPanelDom(e.target)) {
        e.preventDefault();
        close();
        return;
      }
      // 도움말에서 누른 Esc 는 창을 두고, 검색어가 있으면 지우고 없으면 도움말을 닫는다. 한글 조합 중에는 아무것도 하지 않는다.
      if (!coexist || !help || !isInHelpSurface(e.target)) return;
      e.preventDefault();
      if (isImeComposing(e)) return;
      if (help.searchActive) help.clearSearch();
      else help.setOpen(false);
    },
    [close, coexist, help],
  );

  // 열림 자동 포커스: 세션 첫 마운트에서만 복원 대상을 캡처한다.
  // 세션 중 재마운트(모드 전환)가 non-modal 로 바뀐 것이라면 포커스를 다이얼로그로 끌어오지 않는다
  // — ⌘K 로 패널을 연 사용자가 바로 패널 입력창에 타이핑할 수 있게(패널 autoFocus 유지).
  const onOpenAutoFocus = useCallback((e: Event) => {
    if (e.currentTarget instanceof HTMLElement) {
      contentRef.current = e.currentTarget;
      setContent(e.currentTarget);
    }
    if (!sessionActive.current) {
      sessionActive.current = true;
      const active = document.activeElement;
      restoreTarget.current = active instanceof HTMLElement && active !== document.body ? active : null;
      return;
    }
    if (!modalRef.current) e.preventDefault();
  }, []);

  // 닫힘 자동 포커스: 이 콜백이 렌더될 때의 modal 과 지금 modal 이 다르면 "닫힘"이 아니라 모드 전환에 따른
  // Content 교체다 → 포커스 복원을 막는다(안 막으면 패널 입력창의 포커스를 트리거가 뺏는다).
  // 실제 닫힘이면 세션 첫 열림 때 캡처한 요소로 포커스를 돌려준다(shadcn 래퍼와 같은 규칙, 교체에도 안전).
  // (클로저의 modal 은 이 콜백이 만들어진 렌더 시점 값, modalRef.current 는 지금 값이다.)
  const onCloseAutoFocus = useCallback(
    (e: Event) => {
      if (modal !== modalRef.current) {
        e.preventDefault();
        return;
      }
      sessionActive.current = false;
      const target = restoreTarget.current;
      restoreTarget.current = null;
      if (target && target.isConnected) {
        e.preventDefault();
        target.focus();
      }
    },
    [modal],
  );

  // 호출부 핸들러를 공용 처리 뒤에 잇는다(Options.handlers 규칙) — 호출부가 공용 핸들러를 하나씩 감싸 부르지 않게.
  const extra = handlers ?? {};
  const { onInteractOutside: extraInteract, onEscapeKeyDown: extraEscape, onOpenAutoFocus: extraOpen, onCloseAutoFocus: extraClose } = extra;
  const composedInteractOutside = useCallback(
    (e: Event) => {
      onInteractOutside(e);
      if (!e.defaultPrevented) extraInteract?.(e);
    },
    [onInteractOutside, extraInteract],
  );
  const composedEscapeKeyDown = useCallback(
    (e: KeyboardEvent) => {
      onEscapeKeyDown(e);
      if (!e.defaultPrevented) extraEscape?.(e);
    },
    [onEscapeKeyDown, extraEscape],
  );
  const composedOpenAutoFocus = useCallback(
    (e: Event) => {
      onOpenAutoFocus(e);
      if (!e.defaultPrevented) extraOpen?.(e);
    },
    [onOpenAutoFocus, extraOpen],
  );
  const composedCloseAutoFocus = useCallback(
    (e: Event) => {
      onCloseAutoFocus(e);
      extraClose?.(e);
    },
    [onCloseAutoFocus, extraClose],
  );

  return {
    modal,
    covers,
    contentProps: {
      // 키를 아예 빼야 한다 — undefined 를 펼치면 Dialog 래퍼가 단 aria-modal 이 지워진다.
      ...(coexist && covers ? { 'aria-modal': true as const } : {}),
      onInteractOutside: composedInteractOutside,
      onEscapeKeyDown: composedEscapeKeyDown,
      onOpenAutoFocus: composedOpenAutoFocus,
      onCloseAutoFocus: composedCloseAutoFocus,
    },
    contentClassName: modal ? '' : SIDE_CONTENT_CLASS[size],
    // 페이지 영역 dim — 기존 DialogOverlay 와 같은 톤(bg-black/50·z-50). 데스크톱에선 패널 폭만큼 우측을 비워
    // 패널은 덮지 않는다(모바일은 AI 시트 레이어가 z-[60] 이라 inset-0 이어도 시트 아래에 깔린다).
    // DialogPortal 은 다이얼로그가 열려 있을 때만 렌더되므로 닫히면 함께 사라진다. 클릭 시 바깥 클릭으로 닫힘.
    overlay: modal ? null : (
      <DialogPortal>
        {/* data-state 를 직접 달아 DialogOverlay 와 같은 진입/퇴장 페이드 — DialogPortal 의 Presence 가 퇴장 애니메이션을 기다린다. */}
        <div
          aria-hidden
          data-state={open ? 'open' : 'closed'}
          data-testid="ai-aware-dialog-overlay"
          className={cn(
            AI_SIDE_OVERLAY_CLASS,
            'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
          )}
        />
      </DialogPortal>
    ),
  };
}
