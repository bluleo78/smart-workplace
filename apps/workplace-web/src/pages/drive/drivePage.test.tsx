// 드라이브 공간 화면(DrivePage) — 화면 컴포넌트 테스트(WP-971, WP-984).
// 목록 열·폴더 만들기/이름 변경·업로드(여러 개·실패 사유·취소·사용량 갱신)·휴지통·이 폴더 거르기(WP-1356)·헤더 경로·
// 찾을 수 없는 공간·폴더 이동 창·썸네일 404 캐시·전환 중 목록 유지는 브라우저 없이 판정되므로
// e2e/pages/drive/drive.spec.ts·drive-list-columns.spec.ts·drive-upload-failure-reason.spec.ts·drive-realtime.spec.ts 에서 옮겼다
// (헤더 검색·AI Overview 는 WP-1356 에서 상단 통합 검색으로 옮겨 지웠다).
// 화면 배선(라우트 → 페이지 → API)·호버/포커스 노출·토스트 겹침 같은 기하는 drive.spec.ts 의 E2E 가 지킨다.
// DrivePage 만 renderScreen 으로 띄운다(testkit-b6 renderDrivePage — 풀페이지 라우트) — 사용량 갱신처럼 사이드바가 필요한 판정만 DriveSidebar 를 함께 띄운다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import { toast } from 'sonner'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { DriveSidebar } from '@/components/drive/DriveSidebar'
import { DriveUploadPanelHost } from '@/components/drive/upload/DriveUploadPanelHost'
import { closeSearchPalette, searchPaletteSession } from '@/components/search/searchPaletteStore'
import { SearchTrigger } from '@/components/search/SearchTrigger'
import { driveKeys } from '@/hooks/queries/driveKeys'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { DRAG_MOVE_TOAST_ID, forgetDragMove, rememberDragMove } from '@/lib/driveDnd'
import { formatFileSize } from '@/lib/formatters'
import { DrivePage } from '@/pages/drive/DrivePage'
import { DRIVE_ROW_HIGHLIGHT_MS } from '@/pages/drive/useDriveRowHighlight'
import { keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { currentScreenContext, withScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { API, driveBaseHandlers, fileSideHandlers, manyMeetingNotes, renderDrivePage, spyScrollIntoView } from '@/test/kits/drive/testkit-b6'
import { clickRetryAndExpectErrorKept, gate, showElementsWithin } from '@/test/loadErrorRetry'
import { emptySearchHandlers } from '@/test/msw/searchHandlers'
import { controlOnline, pausedStatuses } from '@/test/offline'
import { recordAnnouncements } from '@/test/recordAnnouncements'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'
import type { BulkSelection, DriveFile, DriveFolder } from '@/types/drive'

import { createFile, createFolder, createSpace, makeTrashList } from '../../../e2e/factories/drive.factory'

/** 실제 시간을 ms 만큼 act 안에서 흘려 보낸다 — 뒤따르는 갱신·타이머까지 반영한 뒤 판정하려는 것. */
async function flush(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

const SPACE_ID = 1

type Items = { folders: DriveFolder[]; files: DriveFile[] }

/** 공간 화면을 띄우고 첫 목록(또는 빈 폴더 안내)이 그려질 때까지 기다린다. */
async function openDrive(items: Items | ((url: URL) => Items), extra: Parameters<typeof renderDrivePage>[1] = {}) {
  const view = renderDrivePage(SPACE_ID, { ...extra, handlers: [...(extra.handlers ?? []), ...driveBaseHandlers({ items })] })
  await screen.findByTestId('drive-page', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return view
}

/** 숨은 파일 입력에 파일을 넣는다(업로드 버튼이 여는 input[multiple]). */
function chooseFiles(files: File[]) {
  fireEvent.change(screen.getByTestId('file-input'), { target: { files } })
}

/** 파일 한 개를 목록 영역에 놓는다 — readDroppedTree 가 읽는 webkitGetAsEntry 엔트리만 흉내 낸다. */
function dropFile() {
  fireEvent.drop(screen.getByTestId('drive-dropzone'), {
    dataTransfer: {
      items: [{ webkitGetAsEntry: () => ({ isFile: true, isDirectory: false, name: 'a.txt', file: (cb: (f: File) => void) => cb(new File(['x'], 'a.txt')) }) }],
    },
  })
}

/** 행(listitem)을 이름으로 찾는다. */
async function rowOf(name: string) {
  return (await screen.findByText(name)).closest('li') as HTMLElement
}

/** 행 ⋯ 더보기를 열고 항목을 고른다 — ⋯ 는 hover 때만 보이지만(E2E @input) DOM 에는 있어 바로 누른다. */
async function pickRowMenu(user: ReturnType<typeof renderScreen>['user'], name: string, item: string) {
  const row = await rowOf(name)
  await user.click(within(row).getByRole('button', { name: /더보기/ }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

describe('목록 열', () => {
  // #799: 이름/크기/수정일 3열 헤더는 정렬 없는 레이블(버튼 아님), 폴더 크기는 「—」, 파일은 formatFileSize·formatDateOnly.
  test('공간 목록 — 3열 헤더와 폴더·파일 행의 크기/수정일 값', async () => {
    const folder = createFolder({ id: 10, name: '문서함', updatedAt: '2026-03-05T00:00:00Z' })
    const file = createFile({ id: 20, name: '2026년_3분기_실적보고서.pdf', sizeBytes: 15_728_640, mimeType: 'application/pdf', category: 'PDF', updatedAt: '2026-08-21T03:15:00Z' })
    await openDrive({ folders: [folder], files: [file] })
    const header = screen.getByTestId('drive-column-header')
    for (const label of ['이름', '크기', '수정일']) expect(within(header).getByText(label)).toBeInTheDocument()
    expect(within(header).queryAllByRole('button')).toHaveLength(0)
    const folderRow = await rowOf('문서함')
    expect(within(folderRow).getByText('—')).toBeInTheDocument()
    expect(within(folderRow).getByText('2026-03-05')).toBeInTheDocument()
    const fileRow = await rowOf('2026년_3분기_실적보고서.pdf')
    expect(within(fileRow).getByText('15.0 MB')).toBeInTheDocument()
    expect(within(fileRow).getByText('2026-08-21')).toBeInTheDocument()
  })

  // WP-3160: 크기·수정일 값은 화면낭독기에 열 이름과 함께 읽힌다(SC 1.3.1) — 문구는 보이는 머리글과 같아야 한다.
  test('파일 행의 크기·수정일 값에 머리글과 같은 열 이름이 붙는다(0바이트도), 이름 단추의 접근 이름은 그대로', async () => {
    const file = createFile({ id: 20, name: 'memo.txt', sizeBytes: 15_728_640, updatedAt: '2026-08-21T03:15:00Z' })
    const empty = createFile({ id: 21, name: 'empty.txt', sizeBytes: 0, updatedAt: '2026-08-22T03:15:00Z' })
    await openDrive({ folders: [], files: [file, empty] })
    const [, , , size, updated] = [...screen.getByTestId('drive-column-header').children].map((c) => c.textContent)
    const row = await rowOf('memo.txt')
    expect(within(row).getByText('15.0 MB')).toHaveTextContent(`${size} 15.0 MB`)
    expect(within(row).getByText('2026-08-21')).toHaveTextContent(`${updated} 2026-08-21`)
    expect(within(row).getByText(size!)).toHaveClass('sr-only')
    expect(within(row).getByText(updated!)).toHaveClass('sr-only')
    expect(within(row).getByRole('button', { name: 'memo.txt' })).toBeInTheDocument()
    expect(within(await rowOf('empty.txt')).getByText(formatFileSize(0))).toHaveTextContent(`${size} ${formatFileSize(0)}`)
  })

  // WP-3160: 폴더의 「—」는 화면낭독기에 기호가 아니라 「크기 없음」으로 읽힌다.
  test('폴더 행은 「크기 없음」과 「수정일 …」로 읽히고, 보이는 「—」는 낭독에서 빠진다', async () => {
    await openDrive({ folders: [createFolder({ id: 10, name: '문서함', updatedAt: '2026-03-05T00:00:00Z' })], files: [] })
    const row = await rowOf('문서함')
    const dash = within(row).getByText('—')
    expect(dash).toHaveAttribute('aria-hidden', 'true')
    expect(dash.parentElement).toHaveTextContent('크기 없음')
    expect(within(row).getByText('없음')).toHaveClass('sr-only')
    expect(within(row).getByText('2026-03-05')).toHaveTextContent('수정일 2026-03-05')
  })
})

describe('이 폴더 거르기 (WP-1356)', () => {
  const items = {
    folders: [createFolder({ id: 10, name: '문서함' }), createFolder({ id: 11, name: 'Report 보관' })],
    files: [createFile({ id: 20, name: 'report-final.PDF' }), createFile({ id: 21, name: '예산안.xlsx' })],
  }

  afterEach(() => closeSearchPalette())

  // 헤더의 「이 공간에서 검색」은 없어지고, 목록 위 깔때기 칸이 지금 폴더 항목을 이름으로(대소문자 무시) 좁히며 「N개 중 M개」를 알린다.
  test('헤더 검색칸이 없고, 거르기를 치면 이름이 맞는 폴더·파일만 남고 남은 수가 보인다', async () => {
    const { user } = await openDrive(items)
    await screen.findByText('예산안.xlsx')
    expect(screen.queryByLabelText('파일명 및 콘텐츠 검색')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('이 공간에서 검색...')).not.toBeInTheDocument()
    const input = screen.getByTestId('drive-filter-input')
    expect(input).toHaveAttribute('placeholder', '이름')
    expect(input).toHaveAccessibleName('이 폴더 거르기')
    // 거르기 글자가 없으면 남은 수도 없다.
    expect(screen.queryByTestId('drive-filter-count')).not.toBeInTheDocument()

    await user.click(input)
    await user.paste('REPORT')
    expect(screen.getByTestId('drive-filter-count')).toHaveTextContent('4개 중 2개')
    expect(screen.getByTestId('drive-filter-count')).toHaveAttribute('role', 'status')
    expect(screen.getByText('Report 보관')).toBeInTheDocument()
    expect(screen.getByText('report-final.PDF')).toBeInTheDocument()
    expect(screen.queryByText('문서함')).not.toBeInTheDocument()
    expect(screen.queryByText('예산안.xlsx')).not.toBeInTheDocument()

    // 전체 선택은 보이는 항목만 고른다 — 숨은 항목이 일괄 이동·삭제에 섞이지 않게.
    await user.click(screen.getByRole('checkbox', { name: '전체 선택' }))
    expect(within(screen.getByTestId('bulk-toolbar')).getByText('선택 2개')).toBeInTheDocument()

    await user.clear(input)
    expect(await screen.findByText('예산안.xlsx')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-filter-count')).not.toBeInTheDocument()
  })

  // 0건이면 「조건에 맞는 항목이 없습니다」 + 필터 지우기 + 「드라이브 전체에서 찾기」 — 누르면 상단 검색을 그 검색어로 드라이브 탭에서 연다.
  test('맞는 항목이 없으면 드라이브 전체에서 찾기가 상단 검색을 그 검색어·드라이브 탭으로 연다', async () => {
    const { user } = await openDrive(items)
    await screen.findByText('예산안.xlsx')
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('회의록')
    const empty = await screen.findByTestId('drive-filter-empty')
    // WP-1924: 필터 0건 빈 상태도 공용 규격(제목 14px 500, 600 아님).
    expect(within(empty).getByText('조건에 맞는 항목이 없습니다')).toHaveClass('text-sm', 'font-medium')
    expect(within(empty).getByText('조건에 맞는 항목이 없습니다')).not.toHaveClass('font-semibold')
    expect(screen.getByTestId('drive-filter-count')).toHaveTextContent('4개 중 0개')
    // 빈 폴더 안내(업로드 권유)와 섞이지 않는다 — 폴더는 비어 있지 않다.
    expect(screen.queryByTestId('drive-empty-folder')).not.toBeInTheDocument()

    expect(searchPaletteSession()).toBeNull()
    await user.click(within(empty).getByRole('button', { name: '드라이브 전체에서 찾기' }))
    expect(searchPaletteSession()).toMatchObject({ q: '회의록', app: 'drive' })

    // 필터 지우기 — 목록이 돌아온다.
    await user.click(within(empty).getByRole('button', { name: '필터 지우기' }))
    expect(screen.getByTestId('drive-filter-input')).toHaveValue('')
    expect(await screen.findByText('예산안.xlsx')).toBeInTheDocument()
  })

  // 한 글자는 상단 검색이 찾지 않는 길이라 「드라이브 전체에서 찾기」를 두지 않는다(필터 지우기만).
  test('거르기가 한 글자면 드라이브 전체에서 찾기가 없다', async () => {
    const { user } = await openDrive(items)
    await screen.findByText('예산안.xlsx')
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('Z')
    const empty = await screen.findByTestId('drive-filter-empty')
    expect(within(empty).queryByRole('button', { name: '드라이브 전체에서 찾기' })).not.toBeInTheDocument()
    expect(within(empty).getByRole('button', { name: '필터 지우기' })).toBeInTheDocument()
  })

  // 거르기는 지금 폴더에 대한 것 — 하위 폴더로 들어가면 비워져 그 폴더의 모든 항목이 보인다.
  test('폴더를 옮기면 거르기가 비워진다', async () => {
    const byFolder = (url: URL) =>
      url.searchParams.get('parentId') === '10' ? { folders: [], files: [createFile({ id: 31, name: 'inner.txt', folderId: 10 })] } : items
    const { user } = await openDrive(byFolder, {
      handlers: [http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }]))],
    })
    await screen.findByText('예산안.xlsx')
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('문서')
    await user.click(screen.getByRole('button', { name: '문서함' }))
    expect(await screen.findByText('inner.txt')).toBeInTheDocument()
    expect(screen.getByTestId('drive-filter-input')).toHaveValue('')
    expect(screen.queryByTestId('drive-filter-count')).not.toBeInTheDocument()
  })
})

describe('전환 중 목록 유지', () => {
  // WP-63: 같은 공간에서 폴더를 바꾸면 새 목록이 오기 전까지 이전 목록을 유지하고 빈 폴더 문구를 띄우지 않는다.
  test('폴더 전환 중에는 이전 목록을 유지하고 빈 폴더 문구를 숨긴다', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/items`, async ({ request }) => {
          if (new URL(request.url).searchParams.get('parentId') === '10') {
            await gate
            return HttpResponse.json({ folders: [], files: [createFile({ id: 31, name: 'inner.txt', folderId: 10 })] })
          }
          return HttpResponse.json({ folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'root.txt' })] })
        }),
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
      ],
    })
    await screen.findByText('root.txt')
    await user.click(screen.getByRole('button', { name: '문서' }))
    expect(screen.getByText('root.txt')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-empty-folder')).not.toBeInTheDocument()
    release()
    expect(await screen.findByText('inner.txt')).toBeInTheDocument()
    expect(screen.queryByText('root.txt')).not.toBeInTheDocument()
  })

  // WP-63: 다른 공간으로 가면 새 공간 응답 전에도 이전 공간 파일을 보이지 않는다.
  test('공간 전환 중에는 이전 공간 파일이 보이지 않는다', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const spaces = [createSpace({ id: 1 }), createSpace({ id: 2, name: '두번째' })]
    const { user } = renderDrivePage(SPACE_ID, {
      extra: <DriveSidebar />,
      handlers: [
        http.get(`${API}/spaces/2/items`, async () => {
          await gate
          return HttpResponse.json({ folders: [], files: [createFile({ id: 41, name: 'space2.txt' })] })
        }),
        ...driveBaseHandlers({ spaces, items: { folders: [], files: [createFile({ id: 40, name: 'space1.txt' })] } }),
      ],
    })
    expect(await screen.findByText('space1.txt', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await user.click(within(screen.getByTestId('drive-space-list')).getByText('두번째'))
    await waitFor(() => expect(screen.queryByText('space1.txt')).not.toBeInTheDocument())
    release()
    expect(await screen.findByText('space2.txt')).toBeInTheDocument()
  })
})

describe('폴더 만들기·이름 변경', () => {
  // 새 폴더 대화상자 — 빈 이름은 요청 없이 인라인 오류, 입력하면 오류가 사라지고 「만들기」로 POST(이름 그대로) 뒤 목록에 반영(#360·#635).
  test('새 폴더 — 빈 이름은 인라인 오류·요청 없음, 이름을 넣어 만들면 POST name 이 가고 목록에 보인다', async () => {
    const state: Items = { folders: [], files: [] }
    const posts: unknown[] = []
    const { user } = await openDrive(() => state, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, async ({ request }) => {
          posts.push(await request.json())
          const folder = createFolder({ name: '문서' })
          state.folders = [folder]
          return HttpResponse.json(folder, { status: 201 })
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    expect(await screen.findByTestId('folder-name-confirm')).toHaveTextContent('만들기')
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent('폴더 이름을 입력해 주세요.')
    expect(screen.getByTestId('folder-name-input')).toBeInTheDocument()
    expect(posts).toHaveLength(0)

    await user.click(screen.getByTestId('folder-name-input'))
    await user.paste('문서')
    expect(screen.queryByTestId('folder-name-error')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByRole('button', { name: '문서' })).toBeInTheDocument()
    expect(posts).toEqual([{ parentId: null, name: '문서' }])
  })

  // WP-3640 리뷰: 화면은 공간이 바뀌어도 다시 마운트되지 않는다 — 창이 남으면 「만들기」가 옮겨 간 공간에 폴더를 만든다.
  test('새 폴더 이름을 적다가 상단 검색으로 다른 공간의 폴더에 가면 창이 닫혀 있고 만들기 요청이 없다', async () => {
    const posts: string[] = []
    const spaces = [createSpace({ id: 1 }), createSpace({ id: 2, name: '두번째' })]
    const hit = { kind: 'FOLDER', id: 12, spaceId: 2, spaceName: '두번째', folderId: null, name: '계획', mimeType: null, folderPath: '', snippet: null }
    const { user, location } = renderDrivePage(SPACE_ID, {
      // 앱 셸의 상단 틀처럼 모달의 body 차단 밖(pointer-events-auto)에 둔다.
      extra: <div style={{ pointerEvents: 'auto' }}><SearchTrigger /></div>,
      handlers: [
        http.post(`${API}/spaces/:id/folders`, ({ params }) => {
          posts.push(String(params.id))
          return HttpResponse.json(createFolder({ name: '적던 이름' }), { status: 201 })
        }),
        http.get('/api/v1/search/drive', () => HttpResponse.json({ items: [hit], hasMore: false })),
        http.get(`${API}/folders/12/path`, () => HttpResponse.json([{ id: 12, name: '계획' }])),
        ...driveBaseHandlers({ spaces, items: { folders: [], files: [] } }),
        ...emptySearchHandlers(),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '새 폴더' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('적던 이름')

    await user.click(screen.getByTestId('global-search-toggle'))
    await user.click(await screen.findByTestId('global-search-input'))
    await user.paste('계획')
    await user.click(await screen.findByRole('option', { name: /계획/ }))

    await waitFor(() => expect(location()).toBe('/drive/spaces/2?folderId=12'))
    await waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())
    expect(posts).toEqual([])
  })

  // #116·WP-1389: 서버 400(공백 이름 @NotBlank) 사유를 대화상자 안 인라인으로 보인다 — 공백만 있어도 클라이언트는 그대로 보내고, 닫지 않는다.
  test('폴더 생성 400 — 대화상자를 유지하고 서버 사유를 인라인으로 보인다', async () => {
    let posts = 0
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, () => {
          posts++
          return HttpResponse.json({ status: 400, error: 'Bad Request', message: '폴더 이름은 비어 있을 수 없습니다' }, { status: 400 })
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('   ')
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent('폴더 이름은 비어 있을 수 없습니다')
    expect(screen.getByTestId('folder-name-input')).toHaveValue('   ')
    expect(posts).toBeGreaterThan(0)
  })

  // WP-1389: 409 중복 — 인라인 오류·입력 유지, 고치면 오류가 사라지고 다시 만들면 닫힌다.
  test('폴더 생성 409 중복 — 인라인 오류, 입력 유지, 고치면 오류가 사라지고 다시 만들면 닫힌다', async () => {
    const posts: { name: string }[] = []
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, async ({ request }) => {
          posts.push((await request.json()) as { name: string })
          if (posts.length === 1) {
            return HttpResponse.json({ status: 409, message: "같은 폴더에 이미 '망고폴더' 이름이 있습니다." }, { status: 409 })
          }
          return HttpResponse.json(createFolder({ id: 77, name: posts[1].name }))
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('망고폴더')
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent("같은 폴더에 이미 '망고폴더' 이름이 있습니다.")
    expect(screen.getByTestId('folder-name-input')).toHaveValue('망고폴더')
    await user.type(screen.getByTestId('folder-name-input'), '2')
    expect(screen.queryByTestId('folder-name-error')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('folder-name-confirm'))
    await waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())
    expect(posts[1].name).toBe('망고폴더2')
  })

  // WP-1389: 이름 변경 모드도 서버 409 를 인라인으로.
  test('폴더 이름 변경 409 — 인라인 오류로 대화상자 유지', async () => {
    const folder = createFolder({ id: 10, name: '문서' })
    const { user } = await openDrive({ folders: [folder], files: [] }, {
      handlers: [
        http.patch(`${API}/folders/10`, () =>
          HttpResponse.json({ status: 409, message: "같은 폴더에 이미 '보관함' 이름이 있습니다." }, { status: 409 })),
      ],
    })
    await pickRowMenu(user, '문서', '이름 변경')
    const input = await screen.findByTestId('folder-name-input')
    await user.clear(input)
    await user.type(input, '보관함')
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent("이미 '보관함'")
    expect(screen.getByTestId('folder-name-input')).toHaveValue('보관함')
  })

  // WP-1389: 요청 중 연타해도 요청은 하나.
  test('폴더 생성 요청 중 확인을 두 번 눌러도 요청은 하나', async () => {
    let posts = 0
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, async () => {
          posts++
          await delay(150)
          return HttpResponse.json(createFolder({ id: 78, name: '문서' }))
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('문서')
    const confirm = screen.getByTestId('folder-name-confirm')
    await user.click(confirm)
    await user.click(confirm)
    await waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())
    expect(posts).toBe(1)
  })

  // WP-1389: 요청 중 취소하고 다시 열면 — 새 대화상자는 잠기지 않고, 앞 요청의 거절이 새 대화상자에 뜨거나 입력을 지우지 않는다.
  test('폴더 생성 요청 중 취소 뒤 다시 열면 확인 가능하고 앞 요청 결과가 새 대화상자를 건드리지 않는다', async () => {
    let posts = 0
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, async () => {
          posts++
          await delay(200)
          return HttpResponse.json({ status: 409, message: "같은 폴더에 이미 '문서' 이름이 있습니다." }, { status: 409 })
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('문서')
    await user.click(screen.getByTestId('folder-name-confirm'))
    await user.click(screen.getByTestId('folder-name-cancel'))
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('새 이름')
    expect(screen.getByTestId('folder-name-confirm')).toBeEnabled()
    // 앞 요청이 끝날 때까지 기다린 뒤에도 새 대화상자는 그대로다.
    await waitFor(() => expect(posts).toBe(1))
    await delay(300)
    expect(screen.queryByTestId('folder-name-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-name-input')).toHaveValue('새 이름')
  })

  // #135·#360·#635: ⋯ → 이름 변경 — 현재 이름이 미리 채워지고, 지우면 인라인 오류(요청 없음), 바꾸면 「이름 변경」으로 PATCH 뒤 목록 반영.
  test('폴더 이름 변경 — 현재 이름 사전 입력, 빈 이름 인라인 오류, 바꾸면 PATCH name 뒤 목록 반영', async () => {
    const folder = createFolder({ id: 10, name: '문서' })
    const state: Items = { folders: [folder], files: [] }
    const patches: unknown[] = []
    const { user } = await openDrive(() => state, {
      handlers: [
        http.patch(`${API}/folders/10`, async ({ request }) => {
          const body = (await request.json()) as { name: string }
          patches.push(body)
          state.folders = [{ ...folder, name: body.name }]
          return HttpResponse.json(state.folders[0])
        }),
      ],
    })
    await pickRowMenu(user, '문서', '이름 변경')
    // 라벨로 찾아 라벨 연결도 함께 본다(WP-2738).
    const input = await screen.findByLabelText('폴더 이름')
    expect(input).toHaveValue('문서')
    await user.clear(input)
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toBeInTheDocument()
    expect(patches).toHaveLength(0)

    await user.click(input)
    await user.paste('보관함')
    expect(screen.getByTestId('folder-name-confirm')).toHaveTextContent('이름 변경')
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByRole('button', { name: '보관함' })).toBeInTheDocument()
    expect(patches).toEqual([{ name: '보관함' }])
  })

  // WP-2738: 이름 칸에 placeholder 만 있어 입력을 시작하면 칸의 이름이 사라졌다 — 보이는 라벨 「폴더 이름」이 칸에 붙고, 오류 문단이 칸과 이어진다.
  test('새 폴더 — 이름 입력 칸에 보이는 라벨 「폴더 이름」이 있고 오류 문단과 이어진다', async () => {
    const { user } = await openDrive({ folders: [], files: [] })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    const input = await screen.findByTestId('folder-name-input')
    expect(screen.getByLabelText('폴더 이름')).toBe(input)
    await user.click(screen.getByTestId('folder-name-confirm'))
    const error = await screen.findByTestId('folder-name-error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-describedby', error.id)
  })

  // WP-2956: 오류 문구가 떠도 초점이 「만들기」 버튼에 남아 바로 고쳐 쓸 수 없었다 — 오류를 세울 때 이름 칸으로 초점을 옮긴다.
  test('새 폴더 — 빈 이름 오류가 뜨면 이름 칸에 초점이 있고, 글자를 치면 오류만 사라지고 초점은 그대로다', async () => {
    const { user } = await openDrive({ folders: [], files: [] })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toBeInTheDocument()
    expect(screen.getByTestId('folder-name-input')).toHaveFocus()
    await user.keyboard('문')
    expect(screen.queryByTestId('folder-name-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-name-input')).toHaveFocus()
    expect(screen.getByTestId('folder-name-input')).toHaveValue('문')
  })

  test('새 폴더 — Enter 로 빈 이름을 제출해도 오류와 함께 초점이 이름 칸에 머문다', async () => {
    const { user } = await openDrive({ folders: [], files: [] })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('folder-name-error')).toBeInTheDocument()
    expect(screen.getByTestId('folder-name-input')).toHaveFocus()
  })

  test('새 폴더 — 공백 이름이 서버 400 으로 거절되면 인라인 오류와 함께 이름 칸에 초점이 간다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, () =>
          HttpResponse.json({ status: 400, error: 'Bad Request', message: '폴더 이름은 비어 있을 수 없습니다' }, { status: 400 }),
        ),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('   ')
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toHaveTextContent('폴더 이름은 비어 있을 수 없습니다')
    expect(screen.getByTestId('folder-name-input')).toHaveFocus()
  })

  test('이름 변경 — 빈 이름 오류가 뜨면 이름 칸에 초점이 간다', async () => {
    const { user } = await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [] })
    await pickRowMenu(user, '문서', '이름 변경')
    const input = await screen.findByLabelText('폴더 이름')
    await user.clear(input)
    await user.click(screen.getByTestId('folder-name-confirm'))
    expect(await screen.findByTestId('folder-name-error')).toBeInTheDocument()
    expect(input).toHaveFocus()
  })

  // 요청이 늦게 실패하는 사이 대화상자를 닫으면(회차가 바뀌면) 닫힌 입력에 초점을 주지 않고 오류도 세우지 않는다.
  test('새 폴더 — 실패 응답이 오기 전에 대화상자를 닫으면 초점을 옮기지 않는다', async () => {
    let fail = () => {}
    const gate = new Promise<void>((resolve) => { fail = resolve })
    // 실패 응답을 실제로 돌려준 때 — 고정 대기만으로는 응답이 늦으면 「초점 없음」이 거짓으로 통과한다.
    let responded = () => {}
    const sent = new Promise<void>((resolve) => { responded = resolve })
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders`, async () => {
          await gate
          responded()
          return HttpResponse.json({ status: 400, message: '거절' }, { status: 400 })
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    await user.click(await screen.findByTestId('folder-name-input'))
    await user.paste('   ')
    await user.click(screen.getByTestId('folder-name-confirm'))
    await user.click(screen.getByTestId('folder-name-cancel'))
    await waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())
    const focusSpy = vi.spyOn(HTMLInputElement.prototype, 'focus')
    try {
      fail()
      await sent
      // 응답이 axios·catch 분기까지 흘러갈 틈 — 응답을 보낸 뒤라 이 대기는 「늦게 와서 못 본」 경우를 만들지 않는다.
      await new Promise((r) => setTimeout(r, 100))
      expect(focusSpy).not.toHaveBeenCalled()
    } finally {
      // 단언이 깨져도 공유 prototype 의 스파이가 다음 테스트로 새지 않게 늘 푼다.
      focusSpy.mockRestore()
    }
  })
})

describe('업로드', () => {
  // #260·#589·WP-1531: 빈 폴더 안내(제목·설명) → 파일 여러 개를 고르면 파일마다 POST 1건씩(각 1개 파일), 패널 「2개 업로드 완료」·목록 반영.
  test('빈 폴더 안내가 보이고, 파일 여러 개를 고르면 하나씩 업로드해 패널에 완료가 보이고 목록에 보인다', async () => {
    const state: Items = { folders: [], files: [] }
    // 요청마다 실린 파일 파트 수 — jsdom File 은 MSW(undici)로 넘어가며 파일명이 「blob」으로 바뀌어, 이름은 요청 순서로 돌려준다.
    const partsPerRequest: number[] = []
    const names = ['one.txt', 'two.txt']
    await openDrive(() => state, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async ({ request }) => {
          partsPerRequest.push([...(await request.text()).matchAll(/name="file"/g)].length)
          const file = createFile({ id: 20 + state.files.length, name: names[state.files.length] })
          state.files = [...state.files, file]
          return HttpResponse.json(file, { status: 201 })
        }),
      ],
    })
    const empty = await screen.findByTestId('drive-empty-folder')
    expect(within(empty).getByText('이 폴더는 비어 있습니다')).toBeInTheDocument()
    expect(within(empty).getByText('파일을 업로드하거나 새 폴더를 만들어보세요')).toBeInTheDocument()
    // WP-1924: 빈 상태 규격 — 아이콘 40px, 제목 14px medium, 본문 12px muted, CTA 는 outline sm 버튼.
    const icon = empty.querySelector('svg')
    expect(icon).toHaveClass('h-10', 'w-10')
    expect(icon).not.toHaveClass('h-12')
    expect(within(empty).getByText('이 폴더는 비어 있습니다')).toHaveClass('text-sm', 'font-medium')
    expect(within(empty).getByText('이 폴더는 비어 있습니다')).not.toHaveClass('font-semibold')
    expect(within(empty).getByText('파일을 업로드하거나 새 폴더를 만들어보세요')).toHaveClass('text-xs', 'text-muted-foreground')
    // WP-2600: 빈 폴더 안내 설명 아래에 파일당 상한을 같은 규격(12px muted)으로 보인다.
    const emptyLimit = within(empty).getByTestId('drive-empty-upload-limit')
    expect(emptyLimit).toHaveTextContent('파일당 최대 1 GB')
    expect(emptyLimit).toHaveClass('text-xs', 'text-muted-foreground')
    expect(within(empty).getByTestId('drive-empty-upload').tagName).toBe('BUTTON')
    expect(screen.getByTestId('file-input')).toHaveAttribute('multiple')

    chooseFiles([new File(['one'], 'one.txt', { type: 'text/plain' }), new File(['two'], 'two.txt', { type: 'text/plain' })])
    const panel = await screen.findByTestId('drive-upload-panel')
    expect(await within(panel).findByText('2개 업로드 완료')).toBeInTheDocument()
    expect(await screen.findByText('one.txt')).toBeInTheDocument()
    expect(screen.getByText('two.txt')).toBeInTheDocument()
    expect(partsPerRequest).toEqual([1, 1])
  })

  // WP-1531: 성공·실패 요약 토스트는 없앴다 — 결과는 패널 하나에만 보인다.
  test('요약 토스트가 뜨지 않는다', async () => {
    let n = 0
    await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => {
          n += 1
          return n === 1 ? HttpResponse.json({ status: 500, message: '저장하지 못했습니다' }, { status: 500 }) : HttpResponse.json(createFile({ id: 40 + n }), { status: 201 })
        }),
      ],
    })
    chooseFiles([new File(['a'], 'a.txt', { type: 'text/plain' }), new File(['b'], 'b.txt', { type: 'text/plain' })])
    expect(await within(await screen.findByTestId('drive-upload-panel')).findByText('1개 완료 · 1개 실패')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0)
  })

  // 단건·다중 모두 서버 실패 사유는 패널의 그 파일 행에 보인다(토스트 아님).
  test('업로드 400 — 단건·다중 모두 서버 사유를 패널 실패 행에 보인다', async () => {
    let reply = '파일을 업로드할 수 없습니다'
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [http.post(`${API}/spaces/${SPACE_ID}/files`, () => HttpResponse.json({ status: 400, message: reply }, { status: 400 }))],
    })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    const row = await screen.findByTestId('drive-upload-row')
    expect(row).toHaveAttribute('data-status', 'failed')
    expect(within(row).getByText('memo.txt')).toBeInTheDocument()
    expect(within(row).getByText('파일을 업로드할 수 없습니다')).toHaveClass('text-destructive')
    expect(within(row).getByTestId('drive-upload-retry')).toBeInTheDocument()
    await user.click(screen.getByTestId('drive-upload-panel-close'))
    await waitFor(() => expect(screen.queryByTestId('drive-upload-panel')).not.toBeInTheDocument())

    reply = '이미지 파일은 최대 10MB까지 업로드할 수 있습니다: big.png'
    chooseFiles([new File(['x'], 'a.png', { type: 'image/png' }), new File(['y'], 'b.png', { type: 'image/png' })])
    expect(await within(await screen.findByTestId('drive-upload-panel')).findByText('0개 완료 · 2개 실패')).toBeInTheDocument()
    expect(screen.getAllByText(/이미지 파일은 최대 10MB/)).toHaveLength(2)
  })

  // WP-1519·WP-1531: 상한을 넘는 파일은 요청 없이 패널 실패 행(「{종류} {상한} 초과」), 다시 시도는 없다.
  test('크기 초과 파일은 요청 없이 패널 실패 행으로 보이고 다시 시도가 없다', async () => {
    let posts = 0
    await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => {
          posts += 1
          return HttpResponse.json(createFile(), { status: 201 })
        }),
      ],
    })
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' })
    Object.defineProperty(big, 'size', { value: 1024 * 1024 * 1024 + 1 })
    chooseFiles([big])
    const row = await screen.findByTestId('drive-upload-row')
    expect(row).toHaveAttribute('data-status', 'failed')
    expect(within(row).getByText(/파일당 최대 1 GB/)).toBeInTheDocument()
    expect(within(row).queryByTestId('drive-upload-retry')).not.toBeInTheDocument()
    expect(screen.queryByText(/파일 크기가 .* 초과합니다/)).not.toBeInTheDocument()
    expect(posts).toBe(0)
  })

  // #170: 업로드 중 버튼은 비활성 + 「업로드 중…」(진행률은 패널이 보인다), 끝나면 「업로드」로 돌아온다.
  test('업로드 중 버튼이 비활성·「업로드 중…」이고, 끝나면 다시 「업로드」', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
          await held
          return HttpResponse.json(createFile(), { status: 201 })
        }),
      ],
    })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    const btn = screen.getByTestId('drive-upload')
    await waitFor(() => expect(btn).toBeDisabled())
    expect(btn).toHaveTextContent(/^업로드 중…$/)
    expect(within(screen.getByTestId('drive-upload-panel')).getByText('업로드 0/1')).toBeInTheDocument()
    release()
    await waitFor(() => expect(btn).toHaveTextContent(/^업로드$/))
    expect(btn).toBeEnabled()
  })

  // WP-1531: 올리는 동안엔 빈 폴더 안내(「이 폴더는 비어 있습니다」·업로드 권유)를 그리지 않는다 — 곧 파일이 생길 폴더다.
  test('올리는 동안 빈 폴더 안내가 보이지 않는다', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
          await held
          return HttpResponse.json(createFile(), { status: 201 })
        }),
      ],
    })
    await screen.findByTestId('drive-empty-folder')
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(screen.queryByTestId('drive-empty-folder')).not.toBeInTheDocument())
    expect(screen.queryByTestId('drive-empty-upload')).not.toBeInTheDocument()
    release()
    await waitFor(() => expect(screen.getByTestId('drive-upload')).toHaveTextContent(/^업로드$/))
  })

  // #658·WP-1531: 업로드 중 패널의 「모두 취소」 — 요청을 끊고 패널에 취소 문구(토스트 없음), 버튼 복원, 목록에 파일이 생기지 않는다.
  test('업로드 중 패널에서 취소하면 요청이 중단되고 목록에 추가되지 않는다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        // 응답을 보내지 않는다 — 업로드는 취소(AbortController)로만 끝난다.
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => new Promise<Response>(() => {})),
      ],
    })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    const btn = screen.getByTestId('drive-upload')
    await waitFor(() => expect(btn).toHaveTextContent('업로드 중…'))
    await user.click(screen.getByTestId('drive-upload-panel-cancel'))
    const panel = screen.getByTestId('drive-upload-panel')
    expect(await within(panel).findByText('업로드를 취소했습니다 · 0개 완료')).toBeInTheDocument()
    await waitFor(() => expect(btn).toHaveTextContent(/^업로드$/))
    expect(btn).toBeEnabled()
    expect(screen.queryByTestId('drive-upload-panel-cancel')).not.toBeInTheDocument()
    expect(screen.queryByText('업로드를 취소했습니다.')).not.toBeInTheDocument()
    expect(screen.queryByText('memo.txt')).not.toBeInTheDocument()
    // 취소한 패널은 저절로 닫히지 않고 ✕ 로 닫는다
    await user.click(within(panel).getByTestId('drive-upload-panel-close'))
    await waitFor(() => expect(screen.queryByTestId('drive-upload-panel')).not.toBeInTheDocument())
  })

  // WP-1531 Review Focus 2: 실패한 파일만 다시 올린다 — 요청 본문의 파일 내용으로 어떤 파일이 다시 갔는지 본다.
  test('실패가 섞이면 패널이 남고 다시 시도로 그 파일만 올라간다', async () => {
    const bodies: string[] = []
    let n = 0
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async ({ request }) => {
          const text = await request.text()
          bodies.push(text.includes('AAA-content') ? 'a' : text.includes('BBB-content') ? 'b' : '?')
          n += 1
          // 첫 요청(a.txt)만 500, 그 뒤는 201
          return n === 1
            ? HttpResponse.json({ status: 500, message: '잠시 뒤 다시 시도해 주세요' }, { status: 500 })
            : HttpResponse.json(createFile({ id: 50 + n }), { status: 201 })
        }),
      ],
    })
    chooseFiles([new File(['AAA-content'], 'a.txt', { type: 'text/plain' }), new File(['BBB-content'], 'b.txt', { type: 'text/plain' })])
    const panel = await screen.findByTestId('drive-upload-panel')
    expect(await within(panel).findByText('1개 완료 · 1개 실패')).toBeInTheDocument()
    const row = within(panel).getByTestId('drive-upload-row')
    expect(within(row).getByText('a.txt')).toBeInTheDocument()
    expect(within(row).getByText('잠시 뒤 다시 시도해 주세요')).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: 'a.txt 다시 시도' }))
    expect(await within(panel).findByText('2개 업로드 완료')).toBeInTheDocument()
    expect(bodies).toEqual(['a', 'b', 'a'])
  })

  // WP-1531: 패널은 페이지가 갖는다 — 올리는 중 다른 폴더로 옮겨도 남고, 파일은 시작한 폴더(10)로 올라간다.
  // 하위 폴더 파일(sub/b.txt)은 옮긴 뒤에야 resolveFolder 가 돌므로, 그 부모가 지금 폴더(11)가 아닌 시작 폴더(10)인지로 루트 고정을 본다.
  test('올리는 중 다른 폴더로 옮겨도 패널이 남고 파일은 원래 폴더로 올라간다', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const folderIds: Array<string | null> = []
    const resolves: unknown[] = []
    const { user, location } = await openDrive(
      (url) => (url.searchParams.get('parentId') === '10' ? { folders: [createFolder({ id: 11, name: '하위' })], files: [] } : { folders: [], files: [] }),
      {
        search: '?folderId=10',
        handlers: [
          http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '시작' }])),
          http.get(`${API}/folders/11/path`, () => HttpResponse.json([{ id: 10, name: '시작' }, { id: 11, name: '하위' }])),
          http.post(`${API}/spaces/${SPACE_ID}/folders/resolve`, async ({ request }) => {
            resolves.push(await request.json())
            return HttpResponse.json(createFolder({ id: 99, name: 'sub' }))
          }),
          http.post(`${API}/spaces/${SPACE_ID}/files`, async ({ request }) => {
            const form = await request.formData()
            folderIds.push(form.get('folderId') as string | null)
            await held
            return HttpResponse.json(createFile(), { status: 201 })
          }),
        ],
      },
    )
    await screen.findByRole('button', { name: '하위' })
    // 놓은 것: 파일 a.txt + 폴더 sub(안에 b.txt)
    const fileEntry = (name: string) => ({ isFile: true, isDirectory: false, name, file: (cb: (f: File) => void) => cb(new File([name], name)) })
    let served = false
    const dirEntry = {
      isFile: false,
      isDirectory: true,
      name: 'sub',
      createReader: () => ({
        readEntries: (cb: (e: unknown[]) => void) => {
          const batch = served ? [] : [fileEntry('b.txt')]
          served = true
          cb(batch)
        },
      }),
    }
    fireEvent.drop(screen.getByTestId('drive-dropzone'), {
      dataTransfer: { items: [{ webkitGetAsEntry: () => fileEntry('a.txt') }, { webkitGetAsEntry: () => dirEntry }] },
    })
    await waitFor(() => expect(folderIds).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: '하위' }))
    await waitFor(() => expect(location()).toMatch(/folderId=11/))
    expect(screen.getByTestId('drive-upload-panel')).toBeInTheDocument()
    release()
    expect(await within(screen.getByTestId('drive-upload-panel')).findByText('2개 업로드 완료')).toBeInTheDocument()
    expect(resolves).toEqual([{ parentId: 10, name: 'sub' }])
    expect(folderIds).toEqual(['10', '99'])
  })

  // WP-1531 Review Focus 1: 올리는 중에 또 놓으면 첫 배치를 덮어쓰지 않고 막으며 끝난 뒤 다시 놓으라고 알린다.
  test('올리는 중에 파일을 놓으면 올리지 않고 끝난 뒤 다시 놓으라고 알린다', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let posts = 0
    await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
          posts += 1
          await held
          return HttpResponse.json(createFile(), { status: 201 })
        }),
      ],
    })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(posts).toBe(1))
    dropFile()
    expect(await screen.findByText('올리는 중인 파일이 끝난 뒤 다시 놓아 주세요.')).toBeInTheDocument()
    release()
    expect(await within(screen.getByTestId('drive-upload-panel')).findByText('1개 업로드 완료')).toBeInTheDocument()
    expect(posts).toBe(1)
  })

  // WP-1531 리뷰: 업로드가 끝나면 목록은 캐시 무효화로만 갱신한다 — 사용자가 골라 둔 선택은 풀지 않는다.
  test('업로드가 끝나도 골라 둔 선택이 풀리지 않고 목록은 갱신된다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 20, name: 'existing.pdf' })] }
    const { user } = await openDrive(() => state, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => {
          const file = createFile({ id: 21, name: 'memo.txt' })
          state.files = [...state.files, file]
          return HttpResponse.json(file, { status: 201 })
        }),
      ],
    })
    await user.click(await screen.findByRole('checkbox', { name: 'existing.pdf 선택' }))
    expect(within(screen.getByTestId('bulk-toolbar')).getByText('선택 1개')).toBeInTheDocument()
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    expect(await within(await screen.findByTestId('drive-upload-panel')).findByText('1개 업로드 완료')).toBeInTheDocument()
    expect(await screen.findByText('memo.txt')).toBeInTheDocument()
    expect(within(screen.getByTestId('bulk-toolbar')).getByText('선택 1개')).toBeInTheDocument()
  })

  // WP-1531 리뷰: 성공이 하나도 없어도 목록을 갱신한다 — 놓은 폴더 트리의 폴더(resolveFolder)는 이미 만들어졌을 수 있다.
  test('파일이 모두 실패해도 놓으며 만든 폴더는 목록에 보인다', async () => {
    const state: Items = { folders: [], files: [] }
    await openDrive(() => state, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/folders/resolve`, () => {
          const folder = createFolder({ id: 77, name: 'sub' })
          state.folders = [folder]
          return HttpResponse.json(folder)
        }),
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => HttpResponse.json({ status: 500, message: '저장하지 못했습니다' }, { status: 500 })),
      ],
    })
    await screen.findByTestId('drive-empty-folder')
    let served = false
    const dirEntry = {
      isFile: false,
      isDirectory: true,
      name: 'sub',
      createReader: () => ({
        readEntries: (cb: (e: unknown[]) => void) => {
          const batch = served ? [] : [{ isFile: true, isDirectory: false, name: 'b.txt', file: (f: (x: File) => void) => f(new File(['b'], 'b.txt')) }]
          served = true
          cb(batch)
        },
      }),
    }
    fireEvent.drop(screen.getByTestId('drive-dropzone'), { dataTransfer: { items: [{ webkitGetAsEntry: () => dirEntry }] } })
    expect(await within(await screen.findByTestId('drive-upload-panel')).findByText('0개 완료 · 1개 실패')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'sub' })).toBeInTheDocument()
  })

  // WP-1531 리뷰: 빈 폴더 안내는 지금 올리고 있는 그 폴더에서만 숨긴다 — 다른 빈 폴더는 평소처럼 안내한다.
  test('올리는 중 다른 빈 폴더로 옮기면 그 폴더의 빈 안내는 보인다', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const { user, location } = await openDrive(
      (url) => (url.searchParams.get('parentId') ? { folders: [], files: [] } : { folders: [createFolder({ id: 10, name: '빈폴더' })], files: [] }),
      {
        handlers: [
          http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '빈폴더' }])),
          http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
            await held
            return HttpResponse.json(createFile(), { status: 201 })
          }),
        ],
      },
    )
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(screen.getByTestId('drive-upload')).toBeDisabled())
    await user.click(await screen.findByRole('button', { name: '빈폴더' }))
    await waitFor(() => expect(location()).toMatch(/folderId=10/))
    expect(await screen.findByTestId('drive-empty-folder')).toBeInTheDocument()
    expect(screen.getByTestId('drive-upload')).toBeDisabled()
    release()
    await waitFor(() => expect(screen.getByTestId('drive-upload')).toBeEnabled())
  })

  // WP-1531 리뷰: 끝났을 때 갱신하는 목록은 지금 보는 공간이 아니라 업로드한 공간이다.
  test('올리는 중 다른 공간으로 옮겨도 끝나면 업로드한 공간의 목록이 갱신된다', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const space1: Items = { folders: [], files: [createFile({ id: 20, name: 'existing.pdf' })] }
    await openDrive((url) => (url.pathname.includes(`/spaces/${SPACE_ID}/`) ? space1 : { folders: [], files: [] }), {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
          await held
          const file = createFile({ id: 21, name: 'memo.txt' })
          space1.files = [...space1.files, file]
          return HttpResponse.json(file, { status: 201 })
        }),
      ],
    })
    await screen.findByText('existing.pdf')
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(screen.getByTestId('drive-upload')).toBeDisabled())
    // 다른 공간(99)으로 — 같은 DrivePage 가 주소만 바꿔 그린다.
    act(() => {
      window.history.pushState(null, '', '/drive/spaces/99')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.queryByText('existing.pdf')).not.toBeInTheDocument())
    release()
    expect(await within(await screen.findByTestId('drive-upload-panel')).findByText('1개 업로드 완료')).toBeInTheDocument()
    // 처음 공간으로 돌아오면(캐시가 아직 신선한 30초 안) 무효화된 목록을 다시 불러 새 파일이 보인다.
    act(() => {
      window.history.pushState(null, '', `/drive/spaces/${SPACE_ID}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByText('memo.txt')).toBeInTheDocument()
  })

  // WP-1531 리뷰: 접힘 상태는 배치마다 처음으로 — 새 업로드는 펼친 채 시작하고, 다시 시도(같은 배치)는 접힘을 지킨다.
  test('새 업로드는 패널을 펼친 채 시작하고, 다시 시도는 접힘을 유지한다', async () => {
    let n = 0
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
          n += 1
          if (n <= 2) return HttpResponse.json({ status: 500, message: '저장하지 못했습니다' }, { status: 500 })
          await held
          return HttpResponse.json(createFile(), { status: 201 })
        }),
      ],
    })
    chooseFiles([new File(['a'], 'a.txt', { type: 'text/plain' })])
    const panel = await screen.findByTestId('drive-upload-panel')
    await within(panel).findByText('0개 완료 · 1개 실패')
    await user.click(screen.getByTestId('drive-upload-panel-toggle'))
    expect(screen.getByTestId('drive-upload-panel-toggle')).toHaveAttribute('aria-expanded', 'false')
    // 다시 시도는 같은 배치 — 접힌 채로
    await user.click(within(panel).getByTestId('drive-upload-panel-toggle'))
    await user.click(within(panel).getByRole('button', { name: 'a.txt 다시 시도' }))
    await within(screen.getByTestId('drive-upload-panel')).findByText('0개 완료 · 1개 실패')
    await user.click(screen.getByTestId('drive-upload-panel-toggle'))
    expect(screen.getByTestId('drive-upload-panel-toggle')).toHaveAttribute('aria-expanded', 'false')
    // 새 배치는 펼친 채로 시작
    chooseFiles([new File(['b'], 'b.txt', { type: 'text/plain' })])
    await waitFor(() => expect(within(screen.getByTestId('drive-upload-panel')).getByText('업로드 0/1')).toBeInTheDocument())
    expect(screen.getByTestId('drive-upload-panel-toggle')).toHaveAttribute('aria-expanded', 'true')
    release()
    await within(screen.getByTestId('drive-upload-panel')).findByText('1개 업로드 완료')
  })

  // WP-1531: 패널(fixed)이 떠 있으면 목록 맨 아래에 패널 높이 + 여백만큼 공간을 둬 마지막 행이 가려지지 않게 한다.
  // jsdom 은 크기를 재지 못해 ResizeObserver 를 패널 높이 120px 로 알려 주는 가짜로 바꾼다(실제 겹침은 E2E @layout).
  test('패널이 보이는 동안 목록 아래에 패널 높이만큼 공간이 생기고, 닫으면 없어진다', async () => {
    class FixedHeightObserver {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(target: Element) {
        this.cb([{ target, borderBoxSize: [{ blockSize: 120, inlineSize: 320 }] } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FixedHeightObserver)
    try {
      const { user } = await openDrive({ folders: [], files: [] }, {
        handlers: [http.post(`${API}/spaces/${SPACE_ID}/files`, () => HttpResponse.json({ status: 500, message: '저장하지 못했습니다' }, { status: 500 }))],
      })
      const dropzone = screen.getByTestId('drive-dropzone')
      expect(dropzone.style.paddingBottom).toBe('')
      chooseFiles([new File(['a'], 'a.txt', { type: 'text/plain' })])
      await within(await screen.findByTestId('drive-upload-panel')).findByText('0개 완료 · 1개 실패')
      // 120(패널) + 16(데스크톱 아래 여백) + 8(숨 쉴 틈)
      await waitFor(() => expect(dropzone.style.paddingBottom).toBe('144px'))
      await user.click(screen.getByTestId('drive-upload-panel-close'))
      await waitFor(() => expect(screen.queryByTestId('drive-upload-panel')).not.toBeInTheDocument())
      expect(dropzone.style.paddingBottom).toBe('')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // WP-1534: 채널 파일 드로워처럼 안쪽 호스트가 패널을 시트 흐름 안에 그리면 이 화면 위에 떠 있는 패널이 없다 —
  // 패널은 하나(안쪽)만 보이고, 목록 아래 여백도 두지 않는다.
  test('안쪽 호스트가 패널을 그리는 동안은 떠 있는 패널도, 목록 아래 여백도 없다', async () => {
    class FixedHeightObserver {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(target: Element) {
        this.cb([{ target, borderBoxSize: [{ blockSize: 120, inlineSize: 320 }] } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FixedHeightObserver)
    try {
      await openDrive({ folders: [], files: [] }, {
        extra: <DriveUploadPanelHost placement="inline" />,
        handlers: [http.post(`${API}/spaces/${SPACE_ID}/files`, () => HttpResponse.json({ status: 500, message: '저장하지 못했습니다' }, { status: 500 }))],
      })
      chooseFiles([new File(['a'], 'a.txt', { type: 'text/plain' })])
      const panel = await screen.findByTestId('drive-upload-panel')
      await within(panel).findByText('0개 완료 · 1개 실패')
      expect(screen.getAllByTestId('drive-upload-panel')).toHaveLength(1)
      expect(panel).toHaveAttribute('data-placement', 'inline')
      expect(screen.getByTestId('drive-dropzone').style.paddingBottom).toBe('')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // WP-1534: 큐·패널은 앱 전역 — 다른 메뉴에 갔다 돌아와도 같은 배치를 이어서 본다.
  // Routes 의 `*` 는 null 이라 링크로 이동하면 DrivePage 가 내려간다(큐는 Provider 에 남는다).
  function awayLinks() {
    return (
      <>
        <Link to="/projects">이슈로</Link>
        <Link to={`/drive/spaces/${SPACE_ID}`}>드라이브로</Link>
      </>
    )
  }

  /** 업로드 응답을 붙잡아 두고, 풀 때 서버 상태에 파일을 넣고 201 을 준다. */
  function heldUpload(state: Items) {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const counter = { posts: 0 }
    const handler = http.post(`${API}/spaces/${SPACE_ID}/files`, async () => {
      counter.posts += 1
      await held
      const file = createFile({ id: 90, name: 'memo.txt' })
      state.files.push(file)
      return HttpResponse.json(file, { status: 201 })
    })
    return { release: () => release(), counter, handler }
  }

  test('다른 메뉴에 갔다 돌아오면 진행 중 배치가 이어서 보이고 업로드 단추가 막혀 있다', async () => {
    const state: Items = { folders: [], files: [] }
    const { release, counter, handler } = heldUpload(state)
    const { user } = await openDrive(() => state, { extra: awayLinks(), handlers: [handler] })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(counter.posts).toBe(1))

    await user.click(screen.getByText('이슈로'))
    await waitFor(() => expect(screen.queryByTestId('drive-page')).not.toBeInTheDocument())
    expect(screen.getByTestId('drive-upload-panel')).toBeInTheDocument()

    await user.click(screen.getByText('드라이브로'))
    await screen.findByTestId('drive-page', {}, { timeout: PAGE_LOAD_TIMEOUT })
    const panel = screen.getByTestId('drive-upload-panel')
    expect(within(panel).getByText('업로드 0/1')).toBeInTheDocument()
    expect(screen.getByTestId('drive-upload')).toBeDisabled()
    expect(screen.getByTestId('drive-upload')).toHaveTextContent('업로드 중…')

    release()
    // '업로드 중…' 도 '업로드' 를 포함하므로 정확히 일치시키고, 활성화까지 같은 waitFor 에서 기다린다.
    await waitFor(() => {
      expect(screen.getByTestId('drive-upload')).toHaveTextContent(/^업로드$/)
      expect(screen.getByTestId('drive-upload')).not.toBeDisabled()
    })
    expect(await screen.findByText('memo.txt')).toBeInTheDocument()
    expect(within(screen.getByTestId('drive-upload-panel')).getByText('1개 업로드 완료')).toBeInTheDocument()
  })

  test('돌아온 화면에서 끌어 놓아도 새 배치를 시작하지 않는다', async () => {
    const state: Items = { folders: [], files: [] }
    const { release, counter, handler } = heldUpload(state)
    const { user } = await openDrive(() => state, { extra: awayLinks(), handlers: [handler] })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(counter.posts).toBe(1))
    await user.click(screen.getByText('이슈로'))
    await waitFor(() => expect(screen.queryByTestId('drive-page')).not.toBeInTheDocument())
    await user.click(screen.getByText('드라이브로'))
    await screen.findByTestId('drive-page', {}, { timeout: PAGE_LOAD_TIMEOUT })

    dropFile()
    expect(await screen.findByText('올리는 중인 파일이 끝난 뒤 다시 놓아 주세요.')).toBeInTheDocument()
    expect(counter.posts).toBe(1)
    release()
    expect(await within(screen.getByTestId('drive-upload-panel')).findByText('1개 업로드 완료')).toBeInTheDocument()
    expect(counter.posts).toBe(1)
  })

  test('다른 메뉴에서 끝난 파일이 돌아오면 목록에 보인다', async () => {
    const state: Items = { folders: [], files: [] }
    const { release, counter, handler } = heldUpload(state)
    const { user } = await openDrive(() => state, { extra: awayLinks(), handlers: [handler] })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(counter.posts).toBe(1))
    await user.click(screen.getByText('이슈로'))
    await waitFor(() => expect(screen.queryByTestId('drive-page')).not.toBeInTheDocument())

    release()
    expect(await within(screen.getByTestId('drive-upload-panel')).findByText('1개 업로드 완료')).toBeInTheDocument()
    await user.click(screen.getByText('드라이브로'))
    expect(await screen.findByText('memo.txt', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  })

  // WP-1520: 20MB 를 넘는 파일은 한 번 올리기(POST files) 대신 세션을 열어 조각(PUT chunks?offset)으로 보내고 complete 로 마무리한다.
  test('20MB 넘는 파일은 나눠 올리기 세션으로 조각을 보내고 완료되면 목록에 보인다', async () => {
    const state: Items = { folders: [], files: [] }
    const size = 20 * 1024 * 1024 + 1
    const chunkSize = 20 * 1024 * 1024
    const starts: unknown[] = []
    const chunks: { offset: string | null; type: string | null; body: string }[] = []
    let completed = 0
    await openDrive(() => state, {
      handlers: [
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => HttpResponse.json({ message: '한 번 올리기를 쓰면 안 된다' }, { status: 500 })),
        http.post(`${API}/spaces/${SPACE_ID}/upload-sessions`, async ({ request }) => {
          starts.push(await request.json())
          return HttpResponse.json({ id: 'sess-1', chunkSize, receivedBytes: 0, size, expiresAt: '2026-11-13T00:00:00Z' }, { status: 201 })
        }),
        http.put(`${API}/upload-sessions/sess-1/chunks`, async ({ request }) => {
          const offset = new URL(request.url).searchParams.get('offset')
          chunks.push({ offset, type: request.headers.get('content-type'), body: await request.text() })
          return HttpResponse.json({ receivedBytes: Math.min(Number(offset) + chunkSize, size) })
        }),
        http.post(`${API}/upload-sessions/sess-1/complete`, () => {
          completed++
          const file = createFile({ id: 50, name: 'big.mp4' })
          state.files = [file]
          return HttpResponse.json(file, { status: 201 })
        }),
      ],
    })
    // 20MB 를 실제로 채우면 happy-dom XHR·MSW 가 메모리를 넘친다 — 크기만 크다고 알리고 조각은 표식 문자열로 바꾼다.
    // happy-dom Blob 은 Symbol.toStringTag 가 없어 axios 가 Blob 으로 못 알아보고 JSON 으로 바꾼다 — 브라우저 Blob 처럼 태그를 단다.
    const file = new File(['x'], 'big.mp4', { type: 'video/mp4' })
    Object.defineProperty(file, 'size', { value: size })
    file.slice = (start?: number) => {
      const chunk = new Blob([`chunk@${start}`])
      Object.defineProperty(chunk, Symbol.toStringTag, { value: 'Blob' })
      return chunk
    }
    chooseFiles([file])
    // WP-1531 업로드 패널은 모두 성공하면 잠시 뒤 저절로 닫힌다 — 행 대신 complete 호출과 목록 갱신(새 파일 행)을 기다린다.
    await waitFor(() => expect(completed).toBe(1))
    await waitFor(() => expect(screen.getAllByText('big.mp4').length).toBeGreaterThan(0))
    expect(starts).toEqual([{ fileName: 'big.mp4', contentType: 'video/mp4', size }])
    expect(chunks).toEqual([
      { offset: '0', type: 'application/octet-stream', body: 'chunk@0' },
      { offset: String(chunkSize), type: 'application/octet-stream', body: `chunk@${chunkSize}` },
    ])
  })

  // WP-2600: 사이드바 저장 공간 블록 안에 파일당 업로드 상한을 보인다.
  test('사이드바 저장 공간 블록에 파일당 최대 1 GB 가 보인다', async () => {
    renderDrivePage(SPACE_ID, {
      extra: <DriveSidebar />,
      handlers: [
        http.get(`${API}/quota`, () => HttpResponse.json({ usedBytes: 57_461_965, quotaBytes: 10_737_418_240 })),
        ...driveBaseHandlers(),
      ],
    })
    const bar = await screen.findByTestId('drive-usage-bar', undefined, { timeout: PAGE_LOAD_TIMEOUT })
    const limit = within(bar).getByTestId('drive-upload-limit')
    expect(limit).toHaveTextContent('파일당 최대 1 GB')
    // WP-3129: 합계는 「숫자 공백 단위」, 정수 한도는 소수점 없이.
    expect(within(bar).getByTestId('drive-usage-text')).toHaveTextContent('54.8 MB / 10 GB')
    expect(limit).toHaveClass('text-xs', 'text-muted-foreground')
  })

  // #820: 업로드가 끝나면 새로고침 없이 사이드바 사용량을 다시 불러와 갱신한다(쿼터 쿼리 무효화).
  test('업로드 뒤 사이드바 사용량이 다시 조회돼 갱신된다', async () => {
    let quotaCalls = 0
    renderDrivePage(SPACE_ID, {
      extra: <DriveSidebar />,
      handlers: [
        http.get(`${API}/quota`, () => {
          quotaCalls++
          return HttpResponse.json({ usedBytes: quotaCalls === 1 ? 57_461_965 : 57_671_680, quotaBytes: 10_737_418_240 })
        }),
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => HttpResponse.json(createFile(), { status: 201 })),
        ...driveBaseHandlers(),
      ],
    })
    await waitFor(() => expect(screen.getByTestId('drive-usage-text')).toHaveTextContent('54.8 MB'), { timeout: PAGE_LOAD_TIMEOUT })
    expect(quotaCalls).toBe(1)
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(screen.getByTestId('drive-usage-text')).toHaveTextContent('55 MB'))
    expect(quotaCalls).toBeGreaterThan(1)
  })
})

describe('휴지통', () => {
  // 휴지통 목록 한 건(memo.txt) 조회
  const trashHandler = http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(makeTrashList()))

  // 휴지통을 열면 목록이 보이고, 복원하면 다시 조회해 비어 있음 안내로 바뀐다.
  test('복원하면 휴지통 목록이 다시 조회돼 비어 있음으로 바뀐다', async () => {
    let restored = false
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(restored ? { items: [] } : makeTrashList())),
        http.post(`${API}/files/901/restore`, () => {
          restored = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    expect(await within(trash).findByText('memo.txt')).toBeInTheDocument()
    await user.click(within(trash).getByRole('button', { name: 'memo.txt 복원' }))
    expect(await screen.findByText('휴지통이 비어 있습니다')).toBeInTheDocument()
    expect(restored).toBe(true)
  })

  // WP-3513: 휴지통을 기다리는 사이 자리를 옮겼으면 뒤늦은 응답이 그 화면을 휴지통으로 바꾸지 않는다.
  test.each([['성공', 200], ['실패', 500]])('휴지통 응답(%s) 전에 다른 폴더로 옮기면 휴지통을 열지도 알리지도 않는다', async (_, status) => {
    const error = vi.spyOn(toast, 'error').mockClear()
    const trash = gate()
    let answered = false
    const { user, location } = await openDrive(
      (url) => (url.searchParams.get('parentId') ? { folders: [], files: [createFile({ id: 21, name: '안쪽.txt' })] } : { folders: [createFolder({ id: 10, name: '문서' })], files: [] }),
      {
        handlers: [
          http.get(`${API}/spaces/${SPACE_ID}/trash`, async () => {
            await trash.promise
            answered = true
            return HttpResponse.json(status === 200 ? makeTrashList() : { status, message: 'x' }, { status })
          }),
          http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
        ],
      },
    )
    await user.click(await screen.findByRole('button', { name: '문서' }))
    await screen.findByText('안쪽.txt')
    await user.click(screen.getByTestId('trash-toggle'))
    act(() => window.history.back())
    await screen.findByTestId('drive-row-folder-10')
    trash.release()
    await waitFor(() => expect(answered).toBe(true))
    await flush(100)
    expect(location()).not.toMatch(/view=trash/)
    expect(screen.queryByTestId('trash-view')).toBeNull()
    expect(error).not.toHaveBeenCalled()
  })

  // WP-3258: 휴지통 구역 머리는 level 2 헤딩이어야 화면 낭독기의 제목 이동으로 찾을 수 있다 — 개수도 비운 뒤 값을 따라간다.
  test('휴지통 구역 머리는 level 2 헤딩이고 비우면 개수가 0 이 된다', async () => {
    let emptied = false
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(emptied ? { items: [] } : makeTrashList())),
        http.delete(`${API}/spaces/${SPACE_ID}/trash`, () => {
          emptied = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    expect(await within(trash).findByRole('heading', { level: 2, name: '휴지통 (1)' })).toBeInTheDocument()
    await user.click(within(trash).getByTestId('empty-trash'))
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    expect(await within(trash).findByRole('heading', { level: 2, name: '휴지통 (0)' })).toBeInTheDocument()
  })

  // WP-2868: 복원은 확인 창 없이 행 버튼에서 바로 일어나 행이 즉시 제거돼 초점이 body 로 떨어진다 —
  // 완료를 상태 영역(토스트)에 문장으로 알리고 목록 영역으로 초점을 되돌린다(이동·복사와 같은 결).
  test('복원 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    let restored = false
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(restored ? { items: [] } : makeTrashList())),
        http.post(`${API}/files/901/restore`, () => {
          restored = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(await within(trash).getByRole('button', { name: 'memo.txt 복원' }))
    const message = await screen.findByText('memo.txt을(를) 휴지통에서 복원했습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    expect(await screen.findByText('휴지통이 비어 있습니다')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
  })

  test('영구삭제 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    let purged = false
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(purged ? { items: [] } : makeTrashList())),
        http.delete(`${API}/files/901/purge`, () => {
          purged = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(await within(trash).findByRole('button', { name: 'memo.txt 영구삭제' }))
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    const message = await screen.findByText('memo.txt을(를) 영구 삭제했습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    expect(await screen.findByText('휴지통이 비어 있습니다')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
  })

  test('휴지통 비우기 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    let emptied = false
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(emptied ? { items: [] } : makeTrashList())),
        http.delete(`${API}/spaces/${SPACE_ID}/trash`, () => {
          emptied = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(await within(trash).findByTestId('empty-trash'))
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    const message = await screen.findByText('휴지통을 비웠습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    expect(await screen.findByText('휴지통이 비어 있습니다')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
  })

  // WP-3466: 확인으로 닫히는 동안에도 제목·설명·단추가 그대로고, 닫히는 창의 확인은 요청을 또 보내지 않는다.
  test.each([
    { what: '영구 삭제', path: '/files/901/purge', open: 'memo.txt 영구삭제' },
    { what: '휴지통 비우기', path: `/spaces/${SPACE_ID}/trash`, open: '휴지통 비우기' },
  ])('$what 확인 창을 닫는 동안 문구가 그대로고, 다시 눌러도 요청은 한 번이다(WP-3466)', async ({ what, path, open }) => {
    keepClosingDialogContent()
    let calls = 0
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        trashHandler,
        http.delete(`${API}${path}`, () => {
          calls++
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(await within(trash).findByRole('button', { name: open }))
    const dialog = await screen.findByTestId('drive-confirm-dialog')
    expect(dialog).toHaveTextContent(what)
    const before = dialog.textContent
    const confirm = within(dialog).getByTestId('drive-confirm-confirm')
    fireEvent.click(confirm)
    expect(dialog).toHaveAttribute('data-state', 'closed')
    expect(dialog.textContent).toBe(before)
    fireEvent.click(confirm)
    await settle()
    expect(calls).toBe(1)
  })

  // WP-2671: 영구 삭제 확인 문구는 이름 받침에 맞는 조사를 붙인다 — 영문으로 끝나는 memo.txt 는 「을(를)」.
  test('영구 삭제 확인창은 파일 이름 뒤에 받침에 맞는 조사를 붙인다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, { handlers: [trashHandler] })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(await within(trash).findByRole('button', { name: 'memo.txt 영구삭제' }))
    expect(await screen.findByText("'memo.txt'을(를) 영구 삭제할까요? 되돌릴 수 없습니다.")).toBeInTheDocument()
  })

  // WP-1082: 휴지통 뷰에서는 새 폴더·업로드를 감춘다 — 거기서 만들면 보이지 않는 루트에 알림 없이 생겼다. 드라이브로 돌아가면 다시 보인다.
  test('휴지통 뷰에서는 새 폴더·업로드 단추가 없고, 드라이브로 돌아가면 다시 보인다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [trashHandler],
    })
    expect(screen.getByTestId('drive-new-folder')).toBeInTheDocument()
    await user.click(screen.getByTestId('trash-toggle'))
    expect(await within(await screen.findByTestId('trash-view')).findByText('memo.txt')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-new-folder')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-upload')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('trash-toggle'))
    expect(await screen.findByTestId('drive-new-folder')).toBeInTheDocument()
    expect(screen.getByTestId('drive-upload')).toBeInTheDocument()
    expect(screen.getByTestId('copy-link-button')).toBeInTheDocument()
  })

  // WP-1082: 휴지통 뷰에 파일을 놓아도 올리지 않는다. 먼저 휴지통에 놓고, 드라이브로 돌아가 다시 놓으면 그 한 번만 올라간다.
  test('휴지통 뷰에 파일을 놓으면 올리지 않고, 드라이브 뷰에 놓으면 올린다', async () => {
    let posts = 0
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        trashHandler,
        http.post(`${API}/spaces/${SPACE_ID}/files`, () => {
          posts += 1
          return HttpResponse.json(createFile({ id: 30 }), { status: 201 })
        }),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    await within(await screen.findByTestId('trash-view')).findByText('memo.txt')
    // 휴지통 뷰에서는 끌어 와도 놓기 표시(테두리)를 하지 않는다.
    fireEvent.dragOver(screen.getByTestId('drive-dropzone'), { dataTransfer: { dropEffect: 'copy' } })
    expect(screen.getByTestId('drive-dropzone').style.outline).toBe('')
    // 커서만 금지로 바뀌고 끝나지 않게 왜 놓을 수 없는지 알린다(WP-1167).
    expect(await screen.findByText('휴지통 화면에서는 올리거나 만들 수 없어요. 폴더 보기로 돌아가 주세요.')).toBeInTheDocument()
    dropFile()
    await user.click(screen.getByTestId('trash-toggle'))
    await screen.findByTestId('drive-new-folder')
    dropFile()
    await waitFor(() => expect(posts).toBe(1))
    expect(await within(await screen.findByTestId('drive-upload-panel')).findByText('1개 업로드 완료')).toBeInTheDocument()
    expect(posts).toBe(1)
  })

  // WP-1101·WP-1531: 업로드 중에 휴지통을 열어도 진행 표시(누를 수 없는 「업로드 중…」·패널)와 「취소」가 함께 남는다 — 취소만 홀로 남지 않는다.
  test('업로드 중에 휴지통을 열면 진행 표시와 패널 취소가 함께 보이고, 취소하면 업로드 단추가 사라진다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [trashHandler, http.post(`${API}/spaces/${SPACE_ID}/files`, () => new Promise<Response>(() => {}))],
    })
    chooseFiles([new File(['hello'], 'memo.txt', { type: 'text/plain' })])
    await waitFor(() => expect(screen.getByTestId('drive-upload')).toHaveTextContent('업로드 중…'))
    await user.click(screen.getByTestId('trash-toggle'))
    await within(await screen.findByTestId('trash-view')).findByText('memo.txt')
    expect(screen.getByTestId('drive-upload')).toHaveTextContent('업로드 중…')
    expect(screen.getByTestId('drive-upload')).toBeDisabled()
    const panel = screen.getByTestId('drive-upload-panel')
    expect(within(panel).getByText('업로드 0/1')).toBeInTheDocument()
    // 새 폴더는 휴지통에서 계속 감춘다.
    expect(screen.queryByTestId('drive-new-folder')).not.toBeInTheDocument()
    await user.click(within(panel).getByTestId('drive-upload-panel-cancel'))
    expect(await within(panel).findByText('업로드를 취소했습니다 · 0개 완료')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('drive-upload')).not.toBeInTheDocument())
    expect(screen.queryByTestId('drive-upload-panel-cancel')).not.toBeInTheDocument()
  })

  // WP-3676: 휴지통이 100건을 넘으면 화면 밖 행이 DOM 에 없어 브라우저 찾기로 못 찾는다 — 폴더와 같은 거르기로 찾는다.
  describe('휴지통 거르기 (WP-3676)', () => {
    /** 이름만 다른 휴지통 항목. */
    const trashed = (id: number, name: string) => ({ ...makeTrashList().items[0], id, name })
    const mixed = () => [trashed(901, 'Memo.txt'), trashed(902, '회의록.txt'), trashed(903, 'memo-2.txt')]

    /** 휴지통을 연다 — 폴더에는 memo-폴더.txt·다른.txt 가 있다. 복원하면 그 항목이 휴지통에서 빠진다. */
    async function openTrash(before?: (user: ReturnType<typeof renderScreen>['user']) => Promise<void>) {
      let items = mixed()
      const { user, queryClient } = await openDrive(
        { folders: [], files: [createFile({ id: 21, name: 'memo-폴더.txt' }), createFile({ id: 22, name: '다른.txt' })] },
        {
          handlers: [
            http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json({ items })),
            http.post(`${API}/files/:id/restore`, ({ params }) => {
              items = items.filter((it) => it.id !== Number(params.id))
              return new HttpResponse(null, { status: 204 })
            }),
            http.delete(`${API}/spaces/${SPACE_ID}/trash`, () => {
              items = []
              return new HttpResponse(null, { status: 204 })
            }),
          ],
        },
      )
      await before?.(user)
      await user.click(screen.getByTestId('trash-toggle'))
      const trash = await screen.findByTestId('trash-view')
      /** 다른 곳에서 항목을 버린 것처럼 서버 목록을 바꾸고 다시 읽는다. */
      const refetchWith = async (next: typeof items) => {
        items = next
        await act(() => queryClient.invalidateQueries({ queryKey: driveKeys.trash(SPACE_ID) }))
      }
      return { user, trash, refetchWith }
    }

    test('이름이 맞는 항목만 남고 남은 수가 읽히며, 머리의 개수는 전체 그대로다', async () => {
      const { user, trash } = await openTrash()
      const input = screen.getByRole('textbox', { name: '휴지통 거르기' })
      expect(screen.queryByTestId('drive-trash-filter-count')).toBeNull()
      const status = screen.getByTestId('drive-trash-filter-status')
      expect(status).toBeEmptyDOMElement()
      await user.type(input, ' memo ')
      expect(within(trash).getAllByRole('listitem').map((li) => within(li).getByTitle(/memo/i).textContent)).toEqual(['Memo.txt', 'memo-2.txt'])
      expect(screen.getByTestId('drive-trash-filter-count')).toHaveTextContent('3개 중 2개')
      // 낭독 영역은 거르기 전부터 떠 있어야 읽힌다 — 문구는 보이는 수와 같다.
      await waitFor(() => expect(status).toHaveTextContent('3개 중 2개'))
      expect(within(trash).getByRole('heading', { level: 2, name: '휴지통 (3)' })).toBeInTheDocument()
    })

    test('맞는 항목이 없으면 빈 휴지통과 다른 안내를 보이고, 필터를 지우면 모두 보이며 초점이 입력에 있다', async () => {
      const { user, trash } = await openTrash()
      await user.type(screen.getByTestId('drive-trash-filter-input'), '없는이름')
      const empty = within(trash).getByTestId('drive-trash-filter-empty')
      expect(empty).toHaveTextContent('조건에 맞는 항목이 없습니다')
      expect(screen.queryByText('휴지통이 비어 있습니다')).toBeNull()
      await user.click(within(empty).getByRole('button', { name: '필터 지우기' }))
      expect(within(trash).getAllByRole('listitem')).toHaveLength(3)
      expect(screen.getByTestId('drive-trash-filter-input')).toHaveValue('')
      expect(screen.getByTestId('drive-trash-filter-input')).toHaveFocus()
    })

    test('거른 항목을 모두 복원하면 비었다고 하지 않고 맞는 항목이 없다고 알린다', async () => {
      const { user, trash } = await openTrash()
      await user.type(screen.getByTestId('drive-trash-filter-input'), '회의록')
      await user.click(within(trash).getByRole('button', { name: '회의록.txt 복원' }))
      expect(await within(trash).findByTestId('drive-trash-filter-empty')).toBeInTheDocument()
      expect(screen.getByTestId('drive-trash-filter-count')).toHaveTextContent('2개 중 0개')
      expect(screen.queryByText('휴지통이 비어 있습니다')).toBeNull()
    })

    // 거르는 중의 「휴지통 비우기」는 보이는 항목만 지우는 것으로 읽힐 수 있다.
    test('거르는 중에 비우기를 누르면 휴지통의 모든 항목이 지워진다고 알리고, 비우고 나면 거르기도 비워진다', async () => {
      const { user, refetchWith } = await openTrash()
      await user.click(screen.getByTestId('empty-trash'))
      expect(await screen.findByTestId('drive-confirm-dialog')).toHaveTextContent('모든 항목이 영구 삭제됩니다. 되돌릴 수 없습니다.')
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByTestId('drive-confirm-dialog')).toBeNull())
      await user.type(screen.getByTestId('drive-trash-filter-input'), 'memo')
      await user.click(screen.getByTestId('empty-trash'))
      expect(await screen.findByTestId('drive-confirm-dialog')).toHaveTextContent(
        '필터에 맞는 항목만이 아니라 휴지통의 모든 항목이 영구 삭제됩니다. 되돌릴 수 없습니다.',
      )
      await user.click(screen.getByTestId('drive-confirm-confirm'))
      expect(await screen.findByText('휴지통이 비어 있습니다')).toBeInTheDocument()
      // 거를 것이 없으면 입력 줄도 없다. 뒤에 버린 항목은 옛 거르기에 가려지지 않는다.
      expect(screen.queryByTestId('drive-trash-filter-line')).toBeNull()
      await refetchWith([trashed(904, '새로 버린.txt')])
      expect(await screen.findByText('새로 버린.txt')).toBeInTheDocument()
      expect(screen.getByTestId('drive-trash-filter-input')).toHaveValue('')
    })

    // macOS 에서 복사한 이름은 자모가 풀려 있다(NFD) — 서버의 이름(NFC)과 맞춘다.
    test('자모가 풀린 한글을 붙여 넣어도 찾는다', async () => {
      const { user, trash } = await openTrash()
      await user.click(screen.getByTestId('drive-trash-filter-input'))
      await user.paste('회의록'.normalize('NFD'))
      expect(within(trash).getByText('회의록.txt')).toBeInTheDocument()
      expect(within(trash).getAllByRole('listitem')).toHaveLength(1)
    })

    test('폴더 거르기와 섞이지 않는다 — 폴더에서 친 글자는 휴지통에 오지 않고 돌아오면 남아 있으며, 휴지통 글자는 나가면 비워진다', async () => {
      const { user, trash } = await openTrash((u) => u.type(screen.getByTestId('drive-filter-input'), '다른'))
      expect(screen.queryByTestId('drive-filter-input')).toBeNull()
      expect(screen.getByTestId('drive-trash-filter-input')).toHaveValue('')
      expect(within(trash).getAllByRole('listitem')).toHaveLength(3)
      await user.type(screen.getByTestId('drive-trash-filter-input'), 'memo')
      await user.click(screen.getByTestId('trash-toggle'))
      expect(await screen.findByTestId('drive-filter-input')).toHaveValue('다른')
      expect(screen.queryByTestId('drive-trash-filter-input')).toBeNull()
      await user.click(screen.getByTestId('trash-toggle'))
      expect(await screen.findByTestId('drive-trash-filter-input')).toHaveValue('')
      expect(within(await screen.findByTestId('trash-view')).getAllByRole('listitem')).toHaveLength(3)
    })
  })

  // #143: 복원 500 이면 사유 토스트를 보이고 휴지통 목록은 그대로다.
  test('복원 실패(500) 시 사유 토스트를 보이고 목록은 남는다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        trashHandler,
        http.post(`${API}/files/901/restore`, () =>
          HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '복원하지 못했습니다.' }, { status: 500 }),
        ),
      ],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(await within(trash).findByRole('button', { name: 'memo.txt 복원' }))
    expect(await screen.findByText('복원하지 못했습니다.')).toBeInTheDocument()
    expect(within(trash).getByText('memo.txt')).toBeInTheDocument()
    // WP-2868: 실패는 오류 토스트만 — 완료 문구는 성공 분기에서만 뜬다.
    expect(screen.queryByText(/복원했습니다/)).toBeNull()
  })

  // WP-3258: 휴지통 화면은 탭 제목과 숨은 h1 이 휴지통임을 알린다 — 폴더 보기와 같으면 화면 낭독기·탭 목록에서 구분되지 않는다.
  const expectHeading = (h1: string, title: string) =>
    waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(h1)
      expect(document.title).toBe(title)
    })

  test('휴지통 뷰에서는 탭 제목·h1 이 휴지통을 알리고, 돌아가면 원래대로', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, { handlers: [trashHandler] })
    await expectHeading('드라이브 — 팀 공간', '팀 공간 · 드라이브 · Gen:iA Works')
    await user.click(screen.getByTestId('trash-toggle'))
    await screen.findByTestId('trash-view')
    await expectHeading('드라이브 — 팀 공간 휴지통', '휴지통 · 팀 공간 · 드라이브 · Gen:iA Works')
    await user.click(screen.getByTestId('trash-toggle'))
    await expectHeading('드라이브 — 팀 공간', '팀 공간 · 드라이브 · Gen:iA Works')
  })

  test('?view=trash 직접 진입도 탭 제목·h1 이 휴지통을 알린다', async () => {
    await openDrive({ folders: [], files: [] }, { search: '?view=trash', handlers: [trashHandler] })
    await screen.findByTestId('trash-view')
    await expectHeading('드라이브 — 팀 공간 휴지통', '휴지통 · 팀 공간 · 드라이브 · Gen:iA Works')
  })

  // 조회가 실패하면 화면은 폴더 보기 그대로라 제목도 공간 것이어야 한다.
  test('직접 진입에서 휴지통 조회가 500 이면 h1·title 은 공간 것 그대로', async () => {
    const { queryClient } = await openDrive({ folders: [], files: [] }, {
      search: '?view=trash',
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json({ status: 500, message: '휴지통을 불러오지 못했습니다.' }, { status: 500 })),
      ],
    })
    // 실패가 화면에 반영된 뒤를 본다 — 조회 중 화면에서 통과하지 않게.
    await waitFor(() => expect(queryClient.getQueryState(driveKeys.trash(SPACE_ID))?.status).toBe('error'))
    await expectHeading('드라이브 — 팀 공간', '팀 공간 · 드라이브 · Gen:iA Works')
    expect(screen.queryByTestId('trash-view')).toBeNull()
  })
})

describe('머리말·주소', () => {
  // 페이지 제목은 화면에 없고(스크린리더용 숨은 h1), 경로(팀 공간 / 문서 / 2026)가 유일한 위치 표시 — 쓰기 버튼은 보인다.
  // 경로는 헤더 왼쪽 한 줄, 시작점은 공간 이름(앱 이름 「드라이브」는 넣지 않는다, WP-979 §B-1).
  test('folderId 로 들어오면 숨은 h1 과 폴더 이름 경로, 새 폴더·업로드 버튼을 보인다', async () => {
    await openDrive({ folders: [], files: [] }, {
      search: '?folderId=10',
      handlers: [
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 5, name: '문서' }, { id: 10, name: '2026' }])),
        // 경로 시작점은 공간 이름 — 공간 한 건 조회(GET /drive/spaces/{id})로 받는다.
        http.get(`${API}/spaces/${SPACE_ID}`, () => HttpResponse.json(createSpace())),
      ],
    })
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toHaveClass('sr-only')
    expect(h1.textContent).toMatch(/^드라이브/)
    expect(within(screen.getByTestId('page-header')).getByTestId('drive-breadcrumb')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('drive-root')).toHaveTextContent('팀 공간'))
    expect(await screen.findByTestId('drive-crumb-5')).toHaveTextContent('문서')
    expect(screen.getByTestId('drive-crumb-10')).toHaveTextContent('2026')
    expect(screen.getByTestId('drive-new-folder')).toBeInTheDocument()
    expect(screen.getByTestId('drive-upload')).toBeInTheDocument()
  })

  // 풀페이지에서 폴더를 열면 URL 의 folderId 가 바뀐다(뒤로 가기·공유 가능한 주소).
  test('폴더를 누르면 주소의 folderId 가 갱신된다', async () => {
    const { user, location } = await openDrive((url) => (url.searchParams.get('parentId') ? { folders: [], files: [] } : { folders: [createFolder({ id: 10, name: '폴더A' })], files: [] }), {
      handlers: [http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '폴더A' }]))],
    })
    await user.click(await screen.findByRole('button', { name: '폴더A' }))
    await waitFor(() => expect(location()).toMatch(/folderId=10/))
  })

  // WP-529: 없는/권한 없는 공간(404 존재 은닉)은 빈 폴더 + 업로드 대신 「불러올 수 없음」 상태, 「드라이브로」는 /drive 로 간다.
  test('열 수 없는 공간은 찾을 수 없음 상태를 보이고 「드라이브로」가 공간 주소를 벗어난다', async () => {
    const notFound = () => HttpResponse.json({ status: 404, message: '드라이브 공간을 찾을 수 없습니다 (id: 999)' }, { status: 404 })
    const { user, location } = renderDrivePage(999, {
      handlers: [http.get(`${API}/spaces/999`, notFound), http.get(`${API}/spaces/999/items`, notFound), ...driveBaseHandlers()],
    })
    expect(await screen.findByRole('heading', { level: 1, name: '드라이브 공간을 불러올 수 없습니다' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByText('요청한 공간이 존재하지 않거나 접근 권한이 없습니다.')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-empty-folder')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-upload')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-new-folder')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '드라이브로' }))
    await waitFor(() => expect(location()).not.toMatch(/\/drive\/spaces\/999/))
  })
})

// WP-2868: 삭제(단건·벌크) 성공은 목록에서 사라진 시각 변화만으로 끝내지 않고 상태 영역(sonner 토스트)에 문장으로 알린다.
// 확인 창·선택 바 트리거가 사라져 초점이 body 로 떨어지면 목록 영역으로 되돌린다 — 이동·복사(WP-2517)와 같은 결.
describe('삭제 완료 안내 (WP-2868)', () => {
  // 벌크 삭제: 트리거는 선택 바 「삭제」 단추라 확인 뒤 선택이 풀리며 그대로 사라진다 — 목록 영역 복구가 유일한 대체.
  test('벌크 삭제 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(() => state, {
      handlers: [
        http.delete(`${API}/spaces/${SPACE_ID}/items`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await screen.findByText('memo.txt')
    await user.click(screen.getByRole('checkbox', { name: '전체 선택' }))
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-delete'))
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    const message = await screen.findByText('1개 항목을 휴지통으로 보냈습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
  })

  // 행 ⋯ 메뉴 → 삭제: 확인 뒤 행이 제거되며 메뉴 트리거도 사라진다.
  test('파일 삭제 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(() => state, {
      handlers: [
        http.delete(`${API}/files/20`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await pickRowMenu(user, 'memo.txt', '삭제')
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    const message = await screen.findByText('파일을 휴지통으로 보냈습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
  })

  test('폴더 삭제 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [] }
    const { user } = await openDrive(() => state, {
      handlers: [
        http.delete(`${API}/folders/10`, () => {
          state.folders = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await pickRowMenu(user, '문서', '삭제')
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    const message = await screen.findByText('폴더를 휴지통으로 보냈습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    await waitFor(() => expect(screen.queryByText('문서')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
  })
})

// 「선택 해제」는 누른 단추가 막대와 함께 사라져 초점이 body 로 떨어진다 — 삭제(WP-2868)처럼 목록 영역으로 되돌린다.
describe('선택 해제 뒤 초점 (WP-3557)', () => {
  test('키보드로 「선택 해제」를 누르면 막대가 사라지고 초점이 목록 영역에 있다', async () => {
    const { user } = await openDrive({
      folders: [createFolder({ id: 10, name: '문서' })],
      files: [createFile({ id: 20, name: 'memo.txt' })],
    })
    await screen.findByText('memo.txt')
    await user.click(screen.getByTestId('select-folder-10'))
    await user.click(screen.getByTestId('select-file-20'))
    expect(within(screen.getByTestId('bulk-toolbar')).getByText('선택 2개')).toBeInTheDocument()

    screen.getByTestId('bulk-clear').focus()
    await user.keyboard('{Enter}')

    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    expect(screen.getByTestId('select-folder-10')).not.toBeChecked()
    expect(screen.getByTestId('select-file-20')).not.toBeChecked()
    await waitFor(() => expect(screen.getByTestId('drive-dropzone')).toHaveFocus())
  })

  test('이름으로 거른 채 풀어도 초점이 목록 영역에 있고 거르기는 그대로다', async () => {
    const { user } = await openDrive({
      folders: [],
      files: [createFile({ id: 20, name: 'memo.txt' }), createFile({ id: 21, name: 'other.txt' })],
    })
    await screen.findByText('memo.txt')
    await user.click(screen.getByRole('checkbox', { name: 'memo.txt 선택' }))
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('memo')
    expect(screen.queryByText('other.txt')).not.toBeInTheDocument()

    screen.getByTestId('bulk-clear').focus()
    await user.keyboard('{Enter}')

    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    expect(screen.getByTestId('drive-filter-input')).toHaveValue('memo')
    expect(screen.getByText('memo.txt')).toBeInTheDocument()
    expect(screen.queryByText('other.txt')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('drive-dropzone')).toHaveFocus())
  })

  test('전체 선택 체크 상자로 풀면 초점은 그 체크 상자에 남는다', async () => {
    const { user } = await openDrive({
      folders: [],
      files: [createFile({ id: 20, name: 'memo.txt' })],
    })
    await screen.findByText('memo.txt')
    const selectAll = screen.getByRole('checkbox', { name: '전체 선택' })
    selectAll.focus()
    await user.keyboard(' ')
    expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()
    await user.keyboard(' ')
    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()

    // 초점 복구 판정이 다 끝날 때(최대 약 400ms)까지 기다린 뒤에도 옮겨지지 않았는지 본다.
    await flush(500)
    expect(screen.getByRole('checkbox', { name: '전체 선택' })).toHaveFocus()
  })
})

describe('이동 창', () => {
  // WP-2519: 끌어 옮긴 직후 뜬 「되돌리기」 토스트가 남은 채 창으로 같은 항목을 다시 옮기면, 그 되돌리기가 최신 이동을
  // 옛 출발 폴더로 말없이 되돌린다 — 창 이동이 성공하면 끌어 옮기기 토스트를 닫는다(복사는 원본이 그대로라 닫지 않는다).
  const oneFileState = (): Items => ({ folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] })
  // 「문서」(10) 안은 비어 있고 루트에는 state 가 있다.
  const listOf = (state: Items) => (url: URL) => (url.searchParams.get('parentId') === '10' ? { folders: [], files: [] } : state)

  // duration 무한 토스트와 마지막 끌기 묶음 기억이 다음 테스트로 새지 않게 정리한다.
  afterEach(() => {
    toast.dismiss(DRAG_MOVE_TOAST_ID)
    forgetDragMove()
  })

  /**
   * 끌어 옮기기가 띄우는 것과 같은 id·되돌리기 단추의 토스트를 띄운다 — duration 무한: 기본 4초면 닫는 코드가 없어도 사라져 거짓으로 통과한다.
   * 끌기가 가리킨 항목(items, 기본 memo.txt)도 실제 끌기처럼 기억시킨다 — 창 이동이 겹칠 때만 닫는지 가르려면 필요하다.
   */
  async function showDragMoveToast(items: BulkSelection = { fileIds: [20], folderIds: [] }) {
    rememberDragMove(items)
    act(() => {
      toast.success('1개 항목을 「문서」로 옮겼습니다', { id: DRAG_MOVE_TOAST_ID, duration: Infinity, action: { label: '되돌리기', onClick: () => {} } })
    })
    expect(await screen.findByText('되돌리기')).toBeInTheDocument()
  }

  /** 열려 있는 폴더 선택 창에서 「문서」로 들어가 확정한다. */
  async function confirmPickerAtDocs(user: ReturnType<typeof renderScreen>['user']) {
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
  }

  /** 파일 ⋯ → 이동·복사 → 창에서 「문서」로 확정한다. */
  async function pickFileTarget(user: ReturnType<typeof renderScreen>['user'], item: '이동' | '복사') {
    await pickRowMenu(user, 'memo.txt', item)
    await confirmPickerAtDocs(user)
  }

  /** 성공해 창이 닫힌 뒤 끌어 옮기기 토스트가 그대로인지 본다. */
  async function expectDragToastKept() {
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    expect(screen.getByText('되돌리기')).toBeInTheDocument()
  }

  /** 실패는 창이 남으므로 오류 토스트가 뜨고 닫힘 애니메이션(sonner 200ms)까지 지난 뒤 끌어 옮기기 토스트를 본다. */
  async function expectDragToastKeptAfterFailure() {
    expect(await screen.findByText('이동할 수 없는 위치입니다')).toBeInTheDocument()
    await flush(400)
    expect(screen.getByText('되돌리기')).toBeInTheDocument()
  }

  // WP-3373: 창의 목록 조회 실패는 「폴더 없음」이 아니라 실패로 알리고, 다시 시도로 이어 간다(실제 훅으로 본다).
  test('폴더 목록 조회가 실패하면 알리고, 다시 시도해 성공하면 하위 폴더가 보이며 초점이 목록에 있다', async () => {
    let calls = 0
    const second = gate()
    const root: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(root, {
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/items`, async ({ request }) => {
          if (new URL(request.url).searchParams.get('parentId') !== '10') return HttpResponse.json(root)
          calls += 1
          if (calls === 2) await second.promise
          if (calls < 3) return HttpResponse.json({ message: 'x' }, { status: 500 })
          return HttpResponse.json({ folders: [createFolder({ id: 11, name: '하위', parentId: 10 })], files: [] })
        }),
      ],
    })
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    expect(await within(picker).findByRole('alert')).toHaveTextContent('폴더 목록을 불러오지 못했습니다')
    expect(within(picker).queryByText('폴더 없음')).toBeNull()
    showElementsWithin('[data-testid="folder-picker"]')
    // 다시 부르는 동안에도, 또 실패해도 안내와 초점이 남아 다시 누를 수 있다.
    const retry = await clickRetryAndExpectErrorKept(user, 'folder-picker-load-error', () => calls)
    second.release()
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
    expect(document.activeElement).toBe(retry)
    await user.click(retry)
    const child = await within(picker).findByRole('button', { name: '하위' })
    await waitFor(() => expect(document.activeElement).toBe(child))
    expect(within(picker).queryByRole('alert')).toBeNull()
  })

  // 파일 ⋯ → 이동 → 창에서 폴더로 들어가 「여기로 이동」 → PATCH /spaces/:sid/items/move { targetFolderId, expectedSource } 뒤 루트 목록에서 빠진다.
  test('파일을 폴더로 옮기면 targetFolderId 로 요청하고 목록에서 빠진다', async () => {
    const state = oneFileState()
    const moves: unknown[] = []
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, async ({ request }) => {
          moves.push(await request.json())
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await pickFileTarget(user, '이동')
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
    expect(moves).toEqual([{ fileIds: [20], folderIds: [], targetFolderId: 10, expectedSource: { folderId: null } }])
  })

  // WP-2517: 이동 완료는 시각 변화(목록에서 사라짐)만으로 끝내지 않고 상태 영역(sonner 토스트)에 문장으로 알린다.
  // 행 ⋯ 메뉴로 연 경우 행이 사라지면 포커스가 body 로 떨어지므로 목록 영역으로 되돌린다.
  test('파일 이동 성공 — 완료 문구가 토스트로 뜨고 포커스가 목록 영역으로 돌아온다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? { folders: [], files: [] } : state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    const message = await screen.findByText(/1개 항목을 「.+」(으)?로 옮겼습니다/)
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    expect(message).toHaveTextContent('1개 항목을 「문서」로 옮겼습니다')
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('drive-dropzone')))
    // 돌려받은 포커스가 키보드 사용자에게 보이게 — outline-none 만 두지 않고 focus-visible 링을 함께 둔다(WCAG 2.4.7).
    // jsdom 은 스타일을 계산하지 않아 클래스로 지킨다(실제로 그려지는지는 라이브 검증).
    expect(screen.getByTestId('drive-dropzone')).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring')
  })

  test('파일 이동이 400 이면 완료 문구를 내지 않고 창을 둔다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(() => state, {
      handlers: [http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => HttpResponse.json({ message: '이동할 수 없습니다' }, { status: 400 }))],
    })
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    // 오류 토스트가 뜬 뒤(요청 실패가 처리된 뒤)에 판정한다 — 늦게 오는 성공 문구를 놓치지 않게.
    expect(await screen.findByText('이동할 수 없습니다')).toBeInTheDocument()
    // 재조회·포커스 복귀(setTimeout 0)까지 지나가게 한 틱 흘린다.
    await flush(50)
    expect(screen.queryByText(/옮겼습니다/)).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
  })

  test('파일 복사 성공 — 복사 완료 문구가 토스트로 뜬다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(() => state, {
      handlers: [http.post(`${API}/files/20/copy`, () => HttpResponse.json(createFile({ id: 21, name: 'memo.txt' })))],
    })
    await pickRowMenu(user, 'memo.txt', '복사')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    const message = await screen.findByText(/1개 항목을 「.+」(으)?로 복사했습니다/)
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
  })

  test('일괄 이동 성공 — 개수가 든 완료 문구가 토스트로 뜬다', async () => {
    const state: Items = {
      folders: [createFolder({ id: 10, name: '문서' })],
      files: [createFile({ id: 20, name: 'memo.txt' }), createFile({ id: 21, name: 'plan.txt' })],
    }
    const { user } = await openDrive(() => state, {
      handlers: [
        http.patch(`${API}/spaces/:sid/items/move`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await selectFiles(user, 'memo.txt', 'plan.txt')
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    expect(within(picker).getByTestId('folder-picker-file')).toHaveTextContent('2개 항목')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    const message = await screen.findByText(/2개 항목을 「.+」(으)?로 옮겼습니다/)
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
  })

  test('일괄 이동이 400 이면 완료 문구를 내지 않는다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(() => state, {
      handlers: [http.patch(`${API}/spaces/:sid/items/move`, () => HttpResponse.json({ message: '이동할 수 없습니다' }, { status: 400 }))],
    })
    await selectFiles(user, 'memo.txt')
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    // 오류 토스트가 뜬 뒤에 판정한다 — 늦게 오는 성공 문구를 놓치지 않게.
    expect(await screen.findByText('이동할 수 없습니다')).toBeInTheDocument()
    await flush(50)
    expect(screen.queryByText(/옮겼습니다/)).not.toBeInTheDocument()
  })

  test('창으로 이동에 성공하면 끌어 옮기기 토스트를 닫는다', async () => {
    const state = oneFileState()
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await showDragMoveToast()
    await pickFileTarget(user, '이동')
    await waitFor(() => expect(screen.queryByText('되돌리기')).not.toBeInTheDocument())
  })

  test('관련 없는 항목을 창으로 옮기면 끌어 옮기기 토스트는 그대로 둔다', async () => {
    const state = oneFileState()
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    // 끌기는 다른 파일(99)을 옮긴 것 — memo.txt 이동은 그 되돌리기와 겹치지 않는다
    await showDragMoveToast({ fileIds: [99], folderIds: [] })
    await pickFileTarget(user, '이동')
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
    // 닫힌 토스트는 사라지는 애니메이션(sonner 200ms) 뒤에야 DOM 에서 빠진다 — 그만큼 흘려 보낸 뒤에도 남아 있어야 거짓 통과가 아니다.
    await flush(400)
    await expectDragToastKept()
  })

  test('폴더를 창으로 옮겨 끌기 묶음과 겹치면 끌어 옮기기 토스트를 닫는다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' }), createFolder({ id: 11, name: '자료' })], files: [] }
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          state.folders = state.folders.filter((f) => f.id !== 11)
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await showDragMoveToast({ fileIds: [], folderIds: [11] })
    // 폴더 행은 ⋯ 메뉴 없이 「<이름> 이동」 단추를 둔다
    await user.click(within(await rowOf('자료')).getByRole('button', { name: '자료 이동' }))
    await confirmPickerAtDocs(user)
    await waitFor(() => expect(screen.queryByText('되돌리기')).not.toBeInTheDocument())
  })

  test('창으로 이동이 실패하면 끌어 옮기기 토스트를 닫지 않는다', async () => {
    const state = oneFileState()
    let requested = 0
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          requested += 1
          return HttpResponse.json({ status: 400, message: '이동할 수 없는 위치입니다' }, { status: 400 })
        }),
      ],
    })
    await showDragMoveToast()
    await pickFileTarget(user, '이동')
    await waitFor(() => expect(requested).toBe(1))
    await expectDragToastKeptAfterFailure()
  })

  test('창으로 복사에 성공해도 끌어 옮기기 토스트는 그대로 둔다', async () => {
    const state = oneFileState()
    let copied = 0
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.post(`${API}/files/20/copy`, () => {
          copied += 1
          return HttpResponse.json(createFile({ id: 21, name: 'memo (1).txt' }), { status: 201 })
        }),
      ],
    })
    await showDragMoveToast()
    await pickFileTarget(user, '복사')
    await waitFor(() => expect(copied).toBe(1))
    await expectDragToastKept()
  })

  // 일괄 이동 창: moveItems 의 성공 여부로 가른다 — memo.txt 를 선택해 「문서」로 옮긴다.
  async function bulkMoveToDocs(user: ReturnType<typeof renderScreen>['user']) {
    await user.click(await screen.findByRole('checkbox', { name: 'memo.txt 선택' }))
    await user.click(screen.getByTestId('bulk-move'))
    await confirmPickerAtDocs(user)
  }

  test('일괄 이동 창이 성공하면 끌어 옮기기 토스트를 닫는다', async () => {
    const state = oneFileState()
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await showDragMoveToast()
    await bulkMoveToDocs(user)
    await waitFor(() => expect(screen.queryByText('되돌리기')).not.toBeInTheDocument())
  })

  test('일괄 이동 창이 실패하면 끌어 옮기기 토스트를 닫지 않는다', async () => {
    const state = oneFileState()
    let requested = 0
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
          requested += 1
          return HttpResponse.json({ status: 400, message: '이동할 수 없는 위치입니다' }, { status: 400 })
        }),
      ],
    })
    await showDragMoveToast()
    await bulkMoveToDocs(user)
    await waitFor(() => expect(requested).toBe(1))
    await expectDragToastKeptAfterFailure()
  })

  // WP-1527: 이동 창에서 「새 폴더」로 만든 폴더 안으로 들어가 「여기로 이동」 → 만든 폴더 id 가 이동 대상이다.
  // 보기 전용·보관 공간은 행 메뉴의 이동·복사가 막혀 창을 열 수 없으므로(DrivePage readOnly) 창 안의 버튼 숨김은 FolderPickerModal 테스트가 맡는다.
  test('이동 창에서 새 폴더를 만들면 그 폴더가 이동 대상이 된다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const moves: unknown[] = []
    const creates: unknown[] = []
    const { user } = await openDrive(() => state, {
      handlers: [
        http.post(`${API}/spaces/:sid/folders`, async ({ request }) => {
          const body = await request.json()
          creates.push(body)
          return HttpResponse.json(createFolder({ id: 77, name: '보관' }))
        }),
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, async ({ request }) => {
          moves.push(await request.json())
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByTestId('folder-picker-new'))
    await user.type(within(picker).getByTestId('folder-picker-new-input'), '보관{Enter}')
    await waitFor(() => expect(within(picker).getByTestId('folder-picker-path')).toHaveTextContent('보관'))
    expect(creates).toEqual([{ parentId: null, name: '보관' }])
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(moves).toEqual([{ fileIds: [20], folderIds: [], targetFolderId: 77, expectedSource: { folderId: null } }]))
  })

  // WP-530: 폴더 행 「이동」 → 깊이 들어갔다 경로의 중간 단계로 돌아가 확정하면 그 폴더(targetParentId)로 옮긴다.
  test('폴더 이동 — 경로 중간 단계로 돌아가 확정하면 그 폴더로 옮긴다', async () => {
    const folder = (id: number, name: string, parentId: number | null) => createFolder({ id, name, parentId })
    const children: Record<string, DriveFolder[]> = {
      root: [folder(10, '2026 마케팅 자료', null), folder(12, '보관함', null)],
      '10': [folder(11, '분기 보고서', 10)],
      '11': [],
    }
    const moves: unknown[] = []
    const { user } = await openDrive((url) => ({ folders: children[url.searchParams.get('parentId') ?? 'root'] ?? [], files: [] }), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, async ({ request }) => {
          moves.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const row = await rowOf('보관함')
    await user.click(within(row).getByRole('button', { name: '보관함 이동' }))
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '2026 마케팅 자료' }))
    await user.click(await within(picker).findByRole('button', { name: '분기 보고서' }))
    const path = within(picker).getByTestId('folder-picker-path')
    await waitFor(() => expect(path).toHaveTextContent('팀 공간2026 마케팅 자료분기 보고서'))
    await user.click(within(path).getByRole('button', { name: '2026 마케팅 자료' }))
    expect(path).toHaveTextContent('팀 공간2026 마케팅 자료')
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(moves).toEqual([{ fileIds: [], folderIds: [12], targetFolderId: 10, expectedSource: { folderId: null } }]))
  })

  // WP-3315: 하위 폴더에서 연 이동 창은 그 폴더 경로에서 시작하고, 지금 위치라 이동이 꺼진다. 요청 모양은 그대로다.
  test('하위 폴더에서 이동을 열면 그 경로에서 열리고, 루트를 골라 확정하면 targetFolderId null 로 요청한다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt', folderId: 10 })] }
    const moves: unknown[] = []
    const { user } = await openDrive(() => state, {
      search: '?folderId=10',
      handlers: [
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }])),
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, async ({ request }) => {
          moves.push(await request.json())
          state.files = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    // 상단 경로가 뜬 뒤(폴더 경로 조회 완료)에 연다.
    await screen.findAllByText('문서함', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    expect(within(picker).getByRole('heading', { name: '이동' })).toBeInTheDocument()
    expect(within(picker).getByTestId('folder-picker-file')).toHaveTextContent('memo.txt')
    expect(within(picker).getByTestId('folder-picker-path')).toHaveTextContent('팀 공간문서함')
    expect(within(picker).getByTestId('folder-picker-confirm')).toBeDisabled()
    await user.click(within(picker).getByTestId('folder-picker-space-root'))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(moves).toEqual([{ fileIds: [20], folderIds: [], targetFolderId: null, expectedSource: { folderId: 10 } }]))
  })

  // WP-3315: 복사는 지금 위치를 골라도 켜져 있다(이동만 끈다).
  test('하위 폴더에서 복사를 열면 그 경로에서 열리고 「여기로 복사」가 켜져 있다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt', folderId: 10 })] }
    const { user } = await openDrive(() => state, {
      search: '?folderId=10',
      handlers: [http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }]))],
    })
    await screen.findAllByText('문서함', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await pickRowMenu(user, 'memo.txt', '복사')
    const picker = await screen.findByTestId('folder-picker')
    expect(within(picker).getByTestId('folder-picker-path')).toHaveTextContent('팀 공간문서함')
    const confirm = within(picker).getByTestId('folder-picker-confirm')
    expect(confirm).toHaveTextContent('여기로 복사')
    expect(confirm).toBeEnabled()
  })

  // WP-3315: 「지금 위치」는 창을 연 시점의 폴더다 — 창이 열린 채 뒤로 가도 경로와 이동 끔 판정이 어긋나지 않는다.
  test('이동 창이 열린 채 뒤로 가도 연 시점의 폴더에서는 「여기로 이동」이 꺼져 있다', async () => {
    const root: Items = { folders: [createFolder({ id: 10, name: '문서함' })], files: [] }
    const inside: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt', folderId: 10 })] }
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? inside : root), {
      handlers: [http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }]))],
    })
    await user.click(await screen.findByRole('button', { name: '문서함' }))
    await screen.findByText('memo.txt')
    // 상단 경로가 뜬 뒤(폴더 경로 조회 완료)에 연다.
    await screen.findAllByText('문서함')
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    expect(within(picker).getByTestId('folder-picker-confirm')).toBeDisabled()
    act(() => window.history.back())
    // 창 뒤의 목록이 루트로 바뀐 뒤에 판정한다.
    await waitFor(() => expect(screen.queryByText('memo.txt', { selector: 'li *' })).not.toBeInTheDocument())
    expect(within(picker).getByTestId('folder-picker-path')).toHaveTextContent('팀 공간문서함')
    expect(within(picker).getByTestId('folder-picker-confirm')).toBeDisabled()
  })

  // WP-3315: 일괄 이동은 창을 연 시점의 선택(개수·본문)을 쓴다 — 뒤로 가면 화면 선택이 비워져 「0개 항목」·빈 이동이 됐었다.
  test('일괄 이동 창이 열린 채 뒤로 가도 연 시점의 선택 개수를 보이고 그 항목을 옮긴다', async () => {
    const root: Items = { folders: [createFolder({ id: 10, name: '문서함' })], files: [] }
    const inside: Items = {
      folders: [],
      files: [createFile({ id: 20, name: 'memo.txt', folderId: 10 }), createFile({ id: 21, name: 'plan.txt', folderId: 10 })],
    }
    const moves: unknown[] = []
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? inside : root), {
      handlers: [
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }])),
        http.patch(`${API}/spaces/:sid/items/move`, async ({ request }) => {
          moves.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '문서함' }))
    await screen.findByText('memo.txt')
    await user.click(screen.getByRole('checkbox', { name: '전체 선택' }))
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
    expect(within(picker).getByTestId('folder-picker-file')).toHaveTextContent('2개 항목')
    await user.click(within(picker).getByTestId('folder-picker-space-root'))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(moves).toEqual([{ fileIds: [20, 21], folderIds: [], targetFolderId: null, expectedSource: { folderId: 10 } }]))
    expect(await screen.findByText(/2개 항목을 「.+」(으)?로 옮겼습니다/)).toBeInTheDocument()
  })

  // WP-3315: 폴더 전환 중에는 이전 폴더의 행이 남는다 — 「지금 위치」는 주소가 아니라 항목이 놓인 폴더다.
  test('폴더 전환 중 남아 있는 이전 폴더 행에서 이동을 열면 그 항목의 폴더가 지금 위치다', async () => {
    const listing = gate()
    const root: Items = { folders: [createFolder({ id: 10, name: '문서함' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(root, {
      handlers: [
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }])),
        http.get(`${API}/spaces/:sid/items`, async ({ request }) => {
          if (new URL(request.url).searchParams.get('parentId') !== '10') return HttpResponse.json(root)
          await listing.promise
          return HttpResponse.json({ folders: [], files: [] })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '문서함' }))
    // 상단 경로(지금 폴더 10)가 뜬 뒤에 남아 있는 루트 행에서 연다.
    await screen.findByTestId('drive-crumb-10')
    await pickRowMenu(user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    expect(within(picker).getByTestId('folder-picker-space-root')).toHaveTextContent(/^팀 공간$/)
    expect(within(picker).getByTestId('folder-picker-path')).not.toHaveTextContent('문서함')
    expect(within(picker).getByTestId('folder-picker-confirm')).toBeDisabled()
    listing.release()
  })

  /** 행 체크박스로 파일을 고른다. */
  async function selectFiles(user: ReturnType<typeof renderScreen>['user'], ...names: string[]) {
    for (const name of names) await user.click(await screen.findByRole('checkbox', { name: `${name} 선택` }))
  }

  // 공간마다 다른 목록 — 2번 공간에서 1번 공간으로 옮겨 간 뒤 뒤로 가 공간 전환을 만든다.
  async function openSpace1FromSpace2() {
    const { user } = renderDrivePage(2, {
      extra: <Link to="/drive/spaces/1">1번 공간</Link>,
      handlers: [
        http.get(`${API}/spaces/:sid/items`, ({ params }) =>
          HttpResponse.json({ folders: [], files: [createFile({ id: Number(params.sid) * 100, name: `space${String(params.sid)}.txt` })] }),
        ),
        ...driveBaseHandlers({ items: { folders: [], files: [] } }),
      ],
    })
    await screen.findByText('space2.txt', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(screen.getByRole('link', { name: '1번 공간' }))
    await screen.findByText('space1.txt')
    return user
  }

  /** 창이 열린 채 뒤로 가 공간이 바뀌면 창이 닫힌다. */
  async function expectClosedOnBack(testId: string) {
    await screen.findByTestId(testId)
    act(() => window.history.back())
    expect(await screen.findByText('space2.txt')).toBeInTheDocument()
    expect(screen.queryByTestId(testId)).not.toBeInTheDocument()
  }

  test('이동 창이 열린 채 공간이 바뀌면 닫는다', async () => {
    const user = await openSpace1FromSpace2()
    await pickRowMenu(user, 'space1.txt', '이동')
    await expectClosedOnBack('folder-picker')
  })

  test('일괄 이동 창이 열린 채 공간이 바뀌면 닫는다', async () => {
    const user = await openSpace1FromSpace2()
    await selectFiles(user, 'space1.txt')
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    await expectClosedOnBack('folder-picker')
  })

  // WP-3466: 확인 창은 연 화면의 항목을 지운다 — 뒤로 가기로 화면이 바뀌면 닫혀, 앞 화면의 항목이 지워지지 않는다.
  test('삭제 확인 창이 열린 채 공간이 바뀌면 닫는다(WP-3466)', async () => {
    const user = await openSpace1FromSpace2()
    await pickRowMenu(user, 'space1.txt', '삭제')
    await expectClosedOnBack('drive-confirm-dialog')
  })

  test('삭제 확인 창이 열린 채 폴더가 바뀌면 닫는다(WP-3466)', async () => {
    const root: Items = { folders: [createFolder({ id: 10, name: '문서함' })], files: [] }
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? { folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] } : root), {
      handlers: [http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }]))],
    })
    await user.click(await screen.findByRole('button', { name: '문서함' }))
    await pickRowMenu(user, 'memo.txt', '삭제')
    await screen.findByTestId('drive-confirm-dialog')
    act(() => window.history.back())
    expect(await screen.findByText('문서함')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('drive-confirm-dialog')).not.toBeInTheDocument())
  })

  test('휴지통 비우기 확인 창이 열린 채 뒤로 가 휴지통을 벗어나면 닫는다(WP-3466)', async () => {
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] }, {
      handlers: [http.get(`${API}/spaces/${SPACE_ID}/trash`, () => HttpResponse.json(makeTrashList()))],
    })
    await user.click(screen.getByTestId('trash-toggle'))
    const trash = await screen.findByTestId('trash-view')
    await user.click(within(trash).getByRole('button', { name: '휴지통 비우기' }))
    await screen.findByTestId('drive-confirm-dialog')
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('trash-view')).not.toBeInTheDocument())
    expect(screen.queryByTestId('drive-confirm-dialog')).not.toBeInTheDocument()
  })

  test('복사가 실패하면 창이 남고, 다시 고른 위치로 성공하면 닫힌다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? { folders: [], files: [] } : state), {
      handlers: [
        http.post(`${API}/files/20/copy`, async ({ request }) => {
          const { targetFolderId } = (await request.json()) as { targetFolderId: number | null }
          return targetFolderId == null
            ? HttpResponse.json({ message: '같은 이름의 파일이 있습니다' }, { status: 409 })
            : HttpResponse.json(createFile({ id: 21, name: 'memo.txt' }))
        }),
      ],
    })
    await pickRowMenu(user, 'memo.txt', '복사')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    expect(await screen.findByText('같은 이름의 파일이 있습니다')).toBeInTheDocument()
    await flush(50)
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
  })

  /**
   * memo.txt 의 이동·복사가 처음엔 실패하고, 그 뒤 연 폴더(루트) 재조회는 listing 을 풀 때까지 붙잡힌다.
   * 두 번째부터의 요청 응답은 retry 가 정한다. 「문서」를 고른 창과 확정 단추를 돌려준다.
   */
  async function openFailingPicker(item: '이동' | '복사', retry: () => Response | Promise<Response>) {
    const listing = gate()
    const state = oneFileState()
    let requested = 0
    let held = false
    const respond = () => {
      requested += 1
      return requested === 1 ? HttpResponse.json({ message: '이동할 수 없습니다' }, { status: 400 }) : retry()
    }
    const { user } = await openDrive(listOf(state), {
      handlers: [
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, respond),
        http.post(`${API}/files/20/copy`, respond),
        http.get(`${API}/spaces/${SPACE_ID}/items`, async ({ request }) => {
          if (requested > 0 && !new URL(request.url).searchParams.has('parentId')) {
            held = true
            await listing.promise
          }
          return undefined
        }),
      ],
    })
    await pickRowMenu(user, 'memo.txt', item)
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    const confirm = within(picker).getByTestId('folder-picker-confirm')
    await user.click(confirm)
    expect(await screen.findByText('이동할 수 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(held).toBe(true))
    return { user, confirm, listing, state, requested: () => requested }
  }

  // WP-3373: 실패 뒤 정리(목록 재조회)를 기다리느라 확정 단추를 잠가 두지 않는다.
  test.each(['이동', '복사'] as const)('한 개 %s 이 실패하면 목록을 다시 받는 중에도 바로 다시 확정할 수 있다', async (item) => {
    const view = await openFailingPicker(item, () => HttpResponse.json({ message: '이동할 수 없습니다' }, { status: 400 }))
    await waitFor(() => expect(view.confirm).not.toHaveAttribute('aria-disabled'))
    expect(view.confirm).toHaveFocus()
    await view.user.click(view.confirm)
    await waitFor(() => expect(view.requested()).toBe(2))
    view.listing.release()
  })

  // WP-3373: 두 번째 요청이 도는 중에 앞 정리가 「사라졌다」고 판단하면 창을 닫고 거짓 안내를 낸다.
  test('앞 실패의 정리가 끝나기 전에 다시 확정하면 앞 정리가 창을 닫거나 알리지 않는다', async () => {
    const request = gate()
    const view = await openFailingPicker('이동', async () => {
      await request.promise
      return new HttpResponse(null, { status: 204 })
    })
    await waitFor(() => expect(view.confirm).not.toHaveAttribute('aria-disabled'))
    await view.user.click(view.confirm)
    await waitFor(() => expect(view.requested()).toBe(2))
    // 두 번째 이동이 서버에서는 이미 반영돼, 앞 정리의 조회에는 항목이 없다.
    view.state.files = []
    view.listing.release()
    await waitFor(() => expect(screen.queryByText('memo.txt', { selector: 'li *' })).not.toBeInTheDocument())
    await flush(100)
    expect(screen.queryByText('옮길 항목이 이미 삭제되었거나 다른 곳으로 옮겨졌습니다.')).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
    request.release()
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    expect(await screen.findByText('1개 항목을 「문서」로 옮겼습니다')).toBeInTheDocument()
  })

  test('일괄 이동이 실패하면 창과 선택이 남는다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    const { user } = await openDrive(() => state, {
      handlers: [http.patch(`${API}/spaces/:sid/items/move`, () => HttpResponse.json({ message: '이동할 수 없습니다' }, { status: 400 }))],
    })
    await selectFiles(user, 'memo.txt')
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    expect(await screen.findByText('이동할 수 없습니다')).toBeInTheDocument()
    await flush(50)
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
    await user.click(within(picker).getByRole('button', { name: '취소' }))
    expect(screen.getByTestId('bulk-toolbar')).toHaveTextContent('선택 1개')
  })

  /** 두 파일을 골라 일괄 이동 창을 연 뒤, 다른 사람이 remaining 만 남긴 것처럼 목록을 다시 불러온다. */
  async function openBulkThenRemoveOthers(remaining: DriveFile[]) {
    const state: Items = {
      folders: [createFolder({ id: 10, name: '문서' })],
      files: [createFile({ id: 20, name: 'memo.txt' }), createFile({ id: 21, name: 'plan.txt' })],
    }
    const moves: unknown[] = []
    const view = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? { folders: [], files: [] } : state), {
      handlers: [
        http.patch(`${API}/spaces/:sid/items/move`, async ({ request }) => {
          moves.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await selectFiles(view.user, 'memo.txt', 'plan.txt')
    await view.user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    state.files = remaining
    await act(() => view.queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(SPACE_ID) }))
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
    expect(within(picker).getByTestId('folder-picker-file')).toHaveTextContent('2개 항목')
    await view.user.click(within(picker).getByRole('button', { name: '문서' }))
    await view.user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    return moves
  }

  test('일괄 이동 창이 열린 사이 사라진 항목은 빼고 옮긴다', async () => {
    const moves = await openBulkThenRemoveOthers([createFile({ id: 21, name: 'plan.txt' })])
    expect(moves).toEqual([{ fileIds: [21], folderIds: [], targetFolderId: 10, expectedSource: { folderId: null } }])
    expect(await screen.findByText(/1개 항목을 「문서」(으)?로 옮겼습니다/)).toBeInTheDocument()
  })

  test('일괄 이동 창의 항목이 모두 사라졌으면 요청 없이 닫고 알린다', async () => {
    const moves = await openBulkThenRemoveOthers([])
    expect(await screen.findByText('옮길 항목이 이미 삭제되었거나 다른 곳으로 옮겨졌습니다.')).toBeInTheDocument()
    expect(moves).toEqual([])
  })

  /**
   * 하위 폴더(10)에서 두 파일을 골라 창을 연 뒤 루트로 뒤로 간다. respond 는 일괄 이동 요청마다의 응답이고,
   * inside 를 바꾸면 그사이 다른 사람이 지우거나 옮긴 것이 된다(화면은 루트라 다시 받지 않는다).
   */
  async function openBulkThenGoBack(respond: (attempt: number) => Response | Promise<Response>, listInside?: () => Promise<void>) {
    const root: Items = { folders: [createFolder({ id: 10, name: '문서함' })], files: [] }
    const inside: Items = {
      folders: [],
      files: [createFile({ id: 20, name: 'memo.txt', folderId: 10 }), createFile({ id: 21, name: 'plan.txt', folderId: 10 })],
    }
    const moves: unknown[] = []
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? inside : root), {
      handlers: [
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }])),
        http.patch(`${API}/spaces/:sid/items/move`, async ({ request }) => {
          moves.push(await request.json())
          return respond(moves.length)
        }),
        // 실패 뒤 정리의 목록 조회를 붙잡을 때만 — 그 밖에는 기본 목록 핸들러로 넘긴다.
        http.get(`${API}/spaces/:sid/items`, async ({ request }) => {
          if (moves.length > 0 && new URL(request.url).searchParams.get('parentId') === '10') await listInside?.()
          return undefined
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '문서함' }))
    await selectFiles(user, 'memo.txt', 'plan.txt')
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
    await user.click(within(picker).getByTestId('folder-picker-space-root'))
    return { user, picker, inside, moves }
  }

  const sourceChanged = () => HttpResponse.json({ message: '원본이 바뀌었습니다', errors: { code: 'DRIVE_MOVE_SOURCE_CHANGED' } }, { status: 409 })
  const ok = () => new HttpResponse(null, { status: 204 })

  // WP-3315: 그사이 옮겨진 항목은 끌어오지 않는다 — 서버 거절은 되돌리기와 다른 문구로 알리고, 창에서 그 항목을 뺀다.
  test('일괄 이동 중 다른 곳으로 옮겨진 항목이 있으면 이동 문구로 알리고 남은 것만 다시 옮긴다', async () => {
    const view = await openBulkThenGoBack((attempt) => (attempt === 1 ? sourceChanged() : ok()))
    view.inside.files = [createFile({ id: 21, name: 'plan.txt', folderId: 10 })]
    const confirm = within(view.picker).getByTestId('folder-picker-confirm')
    await view.user.click(confirm)
    expect(await screen.findByText('그사이 다른 곳으로 옮겨진 항목이 있어 옮기지 않았습니다')).toBeInTheDocument()
    expect(screen.queryByText(/되돌리지 않았습니다/)).not.toBeInTheDocument()
    await waitFor(() => expect(within(view.picker).getByTestId('folder-picker-file')).toHaveTextContent('1개 항목'))
    await view.user.click(confirm)
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    expect(view.moves).toEqual([
      { fileIds: [20, 21], folderIds: [], targetFolderId: null, expectedSource: { folderId: 10 } },
      { fileIds: [21], folderIds: [], targetFolderId: null, expectedSource: { folderId: 10 } },
    ])
  })

  // WP-3315: 지워진 항목(404)도 창에서 빼 다음 시도가 같은 실패를 반복하지 않는다.
  test('일괄 이동 항목이 지워져 실패하면 다음 시도는 남은 것만 옮긴다', async () => {
    const view = await openBulkThenGoBack((attempt) =>
      attempt === 1 ? HttpResponse.json({ message: '파일을 찾을 수 없습니다' }, { status: 404 }) : ok(),
    )
    view.inside.files = [createFile({ id: 21, name: 'plan.txt', folderId: 10 })]
    const confirm = within(view.picker).getByTestId('folder-picker-confirm')
    await view.user.click(confirm)
    await waitFor(() => expect(within(view.picker).getByTestId('folder-picker-file')).toHaveTextContent('1개 항목'))
    await view.user.click(confirm)
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    expect(view.moves.at(-1)).toMatchObject({ fileIds: [21] })
  })

  test('일괄 이동이 실패했고 남은 항목이 없으면 창을 닫고 알린다', async () => {
    const view = await openBulkThenGoBack(sourceChanged)
    view.inside.files = []
    await view.user.click(within(view.picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    expect(await screen.findByText('옮길 항목이 이미 삭제되었거나 다른 곳으로 옮겨졌습니다.')).toBeInTheDocument()
  })

  /** memo.txt 의 이동·복사 창을 행 메뉴(single)나 일괄 선택(bulk, 이동만)으로 연다. */
  async function openMovePicker(user: ReturnType<typeof renderScreen>['user'], open: 'single' | 'bulk', item: '이동' | '복사' = '이동') {
    if (open === 'single') await pickRowMenu(user, 'memo.txt', item)
    else {
      await selectFiles(user, 'memo.txt')
      await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    }
    return screen.findByTestId('folder-picker')
  }

  /** 폴더(10) 경로 응답을 붙잡아 둔 채 그 안의 파일에서 창을 연다. respond 로 경로 응답을 정한다. */
  async function openBeforePath(open: 'single' | 'bulk', item: '이동' | '복사', respond?: () => Response) {
    const path = gate()
    const inside: Items = {
      folders: [createFolder({ id: 11, name: '하위', parentId: 10 })],
      files: [createFile({ id: 20, name: 'memo.txt', folderId: 10 })],
    }
    const root: Items = { folders: [createFolder({ id: 10, name: '문서함' })], files: [] }
    const { user } = await openDrive((url) => (url.searchParams.get('parentId') === '10' ? inside : root), {
      handlers: [
        http.get(`${API}/folders/10/path`, async () => {
          await path.promise
          return respond ? respond() : HttpResponse.json([{ id: 10, name: '문서함' }])
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '문서함' }))
    await screen.findByText('memo.txt')
    const picker = await openMovePicker(user, open, item)
    return {
      user,
      picker,
      path,
      pathBar: within(picker).getByTestId('folder-picker-path'),
      confirm: within(picker).getByTestId('folder-picker-confirm'),
    }
  }

  // WP-3315: 경로가 늦게 오면 창이 루트에 열린 채 「여기로 복사」가 루트에 복사했다 — 정해질 때까지 끄고, 도착하면 그 폴더로 옮긴다.
  test.each([
    ['single', '이동'],
    ['single', '복사'],
    ['bulk', '이동'],
  ] as const)('폴더 경로가 늦게 오면(%s %s) 그때까지 확정이 꺼지고 도착하면 원래 폴더로 간다', async (open, item) => {
    const view = await openBeforePath(open, item)
    expect(view.confirm).toBeDisabled()
    expect(within(view.picker).getByTestId('folder-picker-new')).toBeDisabled()
    view.path.release()
    await waitFor(() => expect(view.pathBar).toHaveTextContent('팀 공간문서함'))
    expect(within(view.picker).getByTestId('folder-picker-new')).toBeEnabled()
    if (item === '복사') expect(view.confirm).toBeEnabled()
    else expect(view.confirm).toBeDisabled()
  })

  test('폴더 경로가 오기 전에 창 안에서 위치를 골랐으면 늦은 경로가 옮기지 않는다', async () => {
    const view = await openBeforePath('single', '복사')
    await view.user.click(within(view.picker).getByTestId('folder-picker-space-root'))
    expect(view.confirm).toBeEnabled()
    view.path.release()
    await flush(50)
    expect(within(view.picker).getByTestId('folder-picker-space-root')).toHaveTextContent(/^팀 공간$/)
    expect(view.pathBar).not.toHaveTextContent('문서함')
  })

  test.each(['single', 'bulk'] as const)('폴더 경로가 뒤로 간 뒤에 와도(%s) 원래 폴더로 간다', async (open) => {
    const view = await openBeforePath(open, '이동')
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByText('memo.txt', { selector: 'li *' })).not.toBeInTheDocument())
    view.path.release()
    await waitFor(() => expect(view.pathBar).toHaveTextContent('팀 공간문서함'))
    expect(view.confirm).toBeDisabled()
  })

  test.each([
    ['single', '복사'],
    ['bulk', '이동'],
  ] as const)('폴더 경로를 받지 못하면(%s %s) 위치를 직접 고를 때까지 확정이 꺼진다', async (open, item) => {
    const view = await openBeforePath(open, item, () => HttpResponse.json({ message: '오류' }, { status: 500 }))
    view.path.release()
    expect(await within(view.picker).findByTestId('folder-picker-path-failed')).toBeInTheDocument()
    expect(view.confirm).toBeDisabled()
    await view.user.click(within(view.picker).getByTestId('folder-picker-space-root'))
    expect(view.confirm).toBeEnabled()
    expect(within(view.picker).queryByTestId('folder-picker-path-failed')).not.toBeInTheDocument()
  })

  /** 같은 틱에 두 번 누른다 — fireEvent 는 매번 다시 그려 두 번째 클릭이 처리 중 잠금에 막혀 중복 방지를 가르지 못한다. */
  function doubleClickSameTick(el: HTMLElement) {
    act(() => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  // WP-3315: 두 번째 일괄 이동은 DRIVE_MOVE_SOURCE_CHANGED 로 실패해 거짓 안내를 낸다 — 요청 중 재확정은 무시한다.
  test.each(['single', 'bulk'] as const)('이동 확정을 연달아 눌러도(%s) 한 번만 요청하고 요청 중에는 잠긴다', async (open) => {
    const request = gate()
    const state = oneFileState()
    let requested = 0
    const respond = async () => {
      requested += 1
      await request.promise
      return new HttpResponse(null, { status: 204 })
    }
    const { user } = await openDrive(listOf(state), {
      handlers: [http.patch(`${API}/spaces/:sid/items/move`, respond)],
    })
    const picker = await openMovePicker(user, open)
    await user.click(within(picker).getByRole('button', { name: '문서' }))
    const confirm = within(picker).getByTestId('folder-picker-confirm')
    doubleClickSameTick(confirm)
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    await flush(50)
    expect(requested).toBe(1)
    request.release()
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
  })

  test('일괄 이동이 실패하면 창의 항목을 정리할 때까지 확정이 잠겨 있다', async () => {
    const listing = gate()
    let held = false
    const view = await openBulkThenGoBack(sourceChanged, () => {
      held = true
      return listing.promise
    })
    view.inside.files = [createFile({ id: 21, name: 'plan.txt', folderId: 10 })]
    const confirm = within(view.picker).getByTestId('folder-picker-confirm')
    await view.user.click(confirm)
    await waitFor(() => expect(held).toBe(true))
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    listing.release()
    await waitFor(() => expect(within(view.picker).getByTestId('folder-picker-file')).toHaveTextContent('1개 항목'))
    await waitFor(() => expect(confirm).not.toHaveAttribute('aria-disabled'))
  })

  // WP-3315: 정리가 끝나기 전에 창을 닫았거나 새 창을 열었으면 그 창의 안내·초점 이동을 하지 않는다.
  test.each(['closed', 'replaced'] as const)('실패한 일괄 이동 창이 정리 중에 %s 면 뒤늦게 알리거나 초점을 옮기지 않는다', async (how) => {
    const listing = gate()
    let held = false
    const view = await openBulkThenGoBack(sourceChanged, () => {
      held = true
      return listing.promise
    })
    view.inside.files = []
    await view.user.click(within(view.picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(held).toBe(true))
    await view.user.click(within(view.picker).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    if (how === 'replaced') {
      await view.user.click(within(await rowOf('문서함')).getByRole('button', { name: '문서함 이동' }))
      await screen.findByTestId('folder-picker')
    }
    const focused = document.activeElement
    listing.release()
    await flush(100)
    expect(screen.queryByText('옮길 항목이 이미 삭제되었거나 다른 곳으로 옮겨졌습니다.')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(focused)
    if (how === 'replaced') expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
  })

  test('폴더 경로를 받는 동안 알리고, 도착하면 거둔다', async () => {
    const view = await openBeforePath('single', '이동')
    expect(within(view.picker).getByRole('status')).toHaveTextContent('위치를 불러오는 중…')
    view.path.release()
    await waitFor(() => expect(within(view.picker).queryByText('위치를 불러오는 중…')).not.toBeInTheDocument())
  })

  test('폴더 경로를 받는 동안 위치를 직접 고르면 안내를 거둔다', async () => {
    const view = await openBeforePath('single', '복사')
    await view.user.click(within(view.picker).getByTestId('folder-picker-space-root'))
    expect(within(view.picker).queryByText('위치를 불러오는 중…')).not.toBeInTheDocument()
    view.path.release()
  })

  test('일괄 이동 창에서 고른 폴더는 들어갈 수 없다', async () => {
    const { user } = await openDrive({ folders: [createFolder({ id: 10, name: '문서' }), createFolder({ id: 11, name: '자료' })], files: [] })
    await user.click(await screen.findByRole('checkbox', { name: '문서 선택' }))
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    expect(within(picker).getByRole('button', { name: '문서' })).toBeDisabled()
    expect(within(picker).getByRole('button', { name: '자료' })).toBeEnabled()
  })

  // #319: 폴더 선택 창은 Esc·바깥(오버레이) 누름으로 닫힌다(shadcn Dialog).
  test('폴더 선택 창은 Esc 와 바깥 누름으로 닫힌다', async () => {
    const { user } = await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [] })
    const row = await rowOf('문서')
    await user.click(within(row).getByRole('button', { name: '문서 이동' }))
    await screen.findByTestId('folder-picker')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())

    await user.click(within(row).getByRole('button', { name: '문서 이동' }))
    await screen.findByTestId('folder-picker')
    // 모달이 바깥 포인터를 막아(pointer-events: none) user.click 대신 바깥 pointerdown 을 직접 보낸다(Radix 바깥 닫기).
    fireEvent.pointerDown(document.body)
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
  })
})

describe('썸네일', () => {
  afterEach(() => vi.unstubAllGlobals())

  // #615: 썸네일 404(생성 실패)는 캐시되어, 하위 폴더를 오가며 목록이 다시 그려져도 같은 요청을 반복하지 않는다.
  // 뷰포트 진입 판정(IntersectionObserver)은 레이아웃이라, 여기선 관찰하자마자 보인다고 알리는 관찰자로 바꾼다.
  test('썸네일 404 는 폴더를 오가도 다시 요청하지 않는다', async () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        private cb: IntersectionObserverCallback
        constructor(cb: IntersectionObserverCallback) {
          this.cb = cb
        }
        observe() {
          queueMicrotask(() => this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return []
        }
      },
    )
    let thumbs = 0
    const root: Items = { folders: [createFolder({ id: 30, name: 'sub' })], files: [createFile({ id: 14, name: 'broken.png', mimeType: 'image/png', category: 'IMAGE' })] }
    const { user, location } = await openDrive((url) => (url.searchParams.get('parentId') ? { folders: [], files: [] } : root), {
      handlers: [
        http.get(`${API}/folders/30/path`, () => HttpResponse.json([{ id: 30, name: 'sub' }])),
        http.get(`${API}/files/14/thumbnail`, () => {
          thumbs++
          return HttpResponse.json({}, { status: 404 })
        }),
      ],
    })
    await screen.findByText('broken.png')
    await waitFor(() => expect(thumbs).toBe(1))
    for (let i = 0; i < 3; i++) {
      await user.click(screen.getByRole('button', { name: 'sub' }))
      await waitFor(() => expect(location()).toMatch(/folderId=30/))
      // 하위 폴더 목록(빈 폴더)으로 바뀌어 썸네일 행이 내려갔다가, 루트로 돌아오며 다시 올라온다.
      await waitFor(() => expect(screen.queryByText('broken.png')).not.toBeInTheDocument())
      await user.click(screen.getByTestId('drive-root'))
      await screen.findByText('broken.png')
    }
    await flush(50)
    expect(thumbs).toBe(1)
  })
})

describe('미리보기', () => {
  // 이미지 파일을 누르면 미리보기에 그 콘텐츠를 이미지로 그린다(objectURL — 픽셀은 E2E 몫이 아니라 관심 밖).
  test('이미지 파일을 누르면 미리보기에 이미지가 보인다', async () => {
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 70, name: 'photo.png', mimeType: 'image/png', sizeBytes: 100, category: 'IMAGE' })] }, {
      handlers: [
        http.get(`${API}/files/70/content`, () => new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })),
        ...fileSideHandlers(70),
      ],
    })
    await user.click(await screen.findByRole('button', { name: 'photo.png' }))
    const body = await screen.findByTestId('preview-body')
    await waitFor(() => expect(body.querySelector('img')).not.toBeNull())
  })
})

// 「드라이브에서 열기」 도착(WP-1732) — ?highlight=<파일 id> 는 뷰어를 열지 않고 그 폴더 목록에서 행을 잠시 강조하고 보이게 스크롤한 뒤,
// 주소에서 highlight 만 replace 로 지운다(새로고침·뒤로 가기에서 다시 강조하지 않게). 실제 스크롤 위치는 라이브 확인에서 본다.
describe('드라이브에서 열기 도착 강조', () => {
  const many: Items = { folders: [], files: manyMeetingNotes() }
  // 하위 폴더(10) 목록 — 폴더 이동·하위 폴더 경로 판정이 함께 쓴다.
  const inner = createFile({ id: 31, name: 'inner.txt', folderId: 10 })
  const byFolder = (url: URL): Items => (url.searchParams.get('parentId') === '10' ? { folders: [], files: [inner] } : many)
  const folder10Path = http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }]))
  /** 강조한 행(data-highlighted="true") — 강조 여부는 이 속성 하나로 본다(색·애니메이션은 속성에 걸린 CSS). */
  const highlightedRows = () => document.querySelectorAll('[data-highlighted="true"]')

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('목록에 있는 파일은 행을 강조하고 그 행으로 스크롤하며, 뷰어는 열지 않고 주소에서 highlight 만 지운다', async () => {
    const scrolled = spyScrollIntoView()
    const lengthBefore = window.history.length
    const { location } = await openDrive(many, { search: '?highlight=129' })
    const row = await screen.findByTestId('drive-row-file-129')
    await waitFor(() => expect(row).toHaveAttribute('data-highlighted', 'true'))
    // 다른 행은 강조하지 않는다
    expect(highlightedRows()).toHaveLength(1)
    await waitFor(() => expect(scrolled).toContain(row))
    expect(scrolled.filter((el) => el === row)).toHaveLength(1)
    // 뷰어 없음
    expect(screen.queryByTestId('preview-body')).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
    // replace — 히스토리 항목이 늘지 않고 highlight 만 빠진다
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    expect(window.history.length).toBe(lengthBefore)
  })

  test('강조는 머문 뒤 흐려지는 시간까지 지나면 풀린다', async () => {
    // 실제 시간도 흐르게 둔다(MSW·RTL 대기) — 강조를 푸는 타이머만 한 번에 넘긴다.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const { location } = await openDrive(many, { search: '?highlight=101' })
    const row = await screen.findByTestId('drive-row-file-101')
    await waitFor(() => expect(row).toHaveAttribute('data-highlighted', 'true'))
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    act(() => {
      vi.advanceTimersByTime(DRIVE_ROW_HIGHLIGHT_MS)
    })
    expect(row).not.toHaveAttribute('data-highlighted')
  })

  // 다른 화면에 갔다가(목록은 캐시에 남고 낡음) 「드라이브에서 열기」로 돌아오면, 캐시 목록에는 방금 옮겨 온 파일이 없을 수 있다.
  // 재조회가 끝난 뒤 판정해야 그 파일 행을 강조한다.
  test('낡은 캐시 목록이면 재조회가 끝난 뒤 판정해 새로 생긴 파일 행을 강조한다', async () => {
    let current: Items = { folders: [], files: many.files.slice(0, 29) }
    const { user, queryClient, location } = await openDrive(many, {
      extra: (
        <>
          <Link to="/projects">이슈로</Link>
          <Link to={`/drive/spaces/${SPACE_ID}?highlight=129`}>드라이브에서 열기</Link>
        </>
      ),
      handlers: [
        http.get(`${API}/spaces/${SPACE_ID}/items`, async () => {
          await delay(150)
          return HttpResponse.json(current)
        }),
      ],
    })
    await screen.findByTestId('drive-row-file-128')
    expect(screen.queryByTestId('drive-row-file-129')).not.toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: '이슈로' }))
    await waitFor(() => expect(screen.queryByTestId('drive-page')).not.toBeInTheDocument())
    // 그사이 파일이 이 폴더로 옮겨졌다 — 캐시 목록은 낡았다(돌아오면 캐시를 먼저 그리고 다시 조회한다).
    current = many
    await queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    await user.click(screen.getByRole('link', { name: '드라이브에서 열기' }))
    const row = await screen.findByTestId('drive-row-file-129')
    await waitFor(() => expect(row).toHaveAttribute('data-highlighted', 'true'))
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
  })

  // 판정은 화면에 그린 행으로 — 이름 거르기로 숨은 파일은 강조하지 않고(보이지 않는 행이 강조된 채 남지 않게) 주소만 정리한다.
  test('이름 거르기로 숨은 파일은 강조하지 않고 주소에서 highlight 만 지운다', async () => {
    const { user, location } = await openDrive(many, {
      extra: <Link to={`/drive/spaces/${SPACE_ID}?highlight=129`}>드라이브에서 열기</Link>,
    })
    await screen.findByTestId('drive-row-file-129')
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('01 회의록')
    await waitFor(() => expect(screen.queryByTestId('drive-row-file-129')).not.toBeInTheDocument())
    await user.click(screen.getByRole('link', { name: '드라이브에서 열기' }))
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    // 거르기를 지워 행이 다시 보여도 강조돼 있지 않다.
    await user.clear(screen.getByTestId('drive-filter-input'))
    const row = await screen.findByTestId('drive-row-file-129')
    expect(row).not.toHaveAttribute('data-highlighted')
    expect(highlightedRows()).toHaveLength(0)
  })

  // 강조 중(몇 초 안)에 다른 폴더에 갔다 돌아와도 그 행이 다시 강조되지 않는다 — 폴더·공간이 바뀌면 강조를 끈다.
  test('강조 중에 폴더를 옮기면 강조가 꺼진다', async () => {
    const { user, location } = await openDrive(byFolder, {
      search: '?highlight=101',
      extra: (
        <>
          <Link to={`/drive/spaces/${SPACE_ID}?folderId=10`}>문서함으로</Link>
          <Link to={`/drive/spaces/${SPACE_ID}`}>루트로</Link>
        </>
      ),
      handlers: [folder10Path],
    })
    const row = await screen.findByTestId('drive-row-file-101')
    await waitFor(() => expect(row).toHaveAttribute('data-highlighted', 'true'))
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    await user.click(screen.getByRole('link', { name: '문서함으로' }))
    await screen.findByTestId('drive-row-file-31')
    expect(highlightedRows()).toHaveLength(0)
    await user.click(screen.getByRole('link', { name: '루트로' }))
    const back = await screen.findByTestId('drive-row-file-101')
    expect(back).not.toHaveAttribute('data-highlighted')
  })

  test('하위 폴더 경로는 folderId 를 남기고 highlight 만 지운다', async () => {
    const { location } = await openDrive(byFolder, { search: '?folderId=10&highlight=31', handlers: [folder10Path] })
    const row = await screen.findByTestId('drive-row-file-31')
    await waitFor(() => expect(row).toHaveAttribute('data-highlighted', 'true'))
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}?folderId=10`))
  })

  test('목록에 없는 파일(옮김·삭제)이면 오류 없이 목록만 보이고 주소를 정리한다', async () => {
    const { location } = await openDrive(many, { search: '?highlight=999' })
    await screen.findByTestId('drive-row-file-100')
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    expect(highlightedRows()).toHaveLength(0)
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-body')).not.toBeInTheDocument()
  })

  test('숫자가 아닌 highlight 값도 강조 없이 주소에서 지운다', async () => {
    const { location } = await openDrive(many, { search: '?highlight=abc' })
    await screen.findByTestId('drive-row-file-100')
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}`))
    expect(highlightedRows()).toHaveLength(0)
  })

  // 「파일 자체를 여는」 링크(검색 결과·복사 링크·앱 링크 카드)는 그대로 ?preview 로 뷰어를 연다.
  test('?preview 는 여전히 뷰어를 연다', async () => {
    const f = createFile({ id: 70, name: 'memo.txt', mimeType: 'text/plain', category: 'TEXT' })
    await openDrive({ folders: [], files: [f] }, {
      search: '?preview=70',
      handlers: [http.get(`${API}/files/70/content`, () => new HttpResponse('MEMO', { headers: { 'Content-Type': 'text/plain' } })), ...fileSideHandlers(70)],
    })
    const body = await screen.findByTestId('preview-body')
    await waitFor(() => expect(body).toHaveTextContent('MEMO'))
  })
})

describe('목록 조회 실패 (WP-2567)', () => {
  const itemsUrl = `${API}/spaces/${SPACE_ID}/items`
  // 초점 테스트의 getClientRects 흉내를 테스트가 실패해도 되돌린다
  afterEach(() => vi.restoreAllMocks())

  test('목록 조회가 실패하면 빈 폴더 안내 대신 오류와 다시 시도가 보인다', async () => {
    await openDrive({ folders: [], files: [] }, {
      handlers: [http.get(itemsUrl, () => HttpResponse.json({ message: 'x' }, { status: 500 }))],
    })
    expect(await screen.findByText('폴더 목록을 불러오지 못했습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(within(screen.getByTestId('drive-items-error')).getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.queryByTestId('drive-empty-folder')).toBeNull()
  })

  test('다시 시도하는 동안 오류가 남고, 성공하면 목록이 보이며 초점이 첫 행으로 간다', async () => {
    let calls = 0
    const held = gate()
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(itemsUrl, async () => {
          calls += 1
          if (calls === 1) return HttpResponse.json({ message: 'x' }, { status: 500 })
          await held.promise
          return HttpResponse.json({ folders: [createFolder({ id: 10, name: '복구된폴더' })], files: [] })
        }),
      ],
    })
    await screen.findByTestId('drive-items-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
    // jsdom 은 레이아웃이 없어 getClientRects 가 비어 모두 「보이지 않음」이다 — LoadErrorState 는 보이는 요소에만 초점을 옮기므로
    // 목록 행 안의 요소만 보이는 것으로 둔다(calendarEventNote.test.tsx 와 같은 방법).
    const original = Element.prototype.getClientRects
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      if (this.closest('[data-testid^="drive-row-"]')) return [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList
      return original.call(this)
    })
    await clickRetryAndExpectErrorKept(user, 'drive-items-error', () => calls)
    held.release()
    expect(await screen.findByText('복구된폴더')).toBeInTheDocument()
    // 다시 시도 단추가 사라져도 초점이 body 로 떨어지지 않고 불러온 목록의 첫 행으로 간다(LoadErrorState 초점 이어 주기)
    await waitFor(() => expect(screen.getByTestId('drive-row-folder-10').contains(document.activeElement)).toBe(true))
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
  })

  test('하위 폴더로 옮긴 뒤 조회가 실패하면 앞 폴더 목록 대신 오류가 보인다', async () => {
    const { user } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(itemsUrl, ({ request }) =>
          new URL(request.url).searchParams.get('parentId')
            ? HttpResponse.json({ message: 'x' }, { status: 500 })
            : HttpResponse.json({ folders: [createFolder({ id: 10, name: '문서' })], files: [] }),
        ),
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
      ],
    })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(screen.getByRole('button', { name: '문서' }))
    expect(await screen.findByText('폴더 목록을 불러오지 못했습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByTestId('drive-empty-folder')).toBeNull()
    // 행 목록은 useDeferredValue 라 안내보다 한 박자 늦게 비워진다 — 사라질 때까지 기다린다(WP-3581).
    await waitFor(() => expect(screen.queryByTestId('drive-row-folder-10')).toBeNull())
  })

  test('받아 둔 목록이 있으면 다시 부르기가 실패해도 목록을 그대로 두고 오류를 보이지 않는다', async () => {
    let fail = false
    let failedCalls = 0
    const { queryClient } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(itemsUrl, () => {
          if (!fail) return HttpResponse.json({ folders: [createFolder({ id: 10, name: '남는폴더' })], files: [] })
          failedCalls += 1
          return HttpResponse.json({ message: 'x' }, { status: 500 })
        }),
      ],
    })
    await screen.findByText('남는폴더', {}, { timeout: PAGE_LOAD_TIMEOUT })
    fail = true
    await queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    await waitFor(() => expect(failedCalls).toBeGreaterThan(0))
    expect(screen.getByText('남는폴더')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
  })
})

describe('연결이 끊긴 채 폴더 보기 (WP-3513)', () => {
  const itemsUrl = `${API}/spaces/${SPACE_ID}/items`
  /** 루트에는 「문서」 폴더, 그 안에는 파일 하나 */
  const folderHandlers = [
    http.get(itemsUrl, ({ request }) =>
      new URL(request.url).searchParams.get('parentId')
        ? HttpResponse.json({ folders: [], files: [createFile({ id: 21, name: '안쪽.txt' })] })
        : HttpResponse.json({ folders: [createFolder({ id: 10, name: '문서' })], files: [] }),
    ),
    http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
  ]

  const { goOffline, goOnline } = controlOnline()

  /** 루트 목록을 받은 뒤 끊고, 받은 적 없는 「문서」 폴더로 들어가 안내가 뜰 때까지 기다린다. */
  async function enterFolderOffline() {
    const page = await openDrive({ folders: [], files: [] }, { handlers: folderHandlers })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    goOffline()
    await page.user.click(screen.getByRole('button', { name: '문서' }))
    const error = await screen.findByTestId('drive-items-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
    return { ...page, error }
  }

  test('끊긴 채 처음 열면 빈 폴더 대신 끊김을 안내하고, 다시 연결되면 목록이 보인다', async () => {
    goOffline()
    await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [] })
    const error = await screen.findByTestId('drive-items-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(error).toHaveTextContent('다시 연결되면 저절로 불러옵니다.')
    expect(screen.queryByTestId('drive-empty-folder')).toBeNull()
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))

    goOnline()
    expect(await screen.findByText('문서')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  })

  test('받은 적 없는 하위 폴더로 들어가면 앞 폴더 행 대신 끊김을 안내하고, 받아 둔 앞 폴더는 그대로 보인다', async () => {
    const { error } = await enterFolderOffline()
    expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
    // 행 목록은 useDeferredValue 라 안내보다 한 박자 늦게 비워진다 — 사라질 때까지 기다린다(WP-3581).
    await waitFor(() => expect(screen.queryByTestId('drive-row-folder-10')).toBeNull())

    // 끊긴 채 앞 폴더로 돌아가면 받아 둔 행이 보이고 안내는 없다.
    act(() => window.history.back())
    expect(await screen.findByTestId('drive-row-folder-10')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()

    act(() => window.history.forward())
    expect(await screen.findByTestId('drive-items-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    goOnline()
    expect(await screen.findByText('안쪽.txt')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()

    act(() => window.history.back())
    expect(await screen.findByTestId('drive-row-folder-10')).toBeInTheDocument()
  })

  test('끊긴 채 들어간 폴더의 경로는 앞 폴더 것을 두지 않고, 다시 연결되면 보인다', async () => {
    await enterFolderOffline()
    expect(screen.queryByTestId('drive-crumb-10')).toBeNull()
    goOnline()
    expect(await screen.findByTestId('drive-crumb-10')).toHaveTextContent('문서')
  })

  test('끊긴 채 휴지통을 누르면 바로 알리고, 다시 연결돼도 저절로 열리지 않는다', async () => {
    const error = vi.spyOn(toast, 'error').mockClear()
    let online = false
    const { user } = await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [] }, {
      handlers: [http.get(`${API}/spaces/${SPACE_ID}/trash`, () => (online ? HttpResponse.json(makeTrashList()) : HttpResponse.error()))],
    })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    goOffline()
    await user.click(screen.getByTestId('trash-toggle'))
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('휴지통을 불러오지 못했습니다')))
    online = true
    goOnline()
    await flush(200)
    expect(screen.queryByTestId('trash-view')).toBeNull()
    await user.click(screen.getByTestId('trash-toggle'))
    expect(await screen.findByTestId('trash-view')).toBeInTheDocument()
  })

  test('거르기 글자가 있어도 끊긴 동안에는 앞 폴더 기준의 건수·거르기 빈 안내를 보이지 않는다', async () => {
    const { user } = await enterFolderOffline()
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('없는이름')
    expect(screen.queryByTestId('drive-filter-count')).toBeNull()
    expect(screen.queryByTestId('drive-filter-empty')).toBeNull()
    expect(screen.getByTestId('drive-items-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  })

  test('끊긴 폴더에서 받아 둔 휴지통으로 가면 보이지 않는 폴더 목록의 끊김을 읽지 않는다', async () => {
    const { queryClient } = await enterFolderOffline()
    queryClient.setQueryData(driveKeys.trash(SPACE_ID), { items: [] })
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
    act(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('view', 'trash')
      window.history.pushState(null, '', url)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByTestId('trash-view')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  })

  test('찾을 수 없는 폴더는 끊긴 채 다시 받아도 「찾을 수 없음」이 남고 끊김 안내가 없다', async () => {
    const { user, queryClient } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(itemsUrl, ({ request }) =>
          new URL(request.url).searchParams.get('parentId')
            ? HttpResponse.json({ message: 'x' }, { status: 404 })
            : HttpResponse.json({ folders: [createFolder({ id: 10, name: '문서' })], files: [] }),
        ),
        http.get(`${API}/folders/10/path`, () => HttpResponse.json({ message: 'x' }, { status: 404 })),
      ],
    })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(screen.getByRole('button', { name: '문서' }))
    await screen.findByTestId('drive-folder-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })
    goOffline()
    // 멈춘 재조회의 약속은 끝나지 않으므로 기다리지 않는다.
    void queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    await waitFor(() =>
      expect(queryClient.getQueryCache().findAll({ queryKey: ['drive', 'items'] }).some((q) => q.state.fetchStatus === 'paused')).toBe(true),
    )
    expect(screen.getByTestId('drive-folder-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  })
})

describe('폴더를 찾을 수 없음 (WP-2569)', () => {
  const itemsUrl = `${API}/spaces/${SPACE_ID}/items`
  const rootItems = { folders: [createFolder({ id: 10, name: '문서' })], files: [] }

  /** 하위 폴더(parentId)만 status 로 실패하고 루트는 정상인 핸들러 */
  function subfolderFails(status: number) {
    return [
      http.get(itemsUrl, async ({ request }) => {
        if (!new URL(request.url).searchParams.get('parentId')) return HttpResponse.json(rootItems)
        return HttpResponse.json({ message: 'x' }, { status })
      }),
      http.get(`${API}/folders/10/path`, () => HttpResponse.json({ message: 'x' }, { status })),
    ]
  }

  /** 하위 폴더가 status 로 실패하는 드라이브를 열고 그 폴더로 들어가 찾을 수 없음 안내가 뜰 때까지 기다린다 */
  async function openGoneSubfolder(status: number) {
    const page = await openDrive({ folders: [], files: [] }, { handlers: subfolderFails(status) })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await page.user.click(screen.getByRole('button', { name: '문서' }))
    const gone = await screen.findByTestId('drive-folder-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })
    return { ...page, gone }
  }

  test('하위 폴더 목록이 404 면 찾을 수 없음 안내와 「공간 처음으로」가 보이고, 누르면 공간 처음 목록으로 간다', async () => {
    const { user, location, gone } = await openGoneSubfolder(404)
    expect(within(gone).getByText('폴더를 찾을 수 없습니다')).toBeInTheDocument()
    expect(within(gone).getByText('폴더가 지워졌거나 볼 수 있는 권한이 없습니다.')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
    // WP-2569 없는 폴더엔 넣을 곳이 없다 — 새 폴더·업로드·링크 복사 단추가 숨는다
    expect(screen.queryByTestId('drive-new-folder')).toBeNull()
    expect(screen.queryByTestId('drive-upload')).toBeNull()
    expect(screen.queryByTestId('copy-link-button')).toBeNull()
    // 고를 항목도 열도 없으니 전체 선택·열 머리를 그리지 않는다
    expect(screen.queryByTestId('select-all')).toBeNull()
    expect(screen.queryByTestId('drive-column-header')).toBeNull()
    await user.click(within(gone).getByRole('button', { name: '공간 처음으로' }))
    expect(await screen.findByText('문서')).toBeInTheDocument()
    expect(await screen.findByTestId('drive-column-header')).toBeInTheDocument()
    // 공간 처음 목록이 성공하면 단추가 다시 보인다
    expect(await screen.findByTestId('drive-new-folder')).toBeInTheDocument()
    expect(screen.getByTestId('drive-upload')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('drive-folder-not-found')).toBeNull())
    expect(location()).not.toMatch(/folderId/)
  })

  test('찾을 수 없는 폴더에 파일을 끌어 오면 휴지통 문구가 아니라 찾을 수 없는 폴더라고 알린다', async () => {
    await openGoneSubfolder(404)
    fireEvent.dragOver(screen.getByTestId('drive-dropzone'), { dataTransfer: { dropEffect: 'copy' } })
    expect(screen.getByTestId('drive-dropzone').style.outline).toBe('')
    expect(await screen.findByText('찾을 수 없는 폴더에는 올리거나 만들 수 없어요.')).toBeInTheDocument()
    expect(screen.queryByText('휴지통 화면에서는 올리거나 만들 수 없어요. 폴더 보기로 돌아가 주세요.')).toBeNull()
  })

  /** 보던 하위 폴더 목록이 먼저 성공한 뒤 재조회가 status 로 실패하는 드라이브를 열고, 재조회가 끝날 때까지 기다린다 */
  async function refetchFailsAfterSuccess(status: number, withContextProbe = false, selectFile = false) {
    let subCalls = 0
    const handlers = [
        http.get(itemsUrl, ({ request }) => {
          if (!new URL(request.url).searchParams.get('parentId')) return HttpResponse.json(rootItems)
          subCalls += 1
          if (subCalls === 1) return HttpResponse.json({ folders: [], files: [createFile({ id: 21, name: '안쪽.txt' })] })
          return HttpResponse.json({ message: 'x' }, { status })
        }),
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
    ]
    // 화면 컨텍스트 탐침은 AiScreenContextProvider 안에 있어야 해서(withScreenContextProbe) 그 경우만 직접 띄운다.
    const page = withContextProbe
      ? renderScreen(
          withScreenContextProbe(
            <Routes>
              <Route path="/drive/spaces/:spaceId" element={<DrivePage />} />
            </Routes>,
          ),
          { path: `/drive/spaces/${SPACE_ID}`, handlers: [...handlers, ...driveBaseHandlers({ items: { folders: [], files: [] } })] },
        )
      : await openDrive({ folders: [], files: [] }, { handlers })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await page.user.click(screen.getByRole('button', { name: '문서' }))
    expect(await screen.findByText('안쪽.txt')).toBeInTheDocument()
    if (selectFile) {
      await page.user.click(screen.getByRole('checkbox', { name: '안쪽.txt 선택' }))
      expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()
    }
    void page.queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    await waitFor(() => expect(subCalls).toBeGreaterThan(1))
    await waitFor(() => expect(page.queryClient.isFetching({ queryKey: ['drive', 'items'] })).toBe(0))
    return page
  }

  test('보던 폴더를 다시 불러오다 404 가 나면(WP-2576) 캐시가 있어도 줄이 사라지고 찾을 수 없음 안내가 보인다', async () => {
    await refetchFailsAfterSuccess(404)
    expect(await screen.findByTestId('drive-folder-not-found')).toBeInTheDocument()
    // 행 목록은 useDeferredValue 라 안내보다 한 박자 늦게 비워진다 — 사라질 때까지 기다린다(WP-3581).
    await waitFor(() => expect(screen.queryByText('안쪽.txt')).toBeNull())
    expect(screen.queryByTestId('drive-new-folder')).toBeNull()
  })

  test('보던 폴더를 다시 불러오다 404 가 나면(WP-2576) AI 화면 컨텍스트에 옛 항목 개수가 남지 않는다', async () => {
    await refetchFailsAfterSuccess(404, true)
    expect(await screen.findByTestId('drive-folder-not-found')).toBeInTheDocument()
    expect(currentScreenContext()?.scope?.facts ?? []).not.toContainEqual(expect.objectContaining({ label: '항목' }))
  })

  test('줄을 선택한 채 다시 불러오다 404 가 나면(WP-2576) 일괄 막대가 사라진다', async () => {
    await refetchFailsAfterSuccess(404, false, true)
    expect(await screen.findByTestId('drive-folder-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('bulk-toolbar')).toBeNull()
  })

  test('404 로 사라졌다 목록이 되살아나도(WP-2576) 선택은 비워진 채다', async () => {
    let subCalls = 0
    const handlers = [
      http.get(itemsUrl, ({ request }) => {
        if (!new URL(request.url).searchParams.get('parentId')) return HttpResponse.json(rootItems)
        subCalls += 1
        if (subCalls === 2) return HttpResponse.json({ message: 'x' }, { status: 404 })
        return HttpResponse.json({ folders: [], files: [createFile({ id: 21, name: '안쪽.txt' })] })
      }),
      http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
    ]
    const page = await openDrive({ folders: [], files: [] }, { handlers })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await page.user.click(screen.getByRole('button', { name: '문서' }))
    await page.user.click(await screen.findByRole('checkbox', { name: '안쪽.txt 선택' }))
    expect(screen.getByTestId('bulk-toolbar')).toBeInTheDocument()
    void page.queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    expect(await screen.findByTestId('drive-folder-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('bulk-toolbar')).toBeNull()
    // 옛 행은 안내보다 한 박자 늦게 비워진다 — 사라진 것을 보고 다시 불러와야 아래 findByText 가 옛 행을 잡지 않는다(WP-3581).
    await waitFor(() => expect(screen.queryByText('안쪽.txt')).toBeNull())
    // 다시 성공해 줄이 돌아온다
    void page.queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    expect(await screen.findByText('안쪽.txt')).toBeInTheDocument()
    expect(screen.queryByTestId('bulk-toolbar')).toBeNull()
    expect(screen.getByRole('checkbox', { name: '안쪽.txt 선택' })).not.toBeChecked()
  })

  test('보던 폴더를 다시 불러오다 500 이 나면 목록 줄이 그대로 남는다', async () => {
    await refetchFailsAfterSuccess(500)
    expect(screen.getByText('안쪽.txt')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-folder-not-found')).toBeNull()
    expect(screen.getByTestId('drive-new-folder')).toBeInTheDocument()
  })

  test('하위 폴더 목록이 403 이어도 같은 안내가 보인다', async () => {
    const { gone } = await openGoneSubfolder(403)
    expect(within(gone).getByText('폴더를 찾을 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
  })

  test('공간 처음 목록이 404 면 「드라이브로」를 누르면 /drive 로 간다', async () => {
    const { user, location } = await openDrive({ folders: [], files: [] }, {
      handlers: [http.get(itemsUrl, () => HttpResponse.json({ message: 'x' }, { status: 404 }))],
    })
    const gone = await screen.findByTestId('drive-folder-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(within(gone).getByRole('button', { name: '드라이브로' }))
    await waitFor(() => expect(location()).toBe('/drive'))
  })

  test('찾을 수 없는 폴더를 다시 부르는 동안에도 안내가 바뀌지 않는다', async () => {
    const held = gate()
    let calls = 0
    // 붙잡았던 두 번째 응답이 실제로 끝난 횟수 — 해제 뒤 화면 단언이 응답 처리를 지나서 하게 한다
    let settled = 0
    const { user, queryClient } = await openDrive({ folders: [], files: [] }, {
      handlers: [
        http.get(itemsUrl, async ({ request }) => {
          if (!new URL(request.url).searchParams.get('parentId')) return HttpResponse.json(rootItems)
          calls += 1
          if (calls > 1) {
            await held.promise
            settled += 1
          }
          return HttpResponse.json({ message: 'x' }, { status: 404 })
        }),
        http.get(`${API}/folders/10/path`, () => HttpResponse.json({ message: 'x' }, { status: 404 })),
      ],
    })
    await screen.findByText('문서', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(screen.getByRole('button', { name: '문서' }))
    await screen.findByTestId('drive-folder-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })
    void queryClient.invalidateQueries({ queryKey: ['drive', 'items'] })
    await waitFor(() => expect(calls).toBeGreaterThan(1))
    expect(screen.getByTestId('drive-folder-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
    held.release()
    await waitFor(() => expect(settled).toBe(1))
    // 해당 items 쿼리가 다시 쉬는 상태가 된 뒤에도 안내가 그대로고 오류 안내로 바뀌지 않는다
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['drive', 'items'] })).toBe(0))
    expect(screen.getByTestId('drive-folder-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-items-error')).toBeNull()
  })
})

describe('선택 도구막대 버튼 호버 (WP-2751)', () => {
  // 클래스 약속만 고정한다 — jsdom 은 enabled:·disabled:·hover: 변형을 계산하지 못해 실제 밑줄·커서는 라이브 검증(실제 브라우저 호버)이 잰다.
  test('보관된 공간의 선택 도구막대는 비활성 이동·삭제에 호버 밑줄이 없다', async () => {
    const { user } = await openDrive(
      { folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] },
      { handlers: [http.get(`${API}/spaces/${SPACE_ID}`, () => HttpResponse.json(createSpace({ archived: true })))] },
    )
    await user.click(await screen.findByRole('checkbox', { name: 'memo.txt 선택' }))
    const toolbar = screen.getByTestId('bulk-toolbar')
    // 공간 메타가 비동기로 도착해야 archived 가 반영된다 — 읽기 전용 배너가 뜰 때까지 기다린다
    await screen.findByTestId('drive-readonly-banner')
    // 비활성 버튼은 호버해도 밑줄·눌림 커서를 내지 않는다(밑줄은 enabled: 변형으로만 건다)
    for (const id of ['bulk-move', 'bulk-delete']) {
      const btn = within(toolbar).getByTestId(id)
      expect(btn).toBeDisabled()
      expect(btn).toHaveClass('enabled:hover:underline', 'disabled:cursor-not-allowed')
      expect(btn).not.toHaveClass('hover:underline')
    }
    // 활성 버튼은 호버 밑줄이 그대로 있다
    const zip = within(toolbar).getByTestId('bulk-zip')
    expect(zip).toBeEnabled()
    expect(zip).toHaveClass('enabled:hover:underline')
  })
})

// WP-3161: 일괄 바는 이름 있는 묶음이고, 선택 개수는 바 밖에 늘 마운트된 status 가 알린다(바가 생길 때 live region 이 새로 생기면 낭독되지 않는다).
describe('일괄 바 스크린리더 안내 (WP-3161)', () => {
  test('일괄 바는 「일괄 작업」 group 이고 선택 개수를 바 밖 status 가 알린다', async () => {
    const { user } = await openDrive({
      folders: [],
      files: [createFile({ id: 41, name: 'a.txt', folderId: null }), createFile({ id: 42, name: 'b.txt', folderId: null })],
    })
    await screen.findByText('a.txt')
    const status = screen.getByTestId('drive-bulk-status')
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveTextContent(/^$/)
    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('select-file-41'))
    await waitFor(() => expect(status).toHaveTextContent('선택 1개, 일괄 작업 사용 가능'))
    const bar = screen.getByRole('group', { name: '일괄 작업' })
    expect(bar).toBe(screen.getByTestId('bulk-toolbar'))
    expect(bar.contains(status)).toBe(false)

    await user.click(screen.getByTestId('select-file-42'))
    await waitFor(() => expect(status).toHaveTextContent('선택 2개, 일괄 작업 사용 가능'))

    await user.click(screen.getByTestId('bulk-clear'))
    await waitFor(() => expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument())
    expect(screen.getByTestId('drive-bulk-status')).toBe(status)
    await waitFor(() => expect(status).toHaveTextContent(/^$/))

    await user.click(screen.getByTestId('select-file-41'))
    await waitFor(() => expect(status).toHaveTextContent('선택 1개, 일괄 작업 사용 가능'))
  })

  test('이름 거르기로 고른 항목이 가려져도 선택 개수를 다시 읽지 않고 문구만 소리 없이 맞춘다', async () => {
    const { user } = await openDrive({
      folders: [],
      files: [createFile({ id: 41, name: 'a.txt', folderId: null }), createFile({ id: 42, name: 'b.txt', folderId: null })],
    })
    await screen.findByText('a.txt')
    const status = screen.getByTestId('drive-bulk-status')
    await user.click(screen.getByTestId('select-file-41'))
    await user.click(screen.getByTestId('select-file-42'))
    await waitFor(() => expect(status).toHaveTextContent('선택 2개, 일괄 작업 사용 가능'))
    // 거르기로 b.txt 가 가려지면 바는 보이는 수(1개)로 바뀌지만, 고른 항목은 그대로라 status 는 소리 내어 읽지 않고 문구만 맞춘다(WP-3395).
    await user.type(screen.getByTestId('drive-filter-input'), 'a.')
    await waitFor(() => expect(within(screen.getByTestId('bulk-toolbar')).getByText('선택 1개')).toBeInTheDocument())
    await waitFor(() => expect(status).toHaveTextContent('선택 1개, 일괄 작업 사용 가능'))
    expect(status).toHaveAttribute('aria-live', 'off')
    // 고른 항목이 모두 가려지면 일괄 바와 함께 문구도 빈다 — 없는 선택 개수를 남기지 않는다.
    await user.paste('zzz')
    await waitFor(() => expect(status).toHaveTextContent(/^$/))
  })

  const PICKED_ONE = '선택 1개, 일괄 작업 사용 가능'
  const twoFiles = (): Items => ({
    folders: [],
    files: [createFile({ id: 41, name: 'a.txt', folderId: null }), createFile({ id: 42, name: 'b.txt', folderId: null })],
  })

  /** 항목 하나를 고른 뒤 a.txt 만 보이게 걸러 문구가 빈 상태까지 만든다 — 고른 항목은 가려진 채 남는다. */
  async function pickThenHide(items: Items, pickTestId: string) {
    const { user } = await openDrive(items)
    await screen.findByText('a.txt')
    const status = screen.getByTestId('drive-bulk-status')
    await user.click(screen.getByTestId(pickTestId))
    await waitFor(() => expect(status).toHaveTextContent(PICKED_ONE))
    await user.type(screen.getByTestId('drive-filter-input'), 'a.')
    await waitFor(() => expect(status).toHaveTextContent(/^$/))
    return { user, status }
  }

  test('고른 항목이 같은 개수의 다른 항목으로 바뀌면 다시 읽는다 (WP-3417)', async () => {
    const { user, status } = await pickThenHide(twoFiles(), 'select-file-42')
    const { records, stop } = recordAnnouncements(status)
    await user.click(screen.getByRole('checkbox', { name: '전체 선택' }))
    await waitFor(() => expect(records).toContainEqual([PICKED_ONE, 'polite']))
    stop()
  })

  test('거르기를 풀어 고른 항목이 다시 보여도 읽지 않는다 (WP-3417)', async () => {
    const { user, status } = await pickThenHide(twoFiles(), 'select-file-42')
    const { records, stop } = recordAnnouncements(status)
    await user.clear(screen.getByTestId('drive-filter-input'))
    await waitFor(() => expect(status).toHaveTextContent(PICKED_ONE))
    stop()
    expect(records.map(([, live]) => live)).not.toContain('polite')
  })

  test('번호가 같은 파일과 폴더는 다른 선택으로 읽는다 (WP-3417)', async () => {
    const items: Items = {
      folders: [createFolder({ id: 41, name: 'b폴더' })],
      files: [createFile({ id: 41, name: 'a.txt', folderId: null })],
    }
    const { user, status } = await pickThenHide(items, 'select-folder-41')
    const { records, stop } = recordAnnouncements(status)
    await user.click(screen.getByRole('checkbox', { name: '전체 선택' }))
    await waitFor(() => expect(records).toContainEqual([PICKED_ONE, 'polite']))
    stop()
  })
})

// WP-3318: 이동·복사 창에서 다른 공간을 고른 뒤의 요청·토스트·되돌리기.
describe('다른 공간으로 이동·복사', () => {
  const TARGET_ID = 5
  const spaces = () => [createSpace(), createSpace({ id: TARGET_ID, name: '마케팅' })]
  const revokedNotice = '끊긴 공유 링크는 되돌아오지 않습니다.'

  // 되돌리기 토스트가 다음 테스트로 새지 않게 정리한다.
  afterEach(() => {
    toast.dismiss()
  })

  type Call = { url: string; body: unknown }

  /**
   * 원본 공간(1)의 하위 폴더 여부에 따른 목록과, 대상 공간(5)의 「캠페인」(30) 폴더를 띄운다.
   * 이동 요청은 calls 에 경로와 함께 쌓고, respond 가 요청 순번(1부터)마다의 응답을 정한다(기본: 끊긴 링크 없음).
   */
  async function setup(
    respond: (attempt: number) => Response = () => HttpResponse.json({ revokedExternalLinks: 0, revokedInternalLinks: 0 }),
    {
      folderId,
      extra,
      followTarget = false,
      copyRespond,
    }: { folderId?: number; extra?: ReactNode; followTarget?: boolean; copyRespond?: () => Response } = {},
  ) {
    const calls: Call[] = []
    const copies: unknown[] = []
    let counted = 0
    let listed = 0
    let targetListed = 0
    let spaceListed = 0
    // 권한 회수를 흉내 낸다 — 부르면 다음 공간 목록 응답부터 대상 공간이 빠진다.
    let revoked = false
    const revokeTarget = () => {
      revoked = true
    }
    const source: Items = { folders: [], files: [createFile({ id: 20, name: 'memo.txt', folderId: folderId ?? null })] }
    const view = renderDrivePage(SPACE_ID, {
      search: folderId ? `?folderId=${folderId}` : '',
      extra,
      handlers: [
        http.get(`${API}/spaces/:sid/items`, ({ request, params }) => {
          if (Number(params.sid) === SPACE_ID) {
            listed += 1
            return HttpResponse.json(source)
          }
          targetListed += 1
          const atRoot = !new URL(request.url).searchParams.get('parentId')
          // followTarget: 첫 이동 뒤 ~ 되돌리기 전에는 옮긴 파일이 대상 공간 맨 위에 있다.
          const files = followTarget && atRoot && calls.length === 1 ? source.files : []
          return HttpResponse.json({ folders: atRoot ? [createFolder({ id: 30, name: '캠페인' })] : [], files })
        }),
        http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서함' }])),
        http.post(`${API}/files/20/copy`, async ({ request }) => {
          copies.push(await request.json())
          return copyRespond ? copyRespond() : HttpResponse.json(createFile({ id: 21, name: 'memo.txt' }))
        }),
        http.get(`${API}/spaces`, () => {
          spaceListed += 1
          return HttpResponse.json(revoked ? [createSpace()] : spaces())
        }),
        http.post(`${API}/spaces/:sid/items/link-count`, () => {
          counted += 1
          return HttpResponse.json({ external: 1, internal: 0 })
        }),
        http.patch(`${API}/spaces/:sid/items/move`, async ({ request }) => {
          calls.push({ url: new URL(request.url).pathname, body: await request.json() })
          return respond(calls.length)
        }),
        ...driveBaseHandlers({ spaces: spaces() }),
      ],
    })
    await screen.findByText('memo.txt', {}, { timeout: PAGE_LOAD_TIMEOUT })
    return {
      ...view,
      calls,
      copies,
      source,
      revokeTarget,
      counted: () => counted,
      listed: () => listed,
      targetListed: () => targetListed,
      spaceListed: () => spaceListed,
    }
  }

  /** 열린 창에서 「마케팅」 공간을 고르고(folder 를 주면 그 안으로 들어가) 확정한다. */
  async function confirmAtTarget(user: ReturnType<typeof renderScreen>['user'], folder?: string) {
    const picker = await screen.findByTestId('folder-picker')
    await user.click(await within(picker).findByTestId('folder-picker-space-select'))
    await user.click(await screen.findByRole('option', { name: '마케팅' }))
    if (folder) await user.click(await within(picker).findByRole('button', { name: folder }))
    const confirm = within(picker).getByTestId('folder-picker-confirm')
    // 이동은 링크 수를 읽는 동안 잠겨 있다(aria-disabled). 그 전에는 지금 위치라 꺼져 있을 수 있어 둘 다 기다린다.
    await waitFor(() => {
      expect(confirm).toBeEnabled()
      expect(confirm).not.toHaveAttribute('aria-disabled')
    })
    await user.click(confirm)
  }

  test('행 이동 — 대상 공간을 보내고 공간 이름 토스트에서 되돌리면 원래 폴더·공간으로 옮긴다', async () => {
    const { user, calls } = await setup((attempt) =>
      attempt === 1
        ? HttpResponse.json({ revokedExternalLinks: 1, revokedInternalLinks: 0 })
        : HttpResponse.json({ revokedExternalLinks: 0, revokedInternalLinks: 0 }),
    )
    await pickRowMenu(user, 'memo.txt', '이동')
    await confirmAtTarget(user, '캠페인')

    // 하위 폴더를 골라도 토스트는 대상 공간 이름을 담는다.
    expect(await screen.findByText('1개 항목을 「마케팅」으로 옮겼습니다')).toBeInTheDocument()
    expect(screen.getByText(revokedNotice)).toBeInTheDocument()
    expect(calls[0]).toEqual({
      url: `/api/v1/drive/spaces/${SPACE_ID}/items/move`,
      body: { fileIds: [20], folderIds: [], targetFolderId: 30, expectedSource: { folderId: null }, targetSpaceId: TARGET_ID },
    })

    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    expect(await screen.findByText('되돌렸습니다')).toBeInTheDocument()
    expect(calls[1]).toEqual({
      url: `/api/v1/drive/spaces/${TARGET_ID}/items/move`,
      body: { fileIds: [20], folderIds: [], targetFolderId: null, expectedSource: { folderId: 30 }, targetSpaceId: SPACE_ID },
    })
  })

  test('대상 공간으로 옮겨 간 뒤 되돌려도 반대 방향으로 옮기고 그 공간 목록을 다시 읽는다', async () => {
    const view = await setup(undefined, {
      followTarget: true,
      extra: <Link to={`/drive/spaces/${TARGET_ID}`}>대상 공간으로</Link>,
    })
    const { user, calls, targetListed } = view
    await pickRowMenu(user, 'memo.txt', '이동')
    await confirmAtTarget(user)
    await screen.findByText('1개 항목을 「마케팅」으로 옮겼습니다')

    await user.click(screen.getByRole('link', { name: '대상 공간으로' }))
    expect(await screen.findByText('memo.txt')).toBeInTheDocument()
    const before = targetListed()

    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    expect(await screen.findByText('되돌렸습니다')).toBeInTheDocument()
    expect(calls[1]).toEqual({
      url: `/api/v1/drive/spaces/${TARGET_ID}/items/move`,
      body: { fileIds: [20], folderIds: [], targetFolderId: null, expectedSource: { folderId: null }, targetSpaceId: SPACE_ID },
    })
    await waitFor(() => expect(targetListed()).toBeGreaterThan(before))
    await waitFor(() => expect(screen.queryByText('memo.txt')).not.toBeInTheDocument())
  })

  test('일괄 이동 — 끊긴 링크가 없으면 설명 줄 없이, 되돌리기는 처음 폴더로 보낸다', async () => {
    const { user, calls } = await setup(undefined, { folderId: 10 })
    await user.click(await screen.findByRole('checkbox', { name: 'memo.txt 선택' }))
    await user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    await confirmAtTarget(user)

    expect(await screen.findByText('1개 항목을 「마케팅」으로 옮겼습니다')).toBeInTheDocument()
    expect(screen.queryByText(revokedNotice)).not.toBeInTheDocument()
    expect(calls[0].body).toEqual({ fileIds: [20], folderIds: [], targetFolderId: null, expectedSource: { folderId: 10 }, targetSpaceId: TARGET_ID })

    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1].body).toEqual({ fileIds: [20], folderIds: [], targetFolderId: 10, expectedSource: { folderId: null }, targetSpaceId: SPACE_ID })
  })

  test('되돌리기 — 그사이 다른 곳으로 옮겨졌으면 되돌리지 않았다고 알린다', async () => {
    const { user } = await setup((attempt) =>
      attempt === 1
        ? HttpResponse.json({ revokedExternalLinks: 0, revokedInternalLinks: 0 })
        : HttpResponse.json({ message: '원본이 바뀌었습니다', errors: { code: 'DRIVE_MOVE_SOURCE_CHANGED' } }, { status: 409 }),
    )
    await pickRowMenu(user, 'memo.txt', '이동')
    await confirmAtTarget(user)
    await user.click(await screen.findByRole('button', { name: '되돌리기' }))
    expect(await screen.findByText('그사이 다른 곳으로 옮겨져 되돌리지 않았습니다')).toBeInTheDocument()
    expect(screen.queryByText('되돌렸습니다')).not.toBeInTheDocument()
  })

  // WP-3318: 대상 공간의 권한을 잃으면 요청이 403·404 로 실패한다 — 공간 목록을 다시 읽어 창에서 그 공간을 뺀다.
  test.each([
    ['행 이동', 403],
    ['일괄 이동', 404],
    ['행 복사', 403],
  ] as const)('%s 이 %i 면 공간 목록을 다시 읽어 잃은 공간에서 처음 위치로 돌아온다', async (how, status) => {
    let revoke = () => {}
    const fail = () => {
      revoke()
      return HttpResponse.json({ message: '권한이 없습니다' }, { status })
    }
    const view = await setup(fail, { copyRespond: fail })
    revoke = view.revokeTarget
    if (how === '일괄 이동') {
      await view.user.click(await screen.findByRole('checkbox', { name: 'memo.txt 선택' }))
      await view.user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    } else await pickRowMenu(view.user, 'memo.txt', how === '행 복사' ? '복사' : '이동')
    await confirmAtTarget(view.user)

    const picker = screen.getByTestId('folder-picker')
    expect(await within(picker).findByText('고른 공간을 더는 쓸 수 없어 처음 위치로 돌아왔습니다')).toBeInTheDocument()
    expect(within(picker).getByTestId('folder-picker-space-root')).toHaveTextContent('팀 공간')
  })

  test('같은 공간 이동이 404 면 공간 목록은 다시 읽지 않는다', async () => {
    const view = await setup(() => HttpResponse.json({ message: '드라이브 파일을 찾을 수 없습니다' }, { status: 404 }), { folderId: 10 })
    await pickRowMenu(view.user, 'memo.txt', '이동')
    const picker = await screen.findByTestId('folder-picker')
    // 공간 상자의 ▾ 가 보이면 창을 열며 시작한 공간 목록 조회가 끝난 것이다.
    await within(picker).findByTestId('folder-picker-space-select')
    const spacesBefore = view.spaceListed()
    const listedBefore = view.listed()
    await view.user.click(within(picker).getByTestId('folder-picker-space-root'))
    await view.user.click(within(picker).getByTestId('folder-picker-confirm'))
    expect(await screen.findByText('드라이브 파일을 찾을 수 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(view.listed()).toBeGreaterThan(listedBefore))
    await flush(50)
    expect(view.spaceListed()).toBe(spacesBefore)
  })

  test('행 복사 — 대상 공간을 보내고 완료 토스트에 공간 이름을 보인다', async () => {
    const { user, copies } = await setup()
    await pickRowMenu(user, 'memo.txt', '복사')
    await confirmAtTarget(user, '캠페인')
    expect(await screen.findByText('1개 항목을 「마케팅」으로 복사했습니다')).toBeInTheDocument()
    expect(copies).toEqual([{ targetFolderId: 30, targetSpaceId: TARGET_ID }])
    expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument()
  })

  test('같은 공간 복사도 고른 공간을 싣는다 — 그사이 원본이 옮겨져도 안내한 곳에 만든다', async () => {
    const { user, copies } = await setup()
    await pickRowMenu(user, 'memo.txt', '복사')
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(copies).toEqual([{ targetFolderId: null, targetSpaceId: SPACE_ID }]))
  })

  test('되돌리기가 그사이 만든 공유 링크를 끊으면 설명 줄로 알린다', async () => {
    const { user } = await setup((attempt) =>
      HttpResponse.json({ revokedExternalLinks: attempt === 1 ? 0 : 1, revokedInternalLinks: 0 }),
    )
    await pickRowMenu(user, 'memo.txt', '이동')
    await confirmAtTarget(user)
    await screen.findByText('1개 항목을 「마케팅」으로 옮겼습니다')
    expect(screen.queryByText(revokedNotice)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    expect(await screen.findByText('되돌렸습니다')).toBeInTheDocument()
    expect(screen.getByText(revokedNotice)).toBeInTheDocument()
  })

  test('행 이동 — 원래 위치가 바뀌었으면 옮기지 않았다고 알리고 창을 닫은 뒤 목록을 다시 읽는다', async () => {
    const view = await setup(() =>
      HttpResponse.json({ message: '원본이 바뀌었습니다', errors: { code: 'DRIVE_MOVE_SOURCE_CHANGED' } }, { status: 409 }),
    )
    await pickRowMenu(view.user, 'memo.txt', '이동')
    const before = view.listed()
    await confirmAtTarget(view.user)
    expect(await screen.findByText('그사이 다른 곳으로 옮겨진 항목이 있어 옮기지 않았습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
    await waitFor(() => expect(view.listed()).toBeGreaterThan(before))
    expect(screen.queryByText(/옮겼습니다/)).not.toBeInTheDocument()
  })

  // 다른 공간으로 이미 옮겨진 항목은 서버가 409 가 아니라 404 로 답한다.
  const notFound = () => HttpResponse.json({ message: '드라이브 파일을 찾을 수 없습니다' }, { status: 404 })
  const itemsGone = '옮길 항목이 이미 삭제되었거나 다른 곳으로 옮겨졌습니다.'

  test('되돌리기 — 404 면 옮겨졌거나 삭제되어 되돌리지 못했다고 알리고 목록을 다시 읽는다', async () => {
    const view = await setup((attempt) =>
      attempt === 1 ? HttpResponse.json({ revokedExternalLinks: 0, revokedInternalLinks: 0 }) : notFound(),
    )
    await pickRowMenu(view.user, 'memo.txt', '이동')
    await confirmAtTarget(view.user)
    const undo = await screen.findByRole('button', { name: '되돌리기' })
    const before = view.listed()
    await view.user.click(undo)
    expect(await screen.findByText('그사이 옮겨졌거나 삭제되어 되돌리지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByText('드라이브 파일을 찾을 수 없습니다')).not.toBeInTheDocument()
    expect(screen.queryByText('되돌렸습니다')).not.toBeInTheDocument()
    await waitFor(() => expect(view.listed()).toBeGreaterThan(before))
  })

  test('행 이동 — 404 이고 연 폴더에서 사라졌으면 알리고 창을 닫는다', async () => {
    const view = await setup(notFound)
    await pickRowMenu(view.user, 'memo.txt', '이동')
    await screen.findByTestId('folder-picker')
    // 창이 열린 사이 다른 사람이 다른 공간으로 옮겼다.
    view.source.files = []
    await confirmAtTarget(view.user)
    expect(await screen.findByText(itemsGone)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('folder-picker')).not.toBeInTheDocument())
  })

  test('행 이동 — 404 여도 항목이 연 폴더에 남아 있으면 창을 둔다', async () => {
    const view = await setup(notFound)
    await pickRowMenu(view.user, 'memo.txt', '이동')
    const before = view.listed()
    await confirmAtTarget(view.user)
    expect(await screen.findByText('드라이브 파일을 찾을 수 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(view.listed()).toBeGreaterThan(before))
    await flush(50)
    expect(screen.queryByText(itemsGone)).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
  })

  // 실패하고 창이 남으면 그사이 링크가 바뀌었을 수 있어 수를 다시 센다.
  const rejected = () => HttpResponse.json({ message: '이동할 수 없습니다' }, { status: 400 })

  test('행 이동 — 실패해 창이 남으면 공유 링크 수를 다시 센다', async () => {
    const view = await setup(rejected)
    await pickRowMenu(view.user, 'memo.txt', '이동')
    await confirmAtTarget(view.user)
    expect(await screen.findByText('이동할 수 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(view.counted()).toBe(2))
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
  })

  test('일괄 이동 — 실패해 창이 남으면 공유 링크 수를 다시 센다', async () => {
    const view = await setup(rejected)
    await view.user.click(await screen.findByRole('checkbox', { name: 'memo.txt 선택' }))
    await view.user.click(within(screen.getByTestId('bulk-toolbar')).getByTestId('bulk-move'))
    await confirmAtTarget(view.user)
    expect(await screen.findByText('이동할 수 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(view.counted()).toBe(2))
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
  })

  test('공간 목록 조회 실패는 이동 창을 연 때에만 토스트로 알린다', async () => {
    const { user } = await openDrive(
      { folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] },
      { handlers: [http.get(`${API}/spaces`, () => HttpResponse.json({ message: 'x' }, { status: 500 }))] },
    )
    await screen.findByText('memo.txt')
    await flush(100)
    expect(screen.queryByText('드라이브 스페이스를 불러오지 못했습니다.')).not.toBeInTheDocument()
    await pickRowMenu(user, 'memo.txt', '이동')
    expect(await screen.findByText('드라이브 스페이스를 불러오지 못했습니다.')).toBeInTheDocument()
  })
})
