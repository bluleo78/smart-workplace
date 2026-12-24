// FolderPickerModal — 경로 표시(WP-530)·공간 이름 첫 단계·「폴더 없음」·저장 모드(WP-1526).
// 폴더 내용·공간 훅은 끊고 폴더 id 별 고정 목록을 돌려준다. Radix Select 는 userEvent 로 연다.
import { onlineManager, QueryClient } from '@tanstack/react-query'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { http, HttpResponse } from 'msw'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { saveTargetSpaces } from '../../lib/driveSpaces'
import { showElementsWithin } from '../../test/loadErrorRetry'
import { server } from '../../test/msw/server'
import { renderScreen } from '../../test/renderScreen'
import { renderWithProviders } from '../../test/renderWithProviders'
import type { DriveSpace } from '../../types/drive'
import { FolderPickerModal } from './FolderPickerModal'

const tree: Record<string, { id: number; name: string }[]> = {
  root: [{ id: 1, name: '2026 마케팅 캠페인 기획 자료 모음' }],
  '1': [{ id: 2, name: '분기별 보고서' }],
  '2': [{ id: 3, name: '최종본' }],
  '3': [],
  '10': [{ id: 11, name: '보고서' }],
  '11': [],
}
let itemsError = false
// 첫 화면(루트)의 파일 목록 — 파일 고르기 모드의 파일 행을 보는 테스트(WP-2739)가 채운다.
let rootFiles: { id: number; fileId: number; name: string; mimeType: string; category: string }[] = []
// 조회 오류 객체 — 404 인지 아닌지를 가르는 테스트(WP-2576)가 바꾼다.
let itemsErrorValue: unknown = new Error('x')
// 오류인데 앞서 받은 목록이 캐시에 남은 경우, 오프라인이라 첫 조회가 멈춘 경우(WP-3373).
let itemsKeptData = false
let itemsPaused = false
let itemsFetching = false
const refetch = vi.fn()
vi.mock('../../hooks/queries/useDriveItems', () => ({
  useDriveItems: (_spaceId: number, folderId?: number) => ({
    data: (itemsError && !itemsKeptData) || itemsPaused
      ? undefined
      : { folders: tree[folderId == null ? 'root' : String(folderId)] ?? [], files: folderId == null ? rootFiles : [] },
    isLoading: false,
    isError: itemsError,
    errorUpdateCount: itemsError ? 1 : 0,
    error: itemsError ? itemsErrorValue : null,
    isPending: itemsPaused || (itemsError && !itemsKeptData),
    isFetching: itemsFetching,
    fetchStatus: itemsPaused ? 'paused' : itemsFetching ? 'fetching' : 'idle',
    refetch,
  }),
}))

const SPACES: DriveSpace[] = [
  { id: 1, type: 'PERSONAL', name: 'u-123', ownerId: 1, role: 'OWNER', archived: false, createdAt: '' },
  { id: 5, type: 'TEAM', name: '마케팅팀', ownerId: 1, role: 'OWNER', archived: false, createdAt: '' },
]

// Radix Select 는 jsdom 에 없는 포인터 캡처·scrollIntoView 를 부른다 — 빈 구현으로 채운다.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
beforeEach(() => {
  rootFiles = []
  itemsError = false
  itemsErrorValue = new Error('x')
  itemsKeptData = false
  itemsPaused = false
  itemsFetching = false
  refetch.mockClear()
})

const FILE = { fileName: '2026 3분기 매출 보고서.pdf', mimeType: 'application/pdf' }

describe('FolderPickerModal 이동/복사 모드', () => {
  const MOVE = { title: '이동할 위치', onClose: () => {} }

  it('들어간 폴더를 이름으로 보이고, 중간 단계로 돌아가 그 위치를 대상으로 확정한다', () => {
    const onConfirm = vi.fn()
    renderWithProviders(<FolderPickerModal spaceId={1} rootLabel="내 드라이브" onConfirm={onConfirm} {...MOVE} />)
    const path = () => screen.getByTestId('folder-picker-path')

    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    fireEvent.click(screen.getByRole('button', { name: '분기별 보고서' }))
    fireEvent.click(screen.getByRole('button', { name: '최종본' }))

    expect(path()).toHaveTextContent('내 드라이브2026 마케팅 캠페인 기획 자료 모음분기별 보고서최종본')
    expect(path()).not.toHaveTextContent('폴더 3')
    expect(within(path()).getByText('최종본')).toHaveAttribute('aria-current', 'location')
    // 이동 모드의 확정 글자, 저장 모드 요소 없음
    expect(screen.getByRole('heading', { name: '이동할 위치' })).toBeInTheDocument()
    expect(screen.getByTestId('folder-picker-confirm')).toHaveTextContent(/^여기로 이동$/)
    expect(screen.queryByTestId('folder-picker-space-select')).not.toBeInTheDocument()
    expect(screen.queryByTestId('folder-picker-location')).not.toBeInTheDocument()
    // 빈 폴더 문구는 저장 모드와 같은 「폴더 없음」(WP-3315)
    expect(screen.getByText('폴더 없음')).toBeInTheDocument()

    fireEvent.click(within(path()).getByRole('button', { name: '분기별 보고서' }))
    expect(path()).not.toHaveTextContent('최종본')
    expect(screen.getByRole('button', { name: '최종본' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('folder-picker-confirm'))
    // 두 번째 인자는 확정한 공간, 세 번째는 루트 → 대상 폴더 이름(저장 위치 토스트에 쓴다, WP-1525).
    expect(onConfirm).toHaveBeenCalledWith(2, 1, ['2026 마케팅 캠페인 기획 자료 모음', '분기별 보고서'])

    fireEvent.click(within(path()).getByTestId('folder-picker-space-root'))
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('aria-current', 'location')
  })

  it('호출부가 넘긴 rootLabel 이 첫 단계 이름이다', () => {
    renderWithProviders(<FolderPickerModal spaceId={5} rootLabel="마케팅팀" onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('마케팅팀')
  })

  it('rootLabel 을 안 넘기면 예전처럼 「루트」', () => {
    renderWithProviders(<FolderPickerModal spaceId={5} onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-space-root')).toHaveTextContent('루트')
  })

  it('폴더 조회가 오류여도 이동·복사 모드는 경로를 유지한다', () => {
    const ui = <FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />
    const view = renderWithProviders(ui)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    itemsError = true
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('2026 마케팅 캠페인 기획 자료 모음')
  })

  // WP-2576: 들어간 폴더가 지워져 조회가 404 면 이동·복사 모드도 루트로 돌아온다. 500 은 경로 유지.
  it('들어간 폴더 조회가 404 면 이동·복사 모드도 루트로 돌아온다', () => {
    const ui = <FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />
    const view = renderWithProviders(ui)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    itemsError = true
    itemsErrorValue = new AxiosError('nf', 'ERR_BAD_REQUEST', undefined, undefined, { status: 404 } as never)
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('aria-current', 'location')
  })

  // WP-2576: 루트 복귀 안내는 404 때 보이고 다른 폴더로 들어가면 사라진다. 500 에는 없다.
  it('404 로 루트에 돌아오면 안내가 보이고 다른 폴더로 들어가면 사라진다', () => {
    const ui = <FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />
    const view = renderWithProviders(ui)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    itemsError = true
    itemsErrorValue = new AxiosError('nf', 'ERR_BAD_REQUEST', undefined, undefined, { status: 404 } as never)
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-gone-notice')).toHaveTextContent('폴더가 지워졌거나 볼 수 없어 처음으로 돌아왔습니다')
    expect(screen.getByRole('status')).toBeInTheDocument()
    itemsError = false
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    expect(screen.queryByTestId('folder-picker-gone-notice')).toBeNull()
  })

  it('500 이면 안내가 없다', () => {
    const ui = <FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />
    const view = renderWithProviders(ui)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    itemsError = true
    itemsErrorValue = new AxiosError('boom', 'ERR_BAD_RESPONSE', undefined, undefined, { status: 500 } as never)
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.queryByTestId('folder-picker-gone-notice')).toBeNull()
  })

  it('들어간 폴더 조회가 403 이어도 이동·복사 모드는 루트로 돌아온다', () => {
    const ui = <FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />
    const view = renderWithProviders(ui)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    itemsError = true
    itemsErrorValue = new AxiosError('fb', 'ERR_BAD_REQUEST', undefined, undefined, { status: 403 } as never)
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('aria-current', 'location')
  })

  it('들어간 폴더 조회가 500 이면 경로를 유지한다', () => {
    const ui = <FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />
    const view = renderWithProviders(ui)
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    itemsError = true
    itemsErrorValue = new AxiosError('boom', 'ERR_BAD_RESPONSE', undefined, undefined, { status: 500 } as never)
    view.rerender(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('2026 마케팅 캠페인 기획 자료 모음')
  })
})

// WP-3315 — 확정 디자인: 제목 아래 대상 이름 줄, 지금 폴더에서 열기, 지금 위치면 이동 끔, 깊은 경로 접기.
describe('FolderPickerModal 확정 디자인', () => {
  const trail = [
    { id: 1, name: '2026 마케팅 캠페인 기획 자료 모음' },
    { id: 2, name: '분기별 보고서' },
  ]
  const renderModal = (extra: Partial<Parameters<typeof FolderPickerModal>[0]> = {}) =>
    renderWithProviders(<FolderPickerModal spaceId={1} rootLabel="내 드라이브" title="이동" action="move" onClose={() => {}} {...extra} />)
  const confirm = () => screen.getByTestId('folder-picker-confirm')

  it('제목은 「이동」, 대상 이름은 아래 줄에 말줄임 title 로 보인다', () => {
    renderModal({ subject: { label: 'memo.txt', kind: 'file', mimeType: 'text/plain' } })
    expect(screen.getByRole('heading', { name: '이동' })).toBeInTheDocument()
    expect(within(screen.getByTestId('folder-picker-file')).getByText('memo.txt')).toHaveAttribute('title', 'memo.txt')
  })

  it.each([
    ['folder', 'lucide-folder'],
    ['many', 'lucide-files'],
  ] as const)('대상 종류 %s 의 아이콘', (kind, icon) => {
    renderModal({ subject: { label: '3개 항목', kind } })
    expect(screen.getByTestId('folder-picker-file').querySelector(`svg.${icon}`)).toBeInTheDocument()
  })

  it('initialTrail 의 폴더에서 열리고, 그 자리가 지금 위치면 이동 단추가 꺼진다', () => {
    renderModal({ initialTrail: trail, currentFolderId: 2 })
    expect(within(screen.getByTestId('folder-picker-path')).getByText('분기별 보고서')).toHaveAttribute('aria-current', 'location')
    expect(confirm()).toBeDisabled()
    // 다른 폴더로 옮겨 가면 켜지고, 돌아오면 다시 꺼진다.
    fireEvent.click(screen.getByRole('button', { name: '최종본' }))
    expect(confirm()).toBeEnabled()
    fireEvent.click(within(screen.getByTestId('folder-picker-path')).getByRole('button', { name: '분기별 보고서' }))
    expect(confirm()).toBeDisabled()
    fireEvent.click(screen.getByTestId('folder-picker-space-root'))
    expect(confirm()).toBeEnabled()
  })

  it('루트가 지금 위치면 루트에서 꺼진다', () => {
    renderModal({ currentFolderId: null })
    expect(confirm()).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    expect(confirm()).toBeEnabled()
  })

  it('복사는 지금 위치여도 켜져 있고 글자는 「여기로 복사」', () => {
    renderModal({ title: '복사', action: 'copy', initialTrail: trail, currentFolderId: 2 })
    expect(confirm()).toBeEnabled()
    expect(confirm()).toHaveTextContent(/^여기로 복사$/)
  })

  it('폴더가 3단계까지는 모두 보이고, 넘으면 앞을 `…` 로 접고 남은 단계는 제자리로 돌아간다', () => {
    const deep = [...trail, { id: 3, name: '최종본' }]
    const view = renderModal({ initialTrail: deep })
    const path = () => screen.getByTestId('folder-picker-path')
    expect(path()).not.toHaveTextContent('…')
    view.unmount()

    const onConfirm = vi.fn()
    renderModal({ initialTrail: [...deep, { id: 10, name: '보관' }], onConfirm })
    // `…` 뒤에는 접힌 이름이 화면 읽기 전용 글자로 붙는다.
    const names = '2026 마케팅 캠페인 기획 자료 모음 › 분기별 보고서'
    expect(path()).toHaveTextContent(`내 드라이브…${names}최종본보관`)
    expect(within(path()).getByText(names)).toHaveClass('sr-only')
    expect(within(path()).getByText('…')).toHaveAttribute('aria-hidden', 'true')
    expect(within(path()).getByText('…')).toHaveAttribute('title', '2026 마케팅 캠페인 기획 자료 모음 › 분기별 보고서')
    fireEvent.click(within(path()).getByRole('button', { name: '최종본' }))
    fireEvent.click(confirm())
    expect(onConfirm).toHaveBeenCalledWith(3, 1, ['2026 마케팅 캠페인 기획 자료 모음', '분기별 보고서', '최종본'])
  })

  it('파일 모드는 폴더가 있고 파일이 없으면 「파일 없음」, 공간 선택은 없다', () => {
    renderModal({ mode: 'file', title: '파일 고르기', action: undefined })
    expect(screen.getByText('파일 없음')).toBeInTheDocument()
    expect(screen.queryByTestId('folder-picker-space-select')).not.toBeInTheDocument()
  })
})

describe('FolderPickerModal 비활성 폴더', () => {
  const props = { spaceId: 1, title: '이동', onClose: () => {}, onConfirm: () => {} }

  it('목록의 비활성 폴더는 모두 들어갈 수 없다', () => {
    renderWithProviders(<FolderPickerModal {...props} disabledFolderIds={[10, 1]} />)
    expect(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' })).toBeDisabled()
  })

  it('지금 위치가 비활성 폴더면 확정할 수 없다', () => {
    renderWithProviders(<FolderPickerModal {...props} initialTrail={[{ id: 2, name: '분기별 보고서' }]} disabledFolderIds={[9, 2]} />)
    expect(screen.getByTestId('folder-picker-confirm')).toBeDisabled()
  })
})

// 요청 중 disabled 로 끄면 실패해 창이 남을 때 초점이 본문으로 사라진다(WP-3373).
describe('FolderPickerModal 확정 요청 중', () => {
  it('submitting 이면 확정 단추는 aria-disabled 이고 초점을 지키며 눌러도 onConfirm 을 부르지 않는다', async () => {
    const onConfirm = vi.fn()
    const modal = (submitting: boolean) => (
      <FolderPickerModal spaceId={1} title="이동" submitting={submitting} onConfirm={onConfirm} onClose={() => {}} />
    )
    const view = renderWithProviders(modal(false))
    const confirm = screen.getByTestId('folder-picker-confirm')
    confirm.focus()
    view.rerender(modal(true))

    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(confirm).not.toBeDisabled()
    expect(confirm).toHaveFocus()
    await userEvent.click(confirm)
    await userEvent.keyboard('{Enter}')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  // 고른 폴더가 지워져 요청이 실패한 뒤 곧바로 Enter 를 다시 누르면, 돌아온 루트로 옮기게 된다.
  it('고른 폴더가 지워져 루트로 돌아오면 초점은 켜져 있는 확정 단추가 아니라 「취소」로 간다', () => {
    const modal = () => <FolderPickerModal spaceId={1} title="이동" onConfirm={() => {}} onClose={() => {}} />
    const view = renderWithProviders(modal())
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    const confirm = screen.getByTestId('folder-picker-confirm')
    confirm.focus()
    itemsError = true
    itemsErrorValue = new AxiosError('nf', 'ERR_BAD_REQUEST', undefined, undefined, { status: 404 } as never)
    view.rerender(modal())

    expect(screen.getByTestId('folder-picker-gone-notice')).toBeInTheDocument()
    expect(confirm).toBeEnabled()
    expect(screen.getByRole('button', { name: '취소' })).toHaveFocus()
  })
})

describe('FolderPickerModal 저장 모드', () => {
  const renderSave = (spaces: DriveSpace[] = SPACES, extra: Record<string, unknown> = {}, onConfirm = vi.fn()) => {
    renderWithProviders(
      <FolderPickerModal
        spaceId={1}
        title="드라이브에 저장"
        save={{ ...FILE, spaces: saveTargetSpaces(spaces), ...extra }}
        onConfirm={onConfirm}
        onClose={() => {}}
      />,
    )
    return onConfirm
  }

  it('제목·파일 이름·위치 줄·확정 단추를 보인다', () => {
    renderSave()
    expect(screen.getByText('드라이브에 저장')).toBeInTheDocument()
    expect(screen.getByTestId('folder-picker-file')).toHaveTextContent('2026 3분기 매출 보고서.pdf')
    expect(screen.getByRole('button', { name: '여기에 저장' })).toBe(screen.getByTestId('folder-picker-confirm'))

    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    expect(screen.getByTestId('folder-picker-location').textContent?.replace(/\s/g, '')).toBe(
      '내드라이브›2026마케팅캠페인기획자료모음',
    )
  })

  it('빈 폴더에서 「폴더 없음」과 위치 줄을 함께 보인다', () => {
    renderSave(SPACES, { initialTrail: [{ id: 10, name: '보고서' }] })
    fireEvent.click(screen.getByRole('button', { name: '보고서' }))
    expect(screen.getByText('폴더 없음')).toBeInTheDocument()
    expect(screen.getByTestId('folder-picker-location')).toBeInTheDocument()
  })

  it('폴더에 들어가면 위치 줄이 「내 드라이브›보고서」', () => {
    renderSave(SPACES, { initialTrail: [{ id: 10, name: '보고서' }] })
    expect(screen.getByTestId('folder-picker-location').textContent?.replace(/\s/g, '')).toBe('내드라이브›보고서')
  })

  it('▾ 트리거가 현재 공간 이름을 읽어 준다', async () => {
    renderSave(SPACES)
    const trigger = screen.getByTestId('folder-picker-space-select')
    expect(trigger).toHaveTextContent('내 드라이브')
    // 값은 화면에 두 번 보이지 않게 sr-only 래퍼 안에 있어야 한다 — SelectValue 자체에 sr-only 를 주면
    // 트리거의 값 칸 클래스(block·has-[*]:flex)가 display 를 덮어 공간 이름이 ▾ 옆에 한 번 더 보였다(라이브 검증 결함).
    const value = trigger.querySelector('[data-slot="select-value"]')
    expect(value?.parentElement).toHaveClass('sr-only')
    expect(value?.parentElement).not.toBe(trigger)
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole('option', { name: '마케팅팀' }))
    expect(screen.getByTestId('folder-picker-space-select')).toHaveTextContent('마케팅팀')
  })

  it('▾ 에서 공간을 바꾸면 경로가 비고 그 공간 루트로 확정한다', async () => {
    const onConfirm = renderSave(SPACES, { initialTrail: [{ id: 10, name: '보고서' }] })
    await userEvent.click(screen.getByTestId('folder-picker-space-select'))
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['내 드라이브', '마케팅팀'])
    expect(screen.getByText('개인')).toBeInTheDocument()
    expect(screen.getByText('팀 스페이스')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('option', { name: '마케팅팀' }))
    const path = screen.getByTestId('folder-picker-path')
    expect(path).toHaveTextContent('마케팅팀')
    expect(path).not.toHaveTextContent('보고서')
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('aria-current', 'location')
    fireEvent.click(screen.getByTestId('folder-picker-confirm'))
    expect(onConfirm).toHaveBeenCalledWith(null, 5, [])
  })

  // WP-3313: 공간은 종류와 무관하게 드라이브 모양 — 폴더 줄의 폴더 모양과 구분된다.
  it('선택지와 경로 막대의 공간 아이콘은 드라이브 모양이고 폴더 줄은 폴더 모양이다', async () => {
    renderSave()
    // 경로 막대 — 공간 이름 단계 바로 옆의 아이콘.
    const bar = screen.getByTestId('folder-picker-space-root').parentElement
    expect(bar?.querySelector(':scope > svg')).toHaveClass('lucide-hard-drive')

    const folderRow = screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' })
    expect(folderRow.querySelector('svg.lucide-folder')).toBeInTheDocument()
    expect(folderRow.querySelector('svg.lucide-hard-drive')).not.toBeInTheDocument()

    await userEvent.click(screen.getByTestId('folder-picker-space-select'))
    for (const name of ['내 드라이브', '마케팅팀']) {
      const option = await screen.findByRole('option', { name })
      expect(option.querySelector('svg.lucide-hard-drive')).toBeInTheDocument()
    }
  })

  it('공간이 하나뿐이면 ▾ 가 없다', () => {
    renderSave([SPACES[0]])
    expect(screen.queryByTestId('folder-picker-space-select')).not.toBeInTheDocument()
  })

  it('initialTrail 이 있으면 그 폴더 안에서 열린다', () => {
    const onConfirm = renderSave(SPACES, { initialTrail: [{ id: 1, name: '2026 마케팅 캠페인 기획 자료 모음' }] })
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('2026 마케팅 캠페인 기획 자료 모음')
    fireEvent.click(screen.getByTestId('folder-picker-confirm'))
    expect(onConfirm).toHaveBeenCalledWith(1, 1, ['2026 마케팅 캠페인 기획 자료 모음'])
  })

  it.each([404, 403])('기억한 폴더 조회가 %i 면 루트로 돌아가고 알린다', (status) => {
    itemsError = true
    itemsErrorValue = new AxiosError('gone', 'ERR_BAD_REQUEST', undefined, undefined, { status } as never)
    renderSave(SPACES, { initialTrail: [{ id: 1, name: '2026 마케팅 캠페인 기획 자료 모음' }] })
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('aria-current', 'location')
    expect(screen.getByTestId('folder-picker-gone-notice')).toHaveTextContent('폴더가 지워졌거나 볼 수 없어 처음으로 돌아왔습니다')
  })

  /** 저장 창에서 하위 폴더로 들어간 뒤 「여기에 저장」에 초점을 둔 채 조회가 error 로 실패한 상태를 만든다(WP-3373). */
  const failInSubfolder = (error: AxiosError) => {
    const onConfirm = vi.fn()
    const modal = () => (
      <FolderPickerModal
        spaceId={1}
        title="드라이브에 저장"
        save={{ ...FILE, spaces: saveTargetSpaces(SPACES) }}
        onConfirm={onConfirm}
        onClose={() => {}}
      />
    )
    const view = renderWithProviders(modal())
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    screen.getByTestId('folder-picker-confirm').focus()
    itemsError = true
    itemsErrorValue = error
    view.rerender(modal())
    return onConfirm
  }

  // 조용히 맨 위로 옮기면 이어 누른 Enter 가 고른 폴더가 아니라 맨 위에 저장한다.
  it.each([
    ['5xx', new AxiosError('boom', 'ERR_BAD_RESPONSE', undefined, undefined, { status: 500 } as never)],
    ['연결 끊김', new AxiosError('Network Error', 'ERR_NETWORK')],
  ])('하위 폴더 조회가 %s 로 실패하면 고른 폴더를 유지하고 실패 안내와 다시 시도를 보인다', (_, error) => {
    const onConfirm = failInSubfolder(error)
    expect(screen.getByTestId('folder-picker-location').textContent?.replace(/\s/g, '')).toBe(
      '내드라이브›2026마케팅캠페인기획자료모음',
    )
    expect(screen.queryByTestId('folder-picker-gone-notice')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('폴더 목록을 불러오지 못했습니다')
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(refetch).toHaveBeenCalledTimes(1)
    // 초점이 남은 「여기에 저장」을 눌러도 맨 위가 아니라 고른 폴더에 저장한다.
    fireEvent.click(screen.getByTestId('folder-picker-confirm'))
    expect(onConfirm).toHaveBeenCalledWith(1, 1, ['2026 마케팅 캠페인 기획 자료 모음'])
  })

  it('들어간 폴더가 지워져 루트로 돌아오면 초점이 「여기에 저장」이 아니라 「취소」로 간다', () => {
    failInSubfolder(new AxiosError('nf', 'ERR_BAD_REQUEST', undefined, undefined, { status: 404 } as never))
    expect(screen.getByTestId('folder-picker-gone-notice')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '취소' })).toHaveFocus()
  })
})

// WP-1527 — 폴더 선택 창의 「새 폴더」. 만들기 API 는 MSW 로, 목록 조회는 위 vi.mock 으로 끊어 둔다.
describe('FolderPickerModal 새 폴더', () => {
  const URL = '/api/v1/drive/spaces/1/folders'
  const MOVE = { title: '이동할 위치', onClose: () => {} }
  let posts: unknown[]

  /** 만들기 핸들러 — 요청 body 를 모으고 id 99 폴더를 돌려준다. respond 로 응답을 바꾼다(오류·지연). */
  const useCreate = (respond?: (body: { name: string; parentId?: number | null }) => Response | Promise<Response>) => {
    posts = []
    server.use(
      http.post(URL, async ({ request }) => {
        const body = (await request.json()) as { name: string; parentId?: number | null }
        posts.push(body)
        return respond ? respond(body) : HttpResponse.json({ id: 99, name: body.name, parentId: body.parentId ?? null })
      }),
    )
  }
  const open = async () => {
    await userEvent.click(screen.getByTestId('folder-picker-new'))
    return screen.getByTestId('folder-picker-new-input')
  }
  /** 이동 모드 렌더 — 새 폴더 버튼을 켜고 extra 로 prop 을 덮는다. */
  const renderMove = (extra: Record<string, unknown> = {}) =>
    renderWithProviders(<FolderPickerModal spaceId={1} canCreateFolder onConfirm={() => {}} {...MOVE} {...extra} />)
  /** 저장 위치 요약 글자(공백 제거). */
  const readText = (testId: string) => screen.getByTestId(testId).textContent?.replace(/\s/g, '')
  /** 만들기 응답을 붙잡아 두는 핸들러 — release() 로 풀면 id 99 폴더를 돌려준다. */
  const useGatedCreate = () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    useCreate(async (body) => {
      await gate
      return HttpResponse.json({ id: 99, name: body.name })
    })
    return () => release()
  }
  const renderSave = (onClose = vi.fn()) =>
    renderWithProviders(
      <FolderPickerModal
        spaceId={1}
        title="드라이브에 저장"
        save={{ ...FILE, spaces: saveTargetSpaces(SPACES) }}
        onConfirm={() => {}}
        onClose={onClose}
      />,
    )

  beforeEach(() => useCreate())

  it('새 폴더를 만들면 그 안으로 들어가고 목록 요청이 다시 간다', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderSave()
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    const input = await open()
    await userEvent.type(input, '회의록{Enter}')

    await waitFor(() => expect(screen.queryByTestId('folder-picker-new-input')).not.toBeInTheDocument())
    expect(posts).toEqual([{ name: '회의록', parentId: 1 }])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['drive', 'items', 1] })
    expect(within(screen.getByTestId('folder-picker-path')).getByText('회의록')).toHaveAttribute('aria-current', 'location')
    expect(readText('folder-picker-location')).toBe('내드라이브›2026마케팅캠페인기획자료모음›회의록')
    invalidate.mockRestore()
  })

  // WP-2576: 만들기 요청 중(newBusy)에 조회가 404 여도 경로·입력 줄은 유지하고, 요청이 끝나면 다시 판단해 루트로 돌아온다.
  it('만드는 중 조회가 404 가 돼도 경로와 입력 줄을 유지하고 끝나면 루트로 돌아온다', async () => {
    const release = useGatedCreate()
    const view = renderMove()
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    await userEvent.type(await open(), '회의록{Enter}')
    await waitFor(() => expect(posts).toHaveLength(1))

    itemsError = true
    itemsErrorValue = new AxiosError('nf', 'ERR_BAD_REQUEST', undefined, undefined, { status: 404 } as never)
    view.rerender(<FolderPickerModal spaceId={1} canCreateFolder onConfirm={() => {}} {...MOVE} />)
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('2026 마케팅 캠페인 기획 자료 모음')
    expect(screen.getByTestId('folder-picker-new-input')).toBeInTheDocument()
    expect(screen.queryByTestId('folder-picker-gone-notice')).toBeNull()

    release()
    await waitFor(() => expect(screen.getByTestId('folder-picker-gone-notice')).toBeInTheDocument())
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('aria-current', 'location')
  })

  it('저장 모드 루트에서 만들면 위치 요약이 「내 드라이브 › 회의록」', async () => {
    renderSave()
    await userEvent.type(await open(), '회의록{Enter}')
    await waitFor(() => expect(readText('folder-picker-location')).toBe('내드라이브›회의록'))
    expect(posts).toEqual([{ name: '회의록', parentId: null }])
  })

  it('같은 이름이면 서버 문구가 입력 줄 아래 보이고 입력과 창이 남는다', async () => {
    const msg = "같은 폴더에 이미 '회의록' 이름이 있습니다."
    useCreate(() => HttpResponse.json({ message: msg }, { status: 409 }))
    const onClose = vi.fn()
    renderMove({ onClose })
    const input = await open()
    await userEvent.type(input, '회의록{Enter}')

    expect(await screen.findByTestId('folder-picker-new-error')).toHaveTextContent(msg)
    expect(screen.getByTestId('folder-picker-new-error')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('folder-picker-new-input')).toHaveValue('회의록')
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.type(screen.getByTestId('folder-picker-new-input'), '2')
    expect(screen.queryByTestId('folder-picker-new-error')).not.toBeInTheDocument()
  })

  it('Esc 는 입력 줄만 닫고 창은 남는다, 닫힌 상태의 Esc 는 창을 닫는다', async () => {
    const onClose = vi.fn()
    renderMove({ onClose })
    await open()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('folder-picker-new-input')).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalled()
  })

  it.each([
    ['조합 중(isComposing)', { isComposing: true }],
    ['keyCode 229(Safari 조합 확정)', { keyCode: 229 }],
  ])('%s Enter 는 만들지 않는다', async (_label, init) => {
    renderMove()
    const input = await open()
    fireEvent.change(input, { target: { value: '회의' } })
    fireEvent.keyDown(input, { key: 'Enter', ...init })
    await new Promise((r) => setTimeout(r, 30))
    expect(posts).toHaveLength(0)
    expect(screen.getByTestId('folder-picker-new-input')).toBeInTheDocument()
  })

  it('조합이 끝난 직후 따라오는 Enter 는 만들지 않는다 (macOS Chrome 꼬리 Enter)', async () => {
    renderMove()
    const input = await open()
    fireEvent.change(input, { target: { value: '회의' } })
    // 조합 Enter → compositionend → 조합 아닌 Enter 가 몇 ms 안에 연달아 온다
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 30))
    expect(posts).toHaveLength(0)
    // 꼬리 Enter 는 한 번만 거른다 — 다음 Enter 는 만든다
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(posts).toHaveLength(1))
  })

  it('공백 이름은 요청하지 않고 안내 문구를 보이며 입력 줄을 유지한다', async () => {
    renderMove()
    await userEvent.type(await open(), '   {Enter}')
    expect(await screen.findByTestId('folder-picker-new-error')).toHaveTextContent('폴더 이름을 입력해 주세요.')
    expect(posts).toHaveLength(0)
    expect(screen.getByTestId('folder-picker-new-input')).toBeInTheDocument()
  })

  it('조합 중 Esc 는 입력 줄도 창도 닫지 않는다', async () => {
    const onClose = vi.fn()
    renderMove({ onClose })
    const input = await open()
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(screen.getByTestId('folder-picker-new-input')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('실패 뒤에도 입력에 포커스가 남아 바로 고쳐 다시 만들 수 있다', async () => {
    useCreate(() => HttpResponse.json({ message: '중복' }, { status: 409 }))
    renderMove()
    const input = await open()
    await userEvent.type(input, '회의록{Enter}')
    await screen.findByTestId('folder-picker-new-error')
    expect(input).toHaveFocus()
  })

  it('오류가 남은 채 닫았다 다시 열면 이전 오류·이름이 비어 있다', async () => {
    useCreate(() => HttpResponse.json({ message: '중복' }, { status: 409 }))
    renderMove()
    await userEvent.type(await open(), '회의록{Enter}')
    await screen.findByTestId('folder-picker-new-error')
    await userEvent.keyboard('{Escape}')
    expect(await open()).toHaveValue('')
    expect(screen.queryByTestId('folder-picker-new-error')).not.toBeInTheDocument()
  })

  it('이동·복사 모드에서 canCreateFolder 를 생략하면 버튼이 없고, 저장 모드는 있다', () => {
    const view = renderWithProviders(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.queryByTestId('folder-picker-new')).not.toBeInTheDocument()
    view.unmount()
    renderSave()
    expect(screen.getByTestId('folder-picker-new')).toBeInTheDocument()
  })

  it('요청 중 다시 Enter 해도 한 번만 요청한다', async () => {
    const release = useGatedCreate()
    renderMove()
    const input = await open()
    fireEvent.change(input, { target: { value: '회의록' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(input).toHaveAttribute('readonly')
    expect(input).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('folder-picker-confirm')).toBeDisabled()
    // 요청 중 Esc 는 입력 줄도 창도 닫지 않는다
    await userEvent.keyboard('{Escape}')
    expect(screen.getByTestId('folder-picker-new-input')).toBeInTheDocument()
    expect(screen.getByTestId('folder-picker')).toBeInTheDocument()
    release()
    await waitFor(() => expect(screen.queryByTestId('folder-picker-new-input')).not.toBeInTheDocument())
    expect(posts).toHaveLength(1)
  })

  it('요청 중 다른 폴더를 눌러도 엉뚱한 곳으로 가지 않는다', async () => {
    const release = useGatedCreate()
    renderMove()
    const input = await open()
    fireEvent.change(input, { target: { value: '회의록' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(posts).toHaveLength(1))
    // 요청 중 폴더 행을 눌러도 위치가 바뀌지 않는다
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    expect(screen.getByTestId('folder-picker-path')).not.toHaveTextContent('2026 마케팅')
    release()
    await waitFor(() => expect(screen.queryByTestId('folder-picker-new-input')).not.toBeInTheDocument())
    // 요청을 시작한 위치(루트) 아래 만든 폴더로만 들어간다
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('루트회의록')
  })

  it('다른 폴더로 들어가면 입력 줄이 닫힌다', async () => {
    renderMove()
    await userEvent.type(await open(), '임시')
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    expect(screen.queryByTestId('folder-picker-new-input')).not.toBeInTheDocument()
    // 다시 열면 비어 있다
    expect(await open()).toHaveValue('')
  })

  it('입력 줄이 열려 있으면 버튼이 비활성이고 빈 목록 문구가 보이지 않는다', async () => {
    renderMove()
    fireEvent.click(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' }))
    fireEvent.click(screen.getByRole('button', { name: '분기별 보고서' }))
    fireEvent.click(screen.getByRole('button', { name: '최종본' }))
    expect(screen.getByText('폴더 없음')).toBeInTheDocument()
    await open()
    expect(screen.queryByText('폴더 없음')).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-picker-new')).toBeDisabled()
  })

  it('canCreateFolder=false 면 버튼이 없다', () => {
    renderMove({ canCreateFolder: false })
    expect(screen.queryByTestId('folder-picker-new')).not.toBeInTheDocument()
  })

  it("mode='file' 이면 버튼이 없다", () => {
    renderWithProviders(<FolderPickerModal spaceId={1} mode="file" canCreateFolder {...MOVE} />)
    expect(screen.queryByTestId('folder-picker-new')).not.toBeInTheDocument()
  })

  it('만든 폴더 안에서도 disabledFolderIds 규칙은 그대로다 — 이동 중인 폴더 자신은 들어갈 수 없다', async () => {
    renderMove({ disabledFolderIds: [1] })
    expect(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' })).toBeDisabled()
    await userEvent.type(await open(), '회의록{Enter}')
    await waitFor(() => expect(screen.queryByTestId('folder-picker-new-input')).not.toBeInTheDocument())
    // 만든 폴더(99)는 disabledFolderIds 에 없으므로 확정 단추가 활성
    expect(screen.getByTestId('folder-picker-confirm')).toBeEnabled()
  })
})

describe('FolderPickerModal 긴 이름 툴팁', () => {
  // WP-2739: 폴더·파일 행 이름이 말줄임(truncate)으로 잘려도 호버 title 로 전체 이름을 읽게 한다 — WP-2736 과 같은 방식.
  it('폴더 행과 파일 행 이름에 전체 이름 title 이 붙는다', () => {
    const longFolder = '매우긴이름회의록2026년12월분최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본'
    const longFile = '매우긴파일이름보고서최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본.txt'
    const saved = tree.root
    tree.root = [{ id: 1, name: longFolder }]
    rootFiles = [{ id: 7, fileId: 7, name: longFile, mimeType: 'text/plain', category: 'TEXT' }]
    try {
      renderWithProviders(<FolderPickerModal spaceId={1} mode="file" title="파일 고르기" onClose={() => {}} />)
      expect(screen.getByText(longFolder)).toHaveAttribute('title', longFolder)
      expect(screen.getByText(longFile)).toHaveAttribute('title', longFile)
    } finally {
      tree.root = saved
    }
  })
})

describe('FolderPickerModal 저장 모드 긴 이름 툴팁', () => {
  // WP-2740: 저장할 파일 이름·위치 경로·공간 루트 이름이 말줄임으로 잘려도 호버 title 로 전체를 읽게 한다 — WP-2736·2739 와 같은 방식.
  it('저장 파일 이름·위치 줄·공간 루트 이름에 전체 title 이 붙는다', () => {
    const longFile = '매우긴파일이름보고서최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본.txt'
    renderWithProviders(
      <FolderPickerModal
        spaceId={1}
        title="드라이브에 저장"
        save={{ fileName: longFile, mimeType: 'text/plain', spaces: saveTargetSpaces(SPACES), initialTrail: [{ id: 10, name: '보고서' }] }}
        onConfirm={() => {}}
        onClose={() => {}}
      />,
    )
    expect(within(screen.getByTestId('folder-picker-file')).getByText(longFile)).toHaveAttribute('title', longFile)
    const location = screen.getByTestId('folder-picker-location')
    expect(within(location).getByText(/보고서/)).toHaveAttribute('title', '내 드라이브 › 보고서')
    expect(screen.getByTestId('folder-picker-space-root')).toHaveAttribute('title', '내 드라이브')
  })
})

// WP-3318 — 이동·복사 창에서 다른 공간 고르기: 공간 상자, 안내 상자, 공유 링크 수 조회.
describe('FolderPickerModal 다른 공간으로 이동·복사', () => {
  const COUNT_URL = '/api/v1/drive/spaces/1/items/link-count'
  const SPACES3: DriveSpace[] = [...SPACES, { id: 7, type: 'CHANNEL', name: '공지', ownerId: 1, role: 'EDITOR', archived: false, createdAt: '' }]
  const ITEMS = { fileIds: [3], folderIds: [4] }
  let counts: unknown[]

  /** 링크 수 핸들러 — 요청 body 를 모은다. respond 로 응답을 바꾼다(오류·지연). */
  const useCount = (respond?: () => Response | Promise<Response>) => {
    server.use(
      http.post(COUNT_URL, async ({ request }) => {
        counts.push(await request.json())
        return respond ? respond() : HttpResponse.json({ external: 2, internal: 1 })
      }),
    )
  }
  beforeEach(() => {
    counts = []
    useCount()
  })

  const renderTransfer = (extra: Partial<Parameters<typeof FolderPickerModal>[0]> = {}, spaces = SPACES3) =>
    renderWithProviders(
      <FolderPickerModal
        spaceId={1}
        title="이동"
        action="move"
        currentFolderId={null}
        transfer={{ spaces, items: ITEMS }}
        onConfirm={() => {}}
        onClose={() => {}}
        {...extra}
      />,
    )
  const choose = async (name: string) => {
    await userEvent.click(screen.getByTestId('folder-picker-space-select'))
    await userEvent.click(await screen.findByRole('option', { name }))
  }
  const confirm = () => screen.getByTestId('folder-picker-confirm')
  const notice = () => screen.queryByTestId('drive-transfer-notice')
  // 링크를 세는 중의 잠금은 disabled 가 아니라 aria-disabled 라(WP-3373), 누를 수 있는지는 둘 다 본다.
  const expectReady = (el: HTMLElement) => {
    expect(el).toBeEnabled()
    expect(el).not.toHaveAttribute('aria-disabled')
  }
  const expectBusy = (el: HTMLElement) => {
    expect(el).toHaveAttribute('aria-disabled', 'true')
    expect(el).toHaveAttribute('aria-busy', 'true')
    expect(el).not.toBeDisabled()
  }

  // 앱의 QueryClient 는 staleTime 30초다 — 그대로면 원본을 거쳐 다시 고를 때 옛 링크 수를 새 것처럼 보인다.
  const renderWithAppStaleTime = () => {
    renderScreen(
      <FolderPickerModal
        spaceId={1}
        title="이동"
        action="move"
        currentFolderId={null}
        transfer={{ spaces: SPACES3, items: ITEMS }}
        onConfirm={() => {}}
        onClose={() => {}}
      />,
    )
  }

  it('원본을 거쳐 다시 고르면 링크 수를 새로 세고, 세는 동안은 옛 수를 보이지 않고 확정을 끈다', async () => {
    useCount(() => HttpResponse.json({ external: 1, internal: 0 }))
    renderWithAppStaleTime()
    await choose('마케팅팀')
    await waitFor(() => expect(notice()).toHaveTextContent('외부 공유 링크 1개가 끊깁니다.'))
    await choose('내 드라이브')
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    useCount(async () => {
      await held
      return HttpResponse.json({ external: 3, internal: 0 })
    })
    await choose('마케팅팀')
    await waitFor(() => expect(counts).toHaveLength(2))
    expectBusy(confirm())
    expect(notice()).not.toHaveTextContent('공유 링크')
    release()
    await waitFor(() => expect(notice()).toHaveTextContent('외부 공유 링크 3개가 끊깁니다.'))
    expectReady(confirm())
  })

  // WP-3318: 링크 수 질의 키에 대상 공간이 없으면 다른 공간끼리 바로 갈아탈 때 앞 수를 그대로 쓴다.
  it('다른 공간에서 또 다른 공간으로 바로 바꿔도 링크 수를 다시 센다', async () => {
    renderWithAppStaleTime()
    await choose('마케팅팀')
    await waitFor(() => expect(notice()).toHaveTextContent('외부 공유 링크 2개'))
    await choose('공지')
    await waitFor(() => expect(counts).toHaveLength(2))
  })

  it('다시 세기가 실패하면 옛 수 대신 세지 못함 안내를 보이고 확정은 켠다', async () => {
    useCount(() => HttpResponse.json({ external: 1, internal: 0 }))
    renderWithAppStaleTime()
    await choose('마케팅팀')
    await waitFor(() => expect(notice()).toHaveTextContent('외부 공유 링크 1개가 끊깁니다.'))
    await choose('내 드라이브')
    useCount(() => new HttpResponse(null, { status: 500 }))
    await choose('마케팅팀')
    await waitFor(() => expect(notice()).toHaveTextContent('공유 링크가 있으면 끊깁니다.'))
    expect(counts).toHaveLength(2)
    expect(notice()).not.toHaveTextContent('1개')
    expectReady(confirm())
  })

  it('묶음은 개인·팀 스페이스·채널이고 상자 이름은 동작에 따른다', async () => {
    renderTransfer()
    expect(screen.getByRole('combobox', { name: '옮길 공간' })).toBe(screen.getByTestId('folder-picker-space-select'))
    expect(screen.getByTestId('folder-picker-space-root')).toHaveTextContent('내 드라이브')
    await userEvent.click(screen.getByTestId('folder-picker-space-select'))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['내 드라이브', '마케팅팀', '공지'])
    for (const label of ['개인', '팀 스페이스', '채널']) expect(screen.getByText(label)).toBeInTheDocument()
  })

  it('복사의 상자 이름은 「복사할 공간」', () => {
    renderTransfer({ action: 'copy', title: '복사' })
    expect(screen.getByRole('combobox', { name: '복사할 공간' })).toBeInTheDocument()
  })

  it('후보가 하나면 ▾ 가 없다', () => {
    renderTransfer({}, [SPACES[0]])
    expect(screen.queryByTestId('folder-picker-space-select')).not.toBeInTheDocument()
    expect(screen.getByTestId('folder-picker-space-root')).toHaveTextContent('내 드라이브')
  })

  it('다른 공간을 고르면 안내가 나오고 원래 공간으로 돌리면 사라진다', async () => {
    renderTransfer()
    expect(notice()).not.toBeInTheDocument()
    expect(counts).toHaveLength(0)

    await choose('마케팅팀')
    await waitFor(() => expect(notice()).toHaveTextContent('외부 공유 링크 2개, 사내 공유 링크 1개가 끊깁니다.'))
    expect(notice()).toHaveTextContent('「마케팅팀」 멤버가 볼 수 있게 됩니다.')
    // 링크 수는 원본 공간에 고른 항목 그대로 묻는다.
    expect(counts).toEqual([ITEMS])

    await choose('내 드라이브')
    expect(notice()).not.toBeInTheDocument()
  })

  it('루트의 항목을 다른 공간 루트로는 옮길 수 있고, 원래 공간 루트에서는 다시 꺼진다', async () => {
    renderTransfer()
    expect(confirm()).toBeDisabled()
    await choose('마케팅팀')
    await waitFor(() => expectReady(confirm()))
    expect(confirm()).toHaveTextContent(/^여기로 이동$/)
    await choose('내 드라이브')
    expect(confirm()).toBeDisabled()
  })

  it('공간을 바꾸면 경로가 비고, 확정은 고른 공간 id 를 넘긴다', async () => {
    const onConfirm = vi.fn()
    renderTransfer({ onConfirm, initialTrail: [{ id: 10, name: '보고서' }], currentFolderId: 10 })
    await choose('공지')
    expect(screen.getByTestId('folder-picker-path')).not.toHaveTextContent('보고서')
    await waitFor(() => expectReady(confirm()))
    fireEvent.click(confirm())
    expect(onConfirm).toHaveBeenCalledWith(null, 7, [])
  })

  it('원본에서 막은 폴더 id 는 다른 공간에서는 막지 않는다', async () => {
    renderTransfer({ disabledFolderIds: [1] })
    const row = () => screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' })
    expect(row()).toBeDisabled()
    await choose('마케팅팀')
    expect(row()).toBeEnabled()
    fireEvent.click(row())
    await waitFor(() => expectReady(confirm()))
  })

  it('복사는 링크 수를 묻지 않고 링크 문구 없이 바로 누를 수 있다', async () => {
    renderTransfer({ action: 'copy', title: '복사' })
    await choose('마케팅팀')
    expect(notice()).toHaveTextContent('「마케팅팀」 멤버가 볼 수 있게 됩니다.')
    expect(notice()).not.toHaveTextContent('링크')
    expectReady(confirm())
    expect(counts).toHaveLength(0)
  })

  it('링크 수를 읽는 동안에는 확정을 끈다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    useCount(async () => {
      await gate
      return HttpResponse.json({ external: 0, internal: 0 })
    })
    renderTransfer()
    await choose('마케팅팀')
    await waitFor(() => expect(counts).toHaveLength(1))
    expectBusy(confirm())
    expect(notice()).not.toHaveTextContent('링크')
    release()
    await waitFor(() => expectReady(confirm()))
    expect(notice()).not.toHaveTextContent('링크')
  })

  it('링크 수 조회가 500 이면 경고만 보이고 확정은 켠다', async () => {
    useCount(() => HttpResponse.json({ message: 'x' }, { status: 500 }))
    renderTransfer()
    await choose('마케팅팀')
    await waitFor(() => expect(notice()).toHaveTextContent('공유 링크가 있으면 끊깁니다.'))
    expectReady(confirm())
  })

  it('오프라인이어도 링크 수를 요청해 실패로 끝내고 확정을 켠다', async () => {
    useCount(() => HttpResponse.error())
    onlineManager.setOnline(false)
    try {
      renderTransfer()
      await choose('마케팅팀')
      await waitFor(() => expect(notice()).toHaveTextContent('공유 링크가 있으면 끊깁니다.'))
      expectReady(confirm())
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('고른 공간이 후보에서 빠지면 처음 위치로 돌아와 알리고 이동을 끈다', async () => {
    const trail = [{ id: 10, name: '보고서' }]
    const modal = (spaces: DriveSpace[]) => (
      <FolderPickerModal
        spaceId={1}
        title="이동"
        action="move"
        rootLabel="내 드라이브"
        initialTrail={trail}
        currentFolderId={10}
        transfer={{ spaces, items: ITEMS }}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    )
    const view = renderWithProviders(modal(SPACES3))
    await choose('마케팅팀')
    await waitFor(() => expectReady(confirm()))

    view.rerender(modal([SPACES3[0], SPACES3[2]]))
    expect(screen.getByTestId('folder-picker-path')).toHaveTextContent('보고서')
    expect(screen.getByRole('status')).toHaveTextContent('고른 공간을 더는 쓸 수 없어 처음 위치로 돌아왔습니다')
    expect(notice()).not.toBeInTheDocument()
    expect(confirm()).toBeDisabled()
  })

  it('확정 단추에 초점이 있는데 고른 공간이 빠져 단추가 꺼지면 초점은 「취소」로 간다', async () => {
    const modal = (spaces: DriveSpace[]) => (
      <FolderPickerModal
        spaceId={1}
        title="이동"
        action="move"
        initialTrail={[{ id: 10, name: '보고서' }]}
        currentFolderId={10}
        transfer={{ spaces, items: ITEMS }}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    )
    const view = renderWithProviders(modal(SPACES3))
    await choose('마케팅팀')
    await waitFor(() => expectReady(confirm()))
    confirm().focus()
    expect(confirm()).toHaveFocus()

    view.rerender(modal([SPACES3[0], SPACES3[2]]))
    expect(confirm()).toBeDisabled()
    expect(screen.getByRole('button', { name: '취소' })).toHaveFocus()
  })

  it('다른 공간에서는 원본이 만들기를 막아도 「새 폴더」를 그 공간에 만든다', async () => {
    const posts: unknown[] = []
    server.use(
      http.post('/api/v1/drive/spaces/5/folders', async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json({ id: 99, name: '회의록' })
      }),
    )
    renderTransfer({ action: 'copy', title: '복사', canCreateFolder: false })
    expect(screen.queryByTestId('folder-picker-new')).not.toBeInTheDocument()
    await choose('마케팅팀')
    await userEvent.click(screen.getByTestId('folder-picker-new'))
    await userEvent.type(screen.getByTestId('folder-picker-new-input'), '회의록{Enter}')
    await waitFor(() => expect(posts).toEqual([{ name: '회의록', parentId: null }]))
  })
})

// 목록 조회 실패(5xx·연결 끊김)를 「없음」으로 보이지 않는다(WP-3373).
describe('FolderPickerModal 목록 조회 실패', () => {
  const MOVE = { title: '이동할 위치', onClose: () => {} }

  it('이동 창에서 조회가 500 이면 「폴더 없음」 대신 실패 안내와 다시 시도가 보인다', () => {
    itemsError = true
    renderWithProviders(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.queryByText('폴더 없음')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('폴더 목록을 불러오지 못했습니다')
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('파일 고르기에서 조회가 실패하면 「파일 없음」 대신 「파일 목록을 불러오지 못했습니다」', () => {
    itemsError = true
    renderWithProviders(<FolderPickerModal spaceId={1} mode="file" onPickFile={() => {}} {...MOVE} />)
    expect(screen.queryByText('파일 없음')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('파일 목록을 불러오지 못했습니다')
  })

  it('저장 창의 루트 조회가 실패해도 실패 안내가 보이고 「여기에 저장」은 그대로 켜져 있다', () => {
    itemsError = true
    renderWithProviders(
      <FolderPickerModal
        spaceId={1}
        title="드라이브에 저장"
        onClose={() => {}}
        onConfirm={() => {}}
        save={{ ...FILE, spaces: saveTargetSpaces(SPACES) }}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('폴더 목록을 불러오지 못했습니다')
    expect(screen.getByTestId('folder-picker-confirm')).toBeEnabled()
  })

  it('오프라인이라 첫 조회가 멈추면 실패 안내가 보인다', () => {
    itemsPaused = true
    renderWithProviders(<FolderPickerModal spaceId={1} onConfirm={() => {}} {...MOVE} />)
    expect(screen.queryByText('폴더 없음')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('폴더 목록을 불러오지 못했습니다')
  })

  it('파일 고르기에서 폴더 행이 남은 채 재조회가 실패하면 폴더 행을 두고 실패 안내를 보인다', () => {
    itemsError = true
    itemsKeptData = true
    renderWithProviders(<FolderPickerModal spaceId={1} mode="file" onPickFile={() => {}} {...MOVE} />)
    expect(screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' })).toBeInTheDocument()
    expect(screen.queryByText('파일 없음')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('파일 목록을 불러오지 못했습니다')
  })

  // 안내만 사라지고 놓였던 줄은 남아야 초점이 창으로 빠지지 않는다.
  it('폴더 행이 남은 채 실패한 파일 고르기에서 다시 시도에 성공하면 초점이 첫 폴더 단추로 간다', async () => {
    itemsError = true
    itemsKeptData = true
    showElementsWithin('[data-testid="folder-picker"]')
    const ui = () => <FolderPickerModal spaceId={1} mode="file" onPickFile={() => {}} {...MOVE} />
    const view = renderWithProviders(ui())
    const retry = screen.getByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    itemsFetching = true
    view.rerender(ui())
    itemsFetching = false
    itemsError = false
    view.rerender(ui())
    const first = screen.getByRole('button', { name: '2026 마케팅 캠페인 기획 자료 모음' })
    await waitFor(() => expect(document.activeElement).toBe(first))
  })

  it('새 폴더 입력 줄이 열려 있으면 실패 안내 대신 입력 줄이 보인다', () => {
    itemsError = true
    renderWithProviders(<FolderPickerModal spaceId={1} canCreateFolder onConfirm={() => {}} {...MOVE} />)
    fireEvent.click(screen.getByTestId('folder-picker-new'))
    expect(screen.getByTestId('folder-picker-new-input')).toBeInTheDocument()
    expect(screen.queryByTestId('folder-picker-load-error')).not.toBeInTheDocument()
  })
})
