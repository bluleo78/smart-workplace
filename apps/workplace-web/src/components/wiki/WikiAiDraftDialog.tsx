import { RenameDialog } from '@/components/ui/rename-dialog'

/**
 * 노트 「AI 초안 작성」 대화상자의 주제 상한 — 서버 초안 API(`WikiAiRequest.prompt` `@Size(max=4000)`)와 같은 값(WP-2675).
 * 이름용 기본 40 자를 그대로 쓰면 긴 주제가 잘리므로 여기서만 넉넉하게 넘긴다.
 */
export const WIKI_AI_DRAFT_TOPIC_MAX = 4000

interface WikiAiDraftDialogProps {
  /** 대화상자 열림 여부 */
  open: boolean
  /** 확인 — 입력한 주제를 초안 액션에 넘긴다 */
  onConfirm: (topic: string) => void
  /** 취소·닫기 */
  onClose: () => void
  /** 닫히며 초점을 되돌리기 직전 — 연 단추가 사라진 창의 초점을 호출부가 챙긴다(WP-3607). */
  onCloseAutoFocus?: (event: Event) => void
}

/**
 * 「AI 초안 작성」 주제 입력 대화상자 — WikiEditor 가 쓰는 길이 상한·안내를 이 컴포넌트에 모아 두어,
 * 이름이 아니라 긴 글을 받는 칸임을 테스트로 고정한다(WP-2675 리뷰 후속).
 * maxLength·limitNotice 를 여기서 정하면 WikiEditor 를 통째로 띄우지 않고도 시험할 수 있다.
 */
export function WikiAiDraftDialog({ open, onConfirm, onClose, onCloseAutoFocus }: WikiAiDraftDialogProps) {
  return (
    <RenameDialog
      open={open}
      title="AI 초안 작성"
      // 이름이 아니라 초안 주제를 받는 칸이라 기본 "이름" 접근 이름 대신 실제 용도를 알린다(WP-2673).
      inputLabel="초안 주제"
      description="초안을 쓸 주제를 입력하세요"
      initialValue=""
      maxLength={WIKI_AI_DRAFT_TOPIC_MAX}
      limitNotice
      onConfirm={onConfirm}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  )
}