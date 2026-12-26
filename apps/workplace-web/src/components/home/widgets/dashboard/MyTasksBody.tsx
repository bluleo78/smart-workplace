import { CheckCircle2 } from 'lucide-react'
import { useId } from 'react'
import { Link } from 'react-router-dom'

import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { dateFromKey } from '@/components/home/synthesis/synthesisDates'
import { useSynthesisToday } from '@/components/home/synthesis/useSynthesisToday'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Skeleton } from '@/components/ui/skeleton'
import { useMyIssues, useWatchedIssues } from '@/hooks/queries/useHomeQueries'
import { useMeToday } from '@/hooks/queries/useMeOverview'
import { formatRelativeTime } from '@/lib/formatters'
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import { buildMyTaskRows, dueLabel, type MyTaskBucket, type MyTaskRow, resolveWaitingCount } from '@/lib/myTasks'
import { failedWithoutData } from '@/lib/queryFailure'
import type { IssueSearchResponse } from '@/types/issue'

import { useWidgetLoadError } from '../useWidgetLoadError'
import { WidgetError } from '../WidgetError'
import { WidgetEmptyState } from './WidgetEmptyState'

// 버킷별 그룹 헤더 라벨 — 위급도 범주를 한 줄로 표시(행은 그룹 아래 정렬).
const BUCKET_LABEL: Record<MyTaskBucket, string> = {
  due: '마감 임박',
  blocked: '막힘',
  in_progress: '진행 중',
  todo: '시작 전',
  ai_followup: 'AI 질문',
  mention: '멘션·리뷰',
  watched: '구독 작업 변경',
}

// WP-2076 · 리뷰 후속: 항목 수별 본문 최소 높이 — 격리 스택(work-loop) 실측 자연 높이(1440·390 동일).
// 이 표는 **로딩 스켈레톤에만** 쓴다(로딩→데이터 전환의 자리 맞춤). 데이터·오류·미리 보기 분기는 자연
// 높이를 그대로 두어, count 10 에 항목이 적거나 빈 상태일 때 빈 자리가 남지 않는다(리뷰 후속 ①②).
// 3 은 3행 실측 200 이지만 빈 상태 실측 220 보다 작아 로딩(200)→빈 상태(220) 전환에서 20px 가 밀린다 —
// 표는 max(해당 count 실측, 빈 상태 220) 을 쓴다(5·10 은 실측 그대로 260·470).
// 남는 전환(설계상 감수): 로딩 하한을 데이터에 남기지 않으므로, 실제로 빈 상태가 되면 5 260→220(40px)·
// 10 470→220(250px) 만큼 아래로 줄어든다 — PR 본문 「남은 위험」에 그대로 적는다.
// 5 가 기본값이다(위젯 설정은 3·5·10 — backend 화이트리스트와 같은 값).
const BODY_MIN_HEIGHT_PX: Record<number, number> = { 3: 220, 5: 260, 10: 470 }
/** 로딩 스켈레톤 최소 높이(px) — 표에 없는 항목 수는 기본값 5 로 본다(설정 화이트리스트 밖 값). */
function bodyMinHeightPx(count: number): number {
  return BODY_MIN_HEIGHT_PX[count] ?? BODY_MIN_HEIGHT_PX[5]
}

/** 내 작업 위젯 본문 — 내가 할 열린 일을 위급도 그룹 리스트로, 비면 긍정적 빈 상태로 렌더. */
export default function MyTasksBody({
  count: limit = 5,
  previewData,
}: {
  count?: number
  previewData?: { assigned: IssueSearchResponse; watched: IssueSearchResponse }
}) {
  // WP-1899: 행 설명 id 접두 — 훅 규칙상 early return 전에 둔다.
  const base = useId()
  const assigned = useMyIssues({ assignee: 'me', size: 50 }, { enabled: !previewData })
  const watched = useWatchedIssues({ enabled: !previewData })
  // 어제/오늘 한 줄(WP-1484) — 개요 탭과 같은 요약. 미리보기(카탈로그)에선 부르지 않는다. 실패하면 줄 자리에 실패 안내·다시 시도를 보인다(WP-2566, 목록은 그대로).
  // 자정을 넘겨 새 날짜 응답을 기다리는 동안의 자리 데이터(어제 요약, WP-2571)는 이 줄을 숨긴다 — 목록은 그대로 보인다.
  const today = useMeToday({ enabled: !previewData })
  // 「오늘」 은 요약과 같은 서버(워크스페이스) 날짜(WP-2564) — 확정(ready) 전에는 로딩으로 둬 지남/오늘 분류가 중간에 바뀌지 않게 한다.
  const { todayKey, ready: todayReady, waiting: anchorWaiting } = useSynthesisToday(!previewData)
  // 요약만 실패(WP-2566) — 줄을 말없이 숨기면 0건으로 오해하므로 안내를 보인다. 위젯 전체 오류(isError)와 달리 목록은 남긴다.
  // failedWithoutData — 이전 요약(today.data)이 남은 재조회 실패는 그 줄을 그대로 두고, 보일 값이 아예 없을 때만 안내한다(재시도 중에도 유지, WP-881).
  const todayFailed = !previewData && failedWithoutData(today)
  // 실패 뒤 다시 부르는 중(todayFailed)에는 기준일 미확정(!todayReady)을 로딩으로 보지 않는다 — 보면 다시 시도를 누르는 순간 위젯 전체가
  // 스켈레톤이 되어 방금 누른 안내가 사라진다(WP-2566·WP-881). 이 동작은 이 위젯만 고른다: 같은 훅을 쓰는 요약·모바일 요약은 재시도 동안
  // 기존대로 로딩을 유지해, 로컬 날짜로 세다 서버 날짜로 바뀌는 값 점프가 없다(WP-2564).
  const loading = !previewData && (assigned.isLoading || watched.isLoading || (!todayReady && !todayFailed))
  // 둘 중 하나라도 실패하면 분류가 거짓이 되므로 전체를 에러 처리(#205). 끊김(WP-3604)은 기준일 조회까지 본다 — 기준일만 멈춰도 뼈대가 끝나지 않는다.
  const loadError = useWidgetLoadError(previewData ? [] : [assigned, watched, ...anchorWaiting])
  // 본문 최소 높이 — 아래 `loading` 분기에서만 읽는다(WP-2076 리뷰 후속 ①②). 그 분기는 `!previewData &&`
  // 로 시작하므로 미리 보기엔 없고, 오류·데이터 분기는 자연 높이를 그대로 둔다. count 표를 데이터 도착 뒤에도
  // 남기면 count 10 에 항목 1~2개·빈 상태일 때 ~250px 의 빈 자리가 늘 남기 때문이다.
  const minHeight = bodyMinHeightPx(limit)

  // 실패·끊김 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  // 최소 높이는 넣지 않는다 — 오류도 로딩이 끝난 뒤의 분기라 자연 높이를 쓴다(빈 자리 방지, 리뷰 후속 ①).
  if (loadError)
    return (
      <div data-testid="dash-mytasks-body">
        <WidgetError
          {...loadError}
          onRetry={() => {
            loadError.onRetry()
            // 목록과 오늘 요약이 함께 실패한 경우에도 한 번에 다시 받는다 — 요약만 남아 다시 실패하는 일이 없게.
            today.refetch()
          }}
          retrying={loadError.retrying || today.isFetching}
          testId="dash-mytasks-error"
        />
      </div>
    )
  // I3(a11y): 로딩 영역에 aria-busy + 라벨. role="status" — role 없는 div 의 aria-label 은 AT 가 무시할 수 있어 라이브 리전임을 role 로 밝힌다(WP-2076 리뷰).
  // flex + minHeight 로 스켈레톤이 실측 자연 높이(항목 수별 표)를 채운다 — 데이터가 표만큼 채워질 때 로딩→데이터 전환이 밀리지 않는다.
  if (loading)
    return (
      <div role="status" aria-busy="true" aria-label="불러오는 중" className="flex" style={{ minHeight }}>
        <Skeleton className="w-full" />
      </div>
    )

  // 서버 기준일의 로컬 정오 — buildMyTaskRows·dueLabel·마감 링크가 요약 주의 행과 같은 「오늘」 로 분류한다.
  const now = dateFromKey(todayKey)
  const result = buildMyTaskRows(
    previewData ? previewData.assigned.items : (assigned.data?.items ?? []),
    previewData ? previewData.watched.items : (watched.data?.items ?? []),
    limit,
    now,
    // 구독 이슈 「오늘 변동」은 updatedAt(브라우저 로컬 시각)과 실제 지금을 비교한다 — 서버 기준일과 섞으면 날짜가 어긋난 동안 0건이 된다.
    new Date(),
  )

  // 부제 수(WP-2930) — resolveWaitingCount 규칙: 목록에 다음 페이지가 없으면 목록에서 센 수, 있으면 서버 총수(오늘 요약 assignedOpen —
  // 자리 데이터여도 날짜 무관 값이라 써도 된다)와 목록 수 중 큰 값, 서버 총수가 없으면 목록 수에 「+」(more).
  const waiting = resolveWaitingCount(result.waitingCount, assigned.data?.hasMore === true, today.data?.assignedOpen)

  // due 버킷 필터용 상한 = 오늘+1(YYYY-MM-DD) — buildMyTaskRows 의 임박 기준과 동일.
  const dueToDate = new Date(now)
  dueToDate.setDate(dueToDate.getDate() + 1)
  const dueToParam = `${dueToDate.getFullYear()}-${String(dueToDate.getMonth() + 1).padStart(2, '0')}-${String(dueToDate.getDate()).padStart(2, '0')}`

  // 버킷 → 필터링된 조회 화면 딥링크. ai_followup/mention 은 데이터 소스 미존재라 링크 없음(향후).
  function groupLink(bucket: MyTaskBucket): string | undefined {
    switch (bucket) {
      case 'due':
        return `/me/tasks/assigned?dueTo=${dueToParam}`
      case 'blocked':
        return '/me/tasks/assigned?blocked=true'
      case 'in_progress':
        return '/me/tasks/assigned?status=IN_PROGRESS'
      case 'todo':
        return '/me/tasks/assigned?status=TODO'
      case 'watched':
        return '/me/tasks/watched'
      default:
        return undefined
    }
  }

  // 행별 우측 메타 — 그룹 헤더가 못 담는 "가변" 정보만(마감 D-n, 구독 변동 상대시간).
  // metaId: 행 Link 의 aria-describedby 가 이 span 을 가리키도록 단다(WP-1899).
  function meta(bucket: MyTaskBucket, dueDate: string | null, updatedAt: string, metaId: string) {
    if (bucket === 'due' && dueDate)
      return (
        <span id={metaId} className="shrink-0 text-xs font-semibold text-destructive">
          {dueLabel(dueDate, now)}
        </span>
      )
    if (bucket === 'watched')
      return (
        <span id={metaId} className="shrink-0 text-xs text-muted-foreground">
          {formatRelativeTime(updatedAt)}
        </span>
      )
    return null
  }

  // rows 는 이미 버킷 순 정렬 — 연속 동일 버킷을 그룹으로 묶는다.
  const groups: { bucket: MyTaskBucket; rows: MyTaskRow[] }[] = []
  for (const row of result.rows) {
    const last = groups[groups.length - 1]
    if (last && last.bucket === row.bucket) last.rows.push(row)
    else groups.push({ bucket: row.bucket, rows: [row] })
  }

  return (
    // WP-2076 리뷰 후속: 최소 높이를 넣지 않는다 — 데이터 도착 뒤에는 실제 콘텐츠 높이가 곧 높이여야
    // count 10 처럼 항목이 적을 때 빈 자리가 남지 않는다(로딩 자리는 위 스켈레톤 분기가 잡는다).
    <div data-testid="dash-mytasks">
      {todayFailed && (
        <LoadErrorState
          variant="banner"
          title="오늘 요약을 불러오지 못했습니다"
          queries={[today]}
          // WP-2926 리뷰 후속: 아래 간격은 부제 링크의 포인터 터치 확장(HIT_AREA_COARSE_TIGHT, 사방 5px) 이상이어야 한다 —
          // 간격 ≥ 확장 폭(5px) 이라 mb-1(4px) 이 아니라 mb-2(8px): 띠가 보일 때 링크 ::after 가 「다시 시도」 단추 아래를 덮지 않는다.
          className="mb-2 rounded border-b-0 px-2 py-1 text-xs"
          // 줄 안내의 다시 시도 단추를 작게 — 기본 크기(h-8)면 줄이 약 40px 로 커져 위젯 높이(WP-2076)를 민다.
          retryClassName="h-6 px-2 text-xs"
          testId="dash-mytasks-today-error"
        />
      )}
      {today.data && !today.isPlaceholderData && (
        // 누르면 내 작업 개요 탭 — 어제 한 일·오늘 할 일을 자세히 본다.
        // WP-2926: py-1.5 + text-xs 로 28px 박스를 만들어 WCAG 2.2 최소 타깃 24×24 을 넘기고(서브픽셀 미달 여유),
        // 포인터 터치에서만 HIT_AREA_COARSE_TIGHT 가 사방 5px 를 더 넓힌다. mb-3(12px) 간격은 이 확장 영역이
        // 바로 아래 부제 링크의 ::after 와 겹쳐 탭을 가로채지 않게 한다(hitArea.ts 주석의 이웃 덮기 경고).
        <Link
          to="/me/tasks/overview"
          className={`mb-3 block py-1.5 text-xs text-muted-foreground hover:text-ai-accent hover:underline ${HIT_AREA_COARSE_TIGHT}`}
          data-testid="dash-mytasks-today"
        >
          {/* 개요 탭과 같은 말(완료·마감 지남·답변 필요) — 아래 「할 일 n건」(맡은 처리할 이슈)과 겹치지 않게 「할 일」을 쓰지 않는다. */}
          어제 완료 <span className="font-medium text-foreground">{today.data.yesterdayCompleted}</span> · 마감 지남{' '}
          <span className={today.data.overdue > 0 ? 'font-medium text-destructive' : 'font-medium text-foreground'}>{today.data.overdue}</span> · 답변
          필요 <span className="font-medium text-foreground">{today.data.waiting}</span>
        </Link>
      )}
      {/* 헤더 부제 — 기다리는 건수(→할당) 또는 구독 총량(→구독). 숫자 자체가 필터 조회로 가는 링크.
          WP-2926: 두 갈래 링크 모두 min-h-7 + inline-flex 로 28px 박스를 만들어 WCAG 2.2 최소 타깃 24×24 을 넘기고,
          포인터 터치에서만 HIT_AREA_COARSE_TIGHT 가 사방 5px 를 더 넓힌다 — 위 오늘 요약 링크와의 간격 mb-3 이
          확장 영역이 이웃 타깃을 덮지 않게 한다(위 주석 참조). */}
      <div className="mb-2 text-sm text-muted-foreground">
        {result.isEmpty ? (
          // WP-2926: 28px 박스(min-h-7) + 터치 확장 5px — 최소 타깃 24×24 충족(빈 상태 갈래).
          // 글자 전체를 하나의 span 으로 감싸야 inline-flex 의 익명 flex 항목이 되어 끝 공백(「구독 중 」)이
          // CSS 공백 정리로 사라지지 않는다 — 그대로 두면 화면이 「구독 중20건」으로 붙어 나온다(리뷰 지적 1).
          <Link to="/me/tasks/watched" className={`inline-flex min-h-7 items-center hover:underline ${HIT_AREA_COARSE_TIGHT}`}>
            <span>
              구독 중 <span className="font-medium text-ai-accent">{result.watchedTotal}건</span>
            </span>
          </Link>
        ) : (
          // WP-2926: 같은 자리의 다른 마크업도 28px 박스(min-h-7) + 터치 확장 5px — 갈래를 둘 다 고쳐야 결함이 남지 않는다.
          // 표기(수 + 「+」)는 WP-2930 이 맞춘 main 쪽을 그대로 두고 className 만 얹는다(리뷰 지적 2).
          <Link to="/me/tasks/assigned" className={`inline-flex min-h-7 items-center hover:underline ${HIT_AREA_COARSE_TIGHT}`}>
            {/* 글자 전체를 하나의 span 으로 감싼다 — 아니면 inline-flex 가 「할 일 」의 끝 공백을 지운다(위 빈 상태 갈래와 같은 까닭). */}
            <span>
              할 일 <span className="font-medium text-ai-accent">{waiting.count}{waiting.more ? '+' : ''}건</span>
            </span>
          </Link>
        )}
      </div>

      {result.isEmpty ? (
        // 긍정적 빈 상태 — "0"을 결핍이 아닌 안심 신호로(#653: 공용 WidgetEmptyState 사용).
        <WidgetEmptyState
          icon={CheckCircle2}
          // 긍정 빈 상태는 '비었다'가 아니라 '다 끝냈다'를 뜻하므로 체크 아이콘은 muted 가 아닌 primary 로 둔다
          // (디자인 시스템 06 §B 예외 — 메일 회신 필요 0건 체크와 동일).
          tone="positive"
          title="지금 할 일이 없습니다"
          description="담당한 작업이 생기면 여기에 표시됩니다"
          // 빈 상태는 늘 다음 행동을 둔다(WP-1853). 오늘 구독 변동이 있으면 그 링크, 없으면 새 이슈 —
          // 「새로 만들기」 위젯과 같은 진입이며, 이슈 생성은 프로젝트 범위라 /projects 로 보낸다.
          cta={
            result.watchedToday > 0
              ? { label: `구독 작업 오늘 ${result.watchedToday}건 변경`, to: '/me/tasks/watched' }
              : { label: '새 이슈', to: '/projects' }
          }
          testId="dash-mytasks-empty"
        />
      ) : (
        <>
          {groups.map((group) => {
            const to = groupLink(group.bucket)
            const label = BUCKET_LABEL[group.bucket]
            return (
              <div key={group.bucket} className="mb-1.5 last:mb-0">
                {/* 그룹 헤더 — 링크면 해당 범주의 필터링된 조회 화면으로 이동. */}
                <div className="mb-0.5 px-1">
                  {to ? (
                    <Link
                      to={to}
                      className="text-sm font-medium text-muted-foreground hover:text-ai-accent hover:underline"
                    >
                      {label} →
                    </Link>
                  ) : (
                    <span className="text-sm font-medium text-muted-foreground">{label}</span>
                  )}
                </div>
                <ul className="space-y-0.5">
                  {group.rows.map(({ issue, bucket }) => {
                    // WP-1899: 이름(aria-label)은 제목만 두고, 이슈 키·마감/변동 시각은 aria-describedby 로 설명에 잇는다.
                    // meta 가 없는 행은 그 id 를 잇지 않는다(그린 요소와 같은 조건).
                    const keyId = `${base}-${issue.id}-key`
                    const metaId = `${base}-${issue.id}-meta`
                    const metaNode = meta(bucket, issue.dueDate, issue.updatedAt, metaId)
                    return (
                      <li key={issue.id}>
                        <Link
                          to={`/projects/${issue.projectKey}/issues/${issue.number}`}
                          aria-label={`이슈 열기: ${issue.title}`}
                          aria-describedby={[keyId, metaNode && metaId].filter(Boolean).join(' ')}
                          className={`flex min-h-6 items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50 ${HOME_FOCUS_RING}`}
                        >
                          <span id={keyId} className="shrink-0 text-xs text-muted-foreground">
                            {issue.projectKey}-{issue.number}
                          </span>
                          {/* 잘린 제목을 호버로 전부 읽게 title 에 전체 제목을 둔다(WP-2727, WP-2468 과 같은 방식) */}
                          <span className="flex-1 truncate" title={issue.title}>
                            {issue.title}
                          </span>
                          {metaNode}
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}
          <Link to="/me/tasks/assigned" className="mt-2 inline-block px-1 py-1 text-xs text-ai-accent hover:underline">
            전체 보기 →
          </Link>
        </>
      )}
    </div>
  )
}
