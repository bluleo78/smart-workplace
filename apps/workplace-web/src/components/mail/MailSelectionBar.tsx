// 메일 목록 다중 선택 막대(WP-2541) — 목록 위에 뜨는 일괄 작업 줄.
// 목록 폭(약 320~450px)에서 한 줄로 들어가게 단추는 아이콘만(h-8 w-8)이고 이름은 aria-label·title 로 준다.
// 어떤 작업을 보일지는 호출 측이 넘기는 avail(mailMoveAvailability)이 정한다 — 상세·행 단추와 같은 판정.
import { Archive, FolderInput, MailOpen, Trash2, Undo2, X } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

import { SelectAllCheckbox } from '@/components/SelectAllCheckbox'
import { Button } from '@/components/ui/button'
import type { MailMoveAvailability, MailMoveTargetOption } from '@/lib/mailMoveActions'
import type { MailMoveTarget } from '@/types/mailFolder'

import { MailMoveMenu } from './MailMoveMenu'

/** 아이콘 단추 하나 — aria-label 과 title 을 같은 이름으로 둔다(옮기기 메뉴 trigger 도 같은 모양을 쓴다). */
function BarButton({ label, testId, children, ...rest }: { label: string; testId: string; children: ReactNode } & ComponentProps<typeof Button>) {
  // rest 를 Button 에 펼친다 — 옮기기 메뉴의 trigger(asChild)가 ref·열기 이벤트·aria 속성을 이 단추에 주입하기 때문.
  return (
    <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label={label} title={label} data-testid={testId} {...rest}>
      {children}
    </Button>
  )
}

/**
 * 선택 막대 — 모두 선택 체크박스 · 「n개 선택」 · 작업 단추들(읽음·보관·옮기기·삭제·되살리기) · 선택 해제(오른쪽 끝).
 * allSelected 가 아니면 체크박스는 「일부 선택」 모양이다(막대는 1통 이상 고른 때만 뜨므로).
 */
export function MailSelectionBar({
  count,
  allSelected,
  onToggleAll,
  avail,
  targets,
  onMarkRead,
  onArchive,
  onTrash,
  onRestore,
  onMove,
  onClear,
}: {
  count: number
  allSelected: boolean
  onToggleAll: () => void
  avail: MailMoveAvailability
  targets: readonly MailMoveTargetOption[]
  onMarkRead: () => void
  onArchive: () => void
  onTrash: () => void
  onRestore: () => void
  onMove: (t: MailMoveTarget) => void
  onClear: () => void
}) {
  return (
    <div role="toolbar" aria-label="메일 일괄 작업" className="flex min-w-0 items-center gap-1 border-b bg-muted/40 px-2 py-1">
      <SelectAllCheckbox
        aria-label="모두 선택"
        data-testid="mail-select-all"
        className="mx-1 h-4 w-4 shrink-0"
        checked={allSelected}
        indeterminate={!allSelected}
        onChange={onToggleAll}
      />
      <span data-testid="mail-selection-count" className="min-w-0 flex-1 truncate text-sm font-medium">
        {count}개 선택
      </span>
      <BarButton label="읽음으로 표시" testId="mail-bulk-read" onClick={onMarkRead}>
        <MailOpen aria-hidden />
      </BarButton>
      {avail.archive && (
        <BarButton label="보관" testId="mail-bulk-archive" onClick={onArchive}>
          <Archive aria-hidden />
        </BarButton>
      )}
      {avail.move && (
        <MailMoveMenu
          targets={targets}
          onPick={onMove}
          testIdPrefix="mail-bulk-move-target"
          trigger={
            <BarButton label="옮기기" testId="mail-bulk-move">
              <FolderInput aria-hidden />
            </BarButton>
          }
        />
      )}
      {avail.trash && (
        <BarButton label="삭제" testId="mail-bulk-trash" onClick={onTrash}>
          <Trash2 aria-hidden />
        </BarButton>
      )}
      {avail.restore && (
        <BarButton label="되살리기" testId="mail-bulk-restore" onClick={onRestore}>
          <Undo2 aria-hidden />
        </BarButton>
      )}
      <BarButton label="선택 해제" testId="mail-bulk-clear" onClick={onClear}>
        <X aria-hidden />
      </BarButton>
    </div>
  )
}
