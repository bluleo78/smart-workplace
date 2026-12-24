// 메모리 변경 기록의 무한 스크롤 본문 — 개인 「AI가 정리한 기록」(WP-385)과 공용 「기록 보기」(WP-386)가 같은 모양·같은 상태 안내를 쓴다.
// 첫 묶음을 받는 중이면 항목 모양의 스켈레톤(디자인 시스템 06 §A), 첫 묶음이 실패하면 이유 문구 + 「다시 시도」(처음부터) —
// 다시 시도하는 동안에도 스켈레톤으로 바꾸지 않고 안내·초점을 그대로 둔다(WP-1820, lib/queryFailure),
// 다음 묶음이 실패하면 받은 목록은 그대로 두고 그 아래에 같은 공용 안내(그 묶음만 다시 받기)를 보인다 — 다시 받는 동안에도
// 안내·초점을 두고 단추를 잠근다(WP-1820 리뷰 후속). 토스트는 띄우지 않는다(자리에서 알린다).
// 연결이 끊겨 다음 묶음 요청이 멈추면 다 본 목록처럼 보이지 않게 알린다(WP-3401, 판정은 useNextPageRequest).
import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query';
import { type ReactNode, useRef } from 'react';

import { MemoryChangeLog } from '@/components/ai/MemoryChangeLog';
import type { MemoryChangeLogEntry } from '@/components/ai/memoryChangeLogEntry';
import { LoadErrorState } from '@/components/LoadErrorState';
import { LiveStatus } from '@/components/ui/live-status';
import { Skeleton } from '@/components/ui/skeleton';
import { FOCUSABLE } from '@/hooks/useDialogFocusRestore';
import { type LoadMoreQuery, useLoadMoreSentinel } from '@/hooks/useLoadMoreSentinel';
import { LIST_PAUSED_LABEL, NEXT_PAGE_PAUSED_LABEL, useNextPageRequest } from '@/hooks/useNextPageRequest';
import { failedWithoutData, pausedWithoutData, useInterruptedWithoutData } from '@/lib/queryFailure';

/** 본문이 읽는 무한 쿼리 상태 — 두 기록 쿼리(개인·공용)가 모두 만족한다. */
type ChangeLogQuery = LoadMoreQuery &
  Pick<
    UseInfiniteQueryResult<InfiniteData<unknown>, Error>,
    'data' | 'isError' | 'isPending' | 'isPaused' | 'fetchStatus' | 'isFetching' | 'isFetchingNextPage' | 'errorUpdateCount' | 'isPlaceholderData'
  > & { refetch: () => unknown };

export function InfiniteChangeLogBody({
  query,
  entries,
  onUndo,
  isUndoing,
  scrollRoot,
  testIdPrefix,
  empty,
}: {
  query: ChangeLogQuery;
  entries: readonly MemoryChangeLogEntry[];
  onUndo: (entry: MemoryChangeLogEntry) => Promise<unknown>;
  isUndoing: (id: number) => boolean;
  /** 인피니트 스크롤 sentinel 의 root — 대화상자·시트의 스크롤 영역(뷰포트로 두면 끝에 닿아야 로드된다, useLoadMoreSentinel 참고). */
  scrollRoot: Element | null;
  /** data-testid 접두사 — `-log`·`-sentinel`·`-loading`·`-error` 를 붙인다. */
  testIdPrefix: string;
  /** 다 받았는데 기록이 없을 때 목록 대신 보일 안내(생략하면 빈 목록 그대로). */
  empty?: ReactNode;
}) {
  const { paused, requestNextPage } = useNextPageRequest(query);
  // 펼치지 않고 필요한 값만 넘긴다(LoadMoreFooter 와 같은 까닭).
  const sentinel = useLoadMoreSentinel(
    {
      hasNextPage: query.hasNextPage,
      isFetching: query.isFetching,
      isFetchNextPageError: query.isFetchNextPageError,
      fetchNextPage: requestNextPage,
    },
    scrollRoot,
  );
  // 첫 묶음 실패 판정 — 다시 부르는 중(pending)에도 참이라 안내가 사라지지 않는다.
  const firstFailed = failedWithoutData(query);
  // 첫 묶음 요청이 연결 끊김으로 멈춤 — 실패 뒤 다시 시도든 첫 진입이든 같은 안내로 알린다(WP-3401).
  const firstPaused = pausedWithoutData(query);
  // 끊겨 멈춘 뒤 다시 받는 중에도 참 — 그동안 끊김 안내·단추·초점을 남긴다(WP-3473). 실패로 끝나면 실패 안내가 이어받는다.
  const interrupted = useInterruptedWithoutData(query, testIdPrefix);
  const showEmpty = empty != null && query.data != null && entries.length === 0;
  // 다음 묶음 다시 시도를 누른 때 받아 둔 기록 수 — 성공하면 그 자리(새로 이어 붙은 첫 기록)로 초점을 보낸다.
  const loadedAtRetry = useRef(0);
  /**
   * 새로 이어 붙은 첫 기록의 첫 조작 요소(출처 링크·되돌리기), 없으면 그 기록 자체(li, tabIndex -1).
   * 새 기록이 없으면(0건) 받아 둔 마지막 기록으로 — 목록 맨 위로 튀거나 초점이 body 로 빠지지 않게(WP-1820 반려 수정).
   */
  const firstNewEntryControl = () => {
    const items = sentinel.current?.previousElementSibling?.querySelectorAll<HTMLElement>('[data-testid="memory-log-item"]');
    const item = items?.[loadedAtRetry.current] ?? items?.[loadedAtRetry.current - 1];
    return item?.querySelector<HTMLElement>(FOCUSABLE) ?? item ?? null;
  };
  return (
    <>
      {/* 연결 끊김 안내를 읽기 도구에 알린다(WP-3401). 맨 앞에 둔다 — 기록 목록과 sentinel 은 이웃해야 한다(firstNewEntryControl). */}
      <LiveStatus>
        {/* 다음 묶음 실패 안내(alert)가 떠 있으면 그 제목이 읽히므로 비운다 — 두 번 읽히지 않게(WP-3401) */}
        {paused && !query.isFetchNextPageError ? NEXT_PAGE_PAUSED_LABEL : ''}
      </LiveStatus>
      {showEmpty ? (
        empty
      ) : (
        <MemoryChangeLog entries={entries} onUndo={onUndo} isUndoing={isUndoing} testId={`${testIdPrefix}-log`} />
      )}
      <div ref={sentinel} data-testid={`${testIdPrefix}-sentinel`} aria-hidden className="h-px" />
      {/* 첫 묶음 실패·끊김이 먼저 — 실패나 끊김 뒤 다시 받는 중이면 스켈레톤 대신 안내를 남긴다. 첫 진입 로딩은 실패 전이라 스켈레톤을 본다 */}
      {!firstFailed && !interrupted && !query.data && (query.isPending || query.isFetching) && <ChangeLogSkeleton testId={`${testIdPrefix}-loading`} />}
      {/* 다음 묶음 실패 뒤 다시 받는 중에는 아래 안내가 잠긴 단추로 진행을 알린다 — 「불러오는 중…」을 겹쳐 보이지 않는다 */}
      {/* 연결이 끊겨 멈췄으면 같은 자리에서 끊김을 알린다(WP-3401) */}
      {(paused || query.isFetchingNextPage) && !query.isFetchNextPageError && (
        <p className="py-2 text-center text-xs text-muted-foreground">{paused ? NEXT_PAGE_PAUSED_LABEL : '불러오는 중…'}</p>
      )}
      {/* 터치 기기(바텀시트)에서는 다음 묶음 안내와 같게 다시 시도를 44px 로 둔다 */}
      {(firstFailed || interrupted) && (
        <LoadErrorState
          variant="inline"
          title={interrupted ? LIST_PAUSED_LABEL : '기록을 불러오지 못했습니다'}
          queries={[query]}
          paused={firstPaused}
          muted={interrupted}
          retryClassName="pointer-coarse:h-11"
          testId={`${testIdPrefix}-error`}
        />
      )}
      {/* 다음 묶음 실패 — 받은 목록은 두고 그 묶음만 다시 받는다(onRetry). 다시 받는 동안 단추를 잠근다(retrying).
          다시 받기가 끊겨 멈추면 제목이 흐린 글자로 끊김을 말하고, 같은 단추는 남되 누름을 무시한다(paused, WP-3401). */}
      {query.isFetchNextPageError && (
        <LoadErrorState
          variant="inline"
          title={paused ? NEXT_PAGE_PAUSED_LABEL : '다음 기록을 불러오지 못했습니다'}
          onRetry={() => {
            loadedAtRetry.current = entries.length;
            void requestNextPage({ cancelRefetch: false });
          }}
          retrying={query.isFetchingNextPage}
          paused={paused}
          retryClassName="pointer-coarse:h-11"
          focusAfterRetry={firstNewEntryControl}
          testId={`${testIdPrefix}-error`}
        />
      )}
    </>
  );
}

/** 첫 묶음을 받는 동안의 자리 표시 — 기록 항목(아이콘 + 두 줄)과 같은 모양으로 3줄. 스크린리더에는 "불러오는 중" 한 번만 읽힌다. */
function ChangeLogSkeleton({ testId }: { testId: string }) {
  return (
    <div data-testid={testId} role="status" aria-label="기록을 불러오는 중" className="space-y-1">
      <Skeleton className="h-4 w-12" />
      <ul aria-hidden className="divide-y rounded-md border">
        {[0, 1, 2].map((i) => (
          <li key={i} className="flex items-start gap-3 px-3 py-2.5">
            <Skeleton className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-4 w-full" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
