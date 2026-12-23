// 알림 설정 화면 문구·칸 표시 규칙(WP-913) — 문구는 합의 시안 v2 그대로, 칸은 앱 스위치가 꺼지면 꺼진 채 잠긴다.
import { describe, expect, it } from 'vitest'

import type { NotificationAppSetting } from '@/types/notificationSettings'

import { APP_LABEL, APP_NOTE, cellView, ITEM_META, knownApps } from './notificationSettingsMeta'

describe('APP_NOTE', () => {
  it('채팅에만 푸시로만 알린다는 안내가 있다', () => {
    expect(APP_NOTE).toEqual({ CHAT: '채팅은 알림 목록에 쌓이지 않고 푸시로만 알립니다. 꺼도 메시지와 안 읽음 표시는 채팅에 그대로 있습니다.' })
  })
})

describe('ITEM_META', () => {
  it('시안 v2 문구를 그대로 쓴다', () => {
    expect(ITEM_META.ISSUE_ASSIGNED).toEqual({ label: '나에게 할당', description: '누군가 나를 담당자로 지정' })
    expect(ITEM_META.ISSUE_COMMENTED).toEqual({ label: '코멘트', description: '내가 담당·지켜보는 이슈' })
    expect(ITEM_META.ISSUE_STATUS_CHANGED).toEqual({ label: '상태 변경', description: '완료 포함 · 내가 담당·지켜보는 이슈' })
    expect(ITEM_META.ISSUE_PRIORITY_CHANGED).toEqual({ label: '우선순위 변경' })
    expect(ITEM_META.ISSUE_MENTIONED).toEqual({ label: '나를 멘션' })
    expect(ITEM_META.ISSUE_AI_NEEDS_INPUT).toEqual({ label: '답변 필요', description: '질문 · 권한 필요 · 차단됨', ai: true })
    expect(ITEM_META.ISSUE_AI_REVIEW_REQUESTED).toEqual({ label: '검토 요청', description: '내가 맡긴 작업이 검토 대기', ai: true })
    expect(ITEM_META.ISSUE_AI_FAILED).toEqual({ label: '실패', description: '내가 맡긴 작업 실패·거절', ai: true })
    expect(ITEM_META.CHAT_DM).toEqual({ label: 'DM' })
    expect(ITEM_META.CHAT_CHANNEL_MENTION).toEqual({ label: '채널에서 나를 멘션' })
    expect(ITEM_META.CALENDAR_INVITED).toEqual({ label: '초대' })
    expect(ITEM_META.CALENDAR_EVENT_UPDATED).toEqual({ label: '일정 변경' })
    expect(ITEM_META.CALENDAR_EVENT_CANCELED).toEqual({ label: '일정 취소' })
    expect(ITEM_META.CALENDAR_RSVP_CHANGED).toEqual({ label: '참석 응답' })
    expect(ITEM_META.CALENDAR_REMINDER).toEqual({ label: '리마인더', description: '시간이 되면 알림' })
    expect(ITEM_META.WIKI_SHARED).toEqual({ label: '공유받음' })
    expect(ITEM_META.WIKI_ACCESS_REQUESTED).toEqual({ label: '접근 요청' })
    expect(ITEM_META.WIKI_ACCESS_APPROVED).toEqual({ label: '접근 승인' })
  })

  it('AI 사용 한도 두 줄 문구 — AI 배지는 붙이지 않는다', () => {
    expect(ITEM_META.AI_LIMIT_PERSONAL).toEqual({ label: '내 AI 비서 사용 한도', description: '내 개인 비서가 한도에 걸려 쉼' })
    expect(ITEM_META.AI_LIMIT_MANAGED).toEqual({
      label: 'AI 계정 · 공통 비서 사용 한도',
      description: '워크스페이스 AI 계정·공통 비서가 한도에 걸려 쉼',
    })
  })

  it('AI 실행 환경 디스크 줄 문구 (WP-2361)', () => {
    expect(ITEM_META.AGENT_NODE_DISK.label).toBe('AI 실행 환경 디스크')
    // 같은 스위치가 넘음(OVER)과 압박(쫓겨남·못 뜸) 알림을 함께 끈다 — 설명이 둘 다 말해야 한다
    expect(ITEM_META.AGENT_NODE_DISK.description).toBe('AI 실행 환경 노드 디스크가 기준을 넘거나, 디스크 부족으로 AI Pod 가 쫓겨남·못 뜸 (관리자)')
  })

  it('28개 항목을 모두 가진다', () => {
    expect(Object.keys(ITEM_META)).toHaveLength(28)
  })

  it('앱 이름', () => {
    expect(APP_LABEL).toEqual({ ISSUE: '이슈', CHAT: '채팅', CALENDAR: '캘린더', WIKI: '노트', BOARD: '게시판', APPROVAL: '결재', AI: 'AI' })
  })
})

describe('cellView', () => {
  it('칸이 없으면(null) 그리지 않는다', () => {
    expect(cellView(true, null).present).toBe(false)
    expect(cellView(false, null).present).toBe(false)
  })

  it('앱이 켜져 있으면 저장값 그대로, 잠기지 않는다', () => {
    expect(cellView(true, false)).toEqual({ present: true, checked: false, locked: false })
    expect(cellView(true, true)).toEqual({ present: true, checked: true, locked: false })
  })

  it('앱이 꺼지면 값과 상관없이 꺼진 것처럼 보이고 잠긴다', () => {
    expect(cellView(false, true)).toEqual({ present: true, checked: false, locked: true })
    expect(cellView(false, false)).toEqual({ present: true, checked: false, locked: true })
  })
})

describe('knownApps', () => {
  it('화면이 모르는 앱 카드와 항목 줄은 건너뛴다(새 서버가 먼저 배포된 경우)', () => {
    const apps = [
      {
        app: 'ISSUE',
        enabled: true,
        items: [
          { item: 'ISSUE_ASSIGNED', human: true, agent: true },
          { item: 'ISSUE_FUTURE_ITEM', human: true, agent: null },
        ],
      },
      { app: 'DRIVE', enabled: false, items: [{ item: 'DRIVE_SHARED', human: true, agent: true }] },
    ] as unknown as NotificationAppSetting[]
    const out = knownApps(apps)
    expect(out.map((a) => a.app)).toEqual(['ISSUE'])
    expect(out[0].items.map((it) => it.item)).toEqual(['ISSUE_ASSIGNED'])
  })

  it('settings meta has 게시판 section with 새 글 row', () => {
    expect(APP_LABEL.BOARD).toBe('게시판')
    expect(ITEM_META.BOARD_NEW_POST).toEqual({ label: '새 글' })
    expect(ITEM_META.BOARD_MUST_READ_REMINDER).toEqual({ label: '필독 확인 요청' }) // WP-3167
    expect(ITEM_META.BOARD_DRAFT_REVIEW).toEqual({ label: '게시판 초안 확인' }) // WP-3169
    const apps: NotificationAppSetting[] = [{ app: 'BOARD', enabled: true, items: [{ item: 'BOARD_NEW_POST', human: true, agent: true }] }]
    expect(knownApps(apps)).toEqual(apps)
  })

  it('AI 앱과 두 줄을 그대로 남긴다', () => {
    const apps: NotificationAppSetting[] = [
      {
        app: 'AI',
        enabled: true,
        items: [
          { item: 'AI_LIMIT_PERSONAL', human: null, agent: true },
          { item: 'AI_LIMIT_MANAGED', human: null, agent: true },
        ],
      },
    ]
    expect(knownApps(apps)).toEqual(apps)
  })

  it('서버가 관리용 줄을 빼고 보내면(관리자 아님) 화면도 한 줄만 그린다', () => {
    const apps: NotificationAppSetting[] = [{ app: 'AI', enabled: true, items: [{ item: 'AI_LIMIT_PERSONAL', human: null, agent: true }] }]
    expect(knownApps(apps)[0].items.map((it) => it.item)).toEqual(['AI_LIMIT_PERSONAL'])
  })
})

// WP-3196 — 결재 앱 카드와 4줄. 모두 사람 칸만(AI 칸 없음)이다.
describe('결재 알림 설정', () => {
  it('섹션 「결재」와 줄 이름', () => {
    expect(APP_LABEL.APPROVAL).toBe('결재')
    expect(ITEM_META.APPROVAL_TURN.label).toBe('내 결재 차례')
    expect(ITEM_META.APPROVAL_REFERENCE.label).toBe('참조로 지정됨')
    expect(ITEM_META.APPROVAL_RESULT.label).toBe('내 기안의 완료·반려·보류')
    expect(ITEM_META.APPROVAL_APPROVER_UNAVAILABLE.label).toBe('결재자가 처리할 수 없음')
  })

  it('AI 칸은 null 이라 스위치를 그리지 않고, 앱 카드가 그대로 남는다', () => {
    const apps: NotificationAppSetting[] = [
      {
        app: 'APPROVAL',
        enabled: true,
        items: [
          { item: 'APPROVAL_TURN', human: true, agent: null },
          { item: 'APPROVAL_REFERENCE', human: true, agent: null },
          { item: 'APPROVAL_RESULT', human: true, agent: null },
          { item: 'APPROVAL_APPROVER_UNAVAILABLE', human: true, agent: null },
        ],
      },
    ]
    expect(knownApps(apps)).toEqual(apps)
    for (const row of apps[0].items) {
      expect(cellView(true, row.human).present).toBe(true)
      expect(cellView(true, row.agent).present).toBe(false)
    }
  })
})
