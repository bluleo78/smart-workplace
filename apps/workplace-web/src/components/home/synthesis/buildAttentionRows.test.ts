// buildAttentionRows(WP-412) — '먼저 볼 일' 행 병합·정렬 규칙 단위 테스트.
// 홈 E2E 가 화면으로 확인하던 규칙(메일 제외/포함, 어텐션 대화 필터, 크로스앱 정렬, AI 점수 정렬·폴백)을 여기로 옮겼다.
import { describe, expect, it } from 'vitest'

import type { PriorityItem } from '@/api/priorityItems'
import type { IssueDueMarker } from '@/types/calendar'
import type { ConversationSummaryItem, MailSummaryItem } from '@/types/dashboard'
import type { NotificationResponse } from '@/types/notification'

import { attentionDescribedBy, type AttentionRowsInput, attentionTotal, buildAttentionRows } from './buildAttentionRows'

const TODAY = '2026-06-16'

function due(over: Partial<IssueDueMarker>): IssueDueMarker {
  return { issueId: 1, projectKey: 'WP', number: 7, title: '이슈', dueDate: '2020-01-01', ...over }
}

function mention(over: Partial<NotificationResponse>): NotificationResponse {
  return {
    id: 1,
    type: 'ISSUE_COMMENT_MENTION',
    actorId: 3,
    actorName: '홍길동',
    actorKind: 'HUMAN',
    issueId: 2,
    projectKey: 'WP',
    issueNumber: 8,
    issueTitle: '멘션 이슈',
    commentId: 1,
    eventId: null,
    eventTitle: null,
    eventStartsAt: null,
    read: false,
    createdAt: '2026-06-16T00:00:00Z',
    ...over,
  }
}

function mail(over: Partial<MailSummaryItem>): MailSummaryItem {
  return {
    id: 100,
    accountId: 1,
    subject: '계약서 회신 요청',
    fromAddress: 'a@b.com',
    fromName: '거래처',
    snippet: null,
    receivedAt: '2026-06-16T00:00:00Z',
    seen: false,
    hasAttachment: false,
    aiCategory: 'ACTION',
    aiNeedsReply: true,
    ...over,
  }
}

function convo(over: Partial<ConversationSummaryItem>): ConversationSummaryItem {
  return {
    kind: 'CHANNEL',
    conversationId: 12,
    label: '#dev',
    lastAuthorName: '박서연',
    lastMessagePreview: '배포 여부 확인',
    lastMessageAt: '2026-06-16T00:05:00Z',
    unreadCount: 1,
    mentioned: false,
    needsReply: false,
    newThreadReplyCount: 0,
    aiReason: null,
    ...over,
  }
}

function score(sourceType: string, sourceId: string, total: number): PriorityItem {
  return { sourceType, sourceId, title: 't', deepLink: '/x', importanceScore: total, urgencyScore: 0, reason: 'r' }
}

function build(over: Partial<AttentionRowsInput>) {
  return buildAttentionRows({
    dues: [],
    notifications: [],
    mailRecent: [],
    messagingRecent: [],
    priorityItems: [],
    todayKey: TODAY,
    ...over,
  })
}

describe('buildAttentionRows — 마감 이슈', () => {
  it('지난 마감은 "마감 지남", 오늘 마감은 "오늘 마감", 미래 마감은 제외한다', () => {
    const rows = build({
      dues: [
        due({ issueId: 1, title: '지연', dueDate: '2020-01-01' }),
        due({ issueId: 2, title: '오늘', dueDate: TODAY }),
        due({ issueId: 3, title: '내일', dueDate: '2026-06-17' }),
      ],
    })
    expect(rows.map((r) => [r.title, r.meta])).toEqual([
      ['지연', '마감 지남'],
      ['오늘', '오늘 마감'],
    ])
    expect(rows[0]).toMatchObject({ to: '/projects/WP/issues/7', ariaLabel: '이슈 열기: 지연', source: '이슈', sourceChipDescribed: false })
  })
})

describe('buildAttentionRows — 완료·취소 이슈 제외(WP-675)', () => {
  it('마감 지남·오늘 마감 행에 완료(DONE)·취소(CANCELED) 이슈는 넣지 않는다', () => {
    const rows = build({
      dues: [
        due({ issueId: 1, title: '오늘-TODO', dueDate: TODAY, status: 'TODO' }),
        due({ issueId: 2, title: '오늘-DONE', dueDate: TODAY, status: 'DONE' }),
        due({ issueId: 3, title: '오늘-CANCELED', dueDate: TODAY, status: 'CANCELED' }),
        due({ issueId: 4, title: '어제-DONE', dueDate: '2020-01-01', status: 'DONE' }),
        due({ issueId: 5, title: '어제-IN_PROGRESS', dueDate: '2020-01-01', status: 'IN_PROGRESS' }),
      ],
    })
    expect(rows.map((r) => r.title)).toEqual(['어제-IN_PROGRESS', '오늘-TODO'])
  })
})

describe('buildAttentionRows — 메일', () => {
  it('회신 필요(aiNeedsReply true·안읽음)만 진입하고 pending(null)·읽은 메일·일반 안읽음은 제외한다', () => {
    const rows = build({
      mailRecent: [
        mail({ id: 100, subject: '계약서 회신 요청' }),
        mail({ id: 101, subject: '뉴스레터', aiNeedsReply: null }),
        mail({ id: 102, subject: '읽음', seen: true }),
        mail({ id: 103, subject: '월간 보고서', aiNeedsReply: false }),
      ],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      title: '계약서 회신 요청',
      meta: '회신 필요',
      to: '/mail/1?messageId=100',
      ariaLabel: '메일 열기: 계약서 회신 요청',
      sourceChipDescribed: false,
    })
  })

  it('제목이 없으면 "(제목 없음)"으로 표시한다', () => {
    expect(build({ mailRecent: [mail({ subject: null })] })[0].title).toBe('(제목 없음)')
  })

  // WP-2030 리뷰 후속: 받은 기밀 메일은 머리말을 뺀 제목, 메타·이름에 「기밀」
  it('기밀 메일은 「[기밀]」 머리말을 빼고 메타·이름에 기밀을 적는다', () => {
    const [row] = build({ mailRecent: [mail({ subject: '[기밀] 단가 협상안', confidential: true })] })
    expect(row.title).toBe('단가 협상안')
    expect(row.meta).toBe('기밀 · 회신 필요')
    expect(row.ariaLabel).toBe('메일 열기: 단가 협상안 (기밀)')
  })

  it('기밀이 아니면 「[기밀]」 으로 시작하는 제목도 그대로 둔다', () => {
    const [row] = build({ mailRecent: [mail({ subject: '[기밀] 공지' })] })
    expect(row.title).toBe('[기밀] 공지')
    expect(row.meta).toBe('회신 필요')
  })
})

describe('buildAttentionRows — 메시징', () => {
  it('어텐션 신호(멘션·회신·AI발굴·새 답글)가 없는 대화는 제외한다', () => {
    expect(build({ messagingRecent: [convo({ label: '#잡담' })] })).toEqual([])
  })

  it('meta 는 AI발굴 > 멘션 > 회신 > 새 답글 우선순위로 정한다', () => {
    const metaOf = (over: Partial<ConversationSummaryItem>) => build({ messagingRecent: [convo(over)] })[0].meta
    expect(metaOf({ aiReason: '질문', mentioned: true, needsReply: true })).toBe('확인 필요')
    expect(metaOf({ mentioned: true, needsReply: true })).toBe('멘션')
    expect(metaOf({ needsReply: true, newThreadReplyCount: 2 })).toBe('회신')
    expect(metaOf({ newThreadReplyCount: 2 })).toBe('새 답글 2')
  })

  it('채널은 /chat/channels, DM 은 /chat/dms 로 딥링크하고 AI 발굴이면 isAi', () => {
    const [ch] = build({ messagingRecent: [convo({ conversationId: 12, aiReason: '질문' })] })
    expect(ch).toMatchObject({ to: '/chat/channels/12', ariaLabel: '대화 열기: #dev', isAi: true, sourceChipDescribed: true })
    const [dm] = build({ messagingRecent: [convo({ kind: 'DM', conversationId: 7, label: '이대리', needsReply: true })] })
    expect(dm).toMatchObject({ to: '/chat/dms/7', ariaLabel: '대화 열기: 이대리', isAi: false })
  })
})

describe('buildAttentionRows — 멘션 묶음', () => {
  it('같은 이슈 멘션은 한 줄로 묶어 건수·시각을 붙이고, 단건은 "멘션" 만 쓴다', () => {
    const rows = build({
      notifications: [
        mention({ id: 1, issueId: 7, issueNumber: 7, issueTitle: 'A', createdAt: '2026-06-16T01:00:00Z' }),
        mention({ id: 2, issueId: 7, issueNumber: 7, issueTitle: 'A', createdAt: '2026-06-16T03:00:00Z' }),
        mention({ id: 4, issueId: 8, issueNumber: 8, issueTitle: 'B', createdAt: '2026-06-16T00:00:00Z' }),
      ],
    })
    expect(rows.map((r) => r.title)).toEqual(['A', 'B'])
    expect(rows[0].meta).toMatch(/^멘션 2 · /)
    expect(rows[0]).toMatchObject({ to: '/projects/WP/issues/7', ariaLabel: '알림 열기: A (멘션 2건)', sourceChipDescribed: false })
    expect(rows[1]).toMatchObject({ meta: '멘션', ariaLabel: '알림 열기: B' })
  })

  it('묶음의 AI 점수는 매칭된 항목 중 최고값을 쓴다', () => {
    const rows = build({
      notifications: [mention({ id: 1, issueId: 7 }), mention({ id: 2, issueId: 7 })],
      priorityItems: [score('MENTION', '1', 10), score('MENTION', '2', 40)],
    })
    expect(rows[0].aiScore).toBe(40)
  })

  it('멘션 없는 일반 댓글(COMMENTED) 알림은 「멘션」 행으로 올리지 않는다(WP-1092)', () => {
    const rows = build({ notifications: [mention({ id: 1, type: 'COMMENTED' })] })
    expect(rows).toEqual([])
  })
})

describe('buildAttentionRows — 정렬', () => {
  it('AI 점수가 없으면 이슈(urgency 0) → 메시지(1) → 메일(2) 순서다', () => {
    const rows = build({
      dues: [due({ title: '마감 지난 이슈' })],
      mailRecent: [mail({ subject: '계약 검토 요청' })],
      messagingRecent: [convo({ aiReason: '배포 여부 질문' })],
    })
    expect(rows.map((r) => r.source)).toEqual(['이슈', '메시지', '메일'])
  })

  it('같은 urgency 안에서는 최신순이다(멘션·메시지 교차)', () => {
    const rows = build({
      notifications: [mention({ issueTitle: '옛 멘션', createdAt: '2026-06-16T00:00:00Z' })],
      messagingRecent: [convo({ label: '#새 대화', needsReply: true, lastMessageAt: '2026-06-16T02:00:00Z' })],
    })
    expect(rows.map((r) => r.title)).toEqual(['#새 대화', '옛 멘션'])
  })

  it('양쪽 다 AI 점수가 있으면 소스 고정 순위 대신 점수합산 내림차순이다', () => {
    const rows = build({
      dues: [due({ issueId: 1, title: '이슈 A' })],
      notifications: [mention({ id: 2, issueTitle: '멘션 B' })],
      priorityItems: [score('ISSUE_DUE', '1', 20), score('MENTION', '2', 180)],
    })
    expect(rows.map((r) => r.title)).toEqual(['멘션 B', '이슈 A'])
    expect(rows.map((r) => r.aiScore)).toEqual([180, 20])
  })

  it('한쪽이라도 AI 점수가 없으면(배치 전 신규 후보) 기존 urgency 순위로 폴백한다', () => {
    const rows = build({
      dues: [due({ issueId: 1, title: '이슈 A' })],
      notifications: [mention({ id: 2, issueTitle: '멘션 B' })],
      priorityItems: [score('MENTION', '2', 180)],
    })
    expect(rows.map((r) => r.title)).toEqual(['이슈 A', '멘션 B'])
  })

  it('마감 이슈는 마감일이 이른 것부터 — 오늘 마감이 5건이어도 지난 이슈가 앞이다(WP-3642)', () => {
    const rows = build({
      dues: [
        ...[1, 2, 3, 4, 5].map((n) => due({ issueId: n, title: `오늘 ${n}`, dueDate: TODAY })),
        due({ issueId: 6, title: '어제', dueDate: '2026-06-15' }),
        due({ issueId: 7, title: '한 달 전', dueDate: '2026-05-16' }),
      ],
    })
    expect(rows.map((r) => r.title)).toEqual(['한 달 전', '어제', '오늘 1', '오늘 2', '오늘 3', '오늘 4', '오늘 5'])
  })

  it('AI 점수가 같거나 한쪽에만 있으면 마감일이 이른 것이 앞이다(WP-3642)', () => {
    const dues = [due({ issueId: 1, title: '오늘', dueDate: TODAY }), due({ issueId: 2, title: '지난', dueDate: '2026-05-16' })]
    const titles = (priorityItems: PriorityItem[]) => build({ dues, priorityItems }).map((r) => r.title)
    expect(titles([score('ISSUE_DUE', '1', 50), score('ISSUE_DUE', '2', 50)])).toEqual(['지난', '오늘'])
    expect(titles([score('ISSUE_DUE', '1', 50)])).toEqual(['지난', '오늘'])
    // 점수가 다르면 점수순 그대로
    expect(titles([score('ISSUE_DUE', '1', 90), score('ISSUE_DUE', '2', 50)])).toEqual(['오늘', '지난'])
  })

  it('AI 점수가 같으면 소스 고정 순위(이슈 → 멘션)로 정한다(WP-3642)', () => {
    const rows = build({
      dues: [due({ issueId: 1, title: '이슈 A' })],
      notifications: [mention({ id: 2, issueTitle: '멘션 B' })],
      priorityItems: [score('ISSUE_DUE', '1', 50), score('MENTION', '2', 50)],
    })
    expect(rows.map((r) => r.title)).toEqual(['이슈 A', '멘션 B'])
  })
})

describe('attentionTotal — 받지 못한 건까지 센 전체 건수(WP-3642)', () => {
  const mails = (needsReplyCount: number, recent = [mail({ id: 1 }), mail({ id: 2 })], classificationActive = true) => ({ unreadCount: 0, needsReplyCount, classificationActive, recent })
  const chats = (attentionCount: number, recent: ConversationSummaryItem[]) => ({ unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount, recent })
  const total = (m: ReturnType<typeof mails>, c: ReturnType<typeof chats>) =>
    attentionTotal(build({ dues: [due({})], mailRecent: m.recent, messagingRecent: c.recent }), { mail: m, messaging: c })

  it('메일·대화는 서버 합계에서 이미 받은 것을 뺀 만큼 더한다', () => {
    expect(total(mails(12), chats(3, [convo({ needsReply: true })]))).toBe(1 + 12 + 3)
  })

  it('나를 멘션한 채널은 서버 합계에 들어 있어 두 번 세지 않는다', () => {
    // 서버의 needsReply 는 DM 에만 참이라 채널 멘션은 mentioned 만 온다.
    expect(total(mails(2), chats(1, [convo({ mentioned: true, needsReply: false })]))).toBe(1 + 2 + 1)
  })

  it('서버 합계에 들지 않는 대화(새 답글만)는 받지 못한 수를 줄이지 않는다', () => {
    const recent = [convo({ conversationId: 1, mentioned: true }), convo({ conversationId: 2, newThreadReplyCount: 1 }), convo({ conversationId: 3, aiReason: '질문' })]
    // 마감 1 + 메일 2 + 받은 대화 3 + 받지 못한 확인 필요 대화 5(합계 7 중 멘션·AI 발굴 2건만 받음)
    expect(total(mails(2), chats(7, recent))).toBe(1 + 2 + 3 + 5)
  })

  it('메일 분류가 꺼져 있거나 요약이 없으면 받은 행만 센다', () => {
    expect(total(mails(12, [], false), chats(0, []))).toBe(1)
    expect(attentionTotal(build({ dues: [due({})] }), { mail: undefined, messaging: undefined })).toBe(1)
  })
})

describe('출처 칩 접근 설명(WP-1902) — 이름·meta 가 출처를 말하지 않는 행만 칩을 잇는다', () => {
  it('attentionDescribedBy — 이을 행은 칩 → meta 순, 아니면 meta 만', () => {
    expect(attentionDescribedBy({ sourceChipDescribed: true, isAi: false }, 'c', 'm')).toBe('c m')
    expect(attentionDescribedBy({ sourceChipDescribed: false, isAi: false }, 'c', 'm')).toBe('m')
  })
  it('attentionDescribedBy — AI 발굴 행은 칩 → AI → meta 순(WP-1938)', () => {
    expect(attentionDescribedBy({ sourceChipDescribed: true, isAi: true }, 'c', 'm', 'a')).toBe('c a m')
    expect(attentionDescribedBy({ sourceChipDescribed: false, isAi: true }, 'c', 'm', 'a')).toBe('a m')
    expect(attentionDescribedBy({ sourceChipDescribed: false, isAi: false }, 'c', 'm', 'a')).toBe('m')
    expect(attentionDescribedBy({ sourceChipDescribed: true, isAi: true }, 'c', 'm')).toBe('c m')
  })
})
