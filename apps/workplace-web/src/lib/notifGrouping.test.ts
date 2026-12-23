import { describe, expect, it } from 'vitest'

import { isMentionLike } from '@/components/home/notifTarget'
import type { NotificationResponse } from '@/types/notification'

import { groupNotifications, notifSection } from './notifGrouping'

// 테스트용 알림 한 건 생성 — 필요한 필드만 덮어쓴다.
function notif(over: Partial<NotificationResponse>): NotificationResponse {
  return {
    id: 1,
    type: 'COMMENTED',
    actorId: 2,
    actorName: '양동희',
    actorKind: 'HUMAN',
    issueId: 1,
    projectKey: 'WP',
    issueNumber: 7,
    issueTitle: '리뷰 요청 이슈',
    commentId: null,
    eventId: null,
    eventTitle: null,
    eventStartsAt: null,
    read: false,
    createdAt: '2026-06-16T00:00:00Z',
    ...over,
  }
}

describe('notifSection', () => {
  it('ASSIGNED 는 내 차례, 나머지는 업데이트', () => {
    expect(notifSection(notif({ type: 'ASSIGNED' }))).toBe('mine')
    expect(notifSection(notif({ type: 'COMMENTED' }))).toBe('updates')
    expect(notifSection(notif({ type: 'STATUS_CHANGED' }))).toBe('updates')
    expect(notifSection(notif({ type: 'PRIORITY_CHANGED' }))).toBe('updates')
    expect(notifSection(notif({ type: 'REMINDER' }))).toBe('updates')
  })

  it('이슈 챗 AI 질문·멘션은 내 차례 (WP-452)', () => {
    expect(notifSection(notif({ type: 'AI_QUESTION' }))).toBe('mine')
    expect(notifSection(notif({ type: 'ISSUE_CHAT_MENTION' }))).toBe('mine')
  })

  it('AI 검토 요청·실패는 내 차례 (WP-913)', () => {
    expect(notifSection(notif({ type: 'AI_REVIEW_REQUESTED' }))).toBe('mine')
    expect(notifSection(notif({ type: 'AI_WORK_FAILED' }))).toBe('mine')
  })

  it('워크플로우 차례 시작 알림은 내 차례, 델타는 「워크플로우 차례」 (WP-2267)', () => {
    expect(notifSection(notif({ type: 'WORKFLOW_TURN' }))).toBe('mine')
    expect(groupNotifications([notif({ id: 3, type: 'WORKFLOW_TURN' })]).mine[0].deltaSummary).toBe('워크플로우 차례')
  })

  it('워크플로우 차례 타이머 알림은 내 차례, 델타는 「오래 기다림」·「관리자 확인」 (WP-1987)', () => {
    expect(notifSection(notif({ type: 'WORKFLOW_TURN_REMIND' }))).toBe('mine')
    expect(notifSection(notif({ type: 'WORKFLOW_TURN_ESCALATE' }))).toBe('mine')
    expect(groupNotifications([notif({ id: 1, type: 'WORKFLOW_TURN_REMIND' })]).mine[0].deltaSummary).toBe('오래 기다림')
    expect(groupNotifications([notif({ id: 2, type: 'WORKFLOW_TURN_ESCALATE' })]).mine[0].deltaSummary).toBe('관리자 확인')
    // WP-2249 담당 AI 반응 없음 멈춤도 내 차례(조치 필요).
    expect(notifSection(notif({ type: 'WORKFLOW_UNRESPONSIVE' }))).toBe('mine')
    expect(groupNotifications([notif({ id: 3, type: 'WORKFLOW_UNRESPONSIVE' })]).mine[0].deltaSummary).toBe('AI 반응 없음')
  })

  it('담당이 없어 멈춘 알림의 델타는 「담당 없음」 — 반응 없음과 따로 센다 (WP-3243)', () => {
    const unassigned = notif({ id: 1, type: 'WORKFLOW_UNRESPONSIVE', agentWorkState: 'UNASSIGNED' })
    expect(groupNotifications([unassigned]).mine[0].deltaSummary).toBe('담당 없음')
    expect(
      groupNotifications([unassigned, { ...unassigned, id: 2 }, notif({ id: 3, type: 'WORKFLOW_UNRESPONSIVE', agentWorkState: 'SILENCE' })]).mine[0].deltaSummary,
    ).toBe('담당 없음 2건 · AI 반응 없음')
  })

  it('워크플로우 되돌림 한도는 내 차례, 델타는 「되돌림 한도」, 이슈 상세로 (WP-1985)', () => {
    expect(notifSection(notif({ type: 'WORKFLOW_VISIT_LIMIT' }))).toBe('mine')
    const { mine } = groupNotifications([notif({ id: 1, type: 'WORKFLOW_VISIT_LIMIT' })])
    expect(mine).toHaveLength(1)
    expect(mine[0].deltaSummary).toBe('되돌림 한도')
    expect(mine[0].target).toBe('/projects/WP/issues/7')
  })

  it('코멘트 멘션도 내 차례, 델타는 「코멘트 멘션」 (WP-650)', () => {
    expect(notifSection(notif({ type: 'ISSUE_COMMENT_MENTION' }))).toBe('mine')
    const { mine } = groupNotifications([
      notif({ id: 1, type: 'COMMENTED', createdAt: '2026-06-16T01:00:00Z' }),
      notif({ id: 2, type: 'ISSUE_COMMENT_MENTION', createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(mine).toHaveLength(1)
    expect(mine[0].deltaSummary).toBe('코멘트 멘션 · 코멘트 1건')
    expect(mine[0].target).toBe('/projects/WP/issues/7')
  })
})

// 알림 유형 전부 — 유형이 늘면 satisfies 가 컴파일 오류로 알려 아래 판정 표를 함께 고치게 한다(WP-1141).
const ALL_TYPES = Object.keys({
  ASSIGNED: true,
  REPORTER_ASSIGNED: true,
  COMMENTED: true,
  STATUS_CHANGED: true,
  PRIORITY_CHANGED: true,
  REMINDER: true,
  CALENDAR_INVITED: true,
  CALENDAR_RSVP_CHANGED: true,
  AI_QUESTION: true,
  ISSUE_CHAT_MENTION: true,
  ISSUE_COMMENT_MENTION: true,
  WIKI_SHARED: true,
  WIKI_SHARE_ACCESS_REQUESTED: true,
  WIKI_SHARE_ACCESS_APPROVED: true,
  CALENDAR_EVENT_UPDATED: true,
  CALENDAR_EVENT_CANCELED: true,
  AI_REVIEW_REQUESTED: true,
  AI_WORK_FAILED: true,
  PERSONAL_ASSISTANT_REVOKED: true,
  PERSONAL_ASSISTANT_LOGIN_EXPIRING: true, // WP-2175
  PERSONAL_ASSISTANT_LOGIN_EXPIRED: true, // WP-2175
  AI_ASSISTANT_LIMIT_WAIT: true,
  AGENT_NODE_DISK: true, // WP-2361
  OAUTH_APP_CONNECTED: true,
  MAIL_SEND_FAILED: true,
  MAIL_TODO_DELAYED: true, // WP-2394
  WORKFLOW_VISIT_LIMIT: true,
  WORKFLOW_TURN: true, // WP-2267
  WORKFLOW_TURN_REMIND: true,
  WORKFLOW_TURN_ESCALATE: true,
  WORKFLOW_UNRESPONSIVE: true, // WP-2249
  BOARD_POST_CREATED: true, // WP-3158
  BOARD_POST_REMINDED: true, // WP-3167
  BOARD_POST_DRAFT_REVIEW: true, // WP-3169
  APPROVAL_TURN: true, // WP-3196
  APPROVAL_REFERENCE: true,
  APPROVAL_APPROVED: true,
  APPROVAL_REJECTED: true,
  APPROVAL_HELD: true,
  APPROVAL_APPROVER_UNAVAILABLE: true,
} satisfies Record<NotificationResponse['type'], true>) as NotificationResponse['type'][]

describe('멘션 판정과 받은편지함 구역 (WP-1141)', () => {
  it('모든 유형의 받은편지함 구역을 고정한다 — 멘션 없는 일반 댓글(COMMENTED)은 업데이트', () => {
    // 처리 불가 알림은 문서가 아직 멈춰 있을 때(approverUnavailable)만 내 차례다 — 아래 결재 묶음 테스트가 꺼진 때를 본다.
    const mine = ALL_TYPES.filter((type) => notifSection(notif({ type, approverUnavailable: true })) === 'mine').sort()
    expect(mine).toEqual(
      [
        'AI_QUESTION',
        'AI_REVIEW_REQUESTED',
        'AI_WORK_FAILED',
        'AI_ASSISTANT_LIMIT_WAIT',
        'AGENT_NODE_DISK',
        'APPROVAL_APPROVER_UNAVAILABLE', // WP-3196 다시 기안해야 함
        'ASSIGNED',
        'BOARD_POST_REMINDED', // WP-3167
        'BOARD_POST_DRAFT_REVIEW', // WP-3169
        'ISSUE_CHAT_MENTION',
        'ISSUE_COMMENT_MENTION',
        'MAIL_SEND_FAILED',
        'MAIL_TODO_DELAYED', // WP-2394
        'OAUTH_APP_CONNECTED',
        'PERSONAL_ASSISTANT_LOGIN_EXPIRED', // WP-2175
        'PERSONAL_ASSISTANT_LOGIN_EXPIRING', // WP-2175
        'PERSONAL_ASSISTANT_REVOKED',
        'REPORTER_ASSIGNED',
        'WIKI_SHARE_ACCESS_REQUESTED',
        'WORKFLOW_TURN', // WP-2267
        'WORKFLOW_TURN_ESCALATE',
        'WORKFLOW_TURN_REMIND',
        'WORKFLOW_UNRESPONSIVE', // WP-2249
        'WORKFLOW_VISIT_LIMIT',
      ].sort(),
    )
  })

  it('홈 「멘션」(isMentionLike)으로 세는 유형은 받은편지함에서도 모두 내 차례다 — 두 판정이 갈리지 않는다', () => {
    const mentionTypes = ALL_TYPES.filter((type) => isMentionLike(notif({ type })))
    expect(mentionTypes.sort()).toEqual(['AI_QUESTION', 'ISSUE_CHAT_MENTION', 'ISSUE_COMMENT_MENTION'])
    for (const type of mentionTypes) expect(notifSection(notif({ type })), type).toBe('mine')
  })
})

describe('groupNotifications', () => {
  it('같은 이슈의 여러 알림을 한 그룹으로 묶고 델타를 집계한다', () => {
    const { updates } = groupNotifications([
      notif({ id: 1, type: 'COMMENTED', createdAt: '2026-06-16T01:00:00Z' }),
      notif({ id: 2, type: 'COMMENTED', createdAt: '2026-06-16T02:00:00Z' }),
      notif({ id: 3, type: 'STATUS_CHANGED', createdAt: '2026-06-16T03:00:00Z' }),
    ])
    expect(updates).toHaveLength(1)
    expect(updates[0].key).toBe('issue:WP-7')
    expect(updates[0].deltaSummary).toBe('코멘트 2건 · 상태 변경')
    expect(updates[0].count).toBe(3)
    expect(updates[0].unreadIds).toEqual([1, 2, 3])
    expect(updates[0].latestAt).toBe('2026-06-16T03:00:00Z')
  })

  it('PRIORITY_CHANGED 는 상태 변경과 대칭적으로 델타에 집계된다 (#613)', () => {
    const { updates } = groupNotifications([
      notif({ id: 1, type: 'PRIORITY_CHANGED', createdAt: '2026-06-16T01:00:00Z' }),
    ])
    expect(updates[0].deltaSummary).toBe('우선순위 변경')

    const { updates: updates2 } = groupNotifications([
      notif({ id: 2, type: 'PRIORITY_CHANGED', createdAt: '2026-06-16T01:00:00Z' }),
      notif({ id: 3, type: 'PRIORITY_CHANGED', createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(updates2[0].deltaSummary).toBe('우선순위 변경 2건')
  })

  it('그룹에 ASSIGNED 가 있으면 내 차례로 분류한다', () => {
    const { mine, updates } = groupNotifications([
      notif({ id: 1, type: 'COMMENTED' }),
      notif({ id: 2, type: 'ASSIGNED' }),
    ])
    expect(mine).toHaveLength(1)
    expect(updates).toHaveLength(0)
    expect(mine[0].section).toBe('mine')
  })

  it('표시 제목과 딥링크 라벨을 분리한다', () => {
    const { mine } = groupNotifications([notif({ type: 'ASSIGNED' })])
    expect(mine[0].title).toBe('WP-7 · 리뷰 요청 이슈')
    expect(mine[0].label).toBe('리뷰 요청 이슈')
    expect(mine[0].target).toBe('/projects/WP/issues/7')
  })

  it('AGENT 행위자가 있으면 hasAgent=true, 모두 읽음이면 read=true', () => {
    const { updates } = groupNotifications([
      notif({ id: 1, actorKind: 'AGENT', read: true }),
    ])
    expect(updates[0].hasAgent).toBe(true)
    expect(updates[0].read).toBe(true)
    expect(updates[0].unreadIds).toEqual([])
  })

  it('REMINDER 는 event 키로 묶고 일정 제목을 쓴다', () => {
    const { updates } = groupNotifications([
      notif({ id: 9, type: 'REMINDER', eventId: 5, eventTitle: '주간 회의', issueNumber: 0, projectKey: '' }),
    ])
    expect(updates[0].key).toBe('event:5')
    expect(updates[0].title).toBe('주간 회의')
    expect(updates[0].deltaSummary).toBe('일정 알림')
    // 알림 딥링크(#659) — 해당 일정 상세를 바로 연다.
    expect(updates[0].target).toBe('/calendar?eventId=5')
  })

  it('CALENDAR_INVITED/CALENDAR_RSVP_CHANGED 도 event 키로 묶고 캘린더로 딥링크한다 (#585)', () => {
    const { updates } = groupNotifications([
      notif({
        id: 10,
        type: 'CALENDAR_INVITED',
        eventId: 6,
        eventTitle: '분기 킥오프',
        issueNumber: 0,
        projectKey: '',
      }),
    ])
    expect(updates[0].key).toBe('event:6')
    expect(updates[0].title).toBe('분기 킥오프')
    expect(updates[0].deltaSummary).toBe('일정 초대')
    expect(updates[0].target).toBe('/calendar?eventId=6')

    const { updates: updates2 } = groupNotifications([
      notif({
        id: 11,
        type: 'CALENDAR_RSVP_CHANGED',
        eventId: 7,
        eventTitle: '주간 회의',
        issueNumber: 0,
        projectKey: '',
      }),
    ])
    expect(updates2[0].key).toBe('event:7')
    expect(updates2[0].deltaSummary).toBe('참석 응답 변경')
    expect(updates2[0].target).toBe('/calendar?eventId=7')
  })

  it('일정 변경은 그 일정으로 딥링크하고, 일정 취소는 일정이 없어 알림마다 따로 두고 캘린더로 간다 (WP-712)', () => {
    const { updates } = groupNotifications([
      notif({
        id: 20,
        type: 'CALENDAR_EVENT_UPDATED',
        eventId: 8,
        eventTitle: '주간 회의',
        issueNumber: 0,
        projectKey: '',
        createdAt: '2026-06-16T02:00:00Z',
      }),
      notif({
        id: 21,
        type: 'CALENDAR_EVENT_CANCELED',
        eventId: null,
        eventTitle: '분기 리뷰',
        issueNumber: 0,
        projectKey: '',
        createdAt: '2026-06-16T01:00:00Z',
      }),
    ])
    expect(updates.map((g) => g.key)).toEqual(['event:8', 'id:21'])
    expect(updates[0].deltaSummary).toBe('일정 변경')
    expect(updates[0].target).toBe('/calendar?eventId=8')
    expect(updates[1].title).toBe('분기 리뷰')
    expect(updates[1].deltaSummary).toBe('일정 취소')
    expect(updates[1].target).toBe('/calendar')
  })

  it('이슈 챗 알림은 내 차례로 묶고, 델타를 따로 세고, 챗 드로워로 딥링크한다 (WP-452)', () => {
    const { mine, updates } = groupNotifications([
      notif({ id: 1, type: 'COMMENTED', createdAt: '2026-06-16T01:00:00Z' }),
      notif({ id: 2, type: 'AI_QUESTION', actorKind: 'AGENT', createdAt: '2026-06-16T02:00:00Z' }),
      notif({ id: 3, type: 'ISSUE_CHAT_MENTION', createdAt: '2026-06-16T03:00:00Z' }),
      notif({ id: 4, type: 'ISSUE_CHAT_MENTION', createdAt: '2026-06-16T04:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(1)
    // 마지막 else 폴백('일정 알림')으로 새지 않는다.
    expect(mine[0].deltaSummary).toBe('AI 질문 · 멘션 2건 · 코멘트 1건')
    expect(mine[0].target).toBe('/projects/WP/issues/7?chat=1')
    expect(mine[0].hasAgent).toBe(true)
  })

  it('노트 공유 알림은 노트·유형별로 묶고 접근 요청은 내 차례로, 이슈 키가 새지 않는다 (WP-579)', () => {
    const wiki = (over: Partial<NotificationResponse>) =>
      notif({ projectKey: '', issueNumber: 0, issueTitle: '', wikiPageId: 77, wikiPageTitle: '제품 로드맵', ...over })
    const { mine, updates } = groupNotifications([
      wiki({ id: 1, type: 'WIKI_SHARE_ACCESS_REQUESTED', createdAt: '2026-06-16T01:00:00Z' }),
      wiki({ id: 2, type: 'WIKI_SHARED', createdAt: '2026-06-16T02:00:00Z' }),
      wiki({ id: 3, type: 'WIKI_SHARED', wikiPageId: 88, wikiPageTitle: '회의록', createdAt: '2026-06-16T03:00:00Z' }),
    ])
    expect(mine).toHaveLength(1)
    expect(mine[0].title).toBe('제품 로드맵')
    expect(mine[0].target).toBe('/wiki/open/77?share=1')
    expect(mine[0].deltaSummary).toBe('접근 요청')
    expect(updates).toHaveLength(2)
    expect(updates[0].title).toBe('회의록')
    expect(updates[0].target).toBe('/wiki/open/88')
    expect(updates[1].target).toBe('/wiki/open/77')
  })

  it('개인 비서 연결 해제는 내 차례로 한 줄에 묶고, 이슈 키 없이 「개인 비서」·내 비서 설정으로 간다 (WP-1170)', () => {
    const revoked = (over: Partial<NotificationResponse>) =>
      notif({ type: 'PERSONAL_ASSISTANT_REVOKED', projectKey: '', issueNumber: 0, issueTitle: '', ...over })
    const { mine, updates } = groupNotifications([
      revoked({ id: 1, actorName: '김관리', createdAt: '2026-06-16T01:00:00Z' }),
      revoked({ id: 2, actorId: null, actorName: null, actorKind: null, createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(1)
    expect(mine[0].title).toBe('개인 비서')
    expect(mine[0].label).toBe('개인 비서')
    expect(mine[0].target).toBe('/settings/assistant')
    expect(mine[0].deltaSummary).toBe('개인 비서 연결 해제 2건')
    expect(mine[0].repType).toBe('PERSONAL_ASSISTANT_REVOKED')
  })

  it('AI 실행 환경 디스크는 내 차례 한 줄로 묶고 AI 실행 환경 화면으로 간다 (WP-2361)', () => {
    const disk = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'AGENT_NODE_DISK',
        actorId: null,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: 'poc · smart-worker-wx1k7b 디스크 85% (남은 42GB) — 기준 75% 넘음',
        ...over,
      })
    const { mine, updates } = groupNotifications([
      disk({ id: 1, createdAt: '2026-06-16T01:00:00Z' }),
      disk({ id: 2, createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(1)
    expect(mine[0].target).toBe('/settings/agents/locations')
    expect(mine[0].title).toBe('AI 실행 환경 디스크')
    expect(mine[0].deltaSummary).toBe('AI 실행 환경 디스크 2건')
    expect(mine[0].repType).toBe('AGENT_NODE_DISK')
  })

  it('AI 사용 한도는 내 차례로 범위·비서마다 한 줄로 묶고, 범위별 이동 주소로 간다 (WP-2108)', () => {
    const limit = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'AI_ASSISTANT_LIMIT_WAIT',
        statusName: 'PERSONAL_ASSISTANT',
        actorId: 7,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: '개인 비서가 사용 한도에 걸렸어요',
        ...over,
      })
    const { mine, updates } = groupNotifications([
      limit({ id: 1, createdAt: '2026-06-16T01:00:00Z' }),
      limit({ id: 2, createdAt: '2026-06-16T02:00:00Z' }),
      limit({ id: 3, statusName: 'AGENT_ACCOUNT', actorId: null, createdAt: '2026-06-16T03:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(2)
    const personal = mine.find((g) => g.target === '/settings/assistant')!
    expect(personal.title).toBe('AI 사용 한도')
    expect(personal.deltaSummary).toBe('AI 사용 한도 2건')
    expect(personal.repType).toBe('AI_ASSISTANT_LIMIT_WAIT')
    const account = mine.find((g) => g.target === '/settings/agents/accounts')!
    expect(account.deltaSummary).toBe('AI 사용 한도')
  })

  it('개인_비서_로그인_만료_예정은_mine_구역에_쌓인다', () => {
    // WP-2175 — 서버가 보내는 계정 알림 그대로: 행위자 없음, 이슈 키 없음, 본문은 message.
    const expiring = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'PERSONAL_ASSISTANT_LOGIN_EXPIRING',
        actorId: null,
        actorName: null,
        actorKind: null,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: '개인 비서 Gen:iA 로그인이 2026-12-07 만료됩니다 — 지금 다시 로그인하면 끊기지 않습니다',
        ...over,
      })
    const { mine, updates } = groupNotifications([expiring({ id: 1 })])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(1)
    expect(mine[0].deltaSummary).toBe('개인 비서 로그인 만료 예정')
    expect(mine[0].title).toBe('개인 비서 로그인 만료 예정')
    expect(mine[0].target).toBe('/settings/assistant')
    // 같은 알림이 다시 쌓이면 「 n건」.
    const two = groupNotifications([
      expiring({ id: 1, createdAt: '2026-06-16T01:00:00Z' }),
      expiring({ id: 2, createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(two.mine[0].deltaSummary).toBe('개인 비서 로그인 만료 예정 2건')
  })

  it('만료와_예정은_서로_다른_줄이다', () => {
    // WP-2175 — 예정(EXPIRING)과 만료(EXPIRED)는 다시 로그인해야 하는 시점이 달라 섞이지 않는다.
    const login = (over: Partial<NotificationResponse>) =>
      notif({
        actorId: null,
        actorName: null,
        actorKind: null,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: '개인 비서 Gen:iA 로그인 알림',
        ...over,
      })
    const { mine, updates } = groupNotifications([
      login({ id: 1, type: 'PERSONAL_ASSISTANT_LOGIN_EXPIRING', createdAt: '2026-06-16T01:00:00Z' }),
      login({ id: 2, type: 'PERSONAL_ASSISTANT_LOGIN_EXPIRED', createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(2)
    expect(mine.map((g) => g.key).sort()).toEqual([
      'assistant-login:PERSONAL_ASSISTANT_LOGIN_EXPIRED',
      'assistant-login:PERSONAL_ASSISTANT_LOGIN_EXPIRING',
    ])
    expect(mine.find((g) => g.key.endsWith('EXPIRED'))!.deltaSummary).toBe('개인 비서 로그인 만료')
  })

  it('새 앱 연결은 내 차례 한 줄로 묶고 토큰 설정으로 간다 (WP-1686)', () => {
    const app = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'OAUTH_APP_CONNECTED',
        actorId: null,
        actorName: null,
        actorKind: null,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: 'Claude',
        ...over,
      })
    const { mine, updates } = groupNotifications([
      app({ id: 1, createdAt: '2026-06-16T01:00:00Z' }),
      app({ id: 2, message: 'Cursor', createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(1)
    expect(mine[0].title).toBe('앱 연결')
    expect(mine[0].label).toBe('앱 연결')
    expect(mine[0].target).toBe('/settings/tokens#connected-apps')
    expect(mine[0].deltaSummary).toBe('앱 연결 2건')
    expect(mine[0].repType).toBe('OAUTH_APP_CONNECTED')
  })

  it('AI 검토 요청·실패는 내 차례로 묶고 델타를 따로 센다, 이슈 상세로 딥링크한다 (WP-913)', () => {
    const review = groupNotifications([
      notif({ id: 1, type: 'AI_REVIEW_REQUESTED', actorKind: 'AGENT', agentWorkState: 'REVIEW' }),
    ])
    expect(review.updates).toHaveLength(0)
    expect(review.mine[0].deltaSummary).toBe('검토 요청')
    expect(review.mine[0].target).toBe('/projects/WP/issues/7')

    const failed = groupNotifications([
      notif({ id: 1, type: 'AI_WORK_FAILED', actorKind: 'AGENT', agentWorkState: 'FAILED', createdAt: '2026-06-16T01:00:00Z' }),
      notif({ id: 2, type: 'AI_WORK_FAILED', actorKind: 'AGENT', agentWorkState: 'REJECTED', createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(failed.mine).toHaveLength(1)
    expect(failed.mine[0].deltaSummary).toBe('AI 실패 2건')
  })
  it('메일 보내기 실패는 내 차례로 임시보관마다 한 줄, 그 임시보관 쓰기 창으로 간다 (WP-1786)', () => {
    const failed = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'MAIL_SEND_FAILED',
        actorId: null,
        actorName: null,
        actorKind: null,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: '주간 보고',
        mailDraftId: 42,
        mailSendUnknown: false,
        ...over,
      })
    const { mine, updates } = groupNotifications([
      failed({ id: 1, createdAt: '2026-06-16T01:00:00Z' }),
      failed({ id: 2, mailSendUnknown: true, createdAt: '2026-06-16T02:00:00Z' }),
      failed({ id: 3, mailDraftId: 43, message: null, createdAt: '2026-06-16T03:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(2)
    expect(mine[0].title).toBe('(제목 없음)')
    expect(mine[0].target).toBe('/mail?draftId=43')
    expect(mine[0].deltaSummary).toBe('보내지 못함')
    expect(mine[1].title).toBe('주간 보고')
    expect(mine[1].label).toBe('주간 보고')
    expect(mine[1].target).toBe('/mail?draftId=42')
    expect(mine[1].deltaSummary).toBe('보내지 못함 · 보냈는지 확인 필요')
    expect(mine[1].repType).toBe('MAIL_SEND_FAILED')
  })

  it('회신 대기 지연은 내 차례로 한 줄에 묶고 「회신 대기 지연 N건」, 담은 할 일 탭으로 간다 (WP-2394)', () => {
    const delayed = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'MAIL_TODO_DELAYED',
        actorId: null,
        actorName: null,
        actorKind: null,
        projectKey: '',
        issueNumber: 0,
        issueTitle: '',
        message: '견적 회신 받기',
        ...over,
      })
    const { mine, updates } = groupNotifications([
      delayed({ id: 1, createdAt: '2026-06-16T01:00:00Z' }),
      delayed({ id: 2, message: '계약서 회신 받기', createdAt: '2026-06-16T02:00:00Z' }),
    ])
    expect(updates).toHaveLength(0)
    expect(mine).toHaveLength(1)
    expect(mine[0].title).toBe('회신 대기 지연')
    expect(mine[0].target).toBe('/mail?folder=todos&tab=accepted')
    expect(mine[0].deltaSummary).toBe('회신 대기 지연 2건')
    expect(mine[0].repType).toBe('MAIL_TODO_DELAYED')
  })

  // WP-2782 — 서버가 이슈 필드를 null 로 보내도 제목·라벨에 「null」이 새지 않는다.
  describe('이슈 필드가 비어 온 알림의 제목·라벨 폴백 (WP-2782)', () => {
    const title = (over: Partial<NotificationResponse>) => {
      const g = groupNotifications([notif({ type: 'ASSIGNED', ...over })]).mine[0]
      return { title: g.title, label: g.label }
    }

    it('이슈 필드가 모두 null 이면 「알림」', () => {
      const r = title({ projectKey: null, issueNumber: null, issueTitle: null } as unknown as Partial<NotificationResponse>)
      expect(r).toEqual({ title: '알림', label: '알림' })
    })

    it('제목만 null 이면 「WP-7 · 알림」', () => {
      expect(title({ issueTitle: null } as unknown as Partial<NotificationResponse>).title).toBe('WP-7 · 알림')
    })

    it('번호가 null 이면 제목만', () => {
      expect(title({ issueNumber: null, issueTitle: '제목' } as unknown as Partial<NotificationResponse>).title).toBe('제목')
    })

    it('빈 제목(키 없음)은 「알림」', () => {
      const r = title({ projectKey: null, issueNumber: null, issueTitle: '' } as unknown as Partial<NotificationResponse>)
      expect(r.title).toBe('알림')
    })

    it('정상 알림은 그대로', () => {
      expect(title({})).toEqual({ title: 'WP-7 · 리뷰 요청 이슈', label: '리뷰 요청 이슈' })
    })

    it('모르는 새 종류만 있으면 요약은 빈 문자열(행이 구분점을 뺀다)', () => {
      const g = groupNotifications([notif({ type: 'FOO_NEW' as NotificationResponse['type'], projectKey: null, issueNumber: null, issueTitle: null } as unknown as Partial<NotificationResponse>)])
      expect([...g.mine, ...g.updates][0].deltaSummary).toBe('')
    })

    it('빈 일정 제목도 「일정 알림」', () => {
      const g = groupNotifications([notif({ type: 'CALENDAR_INVITED', eventId: 5, eventTitle: '' })])
      const row = [...g.mine, ...g.updates][0]
      expect({ title: row.title, label: row.label }).toEqual({ title: '일정 알림', label: '일정 알림' })
    })
  })
})

// WP-3158 — 게시판 새 글은 글마다 한 줄, 「업데이트」 구역.
describe('게시판 새 글 묶음 (WP-3158)', () => {
  const post = (over: Partial<NotificationResponse>) =>
    notif({
      type: 'BOARD_POST_CREATED',
      projectKey: null,
      issueNumber: null,
      issueTitle: null,
      issueId: null,
      boardPostId: 31,
      boardPostTitle: '휴무 안내',
      ...over,
    } as unknown as Partial<NotificationResponse>)

  it('글마다 한 줄이고 제목·요약·이동 주소를 갖는다', () => {
    const g = groupNotifications([post({ id: 1 }), post({ id: 2, boardPostId: 32, boardPostTitle: null })])
    expect(g.mine).toEqual([])
    expect(g.updates.map((r) => [r.title, r.label, r.deltaSummary, r.target])).toEqual([
      ['휴무 안내', '휴무 안내', '새 글', '/board/posts/31'],
      ['게시글', '게시글', '새 글', '/board/posts/32'],
    ])
  })

  it('같은 글의 필독 확인 요청(WP-3167)은 같은 줄에 쌓이고 요약에 남는다', () => {
    const g = groupNotifications([post({ id: 2, type: 'BOARD_POST_REMINDED' }), post({ id: 1 })])
    expect(g.mine.map((r) => [r.title, r.deltaSummary, r.target])).toEqual([
      ['휴무 안내', '새 글 · 확인 요청', '/board/posts/31'],
    ])
  })
})

// WP-3169 — 초안 확인 부탁은 초안마다 한 줄, 내가 할 일.
it('BOARD_POST_DRAFT_REVIEW 는 초안마다 한 줄, 내 차례', () => {
  const draft = (id: number, boardPostDraftId: number) =>
    notif({ id, type: 'BOARD_POST_DRAFT_REVIEW', boardPostDraftId, boardPostTitle: `초안 ${boardPostDraftId}` })
  const { mine } = groupNotifications([draft(2, 8), draft(1, 7)])
  expect(mine.map((g) => [g.key, g.title, g.deltaSummary, g.target])).toEqual([
    ['board-draft:8', '초안 8', '초안 확인', '/board/drafts/8'],
    ['board-draft:7', '초안 7', '초안 확인', '/board/drafts/7'],
  ])
})

// WP-3196 — 결재 알림은 문서마다 한 줄, 번호·제목 라벨, 종류별 box 로 이동.
describe('결재 알림 묶음 (WP-3196)', () => {
  const appr = (over: Partial<NotificationResponse>) =>
    notif({
      type: 'APPROVAL_TURN',
      projectKey: null,
      issueNumber: null,
      issueTitle: null,
      issueId: null,
      approvalDocumentId: 12,
      approvalTitle: '휴가 신청',
      approvalDocNumber: 'HR-1',
      approvalTurnKind: 'APPROVAL',
      ...over,
    } as unknown as Partial<NotificationResponse>)

  it('문서마다 한 줄이고 내 차례는 mine, 완료 알림은 updates', () => {
    const g = groupNotifications([appr({ id: 1 }), appr({ id: 2, approvalDocumentId: 13, type: 'APPROVAL_APPROVED' })])
    expect(g.mine.map((r) => [r.title, r.target])).toEqual([['[HR-1] 휴가 신청', '/approval/documents/12?box=pending']])
    expect(g.updates.map((r) => [r.title, r.target])).toEqual([['[HR-1] 휴가 신청', '/approval/documents/13?box=my-approved']])
  })

  it('이미 처리해 내 차례가 아니면 차례 알림도 updates', () => {
    const g = groupNotifications([appr({ id: 1, approvalTurnKind: null })])
    expect(g.mine).toEqual([])
    expect(g.updates).toHaveLength(1)
  })

  it('결재자 처리 불가는 문서가 아직 그 차례에 멈춰 있을 때만 mine', () => {
    const stuck = (approverUnavailable: boolean) =>
      groupNotifications([appr({ id: 1, type: 'APPROVAL_APPROVER_UNAVAILABLE', approvalTurnKind: null, approverUnavailable })])
    expect(stuck(true).mine).toHaveLength(1)
    expect(stuck(false).mine).toEqual([])
    expect(stuck(false).updates).toHaveLength(1)
  })

  it('같은 문서의 알림은 같은 줄에 쌓인다', () => {
    const g = groupNotifications([appr({ id: 2, type: 'APPROVAL_REFERENCE' }), appr({ id: 1 })])
    expect([...g.mine, ...g.updates]).toHaveLength(1)
  })
})
