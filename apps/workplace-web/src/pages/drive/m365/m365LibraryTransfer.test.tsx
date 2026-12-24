// @vitest-environment jsdom
// 라이브러리 화면의 이동·복사(WP-3357) — 폴더 고르기 창, 요청 본문, 실패 안내, 늦게 온 결과를 MSW 로 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Link, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { emitIdentityChange } from '@/lib/auth/identityChange'
import { DriveM365LibraryView } from '@/pages/drive/DriveM365LibraryView'
import { M365FolderPicker } from '@/pages/drive/m365/M365FolderPicker'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { M365LibrariesResponse, SharePointFolderResponse, SharePointItem, SharePointPathSegment } from '@/types/m365Drive'

const toasts = vi.hoisted(() => {
  let seq = 0
  return { error: vi.fn(), success: vi.fn(), loading: vi.fn(() => `toast-${++seq}`), dismiss: vi.fn() }
})
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast, toasts) }
})

afterEach(() => {
  toasts.error.mockClear()
  toasts.success.mockClear()
  toasts.loading.mockClear()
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

/** 폴더 id → 루트부터의 경로. R0 은 루트의 실제 id 라 경로가 비어 있다. */
const PATHS: Record<string, SharePointPathSegment[]> = {
  R0: [],
  F1: [{ id: 'F1', name: '계약' }],
  F2: [{ id: 'F2', name: '자료' }],
  S1: [
    { id: 'F1', name: '계약' },
    { id: 'S1', name: '하위' },
  ],
}

type ApiError = { status: number; code: string; message: string }
const NO_CONSENT: ApiError = { status: 409, code: 'SHAREPOINT_WRITE_CONSENT_REQUIRED', message: '쓰기 권한이 아직 없습니다' }
const errorResponse = (e: ApiError) => HttpResponse.json({ message: e.message, errors: { code: e.code } }, { status: e.status })

interface Options {
  /** 이동 요청이 이 실패로 끝난다. */
  error?: ApiError
  /** 이동 요청을 문이 열릴 때까지 붙잡는다. */
  hold?: ReturnType<typeof gate>
  /** 새 폴더 요청이 이 실패로 끝난다. */
  createError?: ApiError
  truncated?: boolean
  oneDrive?: boolean
  /** 복사 상태 확인의 응답 — 기본은 완료(끝나지 않은 추적이 다음 테스트로 넘어가지 않게). */
  copyStatus?: { status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED'; code?: string; message?: string }
}

/** 서버 흉내 — 이동은 항목 배열을 실제로 옮겨 다음 목록 응답에 반영하고, 요청을 기록한다. */
function server(options: Options = {}) {
  /** OneDrive 루트 — 「계약」과 같은 id 를 두어 자기 폴더 막기가 라이브러리를 가리는지 본다. */
  const otherRoot = [folder('F1', '개인 계약'), folder('O1', '개인 자료')]
  const root = [folder('F1', '계약'), folder('F2', '자료'), item()]
  const folders: Record<string, SharePointItem[]> = {
    root,
    R0: root,
    F1: [item({ id: 'C1', name: '견적.pdf', mimeType: 'application/pdf' }), folder('S1', '하위')],
    F2: [],
    S1: [],
  }
  const moves: { itemId: string; body: unknown }[] = []
  const creates: unknown[] = []
  const lists: (string | null)[] = []
  const driveLists: string[] = []
  const copies: { driveId: string; itemId: string; body: unknown }[] = []
  const copyChecks: { token: string | null; url: string }[] = []
  const handlers: RequestHandler[] = [
    http.get('/api/v1/drive/m365/libraries', () =>
      HttpResponse.json({
        configured: true,
        connected: true,
        accounts: [
          {
            accountId: 7,
            email: 'a@b.c',
            status: 'OK',
            oneDrive: { driveId: 'b!od', name: 'OneDrive', webUrl: 'https://sp/od' },
            teams: [{ id: 'T', name: '영업팀', libraries: [{ driveId: 'b!t1', name: '문서', webUrl: 'https://sp' }] }],
            sites: [],
          },
          {
            accountId: 8,
            email: 'other@b.c',
            status: 'OK',
            oneDrive: { driveId: 'b!od8', name: 'OneDrive', webUrl: 'https://sp/od8' },
            teams: [{ id: 'T8', name: '남의 팀', libraries: [{ driveId: 'b!t8', name: '문서', webUrl: 'https://sp' }] }],
            sites: [],
          },
        ],
      }),
    ),
    http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request, params }) => {
      const itemId = new URL(request.url).searchParams.get('itemId')
      lists.push(itemId)
      driveLists.push(String(params.driveId))
      const path = itemId ? (PATHS[itemId] ?? [{ id: itemId, name: '새 자료' }]) : []
      const body: SharePointFolderResponse = {
        driveId: String(params.driveId),
        accountId: 7,
        folder: folder(itemId ?? 'R0', path.at(-1)?.name ?? '문서'),
        path,
        items: [...(params.driveId === 'b!od' && !itemId ? otherRoot : (folders[itemId ?? 'root'] ?? []))],
        truncated: options.truncated ?? false,
        oneDrive: options.oneDrive ?? false,
      }
      return HttpResponse.json(body)
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/items/:itemId/move', async ({ request, params }) => {
      const itemId = String(params.itemId)
      const body = (await request.json()) as { targetItemId?: string }
      moves.push({ itemId, body })
      if (options.hold) await options.hold.promise
      if (options.error) return errorResponse(options.error)
      const moved = Object.values(folders)
        .flat()
        .find((it) => it.id === itemId)!
      for (const key of Object.keys(folders)) folders[key] = folders[key].filter((it) => it.id !== itemId)
      folders[body.targetItemId ?? 'root'].push(moved)
      return HttpResponse.json(moved)
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/items/:itemId/copy', async ({ request, params }) => {
      copies.push({ driveId: String(params.driveId), itemId: String(params.itemId), body: await request.json() })
      if (options.hold) await options.hold.promise
      if (options.error) return errorResponse(options.error)
      return HttpResponse.json({ token: 'copy-token' }, { status: 202 })
    }),
    http.get('/api/v1/drive/m365/copies/current', ({ request }) => {
      copyChecks.push({ token: request.headers.get('X-Copy-Token'), url: request.url })
      return HttpResponse.json(options.copyStatus ?? { status: 'COMPLETED' })
    }),
    http.post('/api/v1/drive/m365/drives/:driveId/folders', async ({ request }) => {
      const body = (await request.json()) as { itemId?: string; name: string }
      creates.push(body)
      if (options.hold) await options.hold.promise
      if (options.createError) return errorResponse(options.createError)
      const made = folder('N1', body.name)
      folders[body.itemId ?? 'root'].push(made)
      folders.N1 = []
      return HttpResponse.json(made, { status: 201 })
    }),
  ]
  return { handlers, moves, creates, lists, driveLists, copies, copyChecks }
}

function renderView(handlers: RequestHandler[], path = '/drive/m365/drives/b!t1?account=7') {
  const view = (
    <>
      <Link to="/away">다른 화면</Link>
      <DriveM365LibraryView />
    </>
  )
  return renderScreen(
    <DriveUploadProvider>
      <Routes>
        <Route path="/drive/m365/drives/:driveId" element={view} />
        <Route path="/drive/m365/drives/:driveId/items/:itemId" element={view} />
        <Route path="/away" element={<p>떠난 화면</p>} />
      </Routes>
    </DriveUploadProvider>,
    { path, handlers },
  )
}

const row = (id: string) => screen.findByTestId(`drive-m365-row-${id}`)
const picker = () => screen.findByTestId('folder-picker')
const confirmButton = () => screen.getByTestId('folder-picker-confirm')
/** 창의 폴더 행 — 화면 목록의 같은 이름과 섞이지 않게 창 안에서 찾는다. */
const pickerFolder = async (name: string) => within(await picker()).findByRole('button', { name })

/** 행 ⋯ 메뉴에서 「이동」·「복사」를 눌러 창을 연다. */
async function openDialog(user: ScreenUser, mode: 'move' | 'copy', id = 'I1') {
  await row(id)
  await user.click(screen.getByTestId(`drive-m365-menu-${id}`))
  await user.click(await screen.findByTestId(`drive-m365-action-${mode}`))
  return picker()
}
const openMove = (user: ScreenUser, id = 'I1') => openDialog(user, 'move', id)

/** 「자료」 폴더로 들어가 이동을 확정한다. */
async function moveToF2(user: ScreenUser, id = 'I1') {
  await openMove(user, id)
  await user.click(await pickerFolder('자료'))
  await user.click(confirmButton())
}

/** 창에서 「새 폴더」를 열고 이름을 넣어 Enter. */
async function createInPicker(user: ScreenUser, name = '새 자료') {
  await user.click(await screen.findByTestId('folder-picker-new'))
  await user.click(screen.getByTestId('folder-picker-new-input'))
  await user.paste(name)
  await user.keyboard('{Enter}')
}

const noDialog = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

test('안내 줄은 볼 수 있는 범위만 말한다', async () => {
  const api = server()
  renderView(api.handlers)
  await row('I1')
  expect(screen.getByTestId('drive-m365-notice').textContent).toBe('내 Microsoft 권한으로 볼 수 있는 파일만 보입니다')
})

describe('창 열기', () => {
  test('지금 폴더에서 열리고 공간 고르기가 없으며 지금 위치에서는 「여기로 이동」이 꺼져 있다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1?account=7')
    const dialog = await openMove(user, 'C1')
    expect(within(dialog).getByTestId('folder-picker-path')).toHaveTextContent('문서계약')
    expect(within(dialog).getByTestId('folder-picker-file')).toHaveTextContent('견적.pdf')
    expect(within(dialog).queryByTestId('folder-picker-space-select')).not.toBeInTheDocument()
    expect(confirmButton()).toHaveTextContent('여기로 이동')
    expect(confirmButton()).toBeDisabled()
  })

  test('루트를 실제 id 주소로 열어도 지금 위치로 본다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/R0?account=7')
    await openMove(user)
    expect(confirmButton()).toBeDisabled()
  })
})

describe('이동', () => {
  test('다른 폴더로 옮기면 창이 닫히고 행이 사라지며 토스트를 띄우고 초점은 목록 영역', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await moveToF2(user)
    await waitFor(() => expect(screen.queryByTestId('drive-m365-row-I1')).not.toBeInTheDocument())
    await noDialog()
    expect(api.moves).toEqual([{ itemId: 'I1', body: { accountId: 7, targetItemId: 'F2' } }])
    expect(toasts.success).toHaveBeenCalledWith('이동했습니다')
    await waitFor(() => expect(screen.getByTestId('drive-m365-dropzone')).toHaveFocus())
  })

  test('루트로 옮길 때는 targetItemId 를 넣지 않는다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1?account=7')
    const dialog = await openMove(user, 'C1')
    await user.click(within(dialog).getByTestId('folder-picker-space-root'))
    await user.click(confirmButton())
    await noDialog()
    expect(api.moves[0].body).toStrictEqual({ accountId: 7 })
  })

  test('취소하면 요청 없이 초점이 메뉴 단추로 돌아온다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    const dialog = await openMove(user)
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await noDialog()
    expect(api.moves).toEqual([])
    await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
  })

  test('옮기는 폴더 자신은 눌리지 않는다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await openMove(user, 'F1')
    expect(await pickerFolder('계약')).toBeDisabled()
    expect(await pickerFolder('자료')).toBeEnabled()
  })

  test('연타해도 요청은 한 번이고 처리 중에는 초점을 지킨 채 잠긴다', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await openMove(user)
    await user.click(await pickerFolder('자료'))
    const button = confirmButton()
    button.focus()
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toBeEnabled()
    expect(button).toHaveFocus()
    await user.click(button)
    hold.release()
    await noDialog()
    expect(api.moves).toHaveLength(1)
  })
})

const KEPT_OPEN: ApiError[] = [
  { status: 403, code: 'SHAREPOINT_EDIT_FORBIDDEN', message: '이 폴더를 바꿀 권한이 없습니다' },
  { status: 423, code: 'SHAREPOINT_FILE_LOCKED', message: '다른 사람이 편집 중인 파일입니다' },
  { status: 400, code: 'SHAREPOINT_INVALID_TARGET', message: '이 위치로는 옮기거나 복사할 수 없습니다' },
]
const CONFLICT: ApiError = { status: 409, code: 'SHAREPOINT_NAME_CONFLICT', message: '같은 이름의 파일이나 폴더가 있습니다' }

/** 열린 폴더를 다른 사람이 지워 다시 읽기가 404 가 되면 확정 단추가 꺼진다. */
test('폴더가 사라져 이동 단추가 꺼지면 단추에 있던 초점은 「취소」로 간다', async () => {
  const api = server()
  let gone = false
  const { user, queryClient } = renderView([
    http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request }) =>
      gone && new URL(request.url).searchParams.get('itemId') === 'F2'
        ? errorResponse({ status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '찾을 수 없습니다' })
        : undefined,
    ),
    ...api.handlers,
  ])
  const dialog = await openMove(user)
  await user.click(await pickerFolder('자료'))
  await within(dialog).findByText('폴더 없음')
  confirmButton().focus()
  gone = true
  act(() => void queryClient.invalidateQueries({ queryKey: ['m365-drive'] }))
  await waitFor(() => expect(confirmButton()).toBeDisabled())
  expect(within(dialog).getByRole('button', { name: '취소' })).toHaveFocus()
})

describe('이동 실패', () => {
  test('409 — 창이 열린 채 이유를 알리고 폴더를 바꾸면 지운다. 다시 실패하면 또 보인다', async () => {
    const api = server({ error: CONFLICT })
    const { user } = renderView(api.handlers)
    await moveToF2(user)
    const dialog = await picker()
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(CONFLICT.message)
    await user.click(within(dialog).getByTestId('folder-picker-space-root'))
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    await user.click(await pickerFolder('자료'))
    await user.click(confirmButton())
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(CONFLICT.message)
    expect(toasts.error).not.toHaveBeenCalled()
  })

  test.each(KEPT_OPEN)('$status — 창 안에 서버 문구', async (error) => {
    const api = server({ error })
    const { user } = renderView(api.handlers)
    await moveToF2(user)
    expect(await within(await picker()).findByRole('alert')).toHaveTextContent(error.message)
  })

  test('동의 없음 — 창이 닫히고 「권한 요청」 안내', async () => {
    const api = server({ error: NO_CONSENT })
    const { user } = renderView(api.handlers)
    await moveToF2(user)
    expect(await screen.findByTestId('drive-m365-write-consent')).toBeInTheDocument()
    await noDialog()
    expect(toasts.error).not.toHaveBeenCalled()
  })

  test('404 — 창이 닫히고 토스트, 목록을 다시 읽는다', async () => {
    const api = server({ error: { status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '파일을 찾을 수 없습니다' } })
    const { user } = renderView(api.handlers)
    await openMove(user)
    await user.click(await pickerFolder('자료'))
    const before = api.lists.filter((id) => id === null).length
    await user.click(confirmButton())
    await noDialog()
    expect(toasts.error).toHaveBeenCalledWith('찾을 수 없습니다')
    expect(toasts.success).not.toHaveBeenCalled()
    await waitFor(() => expect(api.lists.filter((id) => id === null).length).toBeGreaterThan(before))
  })

  test.each<[string, () => Response]>([
    ['502', () => HttpResponse.json({ message: 'Graph moveItem 네트워크 오류' }, { status: 502 })],
    ['응답 없음', () => HttpResponse.error()],
  ])('결과를 모름(%s) — 창에 고정 문구, 목록을 다시 읽는다', async (_, response) => {
    const api = server()
    const { user } = renderView([http.post('/api/v1/drive/m365/drives/:driveId/items/:itemId/move', response), ...api.handlers])
    await openMove(user)
    await user.click(await pickerFolder('자료'))
    const before = api.lists.length
    await user.click(confirmButton())
    const dialog = await picker()
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('옮기지 못했습니다. 목록을 확인한 뒤 다시 시도하세요')
    expect(screen.queryByText(/Graph/)).not.toBeInTheDocument()
    await waitFor(() => expect(api.lists.length).toBeGreaterThan(before))
  })

  test.each([
    ['창을 닫은', (user: ScreenUser) => user.keyboard('{Escape}')],
    ['화면을 떠난', async () => void fireEvent.click(screen.getByText('다른 화면'))],
  ])('%s 뒤에 온 실패는 토스트 1건', async (_, leave) => {
    const hold = gate()
    const api = server({ hold, error: CONFLICT })
    const { user } = renderView(api.handlers)
    await moveToF2(user)
    await waitFor(() => expect(api.moves).toHaveLength(1))
    await leave(user)
    await noDialog()
    hold.release()
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(CONFLICT.message))
    expect(toasts.error).toHaveBeenCalledTimes(1)
  })
})

describe('창의 새 폴더', () => {
  test('만들고 그 폴더로 들어간다 — 루트에서는 itemId 가 없다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    const dialog = await openMove(user)
    await createInPicker(user, '새 자료')
    await waitFor(() => expect(within(dialog).getByTestId('folder-picker-path')).toHaveTextContent('문서새 자료'))
    expect(api.creates).toStrictEqual([{ accountId: 7, name: '새 자료' }])
    await user.click(confirmButton())
    await noDialog()
    expect(api.moves[0].body).toEqual({ accountId: 7, targetItemId: 'N1' })
  })

  test.each(['move', 'copy'] as const)('동의 없음(%s 창) — 창이 닫히고 「권한 요청」 안내', async (mode) => {
    const api = server({ createError: NO_CONSENT })
    const { user } = renderView(api.handlers)
    await openDialog(user, mode)
    await createInPicker(user, '새 자료')
    expect(await screen.findByTestId('drive-m365-write-consent')).toBeInTheDocument()
    await noDialog()
    expect(toasts.error).not.toHaveBeenCalled()
  })

  test('실패 문구는 입력 아래에 보인다', async () => {
    const api = server({ createError: CONFLICT })
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1?account=7')
    await openMove(user, 'C1')
    await createInPicker(user, '새 자료')
    expect(await screen.findByTestId('folder-picker-new-error')).toHaveTextContent(CONFLICT.message)
    expect(api.creates).toEqual([{ accountId: 7, itemId: 'F1', name: '새 자료' }])
  })
})

describe('창의 새 폴더 — 동의 안내 해제와 늦은 실패', () => {
  const FOLDERS = '/api/v1/drive/m365/drives/:driveId/folders'

  test('만들기에 성공하면 남아 있던 권한 안내가 사라진다', async () => {
    const api = server()
    const { user } = renderView([http.post(FOLDERS, () => errorResponse(NO_CONSENT), { once: true }), ...api.handlers])
    await openDialog(user, 'move')
    await createInPicker(user)
    expect(await screen.findByTestId('drive-m365-write-consent')).toBeInTheDocument()
    await noDialog()

    await openDialog(user, 'move')
    await createInPicker(user)
    await waitFor(() => expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument())
  })

  test.each([
    ['창을 닫은', async (user: ScreenUser) => user.click(within(await picker()).getByRole('button', { name: '취소' }))],
    ['화면을 떠난', async () => void fireEvent.click(screen.getByText('다른 화면'))],
  ])('%s 뒤에 온 실패는 토스트 1건', async (_, leave) => {
    const hold = gate()
    let requested = 0
    const api = server()
    const { user } = renderView([
      http.post(FOLDERS, async () => {
        requested++
        await hold.promise
        return errorResponse(CONFLICT)
      }),
      ...api.handlers,
    ])
    await openDialog(user, 'move')
    await createInPicker(user)
    await waitFor(() => expect(requested).toBe(1))
    await leave(user)
    await noDialog()
    hold.release()
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(CONFLICT.message))
    expect(toasts.error).toHaveBeenCalledTimes(1)
  })

  test('창이 열린 채 실패하면 토스트 없이 입력 아래에만 보인다', async () => {
    const api = server({ createError: CONFLICT })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'move')
    await createInPicker(user)
    expect(await screen.findByTestId('folder-picker-new-error')).toHaveTextContent(CONFLICT.message)
    expect(toasts.error).not.toHaveBeenCalled()
  })
})

describe('폴더가 사라져 루트로 돌아갈 때', () => {
  test('앞선 확정 오류 문구는 남지 않는다', async () => {
    let gone = false
    const api = server()
    const { user } = renderView([
      http.post('/api/v1/drive/m365/drives/:driveId/items/:itemId/move', () => {
        gone = true
        return HttpResponse.json({ message: 'x' }, { status: 502 })
      }),
      http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request }) =>
        gone && new URL(request.url).searchParams.get('itemId') === 'F2'
          ? errorResponse({ status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '찾을 수 없습니다' })
          : undefined,
      ),
      ...api.handlers,
    ])
    await moveToF2(user)
    const dialog = await picker()
    expect(await within(dialog).findByTestId('folder-picker-gone-notice')).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).queryByTestId('folder-picker-error')).not.toBeInTheDocument())
  })

  test('확정을 처리하는 동안에는 되돌리지 않는다', async () => {
    renderScreen(
      <M365FolderPicker
        title="이동"
        subject={{ label: '문서.docx', kind: 'file' }}
        action="move"
        accountId={7}
        driveId="b!t1"
        libraryName="문서"
        initialTrail={[{ id: 'F2', name: '자료' }]}
        currentFolderId={null}
        submitting
        error={null}
        onConfirm={() => {}}
        createFolder={async () => ({ id: 'N1', name: '새 자료' })}
        onClose={() => {}}
      />,
      {
        handlers: [
          http.get('/api/v1/drive/m365/drives/:driveId/children', () =>
            errorResponse({ status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '찾을 수 없습니다' }),
          ),
        ],
      },
    )
    const dialog = await picker()
    // 목록 실패는 보이되 위치는 그대로다.
    expect(await within(dialog).findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(within(dialog).getByTestId('folder-picker-path')).toHaveTextContent('문서자료')
    expect(within(dialog).queryByTestId('folder-picker-gone-notice')).not.toBeInTheDocument()
  })
})

test('결과 모름 뒤 다시 확정해 실패하고 취소하면 초점은 메뉴 단추', async () => {
  const api = server({ error: CONFLICT })
  const { user } = renderView([
    http.post('/api/v1/drive/m365/drives/:driveId/items/:itemId/move', () => HttpResponse.error(), { once: true }),
    ...api.handlers,
  ])
  await moveToF2(user)
  const dialog = await picker()
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('옮기지 못했습니다')
  await user.click(confirmButton())
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(CONFLICT.message))
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  await noDialog()
  await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
})

describe('창의 폴더 목록', () => {
  /** F2 목록만 이 응답으로 끝난다. */
  const f2 = (respond: () => Response | Promise<Response>) =>
    http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request }) =>
      new URL(request.url).searchParams.get('itemId') === 'F2' ? respond() : undefined,
    )

  test('받는 동안은 불러오는 중이고 「폴더 없음」을 보이지 않는다', async () => {
    const hold = gate()
    const api = server()
    const slow = f2(async () => {
      await hold.promise
      return errorResponse({ status: 502, code: 'MAIL_CREDENTIAL_UNREADABLE', message: '저장된 계정 정보를 읽지 못했습니다' })
    })
    const { user } = renderView([slow, ...api.handlers])
    const dialog = await openMove(user)
    await user.click(await pickerFolder('자료'))
    expect(within(dialog).getByText('불러오는 중…')).toBeInTheDocument()
    expect(within(dialog).queryByText('폴더 없음')).not.toBeInTheDocument()
    hold.release()
    // 실패하면 이유와 다시 시도 — 빈 폴더로 보이지 않는다.
    expect(await within(dialog).findByText('저장된 계정 정보를 읽지 못했습니다')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(within(dialog).queryByText('폴더 없음')).not.toBeInTheDocument()
  })

  test.each([404, 403])('들어간 폴더가 %s 이면 처음으로 돌아가며 알린다', async (status) => {
    const api = server()
    const gone = f2(() => errorResponse({ status, code: 'SHAREPOINT_NOT_FOUND', message: '찾을 수 없습니다' }))
    const { user } = renderView([gone, ...api.handlers])
    const dialog = await openMove(user)
    await user.click(await pickerFolder('자료'))
    expect(await within(dialog).findByTestId('folder-picker-gone-notice')).toHaveTextContent('처음으로 돌아왔습니다')
    expect(await pickerFolder('계약')).toBeInTheDocument()
  })

  test.each([
    [false, 'SharePoint'],
    [true, 'OneDrive'],
  ])('1000개를 넘으면 목록과 같은 안내(OneDrive=%s)', async (oneDrive, service) => {
    const api = server({ truncated: true, oneDrive })
    const { user } = renderView(api.handlers)
    const dialog = await openMove(user)
    expect(await within(dialog).findByTestId('folder-picker-truncated')).toHaveTextContent(
      `항목이 많아 1000개까지만 보입니다 — 나머지는 ${service} 에서 보세요`,
    )
  })
})

/** 첫 확인은 접수 1초 뒤라 기본 대기보다 넉넉히 준다. */
const POLLED = { timeout: 4000 }
const copied = (name = '문서.docx') =>
  waitFor(() => expect(toasts.success).toHaveBeenCalledWith(`"${name}" 복사했습니다`, expect.anything()), POLLED)

/** 창의 ▾ 에서 라이브러리를 고른다. */
async function pickLibrary(user: ScreenUser, name: string) {
  await user.click(within(await picker()).getByTestId('folder-picker-space-select'))
  await user.click(await screen.findByRole('option', { name }))
}
const rootListCount = (api: ReturnType<typeof server>, driveId: string) => api.driveLists.filter((d) => d === driveId).length

describe('복사 창', () => {
  test('「복사」 메뉴로 열고 지금 폴더에도 「여기로 복사」가 켜져 있다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1?account=7')
    const dialog = await openDialog(user, 'copy', 'C1')
    expect(within(dialog).getByRole('heading', { name: '복사' })).toBeInTheDocument()
    // 공간 상자의 이름은 선택지의 이름이다 — 화면 경로의 「문서」가 아니라 사이드바의 「영업팀」.
    await waitFor(() => expect(within(dialog).getByTestId('folder-picker-space-root')).toHaveTextContent('영업팀'))
    expect(confirmButton()).toHaveTextContent('여기로 복사')
    expect(confirmButton()).toBeEnabled()
  })

  test('▾ 에는 같은 계정의 묶음만 나오고 고르면 그 라이브러리 루트부터 보인다', async () => {
    const api = server()
    const { user } = renderView(api.handlers, '/drive/m365/drives/b!t1/items/F1?account=7')
    const dialog = await openDialog(user, 'copy', 'C1')
    await user.click(await within(dialog).findByTestId('folder-picker-space-select'))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['내 OneDrive', '영업팀'])
    await user.click(screen.getByRole('option', { name: '내 OneDrive' }))
    expect(await pickerFolder('개인 자료')).toBeInTheDocument()
    expect(within(dialog).getByTestId('folder-picker-path').textContent).not.toContain('계약')
    expect(within(dialog).getByTestId('folder-picker-space-root')).toHaveTextContent('내 OneDrive')
  })

  test('다른 라이브러리의 폴더로 — 요청 본문, 창이 닫히고 원본 목록은 그대로, 토큰은 헤더로만', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await pickLibrary(user, '내 OneDrive')
    await user.click(await pickerFolder('개인 자료'))
    const before = rootListCount(api, 'b!t1')
    await user.click(confirmButton())
    await noDialog()
    expect(api.copies).toStrictEqual([
      { driveId: 'b!t1', itemId: 'I1', body: { accountId: 7, targetDriveId: 'b!od', targetItemId: 'O1' } },
    ])
    expect(toasts.loading).toHaveBeenCalledWith('"문서.docx" 복사하는 중…')
    expect(screen.getByTestId('drive-m365-row-I1')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
    await copied()
    expect(rootListCount(api, 'b!t1')).toBe(before)
    expect(api.copyChecks[0].token).toBe('copy-token')
    expect(api.copyChecks[0].url).not.toContain('copy-token')
  })

  test('라이브러리 루트로 복사할 때는 targetItemId 를 넣지 않는다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await pickLibrary(user, '내 OneDrive')
    await user.click(confirmButton())
    await noDialog()
    expect(api.copies[0].body).toStrictEqual({ accountId: 7, targetDriveId: 'b!od' })
    await copied()
  })

  test('완료되면 대상 라이브러리 목록을 다시 읽는다', async () => {
    const api = server()
    const view = renderView(api.handlers)
    await openDialog(view.user, 'copy')
    await pickLibrary(view.user, '내 OneDrive')
    await pickerFolder('개인 자료')
    await view.user.click(confirmButton())
    await noDialog()
    const state = () => view.queryClient.getQueryState(['m365-drive', 'children', 'b!od', null, 7])
    expect(state()?.isInvalidated).toBe(false)
    await copied()
    expect(state()?.isInvalidated).toBe(true)
  })

  test('지금 폴더에 복사하면 완료 뒤 목록을 다시 읽는다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    const before = rootListCount(api, 'b!t1')
    await user.click(confirmButton())
    await noDialog()
    expect(rootListCount(api, 'b!t1')).toBe(before)
    await copied()
    await waitFor(() => expect(rootListCount(api, 'b!t1')).toBeGreaterThan(before))
  })

  test('화면을 떠난 뒤에도 완료 토스트가 나온다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await user.click(confirmButton())
    await noDialog()
    fireEvent.click(screen.getByText('다른 화면'))
    expect(await screen.findByText('떠난 화면')).toBeInTheDocument()
    await copied()
  })

  test('접수를 기다리는 동안 창을 닫아도 추적하고 초점은 메뉴 단추', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await user.click(confirmButton())
    await waitFor(() => expect(api.copies).toHaveLength(1))
    await user.keyboard('{Escape}')
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
    hold.release()
    await copied()
  })

  test('늦은 실패는 파일 이름과 함께 알린다', async () => {
    const api = server({ copyStatus: { status: 'FAILED', code: 'SHAREPOINT_COPY_FAILED', message: '복사하지 못했습니다' } })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await user.click(confirmButton())
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('"문서.docx" 복사하지 못했습니다', expect.anything()), POLLED)
    expect(api.copyChecks).toHaveLength(1)
  })

  test('폴더 자신은 같은 라이브러리에서만 막힌다', async () => {
    const api = server()
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy', 'F1')
    expect(await pickerFolder('계약')).toBeDisabled()
    await pickLibrary(user, '내 OneDrive')
    expect(await pickerFolder('개인 계약')).toBeEnabled()
    await user.click(await pickerFolder('개인 계약'))
    expect(confirmButton()).toBeEnabled()
  })

  test('새 폴더는 고른 라이브러리에 만든다', async () => {
    const api = server()
    const made: string[] = []
    const { user } = renderView([
      http.post('/api/v1/drive/m365/drives/:driveId/folders', ({ params }) => {
        made.push(String(params.driveId))
        return HttpResponse.json(folder('N1', '새 자료'), { status: 201 })
      }),
      ...api.handlers,
    ])
    await openDialog(user, 'copy')
    await pickLibrary(user, '내 OneDrive')
    await user.click(screen.getByTestId('folder-picker-new'))
    await user.click(screen.getByTestId('folder-picker-new-input'))
    await user.paste('새 자료')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(made).toEqual(['b!od']))
  })

  test.each([
    ['받는 중', () => new Promise<Response>(() => {})],
    ['실패', () => new HttpResponse(null, { status: 500 })],
  ])('라이브러리 목록이 %s이어도 지금 라이브러리에는 복사할 수 있다', async (_, respond) => {
    const api = server()
    const { user } = renderView([http.get('/api/v1/drive/m365/libraries', respond), ...api.handlers])
    const dialog = await openDialog(user, 'copy')
    expect(within(dialog).queryByTestId('folder-picker-space-select')).not.toBeInTheDocument()
    await user.click(confirmButton())
    await noDialog()
    expect(api.copies[0].body).toStrictEqual({ accountId: 7, targetDriveId: 'b!t1' })
    await copied()
  })
})

describe('복사 접수 거절', () => {
  test.each([
    { status: 403, code: 'SHAREPOINT_EDIT_FORBIDDEN', message: '이 폴더를 바꿀 권한이 없습니다' },
    { status: 507, code: 'SHAREPOINT_QUOTA_EXCEEDED', message: 'Microsoft 365 저장 공간이 부족합니다' },
  ])('$status — 창 안에 서버 문구', async (error) => {
    const api = server({ error })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await user.click(confirmButton())
    expect(await within(await picker()).findByRole('alert')).toHaveTextContent(error.message)
    expect(toasts.loading).not.toHaveBeenCalled()
  })

  test('동의 없음 — 창이 닫히고 「권한 요청」 안내', async () => {
    const api = server({ error: NO_CONSENT })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await user.click(confirmButton())
    expect(await screen.findByTestId('drive-m365-write-consent')).toBeInTheDocument()
    await noDialog()
    expect(toasts.loading).not.toHaveBeenCalled()
  })

  test('404 — 창이 닫히고 토스트, 원본 목록을 다시 읽는다', async () => {
    const api = server({ error: { status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '파일을 찾을 수 없습니다' } })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    const before = rootListCount(api, 'b!t1')
    await user.click(confirmButton())
    await noDialog()
    expect(toasts.error).toHaveBeenCalledWith('찾을 수 없습니다')
    expect(toasts.loading).not.toHaveBeenCalled()
    await waitFor(() => expect(rootListCount(api, 'b!t1')).toBeGreaterThan(before))
  })

  test('결과를 모르면 창에 고정 문구, 대상 목록을 다시 읽는다', async () => {
    const api = server()
    const view = renderView([
      http.post('/api/v1/drive/m365/drives/:driveId/items/:itemId/copy', () => HttpResponse.error()),
      ...api.handlers,
    ])
    await openDialog(view.user, 'copy')
    await pickLibrary(view.user, '내 OneDrive')
    await pickerFolder('개인 자료')
    const before = rootListCount(api, 'b!od')
    await view.user.click(confirmButton())
    expect(await within(await picker()).findByRole('alert')).toHaveTextContent('복사하지 못했습니다. 목록을 확인한 뒤 다시 시도하세요')
    await waitFor(() => expect(rootListCount(api, 'b!od')).toBeGreaterThan(before))
    // 원본 행은 그대로라 취소하면 초점은 메뉴 단추다.
    await view.user.click(within(await picker()).getByRole('button', { name: '취소' }))
    await noDialog()
    await waitFor(() => expect(screen.getByTestId('drive-m365-menu-I1')).toHaveFocus())
  })
})

describe('접수 중 신원이 바뀌면', () => {
  test.each<[string, ApiError | undefined]>([
    ['접수', undefined],
    ['404', { status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '찾을 수 없습니다' }],
    ['동의 없음', NO_CONSENT],
  ])('늦은 응답(%s)은 추적도 알림도 시작하지 않는다', async (_, error) => {
    const hold = gate()
    const api = server({ hold, error })
    const { user } = renderView(api.handlers)
    await openDialog(user, 'copy')
    await user.click(confirmButton())
    await waitFor(() => expect(api.copies).toHaveLength(1))
    act(() => emitIdentityChange())
    hold.release()
    // 늦은 응답이 처리될 틈과 첫 확인 시각(1초)을 지나 본다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1300)))
    expect(toasts.loading).not.toHaveBeenCalled()
    expect(toasts.error).not.toHaveBeenCalled()
    expect(api.copyChecks).toEqual([])
    expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument()
  })

  const LATE: [string, ApiError | undefined][] = [
    ['성공', undefined],
    ['404', { status: 404, code: 'SHAREPOINT_NOT_FOUND', message: '찾을 수 없습니다' }],
    ['이름 겹침', CONFLICT],
    ['동의 없음', NO_CONSENT],
  ]
  /** 신원이 바뀐 뒤 늦은 응답을 보내고 알림이 없는지 본다 — 창을 닫아 실패가 토스트로 가는 때로 본다. */
  async function expectSilent(user: ScreenUser, hold: ReturnType<typeof gate>) {
    await user.keyboard('{Escape}')
    await noDialog()
    act(() => emitIdentityChange())
    hold.release()
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(toasts.success).not.toHaveBeenCalled()
    expect(toasts.error).not.toHaveBeenCalled()
    expect(screen.queryByTestId('drive-m365-write-consent')).not.toBeInTheDocument()
  }

  test.each(LATE)('이동의 늦은 응답(%s)은 알리지 않는다', async (_, error) => {
    const hold = gate()
    const api = server({ hold, error })
    const { user } = renderView(api.handlers)
    await moveToF2(user)
    await waitFor(() => expect(api.moves).toHaveLength(1))
    await expectSilent(user, hold)
  })

  test.each(LATE)('새 폴더의 늦은 응답(%s)은 알리지 않는다', async (_, createError) => {
    const hold = gate()
    const api = server({ hold, createError })
    const { user } = renderView(api.handlers)
    await openMove(user)
    await createInPicker(user)
    await waitFor(() => expect(api.creates).toHaveLength(1))
    await user.click(within(await picker()).getByRole('button', { name: '취소' }))
    await expectSilent(user, hold)
  })

  test('새 폴더를 기다리다 신원이 바뀌면 열린 창에도 실패로 보이지 않는다', async () => {
    const hold = gate()
    const api = server({ hold })
    const { user } = renderView(api.handlers)
    await openMove(user)
    await createInPicker(user)
    await waitFor(() => expect(api.creates).toHaveLength(1))
    act(() => emitIdentityChange())
    await waitFor(() => expect(screen.getByTestId('folder-picker-new-input')).not.toHaveAttribute('aria-busy'))
    expect(screen.queryByTestId('folder-picker-new-error')).not.toBeInTheDocument()
    hold.release()
  })
})

test('창이 열린 동안 고른 라이브러리가 목록에서 빠져도 보이는 이름과 보내는 대상이 같다', async () => {
  const api = server()
  const { user, queryClient } = renderView(api.handlers)
  const dialog = await openDialog(user, 'copy')
  await pickLibrary(user, '내 OneDrive')
  await pickerFolder('개인 자료')
  act(() => {
    queryClient.setQueryData<M365LibrariesResponse>(['m365-drive', 'libraries'], (data) => ({
      ...data!,
      accounts: data!.accounts.map((a) => ({ ...a, oneDrive: null })),
    }))
  })
  // 선택지가 하나만 남아 ▾ 가 사라진 것으로 새 목록이 그려졌음을 안다.
  await waitFor(() => expect(within(dialog).queryByTestId('folder-picker-space-select')).not.toBeInTheDocument())
  expect(within(dialog).getByTestId('folder-picker-space-root')).toHaveTextContent('내 OneDrive')
  await user.click(confirmButton())
  await noDialog()
  expect(api.copies[0].body).toStrictEqual({ accountId: 7, targetDriveId: 'b!od' })
  await copied()
})
