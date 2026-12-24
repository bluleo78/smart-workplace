// @vitest-environment jsdom
// 라이브러리 화면의 새 폴더·이름 변경·삭제(WP-3356) — 요청 본문, 창의 열림·닫힘, 실패 안내, 늦게 온 결과를 MSW 로 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Link, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { DriveM365LibraryView } from '@/pages/drive/DriveM365LibraryView'
import { gate } from '@/test/loadErrorRetry'
import { server as mswServer } from '@/test/msw/server'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { SharePointFolderResponse, SharePointItem } from '@/types/m365Drive'

const toasts = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast, toasts) }
})

afterEach(() => {
  vi.restoreAllMocks()
  toasts.error.mockClear()
})

const item = (over: Partial<SharePointItem> = {}): SharePointItem => ({
  id: 'I1',
  name: '문서.docx',
  folder: false,
  childCount: null,
  size: 2048,
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  lastModifiedBy: '김하나',
  lastModifiedAt: '2026-03-05T10:00:00Z',
  webUrl: 'https://sp/i1',
  ...over,
})
const folder = (id: string, name: string) => item({ id, name, folder: true, childCount: 0, size: null, mimeType: null })

type ApiError = { status: number; code: string; message: string }
const errorResponse = (e: ApiError) => HttpResponse.json({ message: e.message, errors: { code: e.code } }, { status: e.status })

/**
 * 서버 흉내 — 항목 배열을 실제로 바꿔 다음 목록 응답에 반영하고, 정리 요청을 기록한다.
 * error 면 정리 요청이 모두 실패하고, hold 면 첫 정리 요청 하나만 문이 열릴 때까지 기다린다.
 */
function server(options: { oneDrive?: boolean; error?: ApiError; hold?: ReturnType<typeof gate>; empty?: boolean; uploadCheckError?: ApiError; uploadHold?: ReturnType<typeof gate> } = {}) {
  const folders: Record<string, SharePointItem[]> = {
    root: options.empty ? [] : [folder('F1', '계약'), folder('V1', 'v1.2'), item()],
    F1: [item({ id: 'C1', name: '견적.pdf', mimeType: 'application/pdf' })],
  }
  const creates: { accountId: number; itemId?: string; name: string }[] = []
  const renames: { itemId: string; body: { accountId: number; name: string } }[] = []
  const deletes: { itemId: string; search: string }[] = []
  const lists: (string | null)[] = []
  let held = false
  const holdFirst = async () => {
    if (!options.hold || held) return
    held = true
    await options.hold.promise
  }
  const handlers: RequestHandler[] = [
    http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: true, connected: true, accounts: [] })),
    http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request, params }) => {
      const oneDrive = params.driveId === 'b!od' || (options.oneDrive ?? false)
      const itemId = new URL(request.url).searchParams.get('itemId')
      lists.push(itemId)
      const body: SharePointFolderResponse = {
        driveId: String(params.driveId),
        accountId: params.driveId === 'b!od' ? 8 : 7,
        folder: itemId ? folder(itemId, '계약') : folder('root', '문서'),
        path: itemId ? [{ id: itemId, name: '계약' }] : [],
        items: [...(folders[itemId ?? 'root'] ?? [])],
        truncated: false,
        oneDrive,
      }
      return HttpResponse.json(body)
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/folders', async ({ request }) => {
      const body = (await request.json()) as (typeof creates)[number]
      creates.push(body)
      await holdFirst()
      if (options.error) return errorResponse(options.error)
      const made = folder(`N${creates.length}`, body.name)
      ;(folders[body.itemId ?? 'root'] ??= []).push(made)
      return HttpResponse.json(made, { status: 201 })
    }),
    http.patch('/api/v1/drive/m365/drives/:driveId/items/:itemId', async ({ request, params }) => {
      const itemId = String(params.itemId)
      const body = (await request.json()) as { accountId: number; name: string }
      renames.push({ itemId, body })
      await holdFirst()
      if (options.error) return errorResponse(options.error)
      for (const key of Object.keys(folders)) folders[key] = folders[key].map((it) => (it.id === itemId ? { ...it, name: body.name } : it))
      return HttpResponse.json(item({ id: itemId, name: body.name }))
    }),
    http.delete('/api/v1/drive/m365/drives/:driveId/items/:itemId', async ({ request, params }) => {
      const itemId = String(params.itemId)
      deletes.push({ itemId, search: new URL(request.url).search })
      await holdFirst()
      if (options.error) return errorResponse(options.error)
      for (const key of Object.keys(folders)) folders[key] = folders[key].filter((it) => it.id !== itemId)
      return new HttpResponse(null, { status: 204 })
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/upload-checks', async () => {
      // 붙잡을 때는 같은 이름이 있다고 답해 전송 없이 확인 창에서 멈춘다.
      if (options.uploadHold) {
        await options.uploadHold.promise
        return HttpResponse.json({ conflicts: [{ name: 'a.txt', item: item({ id: 'E1', name: 'a.txt' }) }] })
      }
      return options.uploadCheckError ? errorResponse(options.uploadCheckError) : HttpResponse.json({ conflicts: [] })
    }),
  ]
  return { handlers, creates, renames, deletes, lists }
}

function renderView(handlers: RequestHandler[], path = '/drive/m365/drives/b!t1?account=7') {
  const view = (
    <>
      <Link to="/drive/m365/drives/b!od?account=7">OneDrive 로</Link>
      <DriveM365LibraryView />
    </>
  )
  return renderScreen(
    <DriveUploadProvider>
      <Routes>
        <Route path="/drive/m365/drives/:driveId" element={view} />
        <Route path="/drive/m365/drives/:driveId/items/:itemId" element={view} />
      </Routes>
    </DriveUploadProvider>,
    { path, handlers },
  )
}

const row = (id: string) => screen.findByTestId(`drive-m365-row-${id}`)

/** 붙잡은 응답을 내보내고 화면이 처리할 때까지 기다린다. */
const releaseAndSettle = async (hold: ReturnType<typeof gate>) => {
  const answered = vi.fn()
  mswServer.events.on('response:mocked', answered)
  hold.release()
  await waitFor(() => expect(answered).toHaveBeenCalled())
  await act(() => new Promise((r) => setTimeout(r, 50)))
  mswServer.events.removeListener('response:mocked', answered)
}

/** 행 ⋯ 메뉴를 열고 항목을 누른다. */
async function choose(user: ScreenUser, id: string, key: 'rename' | 'delete') {
  await row(id)
  await user.click(screen.getByTestId(`drive-m365-menu-${id}`))
  await user.click(await screen.findByTestId(`drive-m365-action-${key}`))
}

/** 「새 폴더」를 열고 이름을 채워 만든다. */
async function createFolder(user: ScreenUser, name: string) {
  await user.click(await screen.findByTestId('drive-m365-new-folder'))
  await user.click(await screen.findByTestId('folder-name-input'))
  await user.paste(name)
  await user.click(screen.getByTestId('folder-name-confirm'))
}

/** 이름 변경 창의 이름을 바꿔 확인한다. */
async function renameTo(user: ScreenUser, name: string) {
  const input = await screen.findByTestId('rename-dialog-input')
  await user.clear(input)
  await user.paste(name)
  await user.click(screen.getByTestId('rename-dialog-confirm'))
}

const noDialog = () =>
  waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

describe('새 폴더', () => {
  test('하위 폴더에서는 itemId 와 앞뒤 공백을 뗀 이름을 보내고, 창이 닫히며 새로고침 없이 행이 보인다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1?account=7')
    await createFolder(user, '  새 자료  ')
    expect(await row('N1')).toHaveTextContent('새 자료')
    expect(api.creates).toEqual([{ accountId: 7, itemId: 'F1', name: '새 자료' }])
    await noDialog()
  })

  test('루트에서는 itemId 가 없고, 빈 폴더에서도 「새 폴더」가 보인다', async () => {
    const api = server({ empty: true })
    const { user } = renderView(api.handlers)
    await screen.findByTestId('drive-m365-empty')
    await createFolder(user, '새 자료')
    expect(await row('N1')).toHaveTextContent('새 자료')
    expect(api.creates).toEqual([{ accountId: 7, name: '새 자료' }])
  })
})

describe('새 폴더 창을 닫은 뒤 초점', () => {
  test('「새 폴더」 단추로 돌아온다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await user.click(await screen.findByTestId('drive-m365-new-folder'))
    await user.click(await screen.findByTestId('folder-name-cancel'))
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-new-folder')).toHaveFocus())
  })

  test('단추가 초점을 받지 못하면(휴대폰의 닫힌 ⋯ 메뉴 안) 목록 영역으로', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    const button = await screen.findByTestId('drive-m365-new-folder')
    await user.click(button)
    await screen.findByTestId('folder-name-input')
    // jsdom 은 display:none 을 모른다 — 숨은 요소처럼 focus() 가 아무 일도 하지 않게 한다.
    vi.spyOn(button, 'focus').mockImplementation(() => {})
    await user.click(screen.getByTestId('folder-name-cancel'))
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus())
  })
})

describe('이름 변경', () => {
  test('파일은 확장자 앞까지 선택하고, 성공하면 행 이름이 바뀐다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'rename')
    const dialog = await screen.findByRole('dialog', { name: '파일 이름 변경' })
    const input = within(dialog).getByTestId<HTMLInputElement>('rename-dialog-input')
    await waitFor(() => expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]))
    expect(input).toHaveAttribute('maxlength', '255')
    await renameTo(user, '새이름.docx')
    await waitFor(() => expect(screen.getByTestId('drive-m365-row-I1')).toHaveTextContent('새이름.docx'))
    expect(api.renames).toEqual([{ itemId: 'I1', body: { accountId: 7, name: '새이름.docx' } }])
    await noDialog()
  })

  test('점이 든 폴더 이름은 전체가 선택되고 제목은 「폴더 이름 변경」', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await choose(user, 'V1', 'rename')
    const dialog = await screen.findByRole('dialog', { name: '폴더 이름 변경' })
    const input = within(dialog).getByTestId<HTMLInputElement>('rename-dialog-input')
    await waitFor(() => expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]))
  })

  test('같은 이름이면 요청 없이 닫힌다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'rename')
    await user.click(await screen.findByTestId('rename-dialog-confirm'))
    await noDialog()
    expect(api.renames).toEqual([])
  })
})

describe('삭제', () => {
  test.each([
    ['I1', false, '"문서.docx" 파일을 Microsoft 휴지통으로 보낼까요? 되살리기는 SharePoint 에서 합니다'],
    ['I1', true, '"문서.docx" 파일을 Microsoft 휴지통으로 보낼까요? 되살리기는 OneDrive 에서 합니다'],
    ['F1', false, '"계약" 폴더를 Microsoft 휴지통으로 보낼까요? 되살리기는 SharePoint 에서 합니다'],
  ])('확인 문구(%s, OneDrive=%s)', async (id, oneDrive, text) => {
    const api = server({ oneDrive })
    const { user } = renderView(api.handlers)
    await choose(user, id, 'delete')
    expect(await screen.findByTestId('drive-m365-delete-dialog')).toHaveTextContent(text)
  })

  test('확인하면 DELETE 한 번, 처리 중 단추는 꺼지고 행이 사라진 뒤 초점은 목록 영역', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    const confirm = await screen.findByTestId('drive-m365-delete-confirm')
    await user.click(confirm)
    await waitFor(() => expect(confirm).toBeDisabled())
    hold.release()
    await waitFor(() => expect(screen.queryByTestId('drive-m365-row-I1')).not.toBeInTheDocument())
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus())
    expect(api.deletes).toEqual([{ itemId: 'I1', search: '?accountId=7' }])
  })

  test('처리 중에 창을 닫으면 초점은 목록 영역', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    await waitFor(() => expect(api.deletes).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus())
    hold.release()
    await waitFor(() => expect(screen.queryByTestId('drive-m365-row-I1')).not.toBeInTheDocument())
    expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus()
  })

  test('문구의 서비스 이름은 여는 순간의 것이다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    const dialog = await screen.findByTestId('drive-m365-delete-dialog')
    // 모달 뒤의 링크라 포인터 대신 click 이벤트로 옮긴다.
    fireEvent.click(screen.getByText('OneDrive 로'))
    await waitFor(() => expect(screen.getByRole('table', { name: 'OneDrive 파일', hidden: true })).toBeInTheDocument())
    expect(dialog).toHaveTextContent('되살리기는 SharePoint 에서 합니다')
  })

  test('취소하면 요청이 없고 초점은 메뉴 단추로', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    await user.click(within(await screen.findByTestId('drive-m365-delete-dialog')).getByRole('button', { name: '취소' }))
    await noDialog()
    expect(api.deletes).toEqual([])
    await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
  })
})

const KEPT_OPEN: ApiError[] = [
  { status: 409, code: 'SHAREPOINT_NAME_CONFLICT', message: '같은 이름의 파일이나 폴더가 있습니다' },
  { status: 400, code: 'SHAREPOINT_INVALID_NAME', message: 'Microsoft 365 에서 쓸 수 없는 이름입니다' },
  { status: 403, code: 'SHAREPOINT_EDIT_FORBIDDEN', message: '이 폴더를 바꿀 권한이 없습니다' },
  { status: 423, code: 'SHAREPOINT_FILE_LOCKED', message: '다른 사람이 편집 중인 파일입니다' },
]

describe('실패', () => {
  test.each(KEPT_OPEN)('새 폴더 $status — 창이 열린 채 입력 아래 서버 문구', async (error) => {
    const api = server({ error })
    const { user } = renderView(api.handlers)
    await createFolder(user, '새 자료')
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent(error.message)
    expect(screen.getByRole('dialog', { name: '새 폴더' })).toBeInTheDocument()
  })

  test('공백뿐인 이름은 빈 값으로 보내고, 창이 열린 채 서버 문구를 보인다', async () => {
    const api = server({ error: KEPT_OPEN[1] })
    const { user } = renderView(api.handlers)
    await createFolder(user, '   ')
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent(KEPT_OPEN[1].message)
    expect(api.creates).toEqual([{ accountId: 7, name: '' }])
    expect(screen.getByRole('dialog', { name: '새 폴더' })).toBeInTheDocument()
  })

  test.each(KEPT_OPEN)('이름 변경 $status — 창이 열린 채 입력 아래 서버 문구', async (error) => {
    const api = server({ error })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'rename')
    await renameTo(user, '다른.docx')
    expect(await screen.findByTestId('rename-dialog-error')).toHaveTextContent(error.message)
    expect(screen.getByRole('dialog', { name: '파일 이름 변경' })).toBeInTheDocument()
  })

  test.each([KEPT_OPEN[2], KEPT_OPEN[3]])('삭제 $status — 창이 닫히고 토스트에 서버 문구', async (error) => {
    const api = server({ error })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(error.message))
    await noDialog()
    expect(screen.getByTestId('drive-m365-row-I1')).toBeInTheDocument()
  })
})

const UNKNOWN: [string, () => Response][] = [
  ['502', () => HttpResponse.json({ message: 'Graph deleteItem 네트워크 오류: HttpTimeoutException' }, { status: 502 })],
  ['응답 없음', () => HttpResponse.error()],
]

describe('결과를 모르는 실패', () => {
  /** 정리 요청 셋이 모두 이 응답으로 끝난다. */
  const failing = (response: () => Response): RequestHandler[] => [
    http.post('/api/v1/drive/m365/drives/:driveId/folders', response),
    http.patch('/api/v1/drive/m365/drives/:driveId/items/:itemId', response),
    http.delete('/api/v1/drive/m365/drives/:driveId/items/:itemId', response),
  ]

  test.each(UNKNOWN)('삭제 %s — 고정 문구 토스트, 목록을 다시 읽고 내부 문구는 보이지 않는다', async (_, response) => {
    const api = server()
    const { user } = renderView([...failing(response), ...api.handlers])
    await choose(user, 'I1', 'delete')
    await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('삭제하지 못했습니다. 목록을 확인한 뒤 다시 시도하세요'))
    expect(toasts.error).toHaveBeenCalledTimes(1)
    await noDialog()
    await waitFor(() => expect(api.lists).toHaveLength(2))
  })

  test.each(UNKNOWN)('새 폴더 %s — 창 안에 고정 문구, 목록을 다시 읽는다', async (_, response) => {
    const api = server()
    const { user } = renderView([...failing(response), ...api.handlers])
    await createFolder(user, '새 자료')
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent('만들지 못했습니다. 목록을 확인한 뒤 다시 시도하세요')
    expect(screen.queryByText(/Graph/)).not.toBeInTheDocument()
    await waitFor(() => expect(api.lists).toHaveLength(2))
  })

  test.each(UNKNOWN)('이름 변경 %s — 창 안에 고정 문구, 목록을 다시 읽는다', async (_, response) => {
    const api = server()
    const { user } = renderView([...failing(response), ...api.handlers])
    await choose(user, 'I1', 'rename')
    await renameTo(user, '다른.docx')
    expect(await screen.findByTestId('rename-dialog-error')).toHaveTextContent('이름을 변경하지 못했습니다. 목록을 확인한 뒤 다시 시도하세요')
    expect(screen.queryByText(/Graph/)).not.toBeInTheDocument()
    await waitFor(() => expect(api.lists).toHaveLength(2))
  })

  test('삭제 — 행이 사라질 수 있으니 초점은 목록 영역', async () => {
    const api = server()
    const { user } = renderView([...failing(UNKNOWN[0][1]), ...api.handlers])
    await choose(user, 'I1', 'delete')
    await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus())
  })

  test('이름 변경 뒤 처음 이름으로 되돌려도 요청을 보낸다 — 이미 바뀌었을 수 있다', async () => {
    const api = server()
    let first = true
    // 첫 요청만 결과를 모르게 끝내고, 다음부터는 서버 흉내로 넘긴다.
    const lost = http.patch('/api/v1/drive/m365/drives/:driveId/items/:itemId', () => {
      if (!first) return undefined
      first = false
      return UNKNOWN[0][1]()
    })
    const { user } = renderView([lost, ...api.handlers])
    await choose(user, 'I1', 'rename')
    await renameTo(user, '다른.docx')
    await waitFor(() => expect(screen.getByTestId('rename-dialog-error')).toHaveTextContent('목록을 확인한 뒤'))
    await renameTo(user, '문서.docx')
    await waitFor(() => expect(api.renames).toEqual([{ itemId: 'I1', body: { accountId: 7, name: '문서.docx' } }]))
    await noDialog()
  })

  test('코드가 있는 502 는 서버 문구 그대로, 목록을 다시 읽지 않는다', async () => {
    const error = { status: 502, code: 'MAIL_CREDENTIAL_UNREADABLE', message: '저장된 계정 정보를 읽지 못했습니다' }
    const api = server({ error })
    const { user } = renderView(api.handlers)
    await createFolder(user, '새 자료')
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent(error.message)
    expect(api.lists).toHaveLength(1)
  })
})

/** 정리 셋을 끝까지 실행한다 — 404·동의 없음처럼 셋의 처리가 같은 실패에 쓴다. */
const OPERATIONS: [string, (user: ScreenUser) => Promise<void>][] = [
  ['새 폴더', (user) => createFolder(user, '새 자료')],
  [
    '이름 변경',
    async (user) => {
      await choose(user, 'I1', 'rename')
      await renameTo(user, '다른.docx')
    },
  ],
  [
    '삭제',
    async (user) => {
      await choose(user, 'I1', 'delete')
      await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    },
  ],
]

describe('없어진 대상(404)', () => {
  test.each(OPERATIONS)('%s — 창이 닫히고 토스트, 목록을 다시 읽는다', async (_, run) => {
    const api = server({ error: { status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '파일을 찾을 수 없습니다' } })
    const { user } = renderView(api.handlers)
    await row('I1')
    await run(user)
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('찾을 수 없습니다'))
    await noDialog()
    await waitFor(() => expect(api.lists).toHaveLength(2))
  })
})

const CONSENT: ApiError = {
  status: 409,
  code: 'SHAREPOINT_WRITE_CONSENT_REQUIRED',
  message: '쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다',
}

describe('이름 변경 404 뒤 초점', () => {
  test('행이 사라지므로 목록 영역으로', async () => {
    const api = server({ error: { status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '파일을 찾을 수 없습니다' } })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'rename')
    await renameTo(user, '다른.docx')
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus())
  })

  test('성공으로 닫히면 지금처럼 메뉴 단추로', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'rename')
    await renameTo(user, '다른.docx')
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
  })
})

describe('동의 안내는 그 계정 것만 지운다', () => {
  /** OneDrive(계정 8)로 옮겨 목록이 열리기를 기다린다. */
  const toOneDrive = async () => {
    fireEvent.click(screen.getByText('OneDrive 로'))
    await screen.findByRole('table', { name: 'OneDrive 파일' })
  }

  test.each([
    ['성공', undefined],
    ['동의 없음', CONSENT],
  ])('정리 — 계정 A 의 늦은 「%s」이 계정 B 의 안내를 걷거나 덮지 않는다', async (_, error) => {
    const hold = gate()
    const api = server({ hold, error, uploadCheckError: CONSENT })
    const { user } = renderView(api.handlers)
    await createFolder(user, '느린 폴더')
    await waitFor(() => expect(api.creates).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await toOneDrive()
    await user.upload(screen.getByTestId('drive-m365-file-input'), new File(['x'], 'a.txt'))
    await screen.findByTestId('drive-m365-write-consent')
    await releaseAndSettle(hold)
    expect(screen.getByTestId('drive-m365-write-consent')).toBeInTheDocument()
  })

  test('올리기 — 계정 A 의 늦은 이름 확인 성공이 계정 B 의 안내를 지우지 않는다', async () => {
    const uploadHold = gate()
    const api = server({ uploadHold, error: CONSENT })
    const { user } = renderView(api.handlers)
    await row('I1')
    await user.upload(screen.getByTestId('drive-m365-file-input'), new File(['x'], 'a.txt'))
    await toOneDrive()
    await createFolder(user, '새 자료')
    await screen.findByTestId('drive-m365-write-consent')
    await noDialog()
    uploadHold.release()
    // 확인 창이 뜨면 늦은 응답이 처리된 것이다.
    await screen.findByRole('dialog')
    expect(screen.getByTestId('drive-m365-write-consent')).toBeInTheDocument()
  })
})

describe('쓰기 동의 없음', () => {
  test.each(OPERATIONS)('%s — 창이 닫히고 목록 위에 안내', async (_, run) => {
    const api = server({ error: CONSENT })
    const { user } = renderView(api.handlers)
    await row('I1')
    await run(user)
    expect(await screen.findByTestId('drive-m365-write-consent')).toHaveTextContent(CONSENT.message)
    await noDialog()
    expect(toasts.error).not.toHaveBeenCalled()
  })

  test('정리에서 뜬 안내도 연결에 성공하면 사라진다', async () => {
    const api = server({ error: CONSENT })
    const popup = { location: { href: '' }, closed: false, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const start = http.get('/api/v1/mail/oauth/m365/start', () => HttpResponse.json({ authorizeUrl: 'https://login.microsoftonline.com/auth' }))
    const { user } = renderView([...api.handlers, start])
    await createFolder(user, '새 자료')
    const notice = await screen.findByTestId('drive-m365-write-consent')
    await noDialog()
    await user.click(within(notice).getByRole('button', { name: '권한 요청' }))
    await waitFor(() => expect(popup.location.href).not.toBe(''))
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'm365-oauth', ok: true }, origin: window.location.origin }))
    })
    await waitFor(() => expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument())
  })

  test.each(OPERATIONS)('%s 성공하면 업로드에서 뜬 안내가 사라진다', async (_, run) => {
    const api = server({ uploadCheckError: CONSENT })
    const { user } = renderView(api.handlers)
    await row('I1')
    await user.upload(screen.getByTestId('drive-m365-file-input'), new File(['x'], 'a.txt'))
    await screen.findByTestId('drive-m365-write-consent')
    await run(user)
    await waitFor(() => expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument())
  })

  test('업로드에서 뜬 안내와 같은 하나다', async () => {
    const api = server({ error: CONSENT, uploadCheckError: CONSENT })
    const { user } = renderView(api.handlers)
    await row('I1')
    await user.upload(screen.getByTestId('drive-m365-file-input'), new File(['x'], 'a.txt'))
    await screen.findByTestId('drive-m365-write-consent')
    await createFolder(user, '새 자료')
    await noDialog()
    expect(api.creates).toHaveLength(1)
    expect(screen.getAllByTestId('drive-m365-write-consent')).toHaveLength(1)
  })
})

describe('창을 닫은 뒤에 온 실패는 토스트로 알린다', () => {
  test.each([
    ['새 폴더', 'creates'],
    ['이름 변경', 'renames'],
  ] as const)('%s', async (name, requests) => {
    const hold = gate()
    const api = server({ hold, error: KEPT_OPEN[0] })
    const { user } = renderView(api.handlers)
    await row('I1')
    await OPERATIONS.find(([n]) => n === name)![1](user)
    await waitFor(() => expect(api[requests]).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await releaseAndSettle(hold)
    expect(toasts.error).toHaveBeenCalledExactlyOnceWith(KEPT_OPEN[0].message)
  })
})

describe('처리 중에 다른 화면으로 나가도 뒤에 온 실패는 토스트로 알린다', () => {
  test.each([
    ['새 폴더', 'creates', KEPT_OPEN[0]],
    ['이름 변경', 'renames', KEPT_OPEN[0]],
    ['삭제', 'deletes', KEPT_OPEN[2]],
    // 동의 안내 줄을 그릴 화면이 없으니 이것도 토스트로.
    ['새 폴더', 'creates', CONSENT],
    ['이름 변경', 'renames', CONSENT],
    ['삭제', 'deletes', CONSENT],
  ] as const)('%s · %s · %o', async (name, requests, error) => {
    const hold = gate()
    const api = server({ hold, error })
    const { user } = renderView(api.handlers)
    await row('I1')
    await OPERATIONS.find(([n]) => n === name)![1](user)
    await waitFor(() => expect(api[requests]).toHaveLength(1))
    // 창이 열린 채 떠난다 — 창 밖은 눌리지 않으므로 브라우저 뒤로 가기처럼 주소만 바꾼다.
    act(() => {
      window.history.pushState({}, '', '/elsewhere')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.queryByTestId('drive-m365-dropzone')).not.toBeInTheDocument())
    expect(toasts.error).not.toHaveBeenCalled()
    await releaseAndSettle(hold)
    expect(toasts.error).toHaveBeenCalledExactlyOnceWith(error.message)
  })
})

describe('늦게 온 결과는 뒤에 연 창을 건드리지 않는다', () => {
  test.each([
    ['성공', undefined],
    ['실패', KEPT_OPEN[0]],
  ])('이름 변경 %s', async (_, error) => {
    const hold = gate()
    const api = server({ hold, error })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'rename')
    await renameTo(user, '느린.docx')
    await waitFor(() => expect(api.renames).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await choose(user, 'V1', 'rename')
    const input = await screen.findByTestId<HTMLInputElement>('rename-dialog-input')
    await releaseAndSettle(hold)
    // 성공이면 다시 읽은 목록까지 기다린다.
    if (!error) await waitFor(() => expect(screen.getByText('느린.docx')).toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: '폴더 이름 변경' })).toBeInTheDocument()
    expect(input).toHaveValue('v1.2')
    expect(screen.queryByTestId('rename-dialog-error')?.textContent ?? '').toBe('')
    expect(screen.getByTestId('rename-dialog-confirm')).toBeEnabled()
  })

  test('새 폴더 — 앞 요청이 끝나도 새로 연 창이 남는다', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await createFolder(user, '느린 폴더')
    await waitFor(() => expect(api.creates).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await user.click(screen.getByTestId('drive-m365-new-folder'))
    await screen.findByRole('dialog', { name: '새 폴더' })
    hold.release()
    await waitFor(() => expect(screen.getByText('느린 폴더')).toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: '새 폴더' })).toBeInTheDocument()
  })

  test('새 폴더 실패 — 새로 연 창이 남고 오류가 없다', async () => {
    const hold = gate()
    const api = server({ hold, error: KEPT_OPEN[0] })
    const { user } = renderView(api.handlers)
    await createFolder(user, '느린 폴더')
    await waitFor(() => expect(api.creates).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await user.click(screen.getByTestId('drive-m365-new-folder'))
    await screen.findByRole('dialog', { name: '새 폴더' })
    await releaseAndSettle(hold)
    expect(screen.getByRole('dialog', { name: '새 폴더' })).toBeInTheDocument()
    expect(screen.queryByTestId('folder-name-error')?.textContent ?? '').toBe('')
    expect(screen.getByTestId('folder-name-confirm')).toBeEnabled()
  })

  test('삭제 실패 — 새로 연 확인 창이 남고 단추가 켜져 있다', async () => {
    const hold = gate()
    const api = server({ hold, error: KEPT_OPEN[2] })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    await waitFor(() => expect(api.deletes).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await choose(user, 'F1', 'delete')
    await releaseAndSettle(hold)
    expect(screen.getByTestId('drive-m365-delete-dialog')).toHaveTextContent('"계약" 폴더를')
    expect(screen.getByTestId('drive-m365-delete-confirm')).toBeEnabled()
  })

  test('삭제 — 앞 요청이 끝나도 새로 연 확인 창이 남고 단추가 켜져 있다', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await choose(user, 'I1', 'delete')
    await user.click(await screen.findByTestId('drive-m365-delete-confirm'))
    await waitFor(() => expect(api.deletes).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await choose(user, 'F1', 'delete')
    hold.release()
    await waitFor(() => expect(screen.queryByText('문서.docx')).not.toBeInTheDocument())
    expect(screen.getByTestId('drive-m365-delete-dialog')).toHaveTextContent('"계약" 폴더를')
    expect(screen.getByTestId('drive-m365-delete-confirm')).toBeEnabled()
  })
})

test('행 메뉴 순서 — 편집·다운로드·링크·보내기·이름 변경·이동·복사·원본·삭제(빨간색)', async () => {
  const api = server()
  const { user } = renderView(api.handlers)
  await row('I1')
  await user.click(screen.getByTestId('drive-m365-menu-I1'))
  const items = await screen.findAllByRole('menuitem')
  expect(items.map((el) => el.getAttribute('data-testid'))).toEqual(
    ['edit-office', 'download', 'copy-link', 'send-to-chat', 'rename', 'move', 'copy', 'open-sharepoint', 'delete'].map((k) => `drive-m365-action-${k}`),
  )
  expect(items.at(-1)).toHaveAttribute('data-variant', 'destructive')
})
