// 이슈를 템플릿으로 저장하는 창(WP-2356) — 채움·payload·409 표시·본문 상한.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'

import { createGate, expectBusyButton, expectReadyButton, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { renderScreen } from '@/test/renderScreen'

import { SaveAsTemplateDialog, type SaveAsTemplateIssue } from './SaveAsTemplateDialog'

const issue: SaveAsTemplateIssue = {
  title: '로그인 실패 시 안내 문구가 비어 있다',
  body: '## 재현\n1. 로그인',
  typeId: 3,
  typeName: 'Bug',
  priority: 'HIGH',
  labelIds: [5, 6],
}

function open(overrides: Partial<SaveAsTemplateIssue> = {}, handlers: RequestHandler[] = []) {
  const onOpenChange = vi.fn()
  renderScreen(<SaveAsTemplateDialog open onOpenChange={onOpenChange} projectKey="WP" issue={{ ...issue, ...overrides }} />, {
    path: '/',
    handlers,
  })
  return onOpenChange
}

test('열면 이름=제목·유형 읽기 전용·본문이 채워지고 안내 줄이 보인다', async () => {
  open()
  expect(await screen.findByLabelText('이름')).toHaveValue(issue.title)
  expect(screen.getByLabelText('유형')).toHaveAttribute('readonly')
  expect(screen.getByLabelText(/본문/)).toHaveValue(issue.body)
  expect(screen.getByText(/프로젝트 구성원 모두 쓸 수 있습니다/)).toBeInTheDocument()
})

test('60자 넘는 제목은 60자로 자르고, 본문이 null 이면 빈 본문으로 열린다', async () => {
  open({ title: '가'.repeat(80), body: null })
  expect(await screen.findByLabelText('이름')).toHaveValue('가'.repeat(60))
  expect(screen.getByLabelText(/본문/)).toHaveValue('')
})

test('체크를 끄고 저장하면 우선순위·라벨 없이 보낸다', async () => {
  const bodies: unknown[] = []
  const onOpenChange = open({}, [http.post('/api/v1/projects/WP/issue-templates', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({ id: 1 })
  })])
  const user = userEvent.setup()
  await user.click(await screen.findByLabelText('라벨·우선순위 함께 저장'))
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect(bodies[0]).toEqual({ typeId: 3, name: issue.title, body: issue.body, defaultPriority: null, labelIds: [], isDefault: false })
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
})

test('체크를 켠 채 저장하면 우선순위·라벨을 함께 보낸다', async () => {
  const bodies: unknown[] = []
  open({}, [http.post('/api/v1/projects/WP/issue-templates', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({ id: 1 })
  })])
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: '저장' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect(bodies[0]).toMatchObject({ defaultPriority: 'HIGH', labelIds: [5, 6], isDefault: false })
})

test('409 이면 서버 문구를 창 안에 보이고 닫지 않는다', async () => {
  const onOpenChange = open({}, [http.post('/api/v1/projects/WP/issue-templates', () =>
    HttpResponse.json({ message: '이 유형에 이미 있는 템플릿 이름입니다: x' }, { status: 409 }))])
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: '저장' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('이 유형에 이미 있는 템플릿 이름입니다')
  expect(onOpenChange).not.toHaveBeenCalledWith(false)
})

test('본문이 20000자를 넘으면 저장 단추가 꺼지고 안내가 보인다', async () => {
  open({ body: 'a'.repeat(20001) })
  expect(await screen.findByRole('button', { name: '저장' })).toBeDisabled()
  expect(screen.getByText(/한도/)).toBeInTheDocument()
})

// ---- 이름 칸 Enter(WP-3427) ----

/** 저장 요청 본문을 모은다. firstStatus 를 주면 첫 요청만 그 코드로 실패한다. */
async function openForEnter({ firstStatus, ...overrides }: Partial<SaveAsTemplateIssue> & { firstStatus?: number } = {}) {
  const bodies: unknown[] = []
  const onOpenChange = open(overrides, [http.post('/api/v1/projects/WP/issue-templates', async ({ request }) => {
    bodies.push(await request.json())
    if (firstStatus && bodies.length === 1) return HttpResponse.json({ message: '저장 거절' }, { status: firstStatus })
    return HttpResponse.json({ id: 1 })
  })])
  return { bodies, onOpenChange, name: await screen.findByLabelText('이름') }
}

const PAYLOAD = { typeId: 3, name: issue.title, body: issue.body, defaultPriority: 'HIGH', labelIds: [5, 6], isDefault: false }
test('이름 칸 Enter → 단추와 같은 payload 로 한 번 저장한다', async () => {
  const { bodies, onOpenChange, name } = await openForEnter()
  pressEnter(name)
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(bodies).toEqual([PAYLOAD])
})

test('같은 틱 Enter 두 번 → 한 번만 보낸다', async () => {
  const { bodies, name } = await openForEnter()
  pressEnterTwiceSameTick(name)
  await settle()
  expect(bodies).toHaveLength(1)
})

test('빈 이름·한글 확정 Enter·본문 칸 Enter 는 보내지 않는다', async () => {
  const { bodies, name } = await openForEnter()
  fireEvent.compositionStart(name)
  fireEvent.keyDown(name, { key: 'Enter', isComposing: true, keyCode: 229 })
  pressEnter(screen.getByLabelText(/본문/))
  fireEvent.change(name, { target: { value: '  ' } })
  pressEnter(name)
  await settle()
  expect(bodies).toEqual([])
})

test('본문이 20000자를 넘으면 Enter 로도 보내지 않는다', async () => {
  const { bodies, name } = await openForEnter({ body: 'a'.repeat(20001) })
  pressEnter(name)
  await settle()
  expect(bodies).toEqual([])
})

test('4xx 로 실패하면 Enter 로 다시 보낸다', async () => {
  const { bodies, name } = await openForEnter({ firstStatus: 409 })
  pressEnter(name)
  expect(await screen.findByRole('alert')).toHaveTextContent('저장 거절')
  pressEnter(name)
  await waitFor(() => expect(bodies).toEqual([PAYLOAD, PAYLOAD]))
})

// ---- 저장 중 잠금·늦게 끝난 저장(WP-3427) ----

/** 저장 응답을 붙들어 둔 채 창을 연다 — 닫아도 「다시 열기」로 같은 창을 연다. */
function openHeld(status: number) {
  const gate = createGate()
  function Harness() {
    const [isOpen, setOpen] = useState(true)
    return (
      <>
        <button onClick={() => setOpen(true)}>다시 열기</button>
        <SaveAsTemplateDialog open={isOpen} onOpenChange={setOpen} projectKey="WP" issue={issue} />
      </>
    )
  }
  let calls = 0
  const { user } = renderScreen(<Harness />, {
    handlers: [http.post('/api/v1/projects/WP/issue-templates', async () => {
      calls += 1
      await gate.opened
      return HttpResponse.json(status === 200 ? { id: 1 } : { message: '저장 거절' }, { status })
    })],
  })
  return { user, gate, calls: () => calls, save: () => screen.getByRole('button', { name: '저장' }) }
}

test('저장하는 동안 칸·체크를 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다', async () => {
  const { user, gate, save } = openHeld(409)
  await user.click(save())
  expectBusyButton(save())
  expect(screen.getByLabelText('이름')).toHaveAttribute('readonly')
  expect(screen.getByLabelText(/본문/)).toHaveAttribute('readonly')
  const withMeta = screen.getByLabelText('라벨·우선순위 함께 저장')
  await user.click(withMeta)
  expect(withMeta).toBeChecked()
  save().focus()
  gate.release()
  expect(await screen.findByRole('alert')).toHaveTextContent('저장 거절')
  expectReadyButton(save())
  expect(save()).toHaveFocus()
  expect(screen.getByLabelText('이름')).not.toHaveAttribute('readonly')
  await user.click(withMeta)
  expect(withMeta).not.toBeChecked()
})

test('저장 중 취소하고 다시 연 창은 앞 저장이 끝나도 열려 있다', async () => {
  const { user, gate, calls, save } = openHeld(200)
  await user.click(save())
  await waitFor(() => expect(calls()).toBe(1))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await user.click(screen.getByRole('button', { name: '다시 열기' }))
  gate.release()
  await settle()
  expect(screen.getByTestId('save-as-template-dialog')).toBeInTheDocument()
})
