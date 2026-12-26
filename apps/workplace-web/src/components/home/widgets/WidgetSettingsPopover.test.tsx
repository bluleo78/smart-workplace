// 위젯 설정 팝오버(role=dialog) 접근 가능한 이름(WP-2067).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import { renderWithProviders } from '@/test/renderWithProviders'

import { allCatalogWidgets } from './catalogRegistry'
import { normalizeAllowedCsv } from './normalizeAllowedCsv'
import { WidgetSettingsPopover } from './WidgetSettingsPopover'

describe('WidgetSettingsPopover', () => {
  // 저장한 뷰 필드가 없는 위젯 — 뷰 목록 조회 없이 팝오버만 본다.
  const plainDef = allCatalogWidgets().find((w) => !w.fields.some((f) => f.kind === 'savedView'))!

  it('⚙ 를 누르면 「위젯 설정」 이름의 팝오버가 열린다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <WidgetSettingsPopover catalogDef={plainDef} cfg={{ id: 'w1', type: plainDef.type, count: 5, hidden: false }} onApply={vi.fn()}>
        <button type="button">설정 열기</button>
      </WidgetSettingsPopover>,
    )
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(await screen.findByRole('dialog', { name: '위젯 설정' })).toBeInTheDocument()
  })

  it('뜨고 사라짐을 짝 맞춰 알린다 — 다른 설정 창으로 바로 옮겨 가면 「들어옴」이 「나감」보다 먼저 온다 (WP-3647)', async () => {
    const user = userEvent.setup()
    const onPresenceChange = vi.fn()
    renderWithProviders(
      <>
        {['w1', 'w2'].map((id) => (
          <WidgetSettingsPopover key={id} catalogDef={plainDef} cfg={{ id, type: plainDef.type, count: 5, hidden: false }} onApply={vi.fn()} onPresenceChange={onPresenceChange}>
            <button type="button">{id} 설정</button>
          </WidgetSettingsPopover>
        ))}
      </>,
    )
    await user.click(screen.getByRole('button', { name: 'w1 설정' }))
    await waitFor(() => expect(onPresenceChange.mock.calls).toEqual([[true]]))
    await user.click(screen.getByRole('button', { name: 'w2 설정' }))
    await waitFor(() => expect(onPresenceChange.mock.calls).toEqual([[true], [true], [false]]))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(onPresenceChange.mock.calls).toEqual([[true], [true], [false], [false]]))
  })

  // ── 저장한 뷰 필드(WP-2319) ──
  const views = [
    { id: 7, name: 'CLA 높음', query: 'project=CLA', visibility: 'PRIVATE', mine: true, projectId: null, projectKey: null, projectName: null },
    { id: 3, name: '버그', query: 'label=1', visibility: 'PRIVATE', mine: true, projectId: 2, projectKey: 'CS', projectName: '고객 지원' },
  ]
  const viewHandler = http.get('/api/v1/me/saved-views/accessible', () => HttpResponse.json(views))

  function renderSettings(type: string, params: Record<string, unknown>, { label = null as string | null, handler = viewHandler, mobile = false } = {}) {
    const catalogDef = allCatalogWidgets().find((w) => w.type === type)!
    const onApply = vi.fn()
    const view = renderScreen(
      <WidgetSettingsPopover catalogDef={catalogDef} cfg={{ id: 'w1', type, count: 0, hidden: false, params, label }} onApply={onApply} mobile={mobile}>
        <button type="button">설정 열기</button>
      </WidgetSettingsPopover>,
      { handlers: [handler] },
    )
    return { onApply, user: view.user }
  }

  function renderIssueList(params: Record<string, unknown>, label: string | null = null, handler = viewHandler, mobile = false) {
    return renderSettings('issue_list', params, { label, handler, mobile })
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

  // ── 상태·우선순위 값 검증(WP-3126) ──
  const STATUS_LIST = 'TODO, IN_PROGRESS, DONE, CANCELED'

  async function openAndType(user: ReturnType<typeof renderIssueList>['user'], field: string, text: string) {
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    const input = await screen.findByTestId(`widget-settings-field-${field}`)
    await user.clear(input)
    await user.type(input, text)
    return input
  }

  it('상태 칸에 없는 값을 쓰면 적용이 막히고 사용 가능한 값이 안내되며 팝오버는 열려 있다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' })
    await openAndType(user, 'status', 'DONEE')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).not.toHaveBeenCalled()
    const alert = await screen.findByTestId('widget-settings-error-status')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent('DONEE')
    expect(alert).toHaveTextContent(STATUS_LIST)
    expect(screen.getByRole('dialog', { name: '위젯 설정' })).toBeInTheDocument()
  })

  it('값을 고쳐 다시 적용하면 정규화(대문자·공백 제거)된 값으로 적용되고 닫힌다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' })
    const input = await openAndType(user, 'status', 'DONEE')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(await screen.findByTestId('widget-settings-error-status')).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'todo, in_progress')
    // 입력을 바꾸면 그 칸의 오류가 사라진다.
    expect(screen.queryByTestId('widget-settings-error-status')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledWith({
      params: expect.objectContaining({ status: 'TODO,IN_PROGRESS' }),
      label: null,
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '위젯 설정' })).not.toBeInTheDocument())
  })

  it('적용이 막히면 첫 잘못된 칸으로 포커스가 간다', async () => {
    const { user } = renderIssueList({ assignee: 'me' })
    const input = await openAndType(user, 'priority', 'URGENT')
    await user.click(screen.getByTestId('widget-settings-apply'))
    await screen.findByTestId('widget-settings-error-priority')
    expect(document.activeElement).toBe(input)
  })

  it('모바일 시트에서도 막히면 시트 안에 오류가 보이고 열려 있으며, 고쳐 적용하면 닫힌다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' }, null, viewHandler, true)
    const input = await openAndType(user, 'status', 'DONEE')
    await user.click(screen.getByTestId('widget-settings-apply'))
    const sheet = screen.getByTestId('widget-settings-sheet')
    expect(await within(sheet).findByTestId('widget-settings-error-status')).toHaveTextContent('DONEE')
    expect(onApply).not.toHaveBeenCalled()
    await user.clear(input)
    await user.type(input, 'done')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledWith({ params: expect.objectContaining({ status: 'DONE' }), label: null })
    await waitFor(() => expect(screen.queryByTestId('widget-settings-sheet')).not.toBeInTheDocument())
  })

  it('TODO,FOO 는 FOO 만 잘못된 값으로 안내하며 막는다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' })
    await openAndType(user, 'status', 'TODO,FOO')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).not.toHaveBeenCalled()
    expect(await screen.findByTestId('widget-settings-error-status')).toHaveTextContent('FOO')
  })

  it('우선순위 칸도 같다 — URGENT 는 막히고 high 는 HIGH', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' })
    const input = await openAndType(user, 'priority', 'URGENT')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).not.toHaveBeenCalled()
    expect(await screen.findByTestId('widget-settings-error-priority')).toHaveTextContent('HIGHEST, HIGH, MID, LOW, LOWEST')
    await user.clear(input)
    await user.type(input, 'high')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledWith({ params: expect.objectContaining({ priority: 'HIGH' }), label: null })
  })

  it('빈 상태 칸은 그대로 통과하고 params 에 빈 키를 새로 만들지 않는다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me' })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await screen.findByTestId('widget-settings-field-status')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledTimes(1)
    // 바꾼 것 없이 적용해도 params 가 달라지면 되돌리기 단계가 남는다(WP-1762) — 원래 params 그대로여야 한다.
    expect(onApply).toHaveBeenCalledWith({ params: { assignee: 'me' }, label: null })
  })

  it('저장한 뷰를 고른 상태에서는 숨은 칸의 잘못된 값이 적용을 막지 않는다', async () => {
    const { user, onApply } = renderIssueList({ assignee: 'me', savedViewId: 7, status: 'DONEE' })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await screen.findByTestId('widget-settings-field-savedViewId')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply).toHaveBeenCalledTimes(1)
  })

  // ── 빈 값 선택지(WP-3727) ──
  // 활동 피드의 「전체」는 값이 빈 문자열이라, 그대로 Radix Select 에 넘기면 설정 창이 열리지 않는다.
  it.each([['팝오버', false], ['모바일 시트', true]])('활동 피드 설정이 %s로 열리고 「AI만」을 고르면 조건에 담긴다', async (_name, mobile) => {
    const { user, onApply } = renderSettings('activity', {}, { mobile })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    const field = await screen.findByTestId('widget-settings-field-actorKind')
    expect(field).toHaveTextContent('전체')
    await user.click(field)
    await user.click(await screen.findByRole('option', { name: 'AI만' }))
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply.mock.calls[0][0].params).toEqual({ actorKind: 'AGENT' })
  })

  it('「전체」로 되돌리면 조건에서 작성자가 빠진다', async () => {
    const { user, onApply } = renderSettings('activity', { actorKind: 'AGENT' })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    const field = await screen.findByTestId('widget-settings-field-actorKind')
    expect(field).toHaveTextContent('AI만')
    await user.click(field)
    await user.click(await screen.findByRole('option', { name: '전체' }))
    expect(field).toHaveTextContent('전체')
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply.mock.calls[0][0].params).toEqual({})
  })

  it.each([['없는', {}], ['빈 문자열인', { actorKind: '' }]])('저장된 값이 %s 작성자는 「전체」로 보이고, 바꾼 것 없이 적용하면 조건이 그대로다', async (_name, params) => {
    const { user, onApply } = renderSettings('activity', params)
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(await screen.findByTestId('widget-settings-field-actorKind')).toHaveTextContent('전체')
    // 저장된 값이 그대로 나가야 되돌리기 단계가 남지 않는다(WP-1762).
    await user.click(screen.getByTestId('widget-settings-apply'))
    expect(onApply.mock.calls[0][0].params).toEqual(params)
  })

  it('저장한 뷰가 빈 문자열로 저장돼 있어도 설정이 열리고 「없음」으로 보인다', async () => {
    const { user } = renderIssueList({ assignee: 'me', savedViewId: '' })
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    await waitFor(() => expect(screen.getByTestId('widget-settings-field-savedViewId')).toHaveTextContent('없음 — 내 이슈'))
  })

  // 닫힌 목록의 항목도 함께 그려지므로, 빈 값을 그대로 넘기는 선택 칸이 하나라도 있으면 여기서 걸린다.
  it.each(allCatalogWidgets().map((w) => [w.type, w] as const))('%s 설정 창이 오류 없이 열린다', async (type, def) => {
    const { user } = renderSettings(type, def.defaultParams)
    await user.click(screen.getByRole('button', { name: '설정 열기' }))
    expect(await screen.findByRole('dialog', { name: '위젯 설정' })).toBeInTheDocument()
  })

  it('빈 값 선택지는 기본값이 없는 칸에만 둔다 — 지운 키는 다시 열 때 기본값으로 채워져 「전체」가 남지 않는다', () => {
    const wrong = allCatalogWidgets().flatMap((w) =>
      w.fields.filter((f) => f.kind === 'select' && f.options.some((o) => o.value === '') && f.key in w.defaultParams).map((f) => `${w.type}.${f.key}`),
    )
    expect(wrong).toEqual([])
  })

  it('normalizeAllowedCsv — 정규화·중복 제거·빈 값 통과·잘못된 값 수집', () => {
    const allowed = ['TODO', 'DONE']
    expect(normalizeAllowedCsv(' todo , done,TODO', allowed)).toEqual({ ok: true, value: 'TODO,DONE' })
    expect(normalizeAllowedCsv('  ', allowed)).toEqual({ ok: true, value: '' })
    expect(normalizeAllowedCsv('todo,foo,bar', allowed)).toEqual({ ok: false, bad: ['FOO', 'BAR'] })
  })
})
