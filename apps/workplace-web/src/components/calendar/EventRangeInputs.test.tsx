// 일정 폼 시작·종료 칸(WP-1103) — 종일 일정에서 시작 칸을 지웠다가 다시 넣어도 종료일(폼 값의 끝)이 늘지 않는다.
// 시작을 고치면 종료가 같은 길이로 따라간다(WP-3688).
import { zodResolver } from '@hookform/resolvers/zod'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useForm, useWatch } from 'react-hook-form'
import { describe, expect, it } from 'vitest'

import { eventFormSchema, type EventFormValues } from '@/lib/calendarEventForm'

import { EventRangeInputs } from './EventRangeInputs'

interface HarnessProps {
  allDay?: boolean
  start?: string
  end?: string
}

/** 기본은 종일 06-10 ~ 06-12(폼 값 끝 06-13 0시)인 폼에 칸만 띄운다. 폼 값의 끝은 output 으로 내보여 단언한다. */
function Harness({ allDay = true, start = '2026-06-10T00:00', end: initialEnd = '2026-06-13T00:00' }: HarnessProps) {
  // 대화상자(EventDialog)와 같은 검증 — 시작·종료 순서 오류는 종료 칸(path ['end'])에 달린다.
  const form = useForm<EventFormValues>({
    resolver: zodResolver(eventFormSchema),
    defaultValues: {
      title: '일정',
      allDay,
      start,
      end: initialEnd,
      color: null,
      reminderMinutes: 'none',
      showAs: 'busy',
      recurrenceFreq: 'NONE',
      recurrenceEnd: 'none',
    },
  })
  const end = useWatch({ control: form.control, name: 'end' })
  const isAllDay = useWatch({ control: form.control, name: 'allDay' })
  return (
    <>
      <EventRangeInputs form={form} allDay={isAllDay} />
      <output data-testid="form-end">{end}</output>
      <output data-testid="end-error">{form.formState.errors.end?.message}</output>
      {/* 저장 — 제출 뒤 재검증(onChange)까지 대화상자와 같게 */}
      <button type="button" onClick={() => void form.handleSubmit(() => {})()}>
        저장
      </button>
      {/* 제출 없이 검사만 — 칸을 고쳐도 저절로 풀리지 않는 오류를 남긴다 */}
      <button type="button" onClick={() => void form.trigger()}>
        검사
      </button>
      {/* 시작·종료 값은 두고 종일만 켠다 — 시작이 빈 채 종일을 켜면 자정인 종료는 그대로 남는다 */}
      <button type="button" onClick={() => form.setValue('allDay', true)}>
        종일 켜기
      </button>
    </>
  )
}

const startInput = () => screen.getByTestId('calendar-form-start')
const endInput = () => screen.getByTestId('calendar-form-end')
const changeStart = (value: string) => fireEvent.change(startInput(), { target: { value } })
const changeEnd = (value: string) => fireEvent.change(endInput(), { target: { value } })

describe('EventRangeInputs 시각 — 시작을 고치면 길이를 지킨다 (WP-3688)', () => {
  const timed = () => render(<Harness allDay={false} start="2026-12-28T01:00" end="2026-12-28T02:00" />)

  it('시작을 앞당기면 종료도 같은 길이로 옮겨진다', () => {
    timed()
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('2026-12-22T02:00')
  })

  it('시작을 종료 뒤로 미뤄도 길이가 그대로다', () => {
    timed()
    changeStart('2026-12-30T10:00')
    expect(endInput()).toHaveValue('2026-12-30T11:00')
  })

  it('종료를 고치면 시작은 그대로이고 그 뒤에는 새 길이로 옮겨진다', () => {
    timed()
    changeEnd('2026-12-28T04:00')
    expect(startInput()).toHaveValue('2026-12-28T01:00')
    changeStart('2026-12-29T01:00')
    expect(endInput()).toHaveValue('2026-12-29T04:00')
  })

  it('연도를 한 자리씩 쳐도 길이가 그대로다', () => {
    timed()
    for (const year of ['0002', '0020', '0202', '2026']) changeStart(`${year}-12-22T01:00`)
    expect(endInput()).toHaveValue('2026-12-22T02:00')
  })

  it('시작을 지웠다가 다시 넣어도 길이를 잊지 않는다', () => {
    timed()
    changeStart('')
    expect(endInput()).toHaveValue('2026-12-28T02:00')
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('2026-12-22T02:00')
  })

  it('시작을 지운 사이 종료를 고쳤으면 종료를 옮기지 않는다', () => {
    timed()
    changeStart('')
    changeEnd('2026-12-28T05:00')
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('2026-12-28T05:00')
  })

  it('길이가 없는 상태에서 시작을 지우면 전에 기억한 길이를 되살리지 않는다', () => {
    timed()
    changeStart('2026-12-28T03:00')
    changeEnd('2026-12-28T02:00')
    changeStart('')
    changeEnd('2026-12-28T04:00')
    changeStart('2026-12-28T01:00')
    expect(endInput()).toHaveValue('2026-12-28T04:00')
  })

  // 치는 중간 값도 읽을 수 있는 날짜다 — 글자마다 길이를 다시 재면 「12-01 ~ 12-20」 같은 우연한 간격이 길이가 된다.
  it('종료를 시작 앞으로 고친 뒤 시작을 한 자리씩 쳐도 종료를 옮기지 않는다', () => {
    timed()
    changeEnd('2026-12-20T11:00')
    fireEvent.focus(startInput())
    for (const date of ['2026-12-01', '2026-12-15', '0002-12-15', '0020-12-15', '0202-12-15', '2026-12-15']) changeStart(`${date}T01:00`)
    expect(endInput()).toHaveValue('2026-12-20T11:00')
    // 칸을 떠났다 다시 고치면 그때 보이는 기간이 새 길이다.
    fireEvent.focus(startInput())
    changeStart('2026-12-16T01:00')
    expect(endInput()).toHaveValue('2026-12-21T11:00')
  })

  it('시작을 지운 사이 종료를 고치고 시작을 한 자리씩 다시 쳐도 종료를 옮기지 않는다', () => {
    timed()
    changeStart('')
    changeEnd('2026-12-28T05:00')
    fireEvent.focus(startInput())
    for (const year of ['0002', '0020', '0202', '2026']) changeStart(`${year}-12-22T01:00`)
    expect(endInput()).toHaveValue('2026-12-28T05:00')
  })

  it('시작을 지우고 다른 칸에 다녀와도 길이를 잊지 않는다', () => {
    timed()
    changeStart('')
    fireEvent.focus(startInput())
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('2026-12-22T02:00')
  })

  it('연도를 덜 넣고 칸을 떠나 종료부터 고쳤으면 시작을 마저 고쳐도 종료를 옮기지 않는다', () => {
    timed()
    fireEvent.focus(startInput())
    for (const year of ['0002', '0026']) changeStart(`${year}-12-28T01:00`)
    changeEnd('2026-12-28T05:00')
    fireEvent.focus(startInput())
    for (const year of ['0002', '0020', '0202', '2026']) changeStart(`${year}-12-28T01:00`)
    expect(endInput()).toHaveValue('2026-12-28T05:00')
  })

  it('연도를 덜 넣은 채 종료의 시각만 고쳤으면 시작을 마저 고칠 때 새 길이로 따라온다', () => {
    timed()
    fireEvent.focus(startInput())
    changeStart('0026-12-28T01:00')
    expect(endInput()).toHaveValue('0026-12-28T02:00')
    changeEnd('0026-12-28T05:00')
    fireEvent.focus(startInput())
    changeStart('2026-12-28T01:00')
    expect(endInput()).toHaveValue('2026-12-28T05:00')
  })

  it('종료가 비었으면 비어 있는 채로 둔다', () => {
    timed()
    changeEnd('')
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('')
  })

  it('종료가 시작보다 앞이면 종료를 옮기지 않는다', () => {
    timed()
    changeEnd('2026-12-28T00:00')
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('2026-12-28T00:00')
  })

  it('종료가 옮겨지면 남아 있던 종료 오류가 사라진다', async () => {
    timed()
    changeEnd('2026-12-28T00:00')
    fireEvent.click(screen.getByText('검사'))
    await waitFor(() => expect(endInput()).toHaveAttribute('aria-invalid', 'true'))
    changeEnd('2026-12-28T03:00')
    expect(endInput()).toHaveAttribute('aria-invalid', 'true')
    changeStart('2026-12-22T01:00')
    expect(endInput()).toHaveValue('2026-12-22T03:00')
    await waitFor(() => expect(endInput()).toHaveAttribute('aria-invalid', 'false'))
  })

  it('저장에서 막힌 뒤 시작을 앞당겨 순서를 바로잡으면 종료 오류가 사라진다', async () => {
    timed()
    changeEnd('2026-12-28T00:00')
    fireEvent.click(screen.getByText('저장'))
    await waitFor(() => expect(endInput()).toHaveAttribute('aria-invalid', 'true'))
    changeStart('2026-12-22T01:00')
    await waitFor(() => expect(endInput()).toHaveAttribute('aria-invalid', 'false'))
  })

  it('시작을 지운 사이 종일을 켜면 기억한 시각 길이를 쓰지 않는다', () => {
    render(<Harness allDay={false} start="2026-12-27T23:00" end="2026-12-28T00:00" />)
    changeStart('')
    fireEvent.click(screen.getByText('종일 켜기'))
    changeStart('2026-12-22')
    expect(screen.getByTestId('form-end')).toHaveTextContent('2026-12-28T00:00')
  })
})

describe('EventRangeInputs 종일', () => {
  it('종료를 옮길 수 없을 만큼 늦은 날짜를 거쳐도 길이를 잊지 않는다 (WP-3688)', () => {
    render(<Harness start="2026-06-10T00:00" end="2026-06-11T00:00" />)
    changeStart('9999-12-31')
    expect(endInput()).toHaveValue('2026-06-10')
    changeStart('2026-06-05')
    expect(endInput()).toHaveValue('2026-06-05')
  })

  it('종료를 시작 앞으로 고친 뒤 시작을 한 자리씩 쳐도 종료를 옮기지 않는다 (WP-3688)', () => {
    render(<Harness start="2026-06-28T00:00" end="2026-06-29T00:00" />)
    changeEnd('2026-06-20')
    fireEvent.focus(startInput())
    for (const date of ['2026-06-01', '2026-06-15']) changeStart(date)
    expect(endInput()).toHaveValue('2026-06-20')
  })

  it('연도를 덜 넣고 칸을 떠나 종료부터 고쳤으면 시작을 마저 고쳐도 종료를 옮기지 않는다 (WP-3688)', () => {
    render(<Harness />)
    fireEvent.focus(startInput())
    changeStart('0026-06-10')
    changeEnd('2026-06-15')
    fireEvent.focus(startInput())
    changeStart('2026-06-10')
    expect(endInput()).toHaveValue('2026-06-15')
  })

  it('시작 칸을 비웠다가 다시 넣어도 종료일이 하루 늘지 않는다', () => {
    render(<Harness />)
    const start = screen.getByTestId('calendar-form-start')
    const end = screen.getByTestId('calendar-form-end')
    expect(end).toHaveValue('2026-06-12')

    fireEvent.change(start, { target: { value: '' } })
    // 시작이 빈 사이에도 종료 칸은 마지막 날 그대로다.
    expect(end).toHaveValue('2026-06-12')

    fireEvent.change(start, { target: { value: '2026-06-10' } })
    expect(end).toHaveValue('2026-06-12')
    expect(screen.getByTestId('form-end')).toHaveTextContent('2026-06-13T00:00')
  })

  it('종료 칸이 비었으면 시작을 고쳐도 종료를 시작일로 덮어쓰지 않는다', () => {
    render(<Harness />)
    fireEvent.change(screen.getByTestId('calendar-form-end'), { target: { value: '' } })
    fireEvent.change(screen.getByTestId('calendar-form-start'), { target: { value: '2026-06-11' } })
    expect(screen.getByTestId('form-end')).toBeEmptyDOMElement()
  })

  it('여러 날 일정은 날수를 지킨다', () => {
    render(<Harness />)
    changeStart('2026-06-20')
    expect(endInput()).toHaveValue('2026-06-22')
    expect(screen.getByTestId('form-end')).toHaveTextContent('2026-06-23T00:00')
    changeStart('2026-06-05')
    expect(endInput()).toHaveValue('2026-06-07')
  })

  it('하루 일정은 하루로 남는다', () => {
    render(<Harness end="2026-06-11T00:00" />)
    changeStart('2026-06-05')
    expect(endInput()).toHaveValue('2026-06-05')
  })

  it('연도를 한 자리씩 쳐도 날수가 그대로다', () => {
    render(<Harness />)
    for (const year of ['0002', '0020', '0202', '2026']) changeStart(`${year}-06-20`)
    expect(endInput()).toHaveValue('2026-06-22')
  })

  it('지킬 길이가 없으면 시작이 종료를 넘을 때 종료를 시작일로 끌어온다', () => {
    render(<Harness />)
    changeEnd('2026-06-08')
    changeStart('2026-06-20')
    expect(endInput()).toHaveValue('2026-06-20')
  })

  it('종료를 시작보다 앞으로 둔 뒤 시작을 고쳐 범위를 바로잡으면 종료 칸의 순서 오류도 사라진다', async () => {
    render(<Harness />)
    // 종료를 시작(06-10)보다 앞인 06-08 로 — 종료 칸에 순서 오류.
    fireEvent.change(screen.getByTestId('calendar-form-end'), { target: { value: '2026-06-08' } })
    await waitFor(() => expect(screen.getByTestId('end-error')).toHaveTextContent('종료일은 시작일보다 앞설 수 없습니다'))
    // 시작을 06-05 로 고쳐 범위가 맞으면 종료 칸 오류도 함께 풀린다.
    fireEvent.change(screen.getByTestId('calendar-form-start'), { target: { value: '2026-06-05' } })
    await waitFor(() => expect(screen.getByTestId('end-error')).toBeEmptyDOMElement())
  })
})
