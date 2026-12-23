// 링크 미리보기 썸네일(WP-3282) — 디코드하지 못한 그림은 행을 다시 그려도 빈 상자를 다시 띄우지 않는다.
import { fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'
import type { LinkPreview } from '@/types/messaging'

import { LinkPreviewList } from './LinkPreviewCard'

const state = vi.hoisted(() => ({ blob: new Blob(['깨진 그림']) }))
vi.mock('@/hooks/useAuthedBlob', () => ({ useAuthedBlob: () => ({ url: 'blob:1', blob: state.blob, error: false }) }))

const preview: LinkPreview = { position: 0, url: 'https://a.example/x', title: '제목', description: null, siteName: '사이트', hasImage: true }

/** 행 접기처럼 카드를 내렸다 다시 올린다. */
function Toggle() {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setShown((v) => !v)}>
        전환
      </button>
      {shown && <LinkPreviewList messageId={1} previews={[preview]} />}
    </>
  )
}

describe('LinkPreviewCard 썸네일', () => {
  test('디코드에 실패한 그림은 다시 그려도 자리를 만들지 않는다', () => {
    renderWithProviders(<Toggle />)
    fireEvent.error(screen.getByTestId('link-preview-image-1-0').querySelector('img')!)
    expect(screen.queryByTestId('link-preview-image-1-0')).toBeNull()
    fireEvent.click(screen.getByText('전환'))
    fireEvent.click(screen.getByText('전환'))
    expect(screen.getByTestId('link-preview-1-0')).toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-image-1-0')).toBeNull()
  })
})
