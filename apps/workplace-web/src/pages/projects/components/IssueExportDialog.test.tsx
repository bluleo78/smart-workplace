// IssueExportDialog — 내보내기 대화상자 (WP-2313).
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { type IssueExportSource, projectExportSource } from '@/lib/issueExportSource'
import { parseFilters } from '@/lib/issueFilters'
import { renderWithProviders } from '@/test/renderWithProviders'

import { IssueExportDialog } from './IssueExportDialog'

const api = vi.hoisted(() => ({
  exportIssues: vi.fn(),
  saveIssueExportToDrive: vi.fn(),
  getIssueGroupCounts: vi.fn(),
}))
// 요청 파라미터 조립은 실제 함수를 쓰고 네트워크 호출 둘만 대체한다.
vi.mock('../../../api/issues', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../api/issues')>()), ...api }))
const dl = vi.hoisted(() => ({ downloadBlob: vi.fn() }))
vi.mock('@/lib/download', () => dl)

// 「열기」 토스트 단추의 이동을 보려고 useNavigate 만 가로챈다(나머지 라우터는 실제).
const nav = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => nav.navigate,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))

const saved = {
  driveFileId: 9, spaceId: 2, folderId: 5, name: 'WP-이슈.xlsx', url: '/x',
  path: '/drive/spaces/2?folderId=5&preview=9', count: 3, truncated: false,
}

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
      save: vi.fn(),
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

  describe('드라이브에 저장', () => {
    it('기본은 꺼짐 — 지금처럼 내려받는다', async () => {
      api.exportIssues.mockResolvedValue({ blob: new Blob(['x']), filename: 'a.xlsx', truncated: false })
      open()
      expect(screen.getByTestId('issue-export-save-drive')).not.toBeChecked()
      expect(screen.getByTestId('issue-export-submit')).toHaveTextContent('내보내기')
      await userEvent.setup().click(screen.getByTestId('issue-export-submit'))
      await waitFor(() => expect(api.exportIssues).toHaveBeenCalled())
      expect(api.saveIssueExportToDrive).not.toHaveBeenCalled()
    })

    it('켜면 save 를 부르고 내려받지 않으며 토스트의 열기가 path 로 이동한다', async () => {
      api.saveIssueExportToDrive.mockResolvedValue(saved)
      const onOpenChange = open({ selected: [3, 7] })
      const user = userEvent.setup()
      await user.click(screen.getByTestId('issue-export-save-drive'))
      await user.click(screen.getByTestId('issue-export-submit'))
      await waitFor(() => expect(api.saveIssueExportToDrive).toHaveBeenCalledTimes(1))
      const [key, params] = api.saveIssueExportToDrive.mock.calls[0]
      expect(key).toBe('WP')
      expect(params.get('ids')).toBe('3,7')
      expect(api.exportIssues).not.toHaveBeenCalled()
      expect(dl.downloadBlob).not.toHaveBeenCalled()
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
      const [msg, opts] = vi.mocked(toast.success).mock.calls[0] as [string, { description: string; action: { label: string; onClick: () => void } }]
      expect(msg).toBe('내 드라이브 「내보낸 파일」에 저장했습니다')
      expect(opts.description).toBe('WP-이슈.xlsx')
      expect(opts.action.label).toBe('열기')
      opts.action.onClick()
      expect(nav.navigate).toHaveBeenCalledWith(saved.path)
    })

    it('잘린 저장이면 info 토스트로 알린다', async () => {
      api.saveIssueExportToDrive.mockResolvedValue({ ...saved, truncated: true })
      open()
      const user = userEvent.setup()
      await user.click(screen.getByTestId('issue-export-save-drive'))
      await user.click(screen.getByTestId('issue-export-submit'))
      await waitFor(() => expect(toast.info).toHaveBeenCalled())
      expect(vi.mocked(toast.info).mock.calls[0][0]).toContain('앞 5,000건만')
    })

    it('저장 중에는 취소 단추가 비활성이다', async () => {
      api.saveIssueExportToDrive.mockReturnValue(new Promise(() => {}))
      open()
      const user = userEvent.setup()
      await user.click(screen.getByTestId('issue-export-save-drive'))
      // 켜면 내려받기가 없으니 단추 이름이 「저장」이 된다.
      expect(screen.getByTestId('issue-export-submit')).toHaveTextContent('저장')
      await user.click(screen.getByTestId('issue-export-submit'))
      await waitFor(() => expect(screen.getByRole('button', { name: '취소' })).toBeDisabled())
      // 요청 중에는 저장 방식도 바꿀 수 없다.
      expect(screen.getByTestId('issue-export-save-drive')).toBeDisabled()
    })

    it('저장 실패는 대화상자에 오류로 보이고 닫히지 않는다', async () => {
      api.saveIssueExportToDrive.mockRejectedValue(new Error('boom'))
      const onOpenChange = open()
      const user = userEvent.setup()
      await user.click(screen.getByTestId('issue-export-save-drive'))
      await user.click(screen.getByTestId('issue-export-submit'))
      expect(await screen.findByRole('alert')).toBeInTheDocument()
      expect(onOpenChange).not.toHaveBeenCalledWith(false)
    })
  })
})
