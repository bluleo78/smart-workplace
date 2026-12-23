import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { useDiscardBoardDraft } from '@/hooks/queries/useBoardDrafts'

/** AI 초안 버리기 확인(WP-3169) — 초안 목록과 홈 AI 카드가 함께 쓴다. 확인하면 버린다. */
export function DiscardDraftDialog({
  draft,
  open,
  onOpenChange,
}: {
  draft: { id: number; title: string } | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const discard = useDiscardBoardDraft()
  return (
    <DeleteConfirmDialog
      entityName="초안"
      itemName={draft?.title ?? ''}
      title="초안을 버릴까요?"
      // 비슷한 초안이 여럿일 수 있어 어느 것인지 제목을 보인다.
      description={`「${draft?.title ?? ''}」 초안을 버립니다. 버린 초안은 되돌릴 수 없습니다.`}
      actionLabel="버리기"
      open={open}
      onOpenChange={onOpenChange}
      onConfirm={() => draft && discard.mutate(draft.id)}
    />
  )
}
