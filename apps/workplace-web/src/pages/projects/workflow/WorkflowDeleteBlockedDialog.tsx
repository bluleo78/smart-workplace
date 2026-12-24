import { useState } from 'react'

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

/**
 * 진행 중인 실행이 있어 삭제할 수 없을 때의 창(WP-3326) — 몇 건인지 알리고 「실행 보기」로 안내한다.
 * 확인 창을 열고 보니 실행이 있으면 그 자리에서 이 창으로 바뀌므로 같은 AlertDialog 모양을 쓴다.
 * 열린 채 실행이 모두 끝나면(0건) 확인 창으로 바꾸지 않고 글만 바꾼다 — 단추는 그대로라 누르려던 클릭이 「삭제」가 되지 않는다.
 */
export function WorkflowDeleteBlockedDialog({ open, onOpenChange, name, running, onShowRuns, onCloseAutoFocus }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  running: number
  onShowRuns: () => void
  /** 닫힐 때 초점 — 확인 창과 바뀌어도 처음 연 단추로 돌아가게 호출부가 맡는다 */
  onCloseAutoFocus: (event: Event) => void
}) {
  // 닫히는 동안 다시 읽은 건수로 글이 바뀌어 보이지 않게, 열려 있을 때의 마지막 건수를 든다(렌더 중 상태 보정)
  const [shown, setShown] = useState(running)
  if (open && shown !== running) setShown(running)
  const finished = shown === 0
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{finished ? '진행 중인 실행이 끝났습니다' : '워크플로우를 삭제할 수 없습니다'}</AlertDialogTitle>
          <AlertDialogDescription>
            {finished
              ? `"${name}" 워크플로우를 이제 삭제할 수 있습니다. 창을 닫고 「워크플로우 삭제」를 다시 눌러 주세요.`
              : `"${name}" 워크플로우에 진행 중인 실행이 ${shown}건 있어 삭제할 수 없습니다. 실행이 끝나거나 취소된 뒤 삭제해 주세요.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>닫기</AlertDialogCancel>
          <AlertDialogAction onClick={onShowRuns}>실행 보기</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
