// ① 합성 레이어 — 게이트 §1.1. 클라이언트 단순·설명가능 규칙으로
// 이미 받아온 위젯 데이터를 재가공한다(새 백엔드·AI 없음).
//   - 상태 카운트 스트립: 오늘 마감 · @멘션 · 안 읽음(또는 회신 필요) · 오늘 일정 (각 셀 = 모듈 딥링크)
//   - 먼저 볼 일: 크로스앱 급한 것만(마감 지난/오늘 + 멘션 + 회신 필요 메일), 최상위 포커스 카드 + 행 딥링크
// 페치 정책: notifications·mail·calendar 훅은 ③ 위젯 바디와 동일 키 → TanStack Query 가 dedupe(이중 페치 없음).
//   단 useMyIssueDues 는 어느 ③ 바디도 쓰지 않는 합성 전용 추가 쿼리다(마감 마커 — 스펙 허용).
import { AlertTriangle, CalendarClock, CheckCircle2, Mail, MessageCircle, MessageSquare, X } from 'lucide-react'
import { type MouseEvent, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import type { PriorityItem } from '@/api/priorityItems'
import { AiContent } from '@/components/ai/AiContent'
import { AiIcon } from '@/components/ai/AiIcon'
import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { useInboxActions } from '@/components/layout/InboxContext'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useMailSummary } from '@/hooks/queries/useMailSummary'
import { useMessagingSummary } from '@/hooks/queries/useMessagingSummary'
import { useMyIssueDues } from '@/hooks/queries/useMyIssueDues'
import { flattenNotificationPages, useNotifications } from '@/hooks/queries/useNotifications'
import { usePriorityItems } from '@/hooks/queries/usePriorityItems'
import { useVisibleCalendarEvents } from '@/hooks/queries/useVisibleCalendarEvents'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { isKeyboardClick } from '@/hooks/useRestoreFocusOnExit'
import { onTodayEvents, todayRange } from '@/lib/calendarRange'
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import { failedWithoutData, pausedWithoutData, showsLoadError, useAnyInterruptedWithoutData } from '@/lib/queryFailure'
import { cn } from '@/lib/utils'
import type { CalendarEvent, IssueDueMarker } from '@/types/calendar'
import type { MailSummary, MessagingSummary } from '@/types/dashboard'
import type { NotificationResponse } from '@/types/notification'

import { WidgetPausedStatus } from '../widgets/WidgetPausedAnnouncer'
import { attentionDescribedBy, attentionTotal, buildAttentionRows } from './buildAttentionRows'
import { computeSynthesisCounts } from './computeSynthesisCounts'
import { basisDateLabel, dateFromKey, dueQueryFrom, dueQueryTo } from './synthesisDates'
import { useSynthesisToday } from './useSynthesisToday'

// 위젯 추가 모달 프리뷰 전용(#브레인스토밍 2026-07-03) — 6개 하위 훅 각각의 응답을 그대로 미러링한
// 목데이터 뭉치. previewData 가 있으면 6개 훅 전부 enabled:false 로 끄고 이 값으로만 렌더한다.
export interface SynthesisPreviewData {
  dues: IssueDueMarker[]
  notifications: NotificationResponse[]
  mail: MailSummary
  events: CalendarEvent[]
  messaging: MessagingSummary
  priorityItems: PriorityItem[]
}

// 카운트 셀 — 로딩 시 셀만 스켈레톤(격리), 에러·끊김 시 '–'.
// to 가 있으면 모듈 딥링크(Link), onClick 이 있으면 액션 버튼(예: '멘션' → 알림 패널 열기).
// ai=true 이면 AI 분류 활성 신호(AiIcon 배지 + text-ai-accent 강조).
// testId: data-testid 속성 전달(E2E 셀 단위 검증용).
function CountCell({
  label,
  count,
  to,
  onClick,
  loading,
  error,
  paused,
  ai,
  testId,
}: {
  label: string
  count: number
  to?: string
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void
  loading: boolean
  error: boolean
  /** 받은 적 없이 끊겨 멈췄다 — 0 으로 말하지 않는다(WP-3604). 로딩·실패보다 먼저 본다. */
  paused: boolean
  ai?: boolean
  testId?: string
}) {
  const unknown = paused || error
  // 화면과 같은 순서(끊김 → 로딩 → 실패 → 건수)로 이름을 정한다 — 받는 중인 0 을 「0건」으로 읽지 않는다.
  const ariaLabel = paused
    ? `${label} ${LIST_PAUSED_LABEL}`
    : loading
      ? `${label} 불러오는 중`
      : error
        ? `${label} 불러오기 실패`
        : `${label} ${count}건`
  const className = `flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-md border border-border bg-card px-2 py-2 text-center hover:bg-muted/50 ${HOME_FOCUS_RING}`
  const inner = (
    <>
      {loading && !paused ? (
        <Skeleton className="h-6 w-8" />
      ) : (
        <span className="flex items-center gap-0.5 text-xl font-semibold text-ai-accent">
          {unknown ? '–' : count}
          {/* AI 분류 활성 시 AiIcon 아이콘으로 AI 신호 표시 — 이모지 대신 lucide 아이콘(ai-accent 토큰). */}
          {ai && !unknown && <AiIcon className="inline h-3 w-3 text-ai-accent" />}
        </span>
      )}
      {/* 라벨은 모바일 3열에서 한 줄 고정(꺾이면 셀 높이가 들쭉날쭉해진다, WP-142). 데스크톱 CSS 는 그대로(lg:whitespace-normal). */}
      <span className="whitespace-nowrap text-xs text-muted-foreground lg:whitespace-normal">{label}</span>
    </>
  )

  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-label={ariaLabel} data-testid={testId} className={className}>
        {inner}
      </button>
    )
  }
  return (
    <Link to={to ?? '#'} aria-label={ariaLabel} data-testid={testId} className={className}>
      {inner}
    </Link>
  )
}

// 소스별 아이콘 — 이슈(마감), 멘션(코멘트), 메일(AI 회신 필요), 메시지(DM/채널 대화).
// 메시지는 MessageCircle 로 멘션(MessageSquare) 과 구분.
const SOURCE_ICON = {
  이슈: CalendarClock,
  멘션: MessageSquare,
  메일: Mail,
  메시지: MessageCircle,
} as const

// WP-2076 · 리뷰 후속 — 「먼저 볼 일」 목록 상한(포커스 1 + 나머지 4). 목록과 스켈레톤 자리 수가
// 한 곳에서 나와야 자리 수가 어긋나지 않는다.
const ATTENTION_MAX_ROWS = 5

// 일부 소스만 끊긴 때의 문구(WP-3604) — 보이는 배너와 홈 밖에서의 읽기 도구 낭독이 같은 말을 쓴다.
const PARTIAL_PAUSED_LABEL = '연결이 끊겨 일부 항목을 불러오지 못했습니다'

/** ① 합성 레이어 — 카운트 스트립 + 먼저 볼 일 리스트. 소스별 에러/로딩 격리. */
export function SynthesisLayer({ previewData }: { previewData?: SynthesisPreviewData } = {}) {
  // '멘션' 셀 클릭 시 AppRail 의 알림 인박스 패널을 연다(전용 멘션 페이지 없음).
  const { openInbox } = useInboxActions()

  // CTA dismiss 상태 — localStorage 영속(reload 후에도 유지). key: home.mailCta.dismissed.
  const [ctaDismissed, setCtaDismissed] = useState(
    () => localStorage.getItem('home.mailCta.dismissed') === '1',
  )
  const attentionHeadingRef = useRef<HTMLHeadingElement>(null)
  // 닫으면 단추가 사라져 초점이 body 로 빠지므로, 사라지기 전에 늘 그려져 있는 「먼저 볼 일」 제목으로 옮긴다(WP-3549).
  const dismissCta = (e: MouseEvent<HTMLButtonElement>) => {
    const byKeyboard = isKeyboardClick(e)
    attentionHeadingRef.current?.focus({ preventScroll: true })
    // 낮은 창에서는 제목이 화면 위로 벗어나 있어, 키보드로 닫았으면 보이는 데까지만 굴린다.
    if (byKeyboard) attentionHeadingRef.current?.scrollIntoView({ block: 'nearest' })
    localStorage.setItem('home.mailCta.dismissed', '1')
    setCtaDismissed(true)
  }
  // 「오늘」 은 내 작업 위젯과 같은 서버(워크스페이스) 날짜(WP-2564). 미리보기·로딩·실패면 로컬 날짜.
  const { todayKey, ready: todayReady, serverKey, localKey, waiting } = useSynthesisToday(!previewData)
  // 오늘 일정 범위는 기준일 줄과 같은 기기 날짜(서버 오늘 조회 키의 날짜)로 잡는다(WP-2574 리뷰 후속).
  const { from, to } = todayRange(localKey)
  // 서버(한국 시간) 오늘과 기기 오늘이 다를 때만 값이 있는 기준일 문구.
  const basisLabel = basisDateLabel(serverKey, localKey)

  // 마감 이슈 — 1년 전~오늘로 한 번에 조회해 '오늘 마감' 카운트와 '지남+오늘' 주의 행을 분리 산출.
  // 기준일(서버 오늘)이 확정되기 전에는 조회하지 않는다 — 로컬 날짜로 먼저 세면 서버 날짜가 오며 조회 키·수가 바뀐다.
  // 완료·취소는 세지 않으니 서버에서 빼고 받는다 — 쌓인 완료 이슈 때문에 쪽 수가 늘지 않게(WP-3573).
  const dues = useMyIssueDues(dueQueryFrom(dateFromKey(localKey)), dueQueryTo(todayKey, to), { enabled: !previewData && todayReady, openOnly: true })

  // 멘션(코멘트 프록시) — 알림 목록 재사용(위젯과 동일 키 → dedupe).
  const notifs = useNotifications(!previewData)
  // 안 읽은 메일 — 카운트 + 최근(중요 메일 추출).
  const mail = useMailSummary({ enabled: !previewData })
  // 오늘 일정.
  const events = useVisibleCalendarEvents(from, to, { enabled: !previewData })
  // 메시징 요약 — 회신 대기 + AI 발굴 대화 카운트·recent 목록(홈 위젯과 동일 키 → TanStack Query dedupe).
  const messaging = useMessagingSummary({ enabled: !previewData })

  // AI 우선순위 점수(15분 배치) — sourceType+sourceId 로 매칭해 정렬 키로 사용. 아직 배치가 못 돈
  // 신규 후보는 매칭이 안 되므로 기존 소스 고정 순위로 폴백(정렬 실패로 전체가 깨지지 않도록 방어).
  const priority = usePriorityItems({ enabled: !previewData })
  const priorityItems: PriorityItem[] = previewData?.priorityItems ?? priority.data?.items ?? []

  // ── 카운트 산출(소스별 에러/로딩 격리, previewData 있으면 항상 로딩/에러 없음) ──────────
  const dueItems: IssueDueMarker[] = previewData?.dues ?? dues.data ?? []
  // 합성 레이어도 첫 페이지(최근 20건)만 필요 — 무한스크롤은 InboxPanel 담당(#610).
  const notifItems: NotificationResponse[] =
    previewData?.notifications ?? flattenNotificationPages(notifs.data?.pages)
  const mailData = previewData?.mail ?? mail.data
  const messagingData = previewData?.messaging ?? messaging.data
  // KPI 5종 집계는 모바일 접힘 한 줄(useSynthesisCounts)과 같은 순수 함수 하나로 계산한다(WP-161).
  // 메일은 AI 분류 활성이면 "회신 필요 N", 아니면 "안 읽음 N"(classifyOn 으로 라벨 스왑),
  // 메시징은 회신 대기 ∪ AI 발굴 dedup 값(백엔드 attentionCount)을 쓴다.
  const counts = computeSynthesisCounts({
    dues: dueItems,
    notifications: notifItems,
    mail: mailData,
    // 어제 종일 일정이 건수에 들어가지 않도록 오늘 날짜로 다시 거른다(WP-2198).
    // 거르는 날짜도 조회 범위와 같은 기기 날짜 키다 — 렌더 시각으로 거르면 자정 직후 날짜 확인(최대 60초) 전에 다시 그려질 때
    // 앞 날짜 범위로 받은 일정을 새 날짜로 걸러 0건이 된다(WP-2574 리뷰 후속).
    events: previewData?.events ?? onTodayEvents(events.data ?? [], localKey),
    messaging: messagingData,
    todayKey,
  })
  const classifyOn = counts.classifyOn

  // ── 먼저 볼 일 병합(클라이언트 규칙 — buildAttentionRows) ──────────────────
  // 에러난 소스는 빈 값으로 넘겨 행에서 뺀다(재조회 실패 시에도 이전 data 가 남아 있으므로 isError 로 게이트).
  const ok = (q: { isError: boolean }) => Boolean(previewData) || !q.isError
  const rows = buildAttentionRows({
    dues: ok(dues) ? dueItems : [],
    notifications: ok(notifs) ? notifItems : [],
    mailRecent: ok(mail) ? (mailData?.recent ?? []) : [],
    messagingRecent: ok(messaging) ? (messagingData?.recent ?? []) : [],
    priorityItems,
    todayKey,
  })
  // 기준일 확정 전에는 메일·멘션 행이 먼저 보이고 마감 행이 뒤에 끼어들어 순서가 바뀌므로 목록 전체를 로딩으로 둔다(WP-2564 리뷰 후속).
  const top = !previewData && !todayReady ? [] : rows.slice(0, ATTENTION_MAX_ROWS)
  // 행 Link 의 aria-label 이 보이는 meta(멘션 N · 시간 등)를 덮으므로 meta 를 aria-describedby 로 잇는다(WP-1891).
  // id 는 useId 접두 + 포커스 meta `-focus` · 포커스 출처 칩 `-focus-chip` / 리스트 meta `-${i}` · 리스트 출처 칩 `-chip-${i}`
  // (i 는 map 순번 — r.key 는 경로 문자열이라 IDREF 로 쓰지 않는다).
  const metaIdBase = useId()
  // WP-1902 — 출처 칩 id. 이름·meta 가 출처를 말하지 않는 행(메시지)만 설명에 잇는다(attentionDescribedBy).
  const focusChipId = `${metaIdBase}-focus-chip`
  const focusMetaId = `${metaIdBase}-focus`
  const focusAiId = `${metaIdBase}-focus-ai`
  // 행을 만드는 소스 중 실패한 것(WP-865) — 하나라도 실패하면 0건이어도 「먼저 볼 일이 없습니다」라고 말할 수 없고,
  // 행이 있어도 빠진 소스가 있음을 알린다. AI 우선순위(priority)는 정렬 점수만 주고 행을 만들지 않아(없으면 고정 순위로 폴백) 넣지 않는다.
  // 다시 시도는 실패한 소스만 다시 부른다.
  // 다시 부르는 동안(pending)에도 실패로 둔다 — 안내가 「먼저 볼 일이 없습니다」로 바뀌면 다시 시도의 초점이 사라진다(WP-881).
  // 행을 만드는 소스 넷 — 실패 판정(WP-865)과 스켈레톤 게이트(WP-2076)가 같은 집합을 쓰도록 한 곳에서 모은다.
  const attentionSources = [dues, notifs, mail, messaging]
  // 기준일 확정 전(마감 조회 보류)에는 마감 의존분도 로딩으로 본다.
  const dueLoading = !previewData && (!todayReady || dues.isLoading)
  const failedSources = previewData ? [] : attentionSources.filter(showsLoadError)
  // 행을 만드는 소스 4개 + AI 우선순위 — 빈 목록을 「먼저 볼 일이 없습니다」로 말하기 전에 봐야 할 실패(WP-3047).
  // 우선순위는 위 주석대로 failedSources(부분 실패 배너·스켈레톤 게이트)에는 넣지 않는다 — 행이 있는데 우선순위만 실패하면 「일부 항목을 불러오지 못했습니다」는 사실이 아니기 때문이다.
  // attentionFailed 에는 failedWithoutData(데이터 없이 실패)만 넣는다 — showsLoadError 은 캐시에 응답이 남은 채 재조회만 실패한
  // 경우(staleTime 5분 뒤 500)까지 안내로 그리는데, 그 실패는 정렬 점수 폴백이라 빈 목록이 맞아 안내를 띄우면 요동친다(WP-881).
  // concat 이 아니라 스프레드 배열 리터럴 — 쿼리 결과 타입이 제각각이라 .concat 은 타입이 안 맞는다.
  const attentionFailed = previewData ? [] : [...failedSources, ...(failedWithoutData(priority) ? [priority] : [])]

  // 우선순위 응답 전에는 빈 목록을 확정할 수 없다 — 「먼저 볼 일이 없습니다」를 먼저 그렸다가 실패 안내로 바뀌는 플리커를 막는다(WP-3047).
  // 다만 이미 실패해 안내를 보이는 동안(다시 시도 중 — TanStack Query 가 데이터 없이 실패한 쿼리를 다시 부르면 status 가 pending
  // 으로 돌아가 isLoading 이 참이 된다, WP-881)은 스켈레톤으로 되돌리지 않는다 — 안내 → 스켈레톤 → 안내 요동을 막는다.
  const attentionLoading =
    attentionSources.some((q) => q.isLoading) || (priority.isLoading && !showsLoadError(priority))

  // 연결 끊김(WP-3604) — 받은 적 없이 멈춘 조회는 실패도 로딩도 아니라 따로 본다. 다시 연결돼 받는 동안에도 안내를 잇는다.
  // 0건일 때는 AI 우선순위·기준일까지 본다(빈 목록을 확정할 수 없다). 행이 있으면 행을 만드는 소스만 본다(우선순위는 정렬 점수일 뿐).
  const emptyGroup = previewData ? [] : [...attentionSources, priority, ...waiting]
  const emptyInterrupted = useAnyInterruptedWithoutData(emptyGroup, undefined)
  const emptyPaused = top.length === 0 && emptyGroup.some(pausedWithoutData)
  const partialInterrupted = useAnyInterruptedWithoutData(previewData ? [] : attentionSources, undefined)
  const partialPaused = partialInterrupted && top.length > 0 && attentionSources.some(pausedWithoutData)

  // 제목에 쓰는 전체 건수(WP-3642) — 행을 만드는 소스를 모두 받았을 때만 센다. 받는 중·실패·끊김으로 빠진 소스가 있으면 일부만 센 수라 비워 둔다.
  const allReceived = Boolean(previewData) || attentionSources.every((q) => q.isSuccess)
  const total = top.length > 0 && allReceived ? attentionTotal(rows, { mail: mailData, messaging: messagingData }) : null

  // WP-2076 — 행을 만드는 소스 중 아직 응답이 없는 게 하나라도 있고, 실패 소스가 없으며(실패 안내를 스켈레톤이 가리지 않게),
  // 아직 행을 못 만들었으면 = 아무것도 확인 못 한 상태 → 실제와 같은 자리 수의 스켈레톤으로 자리를 채운다.
  // dueLoading(카운트 셀 로딩 플래그)은 스켈레톤 조건에 따로 넣지 않는다 — 이 조건이 기준일 미확정을 바깥 !todayReady 로,
  // 마감 로딩(dues.isLoading)을 dues ∈ attentionSources 인 attentionLoading 으로 이미 각각 다루기 때문이다.
  // dues 를 attentionSources 에서 빼지 말 것(빼면 마감 로딩이 새지 않는다).
  const showAttentionSkeleton =
    !previewData && top.length === 0 && (!todayReady || (failedSources.length === 0 && attentionLoading))

  // WP-2076 리뷰 후속 ③ — 240px 하한은 로딩 스켈레톤과 데이터(부분 오류 배너 226/234 포함) 분기에만 넣는다.
  // 미리 보기(previewData)에는 넣지 않고, 로딩이 끝난 빈 상태(46px)·오류(94px) 분기는 자연 높이를 그대로 둬
  // 「먼저 볼 일이 없습니다」 아래 ~190px 의 빈 자리가 남지 않게 한다. 240 은 네 분기 실측(스켈레톤 188·데이터 168·
  // 부분 오류 배너 226/234)을 덮는 하한이다.
  const attentionMinHeight = previewData ? undefined : 'min-h-[240px]'

  // 카운트 셀 로딩/에러 플래그(셀 단위 격리). previewData 있으면 항상 로딩/에러 없음으로 고정.
  // ai=true 이면 CountCell 이 AiIcon 배지를 표시(AI 분류 활성 신호).
  // testId: E2E 셀 단위 testid(선택적).
  const noQuery = { isLoading: false, isError: false }
  // 칸별 끊김 — 오늘 마감은 기준일 조회가 멈춰도 마감 조회를 시작하지 못하므로 함께 본다(WP-3604).
  const isPaused = (...queries: Parameters<typeof pausedWithoutData>[0][]) => !previewData && queries.some(pausedWithoutData)
  const cells: {
    label: string
    count: number
    to?: string
    onClick?: (e: MouseEvent<HTMLButtonElement>) => void
    q: { isLoading: boolean; isError: boolean }
    paused: boolean
    ai?: boolean
    testId?: string
  }[] = [
    { label: '오늘 마감', count: counts.dueToday, to: `/me/tasks/assigned?dueFrom=${todayKey}&dueTo=${todayKey}`, q: previewData ? noQuery : { isLoading: dueLoading, isError: dues.isError }, paused: isPaused(dues, ...waiting) },
    // 멘션: 전용 페이지가 없어 라우팅 대신 알림 인박스 패널을 연다(#273).
    { label: '멘션', count: counts.mention, onClick: (e) => openInbox(e.currentTarget), q: previewData ? noQuery : notifs, paused: isPaused(notifs) },
    // 메일 KPI 스왑: 분류 활성 시 "회신 필요 N"(AiIcon), 비활성 시 "안 읽음 N".
    classifyOn
      ? { label: '회신 필요', count: counts.mail, to: '/mail', q: previewData ? noQuery : mail, paused: isPaused(mail), ai: true }
      : { label: '안 읽음', count: counts.mail, to: '/mail', q: previewData ? noQuery : mail, paused: isPaused(mail) },
    { label: '오늘 일정', count: counts.event, to: '/calendar', q: previewData ? noQuery : events, paused: isPaused(events) },
    // 메시징 KPI — 회신 대기 + AI 발굴 합산. AI 신호 배지 표시. 딥링크: /chat.
    { label: '확인 필요', count: counts.chat, to: '/chat', q: previewData ? noQuery : messaging, paused: isPaused(messaging), ai: true, testId: 'kpi-messaging' },
  ]

  return (
    // 합성 레이어 카드 — 규칙 기반 집계이므로 외부 카드는 표준 Card. AI 발굴 행은 포커스 카드 내 AiContent 로 마킹.
    // 위젯 카드 안에 카드가 한 번 더 들어가 여백이 이중이 되지 않게 테두리·패딩·그림자·배경을 걷어낸다
    // (모바일 WP-142, 데스크톱 WP-3327).
    <Card data-testid="dashboard-synthesis" className="gap-0 border-0 bg-transparent py-0 shadow-none">
      <CardContent className="space-y-4 px-0 pt-0">
        {/* 상태 카운트 스트립 — 5셀(이슈·멘션·메일·일정·메시징), 각 셀 모듈 딥링크. */}
        <div className="grid grid-cols-3 gap-2 lg:grid-cols-5 lg:gap-4" data-testid="dashboard-counts">
          {cells.map((c) => (
            <CountCell
              key={c.label}
              label={c.label}
              count={c.count}
              to={c.to}
              onClick={c.onClick}
              loading={c.q.isLoading}
              error={c.q.isError}
              paused={c.paused}
              ai={c.ai}
              testId={c.testId}
            />
          ))}
        </div>

        {/* 기준일 한 줄(WP-2574) — 마감(서버·한국 시간)과 일정(이 기기 시간)의 오늘이 다를 때만. */}
        {basisLabel && (
          <p data-testid="dashboard-basis-date" className="text-xs text-muted-foreground">
            {basisLabel}
          </p>
        )}

        {/* 먼저 볼 일 — 크로스앱(이슈·멘션) 급한 것만. 최상위 1건은 포커스 카드로 강조. 비면 차분한 빈 상태. */}
        <div data-testid="dashboard-attention">
          {/* WP-1885: 요약 위젯(h2) 아래 소제목이므로 h3. */}
          <h3
            ref={attentionHeadingRef}
            // 안내를 닫은 뒤 초점을 받을 수 있게 tabIndex -1 — Tab 순서에는 끼지 않는다(WP-3549).
            tabIndex={-1}
            // scroll-mt: 굴려 맨 위에 붙어도 초점 링 위쪽이 잘리지 않게 띄운다.
            className={`mb-2 flex scroll-mt-2 items-center gap-2 rounded text-sm font-medium ${HOME_FOCUS_RING}`}
          >
            {/* 빈 상태(0건)면 경고 색 제거 — 경고 아이콘이 긍정 메시지와 모순되지 않도록. */}
            <AlertTriangle
              className={`h-4 w-4 ${top.length > 0 ? 'text-destructive' : 'text-muted-foreground'}`}
            />
            {/* 목록에 다 나오지 않았으면 옆에 알린다(WP-3642). {' '} 는 접근 이름의 낱말 경계다.
                「급한」은 받은 행을 순서대로 잘랐을 때만 붙인다 — 자리가 남았는데 받지 못한 건은 급한 정도를 견주지 않았다. */}
            먼저 볼 일{total != null ? ` (${total})` : ''}{' '}
            {total != null && total > top.length && (
              <span className="text-xs font-normal text-muted-foreground">{rows.length > top.length ? '급한 ' : ''}{top.length}건만 표시</span>
            )}
          </h3>
          {/* WP-2076 리뷰 후속: 최소 높이는 로딩 스켈레톤·데이터 분기 안에만 둔다 — 빈 상태·오류 분기와
              미리 보기는 자연 높이를 그대로 둬 빈 자리가 남지 않게 한다(attentionMinHeight). */}
          <div data-testid="dashboard-attention-body">
            {top.length === 0 && emptyInterrupted ? (
              // 끊김은 뼈대보다 먼저 — 멈춘 조회는 끝나지 않고, 다시 받는 동안에도 안내와 단추 초점이 남아야 한다(WP-3604).
              <LoadErrorState
                variant="inline"
                title={LIST_PAUSED_LABEL}
                queries={emptyGroup}
                paused={emptyPaused}
                muted
                silent
                className="rounded-md border border-border"
                testId="dashboard-attention-error"
              />
            ) : showAttentionSkeleton ? (
              // 아직 행을 만들 수 없을 때 — 실제 포커스 자리 1 + 행 자리 4 구조·높이 그대로 미리 그린다(도착 전후 시프트 없음).
              // aria-busy/aria-label: 스크린리더에 "불러오는 중"임을 알린다. role="status" — role 없는 div 의 aria-label 은
              // AT 가 무시할 수 있어 라이브 리전임을 role 로 밝힌다(WP-2076 리뷰).
              <div
                data-testid="dashboard-attention-skeleton"
                className={cn('space-y-2', attentionMinHeight)}
                role="status"
                aria-busy="true"
                aria-label="먼저 볼 일 불러오는 중"
              >
                <Skeleton className="h-11 rounded-lg border border-dashed" />
                {Array.from({ length: ATTENTION_MAX_ROWS - 1 }, (_, i) => (
                  <Skeleton key={i} data-testid="dashboard-attention-skeleton-row" className="h-7 rounded border-l-2 border-dashed" />
                ))}
              </div>
            ) : top.length === 0 && attentionFailed.length > 0 ? (
              <LoadErrorState
                variant="inline"
                title="먼저 볼 일을 불러오지 못했습니다"
                queries={attentionFailed}
                className="rounded-md border border-border"
                testId="dashboard-attention-error"
              />
            ) : top.length === 0 ? (
              <div
                className="flex items-center gap-2 rounded-md border border-border px-3 py-3 text-sm text-muted-foreground"
                data-testid="dashboard-attention-empty"
              >
                <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
                먼저 볼 일이 없습니다
              </div>
            ) : (
              <div className={cn('space-y-2', attentionMinHeight)}>
                {/* 일부 소스가 실패했는데 다른 소스 행은 있을 때 — 목록이 전부인 것처럼 보이지 않게 한 줄 알린다(WP-865). */}
                {/* 끊김(WP-3604)은 실패와 같은 자리에서 흐리게 — 다시 시도는 행 소스 전부를 부른다. */}
                {(partialInterrupted || failedSources.length > 0) && (
                  <LoadErrorState
                    variant="banner"
                    title={partialInterrupted ? PARTIAL_PAUSED_LABEL : '일부 항목을 불러오지 못했습니다'}
                    queries={partialInterrupted ? attentionSources : failedSources}
                    paused={partialPaused}
                    muted={partialInterrupted}
                    className="rounded-md border"
                    testId="dashboard-attention-partial-error"
                  />
                )}
                {/* 포커스 카드 — 최상위 1건 강조. AI 발굴(isAi)이면 AiContent 아우라로 마킹, 아니면 표준 ai-accent 보더. */}
                {(() => {
                  const f = top[0]
                  const FIcon = SOURCE_ICON[f.source]
                  const focusDescribedBy = attentionDescribedBy(f, focusChipId, focusMetaId)
                  const linkEl = (
                    <Link
                      to={f.to}
                      aria-label={f.ariaLabel}
                      // WP-1938: 포커스 카드는 「AI 발굴」 라벨이 카드 위에 보이므로 리스트 행(칩 → AI → meta)과 달리 맨 앞에 잇는다.
                      aria-describedby={f.isAi ? `${focusAiId} ${focusDescribedBy}` : focusDescribedBy}
                      data-testid="dashboard-attention-focus"
                      className={`flex items-center gap-3 rounded-lg border border-ai-accent bg-ai-accent-subtle px-3 py-2.5 hover:bg-ai-accent-subtle/80 ${HOME_FOCUS_RING}`}
                    >
                      <span id={focusChipId} className="flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        <FIcon className="h-3 w-3" />
                        {f.source}
                      </span>
                      <span className="truncate text-sm font-medium">{f.title}</span>
                      <span id={focusMetaId} className="ml-auto shrink-0 text-xs font-medium text-ai-accent">{f.meta}</span>
                    </Link>
                  )
                  // AI 발굴 신호가 있을 때만 AiContent 아우라 추가(aiReason 이 있는 대화 행).
                  return f.isAi ? (
                    <AiContent label="AI 발굴" labelId={focusAiId} data-testid="dashboard-synthesis-ai-focus">
                      {linkEl}
                    </AiContent>
                  ) : linkEl
                })()}
                {/* 나머지 항목 — 차분한 리스트. */}
                {top.length > 1 && (
                  <ul className="space-y-0.5 border-l-2 border-l-destructive pl-2">
                    {top.slice(1).map((r, i) => {
                      const Icon = SOURCE_ICON[r.source]
                      const metaId = `${metaIdBase}-${i}`
                      // WP-1902 — 출처 낱말이 이름·meta 에 없을 때만 칩을 설명에 잇는다(attentionDescribedBy, 시각 순: 칩 → meta).
                      const chipId = `${metaIdBase}-chip-${i}`
                      const aiId = `${metaIdBase}-ai-${i}`
                      return (
                        <li key={r.key}>
                          <Link
                            to={r.to}
                            aria-label={r.ariaLabel}
                            aria-describedby={attentionDescribedBy(r, chipId, metaId, aiId)}
                            className={`flex min-h-6 items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50 ${HOME_FOCUS_RING}`}
                          >
                            <span id={chipId} className="flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              <Icon className="h-3 w-3" />
                              {r.source}
                            </span>
                            <span className="truncate">{r.title}</span>
                            {/* WP-1938 — 색만으로 AI 를 가리지 않도록 AI 아이콘 + 읽히는 「AI 발굴」(링크 설명에 이어짐). */}
                            {r.isAi && (
                              <span id={aiId} data-testid="dashboard-attention-ai-mark" className="inline-flex shrink-0 items-center">
                                <AiIcon aria-hidden="true" className="size-3 text-ai-accent" />
                                <span className="sr-only">AI 발굴</span>
                              </span>
                            )}
                            {/* AI 발굴 신호 행은 meta 를 ai-accent 로 강조. */}
                            <span id={metaId} className={`ml-auto shrink-0 text-xs ${r.isAi ? 'text-ai-accent' : 'text-muted-foreground'}`}>{r.meta}</span>
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
          {/* 끊김 안내·배너는 alert 로 읽지 않아 여기서 알린다 — 본문이 바뀌어도 남는 자리에 둔다. 홈에서는 다른 위젯과 함께 한 번만 읽는다(WP-3604). */}
          <WidgetPausedStatus paused={emptyPaused || partialPaused} label={partialPaused ? PARTIAL_PAUSED_LABEL : undefined} />
        </div>
        {/* AI 메일 분류 CTA — 메일 요약을 받아 분류가 꺼진 것을 확인했고 dismiss 안 했을 때만 표시. localStorage 로 dismiss 영속.
            받기 전·첫 요청 실패에는 켰는지 모르므로 그리지 않는다 — 이미 켠 사람에게 떴다 사라지면 안에 있던 초점도 사라진다(WP-3549 리뷰 후속). */}
        {/* CTA 테두리 가시성 상향 — border-ai-accent/40 → /70 으로 대비 강화. */}
        {mailData && !classifyOn && !ctaDismissed && (
          <div
            data-testid="dashboard-mail-cta"
            className="mt-2 flex items-center gap-2 rounded-lg border border-dashed border-ai-accent/70 bg-ai-accent-subtle/40 px-3 py-2 text-xs text-muted-foreground"
          >
            <AiIcon className="h-3.5 w-3.5 shrink-0 text-ai-accent" />
            {/* 좁은 폭에선 문구가 어절 단위로 줄어들고 「켜기」·닫기는 줄지 않는다 — 링크가 「켜 / 기」로 꺾이던 문제(WP-603). */}
            <span className="min-w-0 break-keep">AI로 회신이 필요한 메일을 가려낼 수 있습니다</span>
            <Link to="/settings/mail" className={`shrink-0 whitespace-nowrap font-medium text-ai-accent hover:underline ${HIT_AREA_COARSE_TIGHT}`}>
              켜기
            </Link>
            <button
              type="button"
              aria-label="닫기"
              onClick={dismissCta}
              // 14px 아이콘만 있는 버튼 — 터치에서는 눌림 영역만 넓힌다(WP-734).
              // WP-2735: 데스크톱에서도 단추 박스를 24×24 로(최소 타겟). -my-1 로 상하 4px 를 상쇄해 CTA 줄 높이는 그대로 둔다.
              // 박스가 이미 24px 라 터치 확장은 10px(HIT_AREA_COARSE) 대신 5px(TIGHT)만 — 넓어진 박스 때문에 왼쪽으로 10px 확장하면 이웃 「켜기」 링크의 탭을 덮는다.
              className={`-my-1 ml-auto inline-flex size-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground ${HIT_AREA_COARSE_TIGHT}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
