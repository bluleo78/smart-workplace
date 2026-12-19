// 실행 일정의 「공휴일·회사 휴무일 건너뛰기」(WP-3036) — 체크가 보이는 빈도, 기본 꺼짐, 저장 payload, 건너뜀 안내 한 줄.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_TASK_RECURRENCE_FORM, type TaskRecurrenceForm, type TaskRecurrenceFreq } from '@/lib/issueRecurrence'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { IssueRecurrence } from '@/types/issueRecurrence'

import { TaskRecurrenceEditor } from './TaskRecurrenceEditor'
import { TaskRecurrenceScheduleFields } from './TaskRecurrenceScheduleFields'

const saved = vi.hoisted(() => ({ bodies: [] as unknown[] }))
// 공휴일 조회는 훅째로 끊는다 — 건너뜀 안내가 공휴일 응답을 한 줄로 만드는지만 본다.
vi.mock('@/hooks/queries/useSkipHolidayPreview', async () => {
  const lib = await import('@/lib/issueRecurrence')
  return {
    useSkipHolidayPreview: (form: TaskRecurrenceForm) => ({
      notice: form.skipHolidays
        ? lib.skippedDaysNotice([
            { date: '2027-02-08', name: '설날' },
            { date: '2027-02-09', name: '대체공휴일(설날)' },
          ])
        : null,
      nextRun: null,
    }),
  }
})
vi.mock('@/hooks/queries/useProjects', () => ({ useProject: () => ({ data: { type: 'TEAM' } }) }))
vi.mock('@/hooks/queries/useIssueRecurrence', () => ({
  useSaveIssueRecurrence: () => ({
    isPending: false,
    mutate: (body: unknown, opts?: { onSuccess?: () => void }) => {
      saved.bodies.push(body)
      opts?.onSuccess?.()
    },
  }),
  useDeleteIssueRecurrence: () => ({ isPending: false, mutate: vi.fn() }),
  useIssueRecurrenceAgents: () => ({
    data: [{ id: 9, username: 'bot', name: '비서', personalAssistant: false }],
    isSuccess: true,
    isError: false,
    isLoading: false,
  }),
}))

const fields = (freq: TaskRecurrenceFreq, skipHolidays = false) =>
  renderWithProviders(
    <TaskRecurrenceScheduleFields form={{ ...DEFAULT_TASK_RECURRENCE_FORM, freq, skipHolidays }} onChange={vi.fn()} variant="editor" />,
  )

const recurrence = (rrule: string, skipHolidays?: boolean): IssueRecurrence => ({
  rrule,
  time: '09:00',
  enabled: true,
  nextRunAt: null,
  consecutiveFailures: 0,
  lastRunAt: null,
  agentUserId: 9,
  agentName: '비서',
  skipHolidays,
})

beforeEach(() => {
  saved.bodies = []
})

describe('건너뛰기 체크 표시', () => {
  it.each<TaskRecurrenceFreq>(['DAILY', 'WEEKDAYS', 'WEEKLY', 'MONTHLY', 'HOURLY'])('%s 에서 보인다', (freq) => {
    fields(freq)
    expect(screen.getByRole('checkbox', { name: '공휴일·회사 휴무일 건너뛰기' })).not.toBeChecked()
  })

  it.each<TaskRecurrenceFreq>(['NONE', 'ONCE', 'MANUAL'])('%s 에서는 보이지 않는다', (freq) => {
    fields(freq)
    expect(screen.queryByRole('checkbox', { name: '공휴일·회사 휴무일 건너뛰기' })).toBeNull()
  })

  it('켜면 건너뜀 안내 한 줄이 보이고 꺼져 있으면 없다', () => {
    fields('WEEKDAYS', true)
    expect(screen.getByTestId('task-recurrence-skip-notice')).toHaveTextContent('2월 8·9일은 공휴일(설날·대체공휴일)이라 건너뜁니다')
  })

  it('꺼져 있으면 안내가 없다', () => {
    fields('WEEKDAYS', false)
    expect(screen.queryByTestId('task-recurrence-skip-notice')).toBeNull()
  })
})

describe('저장 payload', () => {
  it('새 일정은 꺼져 있고 켜고 저장하면 skipHolidays true 를 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={null} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '평일' }))
    const box = screen.getByRole('checkbox', { name: '공휴일·회사 휴무일 건너뛰기' })
    expect(box).not.toBeChecked()
    await userEvent.click(box)
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', time: '09:00', agentUserId: 9, skipHolidays: true }])
  })

  it('켜 둔 일정을 열면 체크돼 있고 끄고 저장하면 false 를 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={recurrence('FREQ=DAILY', true)} onDone={vi.fn()} />)
    const box = screen.getByRole('checkbox', { name: '공휴일·회사 휴무일 건너뛰기' })
    expect(box).toBeChecked()
    await userEvent.click(box)
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toEqual([{ rrule: 'FREQ=DAILY', time: '09:00', agentUserId: 9, skipHolidays: false }])
  })

  it('켠 뒤 한 번만으로 바꿔 저장하면 false 를 보낸다', async () => {
    renderWithProviders(<TaskRecurrenceEditor projectKey="TM" number={3} recurrence={recurrence('FREQ=DAILY', true)} onDone={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '한 번만' }))
    await userEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(saved.bodies).toMatchObject([{ skipHolidays: false }])
  })
})
