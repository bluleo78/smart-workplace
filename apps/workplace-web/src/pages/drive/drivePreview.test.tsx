// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 날짜 칸·글자 수 제한·포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 드라이브 파일 미리보기(통합 첨부 뷰어, DrivePage) — 화면 컴포넌트 테스트(WP-971, WP-984).
// 형식별 본문(마크다운·SVG·CSV·0 바이트 텍스트)·큰 파일 확인·로딩 스켈레톤·PDF 위장 차단·늦게 온 응답 무시·딥링크 없음,
// 요약 카드(DONE·마크다운 헤딩·진행 중·불가 사유·응답 전 숨김)·참조된 곳·패널 토글/기억·AI 꺼짐, 헤더 다운로드 위치·형식 크기,
// 재조회로 빠진 파일의 1건 묶음, 데스크톱 배치, 발표 아이콘, ‹ › ←/→ 넘김과 끝에서의 포커스 이동·Esc 닫기 후 포커스 복귀·HEIC 미지원 화면·⋯ 메뉴는 브라우저 없이 판정되므로 다음 E2E 에서 옮겼다:
// drive-preview-formats.spec.ts · drive-preview-summary.spec.ts · drive-summary-reason.spec.ts · drive-converted-preview.spec.ts · attachment-viewer.spec.ts(넘김·포커스·Esc·HEIC·⋯ 메뉴는 attachment-viewer.spec.ts 에서 옮김).
// 실제 PDF·미디어·iframe 렌더와 SheetJS 시트 파싱(jsdom 의 다른 realm ArrayBuffer 를 SheetJS 가 읽지 못함)(@platform), 확대·정렬·패널 겹침(@layout)은 E2E 에 남는다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { shareTargetStore } from '@/lib/shareTarget'
import { API, driveBaseHandlers, fileSideHandlers, renderDrivePage } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { testAuthValue } from '@/test/renderWithProviders'
import type { DriveFile } from '@/types/drive'

import { createFile } from '../../../e2e/factories/drive.factory'

const SPACE_ID = 1
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** 미리보기 파일 하나 — 목록 항목·콘텐츠 응답·부속 조회(요약·참조된 곳·썸네일). */
type PreviewFile = {
  file: DriveFile
  /** 콘텐츠 응답 본문 — 없으면 콘텐츠 핸들러를 두지 않는다(받으면 안 되는 경우는 counter 로 센다). */
  body?: string | Uint8Array
  summary?: Record<string, unknown> | number
  security?: Record<string, unknown>
  backlinks?: Record<string, unknown>[]
}

const textFile = (id: number, name: string, mimeType = 'text/plain', extra: Partial<DriveFile> = {}) =>
  createFile({ id, fileId: id + 1000, name, mimeType, category: 'TEXT', ...extra })

/** 공간 화면을 띄운다 — 파일마다 콘텐츠·요약·참조된 곳을 준다. contentCalls 는 파일 id 별 콘텐츠 요청 수. */
function renderPreview(files: PreviewFile[], { search = '', handlers = [] as RequestHandler[], auth = {} } = {}) {
  const contentCalls: Record<number, number> = {}
  const view = renderDrivePage(SPACE_ID, {
    search,
    auth,
    handlers: [
      ...handlers,
      ...files.flatMap(({ file, body, summary, backlinks, security }) => [
        ...(body != null
          ? [
              http.get(`${API}/files/${file.id}/content`, () => {
                contentCalls[file.id] = (contentCalls[file.id] ?? 0) + 1
                return new HttpResponse(body, { headers: { 'Content-Type': file.mimeType } })
              }),
            ]
          : []),
        ...fileSideHandlers(file.id, { summary, backlinks, security }),
      ]),
      ...driveBaseHandlers({ items: { folders: [], files: files.map((f) => f.file) } }),
    ],
  })
  return { ...view, contentCalls }
}

/** 목록에서 파일명을 눌러 뷰어를 열고 본문 영역을 돌려준다. */
async function openPreview(user: ReturnType<typeof renderDrivePage>['user'], name: string) {
  await user.click(await screen.findByRole('button', { name }, { timeout: PAGE_LOAD_TIMEOUT }))
  return screen.findByTestId('preview-body')
}

describe('형식별 본문', () => {
  // 마크다운은 서식(h1·strong)으로 그린다.
  test('Markdown 은 서식 렌더된다', async () => {
    const { user } = renderPreview([{ file: textFile(60, 'readme.md', 'text/markdown'), body: '# 제목\n\n**굵게**' }])
    const body = await openPreview(user, 'readme.md')
    const md = await within(body).findByTestId('markdown-content')
    expect(within(md).getByRole('heading', { name: '제목' })).toBeInTheDocument()
    expect(within(md).getByText('굵게').tagName).toBe('STRONG')
  })

  // SVG 는 이미지(img)로 그린다(소스 텍스트 아님).
  test('SVG 는 이미지로 렌더된다', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="blue"/></svg>'
    const { user } = renderPreview([{ file: createFile({ id: 61, name: 'diagram.svg', mimeType: 'image/svg+xml', category: 'IMAGE' }), body: svg }])
    const body = await openPreview(user, 'diagram.svg')
    await waitFor(() => expect(body.querySelector('img')).not.toBeNull())
  })

  // CSV 는 표(머리글 a,b / 셀 1,2)로 그린다.
  test('CSV 는 표로 렌더된다', async () => {
    const { user } = renderPreview([{ file: createFile({ id: 62, name: 'data.csv', mimeType: 'text/csv', category: 'DATA' }), body: 'a,b\n1,2' }])
    const body = await openPreview(user, 'data.csv')
    const table = await within(body).findByTestId('csv-table')
    expect(within(table).getByRole('columnheader', { name: 'a' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'b' })).toBeInTheDocument()
    expect(within(table).getByRole('cell', { name: '1' })).toBeInTheDocument()
    expect(within(table).getByRole('cell', { name: '2' })).toBeInTheDocument()
  })

  // WP-203 후속: 10MB 를 넘는 시트는 받기 전에 크기를 보이며 볼지 묻는다 — 묻는 동안 콘텐츠를 받지 않는다.
  test('10MB 를 넘는 XLSX 는 받지 않고 크기를 보이며 묻는다', async () => {
    const { user, contentCalls } = renderPreview([
      { file: createFile({ id: 91, name: 'big.xlsx', mimeType: XLSX_MIME, category: 'DATA', sizeBytes: 12 * 1024 * 1024 }), body: new Uint8Array(16) },
    ])
    const body = await openPreview(user, 'big.xlsx')
    expect(await within(body).findByTestId('preview-size-confirm')).toHaveTextContent('12.0 MB')
    expect(within(body).queryByTestId('xlsx-table')).not.toBeInTheDocument()
    expect(contentCalls[91] ?? 0).toBe(0)
  })

  // WP-1532: 드라이브 영상은 원본을 받지 않고 재생 주소 발급(POST) 응답 주소를 <video src> 에 바로 넣는다 — 10MB 를 넘어도 확인·% 없음.
  test('큰 드라이브 영상은 재생 주소를 받아 바로 영상 src 로 넣고 원본은 받지 않는다', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    // 목록에서 직접 연 영상은 자동재생(play())한다 — jsdom 은 재생을 구현하지 않아 약속을 돌려주는 빈 구현으로.
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const issued: number[] = []
    const signed = '/api/v1/public/drive/playback/tok.sig'
    const { user, contentCalls } = renderPreview(
      [{ file: createFile({ id: 95, name: '발표.mp4', mimeType: 'video/mp4', category: 'VIDEO', sizeBytes: 600 * 1024 * 1024 }), body: new Uint8Array(4) }],
      {
        handlers: [
          http.post(`${API}/files/95/playback-url`, () => {
            issued.push(95)
            return HttpResponse.json({ url: signed, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' })
          }),
        ],
      },
    )
    const body = await openPreview(user, '발표.mp4')
    const video = await within(body).findByTestId('media-video')
    await waitFor(() => expect(video.getAttribute('src')).toBe(signed))
    expect(issued).toEqual([95])
    expect(contentCalls[95] ?? 0).toBe(0)
    expect(within(body).queryByTestId('preview-size-confirm')).not.toBeInTheDocument()
    expect(within(body).queryByTestId('media-progress')).not.toBeInTheDocument()
    pause.mockRestore()
    load.mockRestore()
    play.mockRestore()
  })

  // WP-250: HEIC 는 image/heic 로 분류된다 — 크롬은 그리지 못하므로 img error 로 미지원 화면(다운로드 제공)에 넘어가야 한다.
  // 실제 디코딩 실패는 브라우저만 알 수 있어 error 이벤트를 직접 보낸다(오류 처리 경로는 같다).
  test('브라우저가 못 그리는 이미지(HEIC)는 img 오류 때 빈 그림 대신 미지원 화면과 다운로드', async () => {
    const { user } = renderPreview([{ file: createFile({ id: 72, name: 'photo.heic', mimeType: 'image/heic', category: 'IMAGE' }), body: 'ftypheic — chromium cannot decode this' }])
    const body = await openPreview(user, 'photo.heic')
    // 오류 전에는 그림(img)을 그린다 — 아래 사라짐 단언의 양성 대조.
    const img = await waitFor(() => {
      const el = body.querySelector('img')
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.error(img)
    const notice = await within(body).findByTestId('preview-unsupported')
    expect(notice).toHaveTextContent('이 형식은 미리 볼 수 없습니다')
    expect(within(notice).getByRole('button', { name: '다운로드' })).toBeVisible()
    expect(body.querySelector('img')).toBeNull()
  })

  // 0 바이트 텍스트는 오류가 아니라 빈 미리보기다(로딩도 끝난다).
  test('0 바이트 텍스트는 오류가 아니라 빈 미리보기', async () => {
    const { user, contentCalls } = renderPreview([{ file: textFile(71, 'empty.txt', 'text/plain', { sizeBytes: 0 }), body: '' }])
    const body = await openPreview(user, 'empty.txt')
    await waitFor(() => expect(contentCalls[71]).toBe(1))
    await waitFor(() => expect(within(body).queryByTestId('preview-loading')).not.toBeInTheDocument())
    expect(body).not.toHaveTextContent('미리보기를 불러오지 못했습니다.')
  })

  // WP-203: PDF 로 위장한 HTML 은 그리지 않고 오류 화면이다(pdf-document 없음).
  test('PDF 로 위장한 HTML 은 렌더하지 않는다', async () => {
    const { user } = renderPreview([{ file: createFile({ id: 73, name: 'fake.pdf', mimeType: 'application/pdf', category: 'PDF', sizeBytes: 20 }), body: '<html><script>1</script></html>' }])
    const body = await openPreview(user, 'fake.pdf')
    await waitFor(() => expect(body).toHaveTextContent('미리보기를 불러오지 못했습니다.'))
    expect(screen.queryByTestId('pdf-document')).not.toBeInTheDocument()
  })

  // WP-1260: 스크립트가 든 HTML 은 차단한 채 스크립트 컨트롤을 보이고, 「스크립트 실행」을 누르면 그 미리보기만 스크립트를 허용해 다시 그린다.
  // 문서는 자르지 않는다 — 20만 자를 넘는 발표 자료도 맨 끝 스크립트까지 iframe 에 들어간다.
  test('스크립트가 든 HTML 은 차단 + 머리줄 스크립트 컨트롤, 「스크립트 실행」을 누르면 허용해 다시 그린다', async () => {
    const html = `<!doctype html><html><body><div class="deck">${'가'.repeat(250_000)}</div><script>fit()</script></body></html>`
    const { user } = renderPreview([{ file: textFile(74, 'deck.html', 'text/html', { sizeBytes: html.length }), body: html }])
    const body = await openPreview(user, 'deck.html')
    // WP-1282: 문서 영역에 안내 줄을 두지 않고, 데스크톱은 뷰어 머리줄의 컨트롤 자리로 옮겨 간다(본문 안에는 없다).
    const notice = await screen.findByTestId('html-script-notice')
    expect(screen.getByTestId('viewer-toolbar-slot')).toContainElement(notice)
    expect(body).not.toContainElement(notice)
    expect(notice).toHaveTextContent('이 문서에는 스크립트가 있습니다')
    const frame = within(body).getByTestId('html-document')
    // 기본은 스크립트 차단(링크 팝업·다운로드만).
    expect(frame).toHaveAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox allow-downloads')
    // 자르지 않음 — 끝의 스크립트까지 들어 있다.
    expect(frame.getAttribute('srcdoc')).toContain('<script>fit()</script></body></html>')

    // WP-1262: 단추가 스위치로 바뀌었다 — 켜면(기본 위험도에서는 확인 창 없이) 그 미리보기만 허용한다.
    await user.click(within(notice).getByRole('switch', { name: '스크립트 실행' }))
    const allowed = within(body).getByTestId('html-document')
    // 노트 HTML 블록과 같은 격리 — 스크립트는 돌되 same-origin·대화상자는 없다.
    expect(allowed).toHaveAttribute('sandbox', 'allow-scripts allow-popups allow-downloads')
    // sandbox 는 그려진 iframe 에 나중에 바꾸면 반영되지 않아 새 iframe 이어야 한다.
    expect(allowed).not.toBe(frame)
    // 컨트롤은 실행 중에도 남아 다시 끌 수 있다.
    expect(screen.getByTestId('html-script-notice')).toHaveTextContent('스크립트 실행 중')
  })

  // WP-1260: 스크립트가 없는 HTML 에는 스크립트 컨트롤을 띄우지 않는다(차단 그대로) — 머리줄 자리도 비어 차지하지 않는다.
  test('스크립트가 없는 HTML 에는 스크립트 컨트롤이 없다', async () => {
    const { user } = renderPreview([{ file: textFile(75, 'plain.html', 'text/html'), body: '<!doctype html><html><body><h1>안녕 HTML</h1></body></html>' }])
    const body = await openPreview(user, 'plain.html')
    const frame = await within(body).findByTestId('html-document')
    expect(frame).toHaveAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox allow-downloads')
    expect(screen.queryByTestId('html-script-notice')).not.toBeInTheDocument()
    expect(screen.getByTestId('viewer-toolbar-slot')).toBeEmptyDOMElement()
  })

  // #775: 콘텐츠가 늦게 오는 동안 빈 화면 대신 스켈레톤, 도착하면 스켈레톤이 빠지고 본문.
  test('콘텐츠 로딩 중에는 스켈레톤이 보인다', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const file = textFile(63, 'slow.md', 'text/markdown')
    const { user } = renderPreview([{ file }], {
      handlers: [
        http.get(`${API}/files/63/content`, async () => {
          await gate
          return new HttpResponse('# 늦은 본문', { headers: { 'Content-Type': 'text/markdown' } })
        }),
      ],
    })
    const body = await openPreview(user, 'slow.md')
    expect(await within(body).findByTestId('preview-loading')).toBeInTheDocument()
    expect(within(body).queryByTestId('markdown-content')).not.toBeInTheDocument()
    release()
    expect(await within(body).findByTestId('markdown-content')).toBeInTheDocument()
    expect(within(body).queryByTestId('preview-loading')).not.toBeInTheDocument()
  })

  // WP-431: 발표 자료(pptx·대소문자/파라미터 섞인 ppt mime)는 목록에서 발표 아이콘이다.
  test('PPTX·PPT 는 목록에서 발표 아이콘으로 보인다', async () => {
    renderPreview([
      { file: createFile({ id: 84, name: '분기 보고.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', category: 'DOCUMENT' }) },
      { file: createFile({ id: 88, name: '옛 발표.ppt', mimeType: 'Application/VND.MS-PowerPoint; charset=binary', category: 'DOCUMENT' }) },
    ])
    for (const id of [84, 88]) {
      const row = await screen.findByTestId(`drive-row-file-${id}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
      expect(row.querySelector('svg.lucide-presentation')).not.toBeNull()
    }
  })
})

describe('묶음·딥링크', () => {
  // 넘긴 뒤 늦게 도착한 이전 파일 응답이 현재 파일 자리에 그려지지 않는다.
  test('늦게 온 이전 파일 응답이 현재 파일 자리에 그려지지 않는다', async () => {
    const files = [textFile(80, 'a.txt'), textFile(81, 'b.txt'), textFile(82, 'c.txt')]
    const { user } = renderPreview(
      [{ file: files[0], body: 'A' }, { file: files[1] }, { file: files[2], body: 'C' }],
      {
        handlers: [
          http.get(`${API}/files/81/content`, async () => {
            await delay(300)
            return new HttpResponse('B', { headers: { 'Content-Type': 'text/plain' } })
          }),
        ],
      },
    )
    const body = await openPreview(user, 'a.txt')
    await waitFor(() => expect(body).toHaveTextContent('A'))
    await user.click(screen.getByRole('button', { name: '다음 파일' }))
    await user.click(await screen.findByRole('button', { name: '다음 파일' }))
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent('C'))
    // 지연 응답(300ms)이 도착할 시간을 실제로 흘려보내야 「그려지지 않음」을 볼 수 있다.
    await act(() => delay(400))
    expect(screen.getByTestId('preview-body')).not.toHaveTextContent('B')
  })

  // ‹ › 버튼과 ←/→ 로 넘기고, 끝에 닿으면 사라진 버튼 대신 반대쪽 버튼으로 포커스가 옮겨진다(양 끝 모두).
  test('‹ › 와 ←/→ 로 넘기고 끝에선 버튼이 없으며 포커스는 반대쪽 버튼으로 간다', async () => {
    const files = [textFile(80, 'a.txt'), textFile(81, 'b.txt'), textFile(82, 'c.txt')]
    const { user, location } = renderPreview([
      { file: files[0], body: 'A' },
      { file: files[1], body: 'B' },
      { file: files[2], body: 'C' },
    ])
    await openPreview(user, 'a.txt')
    await waitFor(() => expect(screen.getByTestId('preview-meta')).toHaveTextContent('1 / 3'))
    expect(screen.queryByRole('button', { name: '이전 파일' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다음 파일' }))
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent('B'))
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent('C'))
    // 끝에서 사라진 다음 버튼 대신 포커스는 이전 버튼으로.
    await waitFor(() => expect(screen.queryByRole('button', { name: '다음 파일' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: '이전 파일' })).toHaveFocus())
    expect(screen.getByTestId('viewer-live')).toHaveTextContent('c.txt, 3개 중 3번째')
    expect(location()).toContain('preview=82')
    // 반대쪽 끝 — ‹ 로 한 칸, ← 로 맨 앞까지 가면 이전 버튼이 사라지고 포커스는 다음 버튼으로.
    await user.click(screen.getByRole('button', { name: '이전 파일' }))
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent('B'))
    await user.keyboard('{ArrowLeft}')
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent('A'))
    await waitFor(() => expect(screen.queryByRole('button', { name: '이전 파일' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: '다음 파일' })).toHaveFocus())
    expect(location()).toContain('preview=80')
  })

  // ⋯ 메뉴가 열린 채 →(키 이벤트는 포털 메뉴에서 뷰어로 React 트리를 따라 올라온다)를 눌러도 파일이 넘어가지 않는다.
  // ⋯ 는 설치된 앱(navigator.standalone)에서만 「브라우저에서 열기」가 남아 메뉴가 열린다(WP-1234).
  test('⋯ 메뉴가 열린 채 → 를 눌러도 파일이 넘어가지 않는다', async () => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true })
    try {
      const { user, location } = renderPreview([
        { file: textFile(80, 'a.txt'), body: 'A' },
        { file: textFile(81, 'b.txt'), body: 'B' },
      ])
      await openPreview(user, 'a.txt')
      await waitFor(() => expect(screen.getByTestId('preview-meta')).toHaveTextContent('1 / 2'))
      await user.click(screen.getByRole('button', { name: '더 보기' }))
      expect(await screen.findByRole('menuitem', { name: '브라우저에서 열기' })).toBeVisible()
      await user.keyboard('{ArrowRight}{ArrowRight}')
      expect(screen.getByTestId('preview-meta')).toHaveTextContent('1 / 2')
      expect(location()).toContain('preview=80')
      expect(screen.getByTestId('preview-body')).toHaveTextContent('A')
      // 양성 대조 — 메뉴를 닫고 뷰어로 돌아오면 같은 키가 파일을 넘긴다.
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
      await user.keyboard('{ArrowRight}')
      await waitFor(() => expect(screen.getByTestId('preview-meta')).toHaveTextContent('2 / 2'))
    } finally {
      delete (navigator as { standalone?: boolean }).standalone
    }
  })

  // 뷰어 접근 이름은 전체 파일명 + 「미리보기」(말줄임 전 이름), Esc 로 닫으면 연 파일 버튼으로 포커스가 돌아온다.
  test('뷰어 접근 이름은 전체 파일명 + 미리보기이고, 닫으면 연 버튼으로 포커스가 돌아온다', async () => {
    const name = '아주-긴-파일명-'.repeat(8) + 'v3.txt'
    const { user } = renderPreview([{ file: textFile(97, name), body: 'X' }])
    await openPreview(user, name)
    expect(screen.getByRole('dialog', { name: `${name} 미리보기` })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('attachment-viewer')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name })).toHaveFocus())
  })

  // 목록에 없는 파일 딥링크(?preview=999)는 찾을 수 없음 안내.
  test('딥링크로 목록에 없는 파일을 열면 찾을 수 없음 안내', async () => {
    renderPreview([{ file: textFile(80, 'a.txt'), body: 'A' }], { search: '?preview=999' })
    expect(await screen.findByTestId('preview-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  })

  // 열린 파일이 재조회(다른 사람의 삭제 등)로 목록에서 빠져도 뷰어는 그 파일을 1건 묶음으로 유지한다(순번·‹ › 없음, 없음 안내 아님).
  test('열린 파일이 재조회로 목록에서 빠지면 1건 묶음으로 유지한다', async () => {
    const files = [textFile(80, 'a.txt'), textFile(81, 'b.txt')]
    let listed = files
    const { user, queryClient } = renderPreview([{ file: files[0], body: 'A' }, { file: files[1], body: 'B' }], {
      handlers: [http.get(`${API}/spaces/${SPACE_ID}/items`, () => HttpResponse.json({ folders: [], files: listed }))],
    })
    await openPreview(user, 'a.txt')
    await waitFor(() => expect(screen.getByTestId('preview-meta')).toHaveTextContent('1 / 2'))
    listed = files.slice(1)
    // 실시간 변경 알림이 하는 일(목록 쿼리 무효화)을 직접 한다 — SSE 전달 자체는 E2E(@platform) 몫.
    await act(() => queryClient.invalidateQueries({ queryKey: ['drive', 'items'] }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'a.txt' })).not.toBeInTheDocument())
    expect(screen.getByTestId('preview-meta')).not.toHaveTextContent('/ 2')
    expect(screen.getByTestId('preview-body')).toHaveTextContent('A')
    expect(screen.queryByRole('button', { name: '다음 파일' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '이전 파일' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
  })

  // 데스크톱(마우스)은 모바일 하단·상단 바 없이 헤더 다운로드·확대 툴바를 쓴다.
  test('데스크톱은 모바일 바 없이 헤더·확대 툴바를 쓴다', async () => {
    const { user } = renderPreview([{ file: createFile({ id: 90, name: 'desk.png', mimeType: 'image/png', category: 'IMAGE' }), body: new Uint8Array([137, 80, 78, 71]) }])
    await openPreview(user, 'desk.png')
    expect(screen.queryByTestId('viewer-action-bar')).not.toBeInTheDocument()
    expect(screen.queryByTestId('viewer-top-bar')).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '확대' })).toBeInTheDocument()
    expect(screen.getByTestId('preview-download')).toBeInTheDocument()
  })
})

describe('요약·참조 패널', () => {
  // Office 문서(미리보기 본문 없이 카드만 보려는 형식).
  const docx = createFile({ id: 1, fileId: 10, name: '문서.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', category: 'WORD', sizeBytes: 1024 })
  // DOCX 는 서버 변환 PDF 로 열린다(WP-1457) — 변환 대상 아님(변환기 꺼짐)으로 응답해 본문은 미지원 화면으로 두고 카드만 본다.
  const noContent = http.get(`${API}/files/1/preview`, () => HttpResponse.json({ status: 'NOT_APPLICABLE' }, { status: 404 }))

  // #526·WP-277: 요약 DONE 은 사이드 패널에 펼친 카드로 보인다.
  // #633: 요약 마크다운 헤딩은 원시 「#」 대신 heading 으로.
  test('요약 DONE 은 패널 카드로 펼쳐 보이고 마크다운 헤딩을 파싱한다', async () => {
    const { user } = renderPreview([{ file: docx, summary: { summary: '# 파일 요약: 문서.docx\n\n이 문서의 핵심 요약입니다.', status: 'DONE' } }], { handlers: [noContent] })
    await openPreview(user, '문서.docx')
    const panel = await screen.findByTestId('viewer-side-panel')
    // 패널은 보이는 제목 「AI 요약」 이름의 complementary 랜드마크다(WP-1774).
    expect(await screen.findByRole('complementary', { name: 'AI 요약' })).toBe(panel)
    const card = await within(panel).findByTestId('drive-summary-card')
    await waitFor(() => expect(card).toHaveTextContent('핵심 요약'))
    expect(within(card).getByRole('heading', { name: '파일 요약: 문서.docx' })).toBeInTheDocument()
    expect(card).not.toHaveTextContent('# 파일 요약')
  })

  // 추출 진행 중이면 패널이 기본 펼침이라 클릭 없이 스켈레톤.
  test('추출 진행 중이면 요약 스켈레톤이 보인다', async () => {
    const { user } = renderPreview([{ file: docx, summary: { summary: null, status: 'EXTRACTING' } }], { handlers: [noContent] })
    await openPreview(user, '문서.docx')
    expect(await screen.findByTestId('drive-summary-loading')).toBeInTheDocument()
  })

  // #735: 요약 불가(SKIPPED)는 클릭 없이 카드가 펼쳐져 서버 사유를 평문 그대로 보인다.
  test('SKIPPED 사유가 클릭 없이 평문으로 보인다', async () => {
    const zip = createFile({ id: 2, name: '압축.zip', mimeType: 'application/zip', category: 'OTHER', sizeBytes: 1024 })
    const { user } = renderPreview([{ file: zip, body: new Uint8Array([80, 75]), summary: { summary: null, status: 'SKIPPED', reason: '이 형식은 텍스트 추출을 지원하지 않습니다.' } }])
    await openPreview(user, '압축.zip')
    expect(await screen.findByTestId('drive-summary-card')).toBeInTheDocument()
    expect(await screen.findByTestId('drive-summary-reason')).toHaveTextContent('이 형식은 텍스트 추출을 지원하지 않습니다.')
  })

  // WP-274: 다운로드는 본문보다 앞(헤더)에 있는 아이콘 버튼(글자 없음·primary 아님)이고, 헤더 보조 줄은 크기다. 누르면 /download 를 받는다.
  test('헤더 다운로드는 본문 앞의 아이콘 버튼이고 크기를 보이며, 누르면 내려받는다', async () => {
    let downloads = 0
    const { user } = renderPreview([{ file: docx, summary: { summary: null, status: 'SKIPPED' } }], {
      handlers: [
        noContent,
        http.get(`${API}/files/1/download`, () => {
          downloads++
          return new HttpResponse('x', { headers: { 'Content-Type': 'application/octet-stream' } })
        }),
      ],
    })
    const body = await openPreview(user, '문서.docx')
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByTestId('preview-meta')).toHaveTextContent('1.0 KB')
    const download = screen.getByTestId('preview-download')
    expect(download).toHaveAccessibleName('다운로드')
    expect(download).toHaveTextContent('')
    expect(download).not.toHaveClass('bg-primary')
    expect(download.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(dialog).getAllByRole('button', { name: '닫기' })).toHaveLength(1)
    await user.click(download)
    await waitFor(() => expect(downloads).toBe(1))
  })

  // 드라이브에서 열면 요약 패널이 기본 펼침이고 참조된 곳(이슈)이 보인다. ✨(AI 요약)로 패널을 접고, 다시 열어도 접힌 상태를 기억한다.
  test('요약 패널은 기본 펼침에 참조된 곳을 보이고, 접은 상태를 다시 열 때도 기억한다', async () => {
    const md = textFile(90, 'doc.md', 'text/markdown', { sizeBytes: 5 })
    const { user } = renderPreview([
      {
        file: md,
        body: '# hi',
        summary: { summary: '요약 본문', status: 'DONE' },
        backlinks: [{ sourceType: 'ISSUE', sourceId: 3, label: 'WP-3 검토', deepLink: '/projects/WP/issues/3' }],
      },
    ])
    await openPreview(user, 'doc.md')
    const panel = await screen.findByTestId('viewer-side-panel')
    await waitFor(() => expect(within(panel).getByTestId('drive-summary-card')).toHaveTextContent('요약 본문'))
    expect(await within(panel).findByTestId('file-backlink-ISSUE-3')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'AI 요약' }))
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('preview-body')).not.toBeInTheDocument())
    await openPreview(user, 'doc.md')
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()
  })

  // AI 가 꺼진 사용자도 참조된 곳은 보이지만 ✨ 버튼·요약 패널은 없다.
  test('AI 가 꺼져 있으면 참조된 곳만 보이고 ✨·패널이 없다', async () => {
    const { user } = renderPreview(
      [{ file: textFile(92, 'noai.md', 'text/markdown'), body: '# hi', backlinks: [{ sourceType: 'ISSUE', sourceId: 3, label: 'WP-3 검토', deepLink: '/projects/WP/issues/3' }] }],
      { auth: { user: { ...testAuthValue.user!, aiAvailable: false } } },
    )
    await openPreview(user, 'noai.md')
    expect(await screen.findByTestId('file-backlink-ISSUE-3')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'AI 요약' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()
  })

  // 요약 응답 전에는 ✨·패널을 띄우지 않고(403 이면 깜빡임), 성공하면 둘 다 보인다.
  test('요약 응답 전에는 ✨·패널이 없고 응답이 성공하면 보인다', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { user } = renderPreview([{ file: textFile(94, 'slow.md', 'text/markdown'), body: '# hi' }], {
      handlers: [
        http.get(`${API}/files/94/summary`, async () => {
          await gate
          return HttpResponse.json({ summary: '늦은 요약', status: 'DONE' })
        }),
      ],
    })
    const body = await openPreview(user, 'slow.md')
    await waitFor(() => expect(body).toHaveTextContent('hi'))
    expect(screen.queryByRole('button', { name: 'AI 요약' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()
    release()
    const panel = await screen.findByTestId('viewer-side-panel')
    await waitFor(() => expect(within(panel).getByTestId('drive-summary-card')).toHaveTextContent('늦은 요약'))
    expect(screen.getByRole('button', { name: 'AI 요약' })).toBeInTheDocument()
  })
})

describe('링크 복사(WP-1234)', () => {
  // 뷰어 헤더 🔗 는 그 파일의 폴더 기준 ?preview 링크를, 폴더 헤더 🔗 는 폴더 링크를 복사한다. ⇧⌘, 대상도 뷰어가 열린 동안만 파일이다.
  test('뷰어 🔗 는 파일 링크, 닫으면 단축키 대상이 폴더로 돌아간다', async () => {
    const { user } = renderPreview([{ file: textFile(91, 'link.txt', 'text/plain', { folderId: null }), body: 'L' }])
    // 폴더 화면 — 헤더 🔗 는 공간 루트 링크.
    await user.click(await screen.findByRole('button', { name: /^링크 복사 / }, { timeout: PAGE_LOAD_TIMEOUT }))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/drive/spaces/${SPACE_ID}`))
    await openPreview(user, 'link.txt')
    const viewer = screen.getByTestId('attachment-viewer')
    await user.click(within(viewer).getByRole('button', { name: /^링크 복사 / }))
    const fileUrl = `${window.location.origin}/drive/spaces/${SPACE_ID}?preview=91`
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(fileUrl))
    expect(await screen.findByText('링크를 복사했어요')).toBeInTheDocument()
    expect(shareTargetStore.get()?.url).toBe(fileUrl)
    // ⋯ 의 예전 「링크 복사」는 🔗 로 옮겼고, 링크를 딸 수 있는 파일의 ⋯ 에는 「채팅·이슈로 보내기…」가 늘 있다(WP-1235).
    await user.click(within(viewer).getByRole('button', { name: '더 보기' }))
    expect(await screen.findByTestId('menu-send-to-chat')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('attachment-viewer')).not.toBeInTheDocument())
    expect(shareTargetStore.get()?.url).toBe(`${window.location.origin}/drive/spaces/${SPACE_ID}`)
  })
})

// WP-1262: HTML 파일의 AI 보안 점검 — 패널 카드, 안내 줄 칩으로 패널 열기.
describe('HTML 보안 점검 패널', () => {
  const scriptHtml = '<!doctype html><html><body><p>hi</p><script>run()</script></body></html>'
  const done = { status: 'DONE', risk: 'CAUTION', headline: '바깥으로 요청해요', evidence: [{ kind: 'EXTERNAL_REQUEST', detail: 'cdn.example' }], checkedAt: '2026-11-01T01:00:00Z', reason: null }

  test('요약과 점검이 같이 있으면 패널 제목은 AI 요약이고 보안 점검 카드가 보인다', async () => {
    const { user } = renderPreview([{ file: textFile(80, 'page.html', 'text/html'), body: scriptHtml, summary: { summary: '요약 본문', status: 'DONE' }, security: done }])
    await openPreview(user, 'page.html')
    const panel = await screen.findByTestId('viewer-side-panel')
    expect(await within(panel).findByTestId('security-check-card')).toHaveTextContent('바깥 요청: cdn.example')
    expect(within(panel).getByRole('heading', { name: 'AI 요약' })).toBeInTheDocument()
  })

  test('머리줄 점검 칩을 누르면 닫혀 있던 패널이 열린다', async () => {
    localStorage.setItem('attachment-viewer:summary-panel', '0')
    const { user } = renderPreview([{ file: textFile(81, 'page.html', 'text/html'), body: scriptHtml, summary: { summary: '요약 본문', status: 'DONE' }, security: done }])
    await openPreview(user, 'page.html')
    expect(screen.queryByTestId('viewer-side-panel')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: '주의 · 위협 1' }))
    expect(await screen.findByTestId('viewer-side-panel')).toBeInTheDocument()
  })
})
