// 무한 스크롤 목록 끝 공용 푸터 — sentinel + 로딩 표시 + 다음 페이지 실패 시 "다시 시도" (WP-182).
// 평소엔 끝에 닿으면 자동 로드, 실패하면 자동 로드를 멈추고(공용 훅이 실패 요청 무한 반복을 막는다)
// 사용자가 직접 다시 시도할 수 있게 버튼을 보인다. 이슈 보드 컬럼·설정 목록·연락처 등이 함께 쓴다.
// manualLabel 을 주면 자동 로드 대신 그 문구의 버튼을 눌러야 다음 묶음을 불러온다 — 구간을 여러 개 쌓은 목록에서
// 마지막이 아닌 구간이 스크롤로 자라 아래 구간 사이에 행이 끼어드는 것을 막는 예외(디자인 시스템 05 §A-3, WP-876).
// WP-1862: 실패 안내는 sr-only status 영역으로 알리고, 다시 시도 중에도 같은 버튼을 남겨 포커스를 지킨다.
// 사용처는 첫 페이지 실패 화면을 failedWithoutData(lib/queryFailure)로 그려야 한다 — isError 는 다음 페이지 실패에도
// true 라서, 그걸로 분기하면 이미 받은 목록이 오류 화면으로 덮이고 이 푸터의 다시 시도도 사라진다.
// WP-3370: 연결이 끊기면 다음 쪽 요청은 실패하지 않고 멈춘다(paused) — 이 푸터가 요청한 것이 멈췄을 때만 알리고,
// 다시 연결되면 TanStack 이 알아서 이어 받는다.
import type { FetchNextPageOptions, InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useCallback, useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { type LoadMoreQuery, useLoadMoreSentinel } from '@/hooks/useLoadMoreSentinel';
import { cn } from '@/lib/utils';

// 다음 묶음을 불러오는 동안의 문구 — 자동 로드·수동 버튼·다시 시도 버튼이 같은 문구를 쓴다.
const LOADING_LABEL = '불러오는 중…';
// 다음 쪽 요청이 연결 끊김으로 멈췄을 때의 문구(WP-3370).
const PAUSED_LABEL = '연결이 끊겨 더 불러오지 못했습니다';

// 직접 만든 어댑터(메일 이전 메일·캘린더 일정 등)는 다시 시도 요청이 도는 동안 isFetchingNextPage 를 true 로,
// 끝날 때까지 isFetchNextPageError 를 유지해야 한다 — 푸터는 그 값으로 같은 버튼을 남기고 겹친 요청을 막는다(WP-1862).
type LoadMoreFooterQuery = LoadMoreQuery &
  Pick<UseInfiniteQueryResult<InfiniteData<unknown>, Error>, 'isFetchingNextPage'> & {
    // 직접 만든 어댑터는 주지 않아도 된다 — 그러면 멈춤을 알리지 않는다(WP-3370).
    isPaused?: boolean;
  };

export function LoadMoreFooter({
  query,
  root = null,
  enabled = true,
  errorLabel = '불러오지 못했습니다 — 다시 시도',
  manualLabel,
  manualHint,
  className,
  'data-testid': testId,
}: {
  query: LoadMoreFooterQuery;
  // sentinel 을 감싼 스크롤 컨테이너 — 목록이 자체 스크롤하면 반드시 넘긴다(useLoadMoreSentinel 참조).
  root?: Element | null;
  // false 면 자동 로드 observer 를 끈다(useLoadMoreSentinel enabled 참조).
  enabled?: boolean;
  // 다음 페이지 실패 시 다시 시도 버튼 문구 — 일부만 실패해 받은 목록은 남는 경우(캘린더 일정 목록, WP-136) 사실에 맞게 바꾼다.
  errorLabel?: string;
  // 주면 수동 모드 — sentinel 을 끄고 대기 중엔 이 문구의 버튼을 보인다.
  manualLabel?: string;
  // 수동 버튼 문구 뒤에 흐리게 붙는 보조 정보(예: 「전체 120건 중 50건 표시」, WP-1231).
  manualHint?: string;
  className?: string;
  'data-testid'?: string;
}) {
  const manual = manualLabel != null;
  const hintId = useId();
  // WP-3370: 백그라운드 재조회가 멈춰도 isPaused 는 똑같이 true 라, 이 푸터가 다음 쪽을 요청했는지 따로 기억한다.
  const [requested, setRequested] = useState(false);
  const { fetchNextPage } = query;
  // 센티널 effect 의 의존성이라 참조를 안정시킨다.
  const requestNextPage = useCallback(
    (options?: FetchNextPageOptions) => {
      setRequested(true);
      return fetchNextPage(options);
    },
    [fetchNextPage],
  );
  // 요청이 끝나면(도는 중·멈춤 → 둘 다 아님) 잊는다 — 뒤에 멈춘 재조회가 옛 요청 때문에 알려지지 않게.
  // effect 대신 렌더 중 보정.
  const busy = query.isFetching || query.isPaused === true;
  const [wasBusy, setWasBusy] = useState(busy);
  if (wasBusy !== busy) {
    setWasBusy(busy);
    if (!busy) setRequested(false);
  }
  // 실패 뒤 다시 시도하다 멈춘 것은 실패 버튼이 그대로 말한다.
  // 멈춘 채 검색어 등이 바뀌어 첫 쪽부터 기다리는 목록(다음 쪽 없음)에는 말하지 않는다.
  const paused = requested && query.hasNextPage && query.isPaused === true && !query.isFetchNextPageError;
  // 펼치지(...query) 않고 필요한 값만 넘긴다 — 펼치면 TanStack 이 모든 속성을 읽은 것으로 보아 쓰는 화면이 불필요하게 다시 그려진다.
  const ref = useLoadMoreSentinel(
    {
      hasNextPage: query.hasNextPage,
      isFetching: query.isFetching,
      isFetchNextPageError: query.isFetchNextPageError,
      fetchNextPage: requestNextPage,
    },
    root,
    enabled && !manual,
  );
  const retrying = query.isFetchingNextPage;
  // 다음 쪽을 기다리는 동안 보일 문구 — 기다리지 않으면 null. 수동 버튼과 자동 목록 끝이 함께 쓴다.
  const waitingLabel = paused ? PAUSED_LABEL : query.isFetchingNextPage ? LOADING_LABEL : null;

  // 다음 페이지 실패 → 다시 시도. 오류를 먼저 본다 — 수동 모드도 실패하면 같은 다시 시도로 바뀐다.
  // WP-1862: 다시 시도 중에도 같은 버튼을 남겨(TanStack v5 는 재시도 중에도 isError 가 유지돼 두 플래그가 함께 true)
  // 눌렀던 키보드 포커스가 body 로 떨어지지 않게 하고, 그동안은 aria-disabled + 문구만 바꿔 요청이 겹치지 않게 한다.
  // 목록 전체 백그라운드 재조회 중에는 두 플래그가 모두 false 라 실패 줄이 잠깐 사라진다(v5 의미, 기존 동작).
  let body: ReactNode = null;
  if (query.isFetchNextPageError) {
    body = (
      <button
        type="button"
        // 다시 시도 중에는 오류처럼 보이지 않게 일반 로딩 문구 색으로 바꾼다(빨강·밑줄은 실패 상태에서만).
        className={retrying ? 'text-muted-foreground' : 'text-destructive underline'}
        aria-disabled={retrying}
        onClick={() => {
          if (!retrying) void requestNextPage();
        }}
      >
        {retrying ? LOADING_LABEL : errorLabel}
      </button>
    );
  } else if (manual) {
    // 수동 모드 — 불러오는 동안에도 같은 버튼을 남겨(문구만 바꿈) 눌렀던 키보드 초점이 body 로 떨어지지 않게 한다.
    // 백그라운드 재조회(무효화) 중에 눌러도 그 재조회를 취소하지 않는다(sentinel 과 같은 cancelRefetch: false).
    body = (
      // 행 폭 테두리 버튼 + 아이콘 + 표시 중인 수(WP-1231) — 흐린 작은 글자만으로는 구간에 이슈가 더 있다는 것을 놓치기 쉬웠다.
      <Button
        variant="outline"
        size="sm"
        className="w-full gap-1.5 text-xs font-medium text-foreground/80"
        // 멈춘 동안에도(WP-3370) 같은 버튼을 남겨 문구만 바꾼다 — 누른 초점을 지킨다.
        aria-disabled={waitingLabel !== null}
        // 접근 이름은 문구만 — 바뀌는 수(보조 정보)는 설명으로 읽혀 이름이 페이지마다 바뀌지 않게 한다.
        aria-label={waitingLabel ? undefined : manualLabel}
        aria-describedby={!waitingLabel && manualHint ? hintId : undefined}
        onClick={() => {
          if (!waitingLabel) void requestNextPage({ cancelRefetch: false });
        }}
      >
        {waitingLabel ?? (
          <>
            <ChevronDown aria-hidden="true" className="size-3.5" />
            {manualLabel}
            {manualHint && <span id={hintId} className="font-normal text-muted-foreground">· {manualHint}</span>}
          </>
        )}
      </Button>
    );
  } else {
    body = waitingLabel;
  }

  return (
    <>
      {/* WP-1862: 실패 안내를 알리는 polite live region — 처음부터 붙어 있어야 내용 변화가 읽히므로 다음 페이지가 없을 때도
          빈 채로 둔다(실패와 함께 hasNextPage 가 켜지는 어댑터 — 캘린더 일정 목록). 재시도 중엔 비워 다시 실패하면 다시 읽힌다.
          fixed top-0 left-0 으로 스크롤 범위에서 뺀다 — sr-only(absolute)만이면 칸 안 정적 위치에 놓인 채 담는 블록(앱 셸 main)의
          숨은 스크롤 범위를 늘린다. relative 감싸개는 flex·grid 부모에 빈 항목을 더해 gap 이 생길 수 있어 쓰지 않는다. */}
      <span role="status" className="sr-only fixed top-0 left-0">
        {query.isFetchNextPageError && !retrying ? errorLabel : paused ? PAUSED_LABEL : ''}
      </span>
      {query.hasNextPage && (
        <div ref={ref} data-testid={testId} className={cn('py-3 text-center text-xs text-muted-foreground', className)}>
          {body}
        </div>
      )}
    </>
  );
}
