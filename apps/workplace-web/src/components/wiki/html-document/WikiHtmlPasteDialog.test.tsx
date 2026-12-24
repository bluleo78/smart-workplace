// HTML 붙여넣기 대화상자의 Enter 제출(WP-3427) — 제목 칸 Enter 가 「만들기」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'

import { createGate, expectBusyButton, expectReadyButton, keepClosingDialogContent, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'

import { WikiHtmlPasteDialog } from './WikiHtmlPasteDialog'

const SOURCE = '<title>주간 보고</title><p>내용</p>'
const DOC = { title: '주간 보고', html: SOURCE }

/** 부모 흉내 — 닫혀도 컴포넌트는 남고 「다시 열기」로 같은 창을 다시 연다. */
function Harness({ onCreate }: { onCreate: (doc: { title: string; html: string }) => Promise<boolean> }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button onClick={() => setOpen(true)}>다시 열기</button>
      <WikiHtmlPasteDialog open={open} onOpenChange={setOpen} onCreate={onCreate} pending={false} />
    </>
  )
}

function setup(onCreate = vi.fn(async () => true)) {
  const user = userEvent.setup()
  render(<Harness onCreate={onCreate} />)
  return { user, onCreate }
}

const titleInput = () => screen.getByTestId('wiki-html-paste-title')
const sourceInput = () => screen.getByTestId('wiki-html-paste-source')
const fillSource = () => fireEvent.change(sourceInput(), { target: { value: SOURCE } })
test('제목 칸 Enter → 단추와 같은 값으로 한 번 만든다', async () => {
  const { onCreate } = setup()
  fillSource()
  pressEnter(titleInput())
  await waitFor(() => expect(screen.queryByTestId('wiki-html-paste-dialog')).not.toBeInTheDocument())
  expect(onCreate.mock.calls).toEqual([[DOC]])
})

test('같은 틱 Enter 두 번 → 한 번만 만든다', async () => {
  const { onCreate } = setup()
  fillSource()
  const input = titleInput()
  pressEnterTwiceSameTick(input)
  await settle()
  expect(onCreate).toHaveBeenCalledTimes(1)
})

test('소스가 빔·한글 확정 Enter·소스 칸 Enter 는 만들지 않는다', async () => {
  const { onCreate } = setup()
  pressEnter(titleInput())
  fillSource()
  fireEvent.compositionStart(titleInput())
  fireEvent.keyDown(titleInput(), { key: 'Enter', isComposing: true, keyCode: 229 })
  // 소스 칸 Enter 는 줄바꿈 — 기본 동작을 막지 않는다.
  expect(pressEnter(sourceInput())).toBe(true)
  await settle()
  expect(onCreate).not.toHaveBeenCalled()
})

test('onCreate 가 false 면 다시 Enter 로 보낸다', async () => {
  const { onCreate } = setup(vi.fn(async () => false))
  fillSource()
  pressEnter(titleInput())
  await settle()
  pressEnter(titleInput())
  await settle()
  expect(onCreate).toHaveBeenCalledTimes(2)
})

test('성공해 닫힌 뒤 다시 열어 Enter → 다시 만든다', async () => {
  const { user, onCreate } = setup()
  fillSource()
  pressEnter(titleInput())
  await waitFor(() => expect(screen.queryByTestId('wiki-html-paste-dialog')).not.toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: '다시 열기' }))
  fillSource()
  pressEnter(titleInput())
  await waitFor(() => expect(onCreate.mock.calls).toEqual([[DOC], [DOC]]))
})

test('Esc 로 닫히는 애니메이션 중 남은 제목 칸 Enter → 만들지 않는다', async () => {
  keepClosingDialogContent()
  const { onCreate } = setup()
  fillSource()
  const input = titleInput()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.getByTestId('wiki-html-paste-dialog')).toHaveAttribute('data-state', 'closed')
  pressEnter(input)
  await settle()
  expect(onCreate).not.toHaveBeenCalled()
})

test('만드는 동안 칸을 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다', async () => {
  const gate = createGate()
  const { user } = setup(vi.fn(async () => { await gate.opened; return false }))
  fillSource()
  const submit = screen.getByTestId('wiki-html-paste-create')
  await user.click(submit)
  expectBusyButton(submit)
  expect(titleInput()).toHaveAttribute('readonly')
  expect(sourceInput()).toHaveAttribute('readonly')
  gate.release()
  await waitFor(() => expectReadyButton(submit))
  expect(submit).toHaveFocus()
  expect(sourceInput()).not.toHaveAttribute('readonly')
})

test('만드는 중 취소하고 다시 연 창은 앞 만들기가 끝나도 열려 있다', async () => {
  const gate = createGate()
  const { user } = setup(vi.fn(async () => { await gate.opened; return true }))
  fillSource()
  await user.click(screen.getByTestId('wiki-html-paste-create'))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await user.click(screen.getByRole('button', { name: '다시 열기' }))
  gate.release()
  await settle()
  expect(screen.getByTestId('wiki-html-paste-dialog')).toBeInTheDocument()
})
