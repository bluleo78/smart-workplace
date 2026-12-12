// 이니셔티브 이슈 상세의 「담긴 에픽」 영역(WP-2511) — INITIATIVE 유형 이슈에서 하위 이슈 영역 대신 보인다.
// 요약 셋(전체 진척·기간·미완료 이슈) + 담긴 에픽 행(진척·기간·빼기) + 볼 수 없는 에픽 한 줄 + 접히는 미완료 이슈 목록(100건씩 더 보기).
// 에픽을 담는 창(AddInitiativeEpicDialog)은 이 영역이 직접 열고 닫는다.

import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { LoadErrorState } from '@/components/LoadErrorState';
import { Button } from '@/components/ui/button';
import { failedWithoutData } from '@/lib/queryFailure';

import { useInitiativeOpenIssues, useInitiativeSummary, useSetEpicInitiative } from '../../../hooks/queries/useInitiative';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { EMPTY_GLYPH, formatDateRangeMonthDay, formatDateRangeShort } from '../../../lib/formatters';
import { completionPct } from '../../../lib/progress';
import type { InitiativeEpicRow, IssueStatus } from '../../../types/issue';
import { AddInitiativeEpicDialog } from './AddInitiativeEpicDialog';
import { MoreButton } from './IssueChildrenSection';
import { IssueStatusBadge } from './IssueStatusBadge';

/** 진척 % — 하위가 없으면 null(「—」로 보인다). 계산은 공용 completionPct 를 쓴다. */
function progressPct(done: number, total: number): number | null {
  return total === 0 ? null : completionPct(done, total);
}

/** 진척 막대 — IssueChildrenSection 의 인라인 막대와 같은 모양. */
function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-1 w-full overflow-hidden rounded bg-muted">
      <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** 요약 칸 하나 — 라벨 + 값. */
function Cell({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1 space-y-1 rounded border p-2" data-testid={testId}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-sm">{children}</div>
    </div>
  );
}

/** 담긴 에픽 한 줄 — 키·제목 링크·상태·빼기 + 진척·기간. 모바일은 두 줄(제목 / 진척·기간)로 쌓는다. */
function EpicRow({
  epic,
  isMobile,
  disabled,
  onRemove,
}: {
  epic: InitiativeEpicRow;
  isMobile: boolean;
  disabled: boolean;
  onRemove: () => void;
}) {
  const pct = progressPct(epic.childDone, epic.childTotal);
  const period = isMobile
    ? formatDateRangeShort(epic.startDate, epic.dueDate)
    : formatDateRangeMonthDay(epic.startDate, epic.dueDate, EMPTY_GLYPH, { openEnded: true });
  return (
    <li
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded px-1 py-1 text-sm hover:bg-accent/50"
      data-testid={`initiative-epic-row-${epic.key}`}
    >
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{epic.key}</span>
      {/* WP-2776 — 말줄임으로 잘리는 제목은 호버로 전체를 읽게 title 을 단다. */}
      <Link to={`/projects/${epic.projectKey}/issues/${epic.number}`} className="min-w-0 flex-1 truncate hover:underline" title={epic.title}>
        {epic.title}
      </Link>
      <IssueStatusBadge status={epic.status as IssueStatus} name={epic.statusName} />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 shrink-0"
        aria-label={`${epic.key} 빼기`}
        disabled={disabled}
        onClick={onRemove}
        data-testid={`initiative-epic-remove-${epic.key}`}
      >
        <X className="size-3.5" />
      </Button>
      {/* 둘째 줄(모바일) / 같은 줄 끝(데스크톱) — 진척과 기간. */}
      <div
        className={
          isMobile
            ? 'flex w-full items-center gap-2 pl-1 text-xs text-muted-foreground'
            : 'flex w-72 shrink-0 items-center gap-2 text-xs text-muted-foreground'
        }
      >
        <span className="shrink-0">
          {epic.childDone}/{epic.childTotal}
        </span>
        <div className="w-16 shrink-0">{pct !== null && <Bar pct={pct} />}</div>
        <span className="shrink-0">{pct === null ? EMPTY_GLYPH : `${pct}%`}</span>
        <span className="shrink-0" data-testid={`initiative-epic-open-${epic.key}`}>
          미완료 {epic.openCount}
        </span>
        <span className="ml-auto truncate" data-testid={`initiative-epic-period-${epic.key}`}>
          {period}
        </span>
      </div>
    </li>
  );
}

export function InitiativeEpicsSection({
  projectKey,
  issueNumber,
  disabled,
}: {
  projectKey: string;
  issueNumber: number;
  disabled: boolean;
}) {
  const isMobile = useIsMobile();
  const summary = useInitiativeSummary(projectKey, issueNumber, true);
  const setInitiative = useSetEpicInitiative(projectKey, issueNumber);
  // 「에픽 추가」 창 열림 — 창은 이 영역이 소유한다(이미 받은 담긴 에픽 목록을 그대로 넘기려고).
  const [addEpicOpen, setAddEpicOpen] = useState(false);
  // 미완료 목록은 기본으로 펼쳐 둔다 — 남은 일이 이 영역의 핵심이다.
  const [openExpanded, setOpenExpanded] = useState(true);
  const data = summary.data;
  const hasOpen = !!data && data.openCount > 0;
  const openIssues = useInitiativeOpenIssues(projectKey, issueNumber, openExpanded && hasOpen);
  const openItems = (openIssues.data?.pages ?? []).flatMap((p) => p.items);

  const pct = data ? progressPct(data.childDone, data.childTotal) : null;
  const empty = !data || data.epicCount === 0;

  return (
    <section aria-label="담긴 에픽" data-testid="initiative-epics-section" className="space-y-3">
      <div className="flex items-center gap-2">
        <h3 className="text-base leading-6 font-medium" data-testid="initiative-epic-count">
          {/* 받기 전엔 숫자를 지어내지 않는다(0 으로 깜빡이지 않게). */}
          담긴 에픽{data ? ` ${data.epicCount}` : ''}
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={disabled}
          onClick={() => setAddEpicOpen(true)}
          data-testid="initiative-add-epic"
        >
          <Plus className="size-4" />
          에픽 추가
        </Button>
      </div>

      {failedWithoutData(summary) ? (
        <LoadErrorState variant="inline" title="담긴 에픽을 불러오지 못했습니다" queries={[summary]} testId="initiative-load-error" />
      ) : summary.isLoading ? (
        <p className="text-xs text-muted-foreground">로딩 중…</p>
      ) : (
        <>
          <div className={isMobile ? 'flex flex-col gap-2' : 'flex gap-2'}>
            <Cell label="전체 진척" testId="initiative-summary-progress">
              {empty || pct === null ? (
                EMPTY_GLYPH
              ) : (
                <div className="space-y-1">
                  <div className="flex gap-2">
                    <span>
                      {data.childDone}/{data.childTotal}
                    </span>
                    <span>{pct}%</span>
                  </div>
                  <Bar pct={pct} />
                </div>
              )}
            </Cell>
            <Cell label="기간" testId="initiative-summary-period">
              {empty ? EMPTY_GLYPH : formatDateRangeMonthDay(data.startDate, data.dueDate, EMPTY_GLYPH, { openEnded: true })}
            </Cell>
            <Cell label="미완료 이슈" testId="initiative-summary-open">
              {empty ? EMPTY_GLYPH : data.openCount}
            </Cell>
          </div>

          {data && data.epics.length > 0 && (
            <ul className="space-y-0.5">
              {data.epics.map((epic) => (
                <EpicRow
                  key={epic.key}
                  epic={epic}
                  isMobile={isMobile}
                  disabled={disabled || setInitiative.isPending}
                  onRemove={() =>
                    setInitiative.mutate({ epic: { projectKey: epic.projectKey, number: epic.number }, attach: false })
                  }
                />
              ))}
            </ul>
          )}
          {data && data.hiddenEpicCount > 0 && (
            <p className="px-1 text-xs text-muted-foreground" data-testid="initiative-hidden-epics">
              볼 수 없는 에픽 {data.hiddenEpicCount}건
            </p>
          )}

          {hasOpen && (
            <div className="space-y-1">
              <button
                type="button"
                className="flex items-center gap-1 text-sm font-medium"
                aria-expanded={openExpanded}
                onClick={() => setOpenExpanded((v) => !v)}
                data-testid="initiative-open-toggle"
              >
                {openExpanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                미완료 이슈 {data.openCount}
              </button>
              {openExpanded && (
                <ul className="space-y-0.5">
                  {/* 미완료 목록 조회 상태 — 실패하면(받은 게 없을 때) 오류 상태, 처음 받는 중이면 로딩 줄. */}
                  {failedWithoutData(openIssues) && (
                    <li>
                      <LoadErrorState
                        variant="inline"
                        title="미완료 이슈를 불러오지 못했습니다"
                        queries={[openIssues]}
                        testId="initiative-open-load-error"
                      />
                    </li>
                  )}
                  {openIssues.isLoading && <li className="px-1 text-xs text-muted-foreground">로딩 중…</li>}
                  {openItems.map((it) => (
                    <li
                      key={it.key}
                      className="flex flex-wrap items-center gap-2 rounded px-1 text-sm hover:bg-accent/50"
                      data-testid={`initiative-open-row-${it.key}`}
                    >
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">{it.key}</span>
                      {/* WP-2776 — 말줄임으로 잘리는 제목은 호버로 전체를 읽게 title 을 단다. */}
                      <Link to={`/projects/${it.projectKey}/issues/${it.number}`} className="min-w-0 flex-1 truncate hover:underline" title={it.title}>
                        {it.title}
                      </Link>
                      <span className="shrink-0 text-xs text-muted-foreground">{it.epicKey}</span>
                      <IssueStatusBadge status={it.status as IssueStatus} name={it.statusName} />
                    </li>
                  ))}
                  {openIssues.hasNextPage && (
                    <MoreButton onClick={() => void openIssues.fetchNextPage()} loading={openIssues.isFetchingNextPage} />
                  )}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      <AddInitiativeEpicDialog
        projectKey={projectKey}
        issueNumber={issueNumber}
        containedEpics={data?.epics ?? []}
        open={addEpicOpen}
        onOpenChange={setAddEpicOpen}
      />
    </section>
  );
}
