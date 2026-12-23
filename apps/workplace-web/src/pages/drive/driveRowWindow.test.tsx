// @vitest-environment jsdom
// 드라이브 폴더의 행이 100개를 넘으면 화면 근처 행만 그린다(WP-3278) — 파일 1,000건에서 첫 렌더가 1초 가까이 막히던 것을 막는다.
// jsdom 은 레이아웃이 없어 스크롤 영역(drive-dropzone)의 clientHeight 와 목록(ul)의 화면 위치만 흉내 낸다. 행 높이는 잴 수 없어 기본값(49px)이 쓰인다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { driveBaseHandlers, renderDrivePage, spyScrollIntoView } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'

import { createFile, createFolder } from '../../../e2e/factories/drive.factory'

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

const SPACE_ID = 1
const ROW_H = 49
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
  vi.restoreAllMocks()
})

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
    zone.scrollTo = ((opts: ScrollToOptions) => void (zone.scrollTop = opts.top ?? 0)) as typeof zone.scrollTo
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
