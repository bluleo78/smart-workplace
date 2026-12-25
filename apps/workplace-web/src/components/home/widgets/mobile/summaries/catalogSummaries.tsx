// 카탈로그 위젯 모바일 타일 요약 한 줄(WP-142) — 각 위젯(chatWidgetRegistry 컴포넌트)이 params 로 부르는 쿼리와
// 같은 필터·인자를 쓴다. 카탈로그 위젯은 모바일에서 모두 타일형이라 본문 대신 이 한 줄만 보인다.
// WP-160: 한 줄에 필요한 만큼만 받는다 — 프로젝트·연락처는 이름 MAX_NAMES 개, 메일은 최신 1건(별도 쿼리 키).
// 이슈 목록은 응답에 전체 건수(total)가 없고 타일 건수 배지가 받은 건수(items.length)·hasMore 로 "N"/"N+" 를 그리므로,
// 크기를 줄이면 배지 문구가 바뀌어 위젯과 같은 조회를 유지한다. 노트·드라이브·채널은 원래 목록 자체가 작아 그대로 둔다.
import { MailConfidentialPrefix } from '@/components/mail/MailConfidentialBadge'
import { useContactsHead } from '@/hooks/queries/useContacts'
import { useDriveSpaces } from '@/hooks/queries/useDriveSpaces'
import { useActivity,useMyIssues } from '@/hooks/queries/useHomeQueries'
import { useMailAccounts } from '@/hooks/queries/useMailAccounts'
import { useMailMessagesHead } from '@/hooks/queries/useMailMessages'
import { useMessagingSummary } from '@/hooks/queries/useMessagingSummary'
import { useMyChannels } from '@/hooks/queries/useMyChannels'
import { useProjects } from '@/hooks/queries/useProjects'
import { useWidgetSavedView } from '@/hooks/queries/useWidgetSavedView'
import { useWikiSpaces } from '@/hooks/queries/useWikiSpaces'
import { channelHashName } from '@/lib/channelHashName'
import { parseContactTypeFilter } from '@/lib/contactTypeFilter'
import { mailDisplaySubject } from '@/lib/mailConfidentialSubject'
import type { MailFolder } from '@/types/mailMessage'

import { mailSender } from '../../dashboard/bodyRules'
import type { MobileSummaryProps } from '../types'
import { Muted } from './Muted'
import { summarize, useNextCalendarEvent } from './summarize'
import { eventTimeLabel, joinNames, MAX_NAMES, pickBusiestChannel, totalUnread } from './summaryLogic'

/** 이슈 목록 — 건수 + 최상위 1건(키·제목). IssueListWidget 과 같은 params 기본값. */
export function IssueListSummary({ params, render }: MobileSummaryProps) {
  // 저장한 뷰 모드(WP-2319) — 데스크톱 본문(IssueListWidget)과 같은 판정·같은 데이터 훅. 뷰를 고른 위젯은 어디서도 「내 이슈」를 보이지 않는다.
  const saved = useWidgetSavedView(params)
  const q = useMyIssues(params ?? { assignee: 'me' }, { enabled: !saved.viewMode })

  if (saved.viewMode) {
    // 로딩·오류 판정은 데스크톱과 같다 — 뷰 목록을 받는 중이거나 결과를 기다리는 중이면 로딩, 어느 조회든 실패면 오류.
    const state = { isLoading: saved.status === 'loading', isError: saved.status === 'error', paused: saved.paused }
    return summarize(render, [state], () => {
      if (saved.status === 'missing') {
        return {
          status: 'ready',
          text: (
            <>
              <Muted>뷰를 찾을 수 없음</Muted> <Muted>설정에서 다른 뷰를 고르세요</Muted>
            </>
          ),
        }
      }
      const items = saved.items ?? []
      const top = items[0]
      if (!top) return { status: 'ready', text: <Muted>이슈 없음</Muted> }
      return {
        status: 'ready',
        count: items.length,
        // 뷰 결과는 첫 쪽만 받는다 — 서버가 더 있다고 하면 「N+」(데스크톱 본문과 같은 기준).
        countMore: saved.hasMore,
        prefix: (
          <span className="text-xs text-muted-foreground">
            {top.projectKey}-{top.number}
          </span>
        ),
        text: top.title,
      }
    })
  }

  return summarize(render, [q], () => {
    const items = q.data?.items ?? []
    const top = items[0]
    if (!top) return { status: 'ready', text: <Muted>이슈 없음</Muted> }
    return {
      status: 'ready',
      // 한 페이지만 받으므로 다음 페이지가 있으면 "N+"(페이지 크기에서 멈춘 수를 전체로 오인하지 않게).
      count: items.length,
      countMore: q.data?.hasMore === true,
      prefix: (
        <span className="text-xs text-muted-foreground">
          {top.projectKey}-{top.number}
        </span>
      ),
      text: top.title,
    }
  })
}

/** 메일 목록 — 폴더 최신 1건(발신자·제목). MailListWidget 과 같은 계정·폴더·필터 해석. */
export function MailListSummary({ params, render }: MobileSummaryProps) {
  const folder = ((params?.folder as string) || 'INBOX') as MailFolder
  const query = (params?.query as string) || ''
  const unreadOnly = params?.unreadOnly === true
  const accounts = useMailAccounts()
  const accountId = (params?.accountId as number | undefined) ?? accounts.data?.[0]?.id ?? undefined
  // 요약은 최신 1건만 보므로 1건만 받는다(WP-160). 필터(폴더·검색어·안 읽음)는 MailListWidget 과 같다.
  const messages = useMailMessagesHead(accountId, folder, query, unreadOnly, 1)
  // 메일 목록 쿼리는 계정이 정해졌을 때만 돈다 — 계정이 없으면 그 쿼리의 로딩은 기다리지 않는다(오류는 둘 다 본다).
  const messagesState = {
    isLoading: Boolean(accountId) && messages.isLoading,
    isError: messages.isError,
    data: messages.data,
    fetchStatus: messages.fetchStatus,
  }
  // 계정이 정해진 위젯은 계정 목록의 끊김을 보지 않는다 — 받아 둔 메일을 가리지 않게(WP-3565).
  const accountsState = params?.accountId == null ? accounts : { isLoading: accounts.isLoading, isError: accounts.isError, paused: false }
  return summarize(render, [accountsState, messagesState], () => {
    if (!accountId) return { status: 'ready', text: <Muted>연결된 메일 계정 없음</Muted> }
    const first = messages.data?.[0]
    if (!first) return { status: 'ready', text: <Muted>메일 없음</Muted> }
    return {
      status: 'ready',
      text: (
        <>
          <span className="font-medium">{mailSender(first)}</span> · {/* 한 줄 요약이라 배지 대신 「기밀 · 」 글자 + 머리말 뺀 제목(WP-2030 리뷰 후속) */}
          {first.confidential && <MailConfidentialPrefix />}
          {mailDisplaySubject(first)}
        </>
      ),
    }
  })
}

/** 캘린더 — 다음 일정 1건(시각·제목). CalendarWidget 과 같은 범위 계산. */
export function CalendarSummary({ params, render }: MobileSummaryProps) {
  const { query, next } = useNextCalendarEvent(params)
  return summarize(render, [query], () => {
    if (!next) return { status: 'ready', text: <Muted>예정된 일정 없음</Muted> }
    return {
      status: 'ready',
      prefix: <span className="text-muted-foreground tabular-nums">{eventTimeLabel(next)}</span>,
      text: next.title,
    }
  })
}

/** 활동 피드 — 최신 활동 1건(행위자·이슈 제목). */
export function ActivitySummary({ params, render }: MobileSummaryProps) {
  const q = useActivity(params?.actorKind as string | undefined)
  return summarize(render, [q], () => {
    const a = q.data?.items[0]
    if (!a) return { status: 'ready', text: <Muted>최근 활동 없음</Muted> }
    return {
      status: 'ready',
      text: (
        <>
          <span className="text-muted-foreground">{a.actorName}</span> {a.issueTitle}
        </>
      ),
    }
  })
}

/** 노트 — 스페이스 이름 나열. */
export function WikiSummary({ render }: MobileSummaryProps) {
  const q = useWikiSpaces()
  return summarize(render, [q], () => ({
    status: 'ready',
    text: joinNames((q.data ?? []).map((s) => s.name)) || <Muted>노트 스페이스 없음</Muted>,
  }))
}

/** 연락처 — 이름 나열. ContactsWidget 과 같은 검색·유형·조직·직함 인자. */
export function ContactsSummary({ params, render }: MobileSummaryProps) {
  const search = (params?.search as string) ?? ''
  // WP-3240: 위젯 인자 type 이 알려진 값이 아니면 'ALL'.
  const typeFilter = parseContactTypeFilter(params?.type)
  const org = (params?.org as string) || undefined
  const title = (params?.title as string) || undefined
  // 이름 MAX_NAMES 개만 나열하므로 그만큼만 받는다(WP-160, 무한 스크롤 첫 페이지 30명 대신).
  const q = useContactsHead(search, typeFilter, org, title, MAX_NAMES)
  return summarize(render, [q], () => ({
    status: 'ready',
    text: joinNames((q.data?.items ?? []).map((c) => c.name)) || <Muted>연락처 없음</Muted>,
  }))
}

/** 프로젝트 — 이름 나열. 이름 MAX_NAMES 개만 보이므로 그만큼만 받는다(WP-160, ProjectsWidget 의 20건 대신). */
export function ProjectsSummary({ render }: MobileSummaryProps) {
  const q = useProjects(0, MAX_NAMES)
  return summarize(render, [q], () => ({
    status: 'ready',
    text: joinNames((q.data?.content ?? []).map((p) => p.name)) || <Muted>프로젝트 없음</Muted>,
  }))
}

/** 드라이브 — 공간 이름 나열. */
export function DriveSummary({ render }: MobileSummaryProps) {
  const q = useDriveSpaces()
  return summarize(render, [q], () => ({
    status: 'ready',
    text: joinNames((q.data ?? []).map((s) => s.name)) || <Muted>드라이브 공간 없음</Muted>,
  }))
}

/**
 * 채널 — 안 읽음 합계 배지 + 최신 채널·마지막 메시지 미리보기. 미리보기는 홈 대화 요약(useMessagingSummary.recent)의
 * 첫 채널 항목에서 가져오고(새 API 없음), recent 에 채널이 없으면 안 읽음이 가장 많은 채널명만 보인다.
 */
export function ChannelsSummary({ render }: MobileSummaryProps) {
  const q = useMyChannels()
  const messaging = useMessagingSummary()
  // 미리보기(대화 요약)는 보조 정보라 로딩만 기다리고, 실패하면 채널명 폴백으로 그린다(오류는 채널 목록만 본다).
  return summarize(render, [q, { isLoading: messaging.isLoading, isError: false }], () => {
    const channels = q.data ?? []
    const latest = messaging.data?.recent.find((c) => c.kind === 'CHANNEL')
    const busiest = pickBusiestChannel(channels)
    if (!latest && !busiest) return { status: 'ready', text: <Muted>참여 중인 채널 없음</Muted> }
    return {
      status: 'ready',
      count: totalUnread(channels),
      text: latest ? (
        <>
          <span className="font-medium">{channelHashName(latest.label)}</span>{' '}
          <span className="text-muted-foreground">{latest.lastMessagePreview}</span>
        </>
      ) : (
        <span className="font-medium">{busiest ? channelHashName(busiest.name) : null}</span>
      ),
      meta:
        !latest && busiest && busiest.unreadCount > 0 ? (
          <span className="text-xs text-muted-foreground">안 읽음 {busiest.unreadCount}</span>
        ) : undefined,
    }
  })
}
