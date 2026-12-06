// 모바일 하단 액션 바(ViewerActionBar) — ☁ 드라이브 칸의 「조회 중」 비활성은 포커스를 지키는 aria-disabled 로 둔다(WP-1525 라이브 결함).
// disabled 를 달면 방금 누른 칸에서 브라우저가 포커스를 body 로 떨어뜨려 폴더 창이 닫힐 때 칸으로 돌아오지 못한다.
// 공유 칸의 비활성(받는 중·불가)은 누르기 전부터의 상태라 그대로 disabled 다.
// 좁은 창(900px, lg 미만) + 마우스는 모바일 배치다 — 드라이브(defaultPanelOpen)여도 요약 패널을 접은 채 열고, ✨ 로 바텀시트를 연다(WP-278).
// 이 파일은 그 뷰포트(900×800·마우스) 하나로 돈다(mockViewport 는 파일당 하나) — 하단 바 판정은 뷰포트와 무관하다.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { AttachmentViewer } from './AttachmentViewer'
import type { ViewerItem } from './types'
import type { ActionSlot } from './viewerActions'
import { ViewerActionBar } from './ViewerMobileBars'

mockViewport({ width: 900, height: 800, pointer: 'fine' })

describe('ViewerActionBar 비활성 칸', () => {
  test('드라이브 칸은 조회 중에도 포커스를 유지하는 aria-disabled 이고 눌러도 동작하지 않는다 — 공유 칸은 disabled', () => {
    const onAction = vi.fn()
    const slots: ActionSlot[] = [
      { id: 'save', state: 'enabled' },
      { id: 'share', state: 'disabled' },
      { id: 'drive', state: 'disabled' },
      { id: 'summary', state: 'empty' },
    ]
    render(<ViewerActionBar slots={slots} share="loading" summaryOpen={false} hidden={false} onAction={onAction} />)
    const drive = screen.getByTestId('viewer-slot-drive')
    // 포커스를 받은 채 막힌다 — disabled 가 아니므로 포커스가 body 로 빠지지 않는다.
    drive.focus()
    expect(drive).not.toBeDisabled()
    expect(drive).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement).toBe(drive)
    fireEvent.click(drive)
    expect(onAction).not.toHaveBeenCalled()
    // 공유 칸은 예전처럼 disabled.
    expect(screen.getByTestId('viewer-slot-share')).toBeDisabled()
  })

  test('조회가 끝나 드라이브 칸이 enabled 면 aria-disabled 없이 누름을 넘긴다', () => {
    const onAction = vi.fn()
    const slots: ActionSlot[] = [
      { id: 'save', state: 'enabled' },
      { id: 'share', state: 'empty' },
      { id: 'drive', state: 'enabled' },
      { id: 'summary', state: 'empty' },
    ]
    render(<ViewerActionBar slots={slots} share="none" summaryOpen={false} hidden={false} onAction={onAction} />)
    const drive = screen.getByTestId('viewer-slot-drive')
    expect(drive).not.toHaveAttribute('aria-disabled')
    fireEvent.click(drive)
    expect(onAction).toHaveBeenCalledWith('drive')
  })
})

describe('좁은 창 + 마우스의 요약 패널', () => {
  const md: ViewerItem = {
    key: 'drive:93',
    name: 'narrow.md',
    mimeType: 'text/markdown',
    sizeBytes: 5,
    contentPath: '/drive/files/93/content',
    downloadPath: '/drive/files/93/download',
    summaryDriveFileId: 93,
  }

  test('드라이브처럼 패널을 펼쳐 열라고 해도 접은 채 열고, ✨ 를 누르면 본문 아래 패널 대신 바텀시트로 요약을 보인다', async () => {
    const { user } = renderScreen(<AttachmentViewer items={[md]} index={0} onIndexChange={() => {}} onClose={() => {}} defaultPanelOpen />, {
      handlers: [
        http.get('/api/v1/drive/files/93/content', () => new HttpResponse('# hi', { headers: { 'Content-Type': 'text/markdown' } })),
        http.get('/api/v1/drive/files/93/summary', () => HttpResponse.json({ summary: '좁은 화면 요약', status: 'DONE' })),
      ],
    })
    // ✨ 는 보이되(요약 가능) 패널·시트는 접힘 — 본문을 가리지 않게.
    const sparkle = await screen.findByRole('button', { name: 'AI 요약' })
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('viewer-summary-sheet')).not.toBeInTheDocument()
    await user.click(sparkle)
    // lg 미만은 모바일 배치 — 요약은 본문 아래 패널 대신 바텀시트로 열린다.
    const sheet = await screen.findByTestId('viewer-summary-sheet')
    expect(await within(sheet).findByTestId('drive-summary-card')).toHaveTextContent('좁은 화면 요약')
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()
  })
})
