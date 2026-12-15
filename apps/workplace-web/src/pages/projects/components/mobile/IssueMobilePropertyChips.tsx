// 모바일 이슈 상세 속성 칩 줄(WP-196) — 데스크톱은 우측 레일에 있는 속성이 모바일에선 맨 아래(활동 뒤)라 첫 화면에 안 보였다.
// 제목 바로 아래 칩(상태·담당자·우선순위·마감·에픽·＋ 속성)으로 올리고, 탭하면 해당 선택 시트를 연다.
// 에픽 칩은 EPIC(부모 불가)·INITIATIVE(상위 없음 — 서버가 400)·SUBTASK(부모가 태스크) 이슈에선 숨긴다 — SUBTASK 부모는 「＋ 속성」 시트에서 편집.
// 개인 작업(WP-221)은 fields 로 [상태·우선순위·마감·담당자·반복·라벨] 구성, 「＋ 속성」 없음. 반복 칩(WP-989)은 개인 작업만 쓴다.
import { Bot, CalendarDays, Clock, Diamond, Flag, Plus, Tag, User } from 'lucide-react';
import { Fragment, useRef, useState } from 'react';

import { RecurrenceRunNowButton } from '@/components/issue/recurrence/RecurrenceRunNowButton';
import { TaskRecurrenceEditor } from '@/components/issue/recurrence/TaskRecurrenceEditor';
import { MobileDateSheet } from '@/components/mobile/MobileDateSheet';
import { MobileMultiPickerSheet } from '@/components/mobile/MobileMultiPickerSheet';
import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet';
import { MobileSheetShell } from '@/components/mobile/MobileSheetShell';
import { useIssueRecurrence } from '@/hooks/queries/useIssueRecurrence';
import { aiHandoffLabel, recurrencePausedText } from '@/lib/issueRecurrence';
import { parentTitleLabel } from '@/lib/parentRef';
import { effectiveEstimate, formatMinutesShort } from '@/lib/timeTracking';
import { cn } from '@/lib/utils';

import { IssueStatusIcon } from '../../../../components/issues/IssueStatusIcon';
import { labelNameToCreate } from '../../../../components/labels/labelSearch';
import { useCreateLabel, useLabels } from '../../../../hooks/queries/useLabels';
import { useProjectEpics } from '../../../../hooks/queries/useProjectEpics';
import { useProjectMembers } from '../../../../hooks/queries/useProjectMembers';
import { useProjectStatusList } from '../../../../hooks/queries/useProjectStatuses';
import { useUpdateIssueAssignees } from '../../../../hooks/queries/useUpdateIssueAssignees';
import { useUpdateIssueLabels } from '../../../../hooks/queries/useUpdateIssueLabels';
import { useUpdateIssueParent } from '../../../../hooks/queries/useUpdateIssueParent';
import { formatDateMonthDay, parseValidDateKey } from '../../../../lib/formatters';
import { diffIds, isEmptyDiff } from '../../../../lib/idDiff';
import { ISSUE_PRIORITY_LABEL, ISSUE_PRIORITY_OPTIONS } from '../../../../lib/issueGrouping';
import { isOverdue } from '../../../../lib/issueOverdue';
import { typeLevel } from '../../../../lib/issueTypeParentLink';
import { labelWithValue } from '../../../../lib/labelWithValue';
import { findStatus, needsDoneConfirm } from '../../../../lib/projectStatuses';
import { peopleSummary } from '../../../../lib/userStatus';
import { labelNameError } from '../../../../lib/validations/label';
import type { IssueDetailResponse, IssuePriority, IssueResponse, UpdateIssueRequest } from '../../../../types/issue';
import { DEFAULT_LABEL_COLOR } from '../../../../types/label';
import type { ProjectStatus } from '../../../../types/projectStatus';
import { statusPickerOptions } from '../../hooks/statusFacets';
import { incompleteBlockers } from '../incompleteBlockers';
import { IssueClosedLine } from '../IssueClosedLine';
import { StatusDoneBlockedDialog } from '../IssueStatusSelect';
import { IssueTimeSection } from '../time/IssueTimeSection';
import { MOBILE_CHIP } from './chipStyles';
import { memberOptions } from './issuePropOptions';
import { EpicPickerSheet } from './issuePropSheets';

/** 칩 줄에 놓을 속성(이 순서대로 렌더). 팀 상세 기본 = TEAM_FIELDS, 개인 작업은 에픽 대신 라벨(WP-221)·반복(WP-989). */
export type MobilePropField = 'status' | 'assignee' | 'priority' | 'due' | 'time' | 'epic' | 'label' | 'recurrence';
// 시간 칩(WP-2306)은 마감일 다음 — 개인 작업은 fields 로 고르므로 영향 없다.
const TEAM_FIELDS: MobilePropField[] = ['status', 'assignee', 'priority', 'due', 'time', 'epic'];

type Sheet = Exclude<MobilePropField, 'label' | 'recurrence'> | null; // 라벨·반복 시트는 각 칩이 자체 상태로 연다

export function IssueMobilePropertyChips({
  projectKey, issue, canEditWorkflow, updatePending, onPatch, onOpenMore, fields = TEAM_FIELDS, trailing, time,
}: {
  projectKey: string;
  issue: IssueResponse;
  canEditWorkflow: boolean;
  updatePending: boolean;
  onPatch: (changes: UpdateIssueRequest) => void;
  /** 넘기면 「＋ 속성」 칩을 둔다 — 개인 작업은 없음. */
  onOpenMore?: () => void;
  /** 렌더할 칩과 순서. 기본 = 팀 상세(상태·담당자·우선순위·마감·에픽). */
  fields?: MobilePropField[];
  /** 칩 줄 맨 끝에 덧붙일 요소 — 이슈 상세의 잠김 표시(WP-503). */
  trailing?: React.ReactNode;
  /** 시간 칩·시트(WP-2306) 재료 — 「시간」 절이 상세 응답 전체를 읽는다. 없으면(상세 미로딩·개인 작업) 시간 칩을 그리지 않는다. */
  time?: { detail: IssueDetailResponse; canLog: boolean };
}) {
  const [sheet, setSheet] = useState<Sheet>(null);
  // 완료 전환 확인 대기 — 미완료 선행 이슈가 있을 때만(#827, 데스크톱 Select 와 같은 다이얼로그).
  // 값은 확인 뒤 보낼 목표 상태(완료 범주의 어느 상태든).
  const [confirmDone, setConfirmDone] = useState<ProjectStatus | null>(null);
  // 상태 시트 선택지 — 프로젝트 상태 목록(이름, WP-808). 칩 글자는 응답의 statusName 이라 목록이 없어도 보인다.
  const statuses = useProjectStatusList(projectKey);
  const typeName = issue.type?.name;
  // 에픽 칩이 구성에 없으면(개인 작업) 에픽 목록도 조회하지 않는다.
  const showEpic = fields.includes('epic') && typeLevel(typeName ?? '') === 'NORMAL';
  const members = useProjectMembers(projectKey);
  // 에픽 목록은 에픽 칩을 처음 누를 때(pointerdown — 시트가 열리기 전에 응답이 오도록) 조회를 시작한다(이후 유지) — 칩 라벨은 이슈의 parent 제목이라 목록이 필요 없다.
  const [epicsWanted, setEpicsWanted] = useState(false);
  const { epics, loading: epicsLoading } = useProjectEpics(projectKey, showEpic && epicsWanted);
  const assignees = useUpdateIssueAssignees(projectKey, issue.number);
  // 담당 시트를 연 시점의 담당 id — 닫을 때 이것과 비교해 바꾼 것만 보낸다(그사이 다른 세션이 넣은 담당 보존, WP-2642).
  const assigneeBaseline = useRef<number[]>([]);
  // 지금 부모를 넘겨 다른 프로젝트 에픽에서 옮길 때 그 에픽의 진행률·하위 목록도 갱신한다(WP-1039).
  const parent = useUpdateIssueParent(projectKey, issue.number, issue.parent);
  const blockers = incompleteBlockers(issue.blockedBy ?? []);
  const disabled = !canEditWorkflow || updatePending;
  const close = () => setSheet(null);
  const muted = (empty: boolean) => (empty ? 'text-muted-foreground' : undefined);

  const chip = (key: Exclude<Sheet, null>, label: string, content: React.ReactNode, empty = false, extraClass?: string) => (
    <button
      type="button"
      aria-label={label}
      data-testid={`mobile-prop-${key}`}
      // 상태 목록 로딩 중엔 빈 시트가 열리지 않게 상태 칩만 잠근다(칩 글자는 응답 statusName 이라 그대로 보인다).
      disabled={disabled || (key === 'status' && statuses.length === 0)}
      onPointerDown={key === 'epic' ? () => setEpicsWanted(true) : undefined}
      onClick={() => {
        if (key === 'epic') setEpicsWanted(true);
        if (key === 'assignee') assigneeBaseline.current = issue.assignees.map((a) => a.id);
        setSheet(key);
      }}
      className={cn(MOBILE_CHIP, 'max-w-full disabled:opacity-60', muted(empty), extraClass)}
    >
      {content}
    </button>
  );

  const { first: firstAssignee, others: otherAssignees, othersInactive: assigneeOthersInactive } = peopleSummary(issue.assignees);
  // 칩에 그리는 값 글자 — aria-label 이 칩 안 글자를 덮어쓰므로 접근 이름에도 같은 문자열을 붙인다(WP-853 Label in Name).
  // 정지된 담당자는 「(비활성)」 꼬리(WP-1080), 「+N」에 묶인 정지된 사람은 「(비활성 n)」(WP-1100).
  const assigneeText = firstAssignee ?? '담당자 없음';
  const assigneeCount = otherAssignees > 0 ? `+${otherAssignees}` : null;
  const assigneeMore = assigneeCount && [assigneeCount, assigneeOthersInactive].filter(Boolean).join(' ');
  // 해석할 수 없는 마감일(API 로 들어간 +10000-01-01 등)은 엉뚱한 월·일 대신 「잘못된 날짜」(WP-725)
  const dueText = issue.dueDate ? (parseValidDateKey(issue.dueDate) ? formatDateMonthDay(issue.dueDate) : '잘못된 날짜') : '마감 없음';
  // WP-1038 가려진 부모(다른 프로젝트 비공개 에픽)는 제목이 없어 문구로.
  const epicText = issue.parent ? parentTitleLabel(issue.parent) : '에픽 없음';
  // 속성별 칩 — 내용은 기존 그대로, 렌더 순서만 fields 가 정한다.
  const renderChip = (f: MobilePropField): React.ReactNode => {
    switch (f) {
      case 'status':
        return chip(
          'status',
          labelWithValue('상태', issue.statusName, issue.blocked && '차단됨'),
          <>
            <IssueStatusIcon status={issue.status} color={issue.statusColor} decorative className="size-4" />
            {issue.statusName}
            {issue.blocked && <span data-testid="issue-blocked-badge">· 차단됨</span>}
          </>,
          false,
          issue.blocked ? 'border-destructive/30 bg-destructive/15 text-destructive' : undefined,
        );
      case 'assignee':
        return chip(
          'assignee',
          labelWithValue('담당자', assigneeMore ? `${assigneeText} ${assigneeMore}` : assigneeText),
          <>
            <User className="size-4" aria-hidden />
            {/* 이름만 말줄임하고 +N 은 별도 span 으로 — 같은 truncate 안에 있으면 긴 이름에 +N 이 잘려 사라졌다. */}
            <span className="max-w-28 truncate">{assigneeText}</span>
            {assigneeCount && <span className="shrink-0">{assigneeCount}</span>}
            {/* 「(비활성 n)」 꼬리는 좁으면 먼저 줄어들게 따로 둔다 — 첫 이름과 +N 을 가리지 않게(WP-1100). */}
            {assigneeOthersInactive && <span className="min-w-0 truncate">{assigneeOthersInactive}</span>}
          </>,
          firstAssignee === null,
        );
      case 'priority':
        return chip('priority', labelWithValue('우선순위', ISSUE_PRIORITY_LABEL[issue.priority]), <><Flag className="size-4" aria-hidden />{ISSUE_PRIORITY_LABEL[issue.priority]}</>);
      case 'due':
        // 마감 지난 미완료 이슈는 차단 칩과 같은 경고 톤 + 「· 지남」(WP-649).
        return chip(
          'due',
          labelWithValue('마감일', dueText, isOverdue(issue) && '마감 지남'),
          <>
            <CalendarDays className="size-4" aria-hidden />
            {dueText}
            {isOverdue(issue) && <span data-testid="issue-overdue-badge">· 지남</span>}
          </>,
          !issue.dueDate,
          isOverdue(issue) ? 'border-destructive/30 bg-destructive/15 text-destructive' : undefined,
        );
      case 'time':
        return time && <TimePropChip projectKey={projectKey} detail={time.detail} canLog={time.canLog} />;
      case 'epic':
        // EPIC·INITIATIVE·SUBTASK 이슈(또는 구성에 에픽이 없을 때)는 칩을 그리지 않는다.
        return (
          showEpic &&
          chip(
            'epic',
            labelWithValue('에픽', epicText),
            <>
              <Diamond className="size-4 shrink-0 text-ai-accent" aria-hidden />
              <span className="max-w-40 truncate">{epicText}</span>
            </>,
            !issue.parent,
          )
        );
      case 'label':
        return <LabelPropChip projectKey={projectKey} issue={issue} disabled={disabled} />;
      case 'recurrence':
        return <RecurrencePropChip projectKey={projectKey} number={issue.number} disabled={disabled} />;
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 py-2" data-testid="mobile-prop-chips">
        {/* 차단됨은 별도 칩 대신 상태 칩에 합친다 — 390px 에서 칩 줄이 한 줄 더 늘어 본문이 밀렸다(디자인 리뷰).
            aria-label 이 내용을 덮어쓰므로 보이는 값·차단 여부를 label 에 넣어 스크린리더가 읽게 한다(WP-853 labelWithValue). testid 는 기존 단언 호환용 안쪽 span. */}
        {fields.map((f) => (
          <Fragment key={f}>{renderChip(f)}</Fragment>
        ))}
        {onOpenMore && (
          <button type="button" data-testid="mobile-prop-more" onClick={onOpenMore} className={cn(MOBILE_CHIP, 'text-muted-foreground')}>
            <Plus className="size-4" aria-hidden />속성
          </button>
        )}
        {trailing}
      </div>
      {/* 완료·취소 시각(WP-873) — 칩 줄 아래 한 줄. 상태 칩이 구성에 있을 때만 둔다(개인 작업 포함). */}
      {fields.includes('status') && (
        <IssueClosedLine status={issue.status} closedAt={issue.closedAt} dueDate={issue.dueDate} className="pb-2" />
      )}

      <MobilePickerSheet
        testId="issue-status-sheet"
        open={sheet === 'status'}
        onClose={close}
        title="상태"
        value={String(issue.statusId)}
        options={statusPickerOptions(statuses)}
        // 상태 이름은 30자까지라 한 줄 말줄임이면 앞부분만 같은 상태를 구별하지 못한다 — 두 줄까지 보인다.
        wrapLabels
        onSelect={(v) => {
          const next = findStatus(statuses, v);
          if (!next || next.id === issue.statusId) return;
          // 완료 범주로 처음 들어갈 때만 미완료 선행을 확인한다(데스크톱 Select 와 같은 규칙 — needsDoneConfirm).
          if (needsDoneConfirm(next, issue.status, blockers.length)) setConfirmDone(next);
          else onPatch({ statusId: next.id });
        }}
      />
      <StatusDoneBlockedDialog
        open={confirmDone != null}
        blockers={blockers}
        projectKey={projectKey}
        onCancel={() => setConfirmDone(null)}
        onConfirm={() => {
          if (confirmDone) onPatch({ statusId: confirmDone.id });
          setConfirmDone(null);
        }}
      />
      <MobilePickerSheet
        testId="issue-priority-sheet"
        open={sheet === 'priority'}
        onClose={close}
        title="우선순위"
        value={issue.priority}
        options={ISSUE_PRIORITY_OPTIONS}
        onSelect={(v) => v !== issue.priority && onPatch({ priority: v as IssuePriority })}
      />
      <MobileMultiPickerSheet
        testId="issue-assignee-sheet"
        open={sheet === 'assignee'}
        title="담당자"
        countUnit="명"
        searchable
        value={issue.assignees.map((a) => String(a.id))}
        options={memberOptions(members.data, issue.assignees.map((a) => a.id))}
        onClose={(picked) => {
          close();
          const next = picked.map(Number);
          // 연 시점 대비 바꾼 것만 보낸다. 바뀐 게 없으면 요청하지 않는다(데스크톱 팝오버와 동일).
          const diff = diffIds(assigneeBaseline.current, next);
          if (!isEmptyDiff(diff)) assignees.mutate(diff);
        }}
      />
      <MobileDateSheet
        testId="issue-due-sheet"
        open={sheet === 'due'}
        onClose={close}
        title="마감일"
        value={issue.dueDate}
        onSelect={(d) => onPatch({ dueDate: d ?? undefined, clearDueDate: !d })}
      />
      {showEpic && (
        <EpicPickerSheet
          testId="issue-epic-sheet"
          open={sheet === 'epic'}
          onClose={close}
          epics={epics}
          loading={epicsLoading}
          // 다른 프로젝트·가려진 부모면 이 프로젝트 에픽 줄 어디에도 체크하지 않는다(WP-1039). 같은 에픽을 다시 고르면 시트가 부르지 않는다.
          value={issue.parent}
          // 다른 프로젝트 에픽도 찾아 연결한다(WP-1039) — 서버엔 그 키(parentKey)로 보낸다.
          projectKey={projectKey}
          onSelect={(to) => parent.mutate(to)}
        />
      )}
    </>
  );
}

// 시간 칩 + 시트(WP-2306) — 칩 글자는 짧은 꼴 「시간 5h 30m / 8h」(예상 없으면 「시간 5h 30m」, 둘 다 없으면 「시간」).
// 시트 본문은 데스크톱 레일과 같은 「시간」 절(예상 고치기·+ 기록·전체 보기). 예상 고치기는 일정 칸과 같은 권한(canEditWorkflow)이라 칩의 disabled 와 별개로 절이 판정한다.
function TimePropChip({ projectKey, detail, canLog }: { projectKey: string; detail: IssueDetailResponse; canLog: boolean }) {
  const [open, setOpen] = useState(false);
  // 시트 안 「시간」 절이 등록하는 「편집 중 예상 저장」 — 시트를 닫기 전에 불러 입력을 잃지 않게 한다(닫히면 입력이 언마운트되어 blur 가 안 돈다).
  const flushEstimateRef = useRef<(() => void) | null>(null);
  /** 시트 닫기의 단일 경로 — 편집 중인 예상을 먼저 저장(유효·변경 시)한 뒤 닫는다. */
  const closeSheet = () => {
    flushEstimateRef.current?.();
    setOpen(false);
  };
  const { summary } = detail;
  const spent = summary.spentMinutes ?? 0;
  // 예상 0 은 예상 없음과 같다(데스크톱 timeSummaryText 와 같은 규칙) — 「0m / 0m」 로 보이지 않게.
  const estimate = effectiveEstimate(summary.estimateMinutes);
  // 칩에 그리는 값 글자 — 접근 이름에도 같은 문자열을 붙인다(WP-853).
  const valueText = [spent > 0 ? formatMinutesShort(spent) : null, estimate != null ? formatMinutesShort(estimate) : null];
  const text = estimate != null ? `${valueText[0] ?? '0m'} / ${valueText[1]}` : valueText[0];
  return (
    <>
      <button
        type="button"
        aria-label={text ? `시간 ${text}` : '시간'}
        data-testid="mobile-prop-time"
        onClick={() => setOpen(true)}
        className={cn(MOBILE_CHIP, 'max-w-full', !text && 'text-muted-foreground')}
      >
        <Clock className="size-4 shrink-0" aria-hidden />
        <span className="max-w-40 truncate">{text ? `시간 ${text}` : '시간'}</span>
      </button>
      <MobileSheetShell
        open={open}
        onClose={closeSheet}
        // 예상 편집 중 Esc 는 편집만 취소한다 — 시트까지 닫히면 닫기 경로가 편집 값을 저장해 버린다(데스크톱 팝오버와 같은 규칙)
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement) e.preventDefault();
        }}
        title="시간" description="예상·쓴·남은 시간과 작업 기록입니다." testId="issue-time-sheet">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {open && (
            <IssueTimeSection
              issue={detail}
              projectKey={projectKey}
              number={summary.number}
              canEdit={detail.viewerCanEditWorkflow ?? false}
              canLog={canLog}
              inline
              flushRef={flushEstimateRef}
            />
          )}
        </div>
      </MobileSheetShell>
    </>
  );
}

// 라벨 칩 + 다중 선택 시트(WP-221) — 데스크톱 LabelPickerPopover 와 같은 mutation(useUpdateIssueLabels, 증분 PATCH)과 같은 규칙
// (닫을 때 연 시점 대비 바뀐 경우만 1회 요청, WP-2642). 라벨 목록 조회는 이 칩이 있을 때만 — 팀 상세(fields 에 label 없음)는 조회하지 않는다.
function LabelPropChip({ projectKey, issue, disabled }: { projectKey: string; issue: IssueResponse; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const labels = useLabels(projectKey);
  const update = useUpdateIssueLabels(projectKey, issue.number);
  // 라벨 시트를 연 시점의 라벨 id — 닫을 때 이것과 비교해 바꾼 것만 보낸다(WP-2642).
  const labelBaseline = useRef<number[]>([]);
  const createLabel = useCreateLabel(projectKey); // WP-394: 시트에서 없는 라벨을 바로 만든다
  const first = issue.labels[0];
  // 칩에 그리는 값 글자 — 접근 이름에도 같은 문자열을 붙인다(WP-853).
  const labelText = first ? first.name : '라벨 없음';
  const labelMore = issue.labels.length > 1 ? `+${issue.labels.length - 1}` : null;
  return (
    <>
      <button
        type="button"
        aria-label={labelWithValue('라벨', labelMore ? `${labelText} ${labelMore}` : labelText)}
        data-testid="mobile-prop-label"
        // 라벨 목록 로딩 중엔 시트가 「결과가 없습니다」로 보이므로 칩을 막는다.
        disabled={disabled || labels.isLoading}
        onClick={() => {
          labelBaseline.current = issue.labels.map((l) => l.id);
          setOpen(true);
        }}
        className={cn(MOBILE_CHIP, 'max-w-full disabled:opacity-60', !first && 'text-muted-foreground')}
      >
        <Tag className="size-4" aria-hidden />
        <span className="max-w-28 truncate">{labelText}</span>
        {labelMore && <span className="shrink-0">{labelMore}</span>}
      </button>
      <MobileMultiPickerSheet
        testId="issue-label-sheet"
        open={open}
        title="라벨"
        searchable
        value={issue.labels.map((l) => String(l.id))}
        options={(labels.data ?? []).map((l) => ({ value: String(l.id), label: l.name }))}
        // 목록을 불러온 뒤에만 만들기를 연다 — 실패·로딩 중엔 options 가 비어 있는 라벨도 「없음」으로 보여 중복 생성(409)을 부른다.
        onCreate={
          labels.isSuccess
            ? async (name) => String((await createLabel.mutateAsync({ name, colorToken: DEFAULT_LABEL_COLOR })).id)
            : undefined
        }
        // 만들 이름은 데스크톱 선택기와 같은 판정(다듬기·대소문자 무시로 이미 있는지), 쉼표가 든 새 이름은 만들지 않고 이유를 보인다(WP-1386).
        createName={(q) => labelNameToCreate(q, labels.data ?? [])}
        createError={labelNameError}
        onClose={(picked) => {
          setOpen(false);
          const next = picked.map(Number);
          const diff = diffIds(labelBaseline.current, next);
          if (!isEmptyDiff(diff)) update.mutate(diff);
        }}
      />
    </>
  );
}

// 「AI 에게 맡기기」 칩 + 편집 시트(WP-989, WP-1314) — 개인 작업 칩 줄에서 쓴다(팀 이슈는 「＋ 속성」 시트의 같은 칸).
// 칩 글자는 요약(「내 AI 비서 · ↻ 매주 월·수 08:30」)·없으면 「안 함」, 꺼졌으면 「· 멈춤」/「· 꺼짐」. 시트 본문은 데스크톱 팝오버와 같은 편집기.
function RecurrencePropChip({ projectKey, number, disabled }: { projectKey: string; number: number; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const q = useIssueRecurrence(projectKey, number);
  const r = q.data ?? null;
  const text = aiHandoffLabel(r);
  // 칩에는 짧게 — 「멈춤 — 3회 연속 실패」의 앞 단어만. 전체 문구는 시트 머리에 보인다.
  const paused = r ? recurrencePausedText(r)?.split(' ')[0] : null;
  // 조회 실패 — 「안 함」으로 보이면 있던 반복을 덮어쓸 수 있다. 칩은 실패를 알리고, 누르면 다시 조회만 한다(시트를 열지 않음).
  if (q.isError) {
    return (
      <button
        type="button"
        aria-label="실행 일정을 불러오지 못했어요. 다시 시도"
        data-testid="mobile-prop-recurrence"
        disabled={q.isFetching}
        onClick={() => void q.refetch()}
        className={cn(MOBILE_CHIP, 'max-w-full text-destructive disabled:opacity-60')}
      >
        <Bot className="size-4" aria-hidden />
        실행 일정을 불러오지 못했어요 · 다시 시도
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        aria-label={labelWithValue('AI 에게 맡기기', text, paused)}
        data-testid="mobile-prop-recurrence"
        // 조회 전에는 편집기 초기값을 모르니 막는다.
        disabled={disabled || q.isLoading}
        onClick={() => setOpen(true)}
        className={cn(MOBILE_CHIP, 'max-w-full disabled:opacity-60', !r && 'text-muted-foreground', paused && 'text-warning-text')}
      >
        <Bot className="size-4" aria-hidden />
        <span className="max-w-40 truncate">{text}</span>
        {paused && <span className="shrink-0">· {paused}</span>}
      </button>
      <MobileSheetShell open={open} onClose={() => setOpen(false)} title="AI 에게 맡기기" description="담당 AI 와 실행 일정을 고르세요." testId="issue-recurrence-sheet">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {/* WP-1313: 일정이 있으면 시트 맨 위에 「지금 실행」 — 데스크톱 칸의 같은 버튼(결과는 채팅에 「[지금 실행]」으로). */}
          {open && r && (
            <div className="mb-3 flex justify-end">
              <RecurrenceRunNowButton projectKey={projectKey} number={number} recurrence={r} locked={disabled} />
            </div>
          )}
          {/* 시트가 닫히면 본문이 언마운트되어 다음에 열 때 지금 값으로 폼을 새로 시작한다. */}
          {open && <TaskRecurrenceEditor projectKey={projectKey} number={number} recurrence={r} onDone={() => setOpen(false)} />}
        </div>
      </MobileSheetShell>
    </>
  );
}
