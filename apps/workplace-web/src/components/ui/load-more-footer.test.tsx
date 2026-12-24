// LoadMoreFooter 접근성 — 다음 페이지 실패 알림과 다시 시도 중 포커스 유지 (WP-1862).
// 왜: 실패 줄이 live region 없이 그려져 스크린 리더가 목록이 끝난 줄 알았고, 다시 시도를 누르면 버튼이
// 언마운트돼 키보드 포커스가 body 로 떨어졌다. jsdom 이 요소 동일성·activeElement 를 그대로 재므로 vitest 로 지킨다.
import { onlineManager, QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { LoadMoreFooter } from '@/components/ui/load-more-footer';
import { controlIntersection } from '@/test/kits/layout';
import { controlOnline } from '@/test/offline';

const ERROR_LABEL = '불러오지 못했습니다 — 다시 시도';

// 가짜 query — 상태 조합만 바꿔 rerender 한다. fetchNextPage 는 호출 횟수만 본다.
function makeQuery(
  fetchNextPage: () => unknown,
  state: { isFetchNextPageError?: boolean; isFetchingNextPage?: boolean; isNextPagePaused?: boolean } = {},
) {
  const isFetchingNextPage = state.isFetchingNextPage ?? false;
  return {
    hasNextPage: true,
    isFetching: isFetchingNextPage,
    isFetchNextPageError: state.isFetchNextPageError ?? false,
    isFetchingNextPage,
    isNextPagePaused: state.isNextPagePaused,
    fetchNextPage,
  };
}

describe('LoadMoreFooter 접근성', () => {
  it('다음 페이지 실패를 status 영역으로 알리고, 자동 로드 중에는 비워 둔다', () => {
    const fetchNextPage = vi.fn();
    // 실패 전부터 빈 live region 이 붙어 있다가 같은 요소에 문구가 채워져야 스크린 리더가 읽는다.
    const { rerender } = render(<LoadMoreFooter enabled={false} query={makeQuery(fetchNextPage)} />);
    const live = screen.getByRole('status');
    expect(live).toBeEmptyDOMElement();
    rerender(<LoadMoreFooter enabled={false} query={makeQuery(fetchNextPage, { isFetchNextPageError: true })} />);
    expect(screen.getByRole('status')).toBe(live);
    expect(live).toHaveTextContent(ERROR_LABEL);

    // 자동 로드 중(실패 아님) — 화면엔 보이되 스크린 리더에는 알리지 않는다
    rerender(<LoadMoreFooter enabled={false} query={makeQuery(fetchNextPage, { isFetchingNextPage: true })} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();

    // 수동 모드도 실패하면 같은 문구
    rerender(
      <LoadMoreFooter
        enabled={false}
        manualLabel="더 보기"
        query={makeQuery(fetchNextPage, { isFetchNextPageError: true })}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(ERROR_LABEL);
  });

  it('다음 페이지가 없을 때도 빈 live region 을 두어, 실패와 함께 푸터가 나타나도 같은 요소로 알린다', () => {
    const fetchNextPage = vi.fn();
    // 캘린더 일정 목록처럼 실패한 순간에 hasNextPage 가 켜지는 어댑터 — 이미 채워진 채 새로 붙는 live region 은 읽히지 않는다.
    const { rerender } = render(
      <LoadMoreFooter enabled={false} query={{ ...makeQuery(fetchNextPage), hasNextPage: false }} />,
    );
    const live = screen.getByRole('status');
    expect(live).toBeEmptyDOMElement();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<LoadMoreFooter enabled={false} query={makeQuery(fetchNextPage, { isFetchNextPageError: true })} />);
    expect(screen.getByRole('status')).toBe(live);
    expect(live).toHaveTextContent(ERROR_LABEL);
  });

  it('다시 시도를 누르면 불러오는 동안·다시 실패한 뒤에도 같은 버튼에 포커스가 남는다', async () => {
    const user = userEvent.setup();
    const fetchNextPage = vi.fn();
    const { rerender } = render(
      <LoadMoreFooter enabled={false} query={makeQuery(fetchNextPage, { isFetchNextPageError: true })} />,
    );
    const button = screen.getByRole('button', { name: ERROR_LABEL });
    await user.click(button);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    // v5 는 다시 시도 중에도 isError 가 유지돼 실패·불러오는 중이 함께 true
    rerender(
      <LoadMoreFooter
        enabled={false}
        query={makeQuery(fetchNextPage, { isFetchNextPageError: true, isFetchingNextPage: true })}
      />,
    );
    const loading = screen.getByRole('button', { name: '불러오는 중…' });
    expect(loading).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    // 다시 실패
    rerender(
      <LoadMoreFooter
        enabled={false}
        query={makeQuery(fetchNextPage, { isFetchNextPageError: true, isFetchingNextPage: false })}
      />,
    );
    expect(screen.getByRole('button', { name: ERROR_LABEL })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('status')).toHaveTextContent(ERROR_LABEL);
  });

  it('다시 시도 중 버튼을 다시 눌러도 요청을 겹치지 않는다', async () => {
    const user = userEvent.setup();
    const fetchNextPage = vi.fn();
    render(
      <LoadMoreFooter
        enabled={false}
        query={makeQuery(fetchNextPage, { isFetchNextPageError: true, isFetchingNextPage: true })}
      />,
    );
    await user.click(screen.getByRole('button', { name: '불러오는 중…' }));
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  it('다시 시도가 끊겨 멈춘 동안 버튼을 눌러도 다음 쪽을 부르지 않는다(WP-3401)', async () => {
    const user = userEvent.setup();
    const fetchNextPage = vi.fn();
    render(
      <LoadMoreFooter enabled={false} query={makeQuery(fetchNextPage, { isFetchNextPageError: true, isNextPagePaused: true })} />,
    );
    await user.click(screen.getByRole('button', { name: '연결이 끊겨 더 불러오지 못했습니다' }));
    expect(fetchNextPage).not.toHaveBeenCalled();
  });

  // 마우스 화면의 모양은 그대로 두고 터치 기기에서만 누를 자리를 44px 로 — jsdom 은 미디어 질의를 재지 않아 클래스로 본다.
  it('다시 시도 버튼은 터치 기기에서 최소 높이 44px 를 갖는다(WP-3401)', () => {
    const { rerender } = render(<LoadMoreFooter enabled={false} query={makeQuery(vi.fn(), { isFetchNextPageError: true })} />);
    expect(screen.getByRole('button', { name: ERROR_LABEL })).toHaveClass('pointer-coarse:min-h-11');
    rerender(
      <LoadMoreFooter enabled={false} query={makeQuery(vi.fn(), { isFetchNextPageError: true, isFetchingNextPage: true })} />,
    );
    expect(screen.getByRole('button', { name: '불러오는 중…' })).toHaveClass('pointer-coarse:min-h-11');
  });
});

const PAUSED_LABEL = '연결이 끊겨 더 불러오지 못했습니다';

// 실제 useInfiniteQuery 로 푸터를 그리는 하네스 — 오프라인에서 요청이 멈추는(paused) 동작은 가짜 query 로 흉내 내지 않는다.
// 총 3쪽이고, onPage 는 요청마다 불려 시도 도중의 끊김·실패를 만든다.
function renderPaged({
  manualLabel,
  retry = false,
  onPage,
}: {
  manualLabel?: string;
  retry?: number | false;
  onPage?: (page: number) => void;
} = {}) {
  const queryFn = vi.fn(async ({ pageParam }: { pageParam: number }) => {
    // 실제 네트워크처럼 응답에 시간이 걸리게 한다 — 즉시 끝나면 「받는 중」 상태가 화면에 한 번도 그려지지 않는다.
    await new Promise((resolve) => setTimeout(resolve, 10));
    onPage?.(pageParam);
    return pageParam;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } });
  let refetch: () => unknown = () => {};
  function List() {
    const query = useInfiniteQuery({
      queryKey: ['paged'],
      queryFn,
      initialPageParam: 1,
      getNextPageParam: (last) => (last < 3 ? last + 1 : undefined),
    });
    refetch = query.refetch;
    return (
      <>
        {query.data?.pages.map((page) => <p key={page}>{page}쪽 내용</p>)}
        <LoadMoreFooter query={query} manualLabel={manualLabel} />
      </>
    );
  }
  render(
    <QueryClientProvider client={client}>
      <List />
    </QueryClientProvider>,
  );
  // 특정 쪽을 요청한 횟수
  const requests = (page: number) => queryFn.mock.calls.filter(([ctx]) => ctx.pageParam === page).length;
  // 재조회는 멈추면 끝나지 않으므로 기다리지 않는다.
  const startRefetch = () =>
    act(async () => {
      void refetch();
    });
  return { requests, startRefetch };
}

describe('LoadMoreFooter 연결 끊김', () => {
  const { goOffline, goOnline } = controlOnline();

  it('연결이 끊긴 채 목록 끝에 닿으면 화면과 status 로 알리고, 다시 연결되면 이어 받는다(WP-3370)', async () => {
    const io = controlIntersection();
    const { requests } = renderPaged();
    await screen.findByText('1쪽 내용');

    goOffline();
    io.set(() => true);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(PAUSED_LABEL));
    // 화면에 보이는 글과 status 영역 두 곳
    expect(screen.getAllByText(PAUSED_LABEL)).toHaveLength(2);
    expect(screen.queryByRole('button')).toBeNull();

    goOnline();
    await screen.findByText('2쪽 내용');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(requests(2)).toBe(1);
  });

  it('끝에 닿지 않은 목록의 재조회가 멈춘 것은 알리지 않는다(WP-3370)', async () => {
    controlIntersection();
    const { startRefetch } = renderPaged();
    await screen.findByText('1쪽 내용');

    goOffline();
    await startRefetch();
    // TanStack 의 상태 알림(setTimeout 0)이 화면에 반영될 때까지 기다린다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByText(PAUSED_LABEL)).toBeNull();
  });

  it('이어 받은 뒤 멈춘 재조회는 옛 요청 때문에 알리지 않는다(WP-3370)', async () => {
    const io = controlIntersection();
    const { startRefetch } = renderPaged();
    await screen.findByText('1쪽 내용');
    io.set(() => true);
    await screen.findByText('2쪽 내용');

    goOffline();
    await startRefetch();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByText(PAUSED_LABEL)).toBeNull();
  });

  it('재시도를 기다리다 끊겨도 알린다(WP-3370)', async () => {
    const io = controlIntersection();
    let failed = false;
    renderPaged({
      retry: 1,
      onPage: (page) => {
        if (page !== 2 || failed) return;
        failed = true;
        onlineManager.setOnline(false);
        throw new Error('끊김');
      },
    });
    await screen.findByText('1쪽 내용');

    io.set(() => true);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(PAUSED_LABEL));

    goOnline();
    await screen.findByText('2쪽 내용');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('수동 버튼은 끊긴 동안 같은 버튼에 초점을 두고 끊김을 말한다(WP-3370)', async () => {
    const user = userEvent.setup();
    const { requests } = renderPaged({ manualLabel: '더 보기' });
    await screen.findByText('1쪽 내용');
    const button = screen.getByRole('button', { name: '더 보기' });

    goOffline();
    await user.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(PAUSED_LABEL));
    expect(screen.getByRole('button', { name: PAUSED_LABEL })).toBe(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(button);
    // 다시 눌러도 요청을 겹치지 않는다
    await user.click(button);

    goOnline();
    await screen.findByText('2쪽 내용');
    expect(screen.getByRole('button', { name: '더 보기' })).toBe(button);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(requests(2)).toBe(1);
  });

  it('끊긴 채 다시 시도를 누르면 같은 버튼이 끊김을 말하고, 다시 연결되면 이어 받는다(WP-3401)', async () => {
    const user = userEvent.setup();
    const io = controlIntersection();
    let failed = false;
    const { requests } = renderPaged({
      onPage: (page) => {
        if (page !== 2 || failed) return;
        failed = true;
        throw new Error('실패');
      },
    });
    await screen.findByText('1쪽 내용');
    io.set(() => true);
    const retry = await screen.findByRole('button', { name: ERROR_LABEL });

    goOffline();
    await user.click(retry);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(PAUSED_LABEL));
    expect(screen.getByRole('button', { name: PAUSED_LABEL })).toBe(retry);
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(retry);
    // 다시 눌러도 요청을 겹치지 않는다
    await user.click(retry);

    goOnline();
    await screen.findByText('2쪽 내용');
    expect(requests(2)).toBe(2); // 실패 1 + 이어 받기 1
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('끊긴 채 다시 시도한 것이 다시 연결된 뒤 또 실패하면 실패 문구로 돌아온다(WP-3401)', async () => {
    const user = userEvent.setup();
    const io = controlIntersection();
    let failures = 0;
    const { requests } = renderPaged({
      onPage: (page) => {
        if (page !== 2 || failures === 2) return;
        failures += 1;
        throw new Error('실패');
      },
    });
    await screen.findByText('1쪽 내용');
    io.set(() => true);
    const retry = await screen.findByRole('button', { name: ERROR_LABEL });

    goOffline();
    await user.click(retry);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(PAUSED_LABEL));

    goOnline();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(ERROR_LABEL));
    expect(requests(2)).toBe(2);
    expect(screen.getByRole('button', { name: ERROR_LABEL })).toBe(retry);
    expect(retry).toHaveAttribute('aria-disabled', 'false');
    expect(document.activeElement).toBe(retry);
  });

  it('isNextPagePaused 를 주는 어댑터는 푸터가 요청하지 않았어도 그 값대로 알린다(WP-3401)', () => {
    const fetchNextPage = vi.fn();
    const footer = (state: { isNextPagePaused: boolean; hasNextPage?: boolean }) => (
      <LoadMoreFooter enabled={false} query={{ ...makeQuery(fetchNextPage), ...state }} />
    );
    const { rerender } = render(footer({ isNextPagePaused: true }));
    expect(screen.getByRole('status')).toHaveTextContent(PAUSED_LABEL);

    rerender(footer({ isNextPagePaused: false }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    rerender(footer({ isNextPagePaused: true, hasNextPage: false }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(fetchNextPage).not.toHaveBeenCalled();
  });
});
