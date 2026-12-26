// @vitest-environment jsdom
// 드라이브 폴더의 행이 100개를 넘으면 화면 근처 행만 그린다(WP-3278) — 파일 1,000건에서 첫 렌더가 1초 가까이 막히던 것을 막는다.
// jsdom 은 레이아웃이 없어 스크롤 영역(drive-dropzone)의 clientHeight 와 목록(ul)의 화면 위치만 흉내 낸다. 행 높이는 잴 수 없어 기본값(49px)이 쓰인다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { driveKeys } from '@/hooks/queries/driveKeys'
import { API, driveBaseHandlers, renderDrivePage, spyScrollIntoView } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { DriveTrashItem } from '@/types/drive'

import { createFile, createFolder, makeTrashList } from '../../../e2e/factories/drive.factory'

// 행 렌더 횟수 — DrivePressRow 를 얇게 감싸 호출될 때마다 센다(첫 커밋에 전부 그렸는지 가른다).
const rowRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/components/drive/DrivePressRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/drive/DrivePressRow')>()
  return {
    ...actual,
    DrivePressRow: (props: Parameters<typeof actual.DrivePressRow>[0]) => {
      rowRenders.count++
      return actual.DrivePressRow(props)
    },
  }
})

// 휴지통 행 렌더 횟수 — 휴지통 행은 그릴 때마다 삭제 예정 날짜를 한 번 포맷하므로 포매터 호출로 센다(WP-3676).
const dateFormats = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/lib/formatters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/formatters')>()
  return {
    ...actual,
    formatDateShort: (...args: Parameters<typeof actual.formatDateShort>) => {
      dateFormats.count++
      return actual.formatDateShort(...args)
    },
  }
})

const SPACE_ID = 1
// driveBaseHandlers 의 내 드라이브 공간
const OTHER_SPACE_ID = 99
const ROW_H = 49
/** 휴지통 행의 어림 높이(DriveTrashList 의 TRASH_ROW_H). */
const TRASH_ROW_H = 37
const VIEWPORT_H = 800

const folders = Array.from({ length: 12 }, (_, i) => createFolder({ id: i + 1, name: `폴더-${String(i + 1).padStart(2, '0')}` }))
const files = Array.from({ length: 1000 }, (_, i) => createFile({ id: 1000 + i, name: `파일-${String(i + 1).padStart(4, '0')}.txt` }))
const TOTAL = folders.length + files.length

const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
const originalRect = HTMLElement.prototype.getBoundingClientRect
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.testid === 'drive-dropzone' ? VIEWPORT_H : 0
    },
  })
  // 목록 윗면은 스크롤한 만큼 위로 올라간다 — 전부 0 이면 목록 시작 위치가 스크롤을 따라 밀려 범위가 맨 위에 머문다.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const zone = this.tagName === 'UL' ? this.closest('[data-testid="drive-dropzone"]') : null
    return zone ? new DOMRect(0, -zone.scrollTop, 0, 0) : originalRect.call(this)
  }
})
afterAll(() => {
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
  HTMLElement.prototype.getBoundingClientRect = originalRect
})
afterEach(() => {
  rowRenders.count = 0
  dateFormats.count = 0
  vi.restoreAllMocks()
})

/** setup.ts 의 빈 scrollTo 는 위치를 옮기지 않아 scrollTop 을 쓰는 대역으로 바꾼다 — scroll 이벤트는 내지 않아 옛 범위가 남는지도 드러난다. */
function stubScrollTo(zone: HTMLElement) {
  zone.scrollTo = ((opts: ScrollToOptions) => void (zone.scrollTop = opts.top ?? 0)) as typeof zone.scrollTo
}

/** 드라이브를 띄우고 첫 행이 그려질 때까지 기다린다. */
async function openDrive({ getFiles = () => files, search = '' } = {}) {
  const view = renderDrivePage(SPACE_ID, { search, handlers: driveBaseHandlers({ items: () => ({ folders, files: getFiles() }) }) })
  await screen.findByTestId('drive-row-folder-1', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return view
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="drive-row-folder-"], [data-testid^="drive-row-file-"]')]
const fileRow = (n: number) => screen.queryByTestId(`drive-row-file-${1000 + n - 1}`)

/** 스크롤 영역을 top 으로 옮기고 scroll 을 알린다. */
async function scrollTo(top: number) {
  const zone = screen.getByTestId('drive-dropzone')
  await act(async () => {
    zone.scrollTop = top
    fireEvent.scroll(zone)
  })
}

describe('드라이브 행 창 렌더링', () => {
  test('행이 100개를 넘으면 첫 커밋부터 일부만 그린다', async () => {
    await openDrive()
    expect(rowRenders.count).toBeLessThan(150)
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().length).toBeLessThan(60)
    expect(rows()[0]).toHaveAttribute('aria-setsize', String(TOTAL))
    expect(rows()[0]).toHaveAttribute('aria-posinset', '1')
  })

  test('정확히 100개면 전부 그리고 aria-setsize·spacer 가 없다', async () => {
    await openDrive({ getFiles: () => files.slice(0, 88) })
    expect(rows()).toHaveLength(100)
    expect(document.querySelector('[aria-setsize], [data-index], ul > li[aria-hidden="true"]')).toBeNull()
  })

  test('스크롤하면 그 자리의 행을 그리고 앞 행은 뺀다', async () => {
    await openDrive()
    await scrollTo(ROW_H * 500)
    // 501번째 행 = 파일 489
    expect(fileRow(489)).toHaveAttribute('aria-posinset', '501')
    expect(screen.queryByTestId('drive-row-folder-1')).toBeNull()
    expect(rows().length).toBeLessThan(60)
  })

  test('끝까지 내리면 마지막 파일이 보인다', async () => {
    await openDrive()
    await scrollTo(ROW_H * TOTAL - VIEWPORT_H)
    expect(fileRow(1000)).toHaveAttribute('aria-posinset', String(TOTAL))
  })

  test('초점 행은 멀리 스크롤해도 남고 초점이 유지된다', async () => {
    await openDrive()
    const check = screen.getByTestId('select-file-1000')
    act(() => check.focus())
    await scrollTo(ROW_H * 500)
    expect(fileRow(489)).not.toBeNull()
    expect(screen.queryByTestId('drive-row-folder-1')).toBeNull()
    expect(check.isConnected).toBe(true)
    expect(document.activeElement).toBe(check)
  })

  test('100개에서 101개가 돼 창이 켜져도 화면 안 행의 초점이 같은 요소에 남고, 멀리 스크롤해도 남는다', async () => {
    let fileList = files.slice(0, 100)
    const view = renderDrivePage(SPACE_ID, { handlers: driveBaseHandlers({ items: () => ({ folders: [], files: fileList }) }) })
    await screen.findByTestId('drive-row-file-1000', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await scrollTo(ROW_H * 60)
    const check = screen.getByTestId('select-file-1065')
    act(() => check.focus())

    fileList = files.slice(0, 101)
    await act(() => view.queryClient.invalidateQueries())
    await waitFor(() => expect(fileRow(66)).toHaveAttribute('aria-setsize', '101'))
    expect(check.isConnected).toBe(true)
    expect(screen.getByTestId('select-file-1065')).toBe(check)
    expect(document.activeElement).toBe(check)

    await scrollTo(0)
    await waitFor(() => expect(fileRow(1)).not.toBeNull())
    expect(check.isConnected).toBe(true)
    expect(document.activeElement).toBe(check)
  })

  test('초점 행의 바로 앞·뒤 행은 멀리 스크롤해도 남는다(Tab 이 수백 행을 건너뛰지 않게)', async () => {
    await openDrive()
    act(() => screen.getByTestId('select-file-1000').focus())
    await scrollTo(ROW_H * 500)
    // 첫 파일(평탄 인덱스 12)의 앞은 마지막 폴더, 뒤는 둘째 파일
    expect(screen.queryByTestId('drive-row-folder-12')).not.toBeNull()
    expect(fileRow(2)).not.toBeNull()
    expect(screen.queryByTestId('drive-row-folder-11')).toBeNull()
    expect(fileRow(3)).toBeNull()
  })

  /** 파일 목록을 바꿔 가며 띄운다 — 다른 사람이 이름을 바꾼 뒤의 재조회를 흉내 낸다. */
  async function openMutable() {
    let fileList = files
    const view = await openDrive({ getFiles: () => fileList })
    /** n 번째 파일의 이름을 바꿔 이름순 맨 끝으로 보내고 다시 불러온다. */
    const moveToEnd = async (n: number) => {
      const moved = { ...files[n - 1], name: '힣.txt' }
      fileList = [...files.filter((f) => f.id !== moved.id), moved]
      await act(() => view.queryClient.invalidateQueries())
      await waitFor(() => expect(fileRow(n + 1)).toHaveAttribute('aria-posinset', String(folders.length + n)))
    }
    return { ...view, moveToEnd }
  }

  test('화면 맨 위 행의 이름이 바뀌어 옮겨 가도 목록은 보던 자리에 있다', async () => {
    const { moveToEnd } = await openMutable()
    const zone = screen.getByTestId('drive-dropzone')
    stubScrollTo(zone)
    // 파일 489(평탄 인덱스 500)가 맨 위에 걸린다
    await scrollTo(ROW_H * 500 + 10)
    await moveToEnd(489)
    // 다음 행(파일 490)이 한 칸 당겨진 만큼만 따라간다
    expect(zone.scrollTop).toBe(ROW_H * 499 + 10)
  })

  test('행의 ⋯ 메뉴로 연 이름 변경 창이 떠 있는 동안 그 행이 창 밖으로 옮겨 가도 닫으면 초점이 그 행으로 돌아온다', async () => {
    const { user, moveToEnd } = await openMutable()
    const more = within(fileRow(3)!).getByRole('button', { name: '파일-0003.txt 더보기' })
    act(() => more.focus())
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('menuitem', { name: '이름 변경' }))
    await screen.findByTestId('rename-dialog-input')

    await moveToEnd(3)
    expect(fileRow(3)).toHaveAttribute('aria-posinset', String(TOTAL))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('rename-dialog-input')).toBeNull())
    await waitFor(() => expect(fileRow(3)).toContainElement(document.activeElement as HTMLElement))

    // 목록 밖으로 초점이 가면 고정이 풀린다
    act(() => screen.getByTestId('drive-filter-input').focus())
    await waitFor(() => expect(fileRow(3)).toBeNull())
  })

  test('전체 선택 뒤 스크롤해 새로 그려진 행도 체크돼 있고 선택 1012개다', async () => {
    const { user } = await openDrive()
    await user.click(screen.getByTestId('select-all'))
    await scrollTo(ROW_H * 500)
    expect(screen.getByTestId('select-file-1488')).toBeChecked()
    expect(screen.getByTestId('bulk-toolbar')).toHaveTextContent('선택 1012개')
  })

  test('?highlight=<900번째 파일> 이면 그 행이 그려지고 강조·스크롤된다', async () => {
    const scrolled = spyScrollIntoView()
    await openDrive({ search: '?highlight=1899' })
    await waitFor(() => expect(fileRow(900)).toHaveAttribute('data-highlighted', 'true'))
    expect(scrolled).toContain(fileRow(900))
  })

  test('내린 상태에서 거르기로 1개·0개로 줄이면 빈 화면 없이 보이고, 비우면 다시 행이 보인다', async () => {
    const { user } = await openDrive()
    await scrollTo(ROW_H * 500)
    const input = screen.getByTestId('drive-filter-input')

    await user.click(input)
    await user.paste('0700')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(fileRow(700)).not.toBeNull()

    await user.paste('없는이름')
    await waitFor(() => expect(rows()).toHaveLength(0))
    expect(screen.getByTestId('drive-filter-empty')).toBeInTheDocument()

    await user.clear(input)
    await waitFor(() => expect(rows().length).toBeGreaterThan(1))
    expect(rows().length).toBeLessThan(60)
  })
})

/** 새로 고침 없이 앱 안에서 주소를 옮긴다. */
const go = (url: string) =>
  act(async () => {
    window.history.pushState(null, '', url)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })

describe('폴더를 옮길 때 스크롤', () => {
  // 하위 폴더(id 1) — 처음 폴더와 행 수가 같고 id 만 다르다.
  const subFolders = folders.map((f) => createFolder({ id: 100 + f.id, name: `하위-${f.name}` }))
  const subFiles = files.map((f) => createFile({ id: f.id + 4000, name: `하위-${f.name}` }))
  // 다른 공간의 처음 폴더 — 역시 행 수가 같다.
  const otherFolders = folders.map((f) => createFolder({ id: 200 + f.id, name: `다른 공간-${f.name}` }))

  /**
   * 내려 둔 하위 폴더(?folderId=1)를 띄운다. 경로 단추로 처음 폴더로 옮긴다.
   * holdRoot 면 처음 폴더 응답을 release() 때까지 붙잡는다. getSubFiles 는 재조회마다 다시 읽는다.
   */
  async function openScrolledSubFolder({
    holdRoot = false,
    getSubFiles = () => subFiles,
    getTrash = (): DriveTrashItem[] => [],
    extra = [] as HttpHandler[],
  } = {}) {
    let release = () => {}
    const gate = holdRoot ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve()
    const view = renderDrivePage(SPACE_ID, {
      search: '?folderId=1',
      handlers: [
        ...extra,
        http.get(`${API}/spaces/:id/items`, async ({ request, params }) => {
          if (params.id === String(OTHER_SPACE_ID)) return HttpResponse.json({ folders: otherFolders, files })
          if (new URL(request.url).searchParams.get('parentId') === '1') return HttpResponse.json({ folders: subFolders, files: getSubFiles() })
          await gate
          return HttpResponse.json({ folders, files })
        }),
        http.get(`${API}/folders/1/path`, () => HttpResponse.json([{ id: 1, name: '폴더-01' }])),
        http.get(`${API}/spaces/:id/trash`, () => HttpResponse.json({ items: getTrash() })),
        ...driveBaseHandlers(),
      ],
    })
    await screen.findByTestId('drive-row-folder-101', {}, { timeout: PAGE_LOAD_TIMEOUT })
    const zone = screen.getByTestId('drive-dropzone')
    stubScrollTo(zone)
    await scrollTo(ROW_H * 500)
    return { ...view, zone, release: () => release() }
  }

  test('내린 채 행 수가 같은 다른 폴더를 열면 맨 위로 가고 첫 행이 바로 그려진다', async () => {
    const { user, zone } = await openScrolledSubFolder()
    await user.click(screen.getByTestId('drive-root'))
    await waitFor(() => expect(screen.getByTestId('drive-row-folder-1')).toHaveAttribute('aria-posinset', '1'))
    expect(zone.scrollTop).toBe(0)
  })

  test('새 목록이 올 때까지 앞 목록은 보던 자리에 있다', async () => {
    const { user, zone, release } = await openScrolledSubFolder({ holdRoot: true })
    await user.click(screen.getByTestId('drive-root'))
    expect(zone.scrollTop).toBe(ROW_H * 500)
    // 501번째 행 = 하위 폴더의 파일 489
    expect(screen.getByTestId(`drive-row-file-${5000 + 488}`)).toBeInTheDocument()

    release()
    await waitFor(() => expect(screen.getByTestId('drive-row-folder-1')).toBeInTheDocument())
    expect(zone.scrollTop).toBe(0)
  })

  // 캐시된 폴더로 화면이 새로 붙으면 첫 커밋에 바로 강조 판정이 난다 — 뒤이은 「맨 위로」가 그 스크롤을 덮으면 안 된다.
  test('캐시된 폴더에 ?highlight 로 새로 들어오면 맨 위가 아니라 그 파일로 끝난다', async () => {
    const { queryClient } = await openScrolledSubFolder()
    await go('/elsewhere')
    expect(screen.queryByTestId('drive-dropzone')).not.toBeInTheDocument()
    expect(queryClient.isFetching()).toBe(0)

    const scrolls: string[] = []
    vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(() => void scrolls.push('top'))
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolls.push(this.getAttribute('data-testid') ?? '')
    })
    await go(`/drive/spaces/${SPACE_ID}?folderId=1&highlight=5899`)
    await waitFor(() => expect(screen.getByTestId('drive-row-file-5899')).toHaveAttribute('data-highlighted', 'true'))
    expect(scrolls.at(-1)).toBe('drive-row-file-5899')
  })

  // 휴지통에 다녀오면 보던 자리를 되살리지 않고 맨 위부터 보인다 — 의도한 동작이다(WP-3293).
  test('휴지통에 갔다가 폴더로 돌아오면 목록이 맨 위부터 보인다', async () => {
    const { zone } = await openScrolledSubFolder()
    await go(`/drive/spaces/${SPACE_ID}?folderId=1&view=trash`)
    await screen.findByText('휴지통이 비어 있습니다')

    await go(`/drive/spaces/${SPACE_ID}?folderId=1`)
    await waitFor(() => expect(screen.getByTestId('drive-row-folder-101')).toHaveAttribute('aria-posinset', '1'))
    expect(zone.scrollTop).toBe(0)
  })

  // 캐시된 공간으로 옮기면 목록이 비는 순간이 없어, 위치 키에 공간이 빠지면 앞 공간의 스크롤이 그대로 남는다.
  test('내린 채 캐시된 다른 공간을 열어도 목록이 맨 위부터 보인다', async () => {
    const { zone } = await openScrolledSubFolder()
    await go(`/drive/spaces/${SPACE_ID}`)
    await screen.findByTestId('drive-row-folder-1')
    await go(`/drive/spaces/${OTHER_SPACE_ID}`)
    await screen.findByTestId('drive-row-folder-201')
    await scrollTo(ROW_H * 500)

    await go(`/drive/spaces/${SPACE_ID}`)
    await waitFor(() => expect(screen.getByTestId('drive-row-folder-1')).toHaveAttribute('aria-posinset', '1'))
    expect(zone.scrollTop).toBe(0)
  })

  // 휴지통은 폴더 목록과 같은 스크롤 영역에 그려져, 올리지 않으면 내려 둔 위치에서 시작한다(WP-3350).
  test('폴더를 내린 채 휴지통을 열면 목록 영역을 맨 위로 올린다', async () => {
    const { user, zone } = await openScrolledSubFolder()
    const scroll = vi.spyOn(zone, 'scrollTo')
    await user.click(screen.getByTestId('trash-toggle'))
    await screen.findByTestId('trash-view')
    expect(scroll).toHaveBeenCalledWith({ top: 0 })
    expect(zone.scrollTop).toBe(0)
  })

  test('휴지통 재조회 뒤에는 스크롤을 움직이지 않는다', async () => {
    let trash = makeTrashList().items
    const restore = http.post(`${API}/files/:id/restore`, () => {
      trash = []
      return new HttpResponse(null, { status: 204 })
    })
    const { user, zone } = await openScrolledSubFolder({ getTrash: () => trash, extra: [restore] })
    const scroll = vi.spyOn(zone, 'scrollTo')
    await user.click(screen.getByTestId('trash-toggle'))
    const view = await screen.findByTestId('trash-view')
    expect(scroll).toHaveBeenCalledWith({ top: 0 })
    scroll.mockClear()

    await user.click(await within(view).findByRole('button', { name: 'memo.txt 복원' }))
    await screen.findByText('휴지통이 비어 있습니다')
    expect(scroll).not.toHaveBeenCalled()
  })

  test('휴지통에서 아직 안 불러온 폴더로 나가면 새 목록이 올 때 맨 위로 간다', async () => {
    const { zone, release } = await openScrolledSubFolder({ holdRoot: true })
    await go(`/drive/spaces/${SPACE_ID}?folderId=1&view=trash`)
    await screen.findByTestId('trash-view')
    await go(`/drive/spaces/${SPACE_ID}`)
    // 받는 동안은 앞 목록이 보인다 — 여기서 내린 뒤의 호출만 센다(붙을 때의 「맨 위로」는 제외).
    await screen.findByTestId('drive-row-folder-101')
    const scroll = vi.spyOn(zone, 'scrollTo')
    await scrollTo(ROW_H * 500)

    release()
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ top: 0 }))
    expect(zone.scrollTop).toBe(0)
    expect(screen.getByTestId('drive-row-folder-1')).toHaveAttribute('aria-posinset', '1')
  })

  test('같은 폴더를 다시 불러오면 보던 자리에 있다', async () => {
    let fileList = subFiles
    const { queryClient, zone } = await openScrolledSubFolder({ getSubFiles: () => fileList })
    fileList = subFiles.slice(0, 900)
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(screen.getByTestId(`drive-row-file-${5000 + 488}`)).toHaveAttribute('aria-setsize', '912'))
    expect(zone.scrollTop).toBe(ROW_H * 500)
  })
})

describe('휴지통 창 렌더링(WP-3676)', () => {
  const trashItems = Array.from({ length: 1000 }, (_, i): DriveTrashItem => ({
    type: 'FILE',
    id: 3000 + i,
    name: `버린파일-${String(i + 1).padStart(4, '0')}.txt`,
    originalPath: '',
    trashedAt: '2026-06-04T00:00:00Z',
    autoPurgeAt: '2026-07-04T00:00:00Z',
    sizeBytes: 5,
  }))

  /** 1,000건 휴지통을 ?view=trash 로 열고 조회가 모두 끝날 때까지 기다린다. trashGets 는 공간별 휴지통 조회 수, otherItems 는 다른 공간의 휴지통. */
  async function openTrashView({ otherItems = trashItems } = {}) {
    const trashGets: Record<string, number> = {}
    const view = renderDrivePage(SPACE_ID, {
      search: '?view=trash',
      handlers: [
        http.get(`${API}/spaces/:id/trash`, ({ params }) => {
          const id = String(params.id)
          trashGets[id] = (trashGets[id] ?? 0) + 1
          return HttpResponse.json(makeTrashList({ items: id === String(OTHER_SPACE_ID) ? otherItems : trashItems }))
        }),
        http.post(`${API}/files/:id/restore`, () => new HttpResponse(null, { status: 204 })),
        ...driveBaseHandlers(),
      ],
    })
    const trashView = await screen.findByTestId('trash-view', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
    return { ...view, trashView, trashGets }
  }

  /** n 번째 휴지통 행의 단추. */
  const rowButton = (n: number, name: '복원' | '영구삭제') => {
    const file = `버린파일-${String(n).padStart(4, '0')}.txt`
    return within(screen.getByText(file).closest('li')!).getByRole('button', { name: `${file} ${name}` })
  }

  const dialogClosed = () => waitFor(() => expect(screen.queryByTestId('drive-confirm-dialog')).toBeNull())

  test('휴지통이 100건을 넘으면 화면 근처 행만 그린다', async () => {
    const { trashView } = await openTrashView()
    expect(trashView.querySelectorAll('li:not([aria-hidden])').length).toBeGreaterThan(0)
    expect(trashView.querySelectorAll('li:not([aria-hidden])').length).toBeLessThan(60)
    expect(within(trashView).getByRole('heading', { level: 2 })).toHaveTextContent('휴지통 (1000)')
  })

  // WP-3676: 창 렌더링으로 화면 밖 행이 DOM 에 없어도 거르기로는 찾는다. 지우면 다시 화면 근처 행만 그린다.
  test('아래로 내린 채 거르면 화면 밖에 있던 항목이 보이고, 지우면 다시 화면 근처 행만 그린다', async () => {
    const { user, trashView } = await openTrashView()
    const zone = screen.getByTestId('drive-dropzone')
    stubScrollTo(zone)
    await scrollTo(TRASH_ROW_H * 500)
    expect(screen.queryByText('버린파일-0987.txt')).toBeNull()
    await user.type(screen.getByTestId('drive-trash-filter-input'), '0987')
    // 내려간 자리에 남으면 앞쪽 결과가 위에 가려진다 — 맨 위부터 보인다.
    expect(zone.scrollTop).toBe(0)
    expect(within(trashView).getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('버린파일-0987.txt')).toBeInTheDocument()
    await user.clear(screen.getByTestId('drive-trash-filter-input'))
    const count = trashView.querySelectorAll('li:not([aria-hidden])').length
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(60)
  })

  test('비우기·영구삭제 확인 창을 여닫아도 행을 다시 그리지 않는다', async () => {
    const { user } = await openTrashView()
    expect(dateFormats.count).toBeGreaterThan(0)

    let before = dateFormats.count
    await user.click(screen.getByTestId('empty-trash'))
    await screen.findByTestId('drive-confirm-dialog')
    expect(dateFormats.count).toBe(before)
    await user.keyboard('{Escape}')
    await dialogClosed()
    expect(dateFormats.count).toBe(before)

    // 행 단추에 초점이 들어오면 초점 행을 고정하느라 목록이 한 번 다시 그린다 — 그 뒤부터 센다.
    const purge = rowButton(1, '영구삭제')
    act(() => purge.focus())
    before = dateFormats.count
    await user.click(purge)
    await screen.findByTestId('drive-confirm-dialog')
    expect(dateFormats.count).toBe(before)
    await user.keyboard('{Escape}')
    await dialogClosed()
    expect(dateFormats.count).toBe(before)
  })

  test('내려간 자리에서 영구삭제 확인 창을 닫으면 자리와 초점이 그대로다', async () => {
    const { user } = await openTrashView()
    const zone = screen.getByTestId('drive-dropzone')
    await scrollTo(TRASH_ROW_H * 500)
    const purge = rowButton(501, '영구삭제')
    await user.click(purge)
    await screen.findByTestId('drive-confirm-dialog')
    await user.keyboard('{Escape}')
    await dialogClosed()
    await waitFor(() => expect(document.activeElement).toBe(purge))
    expect(zone.scrollTop).toBe(TRASH_ROW_H * 500)
  })

  // 캐시된 휴지통으로 옮기면 목록이 다시 붙지 않고 위치 키만 바뀐다 — 키에 공간이 빠지면 앞 공간의 스크롤이 그대로 남는다.
  test('내려간 채 다른 공간의 휴지통으로 바로 가면 맨 위로 간다(WP-3350)', async () => {
    const otherItems = trashItems.slice(0, 200).map((item) => ({ ...item, name: `다른 공간-${item.name}` }))
    const { queryClient } = await openTrashView({ otherItems })
    queryClient.setQueryData(driveKeys.trash(OTHER_SPACE_ID), makeTrashList({ items: otherItems }))
    const zone = screen.getByTestId('drive-dropzone')
    stubScrollTo(zone)
    await scrollTo(TRASH_ROW_H * 500)

    await go(`/drive/spaces/${OTHER_SPACE_ID}?view=trash`)
    expect(within(screen.getByTestId('trash-view')).getByRole('heading', { level: 2 })).toHaveTextContent('휴지통 (200)')
    expect(zone.scrollTop).toBe(0)
  })

  test('다른 공간의 휴지통으로 옮겨 복원하면 그 공간의 휴지통을 다시 불러온다', async () => {
    const { user, queryClient, trashGets } = await openTrashView()
    await go(`/drive/spaces/${OTHER_SPACE_ID}?view=trash`)
    await waitFor(() => expect(trashGets[OTHER_SPACE_ID]).toBe(1))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const before = { ...trashGets }

    await user.click(rowButton(1, '복원'))
    await waitFor(() => expect(trashGets[OTHER_SPACE_ID]).toBe(before[OTHER_SPACE_ID] + 1))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(trashGets[SPACE_ID]).toBe(before[SPACE_ID])
  })
})
