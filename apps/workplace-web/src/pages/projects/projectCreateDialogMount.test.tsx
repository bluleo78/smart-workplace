// @vitest-environment jsdom
// 포커스 이동을 지켜야 하는 파일이라 projectCreateValidation.test.tsx 처럼 jsdom 에서 돈다.
// 「+ 새 프로젝트」 대화상자 양식을 첫 페인트 뒤에 마운트한다(WP-2761).
// 클릭 처리 안에서 폼·입력칸을 한꺼번에 그리면 목록이 긴 화면에서 창이 늦게 뜨므로, 열린 직후에는 제목·닫기만 그리고
// 두 프레임(최대 200ms) 뒤 양식이 붙는다. 붙는 순간 포커스를 양식 첫 칸으로 옮기되, 이미 양식 안에 있는 포커스는 건드리지 않는다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import { Button } from '@/components/ui/button'
import { ProjectCreateDialog } from '@/pages/projects/components/ProjectCreateDialog'
import { renderScreen } from '@/test/renderScreen'

import { createProject } from '../../../e2e/factories/project.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'

/** 목록 화면과 같이 버튼이 open 을 켜고 대화상자가 끄는, 버튼과 대화상자만 둔 자리. */
function CreateDialogHost() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>+ 새 프로젝트</Button>
      <ProjectCreateDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

function renderHost() {
  return renderScreen(<CreateDialogHost />, {
    path: '/projects',
    handlers: [http.get('/api/v1/projects', () => HttpResponse.json(createPageResponse([createProject()])))],
  })
}

/** 열기 단추를 동기로 누른다 — `user.click` 은 안에서 타이머를 기다려 양식이 붙을 수 있어 「누른 직후」 상태를 볼 수 없다. */
async function clickOpen() {
  fireEvent.click(await screen.findByRole('button', { name: '+ 새 프로젝트' }))
}

afterEach(() => {
  vi.restoreAllMocks()
})

test('열린 직후에는 제목·닫기만 있고 양식은 첫 페인트 뒤에 붙으며, 붙으면 포커스가 양식 첫 칸으로 간다', async () => {
  renderHost()
  await clickOpen()

  // 누른 직후(같은 틱) — 창은 떠 있고 양식은 아직 없다.
  expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
  expect(screen.queryByLabelText(/^이름/)).not.toBeInTheDocument()
  expect(document.querySelector('form')).toBeNull()

  // 두 프레임(최대 200ms) 뒤 양식이 붙고, 포커스는 양식 안의 첫 단추(유형 「팀」)로 옮겨진다.
  await screen.findByLabelText(/^이름/)
  await waitFor(() => expect(screen.getByTestId('project-type-TEAM')).toHaveFocus())
  expect(document.querySelector('form')).toContainElement(document.activeElement as HTMLElement)
})

test('양식이 붙기 전에 Esc 로 닫아도 오류 없이 닫히고, 다시 열면 이름 칸이 비어 있다', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  renderHost()
  await clickOpen()
  expect(screen.queryByLabelText(/^이름/)).not.toBeInTheDocument()

  // 양식이 붙기 전(같은 틱)에 닫는다.
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '새 프로젝트' })).not.toBeInTheDocument())
  // 대기 중이던 프레임·타이머가 지나가도 닫힌 창에 양식이 새로 붙지 않는다.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250))
  })
  expect(document.querySelector('form')).toBeNull()

  await clickOpen()
  expect(await screen.findByLabelText(/^이름/)).toHaveValue('')
  expect(screen.getByLabelText(/^key \(예: WP\)/)).toHaveValue('')
  expect(errors).not.toHaveBeenCalled()
})

test('양식이 붙은 뒤 사용자가 옮긴 포커스는 되가져가지 않고 입력한 값이 유지된다', async () => {
  const { user } = renderHost()
  await clickOpen()
  const name = await screen.findByLabelText(/^이름/)
  await waitFor(() => expect(screen.getByTestId('project-type-TEAM')).toHaveFocus())

  // 사용자가 이름 칸으로 옮겨 입력 — 이미 양식 안이라 이후 다시 그려져도 첫 칸으로 되돌리지 않는다.
  await user.click(name)
  await user.paste('내 프로젝트')
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250))
  })
  expect(name).toHaveFocus()
  expect(name).toHaveValue('내 프로젝트')
})
