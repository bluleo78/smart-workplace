// 모바일 액션 바텀시트 — 길게 누르기 등으로 여는 "이 항목에 할 수 있는 일" 목록(44px 행). 채팅 MessageActionSheet 의 스타일을
// 일반화했다(채팅은 이모지 줄 등 고유 요소가 있어 이번엔 이관하지 않음). 액션을 누르면 시트를 먼저 닫고 실행한다 —
// 이어서 여는 다른 시트·토스트가 닫히는 오버레이 밑에 깔리지 않게.
import { Fragment, type ReactNode } from 'react';

import { Separator } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { currentRestoreTarget, handOffDialogOpener, rememberDialogOpener } from '@/hooks/useDialogFocusRestore';
import { startsDestructiveGroup } from '@/lib/startsDestructiveGroup';
import { cn } from '@/lib/utils';

export interface MobileSheetAction {
  /** testid 접미사(`mobile-action-<key>`)이자 React key. */
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** 파괴적 작업 — 빨간 글자. */
  destructive?: boolean;
  /** 지금은 할 수 없는 작업(보관된 공간·원본 유실 등) — 숨기지 않고 흐리게 보여 이유를 짐작하게 한다. */
  disabled?: boolean;
  /** 행 오른쪽 현재 값(예: 이슈 상태 「할 일」) — 열자마자 지금 값을 확인하게 한다(WP-273). */
  hint?: ReactNode;
  /** AI 작업 — AI 강조색(text-ai-accent). */
  ai?: boolean;
  /** 이름 아래 작은 설명(예: 「채팅·이슈로 보내기」 아래 「앱 안 채널·DM·이슈 댓글」, WP-1235) — 이름만으로 어디로 가는지 모호한 항목에. */
  description?: string;
}

/**
 * 열림 초점 — 기본 동작은 그대로 두고, 시트를 연 요소만 기억해 둔다(WP-2057). 이 시트 안 항목이 다른 시트를 열면
 * 그 시트가 닫힐 때 사라진 항목 대신 여기서 기억한 연 요소로 초점을 돌려줄 수 있다(useDialogFocusRestore).
 */
function rememberOpener(e: Event) {
  // 훅의 복원 대상과 같은 규칙(메뉴 항목이면 그 메뉴 트리거)으로 기억한다.
  if (e.currentTarget instanceof HTMLElement) rememberDialogOpener(e.currentTarget, currentRestoreTarget());
}

/** 기본 닫힘 초점 처리 — Radix 기본 복귀(초점 이동)를 막는다. 렌더마다 새 함수를 만들지 않게 모듈에 둔다. */
function preventCloseAutoFocus(e: Event) {
  e.preventDefault();
}

export function MobileActionSheet({
  open, onClose, title, description, actions, testId = 'mobile-action-sheet', aboveAiSheet = false, 'data-help': dataHelp,
  onCloseAutoFocus = preventCloseAutoFocus,
}: {
  open: boolean;
  onClose: () => void;
  /** 시트 상단에 보이는 대상 이름(예: 이슈 제목). */
  title: string;
  description?: string;
  actions: MobileSheetAction[];
  testId?: string;
  /**
   * AI 시트(z-[60]) 안에서 열 때 true — 콘텐츠를 z-[80] 으로 올리고 data-ai-layer 표식을 달아,
   * index.css 규칙이 shadcn 이 내부에서 그리는 딤(overlay)도 함께 올리게 한다(시안 7-2: 시트 위 추가 딤, WP-234).
   */
  aboveAiSheet?: boolean;
  /** 도움말 절 id(WP-1508) — 시트는 포털이라 화면 쪽 data-help 를 물려받지 못해, 열려 있는 동안 도움말 패널이 따라갈 절을 직접 단다. */
  'data-help'?: string;
  /**
   * 닫힐 때의 초점 처리(Radix onCloseAutoFocus) — 기본은 되돌리지 않는다. 시트를 연 단추가 있는 호출부만
   * useMenuFocusReturn 의 반환값을 넘겨, Esc·바깥 클릭으로 닫아도 초점이 body 로 사라지지 않게 한다(WP-1804, 예: ShareSheetButton).
   */
  onCloseAutoFocus?: (e: Event) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        data-testid={testId}
        data-help={dataHelp}
        data-ai-layer={aboveAiSheet || undefined}
        className={cn('max-h-[85dvh] gap-0 rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)]', aboveAiSheet && 'z-[80]')}
        // 트리거 없는 시트 — 기본은 닫힐 때 포커스를 되돌리지 않는다(행으로 포커스가 튀어 스크롤되는 것 방지).
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={rememberOpener}
      >
        <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-muted-foreground/30" />
        {/* break-keep: 한글 제목이 음절 중간에서 끊기지 않게 낱말 단위로 줄바꿈 — 공백 없는 긴 이름은 wrap-break-word 가 그래도 끊어 넘치지 않는다. */}
        <SheetTitle className="line-clamp-2 px-4 pb-1 pt-3 text-base font-semibold wrap-break-word break-keep">{title}</SheetTitle>
        <SheetDescription className="sr-only">{description ?? `${title} 작업`}</SheetDescription>
        <div className="py-1">
          {actions.map((a, i) => (
            <Fragment key={a.key}>
              {startsDestructiveGroup(actions, i) && <Separator decorative={false} className="mx-4 my-1 data-[orientation=horizontal]:w-auto" />}
              <button
                type="button"
                data-testid={`mobile-action-${a.key}`}
                disabled={a.disabled}
                onClick={(e) => {
                  // 내려가는 시트에 동작이 남아 있어도 다시 누른 것은 넘기지 않는다 — 같은 작업이 두 번 실행되지 않게(WP-3466).
                  if (!open) return;
                  // 이어 여는 시트가 이 시트의 연 요소로 초점을 돌려줄 수 있게 넘겨 둔다(WP-2057).
                  handOffDialogOpener(e.currentTarget);
                  onClose();
                  a.onSelect();
                }}
                className={cn(
                  'group flex min-h-11 w-full items-center gap-3 px-4 text-left text-base active:bg-accent disabled:active:bg-transparent [&_svg]:size-5 [&_svg]:shrink-0',
                  a.destructive ? 'text-destructive' : a.ai ? 'text-ai-accent' : 'text-foreground [&_svg]:text-muted-foreground',
                )}
              >
                {/* 막힌 작업은 아이콘·이름만 흐리게 — 오른쪽 hint 가 막힌 이유일 때 읽혀야 하므로 투명도 밖에 둔다(WP-809). */}
                <span className="flex min-w-0 items-center gap-3 group-disabled:opacity-50">
                  {a.icon}
                  {a.description ? (
                    // 설명이 있으면 두 줄 — 이름(본문 크기) 아래 작은 회색 설명. 행 높이는 내용만큼 늘고 최소 44px 는 그대로다.
                    <span className="flex min-w-0 flex-col py-1.5">
                      <span>{a.label}</span>
                      <span className="text-xs text-muted-foreground">{a.description}</span>
                    </span>
                  ) : (
                    a.label
                  )}
                </span>
                {a.hint != null && (
                  <span className="ml-auto flex min-w-0 items-center gap-1 truncate pl-3 text-sm text-muted-foreground">{a.hint}</span>
                )}
              </button>
            </Fragment>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
