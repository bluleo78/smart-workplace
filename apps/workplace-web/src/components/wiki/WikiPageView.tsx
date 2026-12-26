import { useQuery } from '@tanstack/react-query'
import { BookOpen, FileQuestion } from 'lucide-react'
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'

import { AiLabel } from '@/components/ai/AiLabel'
import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { EmptyState } from '@/components/layout/EmptyState'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { appTitleTextClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget'
import { Button } from '@/components/ui/button'
import { buildWikiContext } from '@/lib/aiScreenContext/builders/wiki'
import { isNotFoundError } from '@/lib/api-error'
import { busyOutlineProps, busyPrimaryProps } from '@/lib/busyControl'
import { useFailureKindWithoutData } from '@/lib/queryFailure'
import { wikiSpaceShareTarget } from '@/lib/shareTarget'
import { cn } from '@/lib/utils'

import { wikiApi } from '../../api/wiki'
import { useIsDeletingWikiPage } from '../../hooks/queries/useWikiMutations'
import { useWikiPage } from '../../hooks/queries/useWikiPage'
import { useWikiSpaces } from '../../hooks/queries/useWikiSpaces'
import { useWikiTree } from '../../hooks/queries/useWikiTree'
import { wikiKeys } from '../../hooks/queries/wikiKeys'
import { useDocumentTitle } from '../../hooks/useDocumentTitle'
import { useWikiLastVisitedKey } from '../../hooks/useWikiLastVisitedKey'
import {
  clearWikiLastVisited,
  isWikiPageGone,
  readWikiLastVisited,
  writeWikiLastVisited,
} from '../../lib/wikiLastVisited'
import { isHtmlPage } from './html-document/wikiHtmlDocument'
import { WikiHtmlDocumentView } from './html-document/WikiHtmlDocumentView'
import { type NewWikiPageStart, useCreateWikiPageAndOpen } from './useCreateWikiPageAndOpen'
import { WikiEditor } from './WikiEditor'
import { WikiPageSkeleton } from './WikiPageSkeleton'
import {
  type ConfirmedLoadState,
  type GoneErrorState,
  holdEditorMount,
  type NetworkArrivalState,
  trackConfirmedLoad,
  trackGoneError,
  trackNetworkArrival,
  wikiPageViewMode,
} from './wikiPageViewMode'
import { useWikiRoutes } from './WikiRoutesContext'
import { canEditWikiSpace, isWikiSpaceReadOnly, isWikiSpaceUnavailable } from './wikiSpaceUnavailable'
import { WikiSpaceUnavailableState } from './WikiSpaceUnavailableState'

/** 선택된 페이지를 로드해 에디터를 마운트. 미선택 시 DS §2.5 빈 상태(4요소) 표시. */
export function WikiPageView({
  pageId,
  spaceId,
  recordLastVisited = true,
  loadErrorExit = true,
}: {
  pageId: number | null
  spaceId: number
  /** false 면 「마지막으로 본 노트」를 기록·정리하지 않는다 — 프로젝트 탭(WP-1481)은 노트 앱의 복원 위치를 건드리지 않는다. */
  recordLastVisited?: boolean
  /**
   * false 면 불러오기 실패 안내에 「노트 목록으로」를 두지 않는다(WP-3050) — 데스크톱 프로젝트 탭은 노트 홈이 첫 페이지를 바로 열어
   * 실패한 그 페이지로 되돌아올 수 있고, 트리가 곁에 있어 나갈 길이 이미 있다.
   */
  loadErrorExit?: boolean
}) {
  // 다시 시도(LoadErrorState)가 refetch·isFetching 을 써야 해 결과 전체도 pageQuery 로 받는다(WP-3050).
  const pageQuery = useWikiPage(pageId)
  const { data: page, isLoading, isError, error, isSuccess, isFetching } = pageQuery
  // 실패 종류(404·403 이면 true)를 다시 부르는 동안에도 잇는다(WP-3050, lib/queryFailure) — 본문 자리 분기(wikiPageViewMode 'load-error')가 쓴다.
  const failureIsGone = useFailureKindWithoutData(pageQuery, pageId, isWikiPageGone)
  // 네트워크로 처음 도착한 노트의 에디터 마운트는 미룬 값으로(WP-2790) — 조회 결과 알림은 동기 렌더라 에디터 트리 전체가 한 작업으로 그려졌다.
  // 미룬 값은 낮은 우선순위로 다시 그려 렌더가 쪼개져 양보한다. 그동안은 skeleton 을 그대로 둔다. 캐시에서 바로 나온 노트는 미루지 않는다(holdEditorMount).
  const deferredPage = useDeferredValue(page)
  const [arrival, setArrival] = useState<NetworkArrivalState>({ pageId: null, sawLoading: false })
  const nextArrival = trackNetworkArrival(arrival, { pageId, isLoading })
  if (nextArrival !== arrival) setArrival(nextArrival)
  // 이번 방문에서 조회 성공을 확인했는지 — 캐시만으로는 확인하지 않고, 노트가 바뀌면(노트 없음 포함) 버린다(WP-296).
  // 렌더 중 상태 갱신(바뀌었을 때만)으로 같은 렌더에 반영한다 — effect 로 미루면 한 프레임 동안 예전 확인으로 그린다.
  const [confirmState, setConfirmState] = useState<ConfirmedLoadState>({ pageId: null, confirmed: false })
  const nextConfirm = trackConfirmedLoad(confirmState, { pageId, dataId: page?.id, isSuccess, isFetching })
  if (nextConfirm !== confirmState) setConfirmState(nextConfirm)
  // 보던 노트가 지워졌거나 볼 수 없게 된 실패(404·403)는 다음 성공까지 기억한다(WP-3636) — HTML 문서의 안내가 쓴다.
  const gone = isError && isWikiPageGone(error)
  const [goneState, setGoneState] = useState<GoneErrorState>({ pageId: null, error: null })
  const nextGone = trackGoneError(goneState, { pageId, isSuccess, goneError: gone ? error : null })
  if (nextGone !== goneState) setGoneState(nextGone)
  // 내가 지우는 중이면 곧 다른 화면으로 옮긴다 — 그 사이에는 안내를 그리지 않는다(WP-3636).
  const deletingByMe = useIsDeletingWikiPage(pageId, spaceId)
  const { create: createPage, isPending: createPending } = useCreateWikiPageAndOpen(spaceId)
  const navigate = useNavigate()
  // 실패·접근 불가 안내의 「노트 목록으로」가 함께 쓰는 나가는 길 — 노트 홈.
  const goNoteHome = () => navigate(routes.homePath())
  const routes = useWikiRoutes()
  const lastVisitedKey = useWikiLastVisitedKey()

  // WP-54: 위키 화면 컨텍스트 — 스페이스 이름은 캐시된 스페이스 목록에서(WikiSidebar 와 같은 쿼리).
  // 스페이스 루트(pageId 없음)·로딩·에러 중에는 page=null 로 scope 만 싣는다(미로딩 데이터를 사실로 보내지 않음).
  // 스페이스 루트도 이 컴포넌트가 렌더하므로 페이지당 등록은 1개다.
  const spaces = useWikiSpaces()
  const spaceName = spaces.data?.find((s) => s.id === spaceId)?.name ?? null
  const screenContext = useMemo(
    () =>
      buildWikiContext({
        spaceId,
        spaceName,
        page: pageId != null && !isError && page ? { id: page.id, title: page.title, updatedAt: page.updatedAt } : null,
      }),
    [spaceId, spaceName, pageId, isError, page],
  )
  useRegisterAiScreenContext(screenContext)
  // WP-3535: 공간 첫 화면의 빈 상태 문구를 페이지 유무로 가른다 — 사이드바와 같은 캐시를 쓴다.
  // 이 문구는 첫 화면에만 있으므로 노트를 연 동안에는 여기서 구독하지 않는다. early return 앞에 둔다(훅 순서).
  const tree = useWikiTree(pageId == null ? spaceId : null)
  // WP-2860: 노트를 열지 않은 스페이스 첫 화면의 ⇧⌘, 대상 — 스페이스 링크. 노트를 열면 null(WikiEditor 가 노트를 등록),
  // 이름(spaceName)은 목록에 보이는 스페이스에만 있다 — 이름이 없으면(로딩 중·볼 수 없는 스페이스) null. early return 앞에 둔다(훅 순서).
  const spaceShareTarget = useMemo(
    () => (pageId == null && spaceName != null ? wikiSpaceShareTarget(routes.spacePath(spaceId), spaceName) : null),
    [pageId, spaceId, spaceName, routes],
  )
  useRegisterShareTarget(spaceShareTarget)
  // 탭 제목 — 노트를 열었으면 「{노트 제목} · 노트」, 공간 첫 화면이면 「{공간} · 노트」(WP-814).
  useDocumentTitle([
    pageId != null ? (page?.id === pageId && !isError ? page.title || '제목 없음' : null) : spaceName,
    '노트',
  ])

  // 로드에 성공한 페이지를 "마지막으로 본 노트"로 기록 — /wiki 재진입 시 WikiIndexRedirect 가 복원한다.
  // 보던 중 삭제·권한 상실(404/403)된 페이지가 기록돼 있으면 지워, 에러 화면의 「노트 목록으로」가
  // 같은 페이지로 되돌아오지 않게 한다.
  const loadedPageId = isError ? undefined : page?.id
  useEffect(() => {
    if (!recordLastVisited || !lastVisitedKey) return
    if (loadedPageId != null) writeWikiLastVisited(lastVisitedKey, loadedPageId)
    else if (gone && pageId != null && readWikiLastVisited(lastVisitedKey) === pageId) clearWikiLastVisited(lastVisitedKey)
  }, [recordLastVisited, lastVisitedKey, loadedPageId, gone, pageId])

  // 「최근」(WP-1764) — 불러온 노트를 연 것으로 서버에 기록한다. 노트가 바뀔 때(id)만 한 번 — 재조회·재렌더로는 다시 부르지 않는다.
  // 이 화면은 공유 토큰으로 열지 않으므로(공유 화면은 WikiSharePage) 토큰 요청은 여기 오지 않는다. 실패는 무시(목록 기록일 뿐).
  // 마지막으로 기록한 id 를 ref 로 기억한다 — 재조회 실패 뒤 회복(id → undefined → 같은 id)을 새 열기로 세지 않기 위해.
  const recordedOpenIdRef = useRef<number | null>(null)
  useEffect(() => {
    if (loadedPageId == null || recordedOpenIdRef.current === loadedPageId) return
    recordedOpenIdRef.current = loadedPageId
    // 「최근」 목록은 화면에 들어올 때마다 다시 받으므로(useWikiRecent refetchOnMount) 여기서 캐시를 무효화하지 않는다.
    wikiApi.recordOpen(loadedPageId).catch(() => {})
  }, [loadedPageId])

  // 본문 자리 분기 — 이 화면에서 불러온 노트는 재조회가 실패해도(삭제 SSE 뒤 404) 에디터를 유지한다(WP-296).
  const mode = wikiPageViewMode({ pageId, isLoading, isError, dataId: page?.id, loadedInThisView: nextConfirm.confirmed, failureIsGone })
  /**
   * 없거나 볼 수 없게 된 노트의 안내 — 'error' 분기와, 보던 HTML 문서가 지워진 때(WP-3636)가 함께 쓴다.
   * 404 면 이 페이지를 덮는 공유가 있는지 먼저 묻는다(WP-987) — 스페이스 멤버가 아닌 사람이 노트 주소를 받았으면 공유 보기로 옮겨 연다.
   */
  const goneNotice = (cause: Error | null): ReactNode => {
    if (pageId != null && isNotFoundError(cause)) {
      return <WikiPageShareFallback pageId={pageId} onBack={goNoteHome} />
    }
    return <WikiPageUnavailableState onBack={goNoteHome} />
  }
  // 공간 주소만 열었는데 내 공간 목록에 없으면(남의·없는 공간) 「새 페이지 만들기」 빈 상태 대신 안내만 둔다(WP-559) —
  // 만들기를 눌러도 404 라 쓸모없고, 페이지 주소의 접근 불가 안내와 같은 모양으로 맞춘다.
  if (mode === 'empty' && isWikiSpaceUnavailable(spaces, spaceId)) {
    return <WikiSpaceUnavailableState onBack={goNoteHome} />
  }
  if (mode === 'empty') {
    // 읽기 전용 공간(VIEWER)이면 만들기 버튼 대신 안내만 둔다(WP-602) — 눌러도 403 이다.
    const canCreate = canEditWikiSpace(spaces.data, spaceId)
    // 만드는 중에도 단추를 끄지 않는다 — 끄면 키보드 초점이 본문으로 떨어진다. 알리기만 하고 누르기는 여기서 무시한다(WP-3607).
    const create = (start: NewWikiPageStart) => {
      if (!createPending) void createPage(null, start)
    }
    // 읽기 전용이라는 말은 역할이 보기로 확인됐을 때만 — 공간 목록을 받는 중·실패면 역할을 몰라 그 말을 뺀다(소유자·편집자일 수 있다).
    const readOnly = isWikiSpaceReadOnly(spaces.data, spaceId)
    // WP-3535: 「없다」는 0개로 확인됐을 때만 — 받는 중·실패(data 없음)는 모름이라 고르라는 안내를 둔다.
    const noPages = tree.data?.length === 0
    const title = noPages ? '표시할 페이지가 없습니다' : '페이지를 선택하세요'
    let description: string | undefined
    if (canCreate) description = noPages ? '새 페이지를 만드세요' : '목록에서 고르거나 새 페이지를 만드세요'
    else if (readOnly) description = noPages ? '이 공간은 읽기만 할 수 있습니다' : '목록에서 고르세요 — 이 공간은 읽기만 할 수 있습니다'
    else description = noPages ? undefined : '목록에서 고르세요'
    /** 빈 상태 — DS §2.5: 아이콘 + 제목 + 설명 + CTA 버튼 4요소(데스크톱 본문. 모바일 목록은 WikiNoPages, WP-179) */
    return (
      <EmptyState
        className="h-full justify-center gap-3"
        testId="wiki-empty-state"
        // 공간 첫 화면에는 헤더가 없어 화면 이름을 숨은 h1 로 둔다 — 스크린리더 제목 이동용(WP-816). 숨김 h1 도 다른 화면과 같은 15px/700 타이포 규격을 맞춘다(WP-3101).
        leading={<h1 className={cn(appTitleTextClass, 'sr-only')}>{spaceName ? `노트 — ${spaceName}` : '노트'}</h1>}
        icon={BookOpen}
        grouped
        title={title}
        description={description}
        action={
          canCreate && (
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => create('title')} {...busyPrimaryProps(createPending)}>
                새 페이지 만들기
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => create('aiDraft')}
                {...busyOutlineProps(createPending)}
                data-testid="wiki-empty-state-ai-draft"
              >
                <AiLabel>AI 초안으로 시작</AiLabel>
              </Button>
            </div>
          )
        }
      />
    )
  }
  // 404·403 이 아닌 실패(5xx·네트워크) — 「없음·권한 없음」 대신 다시 시도가 있는 실패 안내(WP-3050).
  if (mode === 'load-error') {
    return (
      <LoadErrorState
        title="노트 페이지를 불러오지 못했습니다"
        queries={[pageQuery]}
        error={error}
        testId="wiki-page-load-error"
        className="flex-1"
        // 계속 실패해도 나갈 길 — 노트 앱 홈은 보던 노트가 실패하면 첫 공간으로 가 같은 화면으로 되돌아오지 않는다.
        action={
          loadErrorExit ? (
            <Button type="button" variant="outline" size="sm" onClick={goNoteHome}>
              노트 목록으로
            </Button>
          ) : undefined
        }
      />
    )
  }
  if (mode === 'error') {
    /** #788: 존재하지 않는 페이지 ID 등 로드 실패 — 무한 skeleton 대신 ResourceErrorState(4요소) 표시. 404·403 만 온다(그 밖은 'load-error', WP-3050). */
    return goneNotice(error)
  }
  // !page 는 타입 좁히기용 — 모드가 'editor' 면 page 가 있다.
  if (mode === 'loading' || !page) {
    /** 페이지 콘텐츠 형태를 미러하는 skeleton — DS §2.5 */
    return <WikiPageSkeleton testId="wiki-page-skeleton" />
  }
  // 다른 스페이스로 옮겨진 노트의 예전 주소(WP-988) — 옮긴 스페이스 주소로 연결한다. 옛 스페이스 사이드바에 남지 않게.
  if (page.spaceId !== spaceId) return <Navigate to={routes.pagePath(page.spaceId, page.id)} replace />
  // 「HTML 문서」(WP-1307)는 블록 편집기(동기화 서버) 대신 원본을 격리 iframe 으로 그리는 화면 — 서버가 동기화 접근을 409 로 막는다.
  // 지워졌거나 볼 수 없게 됐으면(WP-3636) 안내를 넘긴다 — 동기화 세션이 없어 삭제를 따로 알 길이 없다. 그릴 때는 뷰가 편집 상태를 보고 정한다.
  if (isHtmlPage(page)) return <WikiHtmlDocumentView key={page.id} page={page} spaceId={spaceId} goneNotice={nextGone.error ? goneNotice(nextGone.error) : undefined} holdGoneNotice={deletingByMe} />
  // 지연 마운트(WP-2790) — 네트워크로 처음 도착한 노트만, 미룬 값이 따라잡을 때까지 skeleton 을 유지한다.
  if (holdEditorMount({ sawLoading: nextArrival.sawLoading, deferredPageId: deferredPage?.id })) return <WikiPageSkeleton testId="wiki-page-skeleton" />
  return <WikiEditor key={page.id} page={page} spaceId={spaceId} />
}

/**
 * 노트 주소로 열었는데 404(멤버가 아님·없는 페이지)일 때(WP-987) — 이 페이지를 지금 덮는 공유(워크스페이스 전체·지정한 사람)가 있으면 그 공유 보기
 * `/wiki/share/<토큰>/pages/<페이지>` 로 바꿔 연다. 없거나 묻지 못하면 지금처럼 「불러올 수 없습니다」 안내.
 */
function WikiPageShareFallback({ pageId, onBack }: { pageId: number; onBack: () => void }) {
  const entry = useQuery({
    queryKey: [...wikiKeys.entry(pageId), 'link'],
    queryFn: () => wikiApi.getPageEntry(pageId, true).then((r) => r.data),
    retry: false,
    // 열 때마다 지금 공유 상태로 판정한다(그사이 해제·재발급될 수 있다).
    gcTime: 0,
  })
  if (entry.isPending) return <WikiPageSkeleton testId="wiki-page-skeleton" />
  const token = entry.data && !entry.data.member ? entry.data.shareToken : null
  if (token) return <Navigate to={`/wiki/share/${token}/pages/${pageId}`} replace />
  return <WikiPageUnavailableState onBack={onBack} />
}

/** 없거나 볼 수 없는 노트 페이지 안내(#788) — 로드 실패와 숫자가 아닌 페이지 주소(WP-612)가 같이 쓴다. */
export function WikiPageUnavailableState({ onBack }: { onBack: () => void }) {
  return (
    <div data-testid="wiki-page-unavailable" className="flex flex-1 flex-col">
      <ResourceErrorState
        icon={FileQuestion}
        title="페이지를 불러올 수 없습니다"
        description="요청한 노트 페이지가 존재하지 않거나 접근 권한이 없습니다."
        actionLabel="노트 목록으로"
        onAction={onBack}
      />
    </div>
  )
}
