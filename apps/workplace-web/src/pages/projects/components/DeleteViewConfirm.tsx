// 저장된 뷰 삭제 확인 — 즉시 삭제 방지, 앱 전체 삭제 UX 패턴과 일관성 유지 (#188).
// 프로젝트 ViewChipBar 와 「모든 이슈」 AllIssuesViewChips 가 같은 문구·모양으로 쓴다.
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

interface Props {
  /** 삭제 확인 대상 뷰 이름 — null 이면 닫힘. */
  targetName: string | null | undefined
  /** 열림 여부(대상 id 가 있는지). */
  open: boolean
  /** 닫기(취소·바깥 클릭·확인 뒤). */
  onClose: () => void
  /** 확인(삭제) 눌렀을 때 — 호출 뒤 창은 닫힌다. */
  onConfirm: () => void
}

export function DeleteViewConfirm({ targetName, open, onClose, onConfirm }: Props) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>저장된 뷰 삭제</AlertDialogTitle>
          <AlertDialogDescription>
            &apos;{targetName}&apos; 뷰를 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              onConfirm()
              onClose()
            }}
          >
            삭제
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
