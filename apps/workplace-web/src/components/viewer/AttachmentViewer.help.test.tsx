// 통합 첨부 뷰어와 도움말 패널(WP-3507) — 도움말을 여닫아도 미리 보기는 닫히지도 다시 붙지도 않고 옆으로 비켜선다.
// 패널 배치(폭·겹침)는 jsdom 이 못 재므로, 여기서는 DOM 노드 유지·배율·상단 묶음이 읽는 표식 값·aria-modal 만 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFile } from '../../../e2e/factories/drive.factory'
import { solidPng } from '../../../e2e/fixtures/png'
import { renderScreen } from '../../test/renderScreen'
import { HelpPanelProvider } from '../help/HelpPanelContext'
import { HelpTrigger } from '../help/HelpTrigger'
import { COVER_TITLE_ATTR, COVER_TITLE_MODAL, COVER_TITLE_SELECTOR } from '../layout/headerDensity'
import { AttachmentViewer } from './AttachmentViewer'
import { driveFileItem } from './viewerItems'

// 「?」 단추는 포커스가 오면 패널 본체를 미리 받는다 — 테스트가 끝난 뒤까지 import 가 이어지지 않게 끊는다(HelpTrigger.test 와 같다).
vi.mock('../help/helpPanelLoader', () => ({ preloadHelpPanel: vi.fn(() => Promise.resolve()) }))

const image = driveFileItem(createFile({ id: 74, fileId: 1074, name: '사진.png', mimeType: 'image/png', sizeBytes: 100 }))
const handlers = () => [
  http.get('*/api/v1/drive/files/74/content', () => new HttpResponse(solidPng(10, 10), { headers: { 'Content-Type': 'image/png' } })),
  http.get('*/api/v1/drive/files/74/summary', () => HttpResponse.json({ summary: '요약', status: 'DONE' })),
  http.get('*/api/v1/drive/files/74/backlinks', () => HttpResponse.json([])),
]

/** 상단 가운데 묶음이 읽는 표식의 지금 값. */
const coverValue = () => document.querySelector(COVER_TITLE_SELECTOR)?.getAttribute(COVER_TITLE_ATTR)

beforeEach(() => localStorage.clear())
afterEach(() => localStorage.clear())

describe('AttachmentViewer 와 도움말 패널', () => {
  it('도움말을 여닫아도 닫히거나 다시 붙지 않고 배율이 남으며, 표식 값만 바뀐다', async () => {
    const onClose = vi.fn()
    const { user } = renderScreen(
      <HelpPanelProvider>
        <HelpTrigger />
        <AttachmentViewer items={[image]} index={0} onIndexChange={() => {}} onClose={onClose} />
      </HelpPanelProvider>,
      { handlers: handlers() },
    )
    const stage = await screen.findByTestId('viewer-stage')
    const dialog = screen.getByTestId('attachment-viewer')
    await user.click(screen.getByRole('button', { name: '확대' }))
    expect(stage).toHaveAttribute('data-zoom', '1.25')
    expect(coverValue()).toBe(COVER_TITLE_MODAL)
    expect(dialog).toHaveAttribute('aria-modal', 'true')

    const help = document.querySelector<HTMLElement>('[data-help-trigger]')!
    await user.click(help)
    expect(help).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(coverValue()).toBe(''))
    expect(screen.getByTestId('viewer-stage')).toBe(stage)
    expect(screen.getByTestId('attachment-viewer')).not.toHaveAttribute('aria-modal')

    await user.click(help)
    expect(help).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(coverValue()).toBe(COVER_TITLE_MODAL))
    expect(screen.getByTestId('viewer-stage')).toBe(stage)
    expect(screen.getByTestId('attachment-viewer')).toHaveAttribute('aria-modal', 'true')
    expect(stage).toHaveAttribute('data-zoom', '1.25')
    expect(screen.getByRole('button', { name: '맞춤' })).toHaveTextContent('125%')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('도움말 Provider 밖(공유 링크 등)에서는 화면을 덮는 모달 그대로다', async () => {
    renderScreen(<AttachmentViewer items={[image]} index={0} onIndexChange={() => {}} onClose={() => {}} />, { handlers: handlers() })
    expect(await screen.findByTestId('attachment-viewer')).toHaveAttribute('aria-modal', 'true')
    expect(coverValue()).toBe(COVER_TITLE_MODAL)
  })
})
