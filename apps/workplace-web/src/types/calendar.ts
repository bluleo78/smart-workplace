// 캘린더 일정 — 백엔드 DTO 1:1.
import type { IssueStatus } from './issue'

export type CalendarViewType = 'month' | 'workweek' | 'week' | 'day' | 'agenda'

// 반복 일정 편집/삭제 적용 범위 (이슈 #111)
// THIS = 이 회차만, THIS_AND_FOLLOWING = 이후 모든 회차, ALL = 전체 시리즈
export type EditScope = 'THIS' | 'THIS_AND_FOLLOWING' | 'ALL'

// 참석자 RSVP 응답 상태 (이슈 #489)
export type RsvpStatus = 'NEEDS_ACTION' | 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'

// 참석자 역할 — ORGANIZER(주최자) | ATTENDEE(참석자)
export type AttendeeRole = 'ORGANIZER' | 'ATTENDEE'

// 온라인 회의 공급자 — 서버 OnlineMeeting.provider 와 같은 값. 알 수 없는 주소는 OTHER
export type OnlineMeetingProvider = 'TEAMS' | 'MEET' | 'ZOOM' | 'OTHER'

/** 일정 참석자 (GET /events/{id} 에서만 반환) */
export interface Attendee {
  userId: number | null // 외부 참석자는 null
  username: string | null
  name: string
  kind: 'HUMAN' | 'AGENT' | 'EXTERNAL'
  role: AttendeeRole
  rsvpStatus: RsvpStatus
  invitedByUserId: number | null
  externalEmail: string | null
}

// 일정(회차)에 이은 회의록 노트 카드(WP-1701). restricted=true 면 볼 수 없는 노트라 다른 필드가 없다(pageId 도 없음).
export type EventNoteRef = {
  restricted: boolean
  pageId?: number
  title?: string
  spaceId?: number
  spaceName?: string
  /** 한 번도 고치지 않은 새 노트는 없다 */
  updatedByName?: string | null
  updatedAt?: string
}

/** 노트에 이어진 일정 한 건(WP-1703) — occurrenceDate 는 반복 회차의 UTC ISO, 단일 일정이면 null */
export interface NoteLinkedEvent {
  eventId: number
  occurrenceDate: string | null
  /** 「이 회차만」 옮긴 회차면 그 override 일정 id(WP-1703) — 딥링크는 마스터 대신 이 id 로 그 회차를 연다. 아니면 null */
  overrideEventId: number | null
  title: string
  startsAt: string
  endsAt: string
  allDay: boolean
  attendeeCount: number
}

/** 노트에 이어진 일정 목록 응답(WP-1703) — 서버 NoteLinkedEventsResponse 와 같은 모양. */
export interface NoteLinkedEventsResponse {
  items: NoteLinkedEvent[]
}

/** 노트 연결 조회·잇기 응답 — note=null 은 연결 없음 */
export type EventNoteLink = { note: EventNoteRef | null }

/**
 * 일정 표시 형식(WP-2928) — 이 시간대를 달력에서 어떻게 보이게 할지. Outlook(Graph showAs)과 같은 다섯 값.
 * 기본은 busy. free·workingElsewhere·tentative·busy·oof 순서가 선택지 순서다.
 */
export const SHOW_AS_VALUES = ['free', 'workingElsewhere', 'tentative', 'busy', 'oof'] as const
export type ShowAs = (typeof SHOW_AS_VALUES)[number]
/** 표시 형식을 주지 않았거나 서버가 비워 둔 일정을 읽는 기본 — 폼 초기값·「없음」 판정이 같은 값을 쓴다. */
export const DEFAULT_SHOW_AS: ShowAs = 'busy'

export interface CalendarEvent {
  id: number
  title: string
  description: string | null
  startsAt: string // ISO (UTC)
  endsAt: string // ISO (UTC)
  allDay: boolean
  location: string | null
  color: string | null
  calendarId: number
  calendarName: string | null
  effectiveColor: string
  // 시작 N분 전 리마인더(분). null = 알림 없음 (이슈 #110)
  reminderMinutes: number | null
  // RRULE 문자열(반복 규칙). null = 반복 없음 (이슈 #111)
  recurrenceRule: string | null
  // 반복 마스터 일정 id. null = 단일/마스터 자체 (이슈 #111)
  masterEventId?: number | null
  // 가상 occurrence 의 시작 시각(ISO, 불투명 문자열로 취급 — 가공 금지) (이슈 #111)
  occurrenceDate?: string | null
  // 이은 회의록 노트(WP-1701) — 목록·단건 응답에 실리지만 웹 일정 창은 전용 GET 으로 읽는다
  note?: EventNoteRef | null
  createdAt: string
  updatedAt: string
  // 참석자 카운트 (주최자 포함). 목록/상세 모두 반환. (이슈 #489)
  attendeeCount?: number
  // 현재 사용자의 RSVP 상태. 참석자가 아니면 null. (이슈 #489)
  myRsvpStatus?: RsvpStatus | null
  // 참석자 목록 — GET /events/{id} 에서만 채워짐. (이슈 #489)
  attendees?: Attendee[] | null
  // 외부 동기화 일정 여부(GET 에서만). true 면 참석자/RSVP 읽기 전용. (#547)
  external?: boolean
  // 현재 사용자의 참석자 역할(GET 에서만). 'ORGANIZER' 면 참석자 편집 가능. (#547)
  myRole?: string | null
  // 온라인 회의 참가 정보(WP-710). 서버가 채운다 — M365 onlineMeeting.joinUrl 이 있으면 그것, 없으면 설명·장소에서 찾은 첫 회의 링크.
  // 회의가 아니면 null/없음. 상세 화면의 「회의 참가」 버튼이 이 값으로 그려진다.
  onlineMeeting?: { provider: OnlineMeetingProvider; joinUrl: string } | null
  // 이 일정에 붙은 태그 — 현재 사용자 것만(태그는 사람마다). 없으면 빈 배열로 본다. (WP-714)
  tags?: CalendarTagRef[]
  // 태그를 붙이고 뗄 수 있는지. 앱 일정은 true, M365 일정은 내 사서함의 쓸 수 있는 달력 사본일 때만 true
  // (바꾸면 Outlook 범주에도 써 넣는다 — WP-716). 공유받은 읽기 전용 달력은 false. 없으면 false 로 본다. (WP-714)
  tagsEditable?: boolean
  // 태그가 Outlook 범주와 이어진 M365 일정이면 범주가 붙는 단위 — 'EVENT'(이 일정) | 'SERIES'(반복 회의 전체). 앱 일정은 null/없음. (WP-716)
  outlookTagScope?: OutlookTagScope | null
  // 표시 형식(WP-2928) — 서버가 늘 채운다(기본 busy). 옛 응답 대비 소비처는 `?? 'busy'` 로 읽는다.
  showAs: ShowAs
}

/** Outlook 범주가 붙는 단위 — 이 일정 하나 또는 반복 회의 시리즈 전체 (WP-716) */
export type OutlookTagScope = 'EVENT' | 'SERIES'

/** 일정에 달려 오는 태그 요약 — 칩을 그리는 데 필요한 값만. color 는 팔레트 키(blue … gray). (WP-714) */
export interface CalendarTagRef {
  id: number
  name: string
  color: string
}

/** 사용자 태그 — 사이드바 「태그」 묶음 한 줄. eventCount = 붙은 일정 수, hasFeed = 구독 주소 발급 여부. (WP-714·715) */
export interface CalendarTag extends CalendarTagRef {
  eventCount: number
  hasFeed: boolean
  // Outlook 범주 동기화로 붙은 일정이 있는 태그 — 이름은 Outlook 에서만 바꾼다(앱에서 바꾸면 서버가 409). 색은 바꿀 수 있다.
  fromOutlook: boolean
}

/** 태그 생성/수정 요청 — 수정은 바꿀 필드만, 생성의 color 는 생략하면 서버가 정한다. */
export interface CalendarTagRequest {
  name?: string
  color?: string
}

/** 태그 구독 주소(iCal 피드) — url 은 전체 주소, createdAt 은 마지막 발급(재발급 포함) 시각. (WP-715) */
export interface TagFeed {
  url: string
  createdAt: string
  eventCount: number
}

// 캘린더에 읽기전용으로 오버레이되는 "내게 할당된 이슈 마감일" 마커.
// 캘린더 백엔드는 이슈를 모르므로(모듈 경계) 프론트에서 issue API(/me/issues)와 병합한다.
export interface IssueDueMarker {
  issueId: number
  projectKey: string
  number: number
  title: string
  dueDate: string // yyyy-MM-dd (백엔드 LocalDate, 날짜 단위)
  /** 이슈 상태 — 홈 요약이 완료·취소 이슈를 「오늘 마감」·「먼저 볼 일」에서 빼는 데 쓴다(WP-675). 미리보기 등 없는 곳은 열린 이슈로 본다. */
  status?: IssueStatus
}

export interface CalendarEventRequest {
  title: string
  description: string | null
  startsAt: string
  endsAt: string
  allDay: boolean
  location: string | null
  color: string | null
  // 시작 N분 전 리마인더(분). null = 알림 없음 (이슈 #110)
  reminderMinutes: number | null
  // RRULE 문자열(반복 규칙). null = 반복 없음 (이슈 #111)
  recurrenceRule: string | null
  // 생성 시 초대할 참석자 userId 목록 (주최자 제외). 미전달 시 빈 배열. (이슈 #489)
  attendeeUserIds?: number[]
  calendarId?: number | null
  // 이 일정에 붙일 내 태그 id(WP-801) — 일정 저장과 한 요청으로 보낸다. 생략하면 서버가 태그를 건드리지 않는다(폼은 바꿨을 때만 싣는다).
  // 반복 일정은 범위와 상관없이 그 시리즈 마스터에 붙는다(「이후 모든 일정」이면 새로 나뉜 시리즈).
  tagIds?: number[]
  // 고르기 시작한 태그 id(WP-3527) — 수정에서 tagIds 와 함께 싣는다. 서버는 이 둘의 차이만 반영하고, 빠지면 tagIds 로 전체를 바꾼다.
  baseTagIds?: number[]
  // 표시 형식(WP-2928) — 생략하면 서버가 기존 값을 유지한다(생성이면 busy).
  showAs?: ShowAs
}

// 개인 캘린더(컨테이너).
export interface Calendar {
  id: number
  name: string
  color: string
  isDefault: boolean
  position: number
  // M365 등 외부 동기화 컨테이너인 경우 true — 이름·색 편집·삭제 불가. (이슈 #501)
  isReadOnly: boolean
  // 외부 계정 연동 캘린더의 출처 계정 이메일. 로컬 캘린더는 null.
  accountEmail?: string | null
  // 출처 공급자 raw 문자열('M365_GRAPH' | 'IMAP'). 로컬 캘린더는 null.
  provider?: string | null
  // 이 캘린더의 새 일정에 태그를 붙일 수 있는지(WP-2172) — 공유·위임받은 Outlook 캘린더는 false. 없으면 true 로 본다.
  tagsWritable?: boolean
}

// 캘린더 생성/수정 요청.
export interface CalendarRequest {
  name: string
  color: string
  position?: number
}

/** 일정 검색 결과 한 줄(WP-1357) — 서버 CalendarEventSearchResponse.Item 1:1. 반복 일정은 시리즈당 한 줄. */
export interface CalendarEventSearchItem {
  id: number
  title: string
  startsAt: string
  endsAt: string
  allDay: boolean
  location: string | null
  calendarName: string
  /** 캘린더 팔레트 키(blue·green…) — resolvePalette 로 점 색을 얻는다. */
  calendarColor: string | null
  recurrenceRule: string | null
  /** 단일은 startsAt, 반복은 지금 이후 첫 회차(끝난 시리즈는 마지막 회차). */
  occurrenceStart: string
  past: boolean
  matchedField: 'TITLE' | 'LOCATION' | 'ATTENDEE'
  /** 장소 값 또는 맞은 참석자 이름/메일. TITLE 이면 null. */
  matchedText: string | null
}

/** 일정 검색 응답 — nextCursor 는 불투명 문자열(null 이면 끝), truncated 는 후보 상한에 걸려 일부만 담겼는지. */
export interface CalendarEventSearchResponse {
  items: CalendarEventSearchItem[]
  nextCursor: string | null
  truncated: boolean
}
