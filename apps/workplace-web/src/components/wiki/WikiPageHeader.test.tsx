// 노트 헤더 ⋯ 메뉴의 「전체 폭」 항목(WP-793) — 누구에게·어느 화면에서 보이는지와 상태 표시. 실제 폭 변화·저장 배선은 E2E(wiki-full-width.spec).
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { type ComponentProps, createRef, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { HeaderTier, HeaderTierLimits } from '@/components/layout/useHeaderTier'
import { wikiStarHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { SyncStatus } from '../../lib/collab/collabStatus'
import { closeSendToChat, sendToChatTarget } from '../../lib/sendToChat'
import type { ShareTarget } from '../../lib/shareTarget'
import { CompactTooltip } from './CompactTooltip'
import { WikiTocPopover } from './toc/WikiTocPanel'
import { GENERATE_ACTIONS } from './wikiAiActions'
import { type WikiAiState, WikiPageHeader } from './WikiPageHeader'
import { WikiPresence } from './WikiPresence'
import { KIM, PARK } from './wikiPresenceTestKit'

// 머리 줄 단계(WP-3644) — jsdom 은 폭을 잴 수 없어 훅을 끊고 테스트가 단계를 정한다.
// width 를 주면 실제 판정 함수로 단계를 정한다 — 한계값이 다른 두 단계(단추·칩)의 경계를 함께 본다.
const headerTier = vi.hoisted(() => ({ value: 'full' as HeaderTier, width: null as number | null }))
vi.mock('@/components/layout/useHeaderTier', async (importOriginal) => {
  const { headerTierFor } = await importOriginal<typeof import('@/components/layout/useHeaderTier')>()
  return {
    useHeaderTier: (limits: HeaderTierLimits) => (headerTier.width == null ? headerTier.value : headerTierFor(headerTier.width, limits)),
  }
})
beforeEach(() => {
  headerTier.value = 'full'
  headerTier.width = null
})

// 휴대폰 헤더는 레이아웃 상세 바 컨텍스트가 있어야 그려진다 — 데스크톱 헤더만 본다(휴대폰 숨김은 같은 조건식의 !isMobile).
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }))

function renderHeader(
  props: {
    fullWidth?: boolean
    onFullWidthChange?: (next: boolean) => void
    fullWidthSaving?: boolean
    editLocked?: boolean
    onEditLockChange?: (next: boolean) => void
    syncStatus?: SyncStatus
    onShare?: () => void
    shareTarget?: ShareTarget
    aiAttributed?: boolean
    aiLabel?: string | null
    aiState?: WikiAiState
    onAiAction?: (key: string) => void
    tocOn?: boolean
    onToggleToc?: () => void
    onUploadRecording?: () => void
  } & Partial<
    Pick<ComponentProps<typeof WikiPageHeader>, 'aiBusy' | 'shared' | 'shareExpired' | 'sharedBy' | 'tocPopover' | 'onOpenTocPopover' | 'presence'>
  > = {},
) {
  // 머리줄 즐겨찾기 별(WP-1765)이 id 집합을 부른다 — 기본 응답(즐겨찾기 없음).
  server.use(...wikiStarHandlers)
  return renderWithProviders(
    <WikiPageHeader
      crumbs={[{ id: 1, title: '2026-10-22' }]}
      syncStatus={props.syncStatus ?? 'live'}
      aiState={props.aiState ?? 'ready'}
      aiBusy={props.aiBusy ?? false}
      shared={props.shared}
      shareExpired={props.shareExpired}
      sharedBy={props.sharedBy}
      presence={props.presence}
      tocPopover={props.tocPopover}
      onOpenTocPopover={props.onOpenTocPopover}
      aiAttributed={props.aiAttributed ?? false}
      aiLabel={props.aiLabel}
      pagePath={(id: number) => `/wiki/spaces/1/pages/${id}`}
      onAiAction={props.onAiAction ?? (() => {})}
      onDelete={() => {}}
      canDelete
      onViewSource={() => {}}
      fullWidth={props.fullWidth}
      onFullWidthChange={props.onFullWidthChange}
      fullWidthSaving={props.fullWidthSaving}
      editLocked={props.editLocked}
      onEditLockChange={props.onEditLockChange}
      onShare={props.onShare}
      shareTarget={props.shareTarget}
      tocOn={props.tocOn}
      onToggleToc={props.onToggleToc}
      onUploadRecording={props.onUploadRecording}
    />,
  )
}

const openMenu = () => userEvent.click(screen.getByRole('button', { name: '페이지 메뉴' }))

describe('WikiPageHeader 「전체 폭」 항목', () => {
  it('편집할 수 있으면 메뉴 맨 위에 체크형 항목으로 보이고, 누르면 반대 값을 넘기며 메뉴는 열린 채다', async () => {
    const onChange = vi.fn()
    renderHeader({ fullWidth: false, onFullWidthChange: onChange })
    await openMenu()
    // 메뉴의 첫 항목 — 보기 설정이라 소스·기록·삭제보다 위.
    expect(screen.getByRole('menu').querySelector('[role^="menuitem"]')).toHaveAttribute('data-testid', 'wiki-menu-full-width')
    const item = screen.getByRole('menuitemcheckbox', { name: '전체 폭' })
    expect(item).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(item)
    expect(onChange).toHaveBeenCalledWith(true)
    expect(screen.getByRole('menuitemcheckbox', { name: '전체 폭' })).toBeInTheDocument()
  })

  it('켜져 있으면 aria-checked=true, 누르면 false 를 넘긴다', async () => {
    const onChange = vi.fn()
    renderHeader({ fullWidth: true, onFullWidthChange: onChange })
    await openMenu()
    const item = screen.getByRole('menuitemcheckbox', { name: '전체 폭' })
    expect(item).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(item)
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('저장 중엔 잠겨 눌러도 다시 보내지 않는다(연타로 요청이 겹치지 않게)', async () => {
    const onChange = vi.fn()
    renderHeader({ onFullWidthChange: onChange, fullWidthSaving: true })
    await openMenu()
    const item = screen.getByRole('menuitemcheckbox', { name: '전체 폭' })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(item)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('편집할 수 없으면(onFullWidthChange 없음) 항목이 없다', async () => {
    renderHeader({ fullWidth: true })
    await openMenu()
    expect(screen.getByTestId('wiki-menu-source')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-menu-full-width')).toBeNull()
  })

  it.each(['deleted', 'forbidden', 'signed-out', 'outdated'] as const)('종단 상태(%s)엔 항목이 없다 — 저장이 실패할 뿐이다', async (status) => {
    renderHeader({ onFullWidthChange: vi.fn(), syncStatus: status })
    await openMenu()
    expect(screen.queryByTestId('wiki-menu-full-width')).toBeNull()
  })
})

describe('WikiPageHeader 링크 복사(WP-1234)', () => {
  const target: ShareTarget = { kind: 'page', url: 'http://localhost:3000/wiki/open/1', title: '2026-10-22' }

  it('🔗 는 노트 링크를 바로 복사하고, 「공유」(외부 공유)는 다른 아이콘(Share2)이다', async () => {
    const user = userEvent.setup()
    renderHeader({ shareTarget: target, onShare: () => {} })
    expect(screen.getByTestId('wiki-share-button').querySelector('svg')).toHaveClass('lucide-share-2')
    await user.click(screen.getByRole('button', { name: /^링크 복사 / }))
    expect(await navigator.clipboard.readText()).toBe('http://localhost:3000/wiki/open/1')
  })

  it('일반 브라우저에선 ⋯ 에 「브라우저에서 열기」가 없다(이미 주소창이 있다)', async () => {
    renderHeader({ shareTarget: target })
    await openMenu()
    expect(screen.getByTestId('wiki-menu-source')).toBeInTheDocument()
    expect(screen.queryByTestId('menu-open-in-browser')).not.toBeInTheDocument()
  })

  it('⋯ 에는 늘 「채팅·이슈로 보내기…」가 있고 누르면 이 노트로 보내기 창을 연다(WP-1235)', async () => {
    const user = userEvent.setup()
    renderHeader({ shareTarget: target })
    await openMenu()
    await user.click(screen.getByTestId('menu-send-to-chat'))
    await waitFor(() => expect(sendToChatTarget()).toBe(target))
    act(() => closeSendToChat())
  })
})

describe('WikiPageHeader 「AI 작성」 표지(WP-1483)', () => {
  it('리포트 문구가 있으면 「AI」 칩 자리에 그 글을 보인다', () => {
    renderHeader({ aiAttributed: true, aiLabel: 'AI 작성 · 양동희 수정 오늘 10:12' })
    expect(screen.getByTestId('wiki-page-ai-attribution-badge')).toHaveTextContent('AI 작성 · 양동희 수정 오늘 10:12')
  })

  it('데스크톱 표지는 「AI 작성」만 보이고 수정 정보 전체 문구는 title·스크린리더 글로 남는다(제목 우선)', () => {
    renderHeader({ aiAttributed: true, aiLabel: 'AI 작성 · 양동희 수정 오늘 10:12' })
    const badge = screen.getByTestId('wiki-page-ai-attribution-badge')
    expect(badge).toHaveAttribute('title', 'AI 작성 · 양동희 수정 오늘 10:12')
    // 눈에 보이는 글(aria-hidden)은 짧은 표지뿐이다.
    expect(badge.querySelector('span[aria-hidden="true"]')).toHaveTextContent(/^AI 작성$/)
    expect([...badge.querySelectorAll('.sr-only')].pop()).toHaveTextContent('AI 작성 · 양동희 수정 오늘 10:12')
  })

  it('문구가 없으면 지금처럼 「AI」 생성 칩', () => {
    renderHeader({ aiAttributed: true, aiLabel: null })
    const badge = screen.getByTestId('wiki-page-ai-attribution-badge')
    expect(badge).toHaveTextContent('생성 포함')
    expect(badge).not.toHaveTextContent('AI 작성')
  })
})

// 헤더 AI 버튼(#733) — 읽기 전용(VIEWER)이어도 버튼은 숨지 않고 비활성 + 사유를 글자로 알린다. 옮기기 전엔 wiki-ai E2E 가 지켰다.
describe('WikiPageHeader AI 버튼 비활성(#733)', () => {
  it('읽기 전용이면 버튼이 보이되 aria-disabled 이고, 포커스하면 사유(읽기 전용)가 뜨며, 눌러도 생성을 시작하지 않는다', async () => {
    const onAiAction = vi.fn()
    renderHeader({ aiState: 'denied', onAiAction })
    const button = screen.getByTestId('wiki-ai-header-button')
    expect(button).toBeVisible()
    expect(button).toHaveAttribute('aria-disabled', 'true')

    // aria-disabled 는 포커스를 받으므로 키보드·호버 어느 쪽이든 사유 툴팁이 열린다.
    act(() => button.focus())
    expect((await screen.findAllByText(/읽기 전용 권한이라 AI 작성을 사용할 수 없습니다/))[0]).toBeInTheDocument()

    // 비활성이면 드롭다운(생성 메뉴)이 달리지 않아 눌러도 액션 항목이 없다.
    await userEvent.click(button)
    expect(screen.queryByTestId('wiki-ai-header-continue')).toBeNull()
    expect(onAiAction).not.toHaveBeenCalled()
  })

  it('쓸 수 있으면 비활성 표시 없이 누르면 생성 메뉴가 열린다', async () => {
    const onAiAction = vi.fn()
    renderHeader({ aiState: 'ready', onAiAction })
    const button = screen.getByTestId('wiki-ai-header-button')
    expect(button).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(button)
    await userEvent.click(await screen.findByTestId('wiki-ai-header-continue'))
    await waitFor(() => expect(onAiAction).toHaveBeenCalledWith('continue'))
  })
})

describe('WikiPageHeader 데스크톱 단추 크기·라운드 통일(WP-3096)', () => {
  it('데스크톱 헤더에서 공유·AI 단추는 h-9(36px)이고 페이지 메뉴는 size-9·rounded-md 를 가진다', () => {
    renderHeader({ onShare: () => {} })
    // 공유·AI 단추는 기본 Button 크기(h-9)를 써서 이웃 아이콘 단추(size-9)와 높이를 맞춘다.
    const shareButton = screen.getByTestId('wiki-share-button')
    expect(shareButton).toHaveClass('h-9')
    expect(shareButton).not.toHaveClass('h-8')

    const aiButton = screen.getByTestId('wiki-ai-header-button')
    expect(aiButton).toHaveClass('h-9')
    expect(aiButton).not.toHaveClass('h-8')

    const pageMenu = screen.getByTestId('wiki-page-menu')
    expect(pageMenu).toHaveClass('size-9', 'rounded-md')
  })
})

// 수정 잠금(WP-3210) — 스위치·칩·막힌 이유.
describe('WikiPageHeader 「수정 잠금」', () => {
  it('전체 폭 다음에 스위치가 있고 누르면 반대 값을 넘긴다', async () => {
    const onLock = vi.fn()
    renderHeader({ onFullWidthChange: () => {}, onEditLockChange: onLock, editLocked: false })
    await openMenu()
    const items = screen.getAllByRole('menuitemcheckbox')
    expect(items.map((i) => i.textContent?.trim())).toEqual(['전체 폭', '수정 잠금'])
    expect(items[1]).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(items[1])
    expect(onLock).toHaveBeenCalledWith(true)
  })

  it('잠겨 있으면 켜진 스위치를 누를 때 false, 「잠김」 칩이 보인다', async () => {
    const onLock = vi.fn()
    renderHeader({ onEditLockChange: onLock, editLocked: true })
    expect(screen.getByTestId('wiki-page-edit-lock-badge')).toHaveTextContent('잠김')
    await openMenu()
    const sw = screen.getByRole('menuitemcheckbox', { name: '수정 잠금' })
    expect(sw).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(sw)
    expect(onLock).toHaveBeenCalledWith(false)
  })

  it('onEditLockChange 가 없으면 스위치가 없고, 안 잠겼으면 칩도 없다', async () => {
    renderHeader({})
    expect(screen.queryByTestId('wiki-page-edit-lock-badge')).toBeNull()
    await openMenu()
    expect(screen.queryByRole('menuitemcheckbox', { name: '수정 잠금' })).toBeNull()
  })

  it('잠기면 전체 폭 스위치가 막히고 이유가 「잠긴 페이지」, AI 작성도 같은 이유로 막힌다', async () => {
    renderHeader({ onFullWidthChange: () => {}, onEditLockChange: () => {}, editLocked: true })
    expect(screen.getByTestId('wiki-ai-header-button')).toHaveAttribute('aria-disabled', 'true')
    await userEvent.hover(screen.getByTestId('wiki-ai-header-button'))
    expect((await screen.findAllByText('잠긴 페이지')).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: '페이지 메뉴' }))
    const fw = screen.getByTestId('wiki-menu-full-width')
    expect(fw).toHaveAttribute('data-disabled')
    expect(fw).toHaveAttribute('title', '잠긴 페이지')
  })
})

// 목차 단추(WP-3209) — 넓은 화면 머리의 켜고 끄는 단추. 패널을 둘 수 없으면(onToggleToc 없음) 단추가 없다.
describe('WikiPageHeader 「목차」 단추', () => {
  it('aria-pressed 가 켠 상태를 따르고 누르면 onToggleToc', async () => {
    const onToggle = vi.fn()
    renderHeader({ tocOn: false, onToggleToc: onToggle })
    const button = screen.getByRole('button', { name: '목차' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(button)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('켜 둔 상태면 aria-pressed=true', () => {
    renderHeader({ tocOn: true, onToggleToc: () => {} })
    expect(screen.getByRole('button', { name: '목차' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('onToggleToc 가 없으면 단추가 없다', () => {
    renderHeader({})
    expect(screen.queryByRole('button', { name: '목차' })).toBeNull()
  })
})

// 회의 녹음(WP-3232) — 데스크톱 헤더의 「녹음」 메뉴.
describe('WikiPageHeader 「녹음」 메뉴', () => {
  it('onUploadRecording 이 없으면 녹음 메뉴가 없다', () => {
    renderHeader({})
    expect(screen.queryByRole('button', { name: '녹음' })).toBeNull()
  })

  it('있으면 파일 올리기를 누를 때 부른다', async () => {
    const onUpload = vi.fn()
    renderHeader({ onUploadRecording: onUpload })
    await userEvent.click(screen.getByRole('button', { name: '녹음' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '파일 올리기' }))
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1))
  })
})

// 좁은 머리 줄(WP-3644) — 사이드 패널이 머리 줄을 좁히면 단추를 아이콘으로 줄이거나 ⋯ 메뉴로 옮긴다. 실제 폭 판정은 E2E.
describe('WikiPageHeader 좁은 머리 줄(WP-3644)', () => {
  const target: ShareTarget = { kind: 'page', url: 'http://localhost:3000/wiki/open/1', title: '2026-10-22' }

  it('compact: 공유·목차는 아이콘만 남기고 이름은 지키며, 링크 복사·녹음은 ⋯ 로 옮긴다', async () => {
    headerTier.value = 'compact'
    const user = userEvent.setup()
    const onUpload = vi.fn()
    renderHeader({ shareTarget: target, onShare: () => {}, onToggleToc: () => {}, onUploadRecording: onUpload })
    for (const name of ['공유', '목차']) {
      expect(screen.getByRole('button', { name }).querySelector('span')).toHaveClass('sr-only')
    }
    expect(screen.getByTestId('wiki-share-button')).toHaveClass('size-9')
    expect(screen.getByTestId('wiki-toc-button')).toHaveClass('size-9')
    expect(screen.getByTestId('wiki-ai-header-button')).toBeInTheDocument()
    expect(screen.queryByTestId('copy-link-button')).toBeNull()
    expect(screen.queryByTestId('wiki-recording-menu')).toBeNull()

    await openMenu()
    expect(screen.queryByTestId('wiki-menu-share')).toBeNull()
    expect(screen.queryByTestId('wiki-menu-toc')).toBeNull()
    await user.click(screen.getByTestId('wiki-menu-copy-link'))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(target.url))

    await openMenu()
    await userEvent.click(screen.getByTestId('wiki-menu-recording-upload'))
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1))
  })

  it('compact 의 아이콘 단추는 호버하면 이름 툴팁이 뜨고, full 에선 뜨지 않는다', async () => {
    headerTier.value = 'compact'
    const view = renderHeader({ onShare: () => {} })
    await userEvent.hover(screen.getByTestId('wiki-share-button'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('공유')
    view.unmount()

    headerTier.value = 'full'
    renderHeader({ onShare: () => {} })
    await userEvent.hover(screen.getByTestId('wiki-share-button'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('narrow: 공유·목차·AI·링크 복사·별을 ⋯ 로 옮기고 ⋯ 만 남는다', async () => {
    headerTier.value = 'narrow'
    const onShare = vi.fn()
    const onOpenToc = vi.fn()
    const onToggle = vi.fn()
    const onAiAction = vi.fn()
    renderHeader({ shareTarget: target, onShare, onToggleToc: onToggle, onOpenTocPopover: onOpenToc, onAiAction })
    for (const id of ['wiki-share-button', 'wiki-toc-button', 'wiki-ai-header-button', 'copy-link-button']) {
      expect(screen.queryByTestId(id)).toBeNull()
    }
    expect(screen.queryByTestId('wiki-star-button')).toBeNull()

    await openMenu()
    expect(screen.getByTestId('wiki-menu-copy-link')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('wiki-menu-share'))
    await waitFor(() => expect(onShare).toHaveBeenCalledTimes(1))

    await openMenu()
    await userEvent.click(screen.getByTestId('wiki-menu-toc'))
    await waitFor(() => expect(onOpenToc).toHaveBeenCalledTimes(1))
    expect(onToggle).not.toHaveBeenCalled()

    const first = GENERATE_ACTIONS[0].key
    await openMenu()
    await userEvent.click(screen.getByTestId(`wiki-ai-header-${first}`))
    await waitFor(() => expect(onAiAction).toHaveBeenCalledWith(first))
  })

  it('narrow: ⋯ 「즐겨찾기」는 상태를 알리고, 누르면 별 단추처럼 넣고 빼며 메뉴는 열린 채다', async () => {
    headerTier.value = 'narrow'
    const calls: string[] = []
    renderHeader()
    server.use(
      http.put('/api/v1/wiki/pages/1/star', () => { calls.push('put'); return new HttpResponse(null, { status: 204 }) }),
      http.delete('/api/v1/wiki/pages/1/star', () => { calls.push('delete'); return new HttpResponse(null, { status: 204 }) }),
    )
    await openMenu()
    const item = screen.getByRole('menuitemcheckbox', { name: '즐겨찾기' })
    expect(item).toHaveAttribute('data-testid', 'wiki-menu-star')
    expect(item).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(item)
    expect(await screen.findByRole('menuitemcheckbox', { name: '즐겨찾기 빼기' })).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByTestId('wiki-menu-star'))
    await waitFor(() => expect(calls).toEqual(['put', 'delete']))
    expect(await screen.findByRole('menuitemcheckbox', { name: '즐겨찾기' })).toHaveAttribute('aria-checked', 'false')
  })

  it.each([
    ['공유 링크 화면', { sharedBy: { name: '김철수', canEdit: false } }],
    ['접근을 잃은 노트', { syncStatus: 'forbidden' as const }],
  ])('narrow: %s 이면 ⋯ 에도 「즐겨찾기」가 없다(별 단추와 같은 조건)', async (_name, props) => {
    headerTier.value = 'narrow'
    renderHeader(props)
    await openMenu()
    expect(screen.getByTestId('wiki-menu-source')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-menu-star')).toBeNull()
  })

  it.each(['full', 'compact'] as const)('%s: 별은 머리 줄에 있고 ⋯ 에는 없다', async (tier) => {
    headerTier.value = tier
    renderHeader()
    expect(screen.getByTestId('wiki-star-button')).toBeInTheDocument()
    await openMenu()
    expect(screen.queryByTestId('wiki-menu-star')).toBeNull()
  })

  it.each([['full', false], ['compact', true], ['narrow', true]] as const)('%s: 접속자를 줄여 그릴지(condensed=%s) 알린다', (tier, condensed) => {
    headerTier.value = tier
    const presence = vi.fn(() => null)
    renderHeader({ presence })
    expect(presence).toHaveBeenLastCalledWith({ condensed })
  })

  it.each([
    [744, false], // 1024px 창, 도움말 없음 — 접속자 아바타·칩 글자가 그대로다
    [704, false],
    [703, true],
    [640, true],
    [384, true],
  ])('머리 줄 %spx: 접속자·잠김·동기화 칩·AI 표식을 줄이는지 = %s(704px 경계)', (width, dense) => {
    headerTier.width = width
    const presence = vi.fn(() => null)
    renderHeader({ presence, editLocked: true, syncStatus: 'reconnecting', aiAttributed: true, onShare: () => {} })
    expect(presence).toHaveBeenLastCalledWith({ condensed: dense })
    // 글자는 지우지 않고 화면에서만 감춘다 — 이름은 스크린리더에 남는다.
    const label = (testId: string, text: RegExp) => within(screen.getByTestId(testId)).getByText(text)
    for (const el of [label('wiki-sync-status', /^재연결 중/), label('wiki-page-ai-attribution-badge', /생성 포함/)]) {
      expect(el.closest('.sr-only') !== null).toBe(dense || el.textContent === ' 생성 포함')
    }
    const lock = screen.getByTestId('wiki-page-edit-lock-badge')
    expect(lock).toHaveTextContent('잠김')
    expect(lock.querySelector('.sr-only') !== null).toBe(dense)
    // 표식은 아이콘으로도 AI 임을 알린다(색 단독 금지).
    expect(screen.getByTestId('wiki-page-ai-attribution-badge').querySelector('svg')).not.toBeNull()
    expect(within(screen.getByTestId('wiki-page-ai-attribution-badge')).queryAllByText('AI', { ignore: '.sr-only' })).toHaveLength(dense ? 0 : 1)
  })

  it.each(['connecting', 'reconnecting', 'offline', 'unsent', 'readonly', 'forbidden', 'deleted', 'signed-out'] as const)(
    '줄인 머리 줄의 동기화 칩(%s)은 아이콘만 보이고 상태색은 남으며, 호버하면 이름이 뜬다',
    async (syncStatus) => {
      renderHeader({ syncStatus })
      const wide = screen.getByTestId('wiki-sync-status')
      const name = wide.textContent!
      const tone = [...wide.classList].filter((k) => k.startsWith('bg-') || k.startsWith('text-'))
      const description = wide.title
      cleanup()

      headerTier.width = 640
      renderHeader({ syncStatus })
      const chip = screen.getByTestId('wiki-sync-status')
      expect(within(chip).getByText(name)).toHaveClass('sr-only')
      // 초점을 받지 않는 칩이라 설명도 스크린리더 글로 남는다.
      expect(chip).toHaveTextContent(description ? `${name} — ${description}` : name)
      expect(chip.querySelector('svg')).not.toBeNull()
      expect(chip).toHaveClass(...tone)
      await userEvent.hover(chip)
      expect(await screen.findByRole('tooltip')).toHaveTextContent(name)
    },
  )

  it('줄인 머리 줄에서도 정상(실시간) 칩은 글자를 보이고, 새 버전 칩은 이름이 남은 단추다', () => {
    headerTier.width = 640
    const view = renderHeader({ syncStatus: 'live' })
    expect(within(screen.getByTestId('wiki-sync-status')).getByText('실시간')).not.toHaveClass('sr-only')
    view.unmount()
    renderHeader({ syncStatus: 'outdated' })
    expect(screen.getByRole('button', { name: '새 버전 — 새로고침' })).toHaveAttribute('data-testid', 'wiki-sync-status')
  })

  it('리포트의 「AI 작성」 표식도 줄이면 아이콘만 보이고 전체 문구는 title·스크린리더 글로 남는다', () => {
    headerTier.width = 640
    renderHeader({ aiAttributed: true, aiLabel: 'AI 작성 · 양동희 수정 오늘 10:12' })
    const badge = screen.getByTestId('wiki-page-ai-attribution-badge')
    expect(badge).toHaveAttribute('title', 'AI 작성 · 양동희 수정 오늘 10:12')
    expect(badge.querySelector('span[aria-hidden="true"]')).toBeNull()
    expect(within(badge).getByText('AI 작성 · 양동희 수정 오늘 10:12')).toHaveClass('sr-only')
  })

  it('접속자 목록을 연 채 머리 줄 단계가 바뀌어도 목록은 열려 있다', async () => {
    let redraw: () => void = () => {}
    function Harness() {
      const [, setTick] = useState(0)
      redraw = () => setTick((n) => n + 1)
      return (
        <WikiPageHeader
          crumbs={[{ id: 1, title: '노트' }]}
          syncStatus="live"
          aiState="ready"
          aiBusy={false}
          aiAttributed={false}
          pagePath={(id: number) => `/wiki/spaces/1/pages/${id}`}
          onAiAction={() => {}}
          onDelete={() => {}}
          canDelete
          onViewSource={() => {}}
          presence={(opts) => <WikiPresence {...opts} people={[KIM, PARK]} compact={false} stale={false} />}
        />
      )
    }
    server.use(...wikiStarHandlers)
    renderWithProviders(<Harness />)
    await userEvent.click(screen.getByTestId('wiki-presence'))
    expect(await screen.findByTestId('wiki-presence-popover')).toBeInTheDocument()
    for (const tier of ['compact', 'narrow', 'full'] as const) {
      headerTier.value = tier
      act(() => redraw())
      expect(screen.queryAllByTestId('wiki-presence-count')).toHaveLength(tier === 'full' ? 0 : 1)
      expect(screen.getByTestId('wiki-presence-popover')).toBeInTheDocument()
    }
  })

  it('narrow: 펼침 목록이 없는 배치면 ⋯ 「목차」는 패널을 켜고 끈다', async () => {
    headerTier.value = 'narrow'
    const onToggle = vi.fn()
    renderHeader({ onToggleToc: onToggle })
    await openMenu()
    await userEvent.click(screen.getByTestId('wiki-menu-toc'))
    await waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1))
  })

  it('narrow: ⋯ 「목차」로 연 펼침 목록은 열린 채 남고, Esc 로 닫으면 초점이 ⋯ 로 돌아온다', async () => {
    headerTier.value = 'narrow'
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <WikiPageHeader
          crumbs={[{ id: 1, title: '노트' }]}
          syncStatus="live"
          aiState="ready"
          aiBusy={false}
          aiAttributed={false}
          pagePath={(id: number) => `/wiki/spaces/1/pages/${id}`}
          onAiAction={() => {}}
          onDelete={() => {}}
          canDelete
          onViewSource={() => {}}
          onOpenTocPopover={() => setOpen(true)}
          tocPopover={(opts) => (
            <WikiTocPopover {...opts} items={[]} activeIndex={-1} onSelect={() => {}} open={open} onOpenChange={setOpen} />
          )}
        />
      )
    }
    server.use(...wikiStarHandlers)
    renderWithProviders(<Harness />)
    expect(screen.queryByTestId('wiki-toc-button')).toBeNull()

    await openMenu()
    await userEvent.click(screen.getByTestId('wiki-menu-toc'))
    expect(await screen.findByTestId('wiki-toc-popover')).toBeInTheDocument()
    // 메뉴가 닫히며 ⋯ 로 돌려주는 초점까지 지난 뒤에도 목록이 남아야 한다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(screen.getByTestId('wiki-toc-popover')).toBeInTheDocument()
    // jsdom 은 초점 반환이 목록보다 먼저 끝날 수 있어, 늦게 돌아오는 경우를 직접 만든다.
    const inList = document.activeElement as HTMLElement
    act(() => screen.getByTestId('wiki-page-menu').focus())
    expect(screen.getByTestId('wiki-toc-popover')).toBeInTheDocument()
    act(() => inList.focus())

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('wiki-toc-popover')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('wiki-page-menu')).toHaveFocus())
  })

  it('narrow: 목차 목록을 연 채 토스트를 눌러도 Esc 로 닫으면 초점이 ⋯ 로 돌아온다', async () => {
    const anchorRef = createRef<HTMLButtonElement>()
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button ref={anchorRef} type="button">⋯</button>
          <div data-sonner-toaster="true"><button type="button">토스트</button></div>
          <WikiTocPopover anchorRef={anchorRef} items={[]} activeIndex={-1} onSelect={() => {}} open={open} onOpenChange={setOpen} />
        </>
      )
    }
    renderWithProviders(<Harness />)
    await screen.findByTestId('wiki-toc-popover')
    // Radix 는 다음 틱부터 바깥 누름을 듣는다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    fireEvent.pointerDown(screen.getByText('토스트'))
    expect(screen.getByTestId('wiki-toc-popover')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('wiki-toc-popover')).toBeNull())
    await waitFor(() => expect(anchorRef.current).toHaveFocus())
  })

  it.each([
    ['공유 중', { shared: true }, 'wiki-page-shared-badge'],
    ['공유 만료', { shareExpired: true }, 'wiki-page-share-expired-badge'],
  ])('narrow: 「공유」 단추가 메뉴로 들어가도 「%s」 표식은 머리 줄에 남는다', (name, props, testId) => {
    headerTier.value = 'narrow'
    renderHeader({ ...props, onShare: () => {} })
    expect(screen.getByTestId(testId)).toHaveTextContent(name)
    cleanup()
    // 공유하지 않았거나, 단추가 머리 줄에 있거나, 공유를 바꿀 수 없으면(예전에도 단추가 없었다) 두지 않는다.
    renderHeader({ onShare: () => {} })
    expect(screen.queryByTestId(testId)).toBeNull()
    cleanup()
    renderHeader(props)
    expect(screen.queryByTestId(testId)).toBeNull()
    cleanup()
    headerTier.value = 'compact'
    renderHeader({ ...props, onShare: () => {} })
    expect(screen.queryByTestId(testId)).toBeNull()
  })

  it('툴팁이 열린 채 단추 글자가 돌아왔다가 다시 접혀도 툴팁이 저절로 뜨지 않는다', async () => {
    const tree = (enabled: boolean) => (
      <CompactTooltip label="공유" enabled={enabled}>
        <button type="button">단추</button>
      </CompactTooltip>
    )
    const { rerender } = renderWithProviders(tree(true))
    await userEvent.hover(screen.getByText('단추'))
    expect(await screen.findByRole('tooltip')).toBeInTheDocument()
    rerender(tree(false))
    await userEvent.unhover(screen.getByText('단추'))
    rerender(tree(true))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('narrow + 읽기 전용: ⋯ 의 AI 항목이 막히고 이유가 보인다', async () => {
    headerTier.value = 'narrow'
    renderHeader({ aiState: 'denied' })
    await openMenu()
    expect(screen.getByTestId('wiki-ai-menu-reason')).toHaveTextContent('읽기 전용 권한이라 AI 작성을 사용할 수 없습니다')
    expect(screen.getByTestId(`wiki-ai-header-${GENERATE_ACTIONS[0].key}`)).toHaveAttribute('data-disabled')
  })

  it('narrow + 생성 중: 머리 줄에 작은 스피너가 남는다', () => {
    headerTier.value = 'narrow'
    renderHeader({ aiBusy: true })
    expect(screen.getByTestId('wiki-ai-header-busy')).toBeInTheDocument()
  })

  it.each([
    [{ shared: true }, '공유 중'],
    [{ shareExpired: true }, '공유 만료'],
  ])('narrow: ⋯ 의 공유 항목이 상태를 알린다(%o)', async (state, label) => {
    headerTier.value = 'narrow'
    renderHeader({ ...state, onShare: () => {} })
    await openMenu()
    expect(screen.getByTestId('wiki-menu-share')).toHaveTextContent(label)
  })

  it('narrow: onShare 가 없으면 공유 항목도 없다', async () => {
    headerTier.value = 'narrow'
    renderHeader({})
    await openMenu()
    expect(screen.queryByTestId('wiki-menu-share')).toBeNull()
  })

  it('narrow + 공유 링크 화면: AI 항목이 없다', async () => {
    headerTier.value = 'narrow'
    renderHeader({ sharedBy: { name: '양동희', canEdit: false } })
    await openMenu()
    expect(screen.queryByTestId(`wiki-ai-header-${GENERATE_ACTIONS[0].key}`)).toBeNull()
  })

  it('narrow + 잠금: 칩은 아이콘만 보이고 「잠김」 글자는 남는다', () => {
    headerTier.value = 'narrow'
    renderHeader({ editLocked: true })
    const badge = screen.getByTestId('wiki-page-edit-lock-badge')
    expect(badge).toHaveAttribute('title', '잠김')
    expect(badge.querySelector('span')).toHaveClass('sr-only')
    expect(badge).toHaveTextContent('잠김')
  })
})
