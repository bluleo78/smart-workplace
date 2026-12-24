// 임시보관함 목록(WP-577) — 받은편지함 목록 열 자리에 그린다. 행을 누르면 상세 패널이 아니라 작성창이 그 내용으로 열린다.
// 삭제는 데스크톱 행 hover 휴지통 단추(WP-2624)와 ⋯ 메뉴에 둔다(모바일 스와이프는 없다). 지운 뒤 토스트 「되돌리기」로 다시 만든다.
import { FilePen, PenLine, Trash2 } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'

import { EmptyState } from '@/components/layout/EmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { MailPausedStatus } from '@/components/mail/MailPausedStatus'
import { useMailListUnavailable } from '@/components/mail/useMailListUnavailable'
import { DropdownMenuItem } from '@/components/overlay/dropdown-menu'
import { useIsMobile } from '@/hooks/useIsMobile'
import { draftRecipientsLabel } from '@/lib/mailDraftCompose'
import { formatReceivedAt } from '@/lib/mailListTime'
import { mailSubjectText } from '@/lib/mailSubject'
import { cn } from '@/lib/utils'

import { useDeleteMailDraft, useMailDrafts, useOpenMailDraft } from '../../hooks/queries/useMailDrafts'
import type { MailDraftSummary } from '../../types/mailDraft'
import { MailListRowShell } from './MailListRowShell'
import { ROW_HOVER_ACTIONS_CLASS, ROW_ICON_BUTTON_CLASS } from './mailRowIconButton'

/** 임시보관함 한 행 — 「임시저장」 표식 · 받는사람 · 첨부 · 저장 시각 · ⋯ / 제목 / 미리보기. */
function DraftRow({
  d,
  onOpen,
  onDelete,
  showTrash,
  deleting,
}: {
  d: MailDraftSummary
  onOpen: () => void
  onDelete: () => void
  /** 행 hover 휴지통 단추를 그릴지 — 휴대폰(useIsMobile)은 hover 가 없어 끈다. */
  showTrash: boolean
  /** 이 행을 지우는 중이면 휴지통 단추를 막아 연속 클릭이 DELETE 를 두 번 보내 오류 토스트를 띄우지 않게 한다(WP-2624). */
  deleting: boolean
}) {
  const recipients = draftRecipientsLabel(d.to)
  // WP-2742: 칸에 그리는 글(받는 사람이 없으면 「받는사람 없음」) — 말줄임으로 잘려도 호버 title 로 전체를 읽게 같은 글을 쓴다.
  const recipientsText = recipients || '받는사람 없음'
  return (
    <MailListRowShell
      testId={`mail-draft-row-${d.id}`}
      onOpen={onOpen}
      openTestId={`mail-draft-row-open-${d.id}`}
      openLabel={`임시저장 ${recipientsText} ${mailSubjectText(d.subject)}`}
      lead={
        <>
          {/* 임시저장 표식 — 보낸 메일·받은 메일과 한눈에 구분되게 빨간 글자(Gmail 의 Draft 표식과 같은 역할). */}
          <span className="shrink-0 text-xs font-semibold text-destructive-text">임시저장</span>
          <span className={cn('min-w-0 flex-1 truncate text-sm', !recipients && 'text-muted-foreground')} title={recipientsText}>
            {recipientsText}
          </span>
        </>
      }
      attachmentCount={d.attachmentCount}
      attachmentTestId={`mail-draft-attachment-${d.id}`}
      trailing={
        <>
          {/* 행 hover 휴지통 — 받은편지함 행 hover 묶음과 같은 모양. 행 열기와 분리하려고 클릭을 멈춘다.
              32px 단추 묶음(WP-3102)은 폭 0 으로 접혀도 높이가 있어, 공용 ROW_HOVER_ACTIONS_CLASS 의 -my-2 가 행 높이에 16px 만 잡히게 해 행이 늘지 않는다. */}
          {showTrash && (
            <span data-testid={`mail-draft-actions-${d.id}`} className={ROW_HOVER_ACTIONS_CLASS} onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                data-testid={`mail-draft-trash-${d.id}`}
                aria-label="삭제"
                title="삭제"
                onClick={onDelete}
                disabled={deleting}
                className={cn(ROW_ICON_BUTTON_CLASS, 'text-destructive hover:text-destructive')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </span>
          )}
          <span className="shrink-0 text-xs text-muted-foreground">{formatReceivedAt(d.updatedAt)}</span>
        </>
      }
      menuTestId={`mail-draft-menu-${d.id}`}
      menuLabel="임시저장 메뉴"
      menuItems={
        <>
          <DropdownMenuItem data-testid={`mail-draft-open-${d.id}`} onSelect={onOpen}>
            <PenLine /> 이어 쓰기
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" data-testid={`mail-draft-delete-${d.id}`} onSelect={onDelete}>
            <Trash2 /> 삭제
          </DropdownMenuItem>
        </>
      }
      subject={d.subject}
      preview={d.preview}
    />
  )
}

/** 임시보관함 목록 열 — 끊김·오류·로딩·빈 상태·행 목록. */
export function MailDraftsList({ accountId }: { accountId: number }) {
  const draftsQuery = useMailDrafts(accountId)
  const { data, isLoading } = draftsQuery
  // 받은 적 없이 끊긴 목록을 「없습니다」로 보이지 않게(WP-3473).
  // 받아 둔 목록의 재조회 실패는 목록을 두고 배너로만 알린다(WP-3491).
  const { paused, errorProps, bannerProps } = useMailListUnavailable(
    draftsQuery,
    accountId,
    '임시보관함을 불러오지 못했습니다',
    '임시보관함을 다시 불러오지 못했습니다',
  )
  const openDraft = useOpenMailDraft()
  const del = useDeleteMailDraft(accountId)
  // 휴대폰에는 hover 가 없어 행 휴지통 단추를 그리지 않는다 — ⋯ 「삭제」로 지운다(WP-2624).
  const isMobile = useIsMobile()
  // 지우는 중인 임시저장 id(WP-2624). 같은 틱의 연속 클릭은 다시 그리기 전이라 disabled 로 못 막아 ref 로 동기 차단하고,
  // 단추 막기(disabled)는 state 로 그린다. 여러 행을 잇달아 지워도 각 행이 풀리게 mutate 콜백(마지막 호출만 불린다) 대신
  // 호출마다 따로 끝나는 mutateAsync 의 finally 에서 푼다. 실패 안내는 훅의 onError 가 띄우므로 여기서는 삼킨다.
  const deletingRef = useRef(new Set<number>())
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<number>>(() => new Set())
  const deleteDraft = async (d: MailDraftSummary) => {
    if (deletingRef.current.has(d.id)) return
    deletingRef.current.add(d.id)
    setDeletingIds(new Set(deletingRef.current))
    try {
      await del.mutateAsync(d)
    } catch {
      // 실패 안내는 훅의 onError 가 띄운다.
    } finally {
      deletingRef.current.delete(d.id)
      setDeletingIds(new Set(deletingRef.current))
    }
  }

  let body: ReactNode
  // 안내를 로딩보다 먼저 본다 — 다시 부르는 동안에도 단추·초점이 남게.
  if (errorProps) body = <LoadErrorState {...errorProps} testId="mail-drafts-error" />
  else if (isLoading) body = <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>
  else if (!data || data.length === 0) {
    body = (
      <EmptyState
        testId="mail-drafts-empty"
        className="gap-2 py-16"
        icon={FilePen}
        title="임시저장한 메일이 없습니다"
        description="쓰다가 닫은 메일은 여기에 저장됩니다."
      />
    )
  } else {
    body = (
      <div data-testid="mail-drafts-list" className="flex-1 overflow-y-auto">
        {data.map((d) => (
          // 임시보관함에서 여는 것은 새 작성이라 작성 방식 기본값대로 연다(WP-1744).
          <DraftRow key={d.id} d={d} onOpen={() => void openDraft(d.id, { placement: 'default' })} onDelete={() => void deleteDraft(d)} showTrash={!isMobile} deleting={deletingIds.has(d.id)} />
        ))}
      </div>
    )
  }
  return (
    <>
      <MailPausedStatus paused={paused} />
      {/* 본문 앞의 고정 자리 — 배너가 뜨고 사라져도 행 노드가 그대로다. */}
      {bannerProps && <LoadErrorState {...bannerProps} variant="banner" className="px-4 py-3" testId="mail-drafts-error" />}
      {body}
    </>
  )
}

/** 임시보관함의 오른쪽 칸(데스크톱) — 행을 누르면 작성창이 열리므로 상세 대신 안내만. */
export function MailDraftsDetailEmpty() {
  return (
    // WP-1947: 공용 EmptyState(짝인 MailScheduledDetailEmpty 와 같은 부품).
    <EmptyState
      testId="mail-drafts-detail-empty"
      className="h-full justify-center gap-3"
      icon={FilePen}
      grouped
      title="임시저장한 메일을 고르세요"
      description="누르면 작성창에서 이어 쓸 수 있습니다"
    />
  )
}
