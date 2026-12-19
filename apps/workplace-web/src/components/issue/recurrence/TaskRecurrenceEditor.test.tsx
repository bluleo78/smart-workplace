// 개인 작업 반복 편집기의 매월 여러 날짜(WP-1117) — API·AI 로 저장된 「1,15」를 열면 나머지 날짜를 알리고, 그대로 저장해도 빠지지 않는다.
// 서버 저장 배선(PUT 요청)은 e2e personal-project 반복 시트 테스트가 본다 — 여기서는 저장 훅을 끊고 보내는 값만 본다.
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'
import type { IssueRecurrence } from '@/types/issueRecurrence'

import { TaskRecurrenceEditor } from './TaskRecurrenceEditor'

const saved = vi.hoisted(() => ({ bodies: [] as unknown[] }))
// 담당 AI 후보(WP-1314) — 테스트마다 바꾼다. agentsCalls 는 후보 조회가 켜졌는지(enabled) 기록한다.
const agents = vi.hoisted(() => ({
  options: [] as { id: number; username: string; name: string | null; personalAssistant: boolean }[],
  enabledCalls: [] as boolean[],
  loading: false,
}))
// 프로젝트 유형(WP-2563) — 개인 프로젝트면 후보 없음 안내가 어시스턴트 안내로 바뀐다.
const project = vi.hoisted(() => ({ type: 'TEAM' as 'TEAM' | 'PERSONAL', unknown: false }))
vi.mock('@/hooks/queries/useProjects', () => ({
  useProject: () => ({ data: project.unknown ? undefined : { type: project.type } }),
}))
beforeEach(() => {
  project.type = 'TEAM'
  project.unknown = false
})
vi.mock('@/hooks/queries/useIssueRecurrence', () => ({
  useSaveIssueRecurrence: () => ({
    isPending: false,
    mutate: (body: unknown, opts?: { onSuccess?: () => void }) => {
      saved.bodies.push(body)
      opts?.onSuccess?.()
    },
  }),
  useDeleteIssueRecurrence: () => ({ isPending: false, mutate: vi.fn() }),
  useIssueRecurrenceAgents: (_k: string, _n: number, enabled = true) => {
    agents.enabledCalls.push(enabled)
    if (enabled && agents.loading) return { data: undefined, isSuccess: false, isError: false, isLoading: true }
    return enabled
      ? { data: agents.options, isSuccess: true, isError: false, isLoading: false }
      : { data: undefined, isSuccess: false, isError: false, isLoading: false }
  },
}))

const recurrence = (rrule: string): IssueRecurrence => ({
  rrule,
  time: '09:00',
  enabled: true,
  nextRunAt: null,
  consecutiveFailures: 0,
  lastRunAt: null,
  agentUserId: 9,
  agentName: '비서',
})

/** 이 반복 규칙으로 편집기를 연다. */
const open = (rrule: string, onDone = vi.fn()) =>
  renderWithProviders(<TaskRecurrenceEditor projectKey="ME" number={3} recurrence={recurrence(rrule)} onDone={onDone} />)

describe('TaskRecurrenceEditor 매월 여러 날짜(WP-1117)', () => {
  beforeEach(() => {
    saved.bodies = []
    agents.options = []
    agents.enabledCalls = []
    agents.loading = false
  })

  it('「1,15」를 열면 1일을 편집하고 15일도 반복한다고 알리며, 그대로 저장하면 두 날짜를 모두 보낸다', async () => {
    const onDone = vi.fn()
    open('FREQ=MONTHLY;BYMONTHDAY=1,15', onDone)
    expect(screen.getByRole('spinbutton', { name: '날짜' })).toHaveValue(1)
    expect(screen.getByTestId('task-recurrence-other-monthdays')).toHaveTextContent('15일에도 반복합니다')

    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=MONTHLY;BYMONTHDAY=1,15', time: '09:00', agentUserId: 9, skipHolidays: false }])
    expect(onDone).toHaveBeenCalled()
  })

  it('편집 날짜를 나머지 날짜와 같게 바꾸면 안내가 사라지고 한 날짜로 저장한다', async () => {
    open('FREQ=MONTHLY;BYMONTHDAY=1,15')
    const day = screen.getByRole('spinbutton', { name: '날짜' })
    await userEvent.clear(day)
    await userEvent.type(day, '15')
    expect(screen.queryByTestId('task-recurrence-other-monthdays')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=MONTHLY;BYMONTHDAY=15', time: '09:00', agentUserId: 9, skipHolidays: false }])
  })

  it('「1일만 반복」을 누르면 나머지 날짜를 빼고 1일로만 저장한다', async () => {
    open('FREQ=MONTHLY;BYMONTHDAY=1,15')
    await userEvent.click(screen.getByRole('button', { name: '1일만 반복' }))
    expect(screen.queryByTestId('task-recurrence-other-monthdays')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=MONTHLY;BYMONTHDAY=1', time: '09:00', agentUserId: 9, skipHolidays: false }])
  })

  it('나머지 날짜가 29~31일이면 없는 달을 건너뛴다고 알린다', () => {
    open('FREQ=MONTHLY;BYMONTHDAY=1,31')
    expect(screen.getByTestId('task-recurrence-monthday-hint')).toBeInTheDocument()
  })

  it('날짜가 하나뿐이면 안내를 보이지 않는다', () => {
    open('FREQ=MONTHLY;BYMONTHDAY=15')
    expect(screen.queryByTestId('task-recurrence-other-monthdays')).toBeNull()
  })
})

// WP-1314: 담당 AI 고르기 — 새 일정은 후보 첫째(내 AI 비서)로, 고른 AI 를 agentUserId 로 보낸다. 남의 개인 비서 일정은 읽기 전용.
describe('TaskRecurrenceEditor 담당 AI(WP-1314)', () => {
  beforeEach(() => {
    saved.bodies = []
    agents.options = [
      { id: 5, username: 'my-ai', name: '내 비서', personalAssistant: true },
      { id: 7, username: 'team-ai', name: '팀 AI', personalAssistant: false },
    ]
    agents.enabledCalls = []
    agents.loading = false
  })

  it('후보를 불러오는 중에는 저장을 막는다', async () => {
    agents.loading = true
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '매일' }))
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
  })

  it('새 일정은 내 AI 비서가 기본이고, 그대로 저장하면 agentUserId 5 를 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    expect(screen.getByRole('combobox', { name: '담당 AI' })).toHaveTextContent('내 비서 (내 AI 비서)')
    await userEvent.click(screen.getByRole('button', { name: '매일' }))
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=DAILY', time: '09:00', agentUserId: 5, skipHolidays: false }])
  })

  it('후보가 없으면 안내를 보이고 저장을 막는다', async () => {
    agents.options = []
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />, { isAdmin: true })
    expect(screen.getByTestId('task-recurrence-no-agent')).toHaveTextContent('맡길 수 있는 AI가 없습니다')
    // WP-2563: 세 조건을 모두 알리고 에이전트 설정으로 안내한다.
    const notice = screen.getByTestId('task-recurrence-no-agent')
    expect(notice).toHaveTextContent('서버가 실행하는 AI가 아래 조건을 모두 갖췄는지 확인해 주세요')
    expect(notice).toHaveTextContent('이 프로젝트의 구성원으로 들어 있음')
    expect(notice).toHaveTextContent('실행 방식이 내부(서버 실행)이고 활성 상태')
    expect(notice).toHaveTextContent('에이전트에 서버가 쓸 수 있는 AI 계정(키)이 연결되어 있음')
    const link = screen.getByTestId('task-recurrence-no-agent-link')
    expect(link).toHaveAttribute('href', '/settings/agents')
    // 편집기를 떠나 입력이 사라지지 않게 새 탭으로 연다.
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(notice).toHaveTextContent('다른 사람의 개인 AI 비서는 후보가 아니라 고를 수 없습니다')
    await userEvent.click(screen.getByRole('button', { name: '매일' }))
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
  })

  it('관리자가 아니면 후보가 없을 때 링크 대신 관리자에게 요청하라는 문구를 보인다 (WP-2563)', () => {
    agents.options = []
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    expect(screen.getByTestId('task-recurrence-no-agent')).toHaveTextContent('이 프로젝트의 구성원으로 들어 있음')
    expect(screen.queryByTestId('task-recurrence-no-agent-link')).toBeNull()
    expect(screen.getByTestId('task-recurrence-no-agent-ask-admin')).toHaveTextContent('워크스페이스 관리자에게 에이전트 설정(실행 방식·계정 연결)을 요청하세요.')
  })

  it('개인 프로젝트에서 후보가 없으면 구성원·관리자 요청 문구 없이 어시스턴트 링크(새 탭)를 안내한다 (WP-2563)', () => {
    agents.options = []
    project.type = 'PERSONAL'
    renderWithProviders(<TaskRecurrenceEditor projectKey="ME" number={3} recurrence={null} onDone={vi.fn()} />)
    const notice = screen.getByTestId('task-recurrence-no-agent')
    expect(notice).toHaveTextContent('내 AI 비서를 만들어 주세요')
    expect(notice).not.toHaveTextContent('구성원')
    expect(notice).not.toHaveTextContent('관리자')
    const link = screen.getByTestId('task-recurrence-no-agent-link')
    expect(link).toHaveAttribute('href', '/settings/assistant')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByTestId('task-recurrence-no-agent-ask-admin')).toBeNull()
    // 비서가 이미 있는데 조건(실행 방식·활성·키 연결)에서 빠진 경우도 알린다(리뷰 후속).
    expect(screen.getByTestId('task-recurrence-no-agent-check-existing')).toHaveTextContent('이미 만들었다면 실행 방식이 내부')
  })

  it('프로젝트 유형을 아직 모르면 팀 안내(관리자 요청)를 보이지 않고 첫 문장만 보인다 (WP-2563 리뷰 후속)', () => {
    agents.options = []
    project.unknown = true
    renderWithProviders(<TaskRecurrenceEditor projectKey="ME" number={3} recurrence={null} onDone={vi.fn()} />)
    const notice = screen.getByTestId('task-recurrence-no-agent')
    expect(notice).toHaveTextContent('맡길 수 있는 AI가 없습니다.')
    expect(notice).not.toHaveTextContent('관리자')
    expect(notice).not.toHaveTextContent('구성원')
    expect(screen.queryByTestId('task-recurrence-no-agent-ask-admin')).toBeNull()
    expect(screen.queryByTestId('task-recurrence-no-agent-link')).toBeNull()
  })

  it('남의 개인 비서 일정은 읽기 전용 — 안내, 입력 잠금, 저장·끄기 없음, 후보도 받지 않는다', () => {
    renderWithProviders(
      <TaskRecurrenceEditor
        projectKey="TM"
        number={3}
        recurrence={{ ...recurrence('FREQ=DAILY'), agentName: '앨리스 비서', editable: false }}
        onDone={vi.fn()}
      />,
    )
    expect(screen.getByTestId('task-recurrence-locked')).toHaveTextContent('앨리스 비서은(는) 다른 사람의 개인 비서라 주인만')
    expect(screen.getByRole('combobox', { name: '담당 AI' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '매주' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull()
    expect(screen.queryByRole('button', { name: '일정 끄기' })).toBeNull()
    expect(screen.getByRole('button', { name: '닫기' })).toBeEnabled()
    expect(agents.enabledCalls.every((e) => e === false)).toBe(true)
  })
})

// WP-1315: 편집기에도 「한 번만」·「평일」 칩 — 한 번만은 날짜 없이 보내 서버가 그 시각의 다음 때로 정하고, 저장된 예약 날짜는 그대로 둔다.
describe('TaskRecurrenceEditor 한 번만·평일(WP-1315)', () => {
  beforeEach(() => {
    saved.bodies = []
    agents.options = [{ id: 5, username: 'my-ai', name: '내 비서', personalAssistant: true }]
    agents.loading = false
  })

  it('한 번만을 고르면 FREQ=ONCE 로, 평일을 고르면 월~금 매주 규칙으로 저장한다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '한 번만' }))
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    await userEvent.click(screen.getByRole('button', { name: '평일' }))
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([
      { rrule: 'FREQ=ONCE', time: '09:00', agentUserId: 5, skipHolidays: false },
      { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', time: '09:00', agentUserId: 5, skipHolidays: false },
    ])
  })

  it('아직 오지 않은 한 번만 예약은 다른 칸만 고쳐 저장해도 날짜를 그대로 보낸다', async () => {
    open('FREQ=ONCE;DATE=2999-01-05')
    expect(screen.getByRole('button', { name: '한 번만' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=ONCE;DATE=2999-01-05', time: '09:00', agentUserId: 9, skipHolidays: false }])
  })
})

// WP-1373: 「몇 시간마다」 칩 — 고르면 간격·시간대·요일·실행 시각 미리보기가 펼쳐지고, 고른 값이 HOURLY 규칙으로 저장된다.
describe('TaskRecurrenceEditor 몇 시간마다(WP-1373)', () => {
  beforeEach(() => {
    saved.bodies = []
    agents.options = [{ id: 5, username: 'my-ai', name: '내 비서', personalAssistant: true }]
    agents.loading = false
  })

  it('칩을 고르면 간격·시간대·요일(기본 월~금)·미리보기가 펼쳐지고 일반 시각 칸은 사라진다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    expect(screen.queryByTestId('task-recurrence-hourly')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '몇 시간마다' }))

    expect(screen.getByTestId('task-recurrence-hourly')).toBeInTheDocument()
    expect(screen.queryByTestId('task-recurrence-time')).toBeNull()
    expect(screen.getByRole('button', { name: '2시간마다' })).toHaveAttribute('aria-pressed', 'true')
    for (const d of ['월', '화', '수', '목', '금']) {
      expect(screen.getByRole('button', { name: `${d}요일` })).toHaveAttribute('aria-pressed', 'true')
    }
    expect(screen.getByRole('button', { name: '토요일' })).toHaveAttribute('aria-pressed', 'false')
    // WP-1413: 시간대는 기본 꺼짐(하루 종일) — 시각 칸 없이 00:00 부터의 회차를 미리 보인다.
    expect(screen.getByRole('switch', { name: '시간대 정하기' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByTestId('task-recurrence-start')).toBeNull()
    expect(screen.getByTestId('task-recurrence-hourly-preview')).toHaveTextContent('하루 종일 — 00:00 · 02:00 · 04:00 · … · 22:00 에 실행 (하루 12회)')
  })

  it('간격·요일을 바꿔 저장하면 HOURLY 규칙과 시작 시각을 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '몇 시간마다' }))
    await userEvent.click(screen.getByRole('switch', { name: '시간대 정하기' }))
    await userEvent.click(screen.getByRole('button', { name: '3시간마다' }))
    await userEvent.click(screen.getByRole('button', { name: '금요일' }))
    await userEvent.click(screen.getByRole('button', { name: '토요일' }))
    expect(screen.getByTestId('task-recurrence-hourly-preview')).toHaveTextContent('09:00 · 12:00 · 15:00 · 18:00 에 실행 (하루 4회)')

    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=HOURLY;INTERVAL=3;BYDAY=MO,TU,WE,TH,SA;UNTILTIME=18:00', time: '09:00', agentUserId: 5, skipHolidays: false }])
  })

  // WP-1413: 시간대를 정하지 않으면 하루 종일 — 서버는 그대로이므로 00:00 부터 23:59 까지로 보낸다.
  it('시간대 꺼짐(기본)으로 저장하면 시작 00:00·UNTILTIME=23:59 를 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '몇 시간마다' }))
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;UNTILTIME=23:59', time: '00:00', agentUserId: 5, skipHolidays: false }])
  })

  it('하루 종일로 저장된 일정은 스위치 꺼짐으로 열리고, 그대로 저장하면 같은 규칙을 보낸다', async () => {
    renderWithProviders(
      <TaskRecurrenceEditor
        projectKey="ME"
        number={3}
        recurrence={{ ...recurrence('FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;UNTILTIME=23:59'), time: '00:00' }}
        onDone={vi.fn()}
      />,
    )
    expect(screen.getByRole('switch', { name: '시간대 정하기' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByTestId('task-recurrence-start')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;UNTILTIME=23:59', time: '00:00', agentUserId: 9, skipHolidays: false }])
  })

  it('스위치를 끄고 다시 켜면 입력했던 시각이 되살아나고, 끈 채 저장하면 하루 종일로 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '몇 시간마다' }))
    const sw = screen.getByRole('switch', { name: '시간대 정하기' })
    await userEvent.click(sw)
    expect(sw).toHaveAttribute('aria-checked', 'true')
    fireEvent.change(screen.getByTestId('task-recurrence-start'), { target: { value: '07:00' } })
    fireEvent.change(screen.getByTestId('task-recurrence-until'), { target: { value: '21:00' } })
    expect(screen.getByTestId('task-recurrence-hourly-preview')).toHaveTextContent('07:00 · 09:00 · 11:00 · … · 21:00 에 실행 (하루 8회)')

    await userEvent.click(sw)
    expect(screen.queryByTestId('task-recurrence-start')).toBeNull()
    expect(screen.getByTestId('task-recurrence-hourly-preview')).toHaveTextContent(/^하루 종일 — /)
    await userEvent.click(sw)
    expect(screen.getByTestId('task-recurrence-start')).toHaveValue('07:00')
    expect(screen.getByTestId('task-recurrence-until')).toHaveValue('21:00')

    await userEvent.click(sw)
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;UNTILTIME=23:59', time: '00:00', agentUserId: 5, skipHolidays: false }])
  })

  it('저장된 몇 시간마다 일정을 열면 그 값으로 보이고, 그대로 저장하면 같은 규칙을 보낸다', async () => {
    open('FREQ=HOURLY;INTERVAL=4;BYDAY=SA,SU;UNTILTIME=21:00')
    expect(screen.getByRole('button', { name: '몇 시간마다' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '4시간마다' })).toHaveAttribute('aria-pressed', 'true')
    // 시간대가 있는 일정은 스위치 켬(WP-1413).
    expect(screen.getByRole('switch', { name: '시간대 정하기' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('task-recurrence-start')).toHaveValue('09:00')
    expect(screen.getByTestId('task-recurrence-until')).toHaveValue('21:00')
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=HOURLY;INTERVAL=4;BYDAY=SA,SU;UNTILTIME=21:00', time: '09:00', agentUserId: 9, skipHolidays: false }])
  })

  it('끝 시각이 시작 시각 이하면 저장하지 않고 이유를 보인다', async () => {
    open('FREQ=HOURLY;INTERVAL=2;BYDAY=MO;UNTILTIME=09:00')
    expect(screen.queryByTestId('task-recurrence-hourly-preview')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([])
    expect(screen.getByTestId('task-recurrence-error')).toHaveTextContent('끝 시각은 시작 시각보다 뒤로 고르세요')
  })
})

// WP-2291: 「직접 실행」 칩 — 「한 번만」 다음에 있고, 고르면 시각 칸·다음 실행 줄이 숨고 안내가 바뀌며 FREQ=MANUAL 로 저장한다.
describe('TaskRecurrenceEditor 직접 실행(WP-2291)', () => {
  beforeEach(() => {
    saved.bodies = []
    agents.options = [{ id: 5, username: 'my-ai', name: '내 비서', personalAssistant: true }]
    agents.loading = false
  })

  it('칩은 안 함·한 번만·직접 실행·매일·평일·매주·매월·몇 시간마다 차례다', () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    const chips = screen.getAllByRole('button').filter((b) => b.closest('[aria-label="실행 일정"]'))
    expect(chips.map((b) => b.textContent)).toEqual(['안 함', '한 번만', '직접 실행', '매일', '평일', '매주', '매월', '몇 시간마다'])
  })

  it('고르면 시각 칸·다음 실행 줄이 숨고 안내가 「지금 실행」을 누를 때만으로 바뀌며, 저장하면 FREQ=MANUAL 을 보낸다', async () => {
    const onDone = vi.fn()
    renderWithProviders(
      <TaskRecurrenceEditor
        projectKey="ME"
        number={3}
        recurrence={{ ...recurrence('FREQ=DAILY'), nextRunAt: '2999-01-05T00:00:00Z' }}
        onDone={onDone}
      />,
    )
    expect(screen.getByTestId('task-recurrence-status')).toHaveTextContent('다음 실행')
    expect(screen.getByTestId('task-recurrence-time')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '직접 실행' }))
    expect(screen.getByRole('button', { name: '직접 실행' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('task-recurrence-time')).toBeNull()
    expect(screen.queryByTestId('task-recurrence-status')).toBeNull()
    expect(screen.getByTestId('task-recurrence-guide')).toHaveTextContent(
      '설명이 AI에게 주는 지시가 됩니다. 「지금 실행」을 누를 때만 담당 AI가 이 작업을 하고, 결과는 이 작업의 채팅에 남습니다. 저장하면 담당 AI가 담당자에 들어갑니다.',
    )

    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=MANUAL', time: '09:00', agentUserId: 9, skipHolidays: false }])
    expect(onDone).toHaveBeenCalled()
  })

  it('멈춘 일정에서 직접 실행 칩을 골라도 멈춤 문구는 남고 다음 실행은 안 보인다', async () => {
    renderWithProviders(
      <TaskRecurrenceEditor
        projectKey="ME"
        number={3}
        recurrence={{ ...recurrence('FREQ=DAILY'), enabled: false, consecutiveFailures: 3, nextRunAt: '2999-01-05T00:00:00Z' }}
        onDone={vi.fn()}
      />,
    )
    expect(screen.getByTestId('task-recurrence-status')).toHaveTextContent('멈춤 — 3회 연속 실패')
    await userEvent.click(screen.getByRole('button', { name: '직접 실행' }))
    expect(screen.getByTestId('task-recurrence-status')).toHaveTextContent('멈춤 — 3회 연속 실패')
    expect(screen.getByTestId('task-recurrence-status')).not.toHaveTextContent('다음 실행')
  })

  it('다른 칩의 안내는 그대로 「정한 시각마다」다', () => {
    open('FREQ=DAILY')
    expect(screen.getByTestId('task-recurrence-guide')).toHaveTextContent('정한 시각마다 담당 AI가 이 작업을 하고')
  })

  it('저장된 직접 실행을 열면 그 칩이 눌려 있고 시각 칸이 없다 — 매일로 바꿔 저장하면 시각과 함께 보낸다', async () => {
    open('FREQ=MANUAL')
    expect(screen.getByRole('button', { name: '직접 실행' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('task-recurrence-time')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '매일' }))
    expect(screen.getByTestId('task-recurrence-time')).toHaveValue('09:00')
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=DAILY', time: '09:00', agentUserId: 9, skipHolidays: false }])
  })
})
