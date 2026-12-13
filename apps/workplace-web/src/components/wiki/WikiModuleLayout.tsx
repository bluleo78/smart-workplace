import { useEffect, useMemo } from 'react'
import { useLocation, useParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { ResponsiveModuleLayout } from '@/components/mobile/ResponsiveModuleLayout'
import { mobileWikiListClass } from '@/components/mobile/sidebarListClass'
import { useWikiSpaces } from '@/hooks/queries/useWikiSpaces'
import { useWikiTree } from '@/hooks/queries/useWikiTree'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useWikiIndexRedirect } from '@/hooks/useWikiIndexRedirect'
import { useWikiLastSpaceKey } from '@/hooks/useWikiLastVisitedKey'
import { buildWikiSpaceListContext } from '@/lib/aiScreenContext/builders/mobileLists'
import { norm } from '@/lib/mobile/routes'
import { MOBILE_TABS } from '@/lib/mobile/tabs'
import { writeWikiLastVisited } from '@/lib/wikiLastVisited'

import { isEditorWarm } from './wikiEditorWarmState'
import { WikiSidebar } from './WikiSidebar'

/** 덥히기를 시작하는 데 필요한 최소 한가한 시간(ms) — 이보다 모자라면 다음 한가한 때로 미룬다(WP-2790). */
const WARM_MIN_IDLE_MS = 30

/**
 * 위키 모듈 레이아웃 — 좌측 스페이스/페이지 트리 + Outlet(에디터/뷰).
 * 모바일 목록 모드는 채팅 목록 규격에 머리말 여백·글자를 맞춘다(U3-R5, 데스크톱엔 쓰이지 않음).
 * 모바일(WP-178): /wiki/spaces/:id 도 목록(페이지 트리)이다(경로 표 isTabRoot). 사이드바는 공간을 URL 로만 알므로
 * 공간이 없는 /wiki 에선 데스크톱과 같은 규칙으로 고른 공간의 목록으로 보낸다
 * (데스크톱 WikiIndexRedirect 는 Outlet 에 있어 모바일 목록 모드에선 그려지지 않는다).
 */
export function WikiModuleLayout() {
  const isMobile = useIsMobile()
  const { pathname } = useLocation()
  useRecordLastSpace()
  useWarmWikiEditorWhenIdle()
  return (
    <>
      <ResponsiveModuleLayout sidebar={<WikiSidebar />} widthKey="wiki" rootPath={MOBILE_TABS.wiki.path} title="노트" listClassName={mobileWikiListClass} listContext={<WikiListScreenContext />} />
      {isMobile && norm(pathname) === MOBILE_TABS.wiki.path && <MobileWikiIndexRedirect />}
    </>
  )
}

/**
 * WP-191: 모바일 공간 페이지 목록(/wiki/spaces/:id)의 화면 컨텍스트 등록기 — 공간이 없는 /wiki 는 리다이렉트되므로 null(미등록).
 * 모바일 목록 분기에서만 마운트되어, 데스크톱·상세에선 공간·트리 쿼리를 구독하지 않는다.
 */
function WikiListScreenContext() {
  const { spaceId: sp } = useParams()
  const spaceId = sp ? Number(sp) : null
  const { data: spaces } = useWikiSpaces()
  const { data: pages } = useWikiTree(spaceId)
  const ctx = useMemo(
    () => (spaceId == null || !Number.isInteger(spaceId) ? null : buildWikiSpaceListContext({
      spaceId,
      spaceName: spaces?.find((s) => s.id === spaceId)?.name ?? null,
      pageCount: pages ? pages.length : null,
    })),
    [spaceId, spaces, pages],
  )
  useRegisterAiScreenContext(ctx)
  return null
}

/**
 * 노트 화면에 들어오면 한가할 때 에디터 코드를 한 번 덥힌다(WP-2790) — 첫 노트 열기 클릭에 붙던 TipTap·ProseMirror 첫 실행 비용을 클릭 밖으로 옮긴다.
 * requestIdleCallback 이 없는 환경(Safari·jsdom)에서는 건너뛰고, 화면을 떠나면 예약을 취소한다. 덥히기 실패는 노트 열기에 영향이 없다.
 * 이미 데워졌으면(실제 에디터가 떠 있음 포함) 건너뛰고, 남은 한가한 시간이 모자라면 다음 한가한 때로 미룬다 — 편집 중 긴 작업을 만들지 않게.
 */
function useWarmWikiEditorWhenIdle() {
  useEffect(() => {
    if (typeof window.requestIdleCallback !== 'function') return
    // 화면을 떠난 뒤에 import 가 끝나도 덥히지 않는다 — 떠난 뒤 다른 화면에서 에디터를 만들지 않게.
    let cancelled = false
    let id = 0
    // timeout 을 주지 않는다 — 바빠도 정해진 시각에 강제로 도는 것이 덥히기가 막으려는 긴 작업이다. 한가할 때가 오지 않으면 덥히지 않는다.
    const schedule = () => {
      id = window.requestIdleCallback(run)
    }
    const run = (deadline: IdleDeadline) => {
      if (isEditorWarm()) return
      if (deadline.timeRemaining() < WARM_MIN_IDLE_MS) {
        schedule()
        return
      }
      void import('./wikiEditorWarmup').then((m) => { if (!cancelled) m.warmWikiEditor() }).catch(() => {})
    }
    schedule()
    return () => {
      cancelled = true
      window.cancelIdleCallback(id)
    }
  }, [])
}

/** 모바일 /wiki 진입 시에만 마운트 — 마지막 본 페이지의 공간(없으면 첫 공간) 목록으로 이동. 그리는 것은 없다. */
function MobileWikiIndexRedirect() {
  useWikiIndexRedirect('space')
  return null
}

/**
 * 보고 있는 공간(공간 목록·그 안의 페이지)을 "마지막으로 고른 공간"으로 기록 — 모바일 /wiki 진입이 이 공간 목록에서 이어진다(WP-180).
 * 레이아웃에서 기록하는 이유: 모바일 페이지 상세는 사이드바를 그리지 않아, 링크로 바로 연 페이지의 공간도 남기려면 여기여야 한다.
 * 접근 가능 여부는 읽을 때 공간 목록으로 확인한다(useWikiIndexRedirect — 없어진 공간이면 기록을 지움).
 */
function useRecordLastSpace() {
  const { spaceId } = useParams()
  const lastSpaceKey = useWikiLastSpaceKey()
  useEffect(() => {
    const id = Number(spaceId)
    if (lastSpaceKey && Number.isInteger(id) && id > 0) writeWikiLastVisited(lastSpaceKey, id)
  }, [lastSpaceKey, spaceId])
}
