import { describe, expect, it, vi } from 'vitest';
import { buildNotifyTools, toNotificationView } from './notify-tools.js';
import type { NotificationRow, NotificationToolClient } from './tool-client.js';
import { resultText } from './mcp-content.js';

/** 알림 클라이언트 mock. */
function mockClient(): NotificationToolClient {
  return {
    listNotifications: vi.fn().mockResolvedValue([]),
    countUnreadNotifications: vi.fn().mockResolvedValue(0),
    markNotificationRead: vi.fn().mockResolvedValue(undefined),
    markIssueNotificationsRead: vi.fn().mockResolvedValue(undefined),
    markAllNotificationsRead: vi.fn().mockResolvedValue(undefined),
    archiveReadNotifications: vi.fn().mockResolvedValue([]),
    listArchivedNotifications: vi.fn().mockResolvedValue([]),
  };
}

const tool = (c: NotificationToolClient, name: string) => buildNotifyTools(c).find((x) => x.name === name)!;

/** 서버 NotificationResponse 형태의 이슈 알림 행. */
const issueRow = (id: number, read: boolean): NotificationRow => ({
  id,
  type: 'COMMENTED',
  actorId: 7,
  actorName: '김철수',
  actorKind: 'HUMAN',
  issueId: 501,
  projectKey: 'WP',
  issueNumber: 12,
  issueTitle: '로그인 오류',
  commentId: 900,
  eventId: null,
  eventTitle: null,
  eventStartsAt: null,
  read,
  createdAt: '2026-09-24T01:00:00Z',
});

/** 보관함 행 — 보관 시각(archivedAt)이 커서 시각이 된다(WP-2390). */
const archivedRow = (id: number, archivedAt: string | undefined): NotificationRow => ({ ...issueRow(id, true), ...(archivedAt && { archivedAt }) });

/** id·읽음 여부로 만든 알림 행 — createdAt 을 id % 60 초로 둬 행마다 달라 커서가 어느 행에서 만들어졌는지 구분한다(id 가 60 차이면 같은 시각이 될 수 있다). */
const stampedRow = (id: number, read: boolean): NotificationRow => ({ ...issueRow(id, read), createdAt: `2026-09-24T01:00:${String(id % 60).padStart(2, '0')}Z` });

describe('toNotificationView', () => {
  it('숫자 actorId·issueId·commentId 와 빈 event* 를 지우고 issueKey 를 조립, id 는 notificationId 로 옮긴다 (#833)', () => {
    const v = toNotificationView(issueRow(11, false));
    expect(v).toEqual({
      notificationId: 11,
      type: 'COMMENTED',
      actorName: '김철수',
      actorKind: 'HUMAN',
      issueKey: 'WP-12',
      issueTitle: '로그인 오류',
      read: false,
      createdAt: '2026-09-24T01:00:00Z',
    });
  });

  it('일정 알림은 issueKey 없이 eventId 를 유지한다', () => {
    const v = toNotificationView({
      id: 12,
      type: 'REMINDER',
      read: true,
      createdAt: 't',
      projectKey: null,
      issueNumber: null,
      eventId: 52,
      eventTitle: '주간회의',
    });
    expect(v).toEqual({ notificationId: 12, type: 'REMINDER', read: true, createdAt: 't', eventId: 52, eventTitle: '주간회의' });
  });
});

describe('buildNotifyTools', () => {
  it('list_notifications → limit 기본 20 첫 페이지와 안읽음 수를 함께 반환', async () => {
    const c = mockClient();
    vi.mocked(c.listNotifications).mockResolvedValue([issueRow(11, false), issueRow(10, true)]);
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(5);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({})));
    expect(c.listNotifications).toHaveBeenCalledWith({ limit: 20, offset: 0 });
    expect(out.unreadCount).toBe(5);
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([11, 10]);
  });

  it('list_notifications unreadOnly → 안 읽은 게 첫 페이지 밖에 있어도 커서·offset 으로 넘겨 모은다', async () => {
    const c = mockClient();
    const readPage = Array.from({ length: 100 }, (_, i) => issueRow(1000 - i, true));
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(2);
    vi.mocked(c.listNotifications)
      .mockResolvedValueOnce(readPage)
      .mockResolvedValueOnce([issueRow(5, false), issueRow(4, true), issueRow(3, false)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true })));
    expect(c.listNotifications).toHaveBeenNthCalledWith(1, { limit: 100, offset: 0 });
    // WP-2390: 두 번째 쪽부터는 첫 쪽 마지막 행의 커서(id 901)를 offset 과 함께 보낸다 — 안 읽은 알림을 건너뛰지 않는다.
    expect(c.listNotifications).toHaveBeenNthCalledWith(2, { limit: 100, offset: 100, cursor: { at: '2026-09-24T01:00:00Z', id: 901 } });
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([5, 3]);
  });

  it('list_notifications unreadOnly → limit 만큼 모이면 더 읽지 않고, 안 읽은 게 없으면 목록을 부르지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(50);
    vi.mocked(c.listNotifications).mockResolvedValue(Array.from({ length: 100 }, (_, i) => issueRow(100 - i, false)));
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 2 })));
    expect(c.listNotifications).toHaveBeenCalledTimes(1);
    expect(out.items).toHaveLength(2);
    // 안 읽음이 limit 보다 더 남았으니 마지막으로 담은 행(서버 목록 2번째) 바로 뒤에서 이어 읽게 한다 — 커서는 그 행의 createdAt|id|다음 offset.
    expect(out).toMatchObject({ hasMore: true, nextCursor: 'i|2026-09-24T01:00:00Z|99|2' });
    expect(out).not.toHaveProperty('nextOffset');

    const empty = mockClient();
    const none = JSON.parse(resultText(await tool(empty, 'list_notifications').handler({ unreadOnly: true })));
    expect(empty.listNotifications).not.toHaveBeenCalled();
    expect(none).toEqual({ unreadCount: 0, items: [] });
  });

  it('WP-352: list_notifications → 한 페이지가 꽉 차면 hasMore·nextCursor 를, 덜 차면 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.listNotifications).mockResolvedValue([issueRow(3, false), issueRow(2, true)]);
    const full = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ limit: 2, offset: 10 })));
    expect(c.listNotifications).toHaveBeenCalledWith({ limit: 2, offset: 10 });
    expect(full).toMatchObject({ hasMore: true, nextCursor: 'i|2026-09-24T01:00:00Z|2|12' });
    expect(full).not.toHaveProperty('nextOffset');

    const partial = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ limit: 3, offset: 10 })));
    expect(partial).not.toHaveProperty('hasMore');
    expect(partial).not.toHaveProperty('nextCursor');
    expect(partial).not.toHaveProperty('nextOffset');
  });

  it('WP-352: unreadOnly + offset → 그 위치부터 훑고, nextCursor 는 마지막으로 담은 행 바로 뒤(페이지 끝이 아님)', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(40);
    // offset 30 에서 시작한 페이지: 읽음·안읽음이 섞여 있고 limit 2 를 두 번째 안 읽음(index 3)에서 채운다.
    vi.mocked(c.listNotifications).mockResolvedValue([
      issueRow(9, true), issueRow(8, false), issueRow(7, true), issueRow(6, false), issueRow(5, false), ...Array.from({ length: 95 }, (_, i) => issueRow(4 - i, false)),
    ]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 2, offset: 30 })));
    expect(c.listNotifications).toHaveBeenCalledWith({ limit: 100, offset: 30 });
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([8, 6]);
    // 서버 목록 기준 30 + 3(index) + 1 = 34 — 페이지 끝(130)으로 잡으면 5번 이후 안 읽음이 건너뛰어진다.
    expect(out).toMatchObject({ hasMore: true, nextCursor: 'i|2026-09-24T01:00:00Z|6|34' });
  });

  it('WP-352: unreadOnly + offset > 0 → 끝까지 훑어도 limit 을 못 채우면 hasMore 를 싣지 않는다(unreadCount 로 조기 종료하지 않음)', async () => {
    const c = mockClient();
    // 전체 안 읽음 1건이지만 offset>0 이라 목표를 unreadCount 로 줄이지 않는다 — 마지막 페이지(100 미만)까지 읽고 끝.
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(1);
    vi.mocked(c.listNotifications).mockResolvedValue([issueRow(3, false), issueRow(2, true)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 5, offset: 20 })));
    expect(out.items).toHaveLength(1);
    expect(out).not.toHaveProperty('hasMore');
  });

  it('WP-352: unreadOnly → 최대 페이지만큼 훑고도 못 채우면 거기서부터 이어 읽게 nextCursor 를 준다', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(30);
    vi.mocked(c.listNotifications).mockResolvedValue(Array.from({ length: 100 }, (_, i) => issueRow(i, true)));
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 5 })));
    expect(c.listNotifications).toHaveBeenCalledTimes(10);
    // 마지막으로 훑은 행(서버 목록 1000번째 = id 99) 뒤에서 이어 읽는다.
    expect(out).toMatchObject({ items: [], hasMore: true, nextCursor: 'i|2026-09-24T01:00:00Z|99|1000' });
  });

  it('mark_notification_read → client.markNotificationRead(notificationId)', async () => {
    const c = mockClient();
    expect(await tool(c, 'mark_notification_read').handler({ notificationId: 11 })).toBe('ok');
    expect(c.markNotificationRead).toHaveBeenCalledWith(11);
  });

  it('mark_notification_read issueKey → 그 이슈의 내 알림 전부 읽음(WP-720)', async () => {
    const c = mockClient();
    expect(await tool(c, 'mark_notification_read').handler({ issueKey: 'WP-12' })).toBe('ok');
    expect(c.markIssueNotificationsRead).toHaveBeenCalledWith('WP-12');
    expect(c.markNotificationRead).not.toHaveBeenCalled();
  });

  it('mark_notification_read 는 notificationId·issueKey 중 하나만 받는다', async () => {
    const c = mockClient();
    await expect(tool(c, 'mark_notification_read').handler({})).rejects.toThrow();
    await expect(tool(c, 'mark_notification_read').handler({ notificationId: 1, issueKey: 'WP-1' })).rejects.toThrow();
    expect(c.markNotificationRead).not.toHaveBeenCalled();
    expect(c.markIssueNotificationsRead).not.toHaveBeenCalled();
  });

  it('mark_all_notifications_read → client.markAllNotificationsRead()', async () => {
    const c = mockClient();
    expect(await tool(c, 'mark_all_notifications_read').handler({})).toBe('ok');
    expect(c.markAllNotificationsRead).toHaveBeenCalled();
  });

  // WP-1689: 읽은 알림 모두 보관 — 실제로 보관된 개수를 돌려준다(id 는 AI 에게 쓸모가 없어 싣지 않는다).
  it('list_notifications archived:true → listArchivedNotifications 를 부르고 listNotifications 는 부르지 않는다(WP-1690)', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(3);
    vi.mocked(c.listArchivedNotifications).mockResolvedValue([issueRow(7, true), issueRow(6, true)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ archived: true, limit: 5, offset: 10 })));
    expect(c.listArchivedNotifications).toHaveBeenCalledWith({ limit: 5, offset: 10 });
    expect(c.listNotifications).not.toHaveBeenCalled();
    expect(out.unreadCount).toBe(3);
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([7, 6]);
    expect(out.hasMore).toBeUndefined(); // 페이지가 안 찼다
  });

  it('보관함: archivedAt 으로 커서를 만든다(WP-1690, WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.listArchivedNotifications).mockResolvedValue([archivedRow(7, '2026-12-01T00:00:00Z'), archivedRow(6, '2026-11-30T00:00:00Z')]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ archived: true, limit: 2, offset: 4 })));
    expect(out.hasMore).toBe(true);
    // 보관함은 보관 시각 순이라 createdAt 이 아니라 archivedAt 이 커서 시각이다.
    expect(out.nextCursor).toBe('a|2026-11-30T00:00:00Z|6|6');
    expect(out).not.toHaveProperty('nextOffset');
  });

  it('보관함 행에 archivedAt 이 없으면 nextOffset 폴백(WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.listArchivedNotifications).mockResolvedValue([archivedRow(7, undefined), archivedRow(6, undefined)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ archived: true, limit: 2, offset: 4 })));
    expect(out).toMatchObject({ hasMore: true, nextOffset: 6 });
    expect(out).not.toHaveProperty('nextCursor');
  });

  it('인박스: 꽉 찬 쪽이면 마지막 행의 createdAt|id|다음 offset 을 nextCursor 로 준다(WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.listNotifications).mockResolvedValue([stampedRow(11, false), stampedRow(10, true)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ limit: 2 })));
    expect(out.nextCursor).toBe('i|2026-09-24T01:00:10Z|10|2');
    expect(out).not.toHaveProperty('nextOffset');
  });

  it('cursor 입력은 클라이언트에 {at,id}·offset 으로 풀려 전달되고 offset 입력보다 우선한다(WP-2390)', async () => {
    const c = mockClient();
    await tool(c, 'list_notifications').handler({ limit: 5, offset: 99, cursor: 'i|2026-12-05T01:02:03.123456Z|7|40' });
    expect(c.listNotifications).toHaveBeenCalledWith({ limit: 5, offset: 40, cursor: { at: '2026-12-05T01:02:03.123456Z', id: 7 } });

    await tool(c, 'list_notifications').handler({ archived: true, limit: 5, offset: 99, cursor: 'a|2026-12-05T01:02:03Z|8|41' });
    expect(c.listArchivedNotifications).toHaveBeenCalledWith({ limit: 5, offset: 41, cursor: { at: '2026-12-05T01:02:03Z', id: 8 } });
  });

  it('cursor 가 없으면 클라이언트에 cursor 키를 넘기지 않는다(WP-2390)', async () => {
    const c = mockClient();
    await tool(c, 'list_notifications').handler({ limit: 5, offset: 3 });
    expect(vi.mocked(c.listNotifications).mock.calls[0][0]).not.toHaveProperty('cursor');
  });

  it('unreadOnly: 쪽마다 커서로 이어 읽고 nextCursor 는 마지막으로 담은 행 바로 뒤(WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(30);
    // 첫 쪽은 전부 읽음(id 1000..901), 두 번째 쪽은 앞 행 둘이 읽음으로 빠진 뒤 안읽음 — limit 2 를 두 번째 쪽 index 3 에서 채운다.
    const first = Array.from({ length: 100 }, (_, i) => stampedRow(1000 - i, true));
    const second = [stampedRow(900, true), stampedRow(899, true), stampedRow(898, false), stampedRow(897, true), stampedRow(896, false), stampedRow(895, false)];
    vi.mocked(c.listNotifications).mockResolvedValueOnce(first).mockResolvedValueOnce(second.concat(Array.from({ length: 94 }, (_, i) => stampedRow(894 - i, false))));
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 2 })));
    expect(c.listNotifications).toHaveBeenNthCalledWith(1, { limit: 100, offset: 0 });
    // 두 번째 호출은 첫 쪽 마지막 행(id 901)의 커서를 offset 과 함께 받는다.
    expect(c.listNotifications).toHaveBeenNthCalledWith(2, { limit: 100, offset: 100, cursor: { at: first[99].createdAt, id: 901 } });
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([898, 896]);
    // 마지막으로 담은 896(두 번째 쪽 index 4) 바로 뒤 — 895 이후 안읽음을 건너뛰지 않는다.
    expect(out.nextCursor).toBe(`i|${second[4].createdAt}|896|105`);
    expect(out).not.toHaveProperty('nextOffset');
  });

  it('unreadOnly: 쪽 마지막 행에 createdAt 이 없어 커서를 못 만들면 다음 쪽을 offset 만으로 이어 읽는다(WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(30);
    const first = Array.from({ length: 100 }, (_, i) => stampedRow(1000 - i, true));
    // 첫 쪽 마지막 행의 시각을 지워 inboxCursorOf 가 undefined 가 되게 한다.
    const { createdAt: _drop, ...noStamp } = first[99];
    first[99] = noStamp as NotificationRow;
    vi.mocked(c.listNotifications).mockResolvedValueOnce(first).mockResolvedValueOnce([stampedRow(5, false)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 5 })));
    expect(c.listNotifications).toHaveBeenNthCalledWith(1, { limit: 100, offset: 0 });
    expect(c.listNotifications).toHaveBeenNthCalledWith(2, { limit: 100, offset: 100 });
    expect(vi.mocked(c.listNotifications).mock.calls[1][0]).not.toHaveProperty('cursor');
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([5]);
  });

  it('unreadOnly: 마지막으로 담은 행에 시각이 없으면 nextCursor 대신 nextOffset 폴백(WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(50);
    const { createdAt: _drop, ...noStamp } = stampedRow(8, false);
    vi.mocked(c.listNotifications).mockResolvedValue([stampedRow(9, false), noStamp as NotificationRow, ...Array.from({ length: 98 }, (_, i) => stampedRow(7 - i, false))]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 2 })));
    expect(out.items.map((i: { notificationId: number }) => i.notificationId)).toEqual([9, 8]);
    expect(out).toMatchObject({ hasMore: true, nextOffset: 2 });
    expect(out).not.toHaveProperty('nextCursor');
  });

  it('unreadOnly: cursor 입력이 있으면 첫 호출이 그 커서·offset 에서 시작한다(WP-2390)', async () => {
    const c = mockClient();
    vi.mocked(c.countUnreadNotifications).mockResolvedValue(30);
    vi.mocked(c.listNotifications).mockResolvedValue([stampedRow(5, false), stampedRow(4, false)]);
    const out = JSON.parse(resultText(await tool(c, 'list_notifications').handler({ unreadOnly: true, limit: 5, cursor: 'i|2026-12-05T00:00:00Z|9|20' })));
    expect(c.listNotifications).toHaveBeenCalledWith({ limit: 100, offset: 20, cursor: { at: '2026-12-05T00:00:00Z', id: 9 } });
    expect(out.items).toHaveLength(2);
    expect(out).not.toHaveProperty('hasMore');
  });

  it('잘못된 cursor 는 스키마가 거절한다(WP-2390)', async () => {
    const c = mockClient();
    // 표지 없는 옛 형식·시각 자리가 빈 값·id/offset 이 숫자가 아님 등
    for (const bad of ['abc', 'i|t|x|1', 'i|2026-12-05T00:00:00Z|1|-1', 'i||1|1', 'i|2026-12-05T00:00:00Z|1|1|1', '2026-12-05T00:00:00Z|1|1', 'x|2026-12-05T00:00:00Z|1|1']) {
      await expect(tool(c, 'list_notifications').handler({ cursor: bad })).rejects.toThrow();
    }
    expect(c.listNotifications).not.toHaveBeenCalled();
  });

  it('시각 자리가 ISO-8601 이 아닌 cursor 는 서버 400 이 아니라 도구 스키마가 거절한다(WP-2390 후속)', async () => {
    const c = mockClient();
    // 형식(표지|시각|id|offset)은 맞지만 시각이 날짜가 아니다.
    for (const bad of ['i|t|1|1', 'a|not-a-date|1|1', 'i|2026-13-45T99:99:99Z|1|1']) {
      await expect(tool(c, 'list_notifications').handler({ archived: bad.startsWith('a'), cursor: bad })).rejects.toThrow('nextCursor');
    }
    expect(c.listNotifications).not.toHaveBeenCalled();
    expect(c.listArchivedNotifications).not.toHaveBeenCalled();
  });

  it('인박스 cursor 를 archived:true 와, 보관함 cursor 를 인박스와 섞어 넘기면 거절한다(WP-2390 후속)', async () => {
    const c = mockClient();
    // 다른 시각 열(createdAt ↔ archivedAt)과 비교돼 엉뚱한 구간이 오는 것을 막는다.
    await expect(tool(c, 'list_notifications').handler({ archived: true, cursor: 'i|2026-12-05T00:00:00Z|9|20' })).rejects.toThrow();
    await expect(tool(c, 'list_notifications').handler({ cursor: 'a|2026-12-05T00:00:00Z|9|20' })).rejects.toThrow();
    await expect(tool(c, 'list_notifications').handler({ unreadOnly: true, cursor: 'a|2026-12-05T00:00:00Z|9|20' })).rejects.toThrow();
    expect(c.listNotifications).not.toHaveBeenCalled();
    expect(c.listArchivedNotifications).not.toHaveBeenCalled();
  });

  it('list_notifications archived 와 unreadOnly 를 함께 주면 거절한다(WP-1690)', async () => {
    const c = mockClient();
    await expect(tool(c, 'list_notifications').handler({ archived: true, unreadOnly: true })).rejects.toThrow();
    expect(c.listArchivedNotifications).not.toHaveBeenCalled();
  });

  it('archive_read_notifications → client.archiveReadNotifications(), 보관한 개수를 돌려준다', async () => {
    const c = mockClient();
    vi.mocked(c.archiveReadNotifications).mockResolvedValueOnce([3, 5, 8]);
    expect(JSON.parse(resultText(await tool(c, 'archive_read_notifications').handler({})))).toEqual({ archived: 3 });
    expect(c.archiveReadNotifications).toHaveBeenCalled();
  });
});
