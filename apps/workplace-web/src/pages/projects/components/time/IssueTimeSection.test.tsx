// 이슈 상세 「시간」 절·작업 기록 창 화면 테스트(WP-2306).
// 세 칸 표시·진행 막대·기록 추가/고치기/지우기 payload·권한별 단추·지운 뒤 상세 재조회는 브라우저 없이 판정되므로
// 실제 훅 + MSW 로 지킨다(renderScreen). 상세는 실제 페이지처럼 useIssue 로 읽어 절에 넘긴다 — 변경 뒤 무효화가 화면에 닿는지 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { describe, expect, onTestFinished, test, vi } from 'vitest'

import { useIssue } from '@/hooks/queries/useIssue'
import { kstDateKey } from '@/lib/formatters'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { IssueDetailResponse, IssueResponse } from '@/types/issue'
import type { IssueWorklog } from '@/types/issueWorklog'

import { createIssue, createIssueDetail } from '../../../../../e2e/factories/issue.factory'
import { IssueTimeSection } from './IssueTimeSection'

const KEY = 'WP'
const NUMBER = 7
const BASE = `/api/v1/projects/${KEY}/issues/${NUMBER}`
const TIME_FORMAT_ERROR = '시간을 1h 30m · 1.5h · 90m · 1:30 꼴로 넣어 주세요'

/** 작업 기록 한 건 — 기본은 내가 남긴(고치기·지우기 가능) 기록. */
function worklog(overrides: Partial<IssueWorklog> = {}): IssueWorklog {
  return {
    id: 1,
    author: { username: 'kim', name: '김개발' },
    workDate: '2026-12-02',
    minutes: 120,
    note: '재현',
    createdAt: '2026-12-02T09:00:00Z',
    canEdit: true,
    canDelete: true,
    ...overrides,
  }
}

type Time = Pick<IssueResponse, 'estimateMinutes' | 'spentMinutes' | 'remainingMinutes'>

/**
 * 상세·기록 API — 상세와 기록 목록은 요청마다 지금 값(state)을 읽는다. 쓰기 본문을 쌓고, 상세 조회 횟수를 센다.
 * 쓰기 핸들러는 state 를 바꾸지 않는다 — 테스트가 재조회 뒤 값을 직접 정한다.
 */
function timeApi(initial: { time: Time; logs?: IssueWorklog[]; canLog?: boolean; timeRollup?: IssueDetailResponse['timeRollup'] }) {
  const state = { time: initial.time, logs: initial.logs ?? [], canLog: initial.canLog ?? true }
  const calls = { detail: 0, posts: [] as unknown[], patches: [] as unknown[], deletes: [] as number[], issuePatches: [] as unknown[] }
  const detail = (): IssueDetailResponse =>
    createIssueDetail({
      summary: createIssue({ projectKey: KEY, number: NUMBER, ...state.time }),
      viewerCanLogTime: state.canLog,
      ...(initial.timeRollup !== undefined && { timeRollup: initial.timeRollup }),
      viewerCanEditWorkflow: true,
    })
  const handlers = [
    http.get(BASE, () => {
      calls.detail += 1
      return HttpResponse.json(detail())
    }),
    http.patch(BASE, async ({ request }) => {
      calls.issuePatches.push(await request.json())
      return HttpResponse.json(detail())
    }),
    http.get(`${BASE}/worklogs`, () => HttpResponse.json(state.logs)),
    http.post(`${BASE}/worklogs`, async ({ request }) => {
      const body = await request.json()
      calls.posts.push(body)
      return HttpResponse.json(worklog({ id: 99 }), { status: 201 })
    }),
    http.patch(`${BASE}/worklogs/:id`, async ({ request }) => {
      calls.patches.push(await request.json())
      return HttpResponse.json(worklog())
    }),
    http.delete(`${BASE}/worklogs/:id`, ({ params }) => {
      calls.deletes.push(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  return { state, calls, handlers }
}

/** 실제 상세 화면처럼 상세 조회 결과를 절에 넘긴다 — 권한은 상세 플래그에서 읽는다. */
function Host({ canEdit = true, inline = true }: { canEdit?: boolean; inline?: boolean }) {
  const { data } = useIssue(KEY, NUMBER)
  if (!data) return null
  return (
    <IssueTimeSection
      issue={data}
      projectKey={KEY}
      number={NUMBER}
      canEdit={canEdit}
      canLog={data.viewerCanLogTime ?? false}
      inline={inline}
    />
  )
}

function renderTime(api: ReturnType<typeof timeApi>, props: { canEdit?: boolean; inline?: boolean } = {}) {
  return renderScreen(<Host {...props} />, { handlers: api.handlers })
}

/** 세 칸 중 하나의 값 — 칸은 data-testid 로 집는다. */
const cell = (name: 'estimate' | 'spent' | 'remaining') => screen.getByTestId(`issue-time-${name}`)

describe('이슈 상세 「시간」 절 (WP-2306)', () => {
  test('하위가 있으면 「하위 포함」 합계 줄을 보인다', async () => {
    const api = timeApi({
      time: { estimateMinutes: 60, spentMinutes: 30, remainingMinutes: 30 },
      timeRollup: { estimateMinutes: 360, spentMinutes: 240, remainingMinutes: 180, childCount: 2 },
    })
    renderTime(api)
    expect(await screen.findByTestId('issue-time-rollup')).toHaveTextContent('하위 포함 예상 6시간 · 쓴 4시간 · 남은 3시간')
  })

  test('시간 제목이 칸(group)의 이름이 된다', async () => {
    renderTime(timeApi({ time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null } }))
    const group = await screen.findByRole('group', { name: '시간' })
    expect(group).toHaveAttribute('data-testid', 'issue-time-section')
  })

  test('합계 예상이 없으면 「예상 없음」·「남은 없음」으로 보인다', async () => {
    const api = timeApi({
      time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null },
      timeRollup: { estimateMinutes: null, spentMinutes: 240, remainingMinutes: null, childCount: 1 },
    })
    renderTime(api)
    expect(await screen.findByTestId('issue-time-rollup')).toHaveTextContent('하위 포함 예상 없음 · 쓴 4시간 · 남은 없음')
  })

  // WP-2835 리뷰 후속 — 합계 예상 0 도 위 예상 칸처럼 「없음」(「0분」이 아니다).
  test('합계 예상이 0 이면 「예상 없음」으로 보인다', async () => {
    const api = timeApi({
      time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null },
      timeRollup: { estimateMinutes: 0, spentMinutes: 240, remainingMinutes: null, childCount: 1 },
    })
    renderTime(api)
    const row = await screen.findByTestId('issue-time-rollup')
    expect(row).toHaveTextContent('하위 포함 예상 없음 · 쓴 4시간 · 남은 없음')
    expect(row).not.toHaveTextContent('0분')
  })

  test('timeRollup 이 없거나 null 이면 줄이 없다', async () => {
    const api = timeApi({ time: { estimateMinutes: 60, spentMinutes: 0, remainingMinutes: 60 }, timeRollup: null })
    renderTime(api)
    await screen.findByTestId('issue-time-estimate')
    expect(screen.queryByTestId('issue-time-rollup')).not.toBeInTheDocument()
  })

  test('예상·쓴·남은 값과 진행 막대(쓴 ÷ 예상)를 보인다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 330, remainingMinutes: 150 } })
    renderTime(api)

    const bar = await screen.findByRole('progressbar', { name: '쓴 시간 진행률' })
    expect(cell('estimate')).toHaveTextContent('8시간')
    expect(cell('spent')).toHaveTextContent('5시간 30분')
    expect(cell('remaining')).toHaveTextContent('2시간 30분')
    expect(bar).toHaveAttribute('aria-valuenow', '68')
    expect(screen.getByTestId('issue-time-percent')).toHaveTextContent('68%')
  })

  test('예상을 조금 넘기면(1004/1000) 101% 경고색이다', async () => {
    const api = timeApi({ time: { estimateMinutes: 1000, spentMinutes: 1004, remainingMinutes: 0 } })
    renderTime(api)

    const bar = await screen.findByRole('progressbar', { name: '쓴 시간 진행률' })
    expect(bar).toHaveAttribute('aria-valuenow', '100')
    expect(bar).toHaveAttribute('aria-valuemax', '100')
    expect(bar).toHaveAttribute('aria-valuetext', '101%')
    const fill = within(bar).getByTestId('issue-time-bar-fill')
    expect(fill).toHaveStyle({ width: '100%' })
    expect(fill).toHaveClass('bg-warning')
    const label = screen.getByTestId('issue-time-percent')
    expect(label).toHaveTextContent('101%')
    expect(label).toHaveClass('text-warning')
  })

  test('예상에 조금 못 미치면(996/1000) 99% 기본색이다', async () => {
    const api = timeApi({ time: { estimateMinutes: 1000, spentMinutes: 996, remainingMinutes: 4 } })
    renderTime(api)

    const bar = await screen.findByRole('progressbar', { name: '쓴 시간 진행률' })
    expect(screen.getByTestId('issue-time-percent')).toHaveTextContent('99%')
    expect(within(bar).getByTestId('issue-time-bar-fill')).toHaveClass('bg-primary')
  })

  test('예상에 딱 맞으면(1000/1000) 100% 기본색이다', async () => {
    const api = timeApi({ time: { estimateMinutes: 1000, spentMinutes: 1000, remainingMinutes: 0 } })
    renderTime(api)

    const bar = await screen.findByRole('progressbar', { name: '쓴 시간 진행률' })
    expect(screen.getByTestId('issue-time-percent')).toHaveTextContent('100%')
    expect(within(bar).getByTestId('issue-time-bar-fill')).toHaveClass('bg-primary')
  })

  test('쓴 시간이 예상을 넘으면 막대는 가득 차 경고색이고 라벨은 실제 % 그대로다', async () => {
    const api = timeApi({ time: { estimateMinutes: 120, spentMinutes: 150, remainingMinutes: 0 } })
    renderTime(api)

    const bar = await screen.findByRole('progressbar', { name: '쓴 시간 진행률' })
    expect(bar).toHaveAttribute('aria-valuenow', '100')
    expect(bar).toHaveAttribute('aria-valuetext', '125%')
    const fill = within(bar).getByTestId('issue-time-bar-fill')
    expect(fill).toHaveStyle({ width: '100%' })
    expect(fill).toHaveClass('bg-warning')
    expect(screen.getByTestId('issue-time-percent')).toHaveTextContent('125%')
    expect(cell('remaining')).toHaveTextContent('0분')
  })

  test('예상이 없으면 막대가 없고 남은 칸은 「없음」이다', async () => {
    const api = timeApi({ time: { estimateMinutes: null, spentMinutes: 90, remainingMinutes: null } })
    renderTime(api)

    expect(await screen.findByTestId('issue-time-spent')).toHaveTextContent('1시간 30분')
    expect(cell('estimate')).toHaveTextContent('없음')
    expect(cell('remaining')).toHaveTextContent('없음')
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  test('예상 칸을 비우고 저장하면 clearEstimate 를 보내고, 다시 읽은 상세엔 막대가 없다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 60, remainingMinutes: 420 } })
    const { user } = renderTime(api)
    await screen.findByRole('progressbar')

    await user.click(screen.getByRole('button', { name: /예상 시간 고치기/ }))
    const input = screen.getByRole('textbox', { name: '예상 시간' })
    expect(input).toHaveValue('8h')
    api.state.time = { estimateMinutes: null, spentMinutes: 60, remainingMinutes: null }
    await user.clear(input)
    await user.keyboard('{Enter}')

    await waitFor(() => expect(api.calls.issuePatches).toEqual([expect.objectContaining({ clearEstimate: true })]))
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument())
    expect(cell('remaining')).toHaveTextContent('없음')
  })

  test('예상 칸에 읽을 수 없는 시간을 넣으면 오류를 보이고 저장하지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null } })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    await user.type(screen.getByRole('textbox', { name: '예상 시간' }), 'abc{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(TIME_FORMAT_ERROR)
    expect(api.calls.issuePatches).toEqual([])
  })

  test('예상 칸은 고칠 권한이 없으면 누를 수 없다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    renderTime(api, { canEdit: false })
    expect(await screen.findByTestId('issue-time-estimate')).toHaveTextContent('8시간')
    expect(screen.queryByRole('button', { name: /예상 시간 고치기/ })).not.toBeInTheDocument()
  })

  test('「+ 기록」으로 시간·메모를 남기면 오늘 날짜로 보내고, 사람이 안 고친 남은 시간은 보내지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = renderTime(api)

    await user.click(await screen.findByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    expect(within(dialog).getByLabelText('날짜')).toHaveValue(kstDateKey(new Date()))
    const duration = within(dialog).getByLabelText('쓴 시간')
    expect(duration).toHaveAttribute('placeholder', '예: 1h 30m')
    // 시간을 넣기 전 남은 칸 = 지금 보이는 남은 값, 넣으면 그만큼 줄어든다.
    expect(within(dialog).getByLabelText('남은 시간')).toHaveValue('8h')
    await user.type(duration, '3h')
    expect(within(dialog).getByLabelText('남은 시간')).toHaveValue('5h')
    await user.type(within(dialog).getByLabelText('메모'), '원인 찾기')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))

    await waitFor(() =>
      expect(api.calls.posts).toEqual([
        { workDate: kstDateKey(new Date()), minutes: 180, note: '원인 찾기' },
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '작업 기록' })).not.toBeInTheDocument())
  })

  test('남은 칸을 사람이 고치면 시간을 바꿔도 따라가지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = renderTime(api)

    await user.click(await screen.findByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    const remaining = within(dialog).getByLabelText('남은 시간')
    await user.clear(remaining)
    await user.type(remaining, '1h')
    await user.type(within(dialog).getByLabelText('쓴 시간'), '2h')
    expect(remaining).toHaveValue('1h')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.calls.posts).toEqual([expect.objectContaining({ minutes: 120, remainingMinutes: 60 })]))
  })

  test('저장된 남은 값이 없을 때 기록을 지우면 남은이 예상 − 쓴 으로 보인다', async () => {
    const logs = [worklog({ id: 5, minutes: 180 })]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 180, remainingMinutes: 300 }, logs })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    // 지운 뒤 서버 응답 — 저장된 남은 값이 없으니 계산값(예상 − 쓴 = 8h)이다. 화면은 그 값을 그대로 그린다.
    api.state.time = { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 }
    api.state.logs = []
    await user.click(within(list).getByRole('button', { name: /지우기/ }))
    await user.click(await screen.findByRole('button', { name: '지우기' }))
    await waitFor(() => expect(cell('remaining')).toHaveTextContent('8시간'))
    expect(api.calls.posts).toEqual([])
  })

  test('남은 칸을 사람이 고치면 그 값을 보낸다(기록 창)', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: null } })
    const { user } = renderTime(api)

    await user.click(await screen.findByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    await user.type(within(dialog).getByLabelText('쓴 시간'), '3h')
    const remaining = within(dialog).getByLabelText('남은 시간')
    await user.clear(remaining)
    await user.type(remaining, '4h')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.calls.posts).toEqual([expect.objectContaining({ minutes: 180, remainingMinutes: 240 })]))
  })

  test('예상·남은 칸은 9999시간을 넘으면 칸 아래 오류를 보이고 저장하지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    const estimate = screen.getByRole('textbox', { name: '예상 시간' })
    await user.clear(estimate)
    await user.type(estimate, '10000h{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('9999시간 이하로 넣어 주세요')
    expect(api.calls.issuePatches).toEqual([])
    await user.keyboard('{Escape}')

    await user.click(screen.getByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    await user.type(within(dialog).getByLabelText('쓴 시간'), '1h')
    const remaining = within(dialog).getByLabelText('남은 시간')
    await user.clear(remaining)
    await user.type(remaining, '10000h')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('9999시간 이하로 넣어 주세요')
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled()
  })

  test('예상 칸에서 Escape 로 닫으면 blur 가 와도 저장하지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    await user.clear(screen.getByRole('textbox', { name: '예상 시간' }))
    await user.type(screen.getByRole('textbox', { name: '예상 시간' }), '2h')
    await user.keyboard('{Escape}')
    await user.tab()
    expect(screen.queryByRole('textbox', { name: '예상 시간' })).not.toBeInTheDocument()
    expect(api.calls.issuePatches).toEqual([])
  })

  test('예상 칸에서 Enter 로 저장하면 PATCH 는 한 번만 나간다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    await user.clear(screen.getByRole('textbox', { name: '예상 시간' }))
    await user.type(screen.getByRole('textbox', { name: '예상 시간' }), '2h{Enter}')
    await user.tab()
    await waitFor(() => expect(api.calls.issuePatches).toHaveLength(1))
    expect(api.calls.issuePatches).toEqual([expect.objectContaining({ estimateMinutes: 120 })])
  })

  test('예상 칸에 읽을 수 없는 값을 넣고 칸 밖으로 나가도 버리지 않고 오류를 보인다', async () => {
    const api = timeApi({ time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null } })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    await user.type(screen.getByRole('textbox', { name: '예상 시간' }), 'abc')
    await user.tab()
    expect(await screen.findByRole('alert')).toHaveTextContent(TIME_FORMAT_ERROR)
    expect(screen.getByRole('textbox', { name: '예상 시간' })).toHaveValue('abc')
    expect(api.calls.issuePatches).toEqual([])
  })

  test('예상·남은이 모두 없으면 남은 칸이 비어 remainingMinutes 를 보내지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null } })
    const { user } = renderTime(api)

    await user.click(await screen.findByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    await user.type(within(dialog).getByLabelText('쓴 시간'), '90m')
    expect(within(dialog).getByLabelText('남은 시간')).toHaveValue('')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.calls.posts).toEqual([{ workDate: kstDateKey(new Date()), minutes: 90 }]))
  })

  test('메모가 2000자를 넘으면 칸 아래 오류를 보이고 저장하지 않는다(2000자는 저장된다)', async () => {
    const api = timeApi({ time: { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null } })
    const { user } = renderTime(api)

    await user.click(await screen.findByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    await user.type(within(dialog).getByLabelText('쓴 시간'), '1h')
    const note = within(dialog).getByLabelText('메모')
    fireEvent.change(note, { target: { value: 'a'.repeat(2001) } })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('메모는 2000자까지 쓸 수 있어요')
    expect(note).toHaveAttribute('aria-invalid', 'true')
    const save = within(dialog).getByRole('button', { name: '저장' })
    expect(save).toBeDisabled()

    fireEvent.change(note, { target: { value: 'a'.repeat(2000) } })
    expect(within(dialog).queryByRole('alert')).toBeNull()
    await user.click(save)
    await waitFor(() =>
      expect(api.calls.posts).toEqual([{ workDate: kstDateKey(new Date()), minutes: 60, note: 'a'.repeat(2000) }]),
    )
  })

  test('읽을 수 없는 시간이면 칸 아래 오류를 보이고 저장 단추를 막는다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = renderTime(api)

    await user.click(await screen.findByTestId('issue-time-log'))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    await user.type(within(dialog).getByLabelText('쓴 시간'), 'abc')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(TIME_FORMAT_ERROR)
    const save = within(dialog).getByRole('button', { name: '저장' })
    expect(save).toBeDisabled()
    // 단추를 막아도 폼 제출(Enter)로 들어오는 길도 막는다.
    fireEvent.submit(save.closest('form')!)
    expect(api.calls.posts).toEqual([])
  })

  test('기록 권한이 없으면 「+ 기록」이 없다', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 }, canLog: false })
    renderTime(api)
    await screen.findByTestId('issue-time-estimate')
    expect(screen.queryByTestId('issue-time-log')).not.toBeInTheDocument()
  })

  test('최근 기록 두 줄을 보이고, 셋 이상이면 「전체 보기」로 모두 본다', async () => {
    const logs = [
      worklog({ id: 3, minutes: 30, note: '셋째 메모', workDate: '2026-12-03' }),
      worklog({ id: 2, minutes: 90, note: '둘째 메모', author: { username: 'lee', name: '이검토' } }),
      worklog({ id: 1, minutes: 60, note: '첫째 메모', workDate: '2026-12-01' }),
    ]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 180, remainingMinutes: 300 }, logs })
    const { user } = renderTime(api)

    const recent = await screen.findAllByTestId(/^issue-time-recent-/)
    expect(recent).toHaveLength(2)
    expect(recent[0]).toHaveTextContent('김개발')
    expect(recent[0]).toHaveTextContent('30분')
    expect(recent[0]).toHaveTextContent('셋째 메모')
    expect(recent[1]).toHaveTextContent('이검토')
    expect(recent[1]).toHaveTextContent('1시간 30분')

    await user.click(screen.getByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    expect(within(list).getAllByTestId(/^worklog-row-/)).toHaveLength(3)
    expect(within(list).getByText('첫째 메모')).toBeInTheDocument()
  })

  test('고칠 수 없는·지울 수 없는 기록에는 「고치기」「지우기」가 없다', async () => {
    const logs = [
      worklog({ id: 2, canEdit: false, canDelete: false, author: { username: 'lee', name: '이검토' } }),
      worklog({ id: 1, canEdit: false, canDelete: true }),
    ]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 240, remainingMinutes: 240 }, logs })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    const other = within(list).getByTestId('worklog-row-2')
    expect(within(other).queryByRole('button', { name: /고치기/ })).not.toBeInTheDocument()
    expect(within(other).queryByRole('button', { name: /지우기/ })).not.toBeInTheDocument()
    const mineByAdmin = within(list).getByTestId('worklog-row-1')
    expect(within(mineByAdmin).queryByRole('button', { name: /고치기/ })).not.toBeInTheDocument()
    expect(within(mineByAdmin).getByRole('button', { name: /지우기/ })).toBeInTheDocument()
  })

  test('고치기 창에서 남은 시간을 넣으면 PATCH 에 remainingMinutes 를 싣는다', async () => {
    const logs = [worklog({ id: 5, minutes: 120, note: '재현' })]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 120, remainingMinutes: 360 }, logs })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    await user.click(within(list).getByRole('button', { name: /고치기/ }))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록 고치기' })
    expect(within(dialog).getByLabelText('날짜')).toHaveValue('2026-12-02')
    expect(within(dialog).getByLabelText('쓴 시간')).toHaveValue('2h')
    expect(within(dialog).getByLabelText('메모')).toHaveValue('재현')
    await user.type(within(dialog).getByLabelText('남은 시간'), '3h')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))

    // 바뀌지 않은 날짜·시간·메모는 보내지 않는다.
    await waitFor(() => expect(api.calls.patches).toEqual([{ remainingMinutes: 180 }]))
  })

  test('고치기 창에서 메모를 비우면 clearNote 를 보낸다', async () => {
    const logs = [worklog({ id: 5, minutes: 120, note: '재현' })]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 120, remainingMinutes: 360 }, logs })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    await user.click(within(await screen.findByRole('dialog', { name: '작업 기록 전체' })).getByRole('button', { name: /고치기/ }))
    const dialog = await screen.findByRole('dialog', { name: '작업 기록 고치기' })
    const duration = within(dialog).getByLabelText('쓴 시간')
    await user.clear(duration)
    await user.type(duration, '1:30')
    await user.clear(within(dialog).getByLabelText('메모'))
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.calls.patches).toEqual([{ minutes: 90, clearNote: true }]))
  })

  test('기록을 지우면 상세를 다시 읽어 쓴·남은·최근 기록이 바로 바뀐다', async () => {
    const logs = [worklog({ id: 5, minutes: 120, note: '지울 기록' })]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 120, remainingMinutes: 360 }, logs })
    const { user } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    const detailCalls = api.calls.detail
    // 지운 뒤 서버 상태 — 재조회가 이 값을 가져와야 화면이 바뀐다.
    api.state.time = { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 }
    api.state.logs = []
    await user.click(within(list).getByRole('button', { name: /지우기/ }))
    await user.click(await screen.findByRole('button', { name: '지우기' }))

    await waitFor(() => expect(api.calls.deletes).toEqual([5]))
    await waitFor(() => expect(api.calls.detail).toBeGreaterThan(detailCalls))
    await waitFor(() => expect(cell('spent')).toHaveTextContent('없음'))
    expect(cell('remaining')).toHaveTextContent('8시간')
    expect(screen.queryByTestId(/^issue-time-recent-/)).not.toBeInTheDocument()
  })
})

// WP-3455 리뷰 후속: 지우기 응답 전에 다른 이슈로 옮겨 화면이 내려가도 실패 안내가 나온다.
describe('작업 기록 지우기 — 화면이 내려간 뒤의 실패', () => {
  test('응답 전에 내려가도 실패를 알린다', async () => {
    const onError = vi.spyOn(toast, 'error')
    onTestFinished(() => onError.mockRestore())
    const { promise, release: fail } = gate()
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 120, remainingMinutes: 360 }, logs: [worklog({ id: 5 })] })
    let requested = false
    api.handlers.unshift(
      http.delete(`${BASE}/worklogs/:id`, async () => {
        requested = true
        await promise
        return new HttpResponse(null, { status: 500 })
      }),
    )
    const { user, unmount } = renderTime(api)

    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    await user.click(within(list).getByRole('button', { name: /지우기/ }))
    await user.click(await screen.findByRole('button', { name: '지우기' }))
    await waitFor(() => expect(requested).toBe(true))
    unmount()
    fail()

    await waitFor(() => expect(onError).toHaveBeenCalled())
  })
})

// WP-2835 — 레일: 다른 필드와 같은 칸 하나에 요약, 칸을 누르면 세부가 팝오버로 열린다(모바일 시트는 inline 으로 위에서 이미 지킨다).
describe('이슈 상세 「시간」 칸 — 레일 요약 + 팝오버 (WP-2835)', () => {
  const rail = (api: ReturnType<typeof timeApi>, props: { canEdit?: boolean } = {}) => renderTime(api, { ...props, inline: false })

  test.each([
    ['예상이 있으면 「쓴 / 예상 예상」', { estimateMinutes: 240, spentMinutes: 90, remainingMinutes: 150 }, '1h 30m / 4h 예상'],
    ['예상이 있고 쓴 값이 없으면 「0m / 예상 예상」', { estimateMinutes: 240, spentMinutes: 0, remainingMinutes: 240 }, '0m / 4h 예상'],
    ['예상이 없으면 쓴 값만', { estimateMinutes: null, spentMinutes: 90, remainingMinutes: null }, '1h 30m'],
    ['둘 다 없으면 흐린 「없음」', { estimateMinutes: null, spentMinutes: 0, remainingMinutes: null }, '없음'],
  ])('요약: %s', async (_name, time, expected) => {
    rail(timeApi({ time }))
    const summary = await screen.findByTestId('issue-time-summary')
    expect(summary).toHaveTextContent(new RegExp(`^${expected}$`))
    if (expected === '없음') expect(within(summary).getByText('없음')).toHaveClass('text-muted-foreground')
    // 세부는 칸을 누르기 전엔 레일에 없다 — 요약만 보인다.
    expect(screen.queryByTestId('issue-time-estimate')).not.toBeInTheDocument()
    expect(screen.queryByText('—')).not.toBeInTheDocument()
  })

  test('칸을 누르면 팝오버에 예상·쓴·남은·막대·최근 기록·하위 포함 합계가 열린다', async () => {
    const api = timeApi({
      time: { estimateMinutes: 480, spentMinutes: 330, remainingMinutes: 150 },
      logs: [worklog({ id: 1, note: '재현' })],
      timeRollup: { estimateMinutes: 600, spentMinutes: 400, remainingMinutes: 200, childCount: 1 },
    })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    const pop = await screen.findByRole('dialog', { name: '시간 세부' })
    expect(within(pop).getByTestId('issue-time-estimate')).toHaveTextContent('8시간')
    expect(within(pop).getByTestId('issue-time-spent')).toHaveTextContent('5시간 30분')
    expect(within(pop).getByTestId('issue-time-remaining')).toHaveTextContent('2시간 30분')
    expect(within(pop).getByRole('progressbar', { name: '쓴 시간 진행률' })).toHaveAttribute('aria-valuenow', '68')
    expect(await within(pop).findByTestId('issue-time-recent-1')).toHaveTextContent('재현')
    expect(within(pop).getByTestId('issue-time-rollup')).toBeInTheDocument()
  })

  test('팝오버 안에서 예상을 고치면 PATCH 를 보내고 요약이 바뀐다', async () => {
    const api = timeApi({ time: { estimateMinutes: 240, spentMinutes: 90, remainingMinutes: 150 } })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    api.state.time = { estimateMinutes: 120, spentMinutes: 90, remainingMinutes: 30 }
    const input = screen.getByRole('textbox', { name: '예상 시간' })
    await user.clear(input)
    await user.type(input, '2h{Enter}')
    await waitFor(() => expect(api.calls.issuePatches).toEqual([expect.objectContaining({ estimateMinutes: 120 })]))
    await waitFor(() => expect(screen.getByTestId('issue-time-summary')).toHaveTextContent('1h 30m / 2h 예상'))
  })

  test('칸 안 오른쪽 끝 「+ 기록」은 칸 누름과 따로 기록 창을 연다(팝오버는 열리지 않는다)', async () => {
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 } })
    const { user } = rail(api)
    const log = await screen.findByTestId('issue-time-log')
    // 중첩 button 이 아니다 — 칸 트리거와 형제.
    expect(screen.getByTestId('issue-time-trigger')).not.toContainElement(log)
    await user.click(log)
    const dialog = await screen.findByRole('dialog', { name: '작업 기록' })
    expect(screen.queryByRole('dialog', { name: '시간 세부' })).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('쓴 시간'), '3h')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.calls.posts).toEqual([{ workDate: kstDateKey(new Date()), minutes: 180 }]))
  })

  test('기록 권한이 없으면 칸에 「+ 기록」이 없다', async () => {
    rail(timeApi({ time: { estimateMinutes: 480, spentMinutes: 0, remainingMinutes: 480 }, canLog: false }))
    await screen.findByTestId('issue-time-summary')
    expect(screen.queryByTestId('issue-time-log')).not.toBeInTheDocument()
  })

  test('팝오버의 「전체 보기」는 팝오버를 닫고 전체 기록 창을 연다', async () => {
    const logs = [worklog({ id: 5, minutes: 180, note: '재현' })]
    const api = timeApi({ time: { estimateMinutes: 480, spentMinutes: 180, remainingMinutes: 300 }, logs })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    await user.click(await screen.findByRole('button', { name: '전체 보기' }))
    const list = await screen.findByRole('dialog', { name: '작업 기록 전체' })
    expect(within(list).getByTestId('worklog-row-5')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '시간 세부' })).not.toBeInTheDocument()
  })

  test('쓴 시간이 예상을 넘으면 요약 글자가 경고색(진행 막대와 같은 토큰)이다', async () => {
    rail(timeApi({ time: { estimateMinutes: 120, spentMinutes: 150, remainingMinutes: 0 } }))
    const summary = await screen.findByTestId('issue-time-summary')
    expect(summary).toHaveTextContent('2h 30m / 2h 예상')
    expect(summary).toHaveClass('text-warning')
  })

  test('예상 안에서는 요약이 경고색이 아니다', async () => {
    rail(timeApi({ time: { estimateMinutes: 240, spentMinutes: 90, remainingMinutes: 150 } }))
    expect(await screen.findByTestId('issue-time-summary')).not.toHaveClass('text-warning')
  })

  test('팝오버에서 예상 편집 중 Esc 는 편집만 취소하고 팝오버는 닫히지 않으며 저장도 안 한다', async () => {
    const api = timeApi({ time: { estimateMinutes: 240, spentMinutes: 90, remainingMinutes: 150 } })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    const input = screen.getByRole('textbox', { name: '예상 시간' })
    await user.clear(input)
    await user.type(input, '9h')
    await user.keyboard('{Escape}')
    // 편집 입력만 사라지고 팝오버는 남는다.
    expect(screen.queryByRole('textbox', { name: '예상 시간' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '시간 세부' })).toBeInTheDocument()
    expect(screen.getByTestId('issue-time-estimate')).toHaveTextContent('4시간')
    expect(api.calls.issuePatches).toEqual([])
    // 편집 중이 아닐 때의 Esc 는 팝오버를 닫는다.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '시간 세부' })).not.toBeInTheDocument())
    expect(api.calls.issuePatches).toEqual([])
  })

  // WP-2835 재리뷰 — 바깥을 눌러 팝오버가 닫혀도 편집 중인 예상을 잃지 않는다.
  test('예상 편집 중 팝오버 바깥을 누르면 유효한 값을 저장하고 닫힌다', async () => {
    const api = timeApi({ time: { estimateMinutes: 240, spentMinutes: 90, remainingMinutes: 150 } })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    const input = screen.getByRole('textbox', { name: '예상 시간' })
    await user.clear(input)
    await user.type(input, '2h')
    await user.click(document.body)
    await waitFor(() => expect(api.calls.issuePatches).toEqual([expect.objectContaining({ estimateMinutes: 120 })]))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '시간 세부' })).not.toBeInTheDocument())
  })

  test('예상 편집 중 바깥을 눌렀을 때 무효 입력은 저장하지 않고 버린다', async () => {
    const api = timeApi({ time: { estimateMinutes: 240, spentMinutes: 90, remainingMinutes: 150 } })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    const input = screen.getByRole('textbox', { name: '예상 시간' })
    await user.clear(input)
    await user.type(input, 'abc')
    await user.click(document.body)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '시간 세부' })).not.toBeInTheDocument())
    expect(api.calls.issuePatches).toEqual([])
  })

  test('예상 0 은 팝오버에서도 「없음」으로 보인다(요약과 같게)', async () => {
    const api = timeApi({ time: { estimateMinutes: 0, spentMinutes: 90, remainingMinutes: null } })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    const pop = await screen.findByRole('dialog', { name: '시간 세부' })
    expect(within(pop).getByTestId('issue-time-estimate')).toHaveTextContent('없음')
    expect(within(pop).getByTestId('issue-time-estimate')).not.toHaveTextContent('0분')
    expect(screen.getByTestId('issue-time-summary')).toHaveTextContent('1h 30m')
  })

  test('예상 0 에서 편집기를 열고 그냥 바깥을 누르면 지우기 요청을 보내지 않는다', async () => {
    const api = timeApi({ time: { estimateMinutes: 0, spentMinutes: 90, remainingMinutes: null } })
    const { user } = rail(api)
    await user.click(await screen.findByTestId('issue-time-trigger'))
    await user.click(await screen.findByRole('button', { name: /예상 시간 고치기/ }))
    await user.click(document.body)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '시간 세부' })).not.toBeInTheDocument())
    expect(api.calls.issuePatches).toEqual([])
  })
})
