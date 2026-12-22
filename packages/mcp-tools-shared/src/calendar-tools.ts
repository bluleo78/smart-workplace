// src/calendar-tools.ts — 캘린더 읽기 도구 2종 + 초대 응답(RSVP) + 일정 생성·수정(WP-348). 두 앱 공유(#846, #855).
// 생성·수정(참석자 추가·제거 포함)은 외부 MCP 에 직접 실행 도구로 노출하고, AI Chat 은 같은 작업을 propose_* 확인 카드로 한다
// (경로마다 도구 하나 — ai-agent 프로필에는 create_event·update_event 를 싣지 않는다). 두 경로가 참석자 해석·시간대 보정·충돌 계산을
// 이 파일의 헬퍼(resolveAttendees·resolveAttendeeToRemove·normalizeTimezone·listConflicts)로 같이 쓴다. 일정 삭제는 계속 확인 카드만 한다.
// 일정에 회의록 노트를 잇고 끊는 link_event_note·unlink_event_note(WP-1704)는 되돌릴 수 있는 쓰기라 두 경로 모두 직접 실행한다.
import { z } from 'zod';
import { dropEmpty, omitKeys } from './compact.js';
import type { SharedTool } from './mcp-tool.js';
import { findMemberByUsername } from './member-tools.js';
import { errText } from './parse.js';
import { nullAsOmitted } from './tool-definitions.js';
import type { CurrentUserClient } from './resolve.js';
import { showAsSchema } from './show-as.js';
import type { CalendarEventBody, CalendarToolClient, MemberRow, MemberToolClient } from './tool-client.js';

/**
 * 타임존 오프셋이 없는 naive datetime 에 Asia/Seoul(+09:00)을 붙인다(#393/#394).
 * 모델이 "2026-06-20T14:00:00" 처럼 오프셋 없이 보내면 서버 OffsetDateTime 파싱이 실패하므로 핸들러가 결정적으로 보정한다.
 * Z(UTC)나 ±HH:MM 이 이미 있으면 그대로 둔다. Zod 4 의 toJSONSchema 가 transform 을 지원하지 않아 스키마가 아닌 핸들러에서 적용한다.
 */
export function normalizeTimezone(val: string): string {
  if (/[Zz]$/.test(val) || /[+-]\d{2}:\d{2}$/.test(val)) return val;
  return val + '+09:00';
}

/** 확인 카드·생성 결과에 싣는 충돌 일정 — 사람이 알아볼 최소 필드만. */
export interface EventConflict {
  /** 내 일정 겹침만 있다 — 참석자 바쁨 항목(「이름 바쁨」)은 남의 일정 id 를 알리지 않으려 id 가 없다(WP-3170). */
  id?: number;
  title: string;
  startsAt: string;
  endsAt: string;
}

/** 참석자 해석 결과 — 초대할 user id(없으면 undefined)와 카드·결과 표시용 "이름(username)", 또는 교정 가능한 오류 문구. */
export type ResolvedAttendees =
  | { ids?: number[]; names: string[]; members?: { userId: number; name: string }[] }
  | { error: string };

/**
 * username 목록 → 활성 구성원(WP-3170). resolveAttendees 와 get_free_busy 가 같이 쓴다. 못 찾음·비활성은 한 번에 모아
 * 같은 문구(detail)로 돌려준다 — 두 도구의 안내가 어긋나지 않게. 입력 순서·중복 제거 기준은 username 이다.
 */
async function lookupActiveMembers(
  client: Pick<MemberToolClient, 'searchMembers'>,
  usernames: string[] | undefined,
): Promise<{ members: MemberRow[] } | { detail: string }> {
  const unique = [...new Set(usernames ?? [])];
  const found = await Promise.all(unique.map((u) => findMemberByUsername(client, u)));
  const missing = unique.filter((_, i) => !found[i]);
  const inactive = found.filter((m) => m && m.active === false).map((m) => m!.username);
  if (missing.length > 0 || inactive.length > 0) {
    const parts = [];
    if (missing.length > 0) parts.push(`찾을 수 없는 username: ${missing.join(', ')}`);
    if (inactive.length > 0) parts.push(`비활성 계정: ${inactive.join(', ')}`);
    return { detail: parts.join(' / ') };
  }
  return { members: found.map((m) => m!) };
}

/**
 * 일정 초대 참석자 username → user id(#852). 확인 카드(propose_create_event·propose_add_attendees)와 직접 실행 도구(create_event·
 * update_event 의 addAttendees)가 같이 쓴다(WP-348). 구성원 조회는 테넌트 스코프라 찾히면 곧 초대 가능한 구성원이다. 못 찾거나
 * 비활성인 이름은 한 번에 모아 돌려준다 — 하나씩 고치며 여러 번 재호출하지 않게.
 * organizerId(요청자=주최자)는 서버가 주최자로 자동 포함하고 초대 목록에선 건너뛰므로 여기서도 뺀다 — 안 빼면 카드에만 초대로 보인다.
 * 외부 이메일 참석자는 지원하지 않는다(서버 CalendarEventRequest 가 user id 만 받는다).
 */
export async function resolveAttendees(
  client: Pick<MemberToolClient, 'searchMembers'>,
  usernames: string[] | undefined,
  organizerId: number,
): Promise<ResolvedAttendees> {
  const looked = await lookupActiveMembers(client, usernames);
  if ('detail' in looked) {
    return {
      error: `오류: 참석자를 확정하지 못했습니다(${looked.detail}). search_members 로 정확한 username 을 확인하세요. 외부 이메일 참석자는 지원하지 않습니다.`,
    };
  }
  const members = looked.members.filter((m) => m.userId !== organizerId);
  // 초대할 사람이 없으면 ids 를 비워(undefined) 호출부가 조건 없이 그대로 싣게 한다.
  // members(id·이름)는 겹침 확인이 「이름 바쁨」 표시를 만들 때 쓴다(WP-3170) — names 의 "이름(username)" 과 다르다.
  return {
    ids: members.length > 0 ? members.map((m) => m.userId) : undefined,
    names: members.map((m) => `${m.name}(${m.username})`),
    members: members.length > 0 ? members.map((m) => ({ userId: m.userId, name: m.name })) : undefined,
  };
}

/** 초대할 사람이 주최자 본인뿐일 때의 오류 — 참석자 추가 카드와 update_event 가 같은 문구를 쓴다. */
export const NO_ATTENDEE_TO_ADD = '오류: 초대할 참석자가 없습니다(주최자 본인은 이미 참석자입니다).';

/**
 * 참석자에서 뺄 username → 구성원(#856). propose_remove_attendee 와 update_event 의 removeAttendees 가 같이 쓴다(WP-348).
 * 비활성 계정도 뺄 수 있어야 하므로 활성 여부는 보지 않는다(초대와 다르다). 서버는 주최자 본인 제거를 조용히 무시하므로 여기서 막는다 —
 * 아무 효과 없는 변경을 성공처럼 보이지 않게.
 */
export async function resolveAttendeeToRemove(
  client: Pick<MemberToolClient, 'searchMembers'>,
  username: string,
  organizerId: number,
): Promise<{ member: MemberRow } | { error: string }> {
  const member = await findMemberByUsername(client, username);
  if (!member) {
    return {
      error: `오류: username='${username}' 인 구성원을 찾을 수 없습니다. search_members 로 대상을 다시 찾아 정확한 username 을 확인하세요.`,
    };
  }
  if (member.userId === organizerId) return { error: '오류: 주최자 본인은 참석자에서 제거할 수 없습니다.' };
  return { member };
}

/**
 * [from,to) 와 겹치는 일정을 충돌 표시 형태로 조회한다(#395). listEvents 는 기간과 겹치는 일정을 돌려주므로 결과가 곧 충돌이다.
 * 확인 카드(propose_create_event)와 create_event 가 같이 쓴다. 내 일정 조회 실패 처리(fail-open)는 호출부가 정한다.
 * attendees 가 있으면 그 사람들의 바쁜 구간을 `{이름} 바쁨`·`{이름} 미정`(id 없음 — 남의 일정 제목·id 는 알리지 않는다)으로 뒤에 붙인다(WP-3170).
 * 참석자 조회 실패는 삼키고 내 일정 겹침만 돌려준다(fail-open) — 참고 정보라 일정 만들기·제안을 막지 않는다.
 */
export async function listConflicts(
  client: Pick<CalendarToolClient, 'listEvents' | 'getFreeBusy'>,
  from: string,
  to: string,
  attendees?: { userId: number }[],
): Promise<EventConflict[]> {
  // 내 일정과 참석자 바쁨은 서로 기다릴 까닭이 없어 함께 조회한다. 참석자 쪽 실패만 null 로 삼키고(fail-open) 내 일정 실패는 호출부로 올린다.
  const [events, freeBusy] = await Promise.all([
    client.listEvents(from, to),
    attendees?.length
      ? client.getFreeBusy(attendees.map((a) => a.userId), from, to).catch(() => null)
      : Promise.resolve(null),
  ]);
  const mine: EventConflict[] = events.map(({ id, title, startsAt, endsAt }) => ({ id, title, startsAt, endsAt }));
  if (!freeBusy) return mine;
  // 참석자마다 한 줄로 합친다 — 한 사람이 창 안에서 여러 구간 바쁘면 같은 이름이 여러 번 보이고 겹침 건수가 부풀기 때문이다.
    // 시각은 첫 구간 시작~마지막 구간 끝, 한 구간이라도 바쁨이면 「바쁨」, 모두 미정이면 「미정」.
  // 조회 창이 곧 제안 시간이라, 창 안에 바쁜 구간이 하나라도 있으면 그 사람은 겹친다 — 합쳐도 거짓 겹침이 생기지 않는다.
  const theirs: EventConflict[] = freeBusy.users
    .filter((u) => u.busy.length > 0)
    .map((u) => ({
      title: `${u.name} ${u.busy.some((b) => b.kind === 'BUSY') ? '바쁨' : '미정'}`,
      startsAt: u.busy[0].start,
      endsAt: u.busy[u.busy.length - 1].end,
    }));
  return [...mine, ...theirs];
}

/** 서버 AttendeeResponse 중 뷰가 읽는 필드 — userId·invitedByUserId 는 숫자 사용자 ID 라 뷰에서 뺀다. */
interface AttendeeRaw {
  userId?: number | null;
  username?: string | null;
  name?: string | null;
  invitedByUserId?: number | null;
  [key: string]: unknown;
}

/** 서버 EventNoteRef(WP-1701) 중 뷰가 읽는 필드 — 공간·고친 사람·고친 때는 뷰에 싣지 않는다. */
interface EventNoteRaw {
  restricted?: boolean;
  pageId?: number | null;
  title?: string | null;
  url?: string | null;
  [key: string]: unknown;
}

/**
 * 일정에 이어진 노트 카드 → LLM 뷰(WP-1704). 읽을 수 있으면 { id(pageId), title, url } 만 — get_wiki_page 로 이어 읽을 id 와
 * 사람에게 보일 제목·주소면 충분하고, 공간·고친 사람·고친 때는 토큰만 쓴다. url 은 서버가 만든 값만 쓴다(공개 주소가 없으면 빠진다 —
 * 주소를 지어내지 않는다). 읽을 수 없는 노트는 { restricted: true } 만. 연결이 없으면(null·undefined) undefined 라 키가 생기지 않는다.
 */
export function toEventNoteView(note: unknown): Record<string, unknown> | undefined {
  if (note == null || typeof note !== 'object') return undefined;
  const n = note as EventNoteRaw;
  if (n.restricted) return { restricted: true };
  // 칸이 하나도 없는 카드(부분 응답 등)는 연결이 없는 것으로 본다 — `note: {}` 를 내보내면 id 없는 연결로 읽힌다.
  const view = dropEmpty({ id: n.pageId, title: n.title, url: n.url });
  return Object.keys(view).length > 0 ? view : undefined;
}

/** 일정 행·상세의 note 칸을 뷰로 바꾼다 — 연결이 없으면 note 키를 지운다(WP-1704). list_events 와 toEventView 가 같이 쓴다. */
function withNoteView<T extends Record<string, unknown>>(event: T): Record<string, unknown> {
  if (!('note' in event)) return event;
  const { note, ...rest } = event;
  const view = toEventNoteView(note);
  return view ? { ...rest, note: view } : rest;
}

/**
 * 일정 상세 응답 → LLM 뷰(#833, WP-353). 참석자의 숫자 userId·invitedByUserId 를 내보내지 않는다.
 * 초대한 사람(invitedByUserId)은 같은 응답의 참석자 목록에서 username·name 을 찾아 `invitedBy` 로 바꾼다 — 추가 조회 없이 풀린다
 * (초대자는 보통 주최자라 참석자에 들어 있다). 목록에 없으면(예: 참석자에서 빠진 사람) 생략한다. 본인이 본인을 초대한 경우(주최자)도 생략한다.
 * 참석자가 없는 응답(생성 직후)은 참석자 가공만 건너뛴다.
 * 크기 정리(WP-353): UI 표시용 색(color·effectiveColor)·캘린더 id(calendarId)·생성 시각·외부 동기화 식별자(iCalUid)와 참석자 총원
 * (attendees 로 센다)를 빼고 값이 없는 키(null 설명·장소·반복 규칙·참석자의 externalEmail 등)를 지운다. 키가 없으면 값이 없는 것이다.
 * 반복 일정 수정에 쓰는 masterEventId·occurrenceDate 와 myRsvpStatus·myRole·external 은 그대로 둔다.
 * 이어진 노트(note)는 toEventNoteView 로 줄인다(WP-1704).
 */
export function toEventView<T extends { attendees?: AttendeeRaw[] | null }>(input: T): Record<string, unknown> {
  const event = input as T & Record<string, unknown>;
  const base = withNoteView(
    dropEmpty(omitKeys(event, 'color', 'effectiveColor', 'calendarId', 'createdAt', 'iCalUid', 'attendees', 'attendeeCount')),
  );
  if (!Array.isArray(event.attendees)) {
    // 참석자 목록이 없는 응답은 총원을 알려 주는 attendeeCount 가 유일한 단서라 되돌려 둔다.
    return event.attendeeCount !== undefined ? { ...base, attendeeCount: event.attendeeCount } : base;
  }
  const people = new Map<number, { username: string | null; name: string | null }>();
  for (const a of event.attendees) {
    if (a.userId != null) people.set(a.userId, { username: a.username ?? null, name: a.name ?? null });
  }
  const attendees = event.attendees.map(({ userId, invitedByUserId, ...rest }) => {
    const inviter = invitedByUserId != null && invitedByUserId !== userId ? people.get(invitedByUserId) : undefined;
    return dropEmpty(inviter ? { ...rest, invitedBy: inviter } : rest);
  });
  return { ...base, attendees };
}

/** 캘린더 도구가 쓰는 클라이언트 — 참석자 username 해석(searchMembers)과 주최자(호출자) 확인(getMe)이 더 필요하다. */
export type CalendarToolsClient = CalendarToolClient & Pick<MemberToolClient, 'searchMembers'> & CurrentUserClient;

/** get_event 응답에서 update_event 가 읽는 필드 — 생략한 필드를 현재 값으로 채우고, 참석자 변경을 미리 검증한다. */
interface EventDetail {
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  location: string | null;
  color: string | null;
  reminderMinutes: number | null;
  recurrenceRule: string | null;
  attendees?: { userId: number | null; username?: string | null; name?: string | null; invitedByUserId?: number | null }[] | null;
}

// WP-2928: 일정 표시 형식 — 값 목록·타입·스키마는 show-as.ts 한 곳에 있고, 기존 import 경로가 깨지지 않게 여기서 다시 내보낸다.
// 도구 설명에는 값의 뜻을 영어로 적는다(파일의 다른 설명과 같다). 뜻풀이는 create·update 가 같이 쓴다.
export { SHOW_AS_VALUES, showAsSchema, type ShowAs } from './show-as.js';

export const listEventsInput = z.object({ from: z.string().min(1), to: z.string().min(1) });
// WP-3170: 참석자 바쁨 조회 — 서버 한도(1~30명)와 같게 usernames 를 막는다. 구간 31일 이하는 서버가 400 으로 검증한다.
export const getFreeBusyInput = z.object({
  usernames: z.array(z.string().min(1)).min(1).max(30),
  from: z.string().min(1),
  to: z.string().min(1),
  excludeEventId: nullAsOmitted(z.number().int().positive()),
});
// occurrenceDate(WP-1704): 반복 일정 회차의 노트를 보려면 필요하다 — 서버는 회차 없이 마스터를 주면 note 를 싣지 않는다.
// get_event·unlink_event_note 가 같이 쓰고 link_event_note 가 pageId 를 더한다.
const eventOccurrenceInput = z.object({ eventId: z.number().int().positive(), occurrenceDate: nullAsOmitted(z.string().min(1)) });
export const getEventInput = eventOccurrenceInput;
// WP-1704: 일정(반복이면 그 회차)에 노트 잇기·끊기. occurrenceDate 는 update_event 와 같이 회차의 원래 시작 시각(list_events 값).
export const linkEventNoteInput = eventOccurrenceInput.extend({ pageId: z.number().int().positive() });
export const unlinkEventNoteInput = eventOccurrenceInput;
// 서버 RsvpRequest.status 는 @NotNull 이 없어 null 이 통과한다 — 도구에서 필수 enum 으로 막는다.
export const rsvpEventInput = z.object({
  eventId: z.number().int().positive(),
  status: z.enum(['ACCEPTED', 'DECLINED', 'TENTATIVE']),
});

// WP-348: 일정 생성 — 확인 카드 propose_create_event 입력(summary 제외)에 알림 여부(notify)를 더했다.
// calendarId 는 받지 않는다 — 서버가 사용자의 새 일정 기본 캘린더(WP-2169)로 해석한다. 없거나 쓸 수 없으면 Works 캘린더.
// 기본이 Outlook(M365) 캘린더면 거기에 만든다. 확인 카드(propose_create_event)는 아직 항상 Works 캘린더(#548).
export const createEventInput = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(10000).optional(), // API 상한과 같다(WP-543)
  startsAt: z.string().min(1), // ISO-8601, 핸들러에서 타임존 보정
  endsAt: z.string().min(1),
  allDay: z.boolean().default(false),
  location: z.string().max(200).optional(),
  reminderMinutes: z.number().int().min(0).max(40320).optional(), // 상한 4주 — 서버와 같은 한도(WP-799)
  recurrenceRule: z.string().max(500).optional(),
  attendees: z.array(z.string().min(1)).optional(), // 초대할 구성원 username(주최자 본인은 넣지 않는다)
  showAs: showAsSchema.optional(), // WP-2928: 표시 형식 — 생략하면 서버 기본 busy
  notify: z.boolean().default(true), // 노출 기준 N — 초대 알림을 보낼지
});

// WP-348: 일정 수정 + 참석자 추가·제거(도구 수 원칙으로 한 도구에 합쳤다). 일정 필드는 부분 수정이다:
// 생략(또는 title·startsAt·endsAt·allDay 의 null)은 현재 값 유지, 비울 수 있는 필드의 null 은 비움(update_issue 의 parent 와 같은 규칙).
// null 이 "유지" 인 입력은 nullAsOmitted — 외부 MCP 정의에서는 null 갈래를 숨긴다(WP-340 웨이브 5). 비움에 쓰는 null 은 그대로 보인다.
const nullableToClear = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional();
export const updateEventInput = z.object({
  eventId: z.number().int().positive(),
  scope: z.enum(['THIS', 'THIS_AND_FOLLOWING', 'ALL']).default('ALL'),
  occurrenceDate: nullAsOmitted(z.string().min(1)), // ISO-8601, 반복 일정의 대상 회차 시작시각
  title: nullAsOmitted(z.string().min(1).max(200)),
  description: nullableToClear(z.string().max(10000)), // API 상한과 같다(WP-543)
  startsAt: nullAsOmitted(z.string().min(1)),
  endsAt: nullAsOmitted(z.string().min(1)),
  allDay: nullAsOmitted(z.boolean()),
  location: nullableToClear(z.string().max(200)),
  color: nullableToClear(z.string().max(32)),
  reminderMinutes: nullableToClear(z.number().int().min(0).max(40320)), // 상한 4주(WP-799)
  recurrenceRule: nullableToClear(z.string().max(500)),
  showAs: nullAsOmitted(showAsSchema), // WP-2928: 생략(또는 null)은 현재 값 유지 — 비울 수 없는 값이라 nullableToClear 를 쓰지 않는다
  addAttendees: nullAsOmitted(z.array(z.string().min(1))), // 초대할 구성원 username
  removeAttendees: nullAsOmitted(z.array(z.string().min(1))), // 뺄 참석자 username
  notify: z.boolean().default(true), // 새 참석자에게 초대 알림을 보낼지
});

/** list_events 가 돌려주는 설명 길이 상한 — M365 동기화 일정의 설명은 본문 전체(최대 1만 자)라 목록에 그대로 실으면 토큰이 낭비된다. */
const LIST_DESCRIPTION_MAX = 300;

/** 목록용 설명 줄이기 — 상한을 넘으면 잘라 "…" 를 붙인다(null 은 그대로). 서로게이트 쌍을 가르지 않는다. 전문은 get_event. */
function shortenDescription(description: unknown): unknown {
  if (typeof description !== 'string' || description.length <= LIST_DESCRIPTION_MAX) return description;
  let cut = LIST_DESCRIPTION_MAX;
  const code = description.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1; // 이모지 등 쌍의 앞 반쪽만 남기지 않는다
  return description.slice(0, cut) + '…';
}

/** 선택 회차 시각 보정 — 없거나 null 이면 undefined(쿼리에 싣지 않는다), 오프셋이 없으면 +09:00(WP-1704). */
function occurrenceOf(v: string | null | undefined): string | undefined {
  return v != null ? normalizeTimezone(v) : undefined;
}

/** 캘린더 도구(list_events/get_event/rsvp_event/create_event/update_event/link_event_note/unlink_event_note). */
export function buildCalendarTools(client: CalendarToolsClient): SharedTool[] {
  return [
    {
      name: 'list_events',
      app: 'calendar',
      kind: 'read',
      description:
        'Lists my calendar (캘린더) events overlapping [from, to) (ISO-8601; no offset = +09:00; from ≤ to, at most 366 days — split longer spans). Recurring: one item per occurrence ' +
        '(masterEventId, occurrenceDate). id = eventId of other calendar tools. description cut to 300 chars (full: get_event). ' +
        'note = linked meeting note (id = pageId). external = synced from an external calendar.',
      inputSchema: listEventsInput,
      async handler(args) {
        const { from, to } = listEventsInput.parse(args);
        const events = await client.listEvents(normalizeTimezone(from), normalizeTimezone(to));
        return JSON.stringify(
          events.map((e) => withNoteView('description' in e ? { ...e, description: shortenDescription(e.description) } : e)),
        );
      },
    },
    {
      name: 'get_free_busy',
      app: 'calendar',
      kind: 'read',
      description:
        'Busy/tentative slots of members (no titles). usernames from search_members, max 30; window max 31 days. Use before proposing a time.',
      inputSchema: getFreeBusyInput,
      async handler(args) {
        const { usernames, from, to, excludeEventId } = getFreeBusyInput.parse(args);
        // username → userId. 못 찾음·비활성은 resolveAttendees 와 같은 문구로 한 번에 알린다(주최자 제외 없음 — 내 바쁨도 볼 수 있다).
        const looked = await lookupActiveMembers(client, usernames);
        if ('detail' in looked) {
          throw new Error(`오류: 대상을 확정하지 못했습니다(${looked.detail}). search_members 로 정확한 username 을 확인하세요.`);
        }
        const ids = looked.members.map((m) => m.userId);
        const raw = await client.getFreeBusy(ids, normalizeTimezone(from), normalizeTimezone(to), excludeEventId ?? undefined);
        // userId 는 응답에서 뺀다 — 에이전트에는 username 만 보인다.
        return JSON.stringify({ users: raw.users.map(({ username, name, busy }) => ({ username, name, busy })) });
      },
    },
    {
      name: 'get_event',
      app: 'calendar',
      kind: 'read',
      description:
        'Returns one event by eventId that I organize or am invited to (else not found), adding what list_events lacks: attendees, ' +
        'myRole. Recurring: occurrenceDate (from list_events) shows ' +
        "that occurrence's note.",
      inputSchema: getEventInput,
      async handler(args) {
        const { eventId, occurrenceDate } = getEventInput.parse(args);
        const raw = await client.getEvent(eventId, occurrenceOf(occurrenceDate));
        return JSON.stringify(toEventView(raw as EventDetail));
      },
    },
    {
      name: 'rsvp_event',
      app: 'calendar',
      kind: 'write',
      // 응답을 덮어쓰고, 다시 불러도 주최자 알림이 또 쌓이므로 멱등이 아니다.
      hints: { destructive: true, idempotent: false },
      description:
        'Answers my event invitation (changeable later). Not found if I am not invited; externally synced events must be answered there. ' +
        'Notifies the organizer.',
      inputSchema: rsvpEventInput,
      async handler(args) {
        const { eventId, status } = rsvpEventInput.parse(args);
        await client.rsvpEvent(eventId, status);
        return 'ok';
      },
    },
    {
      name: 'create_event',
      app: 'calendar',
      kind: 'write',
      // 새 일정을 추가만 한다. 같은 인자로 다시 부르면 일정이 하나 더 생기고 초대 알림도 다시 가므로 멱등이 아니다(중복 방지 키 없음).
      // 생성 대상은 사용자의 새 일정 기본 캘린더라, 그것이 Outlook 캘린더면 M365 에도 쓴다(WP-2169).
      hints: { destructive: false, idempotent: false },
      description:
        'Creates an event in my default new-event calendar (Works, or Outlook if I set it: written to M365); each call creates a new one. startsAt/endsAt: ISO-8601 with offset (none = +09:00). ' +
        'showAs: how the slot shows me, default busy. ' +
        'attendees: member usernames from search_members (not me, no emails); notify:false skips Works notifications (Outlook still emails). recurrenceRule (always Works calendar): ' +
        'RFC 5545 RRULE. Returns {event, conflicts?}; conflicts = my events and attendees\' busy slots in that slot (not blocking).',
      inputSchema: createEventInput,
      async handler(args) {
        const { attendees, notify, ...fields } = createEventInput.parse(args);
        // 참석자 username → user id. 확정 못 하면 만들지 않고 교정 가능한 사유를 돌려준다(확인 카드와 같은 해석).
        // 주최자(=호출자)를 빼려면 호출자 id 가 필요하다 — 참석자가 있을 때만 조회한다.
        let attendeeUserIds: number[] | undefined;
        let conflictAttendees: { userId: number }[] | undefined;
        if (attendees?.length) {
          const resolved = await resolveAttendees(client, attendees, (await client.getMe()).id);
          if ('error' in resolved) throw new Error(resolved.error);
          attendeeUserIds = resolved.ids;
          conflictAttendees = resolved.members;
        }
        const startsAt = normalizeTimezone(fields.startsAt);
        const endsAt = normalizeTimezone(fields.endsAt);
        // 충돌은 만들기 전에 조회한다 — 만든 뒤면 새 일정 자신이 충돌로 잡힌다. 조회 실패는 생성을 막지 않는다(fail-open, 카드와 같다).
        let conflicts: EventConflict[] = [];
        try {
          conflicts = await listConflicts(client, startsAt, endsAt, conflictAttendees);
        } catch {
          // fail-open: 충돌 정보 없이 진행한다.
        }
        const event = await client.createEvent({ ...fields, startsAt, endsAt, attendeeUserIds }, { notify });
        const eventView = toEventView(event as EventDetail);
        return JSON.stringify(conflicts.length > 0 ? { event: eventView, conflicts } : { event: eventView });
      },
    },
    {
      name: 'update_event',
      app: 'calendar',
      kind: 'write',
      // 기존 값을 덮어쓰고 참석자를 뺄 수 있다. 같은 인자로 다시 불러도 이후 회차 수정(THIS_AND_FOLLOWING)은 시리즈를 또 나누고
      // 참석자 추가는 오류가 나므로 멱등이 아니다. M365 에서 동기화된 내 일정은 수정·참석자 변경이 그 캘린더로 전송된다(openWorld).
      hints: { destructive: true, idempotent: false, openWorld: true },
      description:
        'Updates an event I organize and/or its attendees; only given fields change; null clears (recurrenceRule:null ends ' +
        'recurrence). showAs: omit to keep. ' +
        'Recurring: scope ALL; THIS/THIS_AND_FOLLOWING need occurrenceDate (from list_events) plus that ' +
        "occurrence's startsAt/endsAt for field changes. addAttendees/removeAttendees: member usernames (not the organizer, no emails), " +
        'whole series; notify:false skips in-app invitations (external calendars may still email). M365-synced events change there too. Steps ' +
        'save separately ({ok, results}); attendee steps skip if fields fail.',
      inputSchema: updateEventInput,
      async handler(args) {
        const p = updateEventInput.parse(args);
        const { eventId, scope, notify } = p;
        const add = p.addAttendees ?? [];
        const remove = p.removeAttendees ?? [];
        const fieldKeys = [
          'title', 'description', 'startsAt', 'endsAt', 'allDay', 'location', 'color', 'reminderMinutes', 'recurrenceRule', 'showAs',
        ] as const;
        // title·startsAt·endsAt·allDay·showAs 는 비울 수 없어 null 을 생략으로 본다(showAs 는 WP-2928). 나머지는 null 도 변경(비움)이다.
        const keepOnNull = new Set<string>(['title', 'startsAt', 'endsAt', 'allDay', 'showAs']);
        const changesFields = fieldKeys.some((k) => (keepOnNull.has(k) ? p[k] != null : p[k] !== undefined));
        if (!changesFields && add.length === 0 && remove.length === 0) {
          throw new Error('바꿀 내용이 없습니다. 일정 필드나 addAttendees·removeAttendees 중 하나 이상을 주세요.');
        }

        // 1) 쓰기 전에 모두 검증·해석한다 — 오타 하나로 일정이 반쯤만 바뀌지 않게(update_issue 와 같은 순서).
        const cur = (await client.getEvent(eventId)) as EventDetail;
        const startsAt = p.startsAt != null ? normalizeTimezone(p.startsAt) : undefined;
        const endsAt = p.endsAt != null ? normalizeTimezone(p.endsAt) : undefined;
        // 반복 일정의 회차 수정에 마스터 시각을 채우면 그 회차가 시리즈 첫 회 시각으로 옮겨진다 — 회차 시각은 호출자가 줘야 한다.
        if (changesFields && scope !== 'ALL' && cur.recurrenceRule && (startsAt === undefined || endsAt === undefined)) {
          throw new Error('반복 일정의 THIS·THIS_AND_FOLLOWING 수정은 그 회차의 startsAt 과 endsAt 을 함께 주세요.');
        }
        const overlap = add.filter((u) => remove.includes(u));
        if (overlap.length > 0) throw new Error(`같은 사람을 추가하면서 제거할 수 없습니다: ${overlap.join(', ')}`);

        const organizerId = add.length > 0 || remove.length > 0 ? (await client.getMe()).id : undefined;
        const current = new Map((cur.attendees ?? []).filter((a) => a.userId != null).map((a) => [a.userId as number, a]));
        let addIds: number[] | undefined;
        if (add.length > 0) {
          const resolved = await resolveAttendees(client, add, organizerId!);
          if ('error' in resolved) throw new Error(resolved.error);
          if (!resolved.ids) throw new Error(NO_ATTENDEE_TO_ADD);
          // 확인 카드 사전검증(validateAttendeesAddable)과 같은 판정 — 이미 참석 중이면 행은 그대로이고 초대 알림만 다시 간다.
          const already = resolved.ids.filter((id) => current.has(id)).map((id) => current.get(id)!.username ?? String(id));
          if (already.length > 0) throw new Error(`이미 이 일정의 참석자입니다: ${already.join(', ')}`);
          addIds = resolved.ids;
        }
        const removeMembers: MemberRow[] = [];
        for (const username of [...new Set(remove)]) {
          const r = await resolveAttendeeToRemove(client, username, organizerId!);
          if ('error' in r) throw new Error(r.error);
          // 확인 카드 사전검증(validateAttendeeRemovable)과 같은 판정 — 참석자가 아니면 서버는 조용히 아무것도 하지 않는다.
          if (!current.has(r.member.userId)) throw new Error(`이 일정의 참석자가 아닙니다: ${username}`);
          removeMembers.push(r.member);
        }

        // 2) 단계별 실행 — 각 단계 독립, 결과를 구조화해 돌려준다.
        const results: Record<string, string> = {};
        const run = async (key: string, fn: () => Promise<unknown>) => {
          try {
            await fn();
            results[key] = 'ok';
          } catch (e) {
            results[key] = `failed: ${errText(e)}`;
          }
        };
        if (changesFields) {
          // 서버 수정은 전체 교체라 생략한 필드를 현재 값으로 채워 보낸다(참석자는 싣지 않는다 — 서버가 거절한다).
          // showAs 는 현재 값으로 채우지 않으므로(WP-2928) pick 대상에서 뺀다 — EventDetail 에도 싣지 않는다.
          const pick = <K extends Exclude<(typeof fieldKeys)[number], 'showAs'>>(k: K) => (p[k] !== undefined ? p[k] : cur[k]);
          const body: CalendarEventBody = {
            title: p.title ?? cur.title,
            description: pick('description'),
            startsAt: startsAt ?? cur.startsAt,
            endsAt: endsAt ?? cur.endsAt,
            allDay: p.allDay ?? cur.allDay,
            location: pick('location'),
            color: pick('color'),
            reminderMinutes: pick('reminderMinutes'),
            recurrenceRule: pick('recurrenceRule'),
            // WP-2928: 표시 형식은 호출자가 줬을 때만 싣는다. 생략하면 서버가 저장된 값을 그대로 둔다 — cur 는 회차 날짜 없이 읽은
            // 마스터 값이라 거기서 채우면 THIS 수정이 회차 자신의 값을 덮고, 외부(Outlook)에서 온 NULL(알 수 없음)에 busy 가 박힌다.
            ...(p.showAs != null ? { showAs: p.showAs } : {}),
          };
          const occurrenceDate = occurrenceOf(p.occurrenceDate);
          await run('fields', () => client.updateEvent(eventId, body, { scope, occurrenceDate }));
        }
        // 필드 수정이 실패했으면 참석자 변경을 하지 않는다 — 초대 알림은 되돌릴 수 없어, 시각이 안 바뀐 일정의 초대가 나가면 안 된다.
        const fieldsFailed = results.fields !== undefined && results.fields !== 'ok';
        const attendeeStep = (key: string, fn: () => Promise<unknown>) =>
          fieldsFailed ? ((results[key] = 'skipped: fields failed'), Promise.resolve()) : run(key, fn);
        if (addIds) await attendeeStep('addAttendees', () => client.addEventAttendees(eventId, addIds, { notify }));
        for (const m of removeMembers) {
          await attendeeStep(`removeAttendee:${m.username}`, () => client.removeEventAttendee(eventId, m.userId));
        }
        const ok = Object.values(results).every((v) => v === 'ok');
        return JSON.stringify({ ok, results });
      },
    },
    {
      name: 'link_event_note',
      app: 'calendar',
      kind: 'write',
      // 이미 이어진 노트를 바꾸므로 destructive. 같은 인자로 다시 부르면 같은 상태라 멱등. 연결은 앱 안에만 저장된다(외부 캘린더에 안 간다).
      hints: { destructive: true, idempotent: true, openWorld: false },
      description:
        "Sets a wiki page (pageId) as an event's meeting note, replacing any; recurring: per occurrence (occurrenceDate as in " +
        'update_event). Unreadable page = not found. To write minutes: create the page, then link it.',
      inputSchema: linkEventNoteInput,
      async handler(args) {
        const { eventId, occurrenceDate, pageId } = linkEventNoteInput.parse(args);
        // 권한·404·409(읽기 전용 외부 일정)·400(취소된 회차)은 API 오류가 그대로 도구 오류로 올라간다.
        const res = await client.linkEventNote(eventId, pageId, occurrenceOf(occurrenceDate));
        return JSON.stringify(dropEmpty({ note: toEventNoteView(res?.note) }));
      },
    },
    {
      name: 'unlink_event_note',
      app: 'calendar',
      kind: 'write',
      // 연결을 지우므로 destructive, 이미 끊긴 상태에서 다시 불러도 같은 결과라 멱등. 노트 자체는 지우지 않는다.
      hints: { destructive: true, idempotent: true, openWorld: false },
      description:
        "Unlinks an event's meeting note (occurrenceDate as in link_event_note); the page is kept.",
      inputSchema: unlinkEventNoteInput,
      async handler(args) {
        const { eventId, occurrenceDate } = unlinkEventNoteInput.parse(args);
        await client.unlinkEventNote(eventId, occurrenceOf(occurrenceDate));
        return 'ok';
      },
    },
  ];
}
