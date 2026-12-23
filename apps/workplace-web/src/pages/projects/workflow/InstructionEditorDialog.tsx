// 노드 지시 편집 창(WP-2092 → WP-2177) — 「<노드 이름> 지시」 머리, 서식 편집칸(InstructionRichEditor), 취소·저장 바닥의 앱 대화상자.
// 지시는 노트와 같은 서식 편집칸에서 결과 모습으로 고치고, 저장할 때 마크다운으로 넘긴다. 표기만 바뀐 글은 고친 것으로 보지 않는다.
import { useLayoutEffect, useRef, useState } from 'react'

import { useAiPanelAwareDialog } from '@/components/ai/useAiPanelAwareDialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { isImeComposing } from '@/lib/imeKey'
import { cn } from '@/lib/utils'

import { isInstructionChanged } from './instructionMarkdown'
import { InstructionRichEditor, type InstructionRichEditorHandle } from './InstructionRichEditor'

export interface InstructionEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  nodeName: string
  text: string
  readOnly: boolean
  /** 편집칸 아래에 띄울 안내(예: 노드가 사라져 저장할 수 없음) — 없으면 띄우지 않는다 */
  notice?: string | null
  /** 저장 — 지시가 비면 null, 바꾸지 않았으면 부르지 않는다. */
  onApply: (next: string | null) => void
}

/** 저장할 값 — 비었으면(공백뿐 포함) 지시를 지운다(null). */
function toApplied(md: string): string | null {
  return md.trim() === '' ? null : md
}

/** 초점을 갖던 요소가 문서에서 빠졌거나 꺼져 더는 초점을 둘 수 없는가(WP-3331). */
function isGoneOrDisabled(el: HTMLElement): boolean {
  return !el.isConnected || el.matches(':disabled')
}

/**
 * 노드 지시 편집 창. AI 옆 패널과 공존(useAiPanelAwareDialog, WP-54)한다.
 * 편집 상태(draft·기준 글·충돌 알림·버릴지 확인)는 <Dialog> 밖, 이 컴포넌트가 든다 — AI 패널을 열고 닫으면 modal 값이 바뀌어
 * Radix 가 Content 를 다른 컴포넌트로 다시 마운트하는데, 상태가 Content 안에 있으면 고치던 글이 사라졌다.
 * 편집칸은 마운트 때만 value 를 읽으므로 늘 draft 를 넘긴다 — 다시 마운트돼도 고친 글로 시작한다.
 * 상태는 마운트 때 text 에서 시작하므로 호출부는 열려 있는 동안만 마운트한다(열 때마다 새로 시작).
 */
export function InstructionEditorDialog({ open, onOpenChange, nodeName, text, readOnly, notice, onApply }: InstructionEditorDialogProps) {
  // 편집칸의 지금 글(마크다운) — 편집칸 onChange 가 채운다
  const [draft, setDraft] = useState(text)
  // 창을 연 때의 지시 — 저장 때 draft 와 비교한다. 열린 사이 AI·YAML 탭이 text prop 을 바꿔도 안 고친 채 저장하면 옛 글로 덮지 않는다
  const [openedText, setOpenedText] = useState(text)
  // 편집칸을 새 글로 다시 마운트할 때 올리는 번호 — 「새 글 불러오기」로 기준 글이 바뀔 때만
  const [editorSeq, setEditorSeq] = useState(0)
  // 고친 글을 두고 닫으려 할 때의 「버릴까요?」 확인
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  // 창을 연 뒤 다른 곳에서 지시가 바뀐 채 저장을 눌렀을 때 보이는 알림(덮어쓰기 전에 사용자가 고르게 한다)
  // 알림을 띄운 때의 text(null 이면 알림 없음) — 알림 뒤 text 가 또 바뀌면 이 값과 달라져 다시 경고한다
  const [warnedText, setWarnedText] = useState<string | null>(null)
  // text 가 연 때의 글로 돌아오면 알림 기억도 비운다 — 남겨 두면 다음 바깥 변경에 저장을 누르지 않았는데도 알림이 저절로 다시 뜬다
  // (렌더 중 상태 조정 — effect 로 하면 한 번은 낡은 알림이 그려진다)
  // 바깥 변경 여부 — 글자만 다르고 표기만 바뀐 경우(YAML 탭이 끝 줄바꿈을 바꿈 등)는 변경으로 보지 않는다(정규화 결과는 캐시된다)
  const externalChanged = text !== openedText && isInstructionChanged(openedText, text)
  if (warnedText !== null && !externalChanged) setWarnedText(null)

  /**
   * 닫으면 잃을 고친 글이 있는가 — 지금 글이 연 때의 글과도, 지금 text(다른 곳에서 바뀐 글)와도 뜻이 다르다.
   * 저장의 덮어쓰기 알림과 닫기 확인이 같은 규칙을 쓴다. 마크다운 정규화가 들어 키 입력마다가 아니라 누를 때만 판정한다.
   */
  const isDirty = (): boolean => isInstructionChanged(openedText, draft) && isInstructionChanged(text, draft)

  /** 닫기 요청(Esc·취소·닫기) — 고친 글이 있으면 버릴지 먼저 묻는다. 읽기 전용이 된 창(노드 사라짐)에도 아직 복사하지 않은 글이 있을 수 있어 같이 본다. */
  const requestClose = () => {
    if (isDirty()) setConfirmDiscard(true)
    else onOpenChange(false)
  }

  const aiAware = useAiPanelAwareDialog({
    open,
    size: 'wide',
    handlers: {
      // Radix 가 Esc 를 편집칸보다 먼저(문서 캡처) 받는다 — 닫기는 여기서 직접 한다.
      // 한글 조합 중 Esc 는 조합 취소 몫이라 아무것도 하지 않고, 아니면 고친 글이 있을 때 버릴지 묻는다.
      onEscapeKeyDown: (e) => {
        e.preventDefault()
        if (isImeComposing(e)) return
        requestClose()
      },
      // 바깥(그래프·서랍) 클릭·포커스로는 닫지 않는다 — 고치던 글이 확인 없이 버려지므로 닫기는 취소·저장·Esc 로만
      // (AI 패널 쪽 상호작용 허용은 훅이 먼저 처리한다)
      onInteractOutside: (e) => e.preventDefault(),
    },
  })

  // 잠길 때 초점 둘 곳(WP-3331) — 본문 손잡이와, 창 안(링크 팝오버 포함)에서 마지막으로 초점을 받은 요소
  const editorRef = useRef<InstructionRichEditorHandle>(null)
  const lastFocusRef = useRef<HTMLElement | null>(null)
  // 읽기 전용이 되며 초점을 갖던 단추가 사라지거나 꺼지면 지시 본문으로 옮긴다. 창 밖(AI 패널 등)이나 「마크다운 원문」처럼
  // 남아 있는 자리의 초점은 빼앗지 않는다. 링크 주소 칸은 이 커밋엔 아직 남아 있어 EditorLinkButton 의 onCloseAutoFocus 가 맡는다.
  // layout effect 여야 Radix 초점 가두기(MutationObserver)가 사라진 단추를 알아채 창 상자로 초점을 옮기기 전에 본문에 줄 수 있다.
  useLayoutEffect(() => {
    const last = lastFocusRef.current
    if (!readOnly || !last || !isGoneOrDisabled(last)) return
    const active = document.activeElement
    if (active === null || active === document.body || active === last) editorRef.current?.focusBody()
  }, [readOnly])

  /** 주어진 글로 저장하고 닫는다. 읽기 전용이면 저장하지 않는다. */
  const commit = (next: string) => {
    if (readOnly) return
    onApply(toApplied(next))
    onOpenChange(false)
  }

  /** 저장 — 바뀐 것이 없으면 onApply 없이 닫는다. 연 뒤 다른 곳에서 지시가 바뀌었으면 잃을 게 있을 때만 덮어쓰기 전에 알린다. */
  const save = () => {
    if (readOnly) return
    if (externalChanged) {
      if (isDirty()) setWarnedText(text)
      else onOpenChange(false)
      return
    }
    if (isInstructionChanged(openedText, draft)) onApply(toApplied(draft))
    onOpenChange(false)
  }

  /** 새 글 불러오기 — 지금 지시로 편집칸을 다시 마운트하고(고친 글은 버린다) 기준도 새로 잡는다. */
  const reload = () => {
    setDraft(text)
    setOpenedText(text)
    setWarnedText(null)
    setEditorSeq((n) => n + 1)
  }

  /** 그래도 저장 — 알림 뒤 text 가 또 바뀌었으면 최신 글을 못 본 것이므로 저장하지 않고 알림만 새로 한다. */
  const forceSave = () => {
    if (text !== warnedText) {
      setWarnedText(text)
      return
    }
    commit(draft)
  }

  // 알림은 아직 연 때와 다를 때만 — 다시 원래 글로 돌아왔거나(text === openedText) 읽기 전용이면 감춘다
  const showConflict = warnedText !== null && !readOnly && externalChanged
  const title = `${nodeName} 지시`

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())} modal={aiAware.modal}>
      {aiAware.overlay}
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        data-testid="instruction-editor-dialog"
        className={cn(
          'flex h-[calc(100dvh-4rem)] flex-col overflow-hidden sm:max-w-[min(72rem,calc(100%-2rem))]',
          aiAware.contentClassName,
          !aiAware.modal && 'lg:max-w-[min(72rem,calc(100%-var(--right-dock-width)-2rem))]',
        )}
        {...aiAware.contentProps}
        onFocusCapture={(e) => {
          lastFocusRef.current = e.target as HTMLElement
        }}
      >
        <DialogHeader>
          <DialogTitle className="truncate">{title}</DialogTitle>
        </DialogHeader>

        <InstructionRichEditor
          ref={editorRef}
          key={editorSeq}
          className="flex-1"
          value={draft}
          onChange={setDraft}
          readOnly={readOnly}
          onSubmitShortcut={readOnly ? undefined : save}
          ariaLabel="지시"
          sourceTitle={title}
        />

        {notice && (
          <div role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
            {notice}
          </div>
        )}
        {showConflict && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-md bg-muted px-3 py-2 text-sm">
            <span>창을 연 뒤 다른 곳에서 이 지시가 바뀌었습니다.</span>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={reload}>
                새 글 불러오기
              </Button>
              <Button type="button" size="sm" onClick={forceSave}>
                그래도 저장
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className="-mx-6 border-t px-6 pt-4">
          {/* 취소·닫기는 같은 단추이고 글자만 바뀐다 — 잠겨도 초점이 남고 「버릴까요?」를 닫으면 여기로 돌아온다(WP-3331) */}
          <Button type="button" variant="outline" onClick={requestClose}>
            {readOnly ? '닫기' : '취소'}
          </Button>
          {!readOnly && (
            <Button type="button" onClick={save}>
              저장
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      {/* 고친 글을 두고 닫을 때의 확인 — 저장하지 않은 채 닫으면 고친 지시가 사라진다.
          읽기 전용(노드가 사라짐 등)에는 저장 단추가 없어 「저장하지 않은 변경」이 어색하다 — 작성 창과 같은 말로 묻고, 남기려면 원문을 복사하라고 안내한다. */}
      <AlertDialog open={open && confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent
          data-testid="instruction-discard-dialog"
          // 확인창을 띄운 사이 잠겨(잠겼다 풀려 단추가 새로 그려져도) 돌아갈 단추가 없어졌으면 기본 복원(body 로 떨어짐) 대신 본문에 준다(WP-3331)
          onCloseAutoFocus={(e) => {
            const last = lastFocusRef.current
            if (!last || !isGoneOrDisabled(last)) return
            e.preventDefault()
            editorRef.current?.focusBody()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{readOnly ? '작성 중인 내용을 버릴까요?' : '저장하지 않은 변경을 버릴까요?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {readOnly
                ? '이 지시는 저장할 수 없습니다. 고친 글이 필요하면 「마크다운 원문」에서 복사한 뒤 닫으세요.'
                : '닫으면 고친 지시가 사라집니다.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>계속 편집</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => onOpenChange(false)}>
              버리기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  )
}
