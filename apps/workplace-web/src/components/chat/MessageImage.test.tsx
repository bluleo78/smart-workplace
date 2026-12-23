// 메시지 이미지 첨부(WP-3282) — 행이 다시 그려질 때 첫 화면부터 이미지 크기만큼 자리를 차지하는지 본다(실제 높이는 E2E @layout).
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import type { MessageAttachment } from '@/types/messaging'

import { MessageImage } from './MessageImage'

const state = vi.hoisted(() => ({ url: null as string | null, blob: undefined as Blob | undefined }))
vi.mock('@/hooks/useAttachmentBlob', () => ({ useAttachmentBlob: () => ({ ...state, error: false }) }))

const attachment = { messageId: 1, fileId: 9, originalName: '그림.png', mimeType: 'image/png' } as MessageAttachment

describe('MessageImage', () => {
  test('한 번 읽은 이미지는 url 이 없는 동안의 자리와 다시 그린 그림이 같은 크기를 갖는다', () => {
    state.blob = new Blob(['x'])
    state.url = 'blob:1'
    const first = render(<MessageImage channelId={5} attachment={attachment} />)
    const img = screen.getByTestId('attachment-image-9')
    Object.defineProperties(img, { naturalWidth: { value: 800 }, naturalHeight: { value: 400 } })
    fireEvent.load(img)
    first.unmount()

    state.url = null
    const view = render(<MessageImage channelId={5} attachment={attachment} />)
    const placeholder = screen.getByTestId('attachment-image-loading-9')
    // 크기 식 min(…)·calc(…) 는 jsdom 의 CSS 파서가 버린다 — 실제 폭·높이는 E2E @layout(message-row-window)이 잰다.
    expect(placeholder).not.toHaveClass('h-32')
    state.url = 'blob:2'
    view.rerender(<MessageImage channelId={5} attachment={attachment} />)
    const again = screen.getByTestId('attachment-image-9')
    expect(again).toHaveAttribute('width', '800')
    expect(again).toHaveAttribute('height', '400')
  })

  test('읽은 적 없는 이미지는 고정 크기 자리표시자다', () => {
    state.blob = undefined
    state.url = null
    render(<MessageImage channelId={5} attachment={attachment} />)
    const placeholder = screen.getByTestId('attachment-image-loading-9')
    expect(placeholder).toHaveClass('h-32', 'w-32')
    expect(placeholder.getAttribute('style')).toBeNull()
  })
})
