// ViewerBody 변환 미리보기(WP-431·WP-1457) — DOCX·DOC·HWP·PPT 를 서버 변환 PDF 로 그릴 때의 상태 화면과 배선.
// 폴링 훅(useConvertedPreview)·PDF 검증·pdf.js 렌더러는 끊고, 상태별로 어떤 화면·버튼이 나오는지만 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/renderWithProviders'
import type { ConvertedState } from './convertedPreview'
import type { ViewerItem } from './types'

const hook = vi.hoisted(() => ({
  state: { s: 'converting' } as ConvertedState,
  retry: vi.fn(),
  calls: [] as { item: ViewerItem; enabled: boolean }[],
}))
vi.mock('./useConvertedPreview', () => ({
  useConvertedPreview: (item: ViewerItem, enabled: boolean) => {
    hook.calls.push({ item, enabled })
    // 실제 훅처럼 꺼져 있으면 상태가 없다.
    return { state: enabled ? hook.state : null, retry: hook.retry }
  },
}))

const api = vi.hoisted(() => ({
  fetchBlobByPath: vi.fn(),
  fetchConvertedPreview: vi.fn(),
  downloadByPath: vi.fn(),
}))
vi.mock('../../api/drive', () => ({ driveApi: api }))

const verify = vi.hoisted(() => ({ fail: false }))
vi.mock('../../api/blobContent', () => ({
  toVerifiedPdfBlob: async (b: Blob) => {
    if (verify.fail) throw new Error('not a pdf')
    return b
  },
  blobToText: async () => '',
}))
vi.mock('./PdfPages', () => ({
  PdfPages: ({ blob, onError }: { blob: Blob; onError: (kept: boolean) => void }) => (
    <div data-testid="pdf-pages" data-size={blob.size}>
      <button type="button" onClick={() => onError(true)}>
        새 문서만 못 엶
      </button>
      <button type="button" onClick={() => onError(false)}>
        문서를 못 엶
      </button>
    </div>
  ),
}))

const download = vi.hoisted(() => vi.fn())
vi.mock('./downloadViewerItem', () => ({ downloadViewerItem: download }))

import { ViewerBody } from './ViewerBody'

const hwp = (over: Partial<ViewerItem> = {}): ViewerItem => ({
  key: 'drive:7',
  name: '회의 참석안내.hwp',
  mimeType: 'application/x-hwp',
  sizeBytes: 296 * 1024,
  contentPath: '/drive/files/7/content',
  downloadPath: '/drive/files/7/download',
  previewPath: '/drive/files/7/preview',
  ...over,
})

/** 이슈 첨부 DOCX — 첨부 콘텐츠 경로 옆 /preview 로 변환 PDF 를 연다(WP-1457). */
const docx = (over: Partial<ViewerItem> = {}): ViewerItem => ({
  key: 'file:5',
  name: '보고서.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  sizeBytes: 40 * 1024,
  contentPath: '/projects/WP/issues/1/attachments/5/content',
  downloadPath: '/projects/WP/issues/1/attachments/5/content',
  previewPath: '/projects/WP/issues/1/attachments/5/preview',
  ...over,
})

const pdf = new Blob(['%PDF-1.7 test'], { type: 'application/pdf' })

function renderBody(item: ViewerItem, onSource = vi.fn()) {
  renderWithProviders(<ViewerBody item={item} zoom={1} onPage={() => {}} onSource={onSource} />)
  return onSource
}

beforeEach(() => {
  hook.state = { s: 'converting' }
  hook.retry.mockReset()
  hook.calls = []
  api.fetchBlobByPath.mockReset()
  api.fetchConvertedPreview.mockReset()
  download.mockReset()
  verify.fail = false
})

describe('ViewerBody 변환 미리보기', () => {
  it('변환 중이면 문구와 불확정 진행 막대를 보인다', () => {
    renderBody(hwp())
    expect(screen.getByTestId('preview-converting')).toBeInTheDocument()
    expect(screen.getByText('원래 모양으로 여는 중…')).toBeInTheDocument()
    expect(screen.getByText('처음 여는 문서는 몇 초 걸릴 수 있습니다')).toBeInTheDocument()
    const bar = screen.getByRole('progressbar', { name: '회의 참석안내.hwp 여는 중' })
    expect(bar).not.toHaveAttribute('aria-valuenow')
    // 일반 스켈레톤은 대신 나오지 않는다.
    expect(screen.queryByTestId('preview-loading')).toBeNull()
  })

  it('영구 실패면 다운로드만 있고 다시 시도는 없다', () => {
    hook.state = { s: 'failed', code: 'CONVERT_FAILED', transient: false }
    renderBody(hwp())
    const box = screen.getByTestId('preview-convert-failed')
    expect(box).toHaveAttribute('data-transient', 'false')
    expect(screen.getByText('이 문서는 미리 볼 수 없습니다')).toBeInTheDocument()
    expect(screen.getByText('296.0 KB')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '다운로드' }))
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ key: 'drive:7' }), null)
  })

  it('일시 실패면 다시 시도와 다운로드가 있고 다시 시도는 retry 를 부른다', () => {
    hook.state = { s: 'failed', code: 'BUSY', transient: true }
    renderBody(hwp())
    expect(screen.getByTestId('preview-convert-failed')).toHaveAttribute('data-transient', 'true')
    expect(screen.getByText('지금은 미리보기를 준비하지 못했습니다. 잠시 뒤 다시 시도해 주세요')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(hook.retry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '다운로드' }))
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ key: 'drive:7' }), null)
  })

  it('준비되면 PdfPages 로 그린다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    renderBody(hwp())
    expect(await screen.findByTestId('pdf-pages')).toHaveAttribute('data-size', String(pdf.size))
    expect(screen.queryByTestId('preview-converting')).toBeNull()
  })

  it('onSource 에 변환 PDF 를 넘기지 않는다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    const onSource = renderBody(hwp())
    await screen.findByTestId('pdf-pages')
    await waitFor(() => expect(onSource).toHaveBeenCalled())
    expect(onSource.mock.calls.at(-1)?.[0]).toEqual({ blob: null, fetches: false, unplayable: false })
  })

  it('원본 콘텐츠를 받지 않는다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    renderBody(hwp({ sizeBytes: 50 * 1024 * 1024 }))
    await screen.findByTestId('pdf-pages')
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
    // 변환 항목은 10MB 확인을 건너뛴다.
    expect(screen.queryByTestId('preview-size-confirm')).toBeNull()
  })

  it('변환 PDF 검증에 실패하면 오류 화면이고 다시 시도는 변환 훅 retry 를 부른다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    verify.fail = true
    renderBody(hwp())
    const box = await screen.findByTestId('preview-error')
    fireEvent.click(within(box).getByRole('button', { name: '다시 시도' }))
    expect(hook.retry).toHaveBeenCalledTimes(1)
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
  })

  it('변환 대상 아님(404)이면 기존 미지원 화면', () => {
    hook.state = { s: 'unsupported' }
    renderBody(hwp())
    expect(screen.getByTestId('preview-unsupported')).toBeInTheDocument()
  })

  it('대상 아님이 아닌 404(error)면 미지원이 아니라 오류 화면이고 다시 시도는 변환 훅 retry 를 부른다', () => {
    hook.state = { s: 'error' }
    renderBody(hwp())
    expect(screen.queryByTestId('preview-unsupported')).toBeNull()
    expect(screen.queryByTestId('preview-converting')).toBeNull()
    const box = screen.getByTestId('preview-error')
    fireEvent.click(within(box).getByRole('button', { name: '다시 시도' }))
    expect(hook.retry).toHaveBeenCalledTimes(1)
  })

  it('previewPath 없는 HWP 는 기존 미지원 화면', () => {
    renderBody(hwp({ previewPath: undefined }))
    expect(screen.getByText('이 형식은 미리 볼 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-converting')).toBeNull()
    expect(api.fetchConvertedPreview).not.toHaveBeenCalled()
    // 훅을 부르더라도 꺼진 채로만 부른다.
    expect(hook.calls.every((c) => !c.enabled)).toBe(true)
  })
})

// WP-1457: DOCX 는 브라우저에서 그리지 않고 어디서 열든 서버 변환 PDF 로 연다.
describe('ViewerBody DOCX — 서버 변환 PDF(WP-1457)', () => {
  it('DOCX 항목은 원본을 받지 않고 변환 PDF 경로를 부른다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    renderBody(docx())
    expect(await screen.findByTestId('pdf-pages')).toBeInTheDocument()
    expect(hook.calls.some((c) => c.enabled && c.item.previewPath === '/projects/WP/issues/1/attachments/5/preview')).toBe(true)
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
  })

  it('20MB DOCX 도 크기 확인 없이 변환 경로', () => {
    renderBody(docx({ sizeBytes: 20 * 1024 * 1024 }))
    expect(screen.getByTestId('preview-converting')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-size-confirm')).toBeNull()
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
  })

  it('previewPath 없는 DOCX 는 미지원 화면 + 다운로드', () => {
    renderBody(docx({ previewPath: undefined }))
    expect(screen.getByText('이 형식은 미리 볼 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-converting')).toBeNull()
    expect(hook.calls.every((c) => !c.enabled)).toBe(true)
    // 원본을 받아 브라우저에서 그리지 않는다.
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '다운로드' }))
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ key: 'file:5' }), null)
  })

  it('변환 대상 아님(404 NOT_APPLICABLE) 응답이면 미지원 화면(변환기 꺼짐)', () => {
    hook.state = { s: 'unsupported' }
    renderBody(docx())
    expect(screen.getByTestId('preview-unsupported')).toBeInTheDocument()
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
  })
})

describe('같은 파일의 원본이 바뀌어 다시 변환할 때(WP-3355 리뷰 후속)', () => {
  const body = (item: ViewerItem) => <ViewerBody item={item} zoom={1} onPage={() => {}} />
  const newer = new Blob(['%PDF-1.7 newer content'], { type: 'application/pdf' })
  const shown = () => screen.getByTestId('pdf-pages').getAttribute('data-size')

  it('변환하는 동안 보던 PDF 를 두고, 새 PDF 가 오면 바꾼다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    const { rerender } = renderWithProviders(body(docx({ previewPath: '/p?v=1' })))
    await screen.findByTestId('pdf-pages')
    hook.state = { s: 'converting' }
    rerender(body(docx({ previewPath: '/p?v=2' })))
    expect(shown()).toBe(String(pdf.size))
    expect(screen.queryByTestId('preview-converting')).toBeNull()
    hook.state = { s: 'ready', blob: newer }
    rerender(body(docx({ previewPath: '/p?v=2', sizeBytes: 1 })))
    await waitFor(() => expect(shown()).toBe(String(newer.size)))
  })

  it.each<[string, ConvertedState]>([
    ['받기 실패', { s: 'error' }],
    ['변환 실패', { s: 'failed', code: 'UNAVAILABLE', transient: true }],
  ])('%s면 보던 PDF 를 그대로 두고 창으로 돌아올 때 다시 받는다', async (_name, failed) => {
    hook.state = { s: 'ready', blob: pdf }
    const { rerender } = renderWithProviders(body(docx({ previewPath: '/p?v=1' })))
    await screen.findByTestId('pdf-pages')
    // 받은 것이 최신이면 돌아와도 다시 받지 않는다.
    fireEvent.focus(window)
    expect(hook.retry).not.toHaveBeenCalled()

    hook.state = failed
    rerender(body(docx({ previewPath: '/p?v=2' })))
    expect(shown()).toBe(String(pdf.size))
    expect(screen.queryByTestId('preview-error')).toBeNull()
    expect(screen.queryByTestId('preview-unsupported')).toBeNull()
    fireEvent.focus(window)
    expect(hook.retry).toHaveBeenCalledTimes(1)
  })

  it.each<[string, ConvertedState]>([
    ['변환 대상 아님', { s: 'unsupported' }],
    ['영구 변환 실패', { s: 'failed', code: 'CORRUPT', transient: false }],
  ])('%s이면 보던 PDF 를 두되 돌아와도 되풀이해 묻지 않는다', async (_name, failed) => {
    hook.state = { s: 'ready', blob: pdf }
    const { rerender } = renderWithProviders(body(docx({ previewPath: '/p?v=1' })))
    await screen.findByTestId('pdf-pages')
    hook.state = failed
    rerender(body(docx({ previewPath: '/p?v=2' })))
    expect(shown()).toBe(String(pdf.size))
    fireEvent.focus(window)
    expect(hook.retry).not.toHaveBeenCalled()
  })

  it('pdf.js 가 새 문서만 못 열면 앞 문서를 두고 다음에 다시 받고, 보일 문서가 없으면 오류 화면이다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    renderWithProviders(body(docx()))
    fireEvent.click(await screen.findByRole('button', { name: '새 문서만 못 엶' }))
    expect(screen.queryByTestId('preview-error')).toBeNull()
    // 복귀 이벤트 둘이 겹쳐도 한 번만 다시 받는다.
    fireEvent.focus(window)
    fireEvent(document, new Event('visibilitychange'))
    expect(hook.retry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '문서를 못 엶' }))
    expect(screen.getByTestId('preview-error')).toBeInTheDocument()
  })

  it('새로 받은 PDF 가 깨졌어도 보던 PDF 를 두고, 돌아올 때 다시 받는다', async () => {
    hook.state = { s: 'ready', blob: pdf }
    const { rerender } = renderWithProviders(body(docx({ previewPath: '/p?v=1' })))
    await screen.findByTestId('pdf-pages')
    verify.fail = true
    hook.state = { s: 'ready', blob: newer }
    rerender(body(docx({ previewPath: '/p?v=2' })))
    await act(async () => {})
    expect(shown()).toBe(String(pdf.size))
    expect(screen.queryByTestId('preview-error')).toBeNull()
    fireEvent.focus(window)
    expect(hook.retry).toHaveBeenCalledTimes(1)
  })
})
