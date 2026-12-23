// 이미 회의록이 있는 노트에서 「새로 추가」·「바꾸기」를 고르는 창(WP-3234).
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export interface MinutesChoiceDialogProps {
  open: boolean
  /** 아직 쓰지 않은 녹음이 있어 「새로 추가」를 할 수 있는가. */
  canAdd: boolean
  onChoose(mode: 'ADD' | 'REPLACE'): void
  onClose(): void
}

export function MinutesChoiceDialog({ open, canAdd, onChoose, onClose }: MinutesChoiceDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{canAdd ? '이미 작성된 회의록이 있습니다' : '회의록 바꾸기'}</DialogTitle>
          <DialogDescription>
            {canAdd && <span className="block">새로 추가하면 아직 쓰지 않은 녹음으로 본문 아래에 더합니다</span>}
            <span className="block">작성된 항목을 바꿉니다. 고친 내용도 바뀝니다. 이전 내용은 버전 기록에 남습니다</span>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            취소
          </Button>
          {canAdd && (
            <Button type="button" variant="outline" onClick={() => onChoose('ADD')}>
              새로 추가
            </Button>
          )}
          <Button type="button" onClick={() => onChoose('REPLACE')}>
            바꾸기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
