import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'

import { useWorkflowRename, WORKFLOW_NAME_MAX } from './useWorkflowRename'

/**
 * 「⋯」 › 「이름 바꾸기」 창(WP-3326) — 지금 이름이 선택된 채 열리고, 서버 거절(겹치는 이름 등)은 입력 아래에 보이며 창을 연 채 둔다.
 * 저장 중에는 입력·단추를 잠그고 Esc·바깥 누름·✕ 로도 닫지 않는다.
 */
export function RenameWorkflowDialog({ open, onOpenChange, name, onRename }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  /** 정리한 이름을 저장한다 — reject 하면 메시지를 입력 아래에 보인다 */
  onRename: (name: string) => Promise<void>
}) {
  const { draft, setDraft, saving, error, canSave, save, reset } = useWorkflowRename({
    name, onRename, onSaved: () => onOpenChange(false),
  })
  // 열 때마다 지금 이름에서 다시 시작한다 — 지난번에 버린 글자·오류가 남지 않게(렌더 중 상태 보정)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) reset()
  }
  // Enter 저장 — 한글 조합 확정 Enter 와 macOS Chrome 이 뒤이어 보내는 꼬리 Enter 는 거른다
  const enterKey = useSingleLineEnter()
  const inputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()
  // 저장 중 잠긴 입력은 초점을 잃는다 — 실패하면 바로 고칠 수 있게 돌려준다
  useEffect(() => {
    if (error) inputRef.current?.focus()
  }, [error])

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next) }}>
      <DialogContent
        // 지금 이름의 전체 선택은 창이 열릴 때 한 번만 — 다른 곳에 갔다 돌아온 커서 자리는 건드리지 않는다
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
      >
        <DialogHeader>
          <DialogTitle>워크플로우 이름 바꾸기</DialogTitle>
          <DialogDescription>새 이름을 입력합니다.</DialogDescription>
        </DialogHeader>
        <form noValidate className="space-y-4" onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}>
          <label className="grid gap-1 text-sm font-medium">
            이름
            <Input
              ref={inputRef}
              maxLength={WORKFLOW_NAME_MAX}
              disabled={saving}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onCompositionEnd={enterKey.onCompositionEnd}
              onKeyDown={(event) => enterKey.handleEnter(event, () => void save())}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </label>
          {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>취소</Button>
            <Button type="submit" disabled={!canSave}>{saving ? '저장 중…' : '저장'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
