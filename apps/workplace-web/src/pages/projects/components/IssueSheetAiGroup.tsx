// 모바일 「＋ 속성」 시트의 「AI」 카드(WP-2829) — 작업 단계 │ AI 에게 맡기기 │ AI 제안 받기를 한 카드에 모은다.
// 왜: AI 조작 셋이 시트의 1·3·5번째 자리에 흩어져 있었다. 카드 하나에 절로 모으되, 보이는 절 사이에만 구분선을 둔다.
// 작업 단계 절의 보임·조치 창 유지는 데스크톱 레일 그룹과 같은 훅(useWorkflowGroupShown)을 쓴다.
import type { ReactNode } from 'react'

import { TaskRecurrenceField } from '../../../components/issue/recurrence/TaskRecurrenceField'
import { IssuePropertyGroup } from './IssuePropertyGroup'
import { IssueWorkflowCard, type IssueWorkflowCardProps } from './IssueWorkflowCard'
import { useWorkflowGroupShown } from './useWorkflowGroupShown'

interface IssueSheetAiGroupProps {
  /** 워크플로우를 쓰는 이슈일 때만 넘긴다. */
  workflow?: IssueWorkflowCardProps
  recurrence: { projectKey: string; number: number; disabled: boolean }
  /** AI 제안 받기 단추 — 편집 권한이 없으면 false. */
  aiButton: ReactNode | false
}

/** 절 작은 제목 — 레일 필드 라벨과 같은 모양. */
function SectionTitle({ children }: { children: ReactNode }) {
  return <div className="text-xs font-medium text-muted-foreground">{children}</div>
}

export function IssueSheetAiGroup(props: IssueSheetAiGroupProps) {
  const { recurrence } = props
  // key=이슈 식별자(프로젝트·번호) — 같은 이슈에서는 workflow 가 바뀌어도 key 가 안 바뀐다(전환 리마운트 없음).
  return <AiGroupCard key={`${recurrence.projectKey}-${recurrence.number}`} {...props} />
}

/**
 * AI 카드 본체 — 작업 단계 절(있으면) → AI 에게 맡기기 → AI 제안 받기.
 *
 * 워크플로우 유무로 컴포넌트 종류를 바꾸면(예: 프로젝트 조회가 끝나 workflow 가 들어오는 순간, 실행 시작·끝남)
 * 카드 전체가 리마운트돼 카드 안 상태(조치 창 유지 등)가 날아린다(리뷰 후속 #2799 ①).
 * 그래서 바깥 카드는 이 컴포넌트 하나로 고정하고 「작업 단계」 절만 그리고, 훅도 워크플로우 유무와 상관없이
 * 일정하게 부른다 — 값이 없을 땐 조건부로만 쓰면 되므로 조회 요청도 만들지 않는다.
 * 훅을 이 컴포넌트(=key 가 거는 곳) 안에서 부르므로 이슈를 옮기면 remount 로 hold 상태도 새로 시작된다(레일 그룹 패턴).
 *
 * 보임·조치 창 유지(hold)를 접기 그룹 「밖」(이 컴포넌트)에서 쥔다. 왜: 접기 내용(CollapsibleContent)은 접으면 언마운트된다.
 * 안에서 쥐면 AI 카드를 접었다 펴는 순간 보낸 조치 창의 실패 오류가 사라지고 절이 숨는다 — 데스크톱 레일은 그룹 밖에서 쥐므로
 * 같은 규칙을 지키려면 여기서도 밖에 둔다(WP-2439·WP-2442).
 */
function AiGroupCard({ workflow, recurrence, aiButton }: IssueSheetAiGroupProps) {
  const { hidden, hold, startDialog } = useWorkflowGroupShown(workflow?.issueId, workflow?.projectId, !!workflow && workflow.canEdit && !workflow.closed)
  const workflowSection =
    workflow && !hidden ? (
      <section data-testid="sheet-ai-workflow" className="space-y-2">
        <SectionTitle>작업 단계</SectionTitle>
        <IssueWorkflowCard {...workflow} hold={hold} startDialog={startDialog} />
      </section>
    ) : null
  // 절 사이 구분선은 보이는 절 앞에서만 — 첫 절 앞에는 두지 않는다. 절마다 border-t 를 주고 첫 절의 위 선만 first: 로 뺀다.
  return (
    <IssuePropertyGroup title="AI" storageKey="issue-sheet:ai" defaultOpen={true} testId="property-group-ai">
      <div className="[&>section]:border-t [&>section]:pt-3 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0 [&>section:not(:first-child)]:mt-3">
        {workflowSection}
        <section data-testid="sheet-ai-handoff" className="space-y-2">
          <SectionTitle>AI 에게 맡기기</SectionTitle>
          <TaskRecurrenceField projectKey={recurrence.projectKey} number={recurrence.number} disabled={recurrence.disabled} />
        </section>
        {aiButton && <section data-testid="sheet-ai-classify">{aiButton}</section>}
      </div>
    </IssuePropertyGroup>
  )
}
