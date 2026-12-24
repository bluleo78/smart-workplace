// 예약됨 목록(WP-1787) — 보낼 시각을 정해 둔 메일. 행 모양은 임시보관함(MailDraftsList)과 같은 3줄이되 첫 줄 앞이 「임시저장」 표식 대신
// 보낼 시각(주색)이다. 행을 누르면 예약을 풀고(cancel-send → 임시보관함으로 돌아옴) 그 임시저장을 쓰기 창으로 연다.
// ⋯ 메뉴: 「바로 보내기」(지금 나간다)·「예약 취소」(예약만 풀어 임시보관함으로 옮긴다). 늦었으면(409·404) 훅이 「이미 보냄」으로 알린다.
import { Clock, Send, Undo2 } from 'lucide-react'
import { type ReactNode, useRef } from 'react'
import { toast } from 'sonner'

import { EmptyState } from '@/components/layout/EmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { MailPausedStatus } from '@/components/mail/MailPausedStatus'
import { useMailListUnavailable } from '@/components/mail/useMailListUnavailable'
import { DropdownMenuItem } from '@/components/overlay/dropdown-menu'
import { parseAddressList, recipientShortName } from '@/lib/mailRecipients'
import { formatScheduleLabel } from '@/lib/mailSchedule'
import { mailSubjectText } from '@/lib/mailSubject'
import { cn } from '@/lib/utils'

import {
  useCancelScheduledMail,
  useOpenMailDraft,
  useScheduledMailDrafts,
  useSendScheduledNow,
} from '../../hooks/queries/useMailDrafts'
import type { MailScheduledSummary } from '../../types/mailDraft'
import { MailListRowShell } from './MailListRowShell'

/** 받는 사람 라벨 — 1명은 이름, 2명 이상은 「김지은 외 2명」(첫 사람 + 나머지 수). 없으면 빈 문자열. */
function scheduledRecipientsLabel(to: string[]): string {
  const names = to.flatMap((raw) => parseAddressList(raw)).map(recipientShortName)
  if (names.length <= 1) return names[0] ?? ''
  return `${names[0]} 외 ${names.length - 1}명`
}

/** 예약 한 행 — 시각 · 받는 사람 · 첨부 · ⋯ / 제목 / 미리보기. 행은 버튼이 아니다(⋯ 버튼 중첩 금지 — 임시보관함 행과 같은 방식). */
function ScheduledRow({
  d,
  now,
  onOpen,
  onSendNow,
  onCancel,
}: {
  d: MailScheduledSummary
  now: Date
  onOpen: () => void
  onSendNow: () => void
  onCancel: () => void
}) {
  const recipients = scheduledRecipientsLabel(d.to)
  // WP-2742: 칸에 그리는 글(받는 사람이 없으면 「받는사람 없음」) — 말줄임으로 잘려도 호버 title 로 전체를 읽게 같은 글을 쓴다.
  const recipientsText = recipients || '받는사람 없음'
  const at = formatScheduleLabel(new Date(d.sendAt), now)
  return (
    <MailListRowShell
      testId="mail-scheduled-row"
      rowAttrs={{ 'data-draft-id': d.id }}
      onOpen={onOpen}
      openLabel={`예약 ${at} ${recipientsText} ${mailSubjectText(d.subject)}`}
      lead={
        <>
          <span data-testid="mail-scheduled-at" className="flex shrink-0 items-center gap-1 text-xs font-semibold text-primary">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {at}
          </span>
          <span className={cn('min-w-0 flex-1 truncate text-sm', !recipients && 'text-muted-foreground')} title={recipientsText}>
            {recipientsText}
          </span>
        </>
      }
      attachmentCount={d.attachmentCount}
      menuTestId="mail-scheduled-more"
      menuLabel="예약 메뉴"
      menuItems={
        <>
          <DropdownMenuItem data-testid="mail-scheduled-send-now" onSelect={onSendNow}>
            <Send /> 바로 보내기
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="mail-scheduled-cancel" onSelect={onCancel}>
            <Undo2 /> 예약 취소
          </DropdownMenuItem>
        </>
      }
      subject={d.subject}
      preview={d.preview}
    />
  )
}

/** 예약됨 목록 열 — 끊김·오류·로딩·빈 상태·행 목록(보낼 시각 오름차순은 서버 순서 그대로). */
export function MailScheduledList({ accountId }: { accountId: number }) {
  const scheduledQuery = useScheduledMailDrafts(accountId)
  const { data, isLoading } = scheduledQuery
  // 받은 적 없이 끊긴 목록을 「없음」으로 보이지 않게(WP-3473).
  // 받아 둔 목록의 재조회 실패는 목록을 두고 배너로만 알린다(WP-3491).
  const { paused, errorProps, bannerProps } = useMailListUnavailable(
    scheduledQuery,
    accountId,
    '예약한 메일을 불러오지 못했습니다',
    '예약한 메일을 다시 불러오지 못했습니다',
  )
  const openDraft = useOpenMailDraft()
  const sendNow = useSendScheduledNow(accountId)
  const cancel = useCancelScheduledMail(accountId)
  // 라벨 기준 시각 — 렌더마다 새로 잡는다(30초 재조회·변경으로 다시 그려질 때 「오늘」·「내일」이 갱신된다).
  const now = new Date()
  /**
   * 행 하나에 대한 변경이 진행 중인 id — 같은 행을 연달아 누르면(더블클릭·⋯ 뒤 행) 두 번째 요청이 이미 풀린 예약에 가 409/404 로
   * 「이미 보냄」을 잘못 알리고 첫 요청의 열기가 사라지므로, 진행 중인 행은 무시한다.
   */
  const busy = useRef(new Set<number>())

  /** busy 로 감싸 한 행에 한 번에 하나만 돌린다. 실패는 훅이 토스트로 알리므로 여기서는 삼킨다. */
  const guarded = (id: number, run: () => Promise<void>) => {
    if (busy.current.has(id)) return
    busy.current.add(id)
    void run().catch(() => {}).finally(() => busy.current.delete(id))
  }
  // 호출마다 mutateAsync 의 결과로 이어 간다 — mutate 의 호출별 onSuccess 는 뒤 호출이 시작되면 버려진다(여러 행을 빠르게 누를 때).
  /** 행 열기 — 예약을 먼저 풀고(임시보관함으로 돌아온다) 받은 상세로 쓰기 창을 연다. 풀지 못하면(이미 보냄) 훅이 알리고 열지 않는다. */
  const open = (id: number) =>
    guarded(id, async () => {
      const detail = await cancel.mutateAsync(id)
      await openDraft(id, { detail })
    })
  const sendNowRow = (id: number) =>
    guarded(id, async () => {
      await sendNow.mutateAsync(id)
      toast('곧 보냅니다')
    })
  const cancelRow = (id: number) =>
    guarded(id, async () => {
      await cancel.mutateAsync(id)
      toast('임시보관함으로 옮겼습니다')
    })

  let body: ReactNode
  // 안내를 로딩보다 먼저 본다 — 다시 부르는 동안에도 단추·초점이 남게.
  if (errorProps) body = <LoadErrorState {...errorProps} testId="mail-scheduled-error" />
  else if (isLoading) body = <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>
  else if (!data || data.length === 0) {
    body = (
      <EmptyState
        testId="mail-scheduled-empty"
        className="gap-2 py-16"
        icon={Clock}
        title="예약한 메일 없음"
        description="쓰기 창의 보내기 옆 ▾ 에서 보낼 시각을 정할 수 있습니다."
      />
    )
  } else {
    body = (
      <div data-testid="mail-scheduled-list" className="flex-1 overflow-y-auto">
        {data.map((d) => (
          <ScheduledRow
            key={d.id}
            d={d}
            now={now}
            onOpen={() => open(d.id)}
            onSendNow={() => sendNowRow(d.id)}
            onCancel={() => cancelRow(d.id)}
          />
        ))}
      </div>
    )
  }
  return (
    <>
      <MailPausedStatus paused={paused} />
      {/* 본문 앞의 고정 자리 — 배너가 뜨고 사라져도 행 노드가 그대로다. */}
      {bannerProps && <LoadErrorState {...bannerProps} variant="banner" className="px-4 py-3" testId="mail-scheduled-error" />}
      {body}
    </>
  )
}

/** 예약됨의 오른쪽 칸(데스크톱) — 행을 누르면 쓰기 창이 열리므로 상세 대신 안내만. */
export function MailScheduledDetailEmpty() {
  return (
    <EmptyState
      testId="mail-scheduled-detail-empty"
      className="h-full justify-center gap-3"
      icon={Clock}
      title="예약한 메일 선택"
    />
  )
}
