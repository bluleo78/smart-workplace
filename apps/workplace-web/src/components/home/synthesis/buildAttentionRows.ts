// '먼저 볼 일' 행 병합·정렬 규칙(WP-412) — SynthesisLayer 가 그리던 판단 로직을 순수 함수로 뺐다.
// 화면 없이 규칙(어떤 항목이 끼는지·meta 문구·딥링크·정렬 순서)을 단위 테스트로 고정하기 위함이다.
import type { PriorityItem } from '@/api/priorityItems'
import { formatRelativeTime, parseUtcDate } from '@/lib/formatters'
import { mailDisplaySubject, mailOpenLabel } from '@/lib/mailConfidentialSubject'
import { isNeedsReply } from '@/lib/mailNeedsReply'
import type { IssueDueMarker } from '@/types/calendar'
import type { MailSummary, MessagingSummary } from '@/types/dashboard'
import type { NotificationResponse } from '@/types/notification'

import { notifLabel } from '../notifTarget'
import { isClosedDue } from './computeSynthesisCounts'
import { groupMentionNotifs } from './groupMentions'

// 먼저 볼 일 한 행의 표준 모델.
// source: 소스 앱 구분 — '이슈'(urgency 0), '멘션'·'메시지'(urgency 1), '메일'(urgency 2, AI 회신 필요).
// isAi: AI 발굴 신호(대화 행의 aiReason) — meta 를 text-ai-accent 로 강조하고, 접근 설명에 「AI 발굴」·리스트 행 AI 아이콘을 둔다(WP-1938).
export interface AttentionRow {
  key: string
  source: '이슈' | '멘션' | '메일' | '메시지'
  title: string
  meta: string // 우측 정렬 메타(마감/시각)
  to: string
  ariaLabel: string
  // 출처 칩을 접근 설명에 이을지(WP-1902) — 이름(「이슈 열기」·「메일 열기」)이나 meta(「멘션 …」)가 이미 출처를 말하는 행은 false.
  // 행을 만드는 곳에서 이름·meta 와 함께 정한다 — 문구를 바꾸는 사람이 같은 자리에서 이 값도 본다.
  sourceChipDescribed: boolean
  urgency: number // 작을수록 위(0=마감지남/오늘 이슈, 1=멘션·메시지, 2=회신 필요 메일)
  order: number // 같은 urgency 안의 순서 값, 클수록 위(마감 이슈=마감일 epoch 의 음수, 그 밖=최신 시각 epoch ms)
  isAi?: boolean // AI 발굴 신호(대화 행 aiReason)
  aiScore: number | null // AI 배치 점수합산(없으면 null, 정렬 시 urgency 폴백)
}

/**
 * 행 병합 입력 — 각 소스의 이미 받아온 데이터.
 * 에러난 소스는 호출부가 빈 값으로 넘긴다(TanStack Query 는 재조회 실패 시에도 이전 data 를 유지하므로
 * 에러 소스를 빼는 판단은 호출부의 isError 게이트 몫).
 */
export interface AttentionRowsInput {
  dues: IssueDueMarker[]
  notifications: NotificationResponse[]
  mailRecent: MailSummary['recent']
  messagingRecent: MessagingSummary['recent']
  /** AI 우선순위 점수(15분 배치) — sourceType+sourceId 로 매칭해 정렬 키로 쓴다. */
  priorityItems: PriorityItem[]
  /** 오늘 날짜 키(yyyy-MM-dd, 서버(워크스페이스) 날짜 — 없으면 로컬) — 마감 지남/오늘 판정 기준. */
  todayKey: string
}

/**
 * 크로스앱 급한 것(마감 지남/오늘 이슈·멘션·회신 필요 메일·어텐션 대화)을 한 목록으로 합쳐 정렬해 돌려준다.
 * 표시 개수 제한(상위 5건)은 화면 몫이라 호출부가 자른다.
 */
export function buildAttentionRows(input: AttentionRowsInput): AttentionRow[] {
  const { todayKey, priorityItems } = input
  // 아직 배치가 못 돈 신규 후보는 매칭이 안 되므로 null → 기존 소스 고정 순위로 폴백(정렬 실패로 전체가 깨지지 않도록 방어).
  const priorityScoreOf = (sourceType: string, sourceId: string): number | null => {
    const match = priorityItems.find((i) => i.sourceType === sourceType && i.sourceId === sourceId)
    return match ? match.importanceScore + match.urgencyScore : null
  }
  const rows: AttentionRow[] = []

  // 1) 마감 지남/오늘 이슈 — urgency 0.
  for (const d of input.dues) {
    // 완료·취소된 이슈는 이미 끝난 일이라 넣지 않는다(WP-675).
    if (d.dueDate <= todayKey && !isClosedDue(d)) {
      const overdue = d.dueDate < todayKey
      rows.push({
        key: `due-${d.issueId}`,
        source: '이슈',
        title: d.title,
        meta: overdue ? '마감 지남' : '오늘 마감',
        to: `/projects/${d.projectKey}/issues/${d.number}`,
        ariaLabel: `이슈 열기: ${d.title}`,
        sourceChipDescribed: false,
        urgency: 0,
        // 마감일이 이른(오래 지난) 것이 위 — 오늘 마감에 밀려 지난 이슈가 빠지지 않게 epoch 를 음수로 둔다(WP-3642).
        order: -parseUtcDate(`${d.dueDate}T00:00:00Z`).getTime(),
        aiScore: priorityScoreOf('ISSUE_DUE', String(d.issueId)),
      })
    }
  }

  // 2) @멘션(안 읽은 코멘트 멘션·이슈 챗 멘션·AI 질문 — isMentionLike) — urgency 1.
  // WP-258: 같은 이슈에 코멘트가 여러 번 달리면 같은 제목 줄이 반복됐다 → 이동 대상(notifTarget) 기준으로
  // 묶어 한 줄 + 건수·최신 시각("멘션 2 · 3시간 전")으로 보여준다. 단건은 다른 행과 같은 짧은 라벨('멘션') 유지.
  // 상단 '멘션' 카운트 셀은 묶기 전 건수 그대로.
  for (const g of groupMentionNotifs(input.notifications)) {
    const n = g.latest
    // AI 점수 대표값 — 묶음 중 최고 점수(배치가 일부만 채점했어도 매칭된 값 중 가장 급한 것을 따른다).
    const scores = g.items
      .map((it) => priorityScoreOf('MENTION', String(it.id)))
      .filter((s): s is number => s != null)
    const count = g.items.length
    rows.push({
      key: `notif-${g.key}`,
      source: '멘션',
      title: notifLabel(n),
      meta: count > 1 ? `멘션 ${count} · ${formatRelativeTime(n.createdAt)}` : '멘션',
      to: g.to,
      ariaLabel: `알림 열기: ${notifLabel(n)}${count > 1 ? ` (멘션 ${count}건)` : ''}`,
      sourceChipDescribed: false,
      urgency: 1,
      order: parseUtcDate(n.createdAt).getTime(),
      aiScore: scores.length > 0 ? Math.max(...scores) : null,
    })
  }

  // 3) 회신 필요 메일(분류 활성 + aiNeedsReply===true && 안 읽음) — urgency 2.
  // pending(aiNeedsReply null)은 제외 — AI 판정 전 상태라 노이즈.
  for (const m of input.mailRecent) {
    if (isNeedsReply(m)) {
      rows.push({
        key: `mail-${m.id}`,
        source: '메일',
        // 받은 기밀 메일은 머리말을 뺀 제목 + 메타에 「기밀」(공통 행이라 배지 대신 글자 — WP-2030 리뷰 후속)
        title: mailDisplaySubject(m),
        meta: m.confidential ? '기밀 · 회신 필요' : '회신 필요',
        // accountId 기반 딥링크 — Task 6 가 소비.
        to: `/mail/${m.accountId}?messageId=${m.id}`,
        ariaLabel: mailOpenLabel(m),
        sourceChipDescribed: false,
        urgency: 2,
        order: parseUtcDate(m.receivedAt ?? '1970-01-01T00:00:00Z').getTime(),
        aiScore: priorityScoreOf('MAIL_NEEDS_REPLY', String(m.id)),
      })
    }
  }

  // 4) 메시징 어텐션 대화 — urgency 1(멘션과 동렬, 최신순으로 교차 정렬).
  // 필터: 멘션·회신 대기·AI발굴·새 스레드 답글 중 하나라도 있는 것만.
  for (const c of input.messagingRecent) {
    const isAttention = c.mentioned || c.needsReply || c.aiReason != null || c.newThreadReplyCount > 0
    if (!isAttention) continue

    // meta: 신호 우선순위(AI발굴 > 멘션 > 회신 > 새 답글).
    const meta =
      c.aiReason != null
        ? '확인 필요'
        : c.mentioned
          ? '멘션'
          : c.needsReply
            ? '회신'
            : `새 답글 ${c.newThreadReplyCount}`

    rows.push({
      key: `chat-${c.conversationId}`,
      source: '메시지',
      title: c.label,
      meta,
      // DM은 /chat/dms/:id, 채널은 /chat/channels/:id 딥링크.
      to: c.kind === 'DM' ? `/chat/dms/${c.conversationId}` : `/chat/channels/${c.conversationId}`,
      ariaLabel: `대화 열기: ${c.label}`,
      sourceChipDescribed: true,
      urgency: 1,
      order: c.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0,
      isAi: c.aiReason != null,
      aiScore: priorityScoreOf('MESSAGE_ATTENTION', String(c.conversationId)),
    })
  }

  // 양쪽 AI 점수가 있고 다르면 점수합산 내림차순. 그 밖(동점·한쪽이라도 null)은 urgency → order 순
  // (마감 이슈는 마감일이 이른 것, 멘션·메시지·메일은 최신 것이 위).
  rows.sort((a, b) => {
    if (a.aiScore != null && b.aiScore != null && a.aiScore !== b.aiScore) {
      return b.aiScore - a.aiScore
    }
    return a.urgency - b.urgency || b.order - a.order
  })
  return rows
}

/**
 * 「먼저 볼 일」 전체 건수(WP-3642) — 메일·대화 요약은 최근 몇 건만 주므로, 서버 합계에서 이미 받은 것을 뺀 만큼을 행 수에 더한다.
 * 뺄 때는 서버 합계와 같은 기준으로 센다: 회신 필요 메일(분류가 켜졌을 때만 유효), 안 읽은 DM·멘션·AI 발굴 대화.
 * 응답의 needsReply 는 DM 에만 참이라 멘션된 채널은 mentioned 로 따로 본다. 새 스레드 답글만 있는 대화는 합계에 없다.
 */
export function attentionTotal(rows: AttentionRow[], { mail, messaging }: { mail: MailSummary | undefined; messaging: MessagingSummary | undefined }): number {
  const missingMails = mail?.classificationActive ? mail.needsReplyCount - mail.recent.filter(isNeedsReply).length : 0
  const missingChats = messaging ? messaging.attentionCount - messaging.recent.filter((c) => c.needsReply || c.mentioned || c.aiReason != null).length : 0
  return rows.length + Math.max(0, missingMails) + Math.max(0, missingChats)
}

/**
 * 행 Link 의 aria-describedby 값 — 출처 칩을 이을 행이면 「칩 id meta id」(보이는 순서), 아니면 meta id 만(WP-1902).
 * AI 발굴 행(isAi)이고 aiId 가 주어지면 칩 다음·meta 앞에 AI 표식 id 를 낀다(WP-1938).
 * 포커스 카드와 목록 행이 같은 규칙을 쓰도록 한 곳에 둔다 — 다만 포커스 카드의 AI 라벨은 카드 위에 보이므로
 * aiId 를 넘기지 않고 호출부가 맨 앞에 붙인다(WP-1938).
 */
export function attentionDescribedBy(row: Pick<AttentionRow, 'sourceChipDescribed' | 'isAi'>, chipId: string, metaId: string, aiId?: string): string {
  const ids: string[] = []
  if (row.sourceChipDescribed) ids.push(chipId)
  if (row.isAi && aiId) ids.push(aiId)
  ids.push(metaId)
  return ids.join(' ')
}
