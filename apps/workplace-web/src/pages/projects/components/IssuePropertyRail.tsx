// 이슈 상세 우측 속성 레일 — 3개 접기 그룹으로 속성을 구조화.
// 무엇을: 상태·담당 / 일정 / 분류 / 관계 / 커스텀 필드 그룹.
// 왜: 9개 속성이 단일 스크롤에 나열되어 과밀한 기존 aside 를 해소(#343).
// 첨부 섹션은 Task 2 에서, 활동 섹션은 Task 3 에서 본문 탭으로 이동 완료.

import type { ReactNode } from 'react';

import { isClosedStatus } from '@/lib/issueGrouping';

import { IssueComponentsField } from '../../../components/components/IssueComponentsField';
import { CyclePickerPopover } from '../../../components/cycle/CyclePickerPopover';
import { AiClassifyButton } from '../../../components/issue/AiClassifyButton';
import { TaskRecurrenceField } from '../../../components/issue/recurrence/TaskRecurrenceField';
import { LabelChip } from '../../../components/labels/LabelChip';
import { LabelPickerPopover } from '../../../components/labels/LabelPickerPopover';
import { IssueVersionsField } from '../../../components/versions/IssueVersionsField';
import { useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { isOverdue } from '../../../lib/issueOverdue';
import type { ComponentSummary } from '../../../types/component';
import type { IssueFieldEntry } from '../../../types/customField';
import type {
  IssueDetailResponse,
  IssueExternalLinkView,
  IssueLinkSummary,
  IssuePriority,
  IssueRelationView,
  IssueReporter,
  IssueScheduleSource,
  IssueStatus,
  ParentRef,
  UpdateIssueRequest,
} from '../../../types/issue';
import type { LabelSummary } from '../../../types/label';
import type { UserSummary } from '../../../types/user';
import type { VersionSummary } from '../../../types/version';
import { AssigneePickerPopover } from './AssigneePickerPopover';
import { CustomFieldsSection } from './CustomFieldsSection';
import { DatePickerPopover } from './DatePickerPopover';
import { DueDatePickerPopover } from './DueDatePickerPopover';
import { EpicColorField } from './EpicColorField';
import { IssueClosedLine } from './IssueClosedLine';
import { IssueParentSlot } from './IssueParentSlot';
import { IssuePrioritySelect } from './IssuePrioritySelect';
import { IssuePropertyGroup } from './IssuePropertyGroup';
import { AddIssueRelationButton, IssueRelationsSection } from './IssueRelationsSection';
import { IssueReporterField, type ReporterEdit } from './IssueReporterField';
import { IssueSheetAiGroup } from './IssueSheetAiGroup';
import { IssueStatusSelect } from './IssueStatusSelect';
import { IssueWorkflowGroup } from './IssueWorkflowCard';
import { MilestonePickerPopover } from './MilestonePickerPopover';
import { IssueTimeSection } from './time/IssueTimeSection';

// 속성 레일이 받는 props — 기존 aside 가 사용하던 summary.* 값 그대로 전달.
interface IssuePropertyRailProps {
  projectKey: string;
  issueNumber: number;
  isSubtask: boolean;
  isEpic: boolean;
  /** 이니셔티브(WP-2511) — 상위를 둘 수 없어 상위 칸을 숨긴다. */
  isInitiative?: boolean;
  epicColor?: string | null;  // summary.epicColor — 에픽 색(WP-1017, 에픽만)
  epicFallbackColor?: string; // summary.type.colorToken — 에픽 색이 없을 때 대신 보이는 유형 색
  parent: ParentRef | null;   // summary.parent
  status: IssueStatus;        // summary.status — 범주(마감 지남 판정)
  statusId: number;           // summary.statusId — 상태 선택 값(WP-808)
  statusName: string;         // summary.statusName — 상태 목록 로딩 중 선택 트리거 표시
  priority: IssuePriority;    // summary.priority
  dueDate: string | null;     // summary.dueDate
  startDate: string | null;   // summary.startDate — 타임라인 간트 뷰 시작일 (#620)
  milestoneId: number | null; // summary.milestoneId
  assignees: UserSummary[];   // summary.assignees
  reporter: IssueReporter | null | undefined; // 상세 응답 reporter (WP-272) — 시스템 요약일 수 있다(WP-2185)
  scheduleSource?: IssueScheduleSource | null; // 워크플로우 일정이 만든 이슈의 출처(WP-2185)
  reporterEdit?: ReporterEdit; // 보고자를 바꿀 수 있을 때만(WP-944)
  createdAt: string;          // summary.createdAt — 보고자 옆 생성일
  closedAt?: string | null;   // summary.closedAt — 종료 상태의 완료·취소 시각(WP-873, 구버전 응답엔 없음)
  labels: LabelSummary[];     // summary.labels
  components?: ComponentSummary[]; // summary.components — 붙은 구성요소(WP-933, 구버전 응답엔 없음)
  fixVersions?: VersionSummary[];    // summary.fixVersions — 붙은 수정 버전(WP-888, 구버전 응답엔 없음)
  affectsVersions?: VersionSummary[]; // summary.affectsVersions — 붙은 영향 버전(WP-888)
  blockedBy: IssueLinkSummary[];  // summary.blockedBy
  blocks: IssueLinkSummary[];     // summary.blocks
  relations?: IssueRelationView[];        // 상세 relations — 차단 밖 이슈 사이 관계(WP-887)
  externalLinks?: IssueExternalLinkView[]; // 상세 externalLinks — 다른 시스템 이슈 링크(WP-887)
  customFields: IssueFieldEntry[];    // summary.customFields
  updatePending: boolean;     // update.isPending
  onPatch: (changes: UpdateIssueRequest) => void;
  /** 서버 플래그 — 상태·우선순위·담당자·일정·사이클·라벨·의존성·커스텀 필드·AI 제안 사용 가능 여부(멤버만). */
  canEditWorkflow?: boolean;
  /** AI 분류 제안 버튼 — undefined 이면 렌더 안 함 */
  onAiClassify?: () => void;
  isAiClassifying?: boolean;
  aiClassifyReason?: string | null;
  /** sheet = 모바일 ＋ 속성 시트(WP-196): 칩과 겹치는 상태·우선순위·담당자·마감을 숨기고, 부모 슬롯은 SUBTASK·EPIC(상위 이니셔티브, 칩에 에픽 칩이 없다) 만 노출. 기본 rail(데스크톱). */
  variant?: 'rail' | 'sheet';
  /** AI 작업 단계 카드(WP-1989) — 이슈 숫자 id·프로젝트 id 가 있고 워크플로우를 쓰는 이슈일 때만 그룹이 나타난다. */
  workflow?: {
    issueId: number;
    projectId: number;
    isManager: boolean;
  };
  /** 상세 응답 — 「시간」 절(WP-2306)이 예상·쓴·남은 값과 기록 권한을 읽는다. 없으면 절을 그리지 않는다. */
  issueDetail?: IssueDetailResponse;
  /** 시트 기본 카드 맨 앞에 넣을 유형·보고자 줄(WP-2829) — variant=sheet 일 때만 쓴다. */
  sheetBasics?: ReactNode;
}

export function IssuePropertyRail({
  projectKey,
  issueNumber,
  isSubtask,
  isEpic,
  isInitiative = false,
  epicColor,
  epicFallbackColor,
  parent,
  status,
  statusId,
  statusName,
  priority,
  dueDate,
  startDate,
  milestoneId,
  assignees,
  reporter,
  scheduleSource,
  reporterEdit,
  createdAt,
  closedAt,
  labels,
  components = [],
  fixVersions = [],
  affectsVersions = [],
  blockedBy,
  blocks,
  relations = [],
  externalLinks = [],
  customFields,
  updatePending,
  onPatch,
  canEditWorkflow = false, // 안전 방향 기본값 — 호출자는 항상 명시적으로 전달
  onAiClassify,
  isAiClassifying,
  aiClassifyReason,
  variant = 'rail',
  workflow,
  issueDetail,
  sheetBasics,
}: IssuePropertyRailProps) {
  // 상태 선택지 — 프로젝트 상태 목록(WP-808). 시트(variant=sheet)는 상태 칩이 맡지만 같은 캐시라 추가 요청은 없다.
  const statuses = useProjectStatusList(projectKey);
  // AI 분류 제안 버튼 — 레일(상태·담당 그룹 맨 아래, 구분선 뒤)과 시트(단독) 두 위치가 같은 버튼을 쓴다. 핸들러가 없으면 렌더하지 않는다.
  // 제안은 우선순위·유형·라벨을 바꾸므로 워크플로 권한이 없으면 숨긴다 — 비멤버가 누르면 셋 다 403 인데 성공 토스트가 떴다(WP-503).
  const aiButton = onAiClassify !== undefined && canEditWorkflow && (
    <AiClassifyButton
      /* 레일은 이미 있는 이슈를 편집하는 곳이라 제목은 늘 채워져 있다 — 그래서 hasTitle 을 항상 true 로 둔다.
         그 아래 비활성 사유 안내(WP-2729)는 제목이 없을 때만 뜨므로 이 레일에서는 뜰 일이 없다. */
      hasTitle={true}
      isPending={isAiClassifying ?? false}
      reason={aiClassifyReason}
      onClick={onAiClassify}
      fullWidth
    />
  );
  // 「AI 작업 단계」 카드 props — 레일 그룹과 시트 AI 카드가 같은 값을 쓴다(WP-2829). 워크플로우를 쓰지 않는 이슈면 undefined.
  const workflowCardProps = workflow && {
    issueId: workflow.issueId,
    projectKey,
    projectId: workflow.projectId,
    issueNumber,
    canEdit: canEditWorkflow,
    isManager: workflow.isManager,
    closed: isClosedStatus(status),
    assigneeIds: assignees.map((u) => u.id),
  };
  // 분류 그룹 배지 — 라벨 수.
  const classificationCount = labels.length;
  // 커스텀 필드 그룹 배지 — 값이 채워진 필드 수는 섹션이 자체 관리하므로 정의 수 기준.
  const customFieldCount = customFields.length;
  // 관계 그룹 배지 — 차단(양방향) + 이슈 사이 관계 + 외부 링크(WP-887).
  const relationCount = blockedBy.length + blocks.length + relations.length + externalLinks.length;

  // 의존성 일정 모순 soft 경고(#669) — 미완료(DONE/CANCELED 아님) 선행 이슈 중 가장 늦은 마감일을
  // 구해, 시작일/마감일이 그보다 이르면 인라인 경고를 띄운다. 저장 자체는 차단하지 않는다(정책 결정).
  const latestActiveBlockerDueDate = blockedBy
    .filter((l) => l.status !== 'DONE' && l.status !== 'CANCELED' && l.dueDate)
    .reduce<string | null>(
      (latest, l) => (latest === null || (l.dueDate as string) > latest ? (l.dueDate as string) : latest),
      null,
    );
  const dateWarning = (date: string | null): string | null =>
    latestActiveBlockerDueDate && date && date < latestActiveBlockerDueDate
      ? `선행 이슈가 아직 진행 중이며 마감일(${latestActiveBlockerDueDate})이 더 늦습니다.`
      : null;

  return (
    <div className="space-y-3" data-testid="property-rail">
      {/* INITIATIVE 는 상위가 없어 슬롯을 노출하지 않음. 에픽은 「상위 이니셔티브」(WP-2511).
          (예전엔 EPIC 도 숨겼다.)
          SUBTASK/일반 이슈는 각각 "부모"/"상위 에픽" 문구로 슬롯 노출(Task 6). */}
      {/* 에픽 색(WP-1017) — 에픽 색은 상위 이니셔티브 칸 위에 둔다. 데스크톱 레일·모바일 시트 모두. 바꾸기는 유형·부모와 같은 워크플로 권한. */}
      {isEpic && (
        <EpicColorField
          projectKey={projectKey}
          issueNumber={issueNumber}
          epicColor={epicColor}
          fallbackColor={epicFallbackColor}
          disabled={!canEditWorkflow}
        />
      )}
      {!isInitiative && (variant === 'rail' || isSubtask || isEpic) && (
        <IssueParentSlot
          projectKey={projectKey}
          issueNumber={issueNumber}
          parent={parent}
          isSubtask={isSubtask}
          isEpic={isEpic}
          disabled={!canEditWorkflow}
        />
      )}

      {/* 그룹 1: 상태·담당 — 기본 펼침. 시트에선 칩과 겹치므로 AI 분류 버튼만 남긴다. */}
      {variant === 'rail' ? (
        <IssuePropertyGroup
          title="상태·담당"
          storageKey="issue-rail:status-people"
          defaultOpen={true}
          testId="property-group-status-people"
        >
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">상태</label>
            <IssueStatusSelect
              value={statusId}
              statuses={statuses}
              currentName={statusName}
              onChange={(s) => onPatch({ statusId: s.id })}
              disabled={updatePending || !canEditWorkflow}
              blockedBy={blockedBy}
              projectKey={projectKey}
            />
            {/* 완료·취소 시각(WP-873) — 상태 바로 아래. 종료 상태가 아니면 스스로 숨는다. */}
            <IssueClosedLine status={status} closedAt={closedAt} dueDate={dueDate} className="px-3" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">우선순위</label>
            <IssuePrioritySelect
              value={priority}
              onChange={(v) => onPatch({ priority: v })}
              disabled={updatePending || !canEditWorkflow}
            />
          </div>
          {/* 담당자 — 라벨 + 인라인 필드(값 표시 겸 클릭 트리거). 칩/미지정은 필드 내부에서 렌더. */}
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">담당자</span>
            <AssigneePickerPopover
              projectKey={projectKey}
              issueNumber={issueNumber}
              current={assignees}
              disabled={updatePending || !canEditWorkflow}
              // 이름을 누르면 사람 카드(WP-1767) — 고르기는 이름 밖 빈 자리(겹 단추)로 연다.
              personCard
              issueId={workflow?.issueId}
              projectId={workflow?.projectId}
              closed={isClosedStatus(status)}
            />
          </div>
          {/* 구성요소(WP-933) — 담당자 바로 아래. 사용 중 구성요소가 없는 프로젝트면 행이 스스로 숨는다. 붙이기는 라벨과 같은 워크플로 권한. */}
          <IssueComponentsField
            projectKey={projectKey}
            issueNumber={issueNumber}
            current={components}
            disabled={!canEditWorkflow}
          />
          {/* 수정 버전·영향 버전(WP-888) — 구성요소 바로 아래 두 줄. 보관 안 된 버전이 없는 프로젝트면 줄이 스스로 숨는다. 붙이기는 구성요소와 같은 워크플로 권한. */}
          <IssueVersionsField projectKey={projectKey} issueNumber={issueNumber} kind="fix" current={fixVersions} disabled={!canEditWorkflow} />
          <IssueVersionsField projectKey={projectKey} issueNumber={issueNumber} kind="affects" current={affectsVersions} disabled={!canEditWorkflow} />
          {/* 보고자(WP-272) — 바꿀 수 있으면 고르기 트리거(WP-944). 구버전 서버 응답(reporter 없음)이면 필드가 스스로 숨는다. */}
          <IssueReporterField reporter={reporter} scheduleSource={scheduleSource} createdAt={createdAt} layout="rail" edit={reporterEdit} />
          {/* AI 분류 제안 — 섹션 가장 아래(목업 배치). 구분선 후 full-width. */}
          {aiButton && (
            <>
              <div className="border-t" />
              {aiButton}
            </>
          )}
        </IssuePropertyGroup>
      ) : (
        <>
          {/* 시트(모바일) 기본 카드(WP-2829) — 유형·보고자(sheetBasics)·구성요소·수정/영향 버전을 카드 하나에 모은다. 칩 줄엔 구성요소 칩이 없다.
              왜: 카드 밖에 줄이 떠 있으면 위계가 둘이 된다. 줄이 스스로 숨어도 카드는 남는다. */}
          <div className="space-y-3 rounded-xl border bg-card px-4 py-3" data-testid="property-sheet-basic">
            {sheetBasics}
            <IssueComponentsField
              projectKey={projectKey}
              issueNumber={issueNumber}
              current={components}
              disabled={!canEditWorkflow}
            />
            {/* 수정 버전·영향 버전(WP-888) — 구성요소 바로 아래 두 줄. 보관 안 된 버전이 없는 프로젝트면 줄이 스스로 숨는다. 붙이기는 구성요소와 같은 워크플로 권한. */}
            <IssueVersionsField projectKey={projectKey} issueNumber={issueNumber} kind="fix" current={fixVersions} disabled={!canEditWorkflow} />
            <IssueVersionsField projectKey={projectKey} issueNumber={issueNumber} kind="affects" current={affectsVersions} disabled={!canEditWorkflow} />
          </div>
          {/* AI 카드(WP-2829) — 작업 단계 · AI 에게 맡기기 · AI 제안 받기. 시트는 레일의 단독 workflow·ai-handoff 그룹을 그리지 않는다. */}
          <IssueSheetAiGroup
            workflow={workflowCardProps}
            recurrence={{ projectKey, number: issueNumber, disabled: !canEditWorkflow }}
            aiButton={aiButton}
          />
        </>
      )}

      {/* AI 작업 단계(WP-1989) — 상태·담당 바로 뒤. 워크플로우를 켜지 않은 프로젝트(실행도 없음)면 그룹째 그리지 않는다. 이슈 상태와는 별개 축. */}
      {variant === 'rail' && workflowCardProps && (
        // key=이슈 id(WP-2442) — 라우트에 key 가 없어 캐시된 다른 이슈로 옮겨도 레일이 다시 마운트되지 않는다. 카드 안 조치 창 유지 상태가 새 이슈로 넘어가지 않도록 이슈마다 새로 시작한다.
        <IssueWorkflowGroup key={workflowCardProps.issueId} {...workflowCardProps} />
      )}

      {/* 그룹 2: 일정 — 기본 펼침 */}
      <IssuePropertyGroup
        title="일정"
        storageKey="issue-rail:planning"
        defaultOpen={true}
        testId="property-group-planning"
      >
        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">시작일</span>
          <DatePickerPopover
            value={startDate}
            testIdPrefix="start-date"
            ariaLabel="시작일 선택"
            clearAriaLabel="시작일 지우기"
            disabled={updatePending || !canEditWorkflow}
            warningText={dateWarning(startDate)}
            onChange={(date) =>
              onPatch({
                startDate: date,
                clearStartDate: !date,
              })
            }
          />
        </div>
        {variant === 'rail' && (
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">마감일</span>
            <DueDatePickerPopover
              value={dueDate}
              disabled={updatePending || !canEditWorkflow}
              warningText={dateWarning(dueDate)}
              overdue={isOverdue({ status, dueDate })}
              onChange={(date) =>
                onPatch({
                  dueDate: date,
                  clearDueDate: !date,
                })
              }
            />
          </div>
        )}
        {/* 시간(WP-2306) — 마감일 다음·사이클 앞. 시트(모바일)는 마감일처럼 칩(시간 칩 → 시트)이 맡으므로 레일에서만 그린다. */}
        {variant === 'rail' && issueDetail && (
          <IssueTimeSection
            issue={issueDetail}
            projectKey={projectKey}
            number={issueNumber}
            canEdit={canEditWorkflow}
            canLog={issueDetail.viewerCanLogTime ?? false}
          />
        )}
        {/* 사이클 피커 — 이슈에 연결된 사이클 조회·변경 */}
        <section data-testid="issue-cycles-section">
          <h3 className="mb-1 text-xs font-medium text-muted-foreground">사이클</h3>
          <CyclePickerPopover projectKey={projectKey} issueNumber={issueNumber} disabled={!canEditWorkflow} />
        </section>
        {/* 마일스톤 피커 — 이슈당 단일 마일스톤 연결(#620) */}
        <section data-testid="issue-milestone-section">
          <h3 className="mb-1 text-xs font-medium text-muted-foreground">마일스톤</h3>
          <MilestonePickerPopover
            projectKey={projectKey}
            value={milestoneId}
            disabled={updatePending || !canEditWorkflow}
            onChange={(id) =>
              onPatch(id === null ? { clearMilestone: true } : { milestoneId: id })
            }
          />
        </section>
      </IssuePropertyGroup>

      {/* AI 에게 맡기기(WP-1314) — 담당 AI·실행 일정·다음 실행·멈춤. 개인 작업 상세의 같은 칸을 팀 이슈에도 둔다(레일 — 모바일 시트는 AI 카드 안 절로 그린다, WP-2829).
          이슈를 고칠 수 없으면 잠그고, 남의 개인 비서 일정은 편집기가 읽기 전용으로 연다. */}
      {variant === 'rail' && (
        <IssuePropertyGroup
          title="AI 에게 맡기기"
          storageKey="issue-rail:ai-handoff"
          defaultOpen={true}
          testId="property-group-ai-handoff"
        >
          <TaskRecurrenceField projectKey={projectKey} number={issueNumber} disabled={!canEditWorkflow} />
        </IssuePropertyGroup>
      )}

      {/* 그룹 3: 분류 — 라벨. 기본 접힘, 비어있지 않으면 배지 표시 */}
      <IssuePropertyGroup
        title="분류"
        storageKey="issue-rail:classification"
        defaultOpen={false}
        count={classificationCount}
        testId="property-group-classification"
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">라벨</span>
            <LabelPickerPopover
              projectKey={projectKey}
              issueNumber={issueNumber}
              current={labels}
              disabled={!canEditWorkflow}
            />
          </div>
          <div className="flex flex-wrap gap-1" data-testid="issue-labels">
            {labels.map((l) => (
              <LabelChip key={l.id} label={l} />
            ))}
            {labels.length === 0 && (
              <span className="text-xs text-muted-foreground">없음</span>
            )}
          </div>
        </div>
      </IssuePropertyGroup>

      {/* 그룹 4: 관계(WP-887, 옛 「의존성」) — 차단·이슈 사이 관계·외부 링크(커스텀 필드보다 앞). 기본 접힘, 비어있지 않으면 배지.
          접힘 상태 저장 키는 옛 「의존성」 그대로 — 사람마다 펼쳐 둔 상태를 잇는다. 머리의 「＋ 관계 추가」는 편집 권한이 있을 때만. */}
      <IssuePropertyGroup
        title="관계"
        storageKey="issue-rail:dependencies"
        defaultOpen={false}
        count={relationCount}
        testId="property-group-relations"
        action={canEditWorkflow ? <AddIssueRelationButton projectKey={projectKey} issueNumber={issueNumber} /> : undefined}
      >
        <IssueRelationsSection
          projectKey={projectKey}
          issueNumber={issueNumber}
          blockedBy={blockedBy}
          blocks={blocks}
          relations={relations}
          externalLinks={externalLinks}
          disabled={!canEditWorkflow}
        />
      </IssuePropertyGroup>

      {/* 그룹 5: 커스텀 필드 — 프로젝트 커스텀 필드 인라인 편집(Phase 4c). 기본 접힘 */}
      <IssuePropertyGroup
        title="커스텀 필드"
        storageKey="issue-rail:custom-fields"
        defaultOpen={false}
        count={customFieldCount}
        testId="property-group-custom-fields"
      >
        <CustomFieldsSection
          projectKey={projectKey}
          issueNumber={issueNumber}
          current={customFields}
          disabled={!canEditWorkflow}
        />
      </IssuePropertyGroup>

    </div>
  );
}
