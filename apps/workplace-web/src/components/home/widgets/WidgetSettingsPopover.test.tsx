// 위젯 설정 팝오버(role=dialog) 접근 가능한 이름(WP-2067).
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import { renderWithProviders } from '@/test/renderWithProviders'

import { allCatalogWidgets } from './catalogRegistry'
import { WidgetSettingsPopover } from './WidgetSettingsPopover'

describe('WidgetSettingsPopover', () => {
  it('⚙ 를 누르면 「위젯 설정」 이름의 팝오버가 열린다', async () => {
    const user = userEvent.setup()
    // 저장한 뷰 필드가 없는 위젯 — 뷰 목록 조회 없이 팝오버 이름만 본다.
    const catalogDef = allCatalogWidgets().find((w) => !w.fields.some((f) => f.kind === 'savedView'))!
    renderWithProviders(
      <WidgetSettingsPopover catalogDef={catalogDef} cfg={{ id: 'w1', type: catalogDef.type, count: 5, hidden: false }} onApply={vi.fn()}>
        <button type="button">설정 열기</button>
      </WidgetSettingsPopover>,
    )
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(await screen.findByRole('dialog', { name: '위젯 설정' })).toBeInTheDocument()
  })

  // ── 저장한 뷰 필드(WP-2319) ──
  const views = [
    { id: 7, name: 'CLA 높음', query: 'project=CLA', visibility: 'PRIVATE', mine: true, projectId: null, projectKey: null, projectName: null },
    { id: 3, name: '버그', query: 'label=1', visibility: 'PRIVATE', mine: true, projectId: 2, projectKey: 'CS', projectName: '고객 지원' },
  ]
  const viewHandler = http.get('/api/v1/me/saved-views/accessible', () => HttpResponse.json(views))

  function renderIssueList(params: Record<string, unknown>, label: string | null = null, handler = viewHandler) {
    const catalogDef = allCatalogWidgets().find((w) => w.type === 'issue_list')!
    const onApply = vi.fn()
    const view = renderScreen(
      <WidgetSettingsPopover catalogDef={catalogDef} cfg={{ id: 'w1', type: 'issue_list', count: 0, hidden: false, params, label }} onApply={onApply}>
        <button type="button">설정 열기</button>
      </WidgetSettingsPopover>,
      { handlers: [handler] },
    )
    return { onApply, user: view.user }
  }

  it('저장한 뷰 선택지에 없음·모든 이슈 뷰·프로젝트 뷰가 보인다', async () => {
    const { user } = renderIssueList({ assignee: 'me' })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    expect(await screen.findByRole('option', { name: '없음 — 내 이슈' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'CLA 높음 · 모든 이슈' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '버그 · 고객 지원' })).toBeInTheDocument()
  })

  it('뷰를 고르면 담당자·상태·우선순위가 사라지고 적용 때 params 와 빈 라벨이 채워진다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(screen.getByTestId('widget-settings-field-assignee')).toBeInTheDocument()
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: 'CLA 높음 · 모든 이슈' }))
    expect(screen.queryByTestId('widget-settings-field-assignee')).not.toBeInTheDocument()
    expect(screen.queryByTestId('widget-settings-field-status')).not.toBeInTheDocument()
    expect(screen.queryByTestId('widget-settings-field-priority')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledWith({ params: expect.objectContaining({ savedViewId: 7 }), label: 'CLA 높음' })
  })

  it('이미 라벨이 있으면 뷰 이름으로 덮지 않는다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' }, '내 라벨')
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: '버그 · 고객 지원' }))
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledWith({ params: expect.objectContaining({ savedViewId: 3 }), label: '내 라벨' })
  })

  it('긴 뷰 이름은 라벨 상한 40자로 자른다', async () => {
    const long = '가'.repeat(50)
    const longHandler = http.get('/api/v1/me/saved-views/accessible', () => HttpResponse.json([{ ...views[0], name: long }]))
    const { user, onApply } = renderIssueList({ assignee: 'me' }, null, longHandler)
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: /가{10}/ }))
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply.mock.calls[0][0].label).toBe('가'.repeat(40))
  })

  it('없음으로 되돌리면 세 필드가 다시 보이고 params 에 savedViewId 가 없다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me', savedViewId: 7 })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(screen.queryByTestId('widget-settings-field-assignee')).not.toBeInTheDocument()
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: '없음 — 내 이슈' }))
    expect(screen.getByTestId('widget-settings-field-assignee')).toBeInTheDocument()
    expect(screen.getByTestId('widget-settings-field-status')).toBeInTheDocument()
    expect(screen.getByTestId('widget-settings-field-priority')).toBeInTheDocument()
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply.mock.calls[0][0].params).not.toHaveProperty('savedViewId')
  })

  it('자동으로 채워진 뷰 이름 라벨은 다른 뷰로 바꾸면 새 뷰 이름으로, 없음으로 바꾸면 비워진다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me', savedViewId: 7 }, 'CLA 높음')
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: '버그 · 고객 지원' }))
    expect(screen.getByTestId('widget-settings-label')).toHaveValue('버그')
    await user.click(screen.getByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: '없음 — 내 이슈' }))
    expect(screen.getByTestId('widget-settings-label')).toHaveValue('')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply.mock.calls[0][0].label).toBeNull()
  })

  it('직접 쓴 라벨은 뷰를 바꿔도 그대로 둔다', async () => {
    const { user } = renderIssueList({ assignee: 'me', savedViewId: 7 }, '내가 쓴 이름')
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await user.click(await screen.findByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: '버그 · 고객 지원' }))
    expect(screen.getByTestId('widget-settings-label')).toHaveValue('내가 쓴 이름')
    await user.click(screen.getByTestId('widget-settings-field-savedViewId'))
    await user.click(await screen.findByRole('option', { name: '없음 — 내 이슈' }))
    expect(screen.getByTestId('widget-settings-label')).toHaveValue('내가 쓴 이름')
  })

  it('뷰 목록을 받는 동안 고른 뷰 칸이 비지 않고 「불러오는 중…」이 보인다', async () => {
    const slow = http.get('/api/v1/me/saved-views/accessible', () => new Promise<never>(() => {}))
    const { user } = renderIssueList({ assignee: 'me', savedViewId: 7 }, null, slow)
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(await screen.findByTestId('widget-settings-field-savedViewId')).toHaveTextContent('불러오는 중…')
  })

  it('뷰 목록이 오기 전에는 저장한 뷰 칸을 고를 수 없고, 오면 고를 수 있다', async () => {
    // 응답을 우리가 풀 때까지 붙잡는다 — 대기 중 비활성인지, 풀린 뒤 활성인지 본다.
    const { promise: listGate, release } = gate()
    const gated = http.get('/api/v1/me/saved-views/accessible', async () => {
      await listGate
      return HttpResponse.json(views)
    })
    const { user } = renderIssueList({ assignee: 'me' }, null, gated)
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    const trigger = await screen.findByTestId('widget-settings-field-savedViewId')
    expect(trigger).toBeDisabled()
    release()
    await waitFor(() => expect(trigger).toBeEnabled())
  })

  it('뷰 목록을 받지 못하면 칸을 막지 않아 「없음 — 내 이슈」로 되돌릴 수 있다', async () => {
    // 목록 조회가 실패해도 뷰 모드에서 빠져나올 수 있어야 한다(막힌 채 「불러오는 중…」으로 남지 않게).
    const failing = http.get('/api/v1/me/saved-views/accessible', () => HttpResponse.json({}, { status: 500 }))
    const { user } = renderIssueList({ assignee: 'me', savedViewId: 7 }, null, failing)
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    const trigger = await screen.findByTestId('widget-settings-field-savedViewId')
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent('목록을 불러오지 못함')
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: '없음 — 내 이슈' }))
    expect(trigger).toHaveTextContent('없음 — 내 이슈')
  })
})
