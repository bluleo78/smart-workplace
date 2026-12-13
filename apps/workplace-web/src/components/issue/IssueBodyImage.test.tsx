// IssueBodyImage 테스트(WP-2806) — 인증 이슈 이미지의 로딩 자리표시가 최종 이미지와 같은 폭·높이 상한 박스인지,
// 응답 뒤에는 <img>, 실패하면 안내 칩으로 바뀌는지 본다. blob 훅만 목으로 끊어 상태(로딩·성공·실패)를 직접 제어한다.
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { IssueBodyImage } from './IssueBodyImage'
import { ISSUE_BODY_IMAGE_CLASS } from './issueBodyImageClass'

const blobState = vi.hoisted(() => ({
  value: { url: null, isError: false, blob: null } as { url: string | null; isError: boolean; blob: Blob | null },
}))
vi.mock('../../hooks/queries/useApiBlobUrl', () => ({ useApiBlobUrl: () => blobState.value }))
// 뷰어는 클릭해야 열리므로 이 테스트에서는 무거운 모듈을 끌어오지 않게 비운다.
vi.mock('../viewer/AttachmentViewer', () => ({ AttachmentViewer: () => null }))

const SRC = '/api/v1/projects/WP/issue-images/7'

function renderImage() {
  return render(<IssueBodyImage projectKey="WP" src={SRC} alt="스크린샷" />)
}

describe('IssueBodyImage 자리표시', () => {
  beforeEach(() => {
    blobState.value = { url: null, isError: false, blob: null }
  })

  it('응답_전에는_종횡비_박스_자리표시이고_고정_h-32_w-48_이_아니다', () => {
    renderImage()
    const placeholder = screen.getByRole('img', { name: '스크린샷' })
    expect(placeholder.tagName).toBe('SPAN')
    expect(placeholder).toHaveClass('aspect-video', 'w-full', 'max-h-[480px]', 'max-w-full', 'motion-reduce:animate-none', 'my-2')
    expect(placeholder).not.toHaveClass('h-32')
    expect(placeholder).not.toHaveClass('w-48')
  })

  it('응답이_와도_img_가_load_되기_전에는_자리표시를_유지하고_img_는_숨겨_둔다', () => {
    blobState.value = { url: 'blob:fixed', isError: false, blob: new Blob(['x'], { type: 'image/png' }) }
    renderImage()
    expect(screen.getByTestId('issue-body-image-placeholder')).toHaveClass('aspect-video')
    expect(screen.getByRole('img', { name: '스크린샷' })).toHaveClass('hidden')
  })

  it('img_가_load_되면_자리표시가_사라지고_최종_이미지_클래스의_img_가_보인다', () => {
    blobState.value = { url: 'blob:fixed', isError: false, blob: new Blob(['x'], { type: 'image/png' }) }
    renderImage()
    const img = screen.getByRole('img', { name: '스크린샷' })
    fireEvent.load(img)
    expect(screen.queryByTestId('issue-body-image-placeholder')).not.toBeInTheDocument()
    expect(img.tagName).toBe('IMG')
    expect(img).toHaveAttribute('src', 'blob:fixed')
    expect(img).not.toHaveClass('hidden')
    for (const cls of ISSUE_BODY_IMAGE_CLASS.split(' ')) expect(img).toHaveClass(cls)
  })

  it('img_가_오류로_끝나도_자리표시를_걷고_깨진_이미지를_보여_준다', () => {
    blobState.value = { url: 'blob:broken', isError: false, blob: null }
    renderImage()
    fireEvent.error(screen.getByRole('img', { name: '스크린샷' }))
    expect(screen.queryByTestId('issue-body-image-placeholder')).not.toBeInTheDocument()
  })

  it('응답이_실패하면_불러올_수_없음_칩이_나온다', () => {
    blobState.value = { url: null, isError: true, blob: null }
    renderImage()
    expect(screen.getByText('이미지를 불러올 수 없음')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
