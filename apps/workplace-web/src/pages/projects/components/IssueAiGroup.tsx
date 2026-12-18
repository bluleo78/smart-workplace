// 레일·시트 공용 AI 그룹(WP-2829·WP-2999) — 작업 단계 │ AI 에게 맡기기 │ AI 제안 받기를 한 그룹에 모은다.
// 왜: 레일·시트가 같은 AI 그룹(작업 단계 절 포함)을 쓰도록 모아, AI 조작을 한 자리에 절로 두되 보이는 절 사이에만 구분선을 둔다.
// 작업 단계 절의 보임·조치 창 유지는 훅(useWorkflowGroupShown)으로 이 컴포넌트가 쥔다. 접힘 저장 키만 호출부(레일·시트)가 정한다.
import type { ReactNode } from 'react'

import { TaskRecurrenceField } from '../../../components/issue/recurrence/TaskRecurrenceField'
import { IssuePropertyGroup } from './IssuePropertyGroup'
import { IssueWorkflowCard, type IssueWorkflowCardProps } from './IssueWorkflowCard'
import { useWorkflowGroupShown } from './useWorkflowGroupShown'

export interface IssueAiGroupProps {
  /** 워크플로우를 쓰는 이슈일 때만 넘긴다. */
  workflow?: IssueWorkflowCardProps
  recurrence: { projectKey: string; number: number; disabled: boolean }
  /** AI 제안 받기 단추 — 편집 권한이 없으면 false. */
  aiButton: ReactNode | false
  /** 접힘 상태 저장 키 — 레일·시트가 서로 섞이지 않게 호출부가 정한다. */
  storageKey: string
}

/** 절 작은 제목 — 레일 필드 라벨과 같은 모양. */
function SectionTitle({ children }: { children: ReactNode }) {
  return <div className="text-xs font-medium text-muted-foreground">{children}</div>
}

export function IssueAiGroup(props: IssueAiGroupProps) {
  const { recurrence } = props
  // key=이슈 식별자(프로젝트·번호) — 같은 이슈에서는 workflow 가 바뀌어도 key 가 안 바뀐다(전환 리마운트 없음).
  return <AiGroupCard key={`${recurrence.projectKey}-${recurrence.number}`} {...props} />
}

/**
 * AI 그룹 본체 — 작업 단계 절(있으면) → AI 에게 맡기기 → AI 제안 받기.
 *
 * 워크플로우 유무로 컴포넌트 종류를 바꾸면(예: 프로젝트 조회가 끝나 workflow 가 들어오는 순간, 실행 시작·끝남)
 * 그룹 전체가 리마운트돼 그룹 안 상태(조치 창 유지 등)가 날아간다(리뷰 후속 #2799 ①).
 * 그래서 바깥 카드는 이 컴포넌트 하나로 고정하고 「작업 단계」 절만 그리고, 훅도 워크플로우 유무와 상관없이
 * 일정하게 부른다 — 값이 없을 땐 조건부로만 쓰면 되므로 조회 요청도 만들지 않는다.
 * 훅을 이 컴포넌트(=key 가 거는 곳) 안에서 부르므로 이슈를 옮기면 remount 로 hold 상태도 새로 시작된다(레일·시트 공통).
 *
 * 보임·조치 창 유지(hold)를 접기 그룹 「밖」(이 컴포넌트)에서 쥔다. 왜: 접기 내용(CollapsibleContent)은 접으면 언마운트된다.
 * 안에서 쥐면 AI 그룹을 접었다 펴는 순간 보낸 조치 창의 실패 오류가 사라지고 절이 숨는다 — 레일·시트 공용이라 그룹 밖에 둔다(WP-2439·WP-2442).
 */
function AiGroupCard({ workflow, recurrence, aiButton, storageKey }: IssueAiGroupProps) {
  const { hidden, hold, startDialog } = useWorkflowGroupShown(workflow?.issueId, workflow?.projectId, !!workflow && workflow.canEdit && !workflow.closed)
  const workflowSection =
    workflow && !hidden ? (
      <section data-testid="ai-group-workflow" className="space-y-2">
        <SectionTitle>작업 단계</SectionTitle>
        <IssueWorkflowCard {...workflow} hold={hold} startDialog={startDialog} />
      </section>
    ) : null
  // 절 사이 구분선은 보이는 절 앞에서만 — 첫 절 앞에는 두지 않는다. 절마다 border-t 를 주고 첫 절의 위 선만 first: 로 뺀다.
  return (
    <IssuePropertyGroup title="AI" storageKey={storageKey} defaultOpen={true} testId="property-group-ai">
      <div className="[&>section]:border-t [&>section]:pt-3 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0 [&>section:not(:first-child)]:mt-3">
        {workflowSection}
        <section data-testid="ai-group-handoff" className="space-y-2">
          <SectionTitle>AI에게 맡기기</SectionTitle>
          <TaskRecurrenceField projectKey={recurrence.projectKey} number={recurrence.number} disabled={recurrence.disabled} />
        </section>
        {aiButton && <section data-testid="ai-group-classify">{aiButton}</section>}
      </div>
    </IssuePropertyGroup>
  )
}
