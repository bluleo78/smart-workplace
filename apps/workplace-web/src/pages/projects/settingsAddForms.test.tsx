// 프로젝트 설정의 추가 폼 셋(라벨·이슈 유형·프로젝트 필드) — 추가하는 동안 단추를 끄지 않고 막는다(WP-3590).
// 초점이 실제로 남는지는 브라우저만 재현해 e2e/pages/projects/project-settings-save-focus.spec.ts 가 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { CustomFieldManagement } from './components/CustomFieldManagement'
import { IssueTypeManagement } from './components/IssueTypeManagement'
import { LabelManagement } from './components/LabelManagement'

const FORMS = [
  { title: '라벨', path: 'labels', form: 'label-create-form', ui: <LabelManagement projectKey="WP" canCreate isOwner /> },
  { title: '이슈 유형', path: 'types', form: 'issue-type-create-form', ui: <IssueTypeManagement projectKey="WP" isOwner /> },
  { title: '프로젝트 필드', path: 'fields', form: 'custom-field-create-form', ui: <CustomFieldManagement projectKey="WP" isOwner /> },
]

/** 추가 요청을 붙잡는 목 — 받은 본문을 모으고, waiting 의 함수에 상태 코드를 넘기면 그때 응답한다. */
function holdPost(path: string) {
  const bodies: Record<string, unknown>[] = []
  const waiting: ((status: number) => void)[] = []
  const url = `/api/v1/projects/WP/${path}`
  const handlers = [
    http.get(url, () => HttpResponse.json([])),
    http.post(url, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>)
      const status = await new Promise<number>((resolve) => waiting.push(resolve))
      return HttpResponse.json(status === 200 ? {} : { status, message: '서버가 저장하지 못했습니다' }, { status })
    }),
  ]
  return { bodies, waiting, handlers }
}

test.each(FORMS)('$title 추가 — 저장 중에도 단추는 꺼지지 않고 한 번만 보내며, 실패하면 다시 보낼 수 있다', async ({ title, path, form, ui }) => {
  const { bodies, waiting, handlers } = holdPost(path)
  const { user } = renderScreen(ui, { path: '/projects/WP/settings', handlers })
  const view = within(await screen.findByTestId(form))
  const name = view.getByLabelText('이름')
  const add = view.getByRole('button', { name: `${title} 추가` })
  fireEvent.change(name, { target: { value: '새 항목' } })
  // 같은 틱의 두 번 — 다시 그리기 전의 두 번째 제출.
  act(() => {
    add.click()
    add.click()
  })
  await waitFor(() => expect(add).toHaveAttribute('aria-busy', 'true'))
  expect(add).toBeEnabled()
  expect(add).toHaveAttribute('aria-disabled', 'true')
  expect(name).toHaveAttribute('readonly')
  await user.click(add)
  await waitFor(() => expect(waiting).toHaveLength(1))
  expect(bodies.map((body) => body.name)).toEqual(['새 항목'])

  // 실패하면 쓴 이름이 남고 다시 보낼 수 있다.
  waiting.shift()!(500)
  expect(await screen.findByText('서버가 저장하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(add).not.toHaveAttribute('aria-disabled'))
  expect(name).toHaveValue('새 항목')
  await user.click(add)
  await waitFor(() => expect(waiting).toHaveLength(1))
  waiting.shift()!(200)
  await waitFor(() => expect(name).toHaveValue(''))
  expect(bodies.map((body) => body.name)).toEqual(['새 항목', '새 항목'])

  // 추가한 뒤 Enter 를 계속 누르고 있어도 빈 이름을 다시 보내려 하지 않는다.
  expect(fireEvent.keyDown(name, { key: 'Enter', repeat: true })).toBe(false)
})

test('프로젝트 필드 추가 — 저장 중에는 타입 선택과 옵션 칸도 잠근다(WP-3590)', async () => {
  const { bodies, waiting, handlers } = holdPost('fields')
  const { user } = renderScreen(<CustomFieldManagement projectKey="WP" isOwner />, { path: '/projects/WP/settings', handlers })
  const view = within(await screen.findByTestId('custom-field-create-form'))
  const name = view.getByLabelText('이름')
  const type = view.getByRole('combobox', { name: '타입' })
  // Radix Select 는 jsdom 에 없는 포인터 캡처를 쓰므로 키보드로 열고 고른다.
  const pickSelectType = async () => {
    type.focus()
    await user.keyboard('{Enter}')
    ;(await screen.findByTestId('cf-type-option-SELECT')).focus()
    await user.keyboard('{Enter}')
  }
  await pickSelectType()
  const options = await view.findByLabelText('옵션 (콤마 구분)')
  fireEvent.change(name, { target: { value: '새 항목' } })
  fireEvent.change(options, { target: { value: 'a, b' } })
  await user.click(view.getByRole('button', { name: '프로젝트 필드 추가' }))

  await waitFor(() => expect(waiting).toHaveLength(1))
  expect(bodies).toEqual([{ name: '새 항목', type: 'SELECT', options: ['a', 'b'] }])
  expect(options).toHaveAttribute('readonly')
  // 선택 칸은 초점을 잃지 않게 disabled 대신 aria-disabled 로 잠그고 목록을 열지 않는다.
  expect(type).toBeEnabled()
  expect(type).toHaveAttribute('aria-disabled', 'true')
  fireEvent.keyDown(type, { key: 'Enter' })
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  // 옵션 칸에서 누르고 있는 Enter 의 반복 입력은 제출이 되지 않는다.
  expect(fireEvent.keyDown(options, { key: 'Enter', repeat: true })).toBe(false)

  waiting.shift()!(200)
  await waitFor(() => expect(name).toHaveValue(''))
  // 단추로 추가했으면 초점은 단추에 그대로 있다.
  expect(view.getByRole('button', { name: '프로젝트 필드 추가' })).toHaveFocus()

  // 옵션 칸에서 Enter 로 추가하면 그 칸이 사라지므로 초점을 「이름」 칸으로 옮긴다.
  await pickSelectType()
  fireEvent.change(name, { target: { value: '둘째' } })
  await user.click(await view.findByLabelText('옵션 (콤마 구분)'))
  await user.paste('c')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(waiting).toHaveLength(1))
  waiting.shift()!(200)
  await waitFor(() => expect(view.queryByLabelText('옵션 (콤마 구분)')).not.toBeInTheDocument())
  expect(name).toHaveFocus()
})

test.each([
  { ...FORMS[0], picks: [{ group: '라벨 색상', name: '빨강' }] },
  { ...FORMS[1], picks: [{ group: '유형 색상', name: '빨강' }, { group: '유형 아이콘', name: null }] },
])('$title 추가 — 저장 중에는 색상·아이콘 고르기도 잠근다(WP-3590)', async ({ title, path, form, ui, picks }) => {
  const { waiting, handlers } = holdPost(path)
  const { user } = renderScreen(ui, { path: '/projects/WP/settings', handlers })
  const view = within(await screen.findByTestId(form))
  // 고르지 않은 견본 하나씩 — 아이콘은 이름 대신 마지막 것을 쓴다.
  const buttons = picks.map(({ group, name }) => {
    const box = within(view.getByRole('group', { name: group }))
    return name ? box.getByRole('button', { name }) : box.getAllByRole('button').at(-1)!
  })
  fireEvent.change(view.getByLabelText('이름'), { target: { value: '새 항목' } })
  await user.click(view.getByRole('button', { name: `${title} 추가` }))
  await waitFor(() => expect(waiting).toHaveLength(1))
  for (const button of buttons) {
    // 초점을 잃지 않게 끄지 않고 알리기만 한다.
    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await user.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'false')
  }

  waiting.shift()!(500)
  await waitFor(() => expect(buttons[0]).not.toHaveAttribute('aria-disabled'))
  for (const button of buttons) {
    await user.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'true')
  }
})

// 쉼표 든 이름은 애초에 보낼 수 없는 값이라, 저장 중 막기(aria-disabled)와 달리 단추를 끈 채로 둔다.
test('라벨 이름에 쉼표가 있으면 추가 단추는 꺼진 채다(WP-3590)', async () => {
  renderScreen(<LabelManagement projectKey="WP" canCreate isOwner />, {
    path: '/projects/WP/settings',
    handlers: [http.get('/api/v1/projects/WP/labels', () => HttpResponse.json([]))],
  })
  const view = within(await screen.findByTestId('label-create-form'))
  fireEvent.change(view.getByLabelText('이름'), { target: { value: '가,나' } })
  expect(view.getByRole('button', { name: '라벨 추가' })).toBeDisabled()
})
