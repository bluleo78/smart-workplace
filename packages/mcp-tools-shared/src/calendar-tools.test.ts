import { describe, expect, it, vi } from 'vitest';
import {
  buildCalendarTools,
  createEventInput,
  listConflicts,
  normalizeTimezone,
  toEventNoteView,
  resolveAttendees,
  resolveAttendeeToRemove,
  type CalendarToolsClient,
  updateEventInput,
} from './calendar-tools.js';
import type { MemberRow } from './tool-client.js';
import { resultText } from './mcp-content.js';

/** 구성원 디렉터리 — searchMembers 목이 username 정확일치 행을 돌려준다. 1 은 호출자(주최자). */
const MEMBERS: MemberRow[] = [
  { userId: 1, username: 'me', name: '나', active: true },
  { userId: 2, username: 'alice', name: '앨리스', active: true },
  { userId: 3, username: 'bob', name: '밥', active: true },
  { userId: 4, username: 'gone', name: '퇴사자', active: false },
];

/** 캘린더 클라이언트 mock(참석자 해석용 searchMembers·호출자 getMe 포함). */
function mockClient(): CalendarToolsClient {
  return {
    listEvents: vi.fn().mockResolvedValue([]),
    getEvent: vi.fn().mockResolvedValue({}),
    rsvpEvent: vi.fn().mockResolvedValue(undefined),
    createEvent: vi.fn().mockResolvedValue({ id: 100, title: '회의' }),
    updateEvent: vi.fn().mockResolvedValue({ id: 7 }),
    addEventAttendees: vi.fn().mockResolvedValue(undefined),
    removeEventAttendee: vi.fn().mockResolvedValue(undefined),
    linkEventNote: vi.fn().mockResolvedValue({}),
    unlinkEventNote: vi.fn().mockResolvedValue(undefined),
    searchMembers: vi.fn(async ({ search }) => MEMBERS.filter((m) => m.username.includes(search ?? ''))),
    getMe: vi.fn().mockResolvedValue({ id: 1, username: 'me' }),
    getFreeBusy: vi.fn().mockResolvedValue({ users: [] }),
  };
}

const tool = (c: CalendarToolsClient, name: string) => buildCalendarTools(c).find((x) => x.name === name)!;

describe('normalizeTimezone (#394)', () => {
  it('오프셋 없는 naive datetime 에 +09:00 을 붙인다', () => {
    expect(normalizeTimezone('2026-06-20T14:00:00')).toBe('2026-06-20T14:00:00+09:00');
    expect(normalizeTimezone('2026-06-20T14:00')).toBe('2026-06-20T14:00+09:00');
  });

  it('Z(UTC) 로 끝나면 그대로 둔다(대소문자 무관)', () => {
    expect(normalizeTimezone('2026-06-20T05:00:00Z')).toBe('2026-06-20T05:00:00Z');
    expect(normalizeTimezone('2026-06-20T05:00:00z')).toBe('2026-06-20T05:00:00z');
  });

  it('±HH:MM 오프셋이 이미 있으면 그대로 둔다', () => {
    expect(normalizeTimezone('2026-06-20T14:00:00+09:00')).toBe('2026-06-20T14:00:00+09:00');
    expect(normalizeTimezone('2026-06-20T14:00:00-05:00')).toBe('2026-06-20T14:00:00-05:00');
  });
});

describe('get_free_busy (WP-3170)', () => {
  const FB = { users: [{ userId: 2, username: 'alice', name: '앨리스', busy: [{ start: '2026-06-20T01:00:00Z', end: '2026-06-20T02:00:00Z', kind: 'BUSY' }] }] };

  it('get_free_busy resolves usernames and returns busy without user ids', async () => {
    const c = mockClient();
    c.getFreeBusy = vi.fn().mockResolvedValue(FB);
    const out = await tool(c, 'get_free_busy').handler({ usernames: ['alice'], from: '2026-06-20T09:00:00', to: '2026-06-21T09:00:00', excludeEventId: 5 });
    expect(c.getFreeBusy).toHaveBeenCalledWith([2], '2026-06-20T09:00:00+09:00', '2026-06-21T09:00:00+09:00', 5);
    const text = resultText(out);
    expect(text).not.toContain('userId');
    expect(JSON.parse(text)).toEqual({ users: [{ username: 'alice', name: '앨리스', busy: FB.users[0].busy }] });
  });

  it('get_free_busy rejects unknown username', async () => {
    const c = mockClient();
    c.getFreeBusy = vi.fn();
    await expect(tool(c, 'get_free_busy').handler({ usernames: ['nobody'], from: '2026-06-20T09:00:00', to: '2026-06-21T09:00:00' })).rejects.toThrow('nobody');
    expect(c.getFreeBusy).not.toHaveBeenCalled();
  });

  it('get_free_busy rejects more than 30 usernames', async () => {
    const c = mockClient();
    const usernames = Array.from({ length: 31 }, (_, i) => 'u' + i);
    await expect(tool(c, 'get_free_busy').handler({ usernames, from: '2026-06-20T09:00:00', to: '2026-06-21T09:00:00' })).rejects.toThrow();
  });
});

describe('buildCalendarTools', () => {
  it('list_events → 오프셋 있는 from/to 는 그대로 client.listEvents 에 전달', async () => {
    const c = mockClient();
    vi.mocked(c.listEvents).mockResolvedValue([{ id: 1, title: '회의', startsAt: '2026-06-20T10:00:00Z', endsAt: '2026-06-20T11:00:00Z' }]);
    const out = await tool(c, 'list_events').handler({ from: '2026-06-19T00:00:00Z', to: '2026-06-26T00:00:00Z' });
    expect(c.listEvents).toHaveBeenCalledWith('2026-06-19T00:00:00Z', '2026-06-26T00:00:00Z');
    expect(JSON.parse(resultText(out))).toEqual([{ id: 1, title: '회의', startsAt: '2026-06-20T10:00:00Z', endsAt: '2026-06-20T11:00:00Z' }]);
  });

  it('list_events → 300자를 넘는 설명은 잘라 …를 붙이고, null·짧은 설명은 그대로 둔다', async () => {
    const c = mockClient();
    const base = { startsAt: '2026-06-20T10:00:00Z', endsAt: '2026-06-20T11:00:00Z' };
    vi.mocked(c.listEvents).mockResolvedValue([
      { id: 1, title: '긴', ...base, description: 'x'.repeat(10_000) },
      { id: 2, title: '짧은', ...base, description: 'y'.repeat(300) },
      { id: 3, title: '없음', ...base, description: null },
      { id: 4, title: '필드없음', ...base },
      { id: 5, title: '이모지', ...base, description: 'a'.repeat(299) + '😀' + 'b'.repeat(50) },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'list_events').handler({ from: '2026-06-19T00:00:00Z', to: '2026-06-26T00:00:00Z' })));
    expect(out[0].description).toBe('x'.repeat(300) + '…');
    expect(out[1].description).toBe('y'.repeat(300));
    expect(out[2].description).toBeNull();
    expect('description' in out[3]).toBe(false);
    expect(out[4].description).toBe('a'.repeat(299) + '…'); // 쌍을 가르지 않고 앞에서 자른다
  });

  it('list_events 설명이 get_event 로 전문을 얻는다고 안내한다', () => {
    expect(tool(mockClient(), 'list_events').description).toContain('get_event');
  });

  it('list_events → naive datetime 은 +09:00 을 보정해 전달한다', async () => {
    const c = mockClient();
    await tool(c, 'list_events').handler({ from: '2026-06-19T00:00:00', to: '2026-06-26T00:00:00+09:00' });
    expect(c.listEvents).toHaveBeenCalledWith('2026-06-19T00:00:00+09:00', '2026-06-26T00:00:00+09:00');
  });

  it('list_events 는 from/to 누락 시 zod 파싱을 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'list_events').handler({ from: '2026-07-01T00:00:00Z' })).rejects.toThrow();
    expect(c.listEvents).not.toHaveBeenCalled();
  });

  it('get_event → client.getEvent(eventId)', async () => {
    const c = mockClient();
    vi.mocked(c.getEvent).mockResolvedValue({ id: 1, title: '회의' });
    const out = await tool(c, 'get_event').handler({ eventId: 1 });
    expect(c.getEvent).toHaveBeenCalledWith(1, undefined);
    expect(JSON.parse(resultText(out))).toEqual({ id: 1, title: '회의' });
  });

  it('get_event 는 색·캘린더 id·생성 시각·iCalUid·참석자 총원과 값이 없는 키를 뺀다(WP-353)', async () => {
    const c = mockClient();
    const raw = {
      id: 7, title: '회의', description: null, startsAt: '2026-10-20T10:00:00+09:00', endsAt: '2026-10-20T11:00:00+09:00', allDay: false, location: null,
      color: null, calendarId: 1, calendarName: '내 캘린더', effectiveColor: 'blue', reminderMinutes: null, recurrenceRule: null, masterEventId: null, occurrenceDate: null,
      createdAt: '2026-10-01T00:00:00+09:00', updatedAt: '2026-10-02T00:00:00+09:00', attendeeCount: 1, myRsvpStatus: 'ACCEPTED',
      attendees: [{ userId: 1, username: 'me', name: '나', kind: 'HUMAN', role: 'ORGANIZER', rsvpStatus: 'ACCEPTED', invitedByUserId: 1, externalEmail: null }],
      external: false, myRole: 'ORGANIZER', iCalUid: null,
    };
    vi.mocked(c.getEvent).mockResolvedValue(raw);
    const out = JSON.parse(resultText(await tool(c, 'get_event').handler({ eventId: 7 })));
    expect(out).toEqual({
      id: 7, title: '회의', startsAt: '2026-10-20T10:00:00+09:00', endsAt: '2026-10-20T11:00:00+09:00', allDay: false, calendarName: '내 캘린더',
      updatedAt: '2026-10-02T00:00:00+09:00', myRsvpStatus: 'ACCEPTED', attendees: [{ username: 'me', name: '나', kind: 'HUMAN', role: 'ORGANIZER', rsvpStatus: 'ACCEPTED' }],
      external: false, myRole: 'ORGANIZER',
    });
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(raw).length * 0.75);
  });

  it('get_event 결과에 showAs 가 실린다(WP-2928)', async () => {
    const c = mockClient();
    vi.mocked(c.getEvent).mockResolvedValue({ id: 1, title: '회의', showAs: 'tentative' });
    const out = JSON.parse(resultText(await tool(c, 'get_event').handler({ eventId: 1 })));
    expect(out.showAs).toBe('tentative');
  });

  it('get_event 는 반복 일정 수정에 쓰는 masterEventId·occurrenceDate 를 남긴다', async () => {
    const c = mockClient();
    vi.mocked(c.getEvent).mockResolvedValue({ id: 7, title: 'x', masterEventId: 3, occurrenceDate: '2026-10-20T01:00:00Z', recurrenceRule: 'FREQ=WEEKLY', attendees: [] });
    const out = JSON.parse(resultText(await tool(c, 'get_event').handler({ eventId: 7 })));
    expect(out).toMatchObject({ masterEventId: 3, occurrenceDate: '2026-10-20T01:00:00Z', recurrenceRule: 'FREQ=WEEKLY' });
  });

  it('get_event 는 옛 파라미터 id 를 거부한다(eventId 만)', async () => {
    const c = mockClient();
    await expect(tool(c, 'get_event').handler({ id: 1 })).rejects.toThrow();
    expect(c.getEvent).not.toHaveBeenCalled();
  });
});

describe('rsvp_event (#855)', () => {
  it('status 를 그대로 client.rsvpEvent 에 넘긴다', async () => {
    const c = mockClient();
    expect(await tool(c, 'rsvp_event').handler({ eventId: 7, status: 'DECLINED' })).toBe('ok');
    expect(c.rsvpEvent).toHaveBeenCalledWith(7, 'DECLINED');
  });

  it('status 는 필수 — 서버는 null 을 통과시키므로 도구가 막는다', async () => {
    const c = mockClient();
    await expect(tool(c, 'rsvp_event').handler({ eventId: 7 })).rejects.toThrow();
    await expect(tool(c, 'rsvp_event').handler({ eventId: 7, status: 'NEEDS_ACTION' })).rejects.toThrow();
    expect(c.rsvpEvent).not.toHaveBeenCalled();
  });
});

describe('공유 일정 헬퍼 (WP-348)', () => {
  it('resolveAttendees: username → id, 주최자는 빼고 "이름(username)" 라벨을 준다', async () => {
    const c = mockClient();
    expect(await resolveAttendees(c, ['alice', 'me', 'alice', 'bob'], 1)).toEqual({
      ids: [2, 3],
      names: ['앨리스(alice)', '밥(bob)'],
      members: [
        { userId: 2, name: '앨리스' },
        { userId: 3, name: '밥' },
      ],
    });
  });

  it('resolveAttendees: 주최자뿐이면 ids 가 없다', async () => {
    expect(await resolveAttendees(mockClient(), ['me'], 1)).toEqual({ ids: undefined, names: [] });
    expect(await resolveAttendees(mockClient(), undefined, 1)).toEqual({ ids: undefined, names: [] });
  });

  it('resolveAttendees: 없는 이름·비활성 계정을 한 번에 모아 알린다', async () => {
    const r = await resolveAttendees(mockClient(), ['nobody', 'gone', 'alice'], 1);
    expect(r).toEqual({
      error:
        '오류: 참석자를 확정하지 못했습니다(찾을 수 없는 username: nobody / 비활성 계정: gone). search_members 로 정확한 username 을 확인하세요. 외부 이메일 참석자는 지원하지 않습니다.',
    });
  });

  it('resolveAttendeeToRemove: 비활성 계정도 뺄 수 있고, 없는 이름·주최자 본인은 오류', async () => {
    const c = mockClient();
    expect(await resolveAttendeeToRemove(c, 'gone', 1)).toEqual({ member: MEMBERS[3] });
    expect(await resolveAttendeeToRemove(c, 'nobody', 1)).toEqual({
      error: "오류: username='nobody' 인 구성원을 찾을 수 없습니다. search_members 로 대상을 다시 찾아 정확한 username 을 확인하세요.",
    });
    expect(await resolveAttendeeToRemove(c, 'me', 1)).toEqual({ error: '오류: 주최자 본인은 참석자에서 제거할 수 없습니다.' });
  });

  it('listConflicts: listEvents 결과를 id·title·startsAt·endsAt 로 줄인다', async () => {
    const c = mockClient();
    vi.mocked(c.listEvents).mockResolvedValue([
      { id: 5, title: '기존', startsAt: 'a', endsAt: 'b', location: '회의실', attendeeCount: 3 },
    ]);
    expect(await listConflicts(c, 'f', 't')).toEqual([{ id: 5, title: '기존', startsAt: 'a', endsAt: 'b' }]);
    expect(c.listEvents).toHaveBeenCalledWith('f', 't');
  });

  // WP-3170: 참석자 바쁨 — 내 일정 겹침 뒤에 「이름 바쁨/미정」 항목(id 없음)으로 붙는다.
  const FB_ALICE = (kind: 'BUSY' | 'TENTATIVE') => ({
    users: [{ userId: 2, username: 'alice', name: '앨리스', busy: [{ start: '2026-06-20T05:00:00Z', end: '2026-06-20T06:00:00Z', kind }] }],
  });
  const ATT = [{ userId: 2 }];

  it('listConflicts adds attendee busy slots', async () => {
    const c = mockClient();
    vi.mocked(c.getFreeBusy).mockResolvedValue(FB_ALICE('BUSY'));
    const out = await listConflicts(c, 'f', 't', ATT);
    expect(c.getFreeBusy).toHaveBeenCalledWith([2], 'f', 't');
    expect(out).toEqual([{ title: '앨리스 바쁨', startsAt: '2026-06-20T05:00:00Z', endsAt: '2026-06-20T06:00:00Z' }]);
    expect(out[0]).not.toHaveProperty('id');
  });

  it('tentative attendee shows 미정', async () => {
    const c = mockClient();
    vi.mocked(c.getFreeBusy).mockResolvedValue(FB_ALICE('TENTATIVE'));
    expect((await listConflicts(c, 'f', 't', ATT))[0].title).toBe('앨리스 미정');
  });

  it('한 참석자의 여러 구간은 한 줄로 합치고 하나라도 바쁨이면 바쁨', async () => {
    const c = mockClient();
    vi.mocked(c.getFreeBusy).mockResolvedValue({
      users: [
        {
          userId: 2,
          username: 'alice',
          name: '이서연',
          busy: [
            { start: '2026-06-20T05:00:00Z', end: '2026-06-20T05:20:00Z', kind: 'TENTATIVE' },
            { start: '2026-06-20T05:40:00Z', end: '2026-06-20T06:00:00Z', kind: 'BUSY' },
          ],
        },
        { userId: 3, username: 'bob', name: '김민수', busy: [] },
      ],
    });
    const out = await listConflicts(c, 'f', 't', ATT);
    expect(out).toEqual([{ title: '이서연 바쁨', startsAt: '2026-06-20T05:00:00Z', endsAt: '2026-06-20T06:00:00Z' }]);
  });

  it('attendee lookup failure is fail-open', async () => {
    const c = mockClient();
    vi.mocked(c.listEvents).mockResolvedValue([{ id: 5, title: '기존', startsAt: 'a', endsAt: 'b' }]);
    vi.mocked(c.getFreeBusy).mockRejectedValue(new Error('down'));
    expect(await listConflicts(c, 'f', 't', ATT)).toEqual([{ id: 5, title: '기존', startsAt: 'a', endsAt: 'b' }]);
  });

  it('참석자가 없으면 getFreeBusy 를 부르지 않는다', async () => {
    const c = mockClient();
    await listConflicts(c, 'f', 't');
    await listConflicts(c, 'f', 't', []);
    expect(c.getFreeBusy).not.toHaveBeenCalled();
  });
});

describe('create_event (WP-348)', () => {
  const base = { title: '회의', startsAt: '2026-06-20T14:00:00', endsAt: '2026-06-20T15:00:00' };

  it('시간대를 보정하고 참석자를 id 로 해석해 notify 와 함께 만든다', async () => {
    const c = mockClient();
    const out = await tool(c, 'create_event').handler({ ...base, attendees: ['alice', 'me'], notify: false, location: '3층' });
    expect(c.createEvent).toHaveBeenCalledWith(
      {
        title: '회의',
        startsAt: '2026-06-20T14:00:00+09:00',
        endsAt: '2026-06-20T15:00:00+09:00',
        allDay: false,
        location: '3층',
        attendeeUserIds: [2],
      },
      { notify: false },
    );
    expect(JSON.parse(resultText(out))).toEqual({ event: { id: 100, title: '회의' } });
  });

  it('showAs 를 본문에 실어 보내고, 다섯 값 밖이면 입력 검증에서 거절한다(WP-2928)', async () => {
    const c = mockClient();
    await tool(c, 'create_event').handler({ ...base, showAs: 'tentative' });
    expect(c.createEvent).toHaveBeenCalledWith(expect.objectContaining({ showAs: 'tentative' }), { notify: true });
    await expect(tool(c, 'create_event').handler({ ...base, showAs: 'away' })).rejects.toThrow();
    expect(c.createEvent).toHaveBeenCalledTimes(1);
  });

  it('showAs 를 생략하면 본문에 싣지 않는다 — 서버 기본(busy)에 맡긴다(WP-2928)', async () => {
    const c = mockClient();
    await tool(c, 'create_event').handler(base);
    const body = vi.mocked(c.createEvent).mock.calls[0][0];
    expect(body.showAs).toBeUndefined();
  });

  it('notify 기본값은 true, 참석자가 없으면 호출자 조회도 하지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'create_event').handler(base);
    expect(c.createEvent).toHaveBeenCalledWith(expect.objectContaining({ attendeeUserIds: undefined }), { notify: true });
    expect(c.getMe).not.toHaveBeenCalled();
  });

  it('만들기 전에 보정된 시간대로 충돌을 조회해 결과에 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.listEvents).mockResolvedValue([{ id: 5, title: '기존', startsAt: 'a', endsAt: 'b' }]);
    const out = await tool(c, 'create_event').handler(base);
    expect(c.listEvents).toHaveBeenCalledWith('2026-06-20T14:00:00+09:00', '2026-06-20T15:00:00+09:00');
    expect(vi.mocked(c.listEvents).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(c.createEvent).mock.invocationCallOrder[0]);
    expect(JSON.parse(resultText(out)).conflicts).toEqual([{ id: 5, title: '기존', startsAt: 'a', endsAt: 'b' }]);
  });

  it('create_event conflicts include attendee busy', async () => {
    const c = mockClient();
    vi.mocked(c.getFreeBusy).mockResolvedValue({
      users: [{ userId: 2, username: 'alice', name: '앨리스', busy: [{ start: 'a', end: 'b', kind: 'BUSY' }] }],
    });
    const out = await tool(c, 'create_event').handler({ ...base, attendees: ['alice'] });
    expect(c.getFreeBusy).toHaveBeenCalledWith([2], '2026-06-20T14:00:00+09:00', '2026-06-20T15:00:00+09:00');
    expect(JSON.parse(resultText(out)).conflicts).toEqual([{ title: '앨리스 바쁨', startsAt: 'a', endsAt: 'b' }]);
  });

  it('충돌 조회 실패는 생성을 막지 않는다(fail-open)', async () => {
    const c = mockClient();
    vi.mocked(c.listEvents).mockRejectedValue(new Error('down'));
    const out = await tool(c, 'create_event').handler(base);
    expect(c.createEvent).toHaveBeenCalled();
    expect(JSON.parse(resultText(out))).toEqual({ event: { id: 100, title: '회의' } });
  });

  it('참석자를 확정하지 못하면 만들지 않고 사유를 던진다', async () => {
    const c = mockClient();
    await expect(tool(c, 'create_event').handler({ ...base, attendees: ['nobody'] })).rejects.toThrow(/찾을 수 없는 username: nobody/);
    expect(c.createEvent).not.toHaveBeenCalled();
  });
});

describe('update_event (WP-348)', () => {
  const current = {
    id: 7,
    title: '주간 회의',
    description: '안건',
    startsAt: '2026-06-20T05:00:00Z',
    endsAt: '2026-06-20T06:00:00Z',
    allDay: false,
    location: '3층',
    color: 'red',
    reminderMinutes: 10,
    recurrenceRule: null,
    attendees: [
      { userId: 1, username: 'me' },
      { userId: 2, username: 'alice' },
      { userId: null, username: null, externalEmail: 'x@ext.com' },
    ],
  };
  const withCurrent = (over: Record<string, unknown> = {}) => {
    const c = mockClient();
    vi.mocked(c.getEvent).mockResolvedValue({ ...current, ...over });
    return c;
  };

  it('준 필드만 바꾸고 나머지는 현재 값으로 채워 전체 교체 PATCH 를 보낸다', async () => {
    const c = withCurrent();
    const out = await tool(c, 'update_event').handler({ eventId: 7, title: '새 제목', startsAt: '2026-06-20T15:00:00', endsAt: '2026-06-20T16:00:00' });
    expect(c.updateEvent).toHaveBeenCalledWith(
      7,
      {
        title: '새 제목',
        description: '안건',
        startsAt: '2026-06-20T15:00:00+09:00',
        endsAt: '2026-06-20T16:00:00+09:00',
        allDay: false,
        location: '3층',
        color: 'red',
        reminderMinutes: 10,
        recurrenceRule: null,
      },
      { scope: 'ALL', occurrenceDate: undefined },
    );
    expect(JSON.parse(resultText(out))).toEqual({ ok: true, results: { fields: 'ok' } });
  });

  it('showAs 만 주면 그 값으로 바꾸고 나머지는 getEvent 값으로 채운다(WP-2928)', async () => {
    const c = withCurrent({ showAs: 'busy' });
    await tool(c, 'update_event').handler({ eventId: 7, showAs: 'oof' });
    expect(c.updateEvent).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ showAs: 'oof', title: '주간 회의', description: '안건', location: '3층', color: 'red', reminderMinutes: 10 }),
      expect.anything(),
    );
  });

  it('showAs 를 생략하면 본문에 showAs 키를 싣지 않는다 — 서버가 저장된 값을 유지한다(WP-2928)', async () => {
    // getEvent 값은 회차 날짜 없는 마스터 값이라 거기서 채우면 THIS 수정이 회차 자신의 값을 덮는다.
    const c = withCurrent({ showAs: 'tentative' });
    await tool(c, 'update_event').handler({ eventId: 7, title: '새 제목' });
    const body = vi.mocked(c.updateEvent).mock.calls[0][1];
    expect(body).not.toHaveProperty('showAs');
    expect(body).toEqual(expect.objectContaining({ title: '새 제목', description: '안건', location: '3층' }));
  });

  it('외부에서 온 NULL(getEvent 에 showAs 없음)이어도 생략하면 busy 를 만들어 보내지 않는다(WP-2928)', async () => {
    const c = withCurrent();
    await tool(c, 'update_event').handler({ eventId: 7, title: '새 제목' });
    expect(vi.mocked(c.updateEvent).mock.calls[0][1]).not.toHaveProperty('showAs');
  });

  it('showAs 의 null 은 비움이 아니라 생략(유지)이고, 다섯 값 밖은 거절한다(WP-2928)', async () => {
    const c = withCurrent({ showAs: 'tentative' });
    await tool(c, 'update_event').handler({ eventId: 7, title: '새 제목', showAs: null });
    expect(vi.mocked(c.updateEvent).mock.calls[0][1]).not.toHaveProperty('showAs');
    await expect(tool(c, 'update_event').handler({ eventId: 7, showAs: 'away' })).rejects.toThrow();
  });

  it('null 은 비울 수 있는 필드를 비우고, title·시각의 null 은 현재 값 유지로 본다', async () => {
    const c = withCurrent();
    await tool(c, 'update_event').handler({ eventId: 7, title: null, startsAt: null, location: null, reminderMinutes: null });
    expect(c.updateEvent).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ title: '주간 회의', startsAt: current.startsAt, location: null, reminderMinutes: null, description: '안건' }),
      expect.anything(),
    );
  });

  it('반복 일정의 THIS 수정은 회차 시각이 없으면 거절하고, 있으면 scope·보정된 occurrenceDate 로 보낸다', async () => {
    const c = withCurrent({ recurrenceRule: 'FREQ=WEEKLY' });
    await expect(
      tool(c, 'update_event').handler({ eventId: 7, scope: 'THIS', occurrenceDate: '2026-06-27T14:00:00', title: '이번만' }),
    ).rejects.toThrow(/startsAt 과 endsAt/);
    expect(c.updateEvent).not.toHaveBeenCalled();

    await tool(c, 'update_event').handler({
      eventId: 7, scope: 'THIS', occurrenceDate: '2026-06-27T14:00:00', title: '이번만',
      startsAt: '2026-06-27T15:00:00+09:00', endsAt: '2026-06-27T16:00:00+09:00',
    });
    expect(c.updateEvent).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ title: '이번만', recurrenceRule: 'FREQ=WEEKLY' }),
      { scope: 'THIS', occurrenceDate: '2026-06-27T14:00:00+09:00' },
    );
  });

  it('참석자만 바꾸면 PATCH 없이 추가(notify)·제거만 한다', async () => {
    const c = withCurrent();
    const out = await tool(c, 'update_event').handler({ eventId: 7, addAttendees: ['bob'], removeAttendees: ['alice'], notify: false });
    expect(c.updateEvent).not.toHaveBeenCalled();
    expect(c.addEventAttendees).toHaveBeenCalledWith(7, [3], { notify: false });
    expect(c.removeEventAttendee).toHaveBeenCalledWith(7, 2);
    expect(JSON.parse(resultText(out))).toEqual({ ok: true, results: { addAttendees: 'ok', 'removeAttendee:alice': 'ok' } });
  });

  it('바꿀 내용이 없으면 조회도 하지 않고 거절한다', async () => {
    const c = withCurrent();
    await expect(tool(c, 'update_event').handler({ eventId: 7, title: null, addAttendees: [] })).rejects.toThrow(/바꿀 내용이 없습니다/);
    expect(c.getEvent).not.toHaveBeenCalled();
  });

  it('카드 사전검증과 같은 참석자 판정 — 이미 참석자·주최자뿐·참석자 아님·주최자 제거는 쓰기 전에 거절한다', async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ addAttendees: ['alice'] }, /이미 이 일정의 참석자입니다: alice/],
      [{ addAttendees: ['me'] }, /초대할 참석자가 없습니다/],
      [{ addAttendees: ['gone'] }, /비활성 계정: gone/],
      [{ removeAttendees: ['bob'] }, /이 일정의 참석자가 아닙니다: bob/],
      [{ removeAttendees: ['me'] }, /주최자 본인은 참석자에서 제거할 수 없습니다/],
      [{ removeAttendees: ['nobody'] }, /username='nobody'/],
      [{ addAttendees: ['bob'], removeAttendees: ['bob'] }, /추가하면서 제거할 수 없습니다: bob/],
    ];
    for (const [input, err] of cases) {
      const c = withCurrent();
      await expect(tool(c, 'update_event').handler({ eventId: 7, title: '바꿈', ...input }), JSON.stringify(input)).rejects.toThrow(err);
      expect(c.updateEvent).not.toHaveBeenCalled();
      expect(c.addEventAttendees).not.toHaveBeenCalled();
      expect(c.removeEventAttendee).not.toHaveBeenCalled();
    }
  });

  it('필드 수정이 실패하면 참석자 추가·제거를 하지 않고 skipped 로 보고한다(초대 알림은 되돌릴 수 없다)', async () => {
    const c = withCurrent();
    vi.mocked(c.updateEvent).mockRejectedValue(Object.assign(new Error('x'), { response: { status: 400, data: { message: 'endsAt must be after startsAt' } } }));
    const out = JSON.parse(
      resultText(await tool(c, 'update_event').handler({ eventId: 7, title: '바꿈', addAttendees: ['bob'], removeAttendees: ['alice'] })),
    );
    expect(out.ok).toBe(false);
    expect(out.results.fields).toMatch(/^failed: /);
    expect(out.results.addAttendees).toBe('skipped: fields failed');
    expect(out.results['removeAttendee:alice']).toBe('skipped: fields failed');
    expect(c.addEventAttendees).not.toHaveBeenCalled();
    expect(c.removeEventAttendee).not.toHaveBeenCalled();
  });

  it('참석자 단계 하나가 실패해도 나머지 참석자 단계는 진행하고 단계별 결과를 보고한다', async () => {
    const c = withCurrent();
    vi.mocked(c.addEventAttendees).mockRejectedValue(new Error('down'));
    const out = JSON.parse(
      resultText(await tool(c, 'update_event').handler({ eventId: 7, title: '바꿈', addAttendees: ['bob'], removeAttendees: ['alice'] })),
    );
    expect(out).toEqual({ ok: false, results: { fields: 'ok', addAttendees: 'failed: down', 'removeAttendee:alice': 'ok' } });
  });

  it('필드를 바꿀 때 참석자 id 를 PATCH 에 싣지 않는다(서버가 거절)', async () => {
    const c = withCurrent();
    await tool(c, 'update_event').handler({ eventId: 7, location: '4층' });
    expect(vi.mocked(c.updateEvent).mock.calls[0][1]).not.toHaveProperty('attendeeUserIds');
  });
});

// WP-543: 설명은 API 상한(10000자)과 같게 도구 입력에서 먼저 막는다.
describe('일정 설명 길이 상한', () => {
  it('create_event·update_event 모두 10000자까지 허용, 넘으면 거절', () => {
    const base = { title: '회의', startsAt: '2026-11-20T10:00:00+09:00', endsAt: '2026-11-20T11:00:00+09:00' };
    expect(createEventInput.safeParse({ ...base, description: '가'.repeat(10000) }).success).toBe(true);
    expect(createEventInput.safeParse({ ...base, description: '가'.repeat(10001) }).success).toBe(false);
    expect(updateEventInput.safeParse({ eventId: 1, description: '가'.repeat(10001) }).success).toBe(false);
  });
});

// WP-1704: 일정에 이어진 회의록 노트 — 뷰 축약, get_event 회차, 잇기·끊기 도구.
describe('일정 노트 (WP-1704)', () => {
  /** 서버 EventNoteRef 원문(읽을 수 있는 노트). */
  const card = {
    restricted: false, pageId: 31, title: '주간 회의록', spaceId: 5, spaceName: '팀', updatedByName: '앨리스',
    updatedAt: '2026-11-18T10:00:00+09:00', url: 'https://w.example/wiki/spaces/5/pages/31',
  };

  it('toEventNoteView 는 id·title·url 만 남기고, restricted 는 그것만, 없으면 undefined', () => {
    expect(toEventNoteView(card)).toEqual({ id: 31, title: '주간 회의록', url: 'https://w.example/wiki/spaces/5/pages/31' });
    expect(toEventNoteView({ restricted: true })).toEqual({ restricted: true });
    expect(toEventNoteView(null)).toBeUndefined();
    expect(toEventNoteView(undefined)).toBeUndefined();
    // 공개 주소가 없어 서버가 url 을 싣지 않으면 지어내지 않고 뺀다.
    expect(toEventNoteView({ ...card, url: undefined })).toEqual({ id: 31, title: '주간 회의록' });
    // 칸이 하나도 없는 카드는 연결 없음으로 — `note: {}` 를 내보내지 않는다.
    expect(toEventNoteView({ restricted: false })).toBeUndefined();
  });

  it('list_events 의 note 는 뷰로 줄이고(공간 등 원문 칸 없음), restricted 회차는 {restricted:true}, null 은 키를 지운다', async () => {
    const c = mockClient();
    const base = { startsAt: '2026-11-18T10:00:00+09:00', endsAt: '2026-11-18T11:00:00+09:00' };
    vi.mocked(c.listEvents).mockResolvedValue([
      { id: 1, title: 'a', ...base, note: card },
      { id: 2, title: 'b', ...base, note: { restricted: true } },
      { id: 3, title: 'c', ...base, note: null },
      { id: 4, title: 'd', ...base },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'list_events').handler({ from: '2026-11-18T00:00:00Z', to: '2026-11-19T00:00:00Z' })));
    expect(out[0].note).toEqual({ id: 31, title: '주간 회의록', url: card.url });
    expect(out[1].note).toEqual({ restricted: true });
    expect('note' in out[2]).toBe(false);
    expect('note' in out[3]).toBe(false);
    expect(JSON.stringify(out)).not.toContain('spaceName');
  });

  it('get_event 는 note 를 뷰로 줄이고, occurrenceDate 없으면 회차 없이 부른다', async () => {
    const c = mockClient();
    vi.mocked(c.getEvent).mockResolvedValue({ id: 7, title: 'x', note: card });
    const out = JSON.parse(resultText(await tool(c, 'get_event').handler({ eventId: 7 })));
    expect(c.getEvent).toHaveBeenCalledWith(7, undefined);
    expect(out.note).toEqual({ id: 31, title: '주간 회의록', url: card.url });
  });

  it('get_event 의 occurrenceDate 는 오프셋이 없으면 +09:00 을 붙여 넘긴다', async () => {
    const c = mockClient();
    vi.mocked(c.getEvent).mockResolvedValue({ id: 7, title: 'x', note: { restricted: true } });
    const out = JSON.parse(resultText(await tool(c, 'get_event').handler({ eventId: 7, occurrenceDate: '2026-11-18T10:00:00' })));
    expect(c.getEvent).toHaveBeenCalledWith(7, '2026-11-18T10:00:00+09:00');
    expect(out.note).toEqual({ restricted: true });
  });

  it('get_event 설명이 반복 일정 회차의 노트는 occurrenceDate 로 본다고 안내한다', () => {
    expect(tool(mockClient(), 'get_event').description).toMatch(/occurrenceDate.*note/);
  });

  it('link_event_note → linkEventNote(eventId, pageId, 보정된 회차) 후 {note: 뷰}', async () => {
    const c = mockClient();
    vi.mocked(c.linkEventNote).mockResolvedValue({ note: card });
    const out = JSON.parse(resultText(await tool(c, 'link_event_note').handler({ eventId: 7, pageId: 31, occurrenceDate: '2026-11-18T10:00:00' })));
    expect(c.linkEventNote).toHaveBeenCalledWith(7, 31, '2026-11-18T10:00:00+09:00');
    expect(out).toEqual({ note: { id: 31, title: '주간 회의록', url: card.url } });
  });

  it('link_event_note 는 occurrenceDate 를 안 주면(또는 null) 회차 없이 부른다', async () => {
    const c = mockClient();
    await tool(c, 'link_event_note').handler({ eventId: 7, pageId: 31 });
    expect(c.linkEventNote).toHaveBeenLastCalledWith(7, 31, undefined);
    await tool(c, 'link_event_note').handler({ eventId: 7, pageId: 31, occurrenceDate: null });
    expect(c.linkEventNote).toHaveBeenLastCalledWith(7, 31, undefined);
  });

  it('link_event_note 의 API 오류(못 읽는 노트 404·읽기 전용 409)는 그대로 올라간다', async () => {
    const c = mockClient();
    vi.mocked(c.linkEventNote).mockRejectedValue(new Error('노트를 찾을 수 없습니다'));
    await expect(tool(c, 'link_event_note').handler({ eventId: 7, pageId: 999 })).rejects.toThrow('노트를 찾을 수 없습니다');
  });

  it('link_event_note 는 pageId 가 없으면 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'link_event_note').handler({ eventId: 7 })).rejects.toThrow();
    expect(c.linkEventNote).not.toHaveBeenCalled();
  });

  it('unlink_event_note → unlinkEventNote(eventId, 보정된 회차), ok', async () => {
    const c = mockClient();
    expect(resultText(await tool(c, 'unlink_event_note').handler({ eventId: 7 }))).toBe('ok');
    expect(c.unlinkEventNote).toHaveBeenLastCalledWith(7, undefined);
    await tool(c, 'unlink_event_note').handler({ eventId: 7, occurrenceDate: '2026-11-18T01:00:00Z' });
    expect(c.unlinkEventNote).toHaveBeenLastCalledWith(7, '2026-11-18T01:00:00Z');
  });

  it('두 도구 모두 쓰기·destructive·idempotent 힌트를 단다', () => {
    const tools = buildCalendarTools(mockClient());
    for (const name of ['link_event_note', 'unlink_event_note']) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.kind).toBe('write');
      expect(t.hints).toMatchObject({ destructive: true, idempotent: true });
    }
  });

  it('list_events 설명은 external 을 안내하고 get_event 설명은 list_events 에 없는 것으로 external·myRsvpStatus 를 꼽지 않는다', () => {
    const c = mockClient();
    expect(tool(c, 'list_events').description).toContain('external');
    const detail = tool(c, 'get_event').description;
    expect(detail).not.toContain('external');
    expect(detail).not.toContain('myRsvpStatus');
  });
});
