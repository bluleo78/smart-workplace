// 이슈 변경 이력 타임라인. status/priority/assignee/dueDate/title/labels/components 변경 기록.

import {
  AlertTriangle,
  Boxes,
  Calendar,
  Clock,
  ExternalLink,
  Flag,
  GitBranch,
  GitFork,
  GitPullRequest,
  Layers,
  Link,
  Link2Off,
  type LucideIcon,
  Paperclip,
  Pencil,
  SlidersHorizontal,
  Tag,
  User,
  UserRoundPen,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';

import { type ActivityOrder, DEFAULT_ACTIVITY_ORDER, orderActivity } from '../../../lib/activityOrder';
import { formatDateTimeMinute, parseUtcDate } from '../../../lib/formatters';
import {
  isWorkflowTimelineRow,
  scheduleCreatedTimelineRow,
  type TimelineRow,
  useIssueWorkflow,
  workflowStepsToTimelineRows,
} from '../../../lib/workflow';
import type { IssueHistoryEntry, IssueHistoryEventType, IssueScheduleSource } from '../../../types/issue';
import {
  formatAssigneesChanged,
  formatAttachmentsChanged,
  formatComponentsChanged,
  formatExternalLinkChanged,
  formatLabelsChanged,
  formatMrChanged,
  formatParentChanged,
  formatRelationChanged,
  formatStatusMigrated,
  formatTimeHistory,
  formatVersionsChanged,
  HISTORY_EVENT_LABEL,
  historyPriorityLabel,
  historyStatusLabel,
} from './issueHistoryLabels';

// 이벤트 타입별 Lucide 아이콘 매핑 — 타임라인 스캔 가독성 향상 (#313).
const EVENT_ICON: Record<IssueHistoryEventType, LucideIcon> = {
  TITLE_CHANGED: Pencil,
  STATUS_CHANGED: GitBranch,
  PRIORITY_CHANGED: AlertTriangle,
  ASSIGNEE_CHANGED: User,
  ASSIGNEES_CHANGED: Users,
  DUE_DATE_CHANGED: Calendar,
  LABELS_CHANGED: Tag,
  ATTACHMENTS_CHANGED: Paperclip,
  TYPE_CHANGED: Layers,
  PARENT_CHANGED: GitFork,
  DEPENDENCY_ADDED: Link,
  DEPENDENCY_REMOVED: Link2Off,
  CUSTOM_FIELD_CHANGED: SlidersHorizontal,
  START_DATE_CHANGED: Calendar,
  MILESTONE_CHANGED: Flag,
  STATUS_MIGRATED: GitBranch,
  REPORTER_CHANGED: UserRoundPen,
  // 관계·외부 링크(WP-887) — 의존성과 같은 연결 아이콘, 외부 링크는 바깥으로 나가는 아이콘.
  RELATION_ADDED: Link,
  RELATION_REMOVED: Link2Off,
  EXTERNAL_LINK_ADDED: ExternalLink,
  EXTERNAL_LINK_UPDATED: ExternalLink,
  EXTERNAL_LINK_REMOVED: Link2Off,
  // 구성요소(WP-933) — 영역 묶음 아이콘.
  COMPONENTS_CHANGED: Boxes,
  // 수정 버전·영향 버전(WP-888) — 출시 꼬리표 아이콘.
  FIX_VERSIONS_CHANGED: Tag,
  AFFECTS_VERSIONS_CHANGED: Tag,
  // 예상·작업 기록(WP-2306) — 시계 아이콘.
  ESTIMATE_CHANGED: Clock,
  WORKLOG_ADDED: Clock,
  WORKLOG_UPDATED: Clock,
  WORKLOG_DELETED: Clock,
  // GitLab MR(WP-2340) — 풀 리퀘스트 아이콘.
  MR_OPENED: GitPullRequest,
  MR_MERGED: GitPullRequest,
  MR_CLOSED: GitPullRequest,
};

// TYPE_CHANGED 페이로드는 toValue 에 {from:{id,name}, to:{id,name}} JSON.
// 파싱 실패 시 안전한 기본 문구로 폴백.
function formatTypeChanged(toValue: string | null): string {
  if (!toValue) return '유형 변경';
  try {
    const p = JSON.parse(toValue) as {
      from?: { name?: string };
      to?: { name?: string };
    };
    return `${p.from?.name ?? '?'} → ${p.to?.name ?? '?'}`;
  } catch {
    return toValue;
  }
}

// DEPENDENCY_ADDED/REMOVED 페이로드는 toValue 에
// {other:{number,title}, direction:"blocks"|"blockedBy"} JSON 으로 들어온다.
// direction 토큰을 한국어 보조 텍스트로 변환해 출력.
function formatDependencyChanged(
  toValue: string | null,
  eventType: 'DEPENDENCY_ADDED' | 'DEPENDENCY_REMOVED',
): string {
  const verb = eventType === 'DEPENDENCY_ADDED' ? '추가' : '제거';
  if (!toValue) return verb;
  try {
    const p = JSON.parse(toValue) as {
      other?: { number: number; title: string };
      direction?: string;
    };
    const dirLabel = p.direction === 'blockedBy' ? '차단됨' : '차단 중';
    const otherText = p.other?.title ?? `#${p.other?.number ?? ''}`;
    return `${otherText} (${dirLabel}) ${verb}`;
  } catch {
    return toValue;
  }
}

// CUSTOM_FIELD_CHANGED 페이로드는 toValue 에 {defId,name,type,from,to} JSON.
// from/to 는 type 별 모양이 다르므로 (string|number|string[]) 안전한 fmt 로 표시.
function formatCustomFieldChanged(toValue: string | null): string {
  if (!toValue) return '필드 변경';
  try {
    const p = JSON.parse(toValue) as {
      name?: string;
      type?: string;
      from?: unknown;
      to?: unknown;
    };
    const fmt = (v: unknown): string => {
      if (v == null) return '(빈값)';
      if (Array.isArray(v)) return v.join(', ');
      return String(v);
    };
    return `${p.name ?? '?'}: ${fmt(p.from)} → ${fmt(p.to)}`;
  } catch {
    return toValue;
  }
}

/** 워크플로우 이동 줄(WP-1989) — 문장에 행위자 이름이 들어 있어 머리줄에는 AI 표식과 시각만 둔다. */
function WorkflowMoveItem({ row }: { row: TimelineRow }) {
  const agent = row.actorKind === 'AGENT';
  return (
    <li
      className={agent ? 'border-l-2 border-l-ai-accent pl-3' : 'border-l-2 border-l-border pl-3'}
      data-agent={agent ? 'true' : undefined}
      data-workflow-move="true"
    >
      <div className="flex items-start gap-2">
        <GitBranch className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="text-muted-foreground flex items-center gap-1">
            {agent && (
              <Badge variant="secondary" className="bg-ai-accent-subtle text-ai-accent">
                AI
              </Badge>
            )}
            <span>{formatDateTimeMinute(row.createdAt)}</span>
          </div>
          <div>{row.text}</div>
        </div>
      </div>
    </li>
  );
}

// 접기 기본값: 최근 5건만 표시. "이전 N건 더 보기" 토글로 전체 펼침 (#341).
const MAX_VISIBLE = 5;

// 이력 항목을 고른 순서(WP-1016)로 ol 로 렌더. fromValue/toValue 가 null 이면 '없음' 으로 표시.
export function IssueActivityTimeline({
  entries,
  projectKey,
  order = DEFAULT_ACTIVITY_ORDER,
  issueId,
  scheduleSource,
  createdAt,
}: {
  entries: IssueHistoryEntry[];
  /** 부모 이력의 키(RX-68) 표기용(부모는 늘 같은 프로젝트, WP-862)·관계 상대가 같은 프로젝트인지 가르는 기준(WP-887). */
  projectKey: string;
  /** 보이는 순서(WP-1016) — entries 는 늘 오래된 순으로 받는다. */
  order?: ActivityOrder;
  /**
   * 이슈 id(WP-1989) — 워크플로우 실행의 지나온 단계와 지금 단계를 여기서 구독해(카드·배너와 캐시 공유) 이동 기록으로 섞는다.
   * 페이지가 아니라 타임라인이 구독해 실행이 바뀔 때 이 목록만 다시 그린다. 없으면 이력만.
   */
  issueId?: number;
  /** 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 있으면 이슈 생성 시각에 「시스템이 워크플로우 「이름」 일정으로 이 이슈를 만들었습니다」 줄을 더한다. */
  scheduleSource?: IssueScheduleSource | null;
  /** 이슈 생성 시각 — 일정 출처 줄의 시각. */
  createdAt?: string;
}) {
  // showAll: 전체 보기 여부. 기본은 최근 MAX_VISIBLE 건만 표시.
  const [showAll, setShowAll] = useState(false);
  const run = useIssueWorkflow(issueId).data;

  // 변경 이력과 워크플로우 이동 줄을 시간순(오래된 순)으로 합친다 — 정렬은 안정 정렬이라 같은 시각이면 받은 순서를 지킨다.
  // 시각은 정렬 전에 한 번만 읽고, 이력·실행이 바뀔 때만 다시 합친다(펼치기 같은 로컬 상태에는 다시 하지 않는다).
  const merged = useMemo<(IssueHistoryEntry | TimelineRow)[]>(() => {
    const rows = run ? workflowStepsToTimelineRows(run.path, run.currentNode, run.status, run.endedAt) : [];
    // 일정이 만든 이슈는 만든 기록을 맨 앞(생성 시각)에 둔다 — 같은 시각의 「워크플로우를 시작했습니다」보다 먼저 오게 앞에 넣는다(안정 정렬).
    const created = scheduleCreatedTimelineRow(scheduleSource, createdAt);
    return [...(created ? [created] : []), ...entries, ...rows]
      .map((e) => ({ e, t: parseUtcDate(e.createdAt).getTime() }))
      .sort((a, b) => a.t - b.t)
      .map(({ e }) => e);
  }, [entries, run, scheduleSource, createdAt]);

  if (merged.length === 0) {
    return <p className="text-muted-foreground text-sm">변경 이력 없음</p>;
  }

  // 접어도 늘 최근 MAX_VISIBLE 건이 보인다 — 오래된 순이면 끝에서, 최신순이면 앞에서 자른다.
  const newestFirst = order === 'newest';
  const ordered = orderActivity(merged, order);
  const visible = showAll ? ordered : newestFirst ? ordered.slice(0, MAX_VISIBLE) : ordered.slice(-MAX_VISIBLE);
  const hiddenCount = merged.length - MAX_VISIBLE;

  // 더 오래된 항목을 펼치는 버튼 — 그 항목이 들어올 쪽에 둔다(오래된 순이면 목록 위, 최신순이면 목록 아래).
  const showMoreButton = !showAll && hiddenCount > 0 && (
    <button
      type="button"
      onClick={() => setShowAll(true)}
      className="text-muted-foreground hover:text-foreground w-full text-center text-xs underline-offset-2 hover:underline"
      aria-label={`이전 ${hiddenCount}건 활동 더 보기`}
    >
      이전 {hiddenCount}건 더 보기
    </button>
  );

  return (
    <div className="space-y-2" data-testid="issue-activity-timeline">
      {!newestFirst && showMoreButton}
      <ol className="space-y-2 text-sm" role="list" aria-label="활동 타임라인">
        {visible.map((e) => {
        if (isWorkflowTimelineRow(e)) return <WorkflowMoveItem key={e.id} row={e} />;
        const isAgent = e.actorKind === 'AGENT';
        return (
          <li
            key={e.id}
            className={
              // AGENT: 보라색 ai-accent 보더, HUMAN: 기본 border 색상으로 명시적 지정
              isAgent ? 'border-l-2 border-l-ai-accent pl-3' : 'border-l-2 border-l-border pl-3'
            }
            data-agent={isAgent ? 'true' : undefined}
          >
            <div className="flex items-start gap-2">
              {/* 이벤트 유형별 아이콘 — 타임라인 스캔 가독성 향상 (#313) */}
              {(() => {
                const Icon = EVENT_ICON[e.eventType];
                return (
                  <Icon
                    className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                );
              })()}
              <div className="min-w-0 flex-1">
                <div className="text-muted-foreground flex items-center gap-1">
                  <span>{e.actorName}</span>
                  {isAgent && (
                    <Badge
                      variant="secondary"
                      className="bg-ai-accent-subtle text-ai-accent"
                    >
                      AI
                    </Badge>
                  )}
                  {/* parseUtcDate 내장 formatDateTimeMinute 로 UTC→로컬 변환 + 분 단위 (#320) */}
                  <span>· {formatDateTimeMinute(e.createdAt)}</span>
                </div>
                <div>
                  <span className="font-medium">{HISTORY_EVENT_LABEL[e.eventType]}</span>:{' '}
                  {e.eventType === 'STATUS_CHANGED' ? (
                    <span>
                      {historyStatusLabel(e.fromValue)} → {historyStatusLabel(e.toValue)}
                    </span>
                  ) : e.eventType === 'STATUS_MIGRATED' ? (
                    <span>{formatStatusMigrated(e.fromValue, e.toValue)}</span>
                  ) : e.eventType === 'PRIORITY_CHANGED' ? (
                    <span>
                      {historyPriorityLabel(e.fromValue)} → {historyPriorityLabel(e.toValue)}
                    </span>
                  ) : e.eventType === 'LABELS_CHANGED' ? (
                    <span>{formatLabelsChanged(e.toValue)}</span>
                  ) : e.eventType === 'ATTACHMENTS_CHANGED' ? (
                    <span>{formatAttachmentsChanged(e.toValue)}</span>
                  ) : e.eventType === 'COMPONENTS_CHANGED' ? (
                    <span>{formatComponentsChanged(e.toValue)}</span>
                  ) : e.eventType === 'FIX_VERSIONS_CHANGED' || e.eventType === 'AFFECTS_VERSIONS_CHANGED' ? (
                    <span>{formatVersionsChanged(e.toValue)}</span>
                  ) : e.eventType === 'ASSIGNEES_CHANGED' ? (
                    <span>{formatAssigneesChanged(e.toValue)}</span>
                  ) : e.eventType === 'TYPE_CHANGED' ? (
                    <span>{formatTypeChanged(e.toValue)}</span>
                  ) : e.eventType === 'PARENT_CHANGED' ? (
                    <span>{formatParentChanged(e.toValue, projectKey)}</span>
                  ) : e.eventType === 'DEPENDENCY_ADDED' ? (
                    <span>{formatDependencyChanged(e.toValue, 'DEPENDENCY_ADDED')}</span>
                  ) : e.eventType === 'DEPENDENCY_REMOVED' ? (
                    <span>{formatDependencyChanged(e.toValue, 'DEPENDENCY_REMOVED')}</span>
                  ) : e.eventType === 'RELATION_ADDED' || e.eventType === 'RELATION_REMOVED' ? (
                    <span>{formatRelationChanged(e.toValue, projectKey)}</span>
                  ) : e.eventType === 'EXTERNAL_LINK_ADDED' ||
                    e.eventType === 'EXTERNAL_LINK_UPDATED' ||
                    e.eventType === 'EXTERNAL_LINK_REMOVED' ? (
                    <span>{formatExternalLinkChanged(e.fromValue, e.toValue)}</span>
                  ) : e.eventType === 'ESTIMATE_CHANGED' ||
                    e.eventType === 'WORKLOG_ADDED' ||
                    e.eventType === 'WORKLOG_UPDATED' ||
                    e.eventType === 'WORKLOG_DELETED' ? (
                    <span>{formatTimeHistory(e.eventType, e.fromValue, e.toValue)}</span>
                  ) : e.eventType === 'MR_OPENED' || e.eventType === 'MR_MERGED' || e.eventType === 'MR_CLOSED' ? (
                    <span>{formatMrChanged(e.eventType, e.toValue)}</span>
                  ) : e.eventType === 'CUSTOM_FIELD_CHANGED' ? (
                    <span>{formatCustomFieldChanged(e.toValue)}</span>
                  ) : (
                    <span>
                      {e.fromValue ?? '없음'} → {e.toValue ?? '없음'}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
      {newestFirst && showMoreButton}
      {/* 전체 펼친 상태에서 "접기" 버튼 — 다시 최근 N건으로 축소 */}
      {showAll && hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(false)}
          className="text-muted-foreground hover:text-foreground w-full text-center text-xs underline-offset-2 hover:underline"
          aria-label="활동 이력 접기"
        >
          접기
        </button>
      )}
    </div>
  );
}
