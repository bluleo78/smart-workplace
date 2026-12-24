import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

import { useWorkflowRename } from './useWorkflowRename'

/**
 * 「⋯」 › 「이름 바꾸기」 창(WP-3326) — 지금 이름이 선택된 채 열리고, 서버 거절(겹치는 이름 등)은 입력 아래에 보이며 창을 연 채 둔다.
 * 저장 중에는 입력·단추를 잠그고 Esc·바깥 누름·✕ 로도 닫지 않는다.
 */
export function RenameWorkflowDialog({ open, onOpenChange, name, onRename, onCloseAutoFocus }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  /** 정리한 이름을 저장한다 — reject 하면 메시지를 입력 아래에 보인다 */
  onRename: (name: string) => Promise<void>
  /** 닫힐 때 초점 — 연 단추가 사라졌을 수 있어 호출부가 맡는다 */
  onCloseAutoFocus: (event: Event) => void
}) {
  const { inputRef, inputProps, saving, error, errorId, canSave, save, reset } = useWorkflowRename({
    name, onRename, onSaved: () => onOpenChange(false),
  })
  // 열 때마다 지금 이름에서 다시 시작한다 — 지난번에 버린 글자·오류가 남지 않게(렌더 중 상태 보정)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) reset()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next) }}>
      <DialogContent
        // 지금 이름의 전체 선택은 창이 열릴 때 한 번만 — 다른 곳에 갔다 돌아온 커서 자리는 건드리지 않는다
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
        onCloseAutoFocus={onCloseAutoFocus}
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
            <Input ref={inputRef} {...inputProps} />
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
