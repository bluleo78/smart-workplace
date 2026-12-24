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
import { useValueWhileOpen } from '@/hooks/useLastPresent'

/**
 * 노트 페이지 삭제 확인 — controlled(open/onOpenChange). 드롭다운 메뉴 항목에서 열기 위해
 * trigger 기반 DeleteConfirmDialog 대신 별도로 둔다.
 * hasChildren=true 일 때만 하위 페이지 동반 삭제 경고를 표시한다.
 */
export function WikiDeletePageDialog({
  open,
  onOpenChange,
  pageTitle,
  hasChildren = false,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  pageTitle: string
  /** 하위 페이지가 있을 때 true — true 일 때만 동반 삭제 경고 표시. */
  hasChildren?: boolean
  onConfirm: () => void
  /** 닫힌 뒤 자동 포커스 복귀를 호출부가 가로챌 때(preventDefault) — 삭제 뒤 포커스를 인접 행으로 옮기는 용도(WP-3156). */
  onCloseAutoFocus?: (e: Event) => void
}) {
  // 호출부는 닫는 순간 제목·하위 여부를 비운다 — 닫힘 애니메이션 동안에는 열려 있던 때의 값으로 그린다(WP-3487).
  const shownTitle = useValueWhileOpen(pageTitle, open)
  const shownHasChildren = useValueWhileOpen(hasChildren, open)

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="wiki-delete-dialog" onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>페이지 삭제</AlertDialogTitle>
          <AlertDialogDescription>
            &quot;{shownTitle || '제목 없음'}&quot; 페이지를 삭제할까요?
            {shownHasChildren && ' 하위 페이지도 함께 삭제되며'} 되돌릴 수 없습니다.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          {/* 파괴적 작업 — destructive 변형으로 실수 클릭 방지 */}
          {/* 닫히는 중인 창의 단추도 눌린다 — 호출부(WikiEditor)의 처리기에는 막는 조건이 없어, 취소한 뒤의 누름이
              삭제 요청을 보내지 않게 열려 있을 때만 부른다(WP-3487). */}
          <AlertDialogAction variant="destructive" onClick={() => open && onConfirm()}>
            삭제
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
