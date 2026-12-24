// 줄(메시지·댓글·메일 행) 링크 메뉴(WP-1236) — 마우스 올림 ⋯ 와 우클릭이 같은 메뉴를 연다: 「링크 복사」 + 상세 ⋯ 의 링크 항목(LinkMenuItems).
// 상세 화면과 달리 줄에는 🔗 단추가 없어서 「링크 복사」를 링크 묶음 맨 위에 둔다.
// 줄마다 고유 동작이 있으면(메일 행 답장·보관 등, WP-1730) children 으로 받아 링크 묶음 위에 두고 구분선으로 나눈다 — 우클릭 메뉴는 하나다.
import { Link2 } from 'lucide-react'
import { type MouseEvent, type ReactNode, type RefObject, useRef } from 'react'
import { createPortal } from 'react-dom'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { useMenuFocusReturn } from '@/components/overlay/useMenuFocusReturn'
import type { ShareTarget } from '@/lib/shareTarget'

import { LinkMenuItems } from './LinkMenuItems'
import type { RowLinkMenuAnchor } from './rowLinkMenuAnchor'
import { copyShareLink } from './shareActions'

/**
 * 0 크기 고정 앵커에 붙는 링크 메뉴 — 연 동안만 그린다(닫으면 onClose 로 부른 쪽이 내린다). testId 는 메뉴 내용에 단다.
 * children(줄 고유 동작 항목)이 있으면 링크 묶음 위에 두고 구분선을 넣는다.
 * links 가 false 면 링크 묶음(과 그 위 구분선)을 빼고 children 만 둔다 — 한 메일이 아닌 대상(메일 대화 묶음, WP-2982)은 링크가 뜻이 없다.
 *
 * 비모달(modal={false}) + 투명 덮개(WP-2887): modal 은 열고 닫을 때 body 에 pointer-events:none·스크롤 잠금을 걸어
 * 수백 행 표에서 문서 전체 스타일 재계산으로 UI 가 0.3~0.9초 멈춘다. 대신 body 포털로 투명 덮개를 깔아
 * 바깥 누름은 메뉴만 닫고 아래 요소에 닿지 않게 한다(body 스타일은 건드리지 않는다).
 * 덮개 동작 시험: issue/agentWork/AgentWorkRowMenu.test.tsx
 */
export function RowLinkMenu({
  target,
  anchor,
  onClose,
  testId,
  children,
  links = true,
}: {
  target: ShareTarget
  anchor: RowLinkMenuAnchor
  onClose: () => void
  testId: string
  children?: ReactNode
  links?: boolean
}) {
  // 연 동안만 마운트되므로 항상 열림. 닫힐 때 초점을 연 요소로 돌려준다(WP-1778).
  const focusReturn = useMenuFocusReturn(true, anchor.origin)
  const overlayRef = useRef<HTMLDivElement>(null)
  return (
    <>
      <RowLinkMenuOverlay ref={overlayRef} onClose={onClose} />
      <DropdownMenu open onOpenChange={(o) => !o && onClose()} modal={false}>
        <DropdownMenuTrigger asChild>
          {/* 0 크기 고정 앵커 — 우클릭 지점·⋯ 단추 모서리. 탭 순서·스크린리더에서 뺀다. */}
          <span
            aria-hidden="true"
            tabIndex={-1}
            className="pointer-events-none fixed size-0"
            style={{ left: anchor.x, top: anchor.y }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align={anchor.align}
          sideOffset={4}
          className="w-56"
          data-testid={testId}
          // 앵커가 보이지 않는 span 이라 Radix 기본 복귀는 막고, 앵커 span 대신 메뉴를 연 요소로
          // 초점을 돌려준다 — 항목이 다른 곳으로 초점을 옮겼다면 건드리지 않는다(WP-1778).
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          // 덮개를 누른 것이면 pointerdown 에서 닫지 않는다 — 닫으면 덮개가 mouseup·click 전에 사라져
          // 그 click 이 아래 행에 닿을 수 있다(Firefox·Safari). 덮개가 자기 click 에서 닫는다(WP-2887 리뷰 후속).
          onPointerDownOutside={(e) => {
            if (e.target === overlayRef.current) e.preventDefault()
          }}
        >
          {children && (
            <>
              {children}
              {links && <DropdownMenuSeparator />}
            </>
          )}
          {links && (
            <>
              <DropdownMenuItem data-testid="menu-copy-link" onSelect={() => void copyShareLink(target)}>
                <Link2 aria-hidden="true" /> 링크 복사
              </DropdownMenuItem>
              <LinkMenuItems target={target} origin={anchor.origin} />
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

/**
 * 메뉴 아래 투명 덮개(WP-2887) — 바깥 누름을 받아 메뉴만 닫고 아래 행·링크에 닿지 않게 한다. body 포털이라 body 스타일을 바꾸지 않는다.
 * 메뉴 내용보다 먼저 붙어 같은 z-50 에서도 아래에 깔린다. pointer-events-auto 는 모달 Dialog/Sheet 가 body 에 건 none 을 이긴다.
 */
function RowLinkMenuOverlay({
  ref,
  onClose,
}: {
  ref: RefObject<HTMLDivElement | null>
  onClose: () => void
}) {
  // 덮개 누름의 끝(click·가운데 단추의 auxclick)에서 닫는다 — 부른 쪽 트리로 올라가지 않게 막고.
  const close = (e: MouseEvent) => {
    e.stopPropagation()
    onClose()
  }
  // 누름 중에 온 contextmenu(macOS·Linux 는 mousedown 때 온다)는 바로 닫지 않고 누름이 끝날 때(포인터 캡처가 풀릴 때) 닫는다 —
  // 바로 닫으면 덮개가 mouseup·auxclick 전에 사라져 그 이벤트가 아래 행에 닿는다.
  // idle: 누름 없음 · down: 캡처한 누름 중 · closePending: 누름 중 contextmenu 를 받아 누름이 끝나면 닫음.
  const pressRef = useRef<'idle' | 'down' | 'closePending'>('idle')
  return createPortal(
    <div
      ref={ref}
      data-testid="row-link-menu-overlay"
      aria-hidden="true"
      className="pointer-events-auto fixed inset-0 z-50"
      // 포털이어도 React 이벤트는 부른 쪽 트리로 올라간다 — 행·목록 onClick 이 불리지 않게 막는다.
      // 누름이 끝난 click 에서 닫는다 — 메뉴 내용의 onPointerDownOutside 가 덮개 누름에서는 닫지 않게 막아 둔다.
      // mousedown 기본 동작(초점 이동)도 막는다 — 초점이 body 로 가면 Radix 가 바깥 초점으로 보고 click 전에 닫는다.
      onMouseDown={(e) => e.preventDefault()}
      // 누른 포인터를 덮개에 묶는다 — 메뉴 위로 끌어 놓아도 pointerup·click 이 덮개로 와서, 항목이 골라지지 않고
      // (Radix 항목은 다른 곳에서 시작한 누름도 pointerup 에서 고른다) 메뉴만 닫힌다.
      onPointerDown={(e) => {
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
          pressRef.current = 'down'
        } catch {
          // 실제 포인터가 없는 합성 이벤트(보조 기술·자동화)는 캡처할 수 없다 — 캡처 없이도 click 에서 닫힌다.
        }
      }}
      onLostPointerCapture={() => {
        const pending = pressRef.current === 'closePending'
        pressRef.current = 'idle'
        if (pending) onClose()
      }}
      onClick={close}
      // 가운데 단추 누름은 click 대신 auxclick 이 온다 — 가운데(button 1)만 닫는다. 오른쪽 단추도 auxclick 을 내는데,
      // Windows 처럼 contextmenu 가 mouseup·auxclick 뒤에 오는 곳에서 여기서 닫으면 이어지는 contextmenu 가 아래 행에 닿는다 —
      // 오른쪽 클릭은 onContextMenu 가 닫는다.
      onAuxClick={(e) => {
        if (e.button === 1) close(e)
      }}
      // 우클릭·터치 길게 누르기 — 브라우저 메뉴를 막고 메뉴를 닫는다(pointerdown 에서는 닫지 않으므로 여기서 닫는다).
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (pressRef.current === 'down') pressRef.current = 'closePending'
        else onClose()
      }}
    />,
    document.body,
  )
}
