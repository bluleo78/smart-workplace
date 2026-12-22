// 필독 글의 「확인」 상자(WP-3167) — 확인할 사람에게 단추를, 확인한 뒤에는 「확인했습니다」를 보인다.
import { CircleCheck, Loader2 } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { useConfirmBoardPost } from '@/hooks/queries/useBoardMustRead'
import type { BoardPostDetail } from '@/types/board'

export function BoardConfirmBox({ post }: { post: BoardPostDetail }) {
  const confirm = useConfirmBoardPost(post.boardId, post.id)
  const confirmed = !post.canConfirm && post.mustRead && post.confirmedAt != null
  const done = useRef<HTMLParagraphElement>(null)
  // 눌러서 확인한 경우만 초점을 옮긴다 — 누른 단추가 사라지기 때문.
  const pressed = useRef(false)
  useEffect(() => {
    if (confirmed && pressed.current) done.current?.focus()
  }, [confirmed])

  if (!post.canConfirm && !confirmed) return null
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-4 py-3">
      {confirmed ? (
        <p
          ref={done}
          tabIndex={-1}
          className="flex items-center gap-2 rounded-sm text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CircleCheck className="h-4 w-4 text-success" aria-hidden="true" />
          <span>확인했습니다</span>
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">필독 글은 확인을 누르면 내 필독 목록에서 빠집니다</p>
          <Button
            type="button"
            size="sm"
            className="pointer-coarse:h-11"
            disabled={confirm.isPending}
            onClick={() => {
              pressed.current = true
              confirm.mutate()
            }}
          >
            {confirm.isPending && <Loader2 aria-hidden="true" className="animate-spin" />}
            확인
          </Button>
        </>
      )}
    </div>
  )
}
