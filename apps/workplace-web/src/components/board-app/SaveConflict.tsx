// 저장 실패·버리기 확인(WP-3158) — 게시글 편집기와 게시판 설정이 같은 모양으로 쓴다.
import { pageGutterClass } from '@/components/layout/Page'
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
import { cn } from '@/lib/utils'

/**
 * 저장 실패 안내 — 머리말과 스크롤 본문 사이에 두어 긴 화면의 끝에서 저장해도 보인다.
 * onReload 를 주면(남이 먼저 고친 충돌) 「새로 불러오기」를 보인다. widthClass 는 화면 본문의 폭.
 */
export function SaveFailureBanner({
  message,
  widthClass,
  onReload,
  reloadDisabled,
}: {
  message: string
  widthClass: string
  onReload?: () => void
  reloadDisabled?: boolean
}) {
  return (
    <div className={cn(pageGutterClass, 'shrink-0 pt-3')}>
      <div
        role="alert"
        className={cn(widthClass, 'flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 px-3 py-2')}
      >
        <p className="text-sm text-destructive">{message}</p>
        {onReload && (
          <Button type="button" variant="outline" size="sm" disabled={reloadDisabled} onClick={onReload}>
            새로 불러오기
          </Button>
        )}
      </div>
    </div>
  )
}

/** 쓰던 내용을 버리는 확인 — 나가기와 새로 불러오기가 함께 쓴다. */
export function ConfirmDiscard({
  open,
  title,
  description,
  action,
  cancel,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description: string
  action: string
  cancel: string
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
