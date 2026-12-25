import { Activity } from 'lucide-react';
import { Link } from 'react-router-dom';

import { EmptyState } from '@/components/layout/EmptyState';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useActivity } from '@/hooks/queries/useHomeQueries';
import { historyEventPhrase } from '@/pages/projects/components/issueHistoryLabels';
import type { ActivityPage } from '@/types/home';

import { useWidgetLoadError } from './useWidgetLoadError';
import { WidgetError } from './WidgetError';
import { WidgetFrame } from './WidgetFrame';

/** 최근 활동. params.actorKind='AGENT' 면 AI 가 한 일만. */
export default function ActivityWidget({
  params,
  previewData,
}: {
  params?: Record<string, unknown>;
  previewData?: ActivityPage;
}) {
  const actorKind = params?.actorKind as string | undefined;
  const query = useActivity(actorKind, { enabled: !previewData });
  const { data: queryData, isLoading } = query;
  const data = previewData ?? queryData;
  const loadError = useWidgetLoadError(previewData ? [] : [query], params);
  return (
    <WidgetFrame title={actorKind === 'AGENT' ? 'AI 활동' : '최근 활동'}>
      {/* fetch 실패·끊김 — 거짓 '빈 상태' 대신 에러+재시도 표시(#205). 로딩보다 먼저 봐 다시 부르는 동안에도 남긴다(WP-881). */}
      {loadError ? (
        <WidgetError {...loadError} testId="activity-error" />
      ) : !previewData && isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : data && data.items.length > 0 ? (
        <ul className="space-y-2" data-testid="activity-items">
          {data.items.map((a) => (
            // 이름·문구는 낱말 중간에서 꺾지 않고, 제목 자리가 128px 보다 좁으면 제목을 다음 줄로 내려 자른다(WP-3530).
            <li key={a.id} className="flex flex-wrap items-center gap-x-2 text-sm">
              {/* AI 배지와 이름은 한 묶음 — 긴 이름에서 배지만 윗줄에 홀로 남지 않게 한다. */}
              <span className="flex min-w-0 max-w-full items-center gap-2">
                {a.actorKind === 'AGENT' && (
                  <Badge className="bg-ai-accent text-ai-accent-foreground">AI</Badge>
                )}
                <span
                  className="min-w-0 truncate text-muted-foreground"
                  data-testid="activity-actor"
                  // 위젯보다 긴 이름은 잘리므로 호버로 읽게 한다.
                  title={a.actorName}
                >
                  {a.actorName}
                </span>
              </span>
              {/* eventType → 한국어 문구. 프로젝트 개요 「최근 활동」과 같은 규칙(historyEventPhrase)이라 모르는 종류는 「수정」(WP-1593). */}
              <span className="whitespace-nowrap text-xs text-muted-foreground" data-testid="activity-phrase">
                {historyEventPhrase(a.eventType)}
              </span>
              {/* 줄바꿈 판정에는 제목 폭을 최대 128px 로만 셈한다(감싼 요소의 상한) — 짧은 제목은 남는 자리에 들어가면 내리지 않는다. */}
              <span className="min-w-0 grow">
                <span className="block min-w-full max-w-32">
                  {/* 링크는 글자 폭까지만 — 제목 오른쪽 빈 곳은 눌리지 않는다. 긴 제목은 행 끝에서 줄임표로 자른다. */}
                  <Link
                    to={`/projects/${a.projectKey}/issues/${a.issueNumber}`}
                    className="inline-block max-w-full truncate align-bottom hover:text-ai-accent"
                    // 잘린 이슈 제목을 호버로 읽게 한다(WP-2754).
                    title={a.issueTitle}
                  >
                    {a.issueTitle}
                  </Link>
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        // 빈 상태 — 아이콘+제목+설명 구조로 맥락 제공(DS §2.5). IssueListWidget 빈 상태와 시각 정합.
        // 명확한 단일 액션이 없어 CTA 는 생략(3요소).
        <EmptyState
          icon={Activity}
          title="최근 활동이 없습니다"
          description="이슈가 생성·변경되면 여기에 표시됩니다."
          testId="activity-empty"
          variant="widget"
        />
      )}
    </WidgetFrame>
  );
}
