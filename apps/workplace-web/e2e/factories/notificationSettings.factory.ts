// 알림 설정 mock 팩토리(WP-913) — /api/v1/notification-settings 응답. 서버 NotificationSettingItem 기본값(스펙 §4)과 같은 25칸이며
// 칸이 없는 쪽은 null 이다. 앱·줄 순서도 서버 응답 순서(이슈 → 채팅 → 캘린더 → 노트 → 게시판 → 결재 → AI, WP-2236 — 관리자 기준이라 AI 계정·공통 비서 줄 포함)와 같다.
import type { NotificationItemSetting, NotificationSettings, UpdateNotificationSettingsRequest } from '../../src/types/notificationSettings'

const item = (i: NotificationItemSetting['item'], human: boolean | null, agent: boolean | null): NotificationItemSetting => ({
  item: i,
  human,
  agent,
})

export function defaultNotificationSettings(): NotificationSettings {
  return {
    apps: [
      {
        app: 'ISSUE',
        enabled: true,
        items: [
          item('ISSUE_ASSIGNED', true, false),
          item('ISSUE_COMMENTED', true, false),
          item('ISSUE_STATUS_CHANGED', false, false),
          item('ISSUE_PRIORITY_CHANGED', false, false),
          item('ISSUE_MENTIONED', true, true),
          item('ISSUE_AI_NEEDS_INPUT', null, true),
          item('ISSUE_AI_REVIEW_REQUESTED', null, true),
          item('ISSUE_AI_FAILED', null, true),
        ],
      },
      {
        app: 'CHAT',
        enabled: true,
        items: [item('CHAT_DM', true, true), item('CHAT_CHANNEL_MENTION', true, true)],
      },
      {
        app: 'CALENDAR',
        enabled: true,
        items: [
          item('CALENDAR_INVITED', true, true),
          item('CALENDAR_EVENT_UPDATED', true, true),
          item('CALENDAR_EVENT_CANCELED', true, true),
          item('CALENDAR_RSVP_CHANGED', true, true),
          item('CALENDAR_REMINDER', true, null),
        ],
      },
      {
        app: 'WIKI',
        enabled: true,
        items: [item('WIKI_SHARED', true, true), item('WIKI_ACCESS_REQUESTED', true, true), item('WIKI_ACCESS_APPROVED', true, true)],
      },
      {
        app: 'BOARD',
        enabled: true,
        items: [item('BOARD_NEW_POST', true, true), item('BOARD_MUST_READ_REMINDER', true, true), item('BOARD_DRAFT_REVIEW', true, true)],
      },
      {
        app: 'APPROVAL',
        enabled: true,
        // AI 는 결재선에 들어가지 않아 「AI가」 칸이 없다(WP-3196).
        items: [
          item('APPROVAL_TURN', true, null),
          item('APPROVAL_REFERENCE', true, null),
          item('APPROVAL_RESULT', true, null),
          item('APPROVAL_APPROVER_UNAVAILABLE', true, null),
        ],
      },
      {
        app: 'AI',
        enabled: true,
        items: [item('AI_LIMIT_PERSONAL', null, true), item('AI_LIMIT_MANAGED', null, true)],
      },
    ],
  }
}

/** PUT 본문을 상태에 반영 — 서버처럼 칸 값은 앱 스위치와 따로 보존한다. E2E mock(fixtures/notification-settings-mock)과 vitest 화면 테스트가 함께 쓴다. */
export function applyNotificationSettings(state: NotificationSettings, req: UpdateNotificationSettingsRequest): NotificationSettings {
  return {
    apps: state.apps.map((a) => ({
      ...a,
      enabled: req.apps?.[a.app] ?? a.enabled,
      items: a.items.map((it) => {
        const next = { ...it }
        for (const c of req.cells ?? []) {
          if (c.item !== it.item) continue
          if (c.actor === 'HUMAN') next.human = c.enabled
          else next.agent = c.enabled
        }
        return next
      }),
    })),
  }
}
