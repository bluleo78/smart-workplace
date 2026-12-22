// 게시판 삭제 확인(WP-3158) — 게시판 이름을 똑같이 적어야 지울 수 있다. 거절되면 창에 사유를 보이고 남는다.
import { Loader2 } from 'lucide-react'
import { useState } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useDeleteBoard } from '@/hooks/queries/useBoards'
import { extractApiError } from '@/lib/api-error'

/** 서버의 이름 정리와 같게 — 앞뒤 공백·유니코드 조합 차이는 무시한다. */
const normalize = (value: string) => value.trim().normalize('NFC')

export function DeleteBoardDialog({ boardId, boardName, onDeleted }: { boardId: number; boardName: string; onDeleted: () => void }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const remove = useDeleteBoard(boardId)
  const matches = normalize(typed) === normalize(boardName)

  const changeOpen = (next: boolean) => {
    // 지우는 중에는 닫지 않는다. 닫으면 입력·사유를 비운다.
    if (remove.isPending) return
    setOpen(next)
    if (!next) {
      setTyped('')
      remove.reset()
    }
  }
  const confirm = () => remove.mutate(normalize(typed), { onSuccess: onDeleted })

  return (
    <AlertDialog open={open} onOpenChange={changeOpen}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" className="text-destructive">
          게시판 삭제
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>게시판 삭제</AlertDialogTitle>
          <AlertDialogDescription>
            글·댓글·첨부가 모두 지워지고 되돌릴 수 없습니다. 지우려면 게시판 이름 「{boardName}」을 적어 주세요.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          <Label htmlFor="board-delete-name">게시판 이름</Label>
          <Input
            id="board-delete-name"
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-invalid={remove.isError || undefined}
            aria-describedby={remove.isError ? 'board-delete-error' : undefined}
          />
          <FormError id="board-delete-error">
            {remove.isError ? extractApiError(remove.error, '게시판을 삭제하지 못했습니다') : null}
          </FormError>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>취소</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!matches || remove.isPending}
            onClick={(e) => {
              // 성공해야 화면을 옮긴다 — Radix 의 기본 닫기를 막는다.
              e.preventDefault()
              confirm()
            }}
          >
            {remove.isPending && <Loader2 aria-hidden="true" className="animate-spin" />}
            삭제
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
