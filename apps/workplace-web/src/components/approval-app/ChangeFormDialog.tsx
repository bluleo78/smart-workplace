// 「양식 바꾸기」 단추와 다이얼로그(WP-3399) — 작성 화면을 떠나지 않고 양식 카드 목록에서 다른 양식을 고른다.
// 단추는 화면 폭에 따라 헤더와 본문 사이를 옮겨 다니므로, 열린 목록이 사라지지 않게 다이얼로그를 따로 두고 열림 상태는 부르는 쪽이 쥔다.
import { RefreshCw } from 'lucide-react'
import { type Ref, type RefObject, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer'
import { useStorageOwner } from '@/hooks/useStorageOwner'
import type { ComposeFormChoice } from '@/lib/approval/compose'
import { readRecentForms } from '@/lib/approval/recentForms'

import { FormPicker } from './FormPicker'

interface ButtonProps {
  open: boolean
  onOpen: () => void
  disabled: boolean
  /** 양식 오류 문구의 id — 있으면 단추에 잇는다. */
  errorId?: string
  /** 양식 오류가 났을 때와 다이얼로그가 닫힐 때 초점을 옮길 단추. */
  buttonRef: Ref<HTMLButtonElement>
}

export function ChangeFormButton({ open, onOpen, disabled, errorId, buttonRef }: ButtonProps) {
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="ghost"
      size="sm"
      className="pointer-coarse:h-11"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-describedby={errorId}
      onClick={onOpen}
    >
      <RefreshCw aria-hidden="true" />
      양식 바꾸기
    </Button>
  )
}

/** 최근 쓴 양식까지 채운 카드 목록 — 다이얼로그가 열렸을 때만 그려져, 작성 화면이 글자마다 저장소를 읽지 않는다. */
function RecentFormPicker(props: {
  choices: ComposeFormChoice[]
  currentId: number
  onPick: (form: ComposeFormChoice) => void
}) {
  const owner = useStorageOwner()
  return <FormPicker {...props} recentIds={readRecentForms(owner)} />
}

interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  choices: ComposeFormChoice[]
  currentId: number
  /** 다른 양식을 골랐을 때 — 지금 양식을 누르면 부르지 않고 닫기만 한다. */
  onChange: (form: ComposeFormChoice) => void
  /** 지금 자리의 「양식 바꾸기」 단추 — 닫으면 여기로 초점을 돌린다. */
  buttonRef: RefObject<HTMLButtonElement | null>
}

export function ChangeFormDialog({ open, onOpenChange, choices, currentId, onChange, buttonRef }: DialogProps) {
  const coarse = useIsCoarsePointer()
  const contentRef = useRef<HTMLDivElement>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* 제목과 닫기 단추는 두고 목록만 스크롤한다. */}
      <DialogContent
        ref={contentRef}
        aria-describedby={undefined}
        className="flex flex-col overflow-hidden sm:max-w-3xl"
        // 터치 기기는 초점을 창 자체에 둔다 — 필터 입력에 가면 화면 키보드가 카드를 가린다. 마우스 기기는 기본대로 입력 칸.
        onOpenAutoFocus={(e) => {
          if (!coarse) return
          e.preventDefault()
          contentRef.current?.focus()
        }}
        // 열 때의 단추는 폭이 바뀌며 새로 그려졌을 수 있다 — 지금 자리의 단추로 돌린다.
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          buttonRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>양식 바꾸기</DialogTitle>
        </DialogHeader>
        {/* 위아래 여백은 카드·입력 칸의 포커스 링이 잘리지 않을 자리다. */}
        <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6 py-1">
          <RecentFormPicker
            choices={choices}
            currentId={currentId}
            onPick={(form) => {
              onOpenChange(false)
              if (form.id !== currentId) onChange(form)
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
