// #520 메일→이슈 승격 모달. AI 초안으로 사전채움 → 사용자 수정 → 생성.
// 담당 드롭다운은 선택 프로젝트 멤버(사람+AGENT). 프로젝트 변경 시 멤버 재조회.
// 보고자(WP-954) — 「나」/「보낸 사람」. 기본은 보낸 사람이 그 프로젝트 멤버이거나 OPEN 이면 보낸 사람, 아니면 나. 프로젝트를 바꾸면 그 프로젝트의 기본으로 다시 맞춘다.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { AiLabel } from '@/components/ai/AiLabel'
import { IssueDraftFields, type IssueDraftValue } from '@/components/issue/IssueDraftFields'
import { NoProjectNotice } from '@/components/issue/NoProjectNotice'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useMailPromotePending, usePromoteToIssue } from '@/hooks/queries/useMailMessages'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { useSaveSession } from '@/hooks/useSaveSession'
import { busyPrimaryProps, LOCKED_LABEL_CLASS } from '@/lib/busyControl'
import { clampUtf16 } from '@/lib/clampUtf16'
import { type MailIssueReporter,mailReporterChoice } from '@/lib/mailIssueReporter'
import { cn } from '@/lib/utils'
import { ISSUE_TITLE_MAX_LENGTH } from '@/lib/validations/issue'
import type { MailIssueDraft } from '@/types/mailMessage'

export function MailToIssueDialog({
  open, messageId, draft, draftFailure, mailSubject, onOpenChange, onCreated,
}: {
  open: boolean
  messageId: number
  draft: MailIssueDraft | null
  /** 초안 요청이 실패했다(WP-3453) — 초안이 없을 때 「작성 중」 대신 안내와 다시 시도를 그린다. */
  draftFailure?: { error: unknown; retrying: boolean; onRetry: () => void } | null
  mailSubject: string
  onOpenChange: (v: boolean) => void
  /** 이슈를 만들었다 — 만들기를 시작한 메일 id 를 넘긴다. 창을 닫는 일은 지금 어떤 메일의 창이 열려 있는지 아는 부모가 한다(WP-3427). */
  onCreated: (messageId: number) => void
}) {
  const promote = usePromoteToIssue()
  const contentRef = useRef<HTMLDivElement>(null)
  // 초기 프로젝트: AI 추천 → 없으면 첫 후보.
  const [value, setValue] = useState<IssueDraftValue>({
    title: '', body: '', priority: 'MID', projectKey: '', assigneeIds: [],
  })

  // 초안 도착 시 폼 사전채움.
  useEffect(() => {
    if (!draft) return
    const projectKey = draft.suggestedProjectKey ?? draft.candidateProjects[0]?.key ?? ''
    setValue({
      // AI 초안 제목이 서버 상한을 넘으면 만들 때 400 이 된다(WP-3438).
      title: clampUtf16(draft.title, ISSUE_TITLE_MAX_LENGTH),
      body: draft.body,
      priority: draft.priority,
      projectKey,
      assigneeIds: [],
    })
  }, [draft])

  // 보고자 — 사용자가 고른 값은 그 프로젝트에서만 유지하고, 프로젝트를 바꾸면 그 프로젝트의 기본값으로 돌아간다(상태를 effect 로 맞추지 않고 파생한다).
  const reporterChoice = mailReporterChoice(draft, value.projectKey)
  const [picked, setPicked] = useState<{ projectKey: string; reporter: MailIssueReporter } | null>(null)
  const reporter: MailIssueReporter =
    picked && picked.projectKey === value.projectKey && (picked.reporter === 'ME' || reporterChoice.senderSelectable)
      ? picked.reporter
      : reporterChoice.defaultReporter

  const members = useProjectMembers(value.projectKey)
  // assignable(WP-2639)을 떨어뜨리면 IssueDraftFields 의 담당 후보가 허용 밖 AI 를 거르지 못하므로 그대로 넘긴다. agentGroup(WP-2918)도 구역 나누기에 쓰여 함께 넘긴다.
  const memberOpts = (members.data ?? []).map((m) => ({ userId: m.userId, name: m.name, kind: m.kind, assignable: m.assignable, agentGroup: m.agentGroup }))

  // 서버는 공백뿐인 제목을 400 으로 거절하므로 trim 해서 판정한다(WP-3438). 보내는 값은 그대로다.
  const canSubmit = !!draft && !!value.title.trim() && !!value.projectKey
  // 저장 회차(WP-3427) — 생성을 한 번만 시작하고, 다른 메일로 바뀐 창의 잠금을 앞 생성이 풀지 않게 한다.
  // 닫히는 애니메이션 중에도 제목 칸이 남아 Esc 직후 Enter 가 닿는데, 그 제출도 begin 이 거른다.
  const { saving, begin } = useSaveSession(open, messageId)

  // 취소하고 다시 연 창에서도 앞 생성이 끝날 때까지 새로 만들지 않는다(같은 메일이 두 번 만들어지지 않게).
  // 앞 생성이 성공하면 부모가 그 창을 닫으므로, 그동안 고친 글이 사라지지 않게 칸도 함께 잠근다.
  const promoting = useMailPromotePending(messageId)
  const busy = saving || promoting

  const onSubmit = async () => {
    if (!canSubmit || busy) return
    const attempt = begin()
    if (!attempt) return
    try {
      const { issueKey } = await promote.mutateAsync({
        messageId,
        payload: {
          projectKey: value.projectKey,
          title: value.title,
          body: value.body || undefined,
          priority: value.priority,
          assigneeIds: value.assigneeIds.length ? value.assigneeIds : undefined,
          // 보낸 사람을 고른 경우만 싣는다 — 생략은 나(구버전 서버와도 같은 뜻).
          ...(reporter === 'SENDER' ? { reporter: 'SENDER' as const } : {}),
        },
      })
      toast.success(`이슈 ${issueKey} 를 만들었습니다`)
      onCreated(messageId)
    } catch {
      attempt.release()
      // handleApiError 가 훅에서 토스트 처리.
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent ref={contentRef} data-testid="mail-to-issue-dialog">
        <DialogHeader>
          {/* 괄호 글자 표식 대신 AiLabel(✨ + 글자) — AI 가 채운 초안임을 §7.2 어휘로 표시. */}
          <DialogTitle className="flex items-center gap-2 pl-0">
            이슈로 만들기{' '}
            <AiLabel>AI 초안</AiLabel>
          </DialogTitle>
          <DialogDescription className="sr-only">메일을 이슈로 승격</DialogDescription>
        </DialogHeader>
        {draft ? (
          <IssueDraftFields
            value={value}
            onChange={(patch) => setValue((v) => ({ ...v, ...patch }))}
            candidateProjects={draft.candidateProjects}
            members={memberOpts}
            editable
            onTitleEnter={() => void onSubmit()}
            locked={busy}
          />
        ) : draftFailure ? (
          <LoadErrorState
            title="AI 이슈 초안을 받지 못했습니다"
            error={draftFailure.error}
            onRetry={draftFailure.onRetry}
            retrying={draftFailure.retrying}
            testId="mail-to-issue-draft-error"
            className="py-8"
            // 다시 받은 뒤의 초점은 창 자체 — 이어 누른 Enter 가 기본 순서의 「취소」면 창을 닫고, 제목 칸이면 읽지 않은 초안으로 이슈를 만든다(WP-3453).
            focusAfterRetry={() => contentRef.current}
          />
        ) : (
          <div className="py-8 text-center text-sm text-muted-foreground">이슈 작성 중…</div>
        )}
        {draft?.candidateProjects.length === 0 && <NoProjectNotice />}
        {draft && reporterChoice.visible && (
          <div className="space-y-1.5" data-testid="mail-to-issue-reporter">
            <Label className="text-xs font-medium text-muted-foreground">보고자</Label>
            <RadioGroup
              value={reporter}
              // 저장하는 동안 고른 값은 보내지지 않으므로 무시한다(WP-3427).
              onValueChange={(v) => { if (!busy) setPicked({ projectKey: value.projectKey, reporter: v as MailIssueReporter }) }}
              aria-disabled={busy || undefined}
              className="flex flex-wrap gap-2"
              aria-describedby={reporterChoice.reason ? 'mail-to-issue-reporter-reason' : undefined}
            >
              <Label
                htmlFor="mail-to-issue-reporter-me"
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm font-normal has-[[data-state=checked]]:border-primary',
                  busy && LOCKED_LABEL_CLASS,
                )}
              >
                <RadioGroupItem id="mail-to-issue-reporter-me" value="ME" data-testid="mail-to-issue-reporter-me" />
                나
              </Label>
              <Label
                htmlFor="mail-to-issue-reporter-sender"
                className={cn(
                  'flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm font-normal has-[[data-state=checked]]:border-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50',
                  busy && LOCKED_LABEL_CLASS,
                )}
              >
                <RadioGroupItem
                  id="mail-to-issue-reporter-sender"
                  value="SENDER"
                  disabled={!reporterChoice.senderSelectable}
                  data-testid="mail-to-issue-reporter-sender"
                />
                {/* 구성원이면 구성원 이름, 아니면 주소 — 긴 주소는 말줄임 */}
                <span className="min-w-0 truncate">
                  보낸 사람 ({draft.sender?.name ?? draft.sender?.address ?? '알 수 없음'})
                </span>
              </Label>
            </RadioGroup>
            {reporterChoice.reason && (
              <p id="mail-to-issue-reporter-reason" className="text-xs text-muted-foreground" data-testid="mail-to-issue-reporter-reason">
                {reporterChoice.reason}
              </p>
            )}
          </div>
        )}
        {/* 원본 메일 백레퍼런스 표시(읽기) */}
        <div className="text-xs text-muted-foreground">원본 메일: {mailSubject}</div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>취소</Button>
          <Button
            data-testid="mail-to-issue-submit"
            disabled={!canSubmit}
            {...busyPrimaryProps(busy)}
            onClick={() => void onSubmit()}
          >
            {busy ? '생성 중…' : '이슈 생성'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
