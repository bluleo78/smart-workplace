// 이슈 상세 마감일 DatePicker(#284·WP-649·WP-725) — 페이지 테스트(WP-980).
// 날짜 선택·지우기 → PATCH payload → 트리거 문구, 해석 불가 날짜·마감 지남 표시는 브라우저 없이 판정되므로
// e2e/pages/projects/issue-due-date-picker.spec.ts 에서 옮겼다(그 spec 은 모두 옮겨 지웠다).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { openIssueDetail } from '@/test/kits/projects/openIssueDetail'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'

const PATH = '/api/v1/projects/WP/issues/1'

interface OpenOptions {
  startDate?: string | null
  /** true 면 PATCH 를 releasePatch() 가 풀 때까지 붙잡는다 — 저장 중 잠금이 달력 닫힘보다 오래 가게(WP-3551). */
  hold?: boolean
  /** true 면 PATCH 를 500 으로 답한다(WP-3551). */
  fail?: boolean
}

/** 마감일·시작일을 서버 상태로 들고 PATCH 를 반영하는 상세를 연다. 보낸 PATCH 본문은 patches 에 쌓는다. */
async function open(initialDueDate: string | null, { startDate = null, hold = false, fail = false }: OpenOptions = {}) {
  let due = initialDueDate
  let start = startDate
  const patches: Record<string, unknown>[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const view = await openIssueDetail({
    detail: () => createIssueDetail({ summary: createIssue({ id: 1, number: 1, dueDate: due, startDate: start }) }),
    handlers: [
      http.patch(PATH, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>
        patches.push(body)
        if (hold) await gate
        if (fail) return HttpResponse.json({ message: '저장하지 못했습니다' }, { status: 500 })
        if (typeof body.dueDate === 'string') due = body.dueDate
        if (body.clearDueDate === true) due = null
        if (typeof body.startDate === 'string') start = body.startDate
        if (body.clearStartDate === true) start = null
        return HttpResponse.json(createIssue({ id: 1, number: 1, dueDate: due, startDate: start }))
      }),
    ],
  })
  return { ...view, patches, releasePatch: () => release() }
}

/** 칸(마감일 due-date / 시작일 start-date)의 값을 정해 연다. */
function openField(prefix: string, value: string | null, options: OpenOptions = {}) {
  return prefix === 'due-date' ? open(value, options) : open(null, { ...options, startDate: value })
}

function dayButton(popover: HTMLElement, day: string) {
  return [...popover.querySelectorAll<HTMLButtonElement>('[data-slot="calendar"] button[data-day]')].find(
    (b) => b.textContent?.trim() === day,
  )!
}

/** 테스트 DOM(happy-dom)은 막힌 단추에 초점을 그대로 둔다 — 초점을 쥔 단추가 잠기면 body 로 빠지는 브라우저 동작을 흉내 낸다. */
function dropFocusLikeBrowser() {
  const other = screen.getByRole('heading', { level: 1 })
  other.focus()
  other.blur()
  expect(document.body).toHaveFocus()
}

const FIELDS = [
  ['마감일', 'due-date'],
  ['시작일', 'start-date'],
] as const

describe('이슈 상세 마감일 DatePicker (#284)', () => {
  // native date input 회귀 방지 — shadcn 트리거만 있고 미설정이면 「없음」.
  test('native input 이 없고 DatePicker 트리거가 「없음」으로 보인다', async () => {
    const { container } = await open(null)
    expect(screen.getByTestId('due-date-trigger')).toHaveTextContent('없음')
    expect(container.querySelector('input[type="date"]')).toBeNull()
  })

  test('날짜 선택 → PATCH {dueDate} + 팝오버 닫힘 + 트리거 반영', async () => {
    const { user, patches } = await open(null)
    await user.click(screen.getByTestId('due-date-trigger'))
    const popover = await screen.findByTestId('due-date-popover')
    expect(screen.getByRole('dialog', { name: '마감일 선택' })).toBeInTheDocument()
    const day15 = [...popover.querySelectorAll<HTMLButtonElement>('[data-slot="calendar"] button[data-day]')].find(
      (b) => b.textContent?.trim() === '15',
    )!
    await user.click(day15)
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].dueDate).toMatch(/^\d{4}-\d{2}-15$/)
    expect(patches[0].clearDueDate).toBeFalsy()
    await waitFor(() => expect(screen.queryByTestId('due-date-popover')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('due-date-trigger')).toHaveTextContent('15일'))
  })

  // WP-725: API 로 들어간 해석 불가 값에도 화면 전체가 깨지지 않고, 지우기로 고칠 수 있다.
  test('해석할 수 없는 마감일이 와도 화면이 열리고 지울 수 있다', async () => {
    const { user, patches } = await open('+10000-01-01')
    expect(screen.getByTestId('due-date-trigger')).toHaveTextContent('잘못된 날짜')
    await user.click(screen.getByTestId('due-date-clear'))
    await waitFor(() => expect(patches).toEqual([{ clearDueDate: true }]))
    await waitFor(() => expect(screen.getByTestId('due-date-trigger')).toHaveTextContent('없음'))
  })

  test('마감일 설정 상태에서 지우기 → PATCH {clearDueDate: true} + 「없음」 복원 + 지우기 버튼 사라짐', async () => {
    const { user, patches } = await open('2026-06-15')
    expect(screen.getByTestId('due-date-trigger')).toHaveTextContent('2026년 6월 15일')
    await user.click(screen.getByTestId('due-date-clear'))
    await waitFor(() => expect(patches.at(-1)?.clearDueDate).toBe(true))
    await waitFor(() => expect(screen.getByTestId('due-date-trigger')).toHaveTextContent('없음'))
    expect(screen.queryByTestId('due-date-clear')).not.toBeInTheDocument()
  })

  test('마감 지난 미완료 이슈는 빨간 날짜 + 「마감 지남」, 접근 이름에도 붙는다 (WP-649)', async () => {
    await open('2020-01-15')
    const trigger = screen.getByTestId('due-date-trigger')
    expect(trigger).toHaveTextContent('2020년 1월 15일')
    expect(within(trigger).getByTestId('due-date-overdue')).toHaveTextContent('· 마감 지남')
    expect(trigger).toHaveAccessibleName('마감일 선택: 2020년 1월 15일, 마감 지남')
    expect(within(trigger).getByText('2020년 1월 15일')).toHaveClass('text-destructive')
  })

  test('먼 미래 마감은 강조하지 않고, 접근 이름에 보이는 날짜가 붙는다 (WP-649·WP-853)', async () => {
    await open('2099-01-15')
    const trigger = screen.getByTestId('due-date-trigger')
    expect(trigger).toHaveTextContent('2099년 1월 15일')
    expect(within(trigger).queryByTestId('due-date-overdue')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '마감일 선택: 2099년 1월 15일' })).toBeInTheDocument()
  })
})

// WP-3551: 키보드로 고르거나 지운 뒤 저장 중 잠금(disabled)으로 초점이 body 로 빠지면 날짜 단추로 돌아와야 한다.
describe('고르거나 지운 뒤 초점 (WP-3551)', () => {
  test.each(FIELDS)('%s 값을 키보드로 고르면 저장 뒤 초점이 날짜 단추에 있다', async (_label, prefix) => {
    const { user, releasePatch } = await openField(prefix, null, { hold: true })
    const trigger = screen.getByTestId(`${prefix}-trigger`)
    trigger.focus()
    await user.keyboard('{Enter}')
    const popover = await screen.findByTestId(`${prefix}-popover`)
    dayButton(popover, '15').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(trigger).toBeDisabled())
    releasePatch()
    await waitFor(() => expect(trigger).not.toBeDisabled())
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  test.each(FIELDS)('%s 값을 키보드로 지우면 저장 뒤 초점이 날짜 단추에 있다', async (_label, prefix) => {
    const { user, releasePatch } = await openField(prefix, '2026-06-15', { hold: true })
    const trigger = screen.getByTestId(`${prefix}-trigger`)
    const clear = screen.getByTestId(`${prefix}-clear`)
    clear.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(trigger).toBeDisabled())
    dropFocusLikeBrowser()
    releasePatch()
    await waitFor(() => expect(trigger).not.toBeDisabled())
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  test('저장에 실패해도 값은 그대로이고 초점은 날짜 단추에 있다', async () => {
    const { user, patches, releasePatch } = await open('2026-06-15', { hold: true, fail: true })
    const trigger = screen.getByTestId('due-date-trigger')
    screen.getByTestId('due-date-clear').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(patches).toHaveLength(1))
    await waitFor(() => expect(trigger).toBeDisabled())
    dropFocusLikeBrowser()
    releasePatch()
    await waitFor(() => expect(trigger).not.toBeDisabled())
    expect(trigger).toHaveTextContent('2026년 6월 15일')
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  test('저장 중 사용자가 다른 곳으로 옮긴 초점은 빼앗지 않는다', async () => {
    const { user, releasePatch } = await open(null, { hold: true })
    const trigger = screen.getByTestId('due-date-trigger')
    trigger.focus()
    await user.keyboard('{Enter}')
    dayButton(await screen.findByTestId('due-date-popover'), '15').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(trigger).toBeDisabled())
    const elsewhere = screen.getByRole('heading', { level: 1 })
    elsewhere.focus()
    releasePatch()
    await waitFor(() => expect(trigger).not.toBeDisabled())
    expect(elsewhere).toHaveFocus()
  })
})
