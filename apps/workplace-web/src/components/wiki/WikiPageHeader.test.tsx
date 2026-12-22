// 노트 헤더 ⋯ 메뉴의 「전체 폭」 항목(WP-793) — 누구에게·어느 화면에서 보이는지와 상태 표시. 실제 폭 변화·저장 배선은 E2E(wiki-full-width.spec).
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { wikiStarHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { SyncStatus } from '../../lib/collab/collabStatus'
import { closeSendToChat, sendToChatTarget } from '../../lib/sendToChat'
import type { ShareTarget } from '../../lib/shareTarget'
import { type WikiAiState, WikiPageHeader } from './WikiPageHeader'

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
  } = {},
) {
  // 머리줄 즐겨찾기 별(WP-1765)이 id 집합을 부른다 — 기본 응답(즐겨찾기 없음).
  server.use(...wikiStarHandlers)
  return renderWithProviders(
    <WikiPageHeader
      crumbs={[{ id: 1, title: '2026-10-22' }]}
      syncStatus={props.syncStatus ?? 'live'}
      aiState={props.aiState ?? 'ready'}
      aiBusy={false}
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
