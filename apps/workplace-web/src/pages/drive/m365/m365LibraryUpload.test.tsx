// @vitest-environment jsdom
// 라이브러리 화면에서 올리기(WP-3310) — 고르기·놓기 → 이름 확인 → 확인 창 → 전역 업로드 큐까지를 실제 전송과 MSW 로 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Link, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { DriveUploadPanelHost } from '@/components/drive/upload/DriveUploadPanelHost'
import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { DriveM365LibraryView } from '@/pages/drive/DriveM365LibraryView'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { M365UploadStartBody, SharePointFolderResponse, SharePointItem } from '@/types/m365Drive'

const toasts = vi.hoisted(() => ({ message: vi.fn(), error: vi.fn() }))
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast, toasts) }
})

afterEach(() => {
  vi.restoreAllMocks()
  toasts.message.mockClear()
  toasts.error.mockClear()
  window.localStorage.clear()
})

const item = (over: Partial<SharePointItem> = {}): SharePointItem => ({
  id: 'I1',
  name: '문서.docx',
  folder: false,
  childCount: null,
  size: 2048,
  mimeType: 'application/pdf',
  lastModifiedBy: '김하나',
  lastModifiedAt: '2026-03-05T10:00:00Z',
  webUrl: 'https://sp/i1',
  ...over,
})

const FOLDER = item({ id: 'F1', name: '계약', folder: true, childCount: 3, size: null, mimeType: null })

/** 서버 흉내 — 이름 확인·세션 시작·조각·빈 파일 요청을 기록한다. */
function server(options: { driveId?: string; oneDrive?: boolean; existing?: SharePointItem[]; checkError?: { status: number; code: string; message: string }; hold?: boolean; items?: SharePointItem[] } = {}) {
  const checks: { accountId: number; itemId?: string; names: string[] }[] = []
  const starts: M365UploadStartBody[] = []
  const empties: { accountId: number; itemId?: string; fileName: string; conflict: string }[] = []
  const lists: (string | null)[] = []
  // 세션 시작 요청이 간 드라이브와, 끝까지 올라간 항목(다음 목록 응답에 붙는다).
  const startDriveIds: string[] = []
  const uploaded: SharePointItem[] = []
  // hold 면 이름 확인 응답을 release() 까지 붙잡는다.
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const handlers: RequestHandler[] = [
    http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: true, connected: true, accounts: [] })),
    http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request }) => {
      const itemId = new URL(request.url).searchParams.get('itemId')
      lists.push(itemId)
      const body: SharePointFolderResponse = {
        driveId: options.driveId ?? 'b!t1',
        accountId: 7,
        folder: itemId ? FOLDER : item({ id: 'root', name: '문서', folder: true }),
        path: itemId ? [{ id: 'F1', name: '계약' }] : [],
        items: [...(options.items ?? [FOLDER, item()]), ...uploaded],
        truncated: false,
        oneDrive: options.oneDrive ?? false,
      }
      return HttpResponse.json(body)
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/upload-checks', async ({ request }) => {
      const body = (await request.json()) as (typeof checks)[number]
      checks.push(body)
      if (options.hold) await gate
      const error = options.checkError
      if (error) return HttpResponse.json({ message: error.message, errors: { code: error.code } }, { status: error.status })
      return HttpResponse.json({
        conflicts: (options.existing ?? []).filter((e) => body.names.includes(e.name)).map((e) => ({ name: e.name, item: e })),
      })
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/upload-sessions', async ({ request, params }) => {
      startDriveIds.push(String(params.driveId))
      const body = (await request.json()) as M365UploadStartBody
      starts.push(body)
      return HttpResponse.json({ token: `t${starts.length}`, chunkSize: 10485760, receivedBytes: 0, size: body.size }, { status: 201 })
    }),
    http.put('/api/v1/drive/m365/upload-sessions/current/chunks', ({ request }) => {
      const n = Number(request.headers.get('X-Upload-Token')?.slice(1))
      const done = item({ id: `N${n}`, name: starts[n - 1].fileName })
      uploaded.push(done)
      return HttpResponse.json({ receivedBytes: starts[n - 1].size, item: done })
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/empty-files', async ({ request }) => {
      empties.push((await request.json()) as (typeof empties)[number])
      return HttpResponse.json(item({ size: 0 }), { status: 201 })
    }),
  ]
  return { handlers, checks, starts, startDriveIds, empties, lists, release: () => release() }
}

function renderView(handlers: RequestHandler[], path = '/drive/m365/drives/b!t1?account=7') {
  const view = (
    <>
      <Link to="/drive/m365/drives/b!t1/items/F1">다른 폴더로</Link>
      <Link to="/elsewhere">화면 나가기</Link>
      <DriveM365LibraryView />
    </>
  )
  return renderScreen(
    <DriveUploadProvider>
      <Routes>
        <Route path="/drive/m365/drives/:driveId" element={view} />
        <Route path="/drive/m365/drives/:driveId/items/:itemId" element={view} />
        <Route path="/elsewhere" element={<p>다른 화면</p>} />
      </Routes>
      <DriveUploadPanelHost />
    </DriveUploadProvider>,
    { path, handlers },
  )
}

const file = (name: string, content = 'x') => new File([content], name)
/** 내용 없이 크기만 큰 파일 — 1GB 초과 판정용. */
function hugeFile(name: string) {
  const f = file(name)
  Object.defineProperty(f, 'size', { value: 1024 ** 3 + 1 })
  return f
}

/** 「업로드」 단추 뒤의 파일 입력으로 고른다. */
async function pick(user: ScreenUser, ...files: File[]) {
  await screen.findByTestId('drive-m365-row-I1')
  await user.upload(screen.getByTestId('drive-m365-file-input'), files)
}

/** 확인 창 줄의 처리 방법을 바꾼다. */
async function choose(user: ScreenUser, name: string, option: string) {
  await user.click(screen.getByRole('combobox', { name }))
  await user.click(await screen.findByRole('option', { name: option }))
}

/** 파일·폴더 항목을 놓는다. */
function drop(files: File[], folders = 0) {
  // 브라우저는 폴더도 files 에 0바이트 파일로 넣고, items 와 순서가 같다.
  const dropped = [...Array.from({ length: folders }, (_, i) => new File([], `폴더${i}`)), ...files]
  const items = dropped.map((_, i) => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: i < folders }) }))
  fireEvent.drop(screen.getByTestId('drive-m365-dropzone'), { dataTransfer: { files: dropped, items, types: ['Files'] } })
}

const panel = () => screen.findByTestId('drive-upload-panel')

describe('겹치지 않는 파일', () => {
  test('3개를 고르면 창 없이 지금 계정·폴더에 FAIL 로 모두 올리고 목록을 다시 읽는다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await pick(user, file('a.txt'), file('b.txt'), file('c.txt'))
    expect(await within(await panel()).findByText('3개 업로드 완료')).toBeInTheDocument()
    expect(api.checks).toEqual([{ accountId: 7, names: ['a.txt', 'b.txt', 'c.txt'] }])
    expect(api.starts).toEqual(['a.txt', 'b.txt', 'c.txt'].map((fileName) => ({ accountId: 7, fileName, size: 1, conflict: 'FAIL' })))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(api.lists.length).toBe(2))
  })

  test('OneDrive 폴더에 올리면 그 driveId 로 세션을 시작하고, 끝난 뒤 목록에 그 파일이 보인다', async () => {
    const api = server({ driveId: 'b!od', oneDrive: true })
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!od?account=7')
    await pick(user, file('a.txt'))
    expect(screen.getByRole('table', { name: 'OneDrive 파일' })).toBeInTheDocument()
    expect(await screen.findByTestId('drive-m365-row-N1')).toHaveTextContent('a.txt')
    expect(api.startDriveIds).toEqual(['b!od'])
  })

  test('하위 폴더에서는 itemId 를 함께 보낸다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1')
    await pick(user, file('a.txt'))
    await waitFor(() => expect(api.starts).toHaveLength(1))
    expect(api.checks[0]).toEqual({ accountId: 7, itemId: 'F1', names: ['a.txt'] })
    expect(api.starts[0]).toMatchObject({ accountId: 7, itemId: 'F1', conflict: 'FAIL' })
  })

  test('0바이트 파일은 빈 파일 만들기로 올라간다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await pick(user, file('빈.txt', ''))
    await waitFor(() => expect(api.empties).toEqual([{ accountId: 7, fileName: '빈.txt', conflict: 'FAIL' }]))
  })

  test('1GB 넘는 파일은 이름 확인·전송 없이 실패 행이 되고 나머지는 올라간다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await pick(user, hugeFile('huge.bin'), file('a.txt'))
    expect(await within(await panel()).findByText(/1 GB를 넘어 올릴 수 없습니다/)).toBeInTheDocument()
    expect(api.checks).toEqual([{ accountId: 7, names: ['a.txt'] }])
    expect(api.starts.map((s) => s.fileName)).toEqual(['a.txt'])
  })

  test('모두 1GB 를 넘으면 이름 확인 요청도 보내지 않는다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await pick(user, hugeFile('huge.bin'))
    expect(await within(await panel()).findByText(/넘어 올릴 수 없습니다/)).toBeInTheDocument()
    expect(api.checks).toEqual([])
    expect(api.starts).toEqual([])
  })
})

describe('확인 창', () => {
  const existing = [
    item({ id: 'E1', name: '계획.pptx', lastModifiedBy: '김서연', size: 4096 }),
    item({ id: 'E2', name: '예산.xlsx', lastModifiedBy: '박준호' }),
  ]
  const five = () => ['계획.pptx', '새1.txt', '예산.xlsx', '새2.txt', '새3.txt'].map((n) => file(n))

  test('겹치는 2개만 보이고 누르기 전에는 하나도 올리지 않으며, 취소하면 그대로다', async () => {
    const api = server({ existing })
    const { user } = renderView(api.handlers)
    await pick(user, ...five())
    const dialog = await screen.findByRole('dialog', { name: '같은 이름의 파일 2개' })
    expect(dialog).toHaveAccessibleDescription('이 폴더에 이미 있는 파일의 처리 방법')
    const rows = within(dialog).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('계획.pptx')
    expect(rows[0]).toHaveTextContent('기존: 김서연 · 2026-03-05 · 4.0 KB')
    expect(within(dialog).getByRole('combobox', { name: '모두 적용' })).toHaveTextContent('선택')
    expect(within(dialog).getByRole('combobox', { name: '계획.pptx 처리 방법' })).toHaveTextContent('둘 다 보관')
    expect(within(dialog).getByRole('button', { name: '파일 5개 업로드' })).toBeEnabled()
    expect(api.starts).toEqual([])

    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.starts).toEqual([])
    expect(screen.queryByTestId('drive-upload-panel')).not.toBeInTheDocument()
    // 키보드 사용자가 제자리(업로드 단추)로 돌아온다.
    await waitFor(() => expect(screen.getByTestId('drive-m365-upload')).toHaveFocus())
  })

  test('Esc 로 닫아도 올리지 않고, 다시 고르면 다시 확인한다', async () => {
    const api = server({ existing })
    const { user } = renderView(api.handlers)
    await pick(user, ...five())
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.starts).toEqual([])
    await pick(user, file('계획.pptx'))
    expect(await screen.findByRole('dialog', { name: '같은 이름의 파일 1개' })).toBeInTheDocument()
    expect(api.checks).toHaveLength(2)
  })

  test('덮어쓰기는 REPLACE, 둘 다 보관은 RENAME, 건너뛰기는 빼고 올린다', async () => {
    const api = server({ existing })
    const { user } = renderView(api.handlers)
    await pick(user, ...five())
    await screen.findByRole('dialog')
    await choose(user, '계획.pptx 처리 방법', '덮어쓰기')
    await choose(user, '예산.xlsx 처리 방법', '건너뛰기')
    await user.click(screen.getByRole('button', { name: '파일 4개 업로드' }))
    expect(await within(await panel()).findByText('4개 업로드 완료')).toBeInTheDocument()
    expect(api.starts.map((s) => [s.fileName, s.conflict, s.accountId])).toEqual([
      ['계획.pptx', 'REPLACE', 7],
      ['새1.txt', 'FAIL', 7],
      ['새2.txt', 'FAIL', 7],
      ['새3.txt', 'FAIL', 7],
    ])
  })

  test('처음 값 그대로면 겹친 파일은 RENAME 이다', async () => {
    const api = server({ existing })
    const { user } = renderView(api.handlers)
    await pick(user, file('예산.xlsx'))
    await user.click(await screen.findByRole('button', { name: '파일 1개 업로드' }))
    await waitFor(() => expect(api.starts).toEqual([{ accountId: 7, fileName: '예산.xlsx', size: 1, conflict: 'RENAME' }]))
  })

  test('모두 적용은 모든 줄에 넣고 그 뒤 줄마다 바꿀 수 있다 — 전부 건너뛰면 단추가 꺼진다', async () => {
    const api = server({ existing })
    const { user } = renderView(api.handlers)
    await pick(user, file('계획.pptx'), file('예산.xlsx'))
    await screen.findByRole('dialog')
    await choose(user, '모두 적용', '건너뛰기')
    expect(screen.getByRole('combobox', { name: '계획.pptx 처리 방법' })).toHaveTextContent('건너뛰기')
    expect(screen.getByRole('combobox', { name: '예산.xlsx 처리 방법' })).toHaveTextContent('건너뛰기')
    expect(screen.getByRole('button', { name: '파일 0개 업로드' })).toBeDisabled()
    await choose(user, '예산.xlsx 처리 방법', '덮어쓰기')
    // 줄을 따로 바꾸면 「모두 적용」 값은 더는 사실이 아니라 「선택」으로 돌아간다.
    expect(screen.getByRole('combobox', { name: '모두 적용' })).toHaveTextContent('선택')
    await user.click(screen.getByRole('button', { name: '파일 1개 업로드' }))
    await waitFor(() => expect(api.starts.map((s) => [s.fileName, s.conflict])).toEqual([['예산.xlsx', 'REPLACE']]))
  })

  test('같은 이름의 폴더에는 덮어쓰기가 없고, 모두 덮어쓰기는 그 줄만 둘 다 보관이다', async () => {
    const api = server({ existing: [...existing, item({ id: 'D1', name: '자료', folder: true, childCount: 2, size: null })] })
    const { user } = renderView(api.handlers)
    await pick(user, file('자료'), file('계획.pptx'))
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('combobox', { name: '자료 처리 방법' }))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['둘 다 보관', '건너뛰기'])
    await user.keyboard('{Escape}')
    await choose(user, '모두 적용', '덮어쓰기')
    expect(screen.getByRole('combobox', { name: '자료 처리 방법' })).toHaveTextContent('둘 다 보관')
    await user.click(screen.getByRole('button', { name: '파일 2개 업로드' }))
    await waitFor(() => expect(api.starts.map((s) => [s.fileName, s.conflict])).toEqual([['자료', 'RENAME'], ['계획.pptx', 'REPLACE']]))
  })
})

describe('이름 확인 실패', () => {
  const consent = { status: 409, code: 'SHAREPOINT_WRITE_CONSENT_REQUIRED', message: '쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다' }

  test('쓰기 동의가 없으면 올리지 않고 목록 위에 안내 — 「권한 요청」은 쓰기 범위를 요청하고 연결되면 안내가 사라진다', async () => {
    const api = server({ checkError: consent })
    const popup = { location: { href: '' }, closed: false, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const queries: string[] = []
    const start = http.get('/api/v1/mail/oauth/m365/start', ({ request }) => {
      queries.push(new URL(request.url).search)
      return HttpResponse.json({ authorizeUrl: 'https://login.microsoftonline.com/auth' })
    })
    const { user } = renderView([...api.handlers, start])
    await pick(user, file('a.txt'))
    const notice = await screen.findByTestId('drive-m365-write-consent')
    expect(notice).toHaveTextContent(consent.message)
    // 목록은 그대로 보인다.
    expect(screen.getByTestId('drive-m365-row-I1')).toBeInTheDocument()
    expect(api.starts).toEqual([])
    expect(screen.queryByTestId('drive-upload-panel')).not.toBeInTheDocument()

    await user.click(within(notice).getByRole('button', { name: '권한 요청' }))
    await waitFor(() => expect(queries).toEqual(['?sharepointWrite=true']))
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'm365-oauth', ok: true }, origin: window.location.origin }))
    })
    await waitFor(() => expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument())
  })

  test('권한 요청을 누른 뒤 다른 폴더로 옮겨도 연결에 성공하면 안내가 사라진다', async () => {
    const api = server({ checkError: consent })
    const popup = { location: { href: '' }, closed: false, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const start = http.get('/api/v1/mail/oauth/m365/start', () => HttpResponse.json({ authorizeUrl: 'https://login.microsoftonline.com/auth' }))
    const { user } = renderView([...api.handlers, start])
    await pick(user, file('a.txt'))
    await user.click(within(await screen.findByTestId('drive-m365-write-consent')).getByRole('button', { name: '권한 요청' }))
    await waitFor(() => expect(popup.location.href).not.toBe(''))
    // 팝업이 열려 있는 동안 폴더를 옮긴다 — 새 목록을 읽는 사이 안내가 잠깐 내려간다.
    await user.click(screen.getByRole('link', { name: '다른 폴더로' }))
    await waitFor(() => expect(api.lists).toContain('F1'))
    // 다시 뜬 안내는 여전히 연결 중이다.
    const notice = await screen.findByTestId('drive-m365-write-consent')
    await screen.findByTestId('drive-m365-row-I1')
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'm365-oauth', ok: true }, origin: window.location.origin }))
    })
    await waitFor(() => expect(notice).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument())
  })

  test('폴더에 올릴 권한이 없으면 확인을 건너뛰고 파일마다 실패 행(다시 시도 없음)', async () => {
    const api = server({ checkError: { status: 403, code: 'SHAREPOINT_UPLOAD_FORBIDDEN', message: '이 폴더에 올릴 권한이 없습니다' } })
    const forbidden = http.post('/api/v1/drive/m365/drives/:driveId/upload-sessions', async ({ request }) => {
      api.starts.push((await request.json()) as M365UploadStartBody)
      return HttpResponse.json({ message: '이 폴더에 올릴 권한이 없습니다', errors: { code: 'SHAREPOINT_UPLOAD_FORBIDDEN' } }, { status: 403 })
    })
    const { user } = renderView([forbidden, ...api.handlers])
    await pick(user, file('a.txt'), file('b.txt'))
    const box = await panel()
    await waitFor(() => expect(within(box).getAllByText('이 폴더에 올릴 권한이 없습니다')).toHaveLength(2))
    expect(within(box).queryByTestId('drive-upload-retry')).not.toBeInTheDocument()
    expect(api.starts.map((s) => s.conflict)).toEqual(['FAIL', 'FAIL'])
  })

  test('그 밖의 실패는 토스트로 이유를 알리고 올리지 않는다', async () => {
    const api = server({ checkError: { status: 502, code: 'OTHER', message: 'SharePoint 에 연결하지 못했습니다' } })
    const { user } = renderView(api.handlers)
    await pick(user, file('a.txt'))
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('SharePoint 에 연결하지 못했습니다'))
    expect(api.starts).toEqual([])
    expect(screen.getByTestId('drive-m365-upload')).toHaveTextContent('업로드')
    expect(screen.getByTestId('drive-m365-upload')).toBeEnabled()
  })
})

describe('확인 중·올리는 중', () => {
  test('확인 중에는 단추가 「확인 중…」으로 꺼지고, 연달아 고르거나 놓아도 한 번만 확인한다', async () => {
    const api = server({ hold: true })
    const { user } = renderView(api.handlers)
    await pick(user, file('a.txt'))
    const button = screen.getByTestId('drive-m365-upload')
    await waitFor(() => expect(button).toHaveTextContent('확인 중…'))
    expect(button).toBeDisabled()
    await pick(user, file('b.txt'))
    drop([file('c.txt')])
    expect(toasts.message).toHaveBeenCalledWith('올리는 중인 파일이 끝난 뒤 다시 놓아 주세요.', { id: 'drive-upload-busy' })
    api.release()
    await waitFor(() => expect(api.starts.map((s) => s.fileName)).toEqual(['a.txt']))
    expect(api.checks).toHaveLength(1)
  })

  test('확인 중 폴더를 옮겨도 고른 순간의 폴더로 올린다', async () => {
    const api = server({ hold: true })
    const { user } = renderView(api.handlers)
    await pick(user, file('a.txt'))
    await waitFor(() => expect(api.checks).toHaveLength(1))
    await user.click(screen.getByRole('link', { name: '다른 폴더로' }))
    await waitFor(() => expect(api.lists).toContain('F1'))
    api.release()
    await waitFor(() => expect(api.starts).toHaveLength(1))
    expect(api.starts[0]).not.toHaveProperty('itemId')
  })

  test('확인 중 화면을 떠나면 올리지 않는다', async () => {
    const api = server({ hold: true })
    const { user } = renderView(api.handlers)
    await pick(user, file('a.txt'))
    await waitFor(() => expect(api.checks).toHaveLength(1))
    await user.click(screen.getByRole('link', { name: '화면 나가기' }))
    api.release()
    // 응답이 돌아올 틈을 준 뒤에도 아무것도 시작되지 않는다.
    await act(() => new Promise((r) => setTimeout(r, 100)))
    expect(api.starts).toEqual([])
    expect(screen.queryByTestId('drive-upload-panel')).not.toBeInTheDocument()
  })

  test('올리는 중에는 「업로드 중…」으로 꺼지고 놓으면 드라이브와 같은 안내', async () => {
    const api = server()
    const hang = http.put('/api/v1/drive/m365/upload-sessions/current/chunks', () => new Promise<never>(() => {}))
    const { user } = renderView([hang, http.delete('/api/v1/drive/m365/upload-sessions/current', () => new HttpResponse(null, { status: 204 })), ...api.handlers])
    await pick(user, file('a.txt'))
    const button = screen.getByTestId('drive-m365-upload')
    await waitFor(() => expect(button).toHaveTextContent('업로드 중…'))
    expect(button).toBeDisabled()
    drop([file('b.txt')])
    expect(toasts.message).toHaveBeenCalledWith('올리는 중인 파일이 끝난 뒤 다시 놓아 주세요.', { id: 'drive-upload-busy' })
    expect(api.checks).toHaveLength(1)
    await user.click(screen.getByTestId('drive-upload-panel-cancel'))
  })
})

describe('끌어다 놓기', () => {
  test('놓은 파일이 차례로 올라간다 — 끄는 동안 테두리를 보인다', async () => {
    const api = server()
    renderView(api.handlers)
    await screen.findByTestId('drive-m365-row-I1')
    const zone = screen.getByTestId('drive-m365-dropzone')
    fireEvent.dragOver(zone, { dataTransfer: { types: ['Files'] } })
    expect(zone.style.outline).not.toBe('')
    drop([file('a.txt'), file('b.txt')])
    expect(zone.style.outline).toBe('')
    await waitFor(() => expect(api.starts.map((s) => s.fileName)).toEqual(['a.txt', 'b.txt']))
  })

  test('폴더를 놓으면 안내하고 함께 놓은 파일은 올린다', async () => {
    const api = server()
    renderView(api.handlers)
    await screen.findByTestId('drive-m365-row-I1')
    drop([file('a.txt')], 1)
    expect(toasts.message).toHaveBeenCalledWith('폴더는 올릴 수 없습니다')
    await waitFor(() => expect(api.starts.map((s) => s.fileName)).toEqual(['a.txt']))
  })

  test('빈 폴더에서도 단추와 놓기가 된다', async () => {
    const api = server({ items: [] })
    renderView(api.handlers)
    expect(await screen.findByTestId('drive-m365-empty')).toBeInTheDocument()
    expect(screen.getByTestId('drive-m365-upload')).toBeEnabled()
    drop([file('a.txt')])
    await waitFor(() => expect(api.starts).toHaveLength(1))
  })
})
