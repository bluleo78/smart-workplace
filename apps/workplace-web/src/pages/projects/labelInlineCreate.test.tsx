// 이슈 라벨 선택기에서 없는 라벨을 그 자리에서 만들기(WP-394) — 화면 테스트(WP-980, WP-1002 에서 라벨 선택기만 띄우게 바꿈).
// 만들기 행 → POST(GRAY) → 체크된 채 추가 → 닫으면 PUT 한 번, 40자 제한(WP-850), 빠른 두 번 클릭 1회 요청(WP-458),
// Enter 로 만들기·일부 겹침 중 Enter 무시, 생성 실패 안내는 요청·문구로 브라우저 없이 판정되므로
// e2e/pages/projects/label-inline-create.spec.ts 에서 옮겼다. 한글 조합 중 Enter(IME, @input)는 E2E 에 남는다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { LabelPickerPopover } from '@/components/labels/LabelPickerPopover'
import { renderScreen } from '@/test/renderScreen'
import type { LabelResponse } from '@/types/label'

import { createLabel, toLabelSummary } from '../../../e2e/factories/label.factory'

const KEY = 'WP'
const LABELS = `/api/v1/projects/${KEY}/labels`
const ISSUE_LABELS = `/api/v1/projects/${KEY}/issues/1/labels`

/**
 * 이슈 #1 의 라벨 선택기(LabelPickerPopover)만 띄운다 — 이슈 상세 「분류」 그룹이 그리는 것과 같은 props(현재 라벨 bug, 편집 가능).
 * createStatus 가 있으면 POST /labels 를 그 상태로 실패시킨다. 만든 라벨은 목록에 쌓여 재조회에도 보인다.
 */
async function openPicker({ createStatus, extra = [] }: { createStatus?: number; extra?: LabelResponse[] } = {}) {
  const bug = createLabel({ id: 1, name: 'bug', colorToken: 'RED' })
  const labels: LabelResponse[] = [bug, createLabel({ id: 2, name: 'severity:minor', colorToken: 'YELLOW' }), ...extra]
  const posts: unknown[] = []
  const puts: unknown[] = []
  const view = renderScreen(<LabelPickerPopover projectKey={KEY} issueNumber={1} current={[toLabelSummary(bug)]} />, {
    path: `/projects/${KEY}/issues/1`,
    handlers: [
      http.get(LABELS, () => HttpResponse.json(labels)),
      http.post(LABELS, async ({ request }) => {
        const body = (await request.json()) as { name: string; colorToken: 'GRAY' }
        posts.push(body)
        if (createStatus) return HttpResponse.json({ message: '프로젝트 멤버가 아닙니다' }, { status: createStatus })
        const created = createLabel({ id: 99, name: body.name, colorToken: body.colorToken, viewerCanManage: true })
        labels.push(created)
        return HttpResponse.json(created)
      }),
      http.patch(ISSUE_LABELS, async ({ request }) => {
        puts.push(await request.json())
        return HttpResponse.json([])
      }),
    ],
  })
  // 라벨 선택기를 연다 — 목록이 뜬 뒤에만 만들기를 판단한다.
  await view.user.click(screen.getByTestId('label-picker-trigger'))
  const picker = await screen.findByTestId('label-picker')
  expect(screen.getByRole('dialog', { name: '라벨 선택' })).toBeInTheDocument()
  await within(picker).findByTestId('label-option-1')
  const search = within(picker).getByLabelText('라벨 검색') as HTMLInputElement
  return { ...view, picker, search, posts, puts }
}

describe('이슈 라벨 즉석 만들기', () => {
  test('없는 이름 → 만들기(공백 뺀 이름) → POST(GRAY) → 체크된 채 추가 → 닫으면 PATCH 한 번', async () => {
    const { picker, search, posts, puts, user } = await openPicker()
    fireEvent.change(search, { target: { value: '  severity:major ' } })
    expect(within(picker).queryByText('결과 없음')).not.toBeInTheDocument()
    const create = within(picker).getByTestId('label-create-option')
    expect(create).toHaveTextContent(/^「severity:major」 라벨 만들기$/)
    await user.click(create)

    await waitFor(() => expect(posts).toEqual([{ name: 'severity:major', colorToken: 'GRAY' }]))
    await waitFor(() => expect(within(picker).getByLabelText('severity:major')).toBeChecked())
    expect(search).toHaveValue('')
    expect(within(picker).queryByTestId('label-create-option')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [99], remove: [] }]))
  })

  // WP-850: 검색어가 곧 새 라벨 이름이라 설정 화면 폼처럼 40자에서 입력이 멈춘다.
  test('라벨 이름은 40자에서 입력이 멈추고, 그 이름 그대로 만든다', async () => {
    const { search, posts, user } = await openPicker()
    await user.click(search)
    await user.paste('가'.repeat(41))
    expect(search).toHaveValue('가'.repeat(40))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(posts).toEqual([{ name: '가'.repeat(40), colorToken: 'GRAY' }]))
  })

  // WP-458: 두 번 클릭은 다시 그리기 전에 들어와 isPending 으로는 못 막는다 — 같은 틱 두 클릭에도 요청 한 번, 만든 라벨은 부착.
  test('만들기를 같은 틱에 두 번 눌러도 POST 는 한 번이고 만든 라벨이 이슈에 붙는다', async () => {
    const { picker, search, posts, puts, user } = await openPicker()
    fireEvent.change(search, { target: { value: 'infra' } })
    const create = within(picker).getByTestId('label-create-option')
    act(() => {
      create.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      create.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => expect(within(picker).getByLabelText('infra')).toBeChecked())
    expect(posts).toHaveLength(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [99], remove: [] }]))
  })

  // 겹치는 라벨이 하나도 없을 때만 Enter 로 만든다 — 「sev」로 severity:minor 를 찾는 중이면 만들기 행 클릭만.
  test('Enter 로 만들고, 일부 겹치는 라벨이 보이는 중의 Enter 는 만들지 않는다', async () => {
    const { picker, search, posts, user } = await openPicker()
    fireEvent.change(search, { target: { value: '긴급' } })
    await user.click(search)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(posts).toEqual([{ name: '긴급', colorToken: 'GRAY' }]))
    await waitFor(() => expect(within(picker).getByLabelText('긴급')).toBeChecked())

    fireEvent.change(search, { target: { value: 'sev' } })
    expect(within(picker).getByTestId('label-option-2')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(within(picker).getByTestId('label-create-option')).toHaveTextContent(/^「sev」 라벨 만들기$/)
    expect(search).toHaveValue('sev')
    expect(posts).toHaveLength(1)
  })

  // WP-1386 — 쉼표가 든 새 이름은 목록 필터(label=)에서 찾을 수 없어 막는다. 만들기 행 대신 이유를 보이고 Enter 로도 만들지 않는다.
  test('쉼표가 든 새 이름은 만들기 대신 오류를 보이고 요청하지 않는다', async () => {
    const { picker, search, posts, user } = await openPicker()
    fireEvent.change(search, { target: { value: 'a,b' } })
    expect(within(picker).getByTestId('label-create-error')).toHaveTextContent('라벨 이름에는 쉼표(,)를 쓸 수 없습니다')
    expect(within(picker).queryByTestId('label-create-option')).not.toBeInTheDocument()
    await user.click(search)
    await user.keyboard('{Enter}')
    expect(posts).toEqual([])

    // 쉼표를 빼면 다시 만들 수 있다.
    fireEvent.change(search, { target: { value: 'a-b' } })
    expect(within(picker).queryByTestId('label-create-error')).not.toBeInTheDocument()
    await user.click(within(picker).getByTestId('label-create-option'))
    await waitFor(() => expect(posts).toEqual([{ name: 'a-b', colorToken: 'GRAY' }]))
  })

  // WP-1386 — 서버 유일 제약처럼 대소문자를 무시해 이미 있는 라벨이면(쉼표 라벨 포함) 만들기 행도 쉼표 오류도 없이 그 라벨을 고른다.
  test('대소문자만 다른 이름은 이미 있는 라벨 — 기존 쉼표 라벨도 오류 없이 고른다', async () => {
    const { picker, search, posts, user } = await openPicker({ extra: [createLabel({ id: 3, name: 'A,B', colorToken: 'BLUE' })] })
    fireEvent.change(search, { target: { value: 'BUG' } })
    expect(within(picker).queryByTestId('label-create-option')).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'a,b' } })
    expect(within(picker).queryByTestId('label-create-error')).not.toBeInTheDocument()
    expect(within(picker).queryByTestId('label-create-option')).not.toBeInTheDocument()
    await user.click(within(picker).getByLabelText('A,B'))
    expect(within(picker).getByLabelText('A,B')).toBeChecked()
    expect(posts).toEqual([])
  })

  test('만들기가 실패하면 오류를 알리고 검색어를 남기며, 닫아도 라벨을 바꾸지 않는다', async () => {
    const { picker, search, puts, user } = await openPicker({ createStatus: 403 })
    fireEvent.change(search, { target: { value: 'ai-fix' } })
    await user.click(within(picker).getByTestId('label-create-option'))
    expect(await screen.findByText('프로젝트 멤버가 아닙니다')).toBeInTheDocument()
    expect(search).toHaveValue('ai-fix')
    expect(within(picker).getByTestId('label-create-option')).toBeEnabled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('label-picker')).not.toBeInTheDocument())
    expect(puts).toHaveLength(0)
  })
})

// WP-2642 — 편집기를 연 사이 다른 세션이 라벨을 붙여 current 가 바뀌어도, 닫을 때는 연 시점 대비 사용자가 바꾼 것만 보낸다.
describe('이슈 라벨 선택기 — 열어 둔 사이 current 가 바뀐 경우', () => {
  const bug = createLabel({ id: 1, name: 'bug', colorToken: 'RED' })
  const minor = createLabel({ id: 2, name: 'severity:minor', colorToken: 'YELLOW' })
  const extra = createLabel({ id: 3, name: '탐색확인', colorToken: 'BLUE' })

  /** current 를 바깥에서 바꿀 수 있게 감싼 하니스 — 「외부 갱신」 단추가 다른 세션이 3번 라벨을 붙인 뒤의 재조회를 흉내 낸다. */
  function Harness() {
    const [current, setCurrent] = useState([toLabelSummary(bug)])
    return (
      <>
        <button type="button" data-testid="external-update" onClick={() => setCurrent([toLabelSummary(bug), toLabelSummary(extra)])}>
          외부 갱신
        </button>
        <LabelPickerPopover projectKey={KEY} issueNumber={1} current={current} />
      </>
    )
  }

  async function openHarness() {
    const patches: unknown[] = []
    const view = renderScreen(<Harness />, {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(LABELS, () => HttpResponse.json([bug, minor, extra])),
        http.patch(ISSUE_LABELS, async ({ request }) => {
          patches.push(await request.json())
          return HttpResponse.json([])
        }),
      ],
    })
    await view.user.click(screen.getByTestId('label-picker-trigger'))
    const picker = await screen.findByTestId('label-picker')
    await within(picker).findByTestId('label-option-1')
    // fireEvent.click — 바깥 pointerdown 으로 팝오버가 닫히지 않게 한다.
    fireEvent.click(screen.getByTestId('external-update'))
    return { ...view, picker, patches }
  }

  test('다른 라벨을 체크해 닫으면 add 만 간다 — 그사이 붙은 라벨을 remove 하지 않는다', async () => {
    const { picker, patches, user } = await openHarness()
    await user.click(within(picker).getByLabelText('severity:minor'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(patches).toEqual([{ add: [2], remove: [] }]))
  })

  test('원래 있던 라벨만 빼고 닫으면 그 라벨만 remove 된다', async () => {
    const { picker, patches, user } = await openHarness()
    await user.click(within(picker).getByLabelText('bug'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(patches).toEqual([{ add: [], remove: [1] }]))
  })

  test('아무것도 바꾸지 않고 닫으면 요청하지 않는다', async () => {
    const { patches, user } = await openHarness()
    await user.keyboard('{Escape}')
    await new Promise((r) => setTimeout(r, 50))
    expect(patches).toEqual([])
  })
})
