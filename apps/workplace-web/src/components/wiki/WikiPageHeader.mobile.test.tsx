// 휴대폰 노트 머리 「AI 작성」 표지(WP-1483) — 좁은 폭에서 제목을 밀지 않게 칩에는 짧은 글만, 이름·시각이 붙은 전체 문구는 title·스크린리더 글로.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { MobileDetailCtx } from '@/components/mobile/MobileDetailContext'
import type { SyncStatus } from '@/lib/collab/collabStatus'
import { wikiStarHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { WikiPageHeader } from './WikiPageHeader'

// 휴대폰 상세(병합 헤더) 분기 — 레이아웃이 주는 상세 컨텍스트를 직접 세운다.
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => true }))
// 병합 헤더의 ✦ 단추는 AI 비서 컨텍스트가 필요하다 — 이 테스트는 제목 옆 표지만 보므로 빈 단추로 바꾼다.
vi.mock('@/components/mobile/DetailAiButton', () => ({ DetailAiButton: () => null }))

function renderMobileHeader(
  aiLabel: string | null,
  syncStatus: SyncStatus = 'live',
  lock: { editLocked?: boolean; onEditLockChange?: (next: boolean) => void; onOpenTocSheet?: () => void; onUploadRecording?: () => void } = {},
) {
  // 머리줄 즐겨찾기 별(WP-1765)이 id 집합을 부른다 — 기본 응답(즐겨찾기 없음).
  server.use(...wikiStarHandlers)
  return renderWithProviders(
    <MobileDetailCtx.Provider value={{ title: '노트', register: () => () => {} }}>
      <WikiPageHeader
        crumbs={[{ id: 1, title: '11월 3주차 주간 리포트' }]}
        syncStatus={syncStatus}
        aiState="ready"
        aiBusy={false}
        aiAttributed
        aiLabel={aiLabel}
        pagePath={(id: number) => `/wiki/spaces/1/pages/${id}`}
        onAiAction={() => {}}
        onDelete={() => {}}
        canDelete
        onViewSource={() => {}}
        editLocked={lock.editLocked}
        onEditLockChange={lock.onEditLockChange}
        onOpenTocSheet={lock.onOpenTocSheet}
        onUploadRecording={lock.onUploadRecording}
      />
    </MobileDetailCtx.Provider>,
  )
}

describe('WikiPageHeader 휴대폰 「AI 작성」 표지', () => {
  it('사람이 고친 리포트 — 칩에는 「AI 작성 · 수정됨」만 보이고, 전체 문구는 title·스크린리더 글', () => {
    renderMobileHeader('AI 작성 · 양동희 수정 오늘 10:12')
    const badge = screen.getByTestId('wiki-page-ai-attribution-badge')
    const visible = badge.querySelector('[aria-hidden="true"]')
    expect(visible).toHaveTextContent(/^AI 작성 · 수정됨$/)
    expect(badge).toHaveAttribute('title', 'AI 작성 · 양동희 수정 오늘 10:12')
    expect(badge.querySelector('.sr-only')).toHaveTextContent('AI 작성 · 양동희 수정 오늘 10:12')
  })

  it('고치지 않은 리포트 — 「AI 작성」', () => {
    renderMobileHeader('AI 작성')
    const badge = screen.getByTestId('wiki-page-ai-attribution-badge')
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^AI 작성$/)
  })

  it('리포트가 아니면 지금처럼 「AI 생성」', () => {
    renderMobileHeader(null)
    expect(screen.getByTestId('wiki-page-ai-attribution-badge')).toHaveTextContent('AI 생성')
  })
})

// 휴대폰 동기화 칩(WP-2429, 옛 mobile/wiki-collab E2E 에서 이관) — 정상은 보이는 글자 없이 점 하나, 문제 상태는 짧은 글자 칩.
describe('WikiPageHeader 휴대폰 동기화 칩', () => {
  it('정상 연결은 점 하나 — 스크린리더용 문구만 sr-only 로 있고 보이는 글자는 없다', () => {
    renderMobileHeader(null, 'live')
    const chip = screen.getByTestId('wiki-sync-status')
    expect(chip).toHaveAttribute('data-status', 'live')
    expect(chip).toHaveTextContent('실시간 동기화 중')
    expect(within(chip).getByText('실시간 동기화 중')).toHaveClass('sr-only')
    // 보이는 글자가 따로 없다 — 칩 글자 전체가 sr-only 문구 하나뿐.
    expect(chip.textContent).toBe('실시간 동기화 중')
  })

  it('보기 권한은 「읽기 전용」 글자 칩이고 sr-only 점 칩이 아니다', () => {
    renderMobileHeader(null, 'readonly')
    const chip = screen.getByTestId('wiki-sync-status')
    expect(chip).toHaveAttribute('data-status', 'readonly')
    expect(chip).toHaveTextContent(/^읽기 전용$/)
    expect(chip.querySelector('.sr-only')).toBeNull()
  })

  it('새 버전 칩은 모바일에서 짧은 「새로고침」', () => {
    renderMobileHeader(null, 'outdated')
    expect(screen.getByTestId('wiki-sync-status')).toHaveTextContent(/^새로고침$/)
  })
})

// 수정 잠금(WP-3210) — 전체 폭과 달리 휴대폰 ⋯ 메뉴에도 스위치가 있고 칩이 제목 옆에 보인다.
describe('WikiPageHeader 휴대폰 「수정 잠금」', () => {
  it('⋯ 메뉴의 스위치로 켜고 끈다', async () => {
    const onLock = vi.fn()
    renderMobileHeader(null, 'live', { editLocked: false, onEditLockChange: onLock })
    await userEvent.click(screen.getByRole('button', { name: '페이지 메뉴' }))
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: '수정 잠금' }))
    expect(onLock).toHaveBeenCalledWith(true)
  })
  it('잠기면 칩이 보이고 스위치는 켜져 있다', async () => {
    renderMobileHeader(null, 'live', { editLocked: true, onEditLockChange: () => {} })
    expect(screen.getByTestId('wiki-page-edit-lock-badge')).toHaveTextContent('잠김')
    await userEvent.click(screen.getByRole('button', { name: '페이지 메뉴' }))
    expect(screen.getByRole('menuitemcheckbox', { name: '수정 잠금' })).toHaveAttribute('aria-checked', 'true')
  })
})

// 휴대폰 ⋯ 메뉴 「목차」(WP-3209) — 누르면 아래 시트를 연다.
describe('WikiPageHeader 휴대폰 「목차」 항목', () => {
  it('⋯ 메뉴의 「목차」 → onOpenTocSheet', async () => {
    const onOpen = vi.fn()
    renderMobileHeader(null, 'live', { onOpenTocSheet: onOpen })
    await userEvent.click(screen.getByTestId('wiki-page-menu'))
    await userEvent.click(screen.getByRole('menuitem', { name: '목차' }))
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
  })

  it('onOpenTocSheet 가 없으면 항목이 없다', async () => {
    renderMobileHeader(null)
    await userEvent.click(screen.getByTestId('wiki-page-menu'))
    expect(screen.queryByRole('menuitem', { name: '목차' })).toBeNull()
  })
})

// 회의 녹음(WP-3232) — 휴대폰은 헤더 「녹음」 단추 대신 ⋯ 메뉴 안 항목.
describe('WikiPageHeader 휴대폰 「녹음」', () => {
  it('휴대폰에서는 더보기 메뉴 안에 파일 올리기가 있다', async () => {
    const onUpload = vi.fn()
    renderMobileHeader(null, 'live', { onUploadRecording: onUpload })
    expect(screen.queryByRole('button', { name: '녹음' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '페이지 메뉴' }))
    await userEvent.click(screen.getByRole('menuitem', { name: /파일 올리기/ }))
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1))
  })
})
