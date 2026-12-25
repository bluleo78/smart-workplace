// 모바일 드라이브 행 액션(WP-216) — 페이지 테스트(WP-971).
// ⋮ 시트의 공유·삭제·이름 변경 요청, 원본 유실·보관된 공간의 비활성 판정, 선택 모드 밖 행 탭의 미리보기 주소는
// 브라우저 없이 판정되므로 e2e/pages/mobile/drive-row-actions.spec.ts 에서 옮겼다(WP-2432: 시트 항목·다운로드 요청, 이름 변경 선택 범위·PATCH,
// 취소 후 다시 열기, 선택 모드·일괄 삭제).
// 정지 시계 아래 선택 유지·타이머 경합(@input), 실제 길게 누르기, 업로드 진행(@platform), ⋮ 위치·하단 바 위치(@layout)는 E2E 에 남는다.
// 앱 셸을 보지 않으므로 드라이브 모듈 레이아웃과 공간 화면만 renderScreen 으로 띄운다(WP-1002).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { spyDownloads } from '@/test/downloadSpy'
import { downloadHandler, FILE, FOLDER, LONG_FILE, renderDrive, SPACE_ID } from '@/test/kits/mobile/driveRowKit'
import { longPress } from '@/test/kits/mobile/longPress'
import { mockViewport } from '@/test/viewport'

import { createFile, createSpace, personalSpace } from '../../../e2e/factories/drive.factory'

// 모바일(iPhone 13·터치) — 파일 안 첫 렌더 전에 한 번.
mockViewport()

const savedAs = spyDownloads()


const MISSING = createFile({ id: 71, name: '원본유실_회의록.docx', available: false })

type Call = { method: string; path: string; body: unknown }
const STEM_END = LONG_FILE.length - '.pdf'.length

/** 공간·항목 조회와 쓰기 요청 — 쓰기는 calls 에 쌓는다. */
function driveApi({ archived = false } = {}) {
  const calls: Call[] = []
  /** 다운로드 요청이 나간 경로 — 쓰기가 아니라 calls 와 따로 쌓는다. */
  const downloads: string[] = []
  const record = async (request: Request) => {
    const text = await request.text()
    calls.push({ method: request.method, path: new URL(request.url).pathname, body: text ? JSON.parse(text) : null })
  }
  const handlers = [
    downloadHandler(downloads),
    http.patch('/api/v1/drive/files/70', async ({ request }) => {
      await record(request)
      return HttpResponse.json({ ...FILE, name: '도입제안서.pdf' })
    }),
    http.delete(`/api/v1/drive/spaces/${SPACE_ID}/items`, async ({ request }) => {
      await record(request)
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 * 1024 * 1024 })),
    http.get('/api/v1/drive/spaces', () => HttpResponse.json([personalSpace(), createSpace({ archived })])),
    http.get(`/api/v1/drive/spaces/${SPACE_ID}`, () => HttpResponse.json(createSpace({ archived }))),
    http.get(`/api/v1/drive/spaces/${SPACE_ID}/items`, () => HttpResponse.json({ folders: [FOLDER], files: [FILE, MISSING] })),
    http.get('/api/v1/drive/files/:id/thumbnail', () => new HttpResponse(null, { status: 404 })),
    // 미리보기가 여는 부가 조회 — 이 파일은 미리보기 내용을 보지 않으므로 없음으로 둔다.
    http.get('/api/v1/drive/files/:id/:sub', ({ params }) =>
      params.sub === 'share-links' ? HttpResponse.json([]) : new HttpResponse(null, { status: 404 }),
    ),
    http.delete('/api/v1/drive/files/70', async ({ request }) => {
      await record(request)
      return new HttpResponse(null, { status: 204 })
    }),
    http.patch('/api/v1/drive/folders/10', async ({ request }) => {
      await record(request)
      return HttpResponse.json({ ...FOLDER, name: '계약 자료' })
    }),
  ]
  return { handlers, calls, downloads }
}

/** 공간을 열고 파일 행이 뜰 때까지 기다린다. */
async function open(opts: { archived?: boolean } = {}) {
  const api = driveApi(opts)
  const page = renderDrive(api.handlers)
  await screen.findByTestId('drive-row-file-70')
  return { ...page, api }
}

describe('모바일 드라이브 ⋮ 시트', () => {
  // 파일 시트는 7개 작업이 모두 살아 있고 삭제는 구분선 뒤 맨 아래 — 다운로드 항목이 실제 다운로드 요청을 보내고 시트가 닫힌다.
  test('파일 ⋮ → 시트 항목 7개·삭제 앞 구분선, 다운로드는 다운로드 요청을 보내고 시트가 닫힌다', async () => {
    const { user, api } = await open()
    await user.click(screen.getByTestId('drive-row-more-file-70'))
    const sheet = await screen.findByTestId('drive-row-sheet')
    expect(sheet).toHaveTextContent(LONG_FILE)
    for (const key of ['download', 'share', 'rename', 'move', 'copy', 'versions', 'delete']) {
      expect(within(sheet).getByTestId(`mobile-action-${key}`)).toBeEnabled()
    }
    // WP-363: 삭제는 맨 아래, 구분선 하나를 사이에 두고 떨어져 있다.
    expect(within(sheet).getAllByRole('separator')).toHaveLength(1)
    expect(sheet.querySelector('[role="separator"] + button')).toHaveAttribute('data-testid', 'mobile-action-delete')
    await user.click(within(sheet).getByTestId('mobile-action-download'))
    await waitFor(() => expect(api.downloads).toEqual(['/api/v1/drive/files/70/download']))
    await waitFor(() => expect(savedAs).toEqual([LONG_FILE]))
    await waitFor(() => expect(screen.queryByTestId('drive-row-sheet')).not.toBeInTheDocument())
  })

  // 파일 이름은 확장자(.pdf) 앞까지 선택된 채 열려 그대로 치면 확장자가 남는다(WP-335) — 바꾼 이름이 payload 로 간다.
  test('파일 ⋮ → 이름 변경 — 확장자 앞까지 선택된 채 열리고 바꾸면 확장자를 붙여 PATCH', async () => {
    const { user, api } = await open()
    await user.click(screen.getByTestId('drive-row-more-file-70'))
    await user.click(await screen.findByTestId('mobile-action-rename'))
    const input = await screen.findByTestId('rename-dialog-input')
    expect(input).toHaveValue(LONG_FILE)
    await waitFor(() => expect(selectionOf(input)).toEqual([0, STEM_END]))
    await user.keyboard('도입제안서')
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: '/api/v1/drive/files/70', body: { name: '도입제안서.pdf' } }]))
    await waitFor(() => expect(screen.queryByTestId('rename-dialog-input')).not.toBeInTheDocument())
  })

  // 고치다 취소한 입력이 남지 않고 다시 열면 원래 이름이 처음처럼 선택된다 — 상태만(타이머 경합은 E2E 의 정지 시계 케이스).
  test('이름 변경 — 고치다 취소하고 다시 열면 원래 이름이 확장자 앞까지 선택된 채로 돌아온다', async () => {
    const { user } = await open()
    await user.click(screen.getByTestId('drive-row-more-file-70'))
    await user.click(await screen.findByTestId('mobile-action-rename'))
    const input = await screen.findByTestId('rename-dialog-input')
    await waitFor(() => expect(selectionOf(input)).toEqual([0, STEM_END]))
    await user.keyboard('도입')
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('rename-dialog-input')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('drive-row-more-file-70'))
    await user.click(await screen.findByTestId('mobile-action-rename'))
    const reopened = await screen.findByTestId('rename-dialog-input')
    expect(reopened).toHaveValue(LONG_FILE)
    await waitFor(() => expect(selectionOf(reopened)).toEqual([0, STEM_END]))
  })

  // 공유는 공유 모달로, 삭제는 확인을 거쳐 DELETE 로 이어지는지 — 시트가 모바일의 유일한 진입점이라 끊기면 기능을 못 쓴다.
  test('파일 ⋮ → 공유 링크는 공유 모달, 삭제는 확인 후 DELETE', async () => {
    const { user, api } = await open()
    await user.click(screen.getByTestId('drive-row-more-file-70'))
    await user.click(await screen.findByTestId('mobile-action-share'))
    expect(await screen.findByTestId('share-link-modal')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('share-link-modal')).not.toBeInTheDocument())

    await user.click(screen.getByTestId('drive-row-more-file-70'))
    await user.click(await screen.findByTestId('mobile-action-delete'))
    await user.click(await screen.findByTestId('drive-confirm-confirm'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'DELETE', path: '/api/v1/drive/files/70', body: null }]))
  })

  // WP-3466: 시트가 내려가는 동안에도 제목과 동작이 그대로고, 내려가는 시트의 동작을 다시 눌러도 한 번만 실행된다.
  test('시트가 닫히는 동안 제목·동작이 그대로고, 동작을 다시 눌러도 한 번만 실행된다(WP-3466)', async () => {
    keepClosingDialogContent()
    const { user, api } = await open()
    await user.click(screen.getByTestId('drive-row-more-file-70'))
    const sheet = await screen.findByTestId('drive-row-sheet')
    expect(sheet).toHaveTextContent(LONG_FILE)
    const before = sheet.textContent
    const download = within(sheet).getByTestId('mobile-action-download')
    fireEvent.click(download)
    expect(sheet).toHaveAttribute('data-state', 'closed')
    expect(sheet.textContent).toBe(before)
    fireEvent.click(download)
    await settle()
    expect(api.downloads).toHaveLength(1)
  })

  // WP-3466: 시트를 연 채 뒤로 가면 닫힌다 — 남아 있으면 보이지 않는 앞 폴더의 항목을 지울 수 있다.
  test('시트가 열린 채 뒤로 가 폴더가 바뀌면 닫는다(WP-3466)', async () => {
    const { handlers } = driveApi()
    const { user, location } = renderDrive([
      http.get('/api/v1/drive/folders/10/path', () => HttpResponse.json([{ id: 10, name: FOLDER.name }])),
      ...handlers,
    ])
    await user.click(await screen.findByRole('button', { name: FOLDER.name }))
    await waitFor(() => expect(location()).not.toBe(`/drive/spaces/${SPACE_ID}`))
    await user.click(await screen.findByTestId('drive-row-more-file-70'))
    await screen.findByTestId('drive-row-sheet')
    act(() => window.history.back())
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    await waitFor(() => expect(screen.queryByTestId('drive-row-sheet')).not.toBeInTheDocument())
  })

  // 폴더 시트엔 다운로드가 없고, 이름 변경은 기존 이름으로 열려 새 이름 payload 로 PATCH 한다.
  test('폴더 ⋮ → 이름 변경은 새 이름으로 PATCH', async () => {
    const { user, api } = await open()
    await user.click(screen.getByTestId('drive-row-more-folder-10'))
    const sheet = await screen.findByTestId('drive-row-sheet')
    expect(within(sheet).queryByTestId('mobile-action-download')).not.toBeInTheDocument()
    await user.click(within(sheet).getByTestId('mobile-action-rename'))
    const input = await screen.findByTestId('folder-name-input')
    expect(input).toHaveValue(FOLDER.name)
    await user.clear(input)
    await user.paste('계약 자료')
    await user.click(screen.getByTestId('folder-name-confirm'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: '/api/v1/drive/folders/10', body: { name: '계약 자료' } }]))
  })

  // 원본이 없는 파일은 내용이 필요한 작업(다운로드·공유·복사)만 막고 정리 작업(이동·삭제)은 남긴다.
  test('원본 유실 파일은 다운로드·공유·복사가 비활성', async () => {
    const { user } = await open()
    await user.click(screen.getByTestId('drive-row-more-file-71'))
    const sheet = await screen.findByTestId('drive-row-sheet')
    expect(within(sheet).getByTestId('mobile-action-download')).toBeDisabled()
    expect(within(sheet).getByTestId('mobile-action-share')).toBeDisabled()
    expect(within(sheet).getByTestId('mobile-action-copy')).toBeDisabled()
    expect(within(sheet).getByTestId('mobile-action-move')).toBeEnabled()
    expect(within(sheet).getByTestId('mobile-action-delete')).toBeEnabled()
  })

  // 보관된 공간은 읽기 전용 — 배너가 보이고 폴더 시트의 쓰기 작업이 모두 막힌다.
  test('보관된 공간 — 폴더 시트의 쓰기 작업이 모두 비활성', async () => {
    const { user } = await open({ archived: true })
    expect(await screen.findByTestId('drive-readonly-banner')).toBeInTheDocument()
    await user.click(screen.getByTestId('drive-row-more-folder-10'))
    const sheet = await screen.findByTestId('drive-row-sheet')
    for (const key of ['rename', 'move', 'copy', 'delete']) {
      expect(within(sheet).getByTestId(`mobile-action-${key}`)).toBeDisabled()
    }
  })
})

// 길게 누르면 선택 모드 — 이후 탭은 선택 토글(미리보기·폴더 열기 없음), 하단 바 일괄 삭제는 선택 id 로, ✕ 로 종료.
test('길게 누르면 선택 모드 — 탭은 선택 토글, 하단 바로 일괄 삭제, ✕ 로 종료', async () => {
  const { user, api, location } = await open()
  longPress(screen.getByTestId('drive-row-file-70'))
  const bar = await screen.findByTestId('bulk-toolbar')
  expect(bar).toHaveTextContent('1개 선택')
  // 길게 누른 뒤의 click 은 삼켜져 미리보기가 열리지 않는다.
  expect(location()).toBe(`/drive/spaces/${SPACE_ID}`)
  expect(screen.getByTestId('select-file-70')).toBeChecked()
  // 선택 모드에선 ⋮ 대신 체크박스.
  expect(screen.queryByTestId('drive-row-more-file-70')).not.toBeInTheDocument()

  // 폴더 행 탭 → 폴더가 열리지 않고 선택에 추가.
  await user.click(screen.getByTestId('drive-row-folder-10'))
  await waitFor(() => expect(bar).toHaveTextContent('2개 선택'))
  expect(screen.getByTestId('select-folder-10')).toBeChecked()
  expect(location()).toBe(`/drive/spaces/${SPACE_ID}`)
  // 다시 탭하면 해제.
  await user.click(screen.getByTestId('drive-row-folder-10'))
  await waitFor(() => expect(bar).toHaveTextContent('1개 선택'))

  await user.click(within(bar).getByTestId('bulk-delete'))
  await user.click(await screen.findByTestId('drive-confirm-confirm'))
  await waitFor(() => expect(api.calls).toEqual([
    { method: 'DELETE', path: `/api/v1/drive/spaces/${SPACE_ID}/items`, body: { fileIds: [70], folderIds: [] } },
  ]))

  // 새 선택 → ✕ 로 선택 모드 종료, ⋮ 복귀.
  await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
  longPress(screen.getByTestId('drive-row-file-70'))
  await user.click(await screen.findByTestId('bulk-clear'))
  await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
  expect(screen.getByTestId('drive-row-more-file-70')).toBeInTheDocument()
})

test('아래 막대의 「선택 해제」를 누르면 초점이 목록 영역에 있다 (WP-3557)', async () => {
  const { user } = await open()
  longPress(screen.getByTestId('drive-row-file-70'))
  await screen.findByTestId('bulk-toolbar')

  screen.getByTestId('bulk-clear').focus()
  await user.keyboard('{Enter}')

  await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('drive-dropzone')).toHaveFocus())
})

// WP-2873: 머리 줄은 체크박스만 눌리지 않는다 — 옆 「전체선택」 글자를 눌러도 전체가 토글되고,
// 체크박스를 직접 눌러도 한 번만 바뀐다(label 이 두 번 전달하지 않음).
test('선택 모드 머리 — 「전체선택」 글자를 눌러도 전체가 토글되고 직접 눌러도 한 번만 바뀐다', async () => {
  const { user } = await open()
  longPress(screen.getByTestId('drive-row-file-70'))
  await screen.findByTestId('bulk-toolbar')
  expect(screen.getByTestId('select-all')).not.toBeChecked()
  // #800 회귀 금지 — 접근 이름은 aria-label(「전체 선택」)이 label 텍스트보다 우선한다.
  expect(screen.getByRole('checkbox', { name: '전체 선택' })).toBeInTheDocument()

  await user.click(screen.getByText('전체선택'))
  await waitFor(() => expect(screen.getByTestId('select-all')).toBeChecked())
  expect(screen.getByTestId('select-folder-10')).toBeChecked()
  expect(screen.getByTestId('select-file-70')).toBeChecked()

  // 직접 클릭은 한 번만 반영된다 — 모바일은 선택이 0이 되는 순간 선택 모드(mobileSelecting)가 꺼져
  // 머리 줄·하단 바·행 체크박스가 함께 unmount 된다. 두 번 토글돼 다시 전체 선택 상태가 되면 모드가
  // 유지되어 이 단언이 깨진다.
  await user.click(screen.getByTestId('select-all'))
  await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
  expect(screen.queryByTestId('select-all')).not.toBeInTheDocument()
  expect(screen.queryByTestId('select-file-70')).not.toBeInTheDocument()
  // 렌더 붕괴가 아니라 선택 모드 해제만 확인한다 — 행은 그대로 남아 「더 보기」 단추가 살아 있다.
  expect(screen.getByTestId('drive-row-more-file-70')).toBeInTheDocument()
})

// 휴대폰 폭에서는 끌어 옮기기를 켜지 않는다 — 길게 누르기 선택과 충돌하므로 행에 끌기 표식(aria-roledescription)이 없다.
// 양성 대조(데스크톱 활성 공간 행에는 표식이 있음)는 src/pages/drive/driveRows.test.tsx 가 한다(파일당 뷰포트 하나).
// 이 파일의 뷰포트는 터치(coarse)라 폭 판정(isMobile)과 터치 판정(isCoarse)이 함께 끄는 것을 본다 — 마우스 + 390px 단독 조합은 E2E 가 아니라 이 하네스로는 못 만든다.
test('휴대폰 폭에서는 끌어 옮기기를 켜지 않는다(길게 누르기 선택 유지)', async () => {
  await open()
  expect(screen.getByTestId('drive-row-file-70')).not.toHaveAttribute('aria-roledescription')
  expect(screen.getByTestId('drive-row-folder-10')).not.toHaveAttribute('aria-roledescription')
})

// 선택 모드가 아니면 행 탭은 미리보기(?preview=)로 간다 — 선택 토글로 새면 파일을 열 수 없다.
test('선택 모드가 아니면 행 탭은 그대로 미리보기를 연다', async () => {
  const { user, location } = await open()
  await user.click(screen.getByRole('button', { name: LONG_FILE }))
  await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}?preview=70`))
})

describe('링크 공유 ⬆︎(WP-1234)', () => {
  // 폴더 화면 헤더 ⬆︎ — 시트의 「링크 복사」는 이 폴더(공간 루트) 링크.
  test('폴더 헤더 ⬆︎ → 링크 복사는 폴더 링크를 복사한다', async () => {
    const { user } = await open()
    await user.click(within(screen.getByTestId('page-header')).getByTestId('mobile-share-button'))
    const sheet = await screen.findByTestId('share-sheet')
    // 폴더엔 외부 공유 링크가 없다(파일 단위 기능).
    expect(within(sheet).queryByTestId('mobile-action-external-share')).not.toBeInTheDocument()
    await user.click(within(sheet).getByTestId('mobile-action-copy-link'))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/drive/spaces/${SPACE_ID}`))
  })

  // 뷰어 상단 바 ⬆︎ → 「외부 공유 링크…」는 뷰어를 연 채 그 위에 공유 링크 창을 연다(창은 뷰어 밖 DrivePage 가 그린다).
  test('뷰어 ⬆︎ → 외부 공유 링크… 는 뷰어 위에 공유 링크 창을 연다', async () => {
    const { user } = await open()
    await user.click(screen.getByRole('button', { name: LONG_FILE }))
    const viewer = await screen.findByTestId('attachment-viewer')
    await user.click(within(screen.getByTestId('viewer-top-bar')).getByTestId('mobile-share-button'))
    const sheet = await screen.findByTestId('share-sheet')
    expect(within(sheet).getByRole('heading')).toHaveTextContent(LONG_FILE)
    await user.click(within(sheet).getByTestId('mobile-action-external-share'))
    expect(await screen.findByTestId('share-link-modal')).toBeInTheDocument()
    expect(viewer).toBeInTheDocument()
    expect(screen.getByTestId('attachment-viewer')).toBe(viewer)
  })
})

// WP-1531: 업로드 패널(fixed, 화면 아래)이 선택 모드의 하단 일괄 작업 바를 가리지 않게, 바가 뜨면 그 높이만큼 위로 비킨다.
// 실제 겹침(픽셀)은 jsdom 이 재지 못해, 패널 bottom 식에 바 높이가 더해지고 빠지는지만 본다.
test('선택 모드의 하단 일괄 작업 바가 뜨면 업로드 패널이 그 위로 비킨다', async () => {
  const api = driveApi()
  // 응답을 붙잡아 올리는 중 패널이 남게 한다.
  renderDrive([...api.handlers, http.post(`/api/v1/drive/spaces/${SPACE_ID}/files`, () => new Promise<Response>(() => {}))])
  await screen.findByTestId('drive-row-file-70')
  fireEvent.drop(screen.getByTestId('drive-dropzone'), {
    dataTransfer: {
      items: [{ webkitGetAsEntry: () => ({ isFile: true, isDirectory: false, name: 'a.txt', file: (cb: (f: File) => void) => cb(new File(['x'], 'a.txt')) }) }],
    },
  })
  const panel = await screen.findByTestId('drive-upload-panel')
  expect(panel.style.bottom).toContain('env(safe-area-inset-bottom, 0px)')
  expect(panel.style.bottom).not.toContain('3.5rem')
  longPress(screen.getByTestId('drive-row-file-70'))
  expect(await screen.findByTestId('bulk-toolbar')).toBeInTheDocument()
  await waitFor(() => expect(panel.style.bottom).toContain('3.5rem + 1px'))
  fireEvent.click(screen.getByTestId('bulk-clear'))
  await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
  expect(panel.style.bottom).not.toContain('3.5rem')
})

/** 이름 변경 입력칸의 선택 범위 [시작, 끝]. */
function selectionOf(input: HTMLElement) {
  const el = input as HTMLInputElement
  return [el.selectionStart, el.selectionEnd]
}

// WP-3161: 모바일 하단 선택 막대도 「일괄 작업」 group 이고, 선택 개수는 막대 밖 status 가 알린다.
test('WP-3161 모바일 선택 막대도 「일괄 작업」 group 이고 status 가 개수를 알린다', async () => {
  await open()
  longPress(screen.getByTestId('drive-row-file-70'))
  const bar = await screen.findByTestId('bulk-toolbar')
  expect(screen.getByRole('group', { name: '일괄 작업' })).toBe(bar)
  await waitFor(() => expect(screen.getByTestId('drive-bulk-status')).toHaveTextContent('선택 1개, 일괄 작업 사용 가능'))
  expect(bar.contains(screen.getByTestId('drive-bulk-status'))).toBe(false)
})
