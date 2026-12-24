// 드라이브 변경 때 열린 메시지의 링크만 다시 읽는 갱신(WP-3411) 테스트.
import { type InfiniteData, InfiniteQueryObserver, QueryClient, type QueryKey } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chatApi } from '../api/chat';
import { messagingApi } from '../api/messaging';
import type { DriveLink } from '../types/drive';
import { refreshMessageDriveLinks } from './messageDriveLinkRefresh';
import { chatKeys } from './queries/chatKeys';
import { messagingKeys } from './queries/messagingKeys';
import { handleResourceEvent } from './useResourceStream';

vi.mock('../api/messaging', () => ({ messagingApi: { getMessages: vi.fn(), getReplies: vi.fn() } }));
vi.mock('../api/chat', () => ({ chatApi: { getMessages: vi.fn() } }));

const getMessages = vi.mocked(messagingApi.getMessages);
const getReplies = vi.mocked(messagingApi.getReplies);
const getChat = vi.mocked(chatApi.getMessages);

type Msg = { id: number; body: string; driveLinks: DriveLink[] };
type Page = { items: Msg[]; nextCursor: string | null };

/** 볼 수 있는 링크 — 공간 id 를 지정한다. */
const open = (spaceId = 5): DriveLink => ({
  linkId: 1, createdById: 1, createdAt: '2026-12-01T00:00:00Z', locked: false, driveFileId: 1, fileId: 1,
  name: '기획.pdf', mimeType: 'application/pdf', sizeBytes: 1, hasThumbnail: false, spaceId, spaceName: '팀', availability: 'ACTIVE',
});
const locked: DriveLink = { linkId: 1, createdById: 1, createdAt: '2026-12-01T00:00:00Z', locked: true };
const msg = (id: number, driveLinks: DriveLink[] = [], body = `본문${id}`): Msg => ({ id, body, driveLinks });
const page = (items: Msg[], nextCursor: string | null = null): Page => ({ items, nextCursor });
/** axios 응답 모양. */
const res = (p: Page) => ({ data: p }) as never;
/** 원하는 때 풀 수 있는 약속. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let qc: QueryClient;
let unsubscribes: (() => void)[];

/** 캐시에 쪽들을 넣는다. */
function seed(key: QueryKey, ...pages: Page[]) {
  qc.setQueryData(key, { pages, pageParams: pages.map((_, i) => (i === 0 ? undefined : `c${i}`)) });
}
/** 화면에 떠 있는(활성) 쿼리를 만든다 — 캐시를 넣고 관찰자를 붙인다. */
function seedActive(key: QueryKey, ...pages: Page[]) {
  seed(key, ...pages);
  openScreen(key);
}
/** 화면을 연다(관찰자를 붙인다). 돌려받은 함수를 부르면 닫힌다. */
function openScreen(key: QueryKey, queryFn: () => Promise<Page> = () => Promise.reject(new Error('화면 조회는 일어나면 안 된다'))) {
  const observer = new InfiniteQueryObserver(qc, {
    queryKey: key,
    queryFn,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: () => undefined,
    staleTime: Infinity,
  });
  const close = observer.subscribe(() => {});
  unsubscribes.push(close);
  return close;
}
const data = (key: QueryKey) => qc.getQueryData<InfiniteData<Page>>(key)!;
const items = (key: QueryKey) => data(key).pages.flatMap((p) => p.items);
const state = (key: QueryKey) => qc.getQueryCache().find({ queryKey: key, exact: true })!.state;
const channel = messagingKeys.messages(10);

beforeEach(() => {
  vi.resetAllMocks();
  qc = new QueryClient();
  unsubscribes = [];
});
afterEach(() => {
  unsubscribes.forEach((u) => u());
  qc.clear();
  vi.useRealTimers();
});

describe('refreshMessageDriveLinks', () => {
  it('활성 채널: 옮겨진 파일의 링크만 잠긴 값으로 바뀌고 본문·행 순서·다른 메시지 참조는 그대로다', async () => {
    seedActive(channel, page([msg(3, [], '셋'), msg(2, [open()], '캐시 본문')], 'n'));
    const before = data(channel);
    const updatedAt = state(channel).dataUpdatedAt;
    getMessages.mockResolvedValue(res(page([msg(3), msg(2, [locked], '서버 본문')])));

    await refreshMessageDriveLinks(qc, new Set([5]));

    expect(items(channel).map((m) => m.id)).toEqual([3, 2]);
    expect(items(channel)[1].body).toBe('캐시 본문');
    expect(items(channel)[1].driveLinks[0].locked).toBe(true);
    expect(items(channel)[0]).toBe(before.pages[0].items[0]);
    expect(data(channel).pageParams).toEqual(before.pageParams);
    expect(data(channel).pages[0].nextCursor).toBe('n');
    expect(state(channel).dataUpdatedAt).toBe(updatedAt);
  });

  it('스레드 답글과 이슈 챗도 같은 방식으로 바뀐다', async () => {
    const thread = messagingKeys.thread(2);
    const chat = chatKeys.messages(7);
    seedActive(thread, page([msg(21, [open()])]));
    seedActive(chat, page([msg(31, [open()])]));
    getReplies.mockResolvedValue(res(page([msg(21, [locked])])));
    getChat.mockResolvedValue(res(page([msg(31, [locked])])));

    await refreshMessageDriveLinks(qc, 'all');

    expect(getReplies).toHaveBeenCalledTimes(1);
    expect(getChat).toHaveBeenCalledTimes(1);
    expect(items(thread)[0].driveLinks[0].locked).toBe(true);
    expect(items(chat)[0].driveLinks[0].locked).toBe(true);
  });

  it('읽는 동안 들어온 새 메시지와 보내는 중 메시지(id -1)가 남는다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    const d = deferred<never>();
    getMessages.mockReturnValue(d.promise);
    const done = refreshMessageDriveLinks(qc, 'all');
    qc.setQueryData<InfiniteData<Page>>(channel, (old) => ({
      ...old!,
      pages: [page([msg(-1), msg(4), ...old!.pages[0].items])],
    }));
    d.resolve(res(page([msg(2, [locked])])));
    await done;

    expect(items(channel).map((m) => m.id)).toEqual([-1, 4, 2]);
    expect(items(channel)[2].driveLinks[0].locked).toBe(true);
  });

  it('첫 쪽 밖으로 밀린 메시지는 다음 쪽까지 읽어 찾는다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    getMessages
      .mockResolvedValueOnce(res(page([msg(9)], 'next-1')))
      .mockResolvedValueOnce(res(page([msg(2, [locked])], 'next-2')));

    await refreshMessageDriveLinks(qc, 'all');

    expect(getMessages).toHaveBeenCalledTimes(2);
    expect(getMessages.mock.calls[1]).toEqual([10, 'next-1']);
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
  });

  it('상한까지 못 찾으면 낡음 표시를 남긴다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    getMessages.mockResolvedValue(res(page([msg(9)], 'more')));

    await refreshMessageDriveLinks(qc, 'all');

    expect(getMessages).toHaveBeenCalledTimes(2);
    expect(state(channel).isInvalidated).toBe(true);
  });

  it('새 메시지가 첫 쪽에 쌓였으면 받아 둔 메시지 수만큼의 쪽까지 읽어 찾는다', async () => {
    // SSE 새 메시지는 쪽을 늘리지 않는다 — 한 쪽에 120건, 링크는 맨 뒤.
    const stacked = Array.from({ length: 120 }, (_, i) => msg(200 - i, i === 119 ? [open()] : []));
    seedActive(channel, page(stacked));
    getMessages
      .mockResolvedValueOnce(res(page(stacked.slice(0, 50), 'next-1')))
      .mockResolvedValueOnce(res(page(stacked.slice(50, 100), 'next-2')))
      .mockResolvedValueOnce(res(page([...stacked.slice(100, 119), msg(81, [locked])], 'next-3')));

    await refreshMessageDriveLinks(qc, 'all');

    expect(getMessages).toHaveBeenCalledTimes(3);
    expect(items(channel)[119].driveLinks[0].locked).toBe(true);
    expect(state(channel).isInvalidated).toBe(false);
  });

  it('첫 조회가 도는 중(데이터 없음)에 온 이벤트는 그 조회가 끝난 뒤 다시 판정해 읽는다', async () => {
    const first = deferred<Page>();
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: channel,
      queryFn: () => first.promise,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: () => undefined,
      staleTime: Infinity,
    });
    unsubscribes.push(observer.subscribe(() => {}));
    getMessages.mockResolvedValue(res(page([msg(2, [locked])])));

    const done = refreshMessageDriveLinks(qc, new Set([5]));
    // 이벤트보다 먼저 만들어진 응답 — 아직 열린 링크다.
    first.resolve(page([msg(2, [open()])]));
    await done;

    expect(getMessages).toHaveBeenCalledTimes(1);
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
  });

  it('읽는 도중 시작된 다음 쪽 읽기가 옛 캐시로 덮어도 잠김이 남는다', async () => {
    seed(channel, page([msg(2, [open()])], 'older'));
    const older = deferred<Page>();
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: channel,
      queryFn: () => older.promise,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last: Page) => last.nextCursor ?? undefined,
      staleTime: Infinity,
    });
    unsubscribes.push(observer.subscribe(() => {}));
    const read = deferred<never>();
    getMessages.mockReturnValue(read.promise);

    const done = refreshMessageDriveLinks(qc, 'all');
    const next = observer.fetchNextPage();
    read.resolve(res(page([msg(2, [locked])])));
    await done;
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);

    older.resolve(page([msg(1)]));
    await next;
    expect(items(channel).map((m) => m.id)).toEqual([2, 1]);
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
  });

  it('다른 공간의 링크만 든 캐시는 읽지 않는다', async () => {
    seedActive(channel, page([msg(2, [open(8)])]));
    await refreshMessageDriveLinks(qc, new Set([5]));
    expect(getMessages).not.toHaveBeenCalled();
    expect(state(channel).isInvalidated).toBe(false);
  });

  it('잠긴 링크가 든 캐시는 어느 공간 이벤트에도 읽는다', async () => {
    seedActive(channel, page([msg(2, [locked])]));
    getMessages.mockResolvedValue(res(page([msg(2, [open(8)])])));
    await refreshMessageDriveLinks(qc, new Set([5]));
    expect(items(channel)[0].driveLinks[0].locked).toBe(false);
  });

  it('링크가 없으면 읽지 않는다', async () => {
    seedActive(channel, page([msg(2)]));
    await refreshMessageDriveLinks(qc, 'all');
    expect(getMessages).not.toHaveBeenCalled();
  });

  it('스레드는 받아 둔 첫 쪽 끝에 붙은 새 답글을 찾을 때까지 끝 쪽으로 읽는다', async () => {
    // 답글 301건 — 첫 50건만 받아 둔 채 새 답글이 SSE 로 끝에 붙었다.
    const thread = messagingKeys.thread(2);
    const replies = Array.from({ length: 301 }, (_, i) => msg(i + 1, i === 300 ? [locked] : []));
    seedActive(thread, page([...replies.slice(0, 50), msg(301, [open()])], 'c1'));
    getReplies.mockImplementation(((_: number, cursor = 'c0') => {
      const n = Number(cursor.slice(1));
      return Promise.resolve(res(page(replies.slice(n * 50, n * 50 + 50), n < 6 ? `c${n + 1}` : null)));
    }) as never);

    await refreshMessageDriveLinks(qc, new Set([5]));

    expect(getReplies).toHaveBeenCalledTimes(7);
    expect(items(thread)[50].driveLinks[0].locked).toBe(true);
  });

  it('읽는 동안 이벤트가 이어져도 도는 읽기를 버리지 않고 끼운 뒤 한 번만 더 읽는다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    const first = deferred<never>();
    const second = deferred<never>();
    getMessages.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const all = [1, 2, 3].map(() => refreshMessageDriveLinks(qc, 'all'));
    first.resolve(res(page([msg(2, [locked])])));
    // 두 번째 읽기가 아직 끝나지 않았는데도 잠겨 있다.
    await vi.waitFor(() => expect(getMessages).toHaveBeenCalledTimes(2));
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
    second.resolve(res(page([msg(2, [locked])])));
    await Promise.all(all);
    expect(getMessages).toHaveBeenCalledTimes(2);
  });

  it('뒤 쪽 읽기가 실패해도 앞 쪽의 잠김은 남고, 실패한 범위는 다른 공간 이벤트 때 이어 읽는다', async () => {
    seedActive(channel, page([msg(9, [open(5)])]), page([msg(2, [open(5)])]));
    getMessages.mockResolvedValueOnce(res(page([msg(9, [locked])], 'next-1'))).mockRejectedValueOnce(new Error('502'));
    await refreshMessageDriveLinks(qc, new Set([5]));
    expect(items(channel).map((m) => m.driveLinks[0].locked)).toEqual([true, false]);

    getMessages
      .mockResolvedValueOnce(res(page([msg(9, [locked])], 'next-1')))
      .mockResolvedValueOnce(res(page([msg(2, [locked])])));
    await refreshMessageDriveLinks(qc, new Set([7]));
    expect(items(channel).map((m) => m.driveLinks[0].locked)).toEqual([true, true]);
  });

  it('읽는 동안 온 이벤트의 읽기 결과가 앞선 결과를 이긴다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    const first = deferred<never>();
    getMessages.mockReturnValueOnce(first.promise).mockResolvedValueOnce(res(page([msg(2, [locked])])));
    const a = refreshMessageDriveLinks(qc, 'all');
    const b = refreshMessageDriveLinks(qc, 'all');
    first.resolve(res(page([msg(2, [open(8)])])));
    await Promise.all([a, b]);
    expect(getMessages).toHaveBeenCalledTimes(2);
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
  });

  it('읽는 동안 다른 공간의 이벤트가 오면 두 공간의 링크를 모두 맞춘다', async () => {
    seedActive(channel, page([msg(9, [open(7)]), msg(2, [open(5)])], 'n'));
    const first = deferred<never>();
    getMessages
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(res(page([msg(9, [locked])], 'next-1')))
      .mockResolvedValueOnce(res(page([msg(2, [locked])])));
    const a = refreshMessageDriveLinks(qc, new Set([5]));
    const b = refreshMessageDriveLinks(qc, new Set([7]));
    first.resolve(res(page([msg(2, [locked])])));
    await Promise.all([a, b]);
    expect(items(channel).map((m) => m.driveLinks[0].locked)).toEqual([true, true]);
  });

  it('가져오는 중인 쿼리는 그 조회가 끝난 뒤 읽는다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    const pending = deferred<Page>();
    const query = qc.getQueryCache().find({ queryKey: channel, exact: true })!;
    const fetching = query.fetch({ queryKey: channel, queryFn: () => pending.promise } as never);
    getMessages.mockResolvedValue(res(page([msg(2, [locked])])));
    const done = refreshMessageDriveLinks(qc, 'all');
    await Promise.resolve();
    expect(getMessages).not.toHaveBeenCalled();
    pending.resolve(page([msg(2, [open()])]));
    await fetching;
    await done;
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
  });

  it('실패하면 데이터는 그대로이고 낡음 표시만 남는다', async () => {
    seedActive(channel, page([msg(2, [open()])]));
    const before = data(channel);
    getMessages.mockRejectedValue(new Error('boom'));
    await expect(refreshMessageDriveLinks(qc, 'all')).resolves.toBeUndefined();
    expect(data(channel)).toBe(before);
    expect(state(channel).isInvalidated).toBe(true);
  });

  it('닫힌(비활성) 채널은 요청 없이 낡음 표시만', async () => {
    seed(channel, page([msg(2, [open()])]));
    await refreshMessageDriveLinks(qc, 'all');
    expect(getMessages).not.toHaveBeenCalled();
    expect(state(channel).isInvalidated).toBe(true);
  });

  it('닫힌 채널의 낡음 표시를 메시지 이벤트 쓰기가 지워도 다시 열면 링크를 읽는다', async () => {
    seed(channel, page([msg(2, [open()])]));
    await refreshMessageDriveLinks(qc, new Set([5]));
    // useChatStream 등의 패치처럼 setQueryData 를 그대로 부른다 — 표시가 지워지고 신선한 것으로 보인다.
    qc.setQueryData<InfiniteData<Page>>(channel, (old) => ({ ...old!, pages: [page([msg(3), ...old!.pages[0].items])] }));
    expect(state(channel).isInvalidated).toBe(false);
    getMessages.mockResolvedValue(res(page([msg(3), msg(2, [locked])])));

    openScreen(channel);
    await vi.waitFor(() => expect(items(channel)[1].driveLinks[0].locked).toBe(true));
    expect(getMessages).toHaveBeenCalledTimes(1);
  });

  it('불러오는 중에 닫은 채널에 옛 링크가 실려 와도 다시 열면 링크를 읽는다', async () => {
    const first = deferred<Page>();
    const close = openScreen(channel, () => first.promise);
    close();
    await refreshMessageDriveLinks(qc, new Set([5]));
    // 이벤트보다 먼저 만들어진 응답이 닫힌 뒤 도착한다.
    first.resolve(page([msg(2, [open()])]));
    await vi.waitFor(() => expect(state(channel).data).toBeDefined());
    expect(getMessages).not.toHaveBeenCalled();
    getMessages.mockResolvedValue(res(page([msg(2, [locked])])));

    openScreen(channel);
    await vi.waitFor(() => expect(items(channel)[0].driveLinks[0].locked).toBe(true));
  });

  it('다시 열 때 화면이 통째로 다시 읽으면 링크만 따로 읽지 않는다', async () => {
    seed(channel, page([msg(2, [open()])]));
    await refreshMessageDriveLinks(qc, new Set([5]));

    openScreen(channel, () => Promise.resolve(page([msg(2, [locked])])));
    await vi.waitFor(() => expect(items(channel)[0].driveLinks[0].locked).toBe(true));
    await vi.waitFor(() => expect(state(channel).fetchStatus).toBe('idle'));
    expect(getMessages).not.toHaveBeenCalled();
  });

  it('다시 열 때의 조회가 실패하면 범위를 잃지 않고 링크를 읽는다', async () => {
    seed(channel, page([msg(2, [open()])]));
    await refreshMessageDriveLinks(qc, new Set([5]));
    qc.setDefaultOptions({ queries: { retry: false } });
    getMessages.mockResolvedValue(res(page([msg(2, [locked])])));

    openScreen(channel, () => Promise.reject(new Error('502')));
    await vi.waitFor(() => expect(items(channel)[0].driveLinks[0].locked).toBe(true));
  });

  it.each([
    ['읽기가 실패한', () => getMessages.mockRejectedValue(new Error('502'))],
    ['메시지를 끝내 못 찾은', () => getMessages.mockResolvedValue(res(page([msg(9)])))],
  ])('열린 채널에서 %s 범위는 표시가 지워져도 다시 열 때 읽는다', async (_, fail) => {
    seed(channel, page([msg(2, [open()])]));
    const close = openScreen(channel);
    fail();
    await refreshMessageDriveLinks(qc, new Set([5]));
    close();
    qc.setQueryData<InfiniteData<Page>>(channel, (old) => ({ ...old!, pages: [page([msg(3), ...old!.pages[0].items])] }));
    getMessages.mockResolvedValue(res(page([msg(3), msg(2, [locked])])));

    openScreen(channel);
    await vi.waitFor(() => expect(items(channel)[1].driveLinks[0].locked).toBe(true));
  });

  it('이슈 챗 스레드를 불러오는 중에 온 이벤트는 그 조회가 끝난 뒤 시드를 다시 판정한다', async () => {
    const key = chatKeys.thread('EX', 1);
    const first = deferred<unknown>();
    const fetching = qc.fetchQuery({ queryKey: key, queryFn: () => first.promise });
    await refreshMessageDriveLinks(qc, new Set([5]));
    first.resolve({ threadId: 7, recentMessages: [msg(31, [open()])] });
    await fetching;
    await vi.waitFor(() => expect(state(key).isInvalidated).toBe(true));
  });

  it('닫힌 채널에 영향받는 링크가 없었으면 다시 열어도 읽지 않는다', async () => {
    seed(channel, page([msg(2, [open(8)])]));
    await refreshMessageDriveLinks(qc, new Set([5]));
    openScreen(channel);
    await Promise.resolve();
    await Promise.resolve();
    expect(getMessages).not.toHaveBeenCalled();
  });

  it('이슈 챗 시드(recentMessages)에 링크가 있으면 그 스레드만 무효화한다', async () => {
    const withLink = chatKeys.thread('EX', 1);
    const without = chatKeys.thread('EX', 2);
    qc.setQueryData(withLink, { threadId: 7, recentMessages: [msg(31, [open()])] });
    qc.setQueryData(without, { threadId: 8, recentMessages: [msg(32)] });
    await refreshMessageDriveLinks(qc, 'all');
    expect(state(withLink).isInvalidated).toBe(true);
    expect(state(without).isInvalidated).toBe(false);
  });
});

describe('handleResourceEvent 의 링크 갱신', () => {
  it('새 드라이브 항목(created) 이벤트는 읽지 않는다', async () => {
    vi.useFakeTimers();
    seedActive(channel, page([msg(2, [open()])]));
    getMessages.mockResolvedValue(res(page([msg(2, [locked])])));

    handleResourceEvent(qc, { resource: 'drive', op: 'created', spaceId: 5 });
    await vi.advanceTimersByTimeAsync(600);
    expect(getMessages).not.toHaveBeenCalled();
  });

  it('drive 이벤트가 연달아 와도 한 번만 읽고, mail 이벤트는 읽지 않는다', async () => {
    vi.useFakeTimers();
    seedActive(channel, page([msg(2, [open()])]));
    getMessages.mockResolvedValue(res(page([msg(2, [locked])])));

    handleResourceEvent(qc, { resource: 'mail', op: 'updated' });
    await vi.advanceTimersByTimeAsync(600);
    expect(getMessages).not.toHaveBeenCalled();

    handleResourceEvent(qc, { resource: 'drive', op: 'updated', spaceId: 5 });
    await vi.advanceTimersByTimeAsync(50);
    handleResourceEvent(qc, { resource: 'drive', op: 'updated', spaceId: 6 });
    await vi.advanceTimersByTimeAsync(600);
    expect(getMessages).toHaveBeenCalledTimes(1);
    expect(items(channel)[0].driveLinks[0].locked).toBe(true);
  });
});
