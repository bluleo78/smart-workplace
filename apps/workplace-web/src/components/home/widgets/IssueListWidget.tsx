import axios from 'axios';
import { ClipboardList } from 'lucide-react';
import { Link } from 'react-router-dom';

import { EmptyState } from '@/components/layout/EmptyState';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useMyIssues } from '@/hooks/queries/useHomeQueries';
import { useWidgetSavedView } from '@/hooks/queries/useWidgetSavedView';
import { extractApiError } from '@/lib/api-error';
import { issueClosedTitleClass } from '@/lib/issueClosedTitle';
import { countOverdue } from '@/lib/issueOverdue';
// 이슈 상태 전용 배지 — 범용 StatusBadge(type 기반)가 아니라 IssueStatus 를 직접 받는다.
import { IssueStatusBadge } from '@/pages/projects/components/IssueStatusBadge';
import type { IssueSearchResponse } from '@/types/issue';

import { useWidgetLoadError, type WidgetLoadError } from './useWidgetLoadError';
import { WidgetError } from './WidgetError';
import { WidgetFrame } from './WidgetFrame';

/** params(assignee/status/priority/due 등)로 프로젝트 횡단 이슈 목록. */
export default function IssueListWidget({
  params,
  previewData,
}: {
  params?: Record<string, unknown>
  previewData?: IssueSearchResponse
}) {
  // 저장한 뷰 모드(WP-2319) — params.savedViewId 가 양의 정수면 그 뷰의 결과를 보인다. 아니면 기존 params 필터(내 이슈).
  const saved = useWidgetSavedView(params, !previewData);
  const viewMode = saved.viewMode;
  const issues = useMyIssues(
    params ?? { assignee: 'me' },
    { enabled: !previewData && !viewMode },
  );
  const { data: queryData, isLoading, error } = issues;
  // #841: 400 은 AI 가 준 필터 값(없는 라벨명·username 등)을 서버가 해석하지 못한 것 — 재시도로 풀리지 않으므로
  // 서버 사유(사용 가능 목록 포함)를 그대로 보여준다. 그 외 실패는 기본 문구 유지.
  const errorMessage =
    !viewMode && axios.isAxiosError(error) && error.response?.status === 400
      ? extractApiError(error, '불러오지 못했습니다')
      : undefined;
  // 두 모드를 한 렌더 분기로 합친다 — 모드별로 어느 조회의 상태를 볼지만 다르다.
  // 내 이슈 모드의 실패·끊김 — 뷰 모드의 판정은 useWidgetSavedView 가 한다.
  const myIssuesError = useWidgetLoadError(previewData || viewMode ? [] : [issues], params);
  const savedViewError: WidgetLoadError | null =
    !previewData && viewMode && (saved.interrupted || saved.status === 'error')
      ? { interrupted: saved.interrupted, paused: saved.paused, onRetry: saved.retry, retrying: saved.retrying }
      : null;
  const loadError = viewMode ? savedViewError : myIssuesError;
  const loading = viewMode ? saved.status === 'loading' : isLoading;
  const data = previewData ?? (viewMode ? (saved.items ? { items: saved.items, hasMore: saved.hasMore } : undefined) : queryData);
  return (
    <WidgetFrame title="이슈">
      {/* 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881). */}
      {loadError ? (
        // fetch 실패·끊김 — '배정된 이슈가 없습니다' 거짓 빈 상태 대신 안내+재시도 표시(#205).
        <WidgetError
          {...loadError}
          message={errorMessage}
          // 400 은 설정한 필터 값이 틀린 것 — 다시 시도로 풀리지 않으니 설정에서 바꾸라고 안내한다(WP-3126).
          hint={errorMessage ? '홈 위의 「편집」을 누른 뒤 위젯 머리의 톱니바퀴(설정)에서 값을 바꿔 주세요' : undefined}
          testId="issuelist-error"
        />
      ) : !previewData && loading ? (
        <Skeleton className="h-24 w-full" />
      ) : viewMode && !previewData && saved.status === 'missing' ? (
        // 뷰가 지워졌거나 더 이상 공유되지 않음 — SavedViewOpenPage 와 같은 문구로 안내하고 설정으로 이끈다.
        <EmptyState
          icon={ClipboardList}
          title="뷰를 찾을 수 없음"
          description="설정에서 다른 뷰를 고르세요"
          testId="issuelist-view-missing"
          variant="widget"
        />
      ) : data && data.items.length > 0 ? (
        <>
          {(() => {
            const overdue = countOverdue(data.items);
            return (
              <p className="mb-2 text-xs text-muted-foreground" data-testid="issuelist-summary">
                {/* 뷰 모드는 첫 쪽만 받으므로 더 있으면 「N건+」(모바일 타일 배지의 「N+」와 같은 기준). */}
                총 {data.items.length}건{viewMode && saved.hasMore ? '+' : ''}
                {overdue > 0 ? ` · 마감 초과 ${overdue}건` : ''}
              </p>
            );
          })()}
          <ul className="divide-y" data-testid="issuelist-items">
            {data.items.map((it) => (
              <li key={`${it.projectKey}-${it.number}`} className="py-2">
                <Link
                  to={`/projects/${it.projectKey}/issues/${it.number}`}
                  // group — 끝난 이슈의 흐린 제목이 행에 올리면 또렷해지게 한다(WP-2101).
                  className="group flex items-center justify-between gap-2 hover:text-ai-accent"
                >
                  {/* 말줄임(truncate)으로 잘린 「키 제목」을 호버 title 로 전부 읽게 한다(WP-2752). */}
                  <span className="truncate text-sm" title={`${it.projectKey}-${it.number} ${it.title}`}>
                    <span className="text-muted-foreground">
                      {it.projectKey}-{it.number}
                    </span>{' '}
                    {/* 끝난 제목의 group-hover:text-foreground 가 Link 의 hover:text-ai-accent 를 덮지 않게, 호버 색을 열린 행과 맞춘다. */}
                    <span className={issueClosedTitleClass(it.status, 'group-hover:text-ai-accent')} data-testid="issuelist-title">{it.title}</span>
                  </span>
                  <IssueStatusBadge status={it.status} name={it.statusName} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        // 빈 상태 — 아이콘+제목+설명+CTA로 사용자에게 맥락과 다음 행동을 안내한다. 뷰 모드는 뷰 조건에 맞는 이슈가 없다는 뜻이다.
        <EmptyState
          icon={ClipboardList}
          title={viewMode ? '조건에 맞는 이슈가 없습니다' : '배정된 이슈가 없습니다'}
          description={viewMode ? '저장한 뷰의 조건에 맞는 이슈가 여기에 표시됩니다.' : '나에게 할당된 이슈가 여기에 표시됩니다.'}
          action={
            <Button variant="outline" size="sm" asChild className="mt-1">
              <Link to="/projects">프로젝트로 이동</Link>
            </Button>
          }
          testId="issuelist-empty"
          variant="widget"
        />
      )}
    </WidgetFrame>
  );
}
