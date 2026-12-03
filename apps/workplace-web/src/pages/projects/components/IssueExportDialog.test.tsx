// IssueExportDialog — 내보내기 대화상자 (WP-2313).
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { type IssueExportSource, projectExportSource } from '@/lib/issueExportSource'
import { parseFilters } from '@/lib/issueFilters'
import { renderWithProviders } from '@/test/renderWithProviders'

import { IssueExportDialog } from './IssueExportDialog'

const api = vi.hoisted(() => ({
  exportIssues: vi.fn(),
  getIssueGroupCounts: vi.fn(),
}))
// 요청 파라미터 조립은 실제 함수를 쓰고 네트워크 호출 둘만 대체한다.
vi.mock('../../../api/issues', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../api/issues')>()), ...api }))
const dl = vi.hoisted(() => ({ downloadBlob: vi.fn() }))
vi.mock('@/lib/download', () => dl)

const filters = parseFilters(new URLSearchParams())

function open(props: { selected?: number[]; source?: IssueExportSource } = {}) {
  const onOpenChange = vi.fn()
  renderWithProviders(
    <IssueExportDialog
      open
      onOpenChange={onOpenChange}
      source={props.source ?? projectExportSource('WP', filters, ['priority', 'due'], props.selected ?? [])}
    />,
  )
  return onOpenChange
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getIssueGroupCounts.mockResolvedValue({ groupBy: 'status', groups: [{ key: 'TODO', count: 3 }, { key: 'DONE', count: 4 }] })
})

describe('IssueExportDialog', () => {
  it('기본값은 지금 조건·보이는 열·엑셀이고 건수를 합계로 보인다', async () => {
    open()
    expect(screen.getByTestId('issue-export-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('issue-export-target-filter')).toBeChecked()
    expect(screen.getByTestId('issue-export-fields-visible')).toBeChecked()
    expect(screen.getByTestId('issue-export-format-xlsx')).toBeChecked()
    expect(await screen.findByText('지금 조건의 이슈 7건')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-export-limit-notice')).not.toBeInTheDocument()
  })

  it('고른 이슈가 없으면 「고른 이슈」가 비활성이다', () => {
    open()
    expect(screen.getByTestId('issue-export-target-selected')).toBeDisabled()
  })

  it('고른 이슈가 있으면 「고른 이슈 2건」이 선택된 채 시작한다', () => {
    open({ selected: [1, 2] })
    expect(screen.getByTestId('issue-export-target-selected')).toBeChecked()
    expect(screen.getByText('고른 이슈 2건')).toBeInTheDocument()
  })

  it('고른 이슈가 500건을 넘으면 「고른 이슈」가 비활성이고 지금 조건으로 시작하며 안내가 보인다', () => {
    open({ selected: Array.from({ length: 501 }, (_, i) => i + 1) })
    expect(screen.getByTestId('issue-export-target-selected')).toBeDisabled()
    expect(screen.getByTestId('issue-export-target-filter')).toBeChecked()
    expect(screen.getByText('고른 이슈 501건')).toBeInTheDocument()
    expect(screen.getByTestId('issue-export-selected-limit-notice')).toHaveTextContent('500건까지')
  })

  it('고른 이슈가 딱 500건이면 「고른 이슈」를 고를 수 있고 안내가 없다', () => {
    open({ selected: Array.from({ length: 500 }, (_, i) => i + 1) })
    expect(screen.getByTestId('issue-export-target-selected')).toBeChecked()
    expect(screen.queryByTestId('issue-export-selected-limit-notice')).not.toBeInTheDocument()
  })

  it('총계가 5,000건을 넘으면 상한 안내가 보인다', async () => {
    api.getIssueGroupCounts.mockResolvedValue({ groupBy: 'status', groups: [{ key: 'TODO', count: 5001 }] })
    open()
    expect(await screen.findByTestId('issue-export-limit-notice')).toHaveTextContent('5,000')
  })

  it('내보내기를 누르면 고른 옵션의 params 로 요청하고 내려받은 뒤 닫는다', async () => {
    const blob = new Blob(['x'])
    api.exportIssues.mockResolvedValue({ blob, filename: 'a.csv', truncated: false })
    const onOpenChange = open({ selected: [3, 7] })
    const user = userEvent.setup()
    await user.click(screen.getByTestId('issue-export-target-selected'))
    await user.click(screen.getByTestId('issue-export-fields-all'))
    await user.click(screen.getByTestId('issue-export-format-csv'))
    await user.click(screen.getByTestId('issue-export-submit'))
    await waitFor(() => expect(api.exportIssues).toHaveBeenCalled())
    const [key, params] = api.exportIssues.mock.calls[0]
    expect(key).toBe('WP')
    expect(params.get('ids')).toBe('3,7')
    expect(params.get('fields')).toBe('all')
    expect(params.get('format')).toBe('csv')
    await waitFor(() => expect(dl.downloadBlob).toHaveBeenCalledWith('a.csv', blob))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('요청 중에는 취소가 비활성이고 ESC 로도 닫히지 않는다', async () => {
    let finish: (v: unknown) => void = () => {}
    api.exportIssues.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const onOpenChange = open()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('issue-export-submit'))
    await waitFor(() => expect(screen.getByRole('button', { name: '취소' })).toBeDisabled())
    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    finish({ blob: new Blob(['x']), filename: 'a.csv', truncated: false })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('서버가 Blob 으로 준 오류 message 를 보이고 대화상자를 닫지 않는다', async () => {
    const data = new Blob([JSON.stringify({ message: '서버 메시지' })], { type: 'application/json' })
    api.exportIssues.mockRejectedValue(new AxiosError('bad', 'ERR_BAD_REQUEST', undefined, undefined, { status: 400, data } as never))
    const onOpenChange = open()
    await userEvent.setup().click(screen.getByTestId('issue-export-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('서버 메시지')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(dl.downloadBlob).not.toHaveBeenCalled()
  })

  it('shows error and keeps dialog open on failure', async () => {
    api.exportIssues.mockRejectedValue(new Error('boom'))
    const onOpenChange = open()
    await userEvent.setup().click(screen.getByTestId('issue-export-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('내보내지 못했습니다')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(dl.downloadBlob).not.toHaveBeenCalled()
  })

  it('count 없는 source 는 건수 없이 「지금 조건의 이슈」로 보이고 상한만 늘 알리며 params·run 으로 내려받는다', async () => {
    const blob = new Blob(['x'])
    const source: IssueExportSource = {
      params: vi.fn(() => new URLSearchParams('a=1')),
      run: vi.fn().mockResolvedValue({ blob, filename: 'm.xlsx', truncated: false }),
    }
    const onOpenChange = open({ source })
    expect(screen.getByText('지금 조건의 이슈')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-export-limit-notice')).not.toBeInTheDocument()
    // 건수를 모르니 넘는지 미리 알 수 없다 — 상한(5,000건)만 늘 알린다(WP-2314 자체 리뷰).
    expect(screen.getByTestId('issue-export-limit-hint')).toHaveTextContent('한 번에 최대 5,000건까지 내보냅니다.')
    await userEvent.setup().click(screen.getByTestId('issue-export-submit'))
    await waitFor(() => expect(dl.downloadBlob).toHaveBeenCalledWith('m.xlsx', blob))
    expect(source.params).toHaveBeenCalledWith({ target: 'filter', fields: 'visible', format: 'xlsx' })
    expect(source.run).toHaveBeenCalledWith(new URLSearchParams('a=1'))
    expect(api.getIssueGroupCounts).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
