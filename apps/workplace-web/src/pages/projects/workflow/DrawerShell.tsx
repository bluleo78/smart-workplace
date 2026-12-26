import { X } from 'lucide-react'
import { type ReactNode, useCallback, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { isEditableTarget, isPlainEscape } from '@/lib/escapeOverlay'
import { cn } from '@/lib/utils'

import { DOCKED_TOUCH } from './dockedSheet'

/**
 * 서랍 껍데기(WP-2091) — 노드 설정·워크플로우 개요 서랍이 함께 쓰는 틀. 머리 줄(제목 + 「서랍 닫기」)과 본문을 그린다.
 * 넓은 폭: 화면 고정(Sheet)이 아니라 캔버스의 flex 형제(aside)라 캔버스를 밀어내고 앱 옆 패널(AI·도움말)을 덮지 않는다.
 * 넓을 때 연 채 편집기가 좁아지면(WP-3703) 같은 aside 요소가 CSS(@3xl/editor)만으로 편집기 바닥에 붙는 시트 모양이 된다 — 다시 마운트하지 않아 쓰던 글이 남고, 모달이 아니라 도움말·AI 패널을 함께 쓴다.
 * 좁은 폭(narrow, WP-2178): 캔버스 아래에 쌓으면 뷰포트 밖에 열려 눌러도 티가 안 나므로 아래 시트(Sheet)로 띄운다 — 머리·본문은 같다.
 * 서랍 안에서 Esc 를 누르면 닫는다 — 안쪽 컨트롤이 이미 Esc 를 썼거나(defaultPrevented) 입력 칸 안의 Esc 면 그 칸의 일로 두고 닫지 않는다(칸의 포커스만 푼다).
 */
export function DrawerShell({ label, heading, onClose, narrow, shellRef, children }: {
  label: '노드 설정' | '워크플로우 개요'
  /** 머리 줄 왼쪽 — 아이콘·h3 제목 또는 머리 컴포넌트(NodeDrawerHeader: 이름 ✎·⋯ 메뉴). 닫기 단추는 껍데기가 단다 */
  heading: ReactNode
  onClose: () => void
  /** 좁은 폭이면 아래 시트로 그린다 */
  narrow: boolean
  /** 서랍 요소(넓으면 aside, 좁으면 시트 내용)를 위로 알린다 — 편집기가 포커스 이동·시트 높이 관측에 쓴다(WP-2178). 요소가 사라지면 null */
  shellRef?: (element: HTMLElement | null) => void
  children: ReactNode
}) {
  // 두 모양이 같은 요소 ref 를 쓴다 — 입력 칸 Esc 때 포커스를 되돌릴 곳이자 위로 알리는 요소
  const containerRef = useRef<HTMLElement | null>(null)
  const setContainer = useCallback((element: HTMLElement | null) => {
    containerRef.current = element
    shellRef?.(element)
  }, [shellRef])
  // 입력 칸·선택 칸·편집기 안의 Esc 는 서랍이 아니라 그 칸의 몫이다 — 쓰던 글(출력 키 초안 등)을 잃지 않게 칸의 포커스만 풀고 서랍은 남긴다(한 번 더 누르면 닫힌다).
  // blur() 는 포커스를 body 로 보내 두 번째 Esc 가 서랍 밖(window)에서 시작해 AI 패널을 닫는다 — 서랍 자신(tabIndex=-1)으로 옮겨 두 번째 Esc 가 서랍 안에서 닫게 한다.
  // 처리했으면 true(호출자는 닫지 않고 끝낸다).
  const keepEditing = (event: { target: EventTarget | null; preventDefault: () => void }): boolean => {
    if (!isEditableTarget(event.target)) return false
    event.preventDefault()
    containerRef.current?.focus()
    return true
  }
  // 손잡이 막대 — 모달 시트와 바닥 시트 모양이 함께 쓰고, 옆 서랍일 때는 숨는다(WP-3703)
  const handle = <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/30 @3xl/editor:hidden" />
  const head = (
    <div className="flex items-center gap-2 p-3">
      {heading}
      {/* 좁은 폭(아래 시트)은 손가락으로 누르므로 40px 터치 대상 — 넓을 때 연 aside 가 바닥 시트 모양이 된 동안도 같다(WP-3703) */}
      <Button type="button" variant="ghost" size={narrow ? 'icon-lg' : 'icon-sm'} className={cn('ml-auto shrink-0', DOCKED_TOUCH)} aria-label="서랍 닫기" onClick={onClose}><X /></Button>
    </div>
  )

  if (narrow) {
    return (
      // 바깥 탭·Esc 는 Radix 가 onOpenChange(false) 로 알려 준다. MessageActionSheet 와 같은 모양(손잡이 막대·rounded-t-2xl·85dvh·안전 영역).
      <Sheet open onOpenChange={(o) => !o && onClose()}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className="max-h-[85dvh] gap-0 overflow-y-auto rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)] text-sm"
          aria-describedby={undefined}
          ref={setContainer}
          tabIndex={-1}
          // 입력 칸 안의 Esc 는 그 칸의 몫(넓은 서랍과 같은 규칙). 한글 조합 중 Esc 도 닫지 않는다.
          onEscapeKeyDown={(event) => {
            if (event.isComposing) { event.preventDefault(); return }
            keepEditing(event)
          }}
        >
          {handle}
          <SheetTitle className="sr-only">{label}</SheetTitle>
          {head}
          {children}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    // 넓을 때 연 서랍. 편집기가 넓으면(@3xl/editor 이상) 캔버스 오른쪽 380px(왼쪽 경계선), 연 채 좁아지면 캔버스 줄 바닥에 겹치는 시트로
    // 모양만 바뀌고 요소는 그대로다(WP-3703). 위로 15% 는 캔버스를 남긴다. 판단 기준은 편집기 루트 @container/editor(뷰포트 아님).
    // WorkflowGraphEditor 의 applyReveal 이 이 요소의 position(absolute)으로 바닥 시트를 판정하므로 클래스를 바꿀 때 함께 본다.
    <aside
      ref={setContainer}
      aria-label={label}
      // 개요↔노드 서랍이 바뀔 때 서랍 안에 있던 포커스를 새 서랍(이 영역)으로 옮길 수 있게 한다 — 탭 순서에는 넣지 않는다
      tabIndex={-1}
      className="absolute inset-x-0 bottom-0 z-10 flex max-h-[85%] flex-col overflow-y-auto rounded-t-2xl border-t bg-card text-sm shadow-lg outline-none @3xl/editor:static @3xl/editor:z-auto @3xl/editor:max-h-none @3xl/editor:w-[380px] @3xl/editor:shrink-0 @3xl/editor:rounded-none @3xl/editor:border-t-0 @3xl/editor:border-l @3xl/editor:shadow-none"
      onKeyDown={(event) => {
        // 안쪽 컨트롤(메뉴·입력 조합 등)이 Esc 를 먼저 썼거나 한글 조합 중이면 서랍은 닫지 않는다(hooks/useIssueOrigin 과 같은 가드, WP-2091)
        if (!isPlainEscape(event.nativeEvent)) return
        // 입력 칸 안의 Esc 는 그 칸의 몫 — 전역 Esc(AI 패널 닫기)가 함께 닫히지 않게 처리했음은 keepEditing 이 알린다
        if (keepEditing(event)) return
        // 앱 전역 Esc(AI 패널 닫기 등)까지 함께 닫히지 않게 처리했음을 알린다 — 한 번에 하나만 닫힌다
        event.preventDefault()
        onClose()
      }}
    >
      {handle}
      {head}
      {children}
    </aside>
  )
}

/**
 * 「YAML 에서 고치기」 단추 — 서랍·그래프 오류 카드가 같은 이름·모양으로 YAML 보기에 넘긴다(WP-2091).
 * 노드 서랍에서는 컨트롤이 없는 분기(decision)만 쓴다 — 일하는 노드의 설정 탭에서는 뺐다(WP-2179).
 */
export function YamlFixButton({ onClick }: { onClick: () => void }) {
  return <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-10" onClick={onClick}>YAML 에서 고치기</Button>
}

/** 서랍 안 절 하나 — 34px 소제목 줄과 본문. 서랍 제목이 h3 라 절 제목은 h4(제목 단계 건너뛰기 없음 — WP-2054). */
export function DrawerSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-t">
      <div className="flex h-[34px] items-center justify-between px-3">
        <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
        {action}
      </div>
      <div className="space-y-2 px-3 pb-3">{children}</div>
    </section>
  )
}
