// 이슈 상세 「시간」 절(WP-2306) — 속성 레일 「일정」 묶음의 마감일과 사이클 사이에 둔다(모바일은 시간 칩의 시트가 같은 절을 쓴다).
// 예상·쓴·남은 세 칸, 예상이 있을 때 진행 막대(쓴 ÷ 예상), 최근 기록 두 줄, 「전체 보기」, 오른쪽 위 「+ 기록」.
// 값은 상세 응답(summary)에서 읽는다 — 기록·예상을 바꾸면 훅이 상세를 무효화해 세 칸·막대가 다시 그려진다.
import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useUpdateIssue } from '@/hooks/queries/useIssue';
import { useIssueWorklogs } from '@/hooks/queries/useIssueWorklogs';
import { formatDateOnlyMonthDay } from '@/lib/formatters';
import {
  formatMinutes,
  formatMinutesShort,
  MAX_ESTIMATE_MINUTES,
  overflowAwarePercent,
  parseDuration,
} from '@/lib/timeTracking';
import { cn } from '@/lib/utils';
import type { IssueDetailResponse } from '@/types/issue';
import type { IssueWorklog } from '@/types/issueWorklog';

import { DURATION_FORMAT_ERROR, ESTIMATE_MAX_ERROR, WorklogDialog } from './WorklogDialog';
import { WorklogListDialog } from './WorklogListDialog';

/** 절에 보이는 최근 기록 수 — 그보다 많으면 「전체 보기」로 모두 본다. */
const RECENT_COUNT = 2;

interface IssueTimeSectionProps {
  issue: IssueDetailResponse;
  projectKey: string;
  number: number;
  /** 예상 칸 고치기 — 상세 viewerCanEditWorkflow(일정 칸과 같은 권한). */
  canEdit: boolean;
  /** 「+ 기록」 — 상세 viewerCanLogTime(서버 판정). */
  canLog: boolean;
}

/** 열린 기록 창 — 새 기록이거나 고칠 기록. */
type WorklogDialogState = { mode: 'create' } | { mode: 'edit'; worklog: IssueWorklog } | null;

export function IssueTimeSection({ issue, projectKey, number, canEdit, canLog }: IssueTimeSectionProps) {
  const { summary } = issue;
  // 구버전 서버 응답엔 세 칸이 없다 — 없음으로 읽는다.
  const estimate = summary.estimateMinutes ?? null;
  const spent = summary.spentMinutes ?? 0;
  const remaining = summary.remainingMinutes ?? null;
  // 넘침이 숨지 않는 비율(반올림 아님 — 개요 카드와 같은 값). 예상이 없거나 0 이하면 null(막대 없음).
  const percent = estimate != null ? overflowAwarePercent(spent, estimate) : null;
  // 하위 포함 합계(WP-2307) — 읽을 수 있는 하위가 없거나 구버전 서버면 없음(줄을 그리지 않는다).
  const rollup = issue.timeRollup;
  /** 합계 줄 값 — 없음(null)은 「—」. */
  const fmtOrDash = (m: number | null) => (m != null ? formatMinutes(m) : '—');
  const worklogs = useIssueWorklogs(projectKey, number);
  const logs = worklogs.data ?? [];
  const [dialog, setDialog] = useState<WorklogDialogState>(null);
  const [listOpen, setListOpen] = useState(false);
  // 「전체 보기」 — 기록이 셋 이상이거나, 두 줄 안에 고치거나 지울 수 있는 기록이 있을 때(고치기·지우기는 전체 보기 창에만 있다).
  const showAll = logs.length > RECENT_COUNT || logs.some((w) => w.canEdit || w.canDelete);

  return (
    <section data-testid="issue-time-section" aria-labelledby="issue-time-heading">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 id="issue-time-heading" className="text-xs font-medium text-muted-foreground">
          시간
        </h3>
        {canLog && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setDialog({ mode: 'create' })}
            data-testid="issue-time-log"
          >
            <Plus aria-hidden />
            기록
          </Button>
        )}
      </div>

      <dl className="grid grid-cols-3 gap-2">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">예상</dt>
          <dd data-testid="issue-time-estimate">
            <EstimateEditor projectKey={projectKey} number={number} estimate={estimate} canEdit={canEdit} />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">쓴</dt>
          <dd className="truncate text-sm tabular-nums" data-testid="issue-time-spent">
            {spent > 0 ? formatMinutes(spent) : '—'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">남은</dt>
          <dd className="truncate text-sm tabular-nums" data-testid="issue-time-remaining">
            {remaining != null ? formatMinutes(remaining) : '—'}
          </dd>
        </div>
      </dl>

      {rollup && (
        <p className="mt-1 text-xs text-muted-foreground tabular-nums" data-testid="issue-time-rollup">
          하위 포함 예상 {fmtOrDash(rollup.estimateMinutes)}
          {' · '}쓴 {formatMinutes(rollup.spentMinutes)}
          {' · '}남은 {fmtOrDash(rollup.remainingMinutes)}
        </p>
      )}

      {percent !== null && (
        <div className="mt-2 flex items-center gap-2">
          {/* 막대 폭은 100% 에서 멈추고, 넘으면 경고색으로 넘침을 알린다. 라벨은 실제 % 그대로.
              aria-valuenow 는 최댓값(100)을 넘지 않게 묶고(ARIA 규칙 — 넘으면 보조 기술이 값을 잘못 읽는다),
              실제 % 는 aria-valuetext 로 읽혀 100 을 넘는 값이 화면 읽기에서도 넘침으로 들리게 한다. */}
          <div
            role="progressbar"
            aria-label="쓴 시간 진행률"
            aria-valuemin={0}
            aria-valuenow={Math.min(percent, 100)}
            aria-valuemax={100}
            aria-valuetext={`${percent}%`}
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <div
              data-testid="issue-time-bar-fill"
              className={cn('h-full rounded-full', percent > 100 ? 'bg-warning' : 'bg-primary')}
              style={{ width: `${Math.min(percent, 100)}%` }}
            />
          </div>
          <span
            className={cn('text-xs tabular-nums', percent > 100 ? 'text-warning' : 'text-muted-foreground')}
            data-testid="issue-time-percent"
          >
            {percent}%
          </span>
        </div>
      )}

      {logs.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {logs.slice(0, RECENT_COUNT).map((w) => (
            <li
              key={w.id}
              className="truncate text-xs text-muted-foreground"
              data-testid={`issue-time-recent-${w.id}`}
              title={w.note ?? undefined}
            >
              <span className="text-foreground">{w.author.name}</span>
              {' · '}
              {formatDateOnlyMonthDay(w.workDate)}
              {' · '}
              <span className="tabular-nums">{formatMinutes(w.minutes)}</span>
              {w.note && ` · ${w.note}`}
            </li>
          ))}
        </ul>
      )}
      {showAll && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="mt-1 h-auto px-0 text-xs"
          onClick={() => setListOpen(true)}
        >
          전체 보기
        </Button>
      )}

      <WorklogDialog
        projectKey={projectKey}
        number={number}
        open={dialog !== null}
        onOpenChange={(o) => !o && setDialog(null)}
        worklog={dialog?.mode === 'edit' ? dialog.worklog : undefined}
        displayRemaining={remaining}
      />
      <WorklogListDialog
        projectKey={projectKey}
        number={number}
        open={listOpen}
        onOpenChange={setListOpen}
        worklogs={logs}
        onEdit={(worklog) => setDialog({ mode: 'edit', worklog })}
      />
    </section>
  );
}

/**
 * 예상 칸 — 값을 누르면 입력 칸이 되고 Enter·칸 밖으로 나가면 저장, Esc 는 취소.
 * 비우면 예상을 지운다(clearEstimate — 서버가 저장된 남은 값도 지워 막대가 사라진다). 읽을 수 없으면 칸 아래 오류, 저장 안 함.
 */
function EstimateEditor({
  projectKey,
  number,
  estimate,
  canEdit,
}: {
  projectKey: string;
  number: number;
  estimate: number | null;
  canEdit: boolean;
}) {
  const update = useUpdateIssue(projectKey, number);
  // null = 보기 상태, 문자열 = 입력 중인 값.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Enter·Escape 로 닫은 뒤 일어나는 blur 가 다시 저장하지 않게 막는다(칸을 열 때 해제).
  const doneRef = useRef(false);
  const label = estimate != null ? formatMinutes(estimate) : '—';

  if (!canEdit) return <span className="block truncate text-sm tabular-nums">{label}</span>;

  function close() {
    doneRef.current = true;
    setDraft(null);
    setError(null);
  }

  /** 입력 값을 저장한다 — 바뀌지 않았으면 요청 없이 닫는다. 실패 토스트는 useUpdateIssue 가 띄운다. */
  function commit(value: string) {
    if (value.trim() === '') {
      if (estimate != null) update.mutate({ clearEstimate: true }, { onSuccess: () => toast.success('예상 시간을 지웠습니다') });
      close();
      return;
    }
    const minutes = parseDuration(value);
    if (minutes === null) {
      setError(DURATION_FORMAT_ERROR);
      return;
    }
    if (minutes > MAX_ESTIMATE_MINUTES) {
      setError(ESTIMATE_MAX_ERROR);
      return;
    }
    if (minutes !== estimate) {
      update.mutate({ estimateMinutes: minutes }, { onSuccess: () => toast.success('예상 시간을 저장했습니다') });
    }
    close();
  }

  if (draft === null) {
    return (
      <button
        type="button"
        className="-mx-1 block max-w-full truncate rounded px-1 text-left text-sm tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
        aria-label={`예상 시간 고치기 (${estimate != null ? formatMinutes(estimate) : '없음'})`}
        disabled={update.isPending}
        onClick={() => {
          doneRef.current = false;
          setDraft(estimate != null ? formatMinutesShort(estimate) : '');
        }}
      >
        {label}
      </button>
    );
  }

  return (
    <div className="space-y-1">
      <Input
        // 누른 칸이 바로 입력을 받도록 — 사용자가 직접 연 칸이라 포커스를 옮겨도 놀라지 않는다.
        autoFocus
        aria-label="예상 시간"
        className="h-7 px-1.5 text-sm"
        placeholder="예: 8h"
        value={draft}
        aria-invalid={error !== null || undefined}
        aria-describedby={error ? 'issue-time-estimate-error' : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(draft);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
        // 칸 밖으로 나가면 저장한다 — 읽을 수 없거나 상한을 넘은 값은 오류를 칸 아래 보이고 값은 그대로 둔다(저장 안 함).
        onBlur={() => {
          if (!doneRef.current) commit(draft);
        }}
      />
      <FormError id="issue-time-estimate-error">{error}</FormError>
    </div>
  );
}
