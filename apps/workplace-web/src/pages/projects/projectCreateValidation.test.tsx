// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 날짜 칸·글자 수 제한·포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 프로젝트 만들기 대화상자 유효성 검사(#177·WP-465·WP-466·WP-692) — 화면 테스트(WP-971, WP-1002 에서 대화상자만 띄우게 바꿈).
// 한국어 오류 문구·공백 이름 차단·aria-invalid/aria-describedby 연결·409 를 key 칸 오류로 보이기는
// 브라우저 없이 판정되므로 e2e/pages/projects/project-create-validation.spec.ts 에서 옮겼다(그 spec 은 지웠다).
// 프로젝트 목록 화면 배선은 e2e/pages/projects/project-list.spec.ts 의 @wiring 이 지킨다.
// 닫았다 다시 열면 입력이 남지 않음(#178)과 비밀번호 관리자 메뉴 클릭에 닫히지 않음(WP-96)은
// e2e/pages/dialog-state-reset.spec.ts · dialog-password-manager.spec.ts 에서 옮겼다(WP-982).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { Button } from '@/components/ui/button'
import { ProjectCreateDialog } from '@/pages/projects/components/ProjectCreateDialog'
import { renderScreen } from '@/test/renderScreen'

import { createProject } from '../../../e2e/factories/project.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'

/** 프로젝트 목록의 「+ 새 프로젝트」 버튼과 대화상자만 둔 자리 — 목록 화면과 같이 버튼이 open 을 켜고 대화상자가 끈다. */
function CreateDialogHost() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>+ 새 프로젝트</Button>
      <ProjectCreateDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

/** 「+ 새 프로젝트」 대화상자를 띄운다. POST 는 테스트가 준다(없으면 테스트 실패 — 요청이 나가면 안 되는 테스트). */
async function openCreateDialog(post?: Parameters<typeof http.post>[1]) {
  const handlers = [http.get('/api/v1/projects', () => HttpResponse.json(createPageResponse([createProject()])))]
  if (post) handlers.push(http.post('/api/v1/projects', post))
  const view = renderScreen(<CreateDialogHost />, { path: '/projects', handlers })
  await view.user.click(await screen.findByRole('button', { name: '+ 새 프로젝트' }))
  await screen.findByRole('dialog', { name: '새 프로젝트' })
  // 양식은 첫 페인트 뒤(최대 200ms)에 붙는다(WP-2761) — 붙을 때까지 기다린 뒤 돌려준다.
  await screen.findByLabelText(/^이름/)
  return view
}

/** 첫 칸 라벨(WP-2944) — 필수 표식이 뒤에 붙어 앞부분으로 찾는다. projectListPage.test.ts 와 같은 모양. */
const KEY_LABEL = /^프로젝트 키 \(예: WP\)/

/** 입력칸 값 채우기 — 글자 하나하나는 의미가 없어 붙여넣기로 채운다. 필수 칸 라벨 끝의 별표 때문에 라벨은 앞부분으로 찾는다. */
async function fill(user: ReturnType<typeof renderScreen>['user'], label: RegExp, value: string) {
  const input = screen.getByLabelText(label)
  await user.clear(input)
  await user.click(input)
  await user.paste(value)
}

/** 입력과 aria-describedby 로 이어진 오류 요소. */
function errorOf(input: HTMLElement) {
  const id = input.getAttribute('aria-describedby')
  return id ? document.getElementById(id) : null
}

test('이름이 120자를 넘으면 Zod 영문 기본 문구 대신 한국어 오류를 보인다 (#177)', async () => {
  const { user } = await openCreateDialog()
  await fill(user, KEY_LABEL, 'TESTKEY')
  await fill(user, /^이름/, '가'.repeat(121))
  await user.click(screen.getByRole('button', { name: '생성' }))
  expect(await screen.findByText('이름은 120자 이하여야 합니다')).toBeInTheDocument()
  expect(screen.queryByText(/Too big/)).not.toBeInTheDocument()
})

test('이름이 공백뿐이면 서버 요청 없이 이름 필드에 필수 오류를 보인다 (WP-465)', async () => {
  let posted = 0
  const { user } = await openCreateDialog(() => {
    posted++
    return HttpResponse.json({ message: '공백일 수 없습니다' }, { status: 400 })
  })
  await fill(user, KEY_LABEL, 'SPACE')
  await fill(user, /^이름/, '   ')
  await user.click(screen.getByRole('button', { name: '생성' }))
  expect(await screen.findByText('이름은 필수입니다')).toBeInTheDocument()
  expect(screen.queryByText('공백일 수 없습니다')).not.toBeInTheDocument()
  expect(posted).toBe(0)
})

test('빈 값으로 생성하면 key·이름 입력이 aria-invalid·aria-describedby 로 role=alert 오류와 이어진다 (WP-466)', async () => {
  const { user } = await openCreateDialog()
  await user.click(screen.getByRole('button', { name: '생성' }))
  for (const [id, message] of [
    ['project-key', '대문자/숫자 2~10자, 첫 글자는 대문자여야 합니다'],
    ['project-name', '이름은 필수입니다'],
  ] as const) {
    const input = document.getElementById(id)!
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    const error = errorOf(input)
    expect(error).toHaveTextContent(message)
    expect(error).toHaveAttribute('role', 'alert')
  }
})

test('삭제된 프로젝트의 프로젝트 키(409)면 서버 문구가 토스트가 아닌 key 칸 오류로 보이고 창은 열려 있다 (WP-692)', async () => {
  const message = '삭제된 프로젝트가 쓰던 프로젝트 키라 다시 쓸 수 없습니다: GONE — 다른 키를 써 주세요'
  let body: unknown
  const { user } = await openCreateDialog(async ({ request }) => {
    body = await request.json()
    return HttpResponse.json({ status: 409, message }, { status: 409 })
  })
  await fill(user, KEY_LABEL, 'GONE')
  await fill(user, /^이름/, '새 프로젝트')
  await user.click(screen.getByRole('button', { name: '생성' }))

  const input = document.getElementById('project-key')!
  await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
  expect(errorOf(input)).toHaveTextContent(message)
  // 목 문구 회귀 — 서버 문구의 표기가 칸 라벨과 같은지(영문 key 가 섞이면 실패).
  expect(errorOf(input)!.textContent?.replace('GONE', '')).not.toMatch(/key/i)
  // 서버 오류 뒤 key 칸으로 포커스를 옮겨 바로 고치게 한다.
  await waitFor(() => expect(input).toHaveFocus())
  expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
  // 같은 문구가 토스트로도 뜨면 안 된다 — 대화상자 배경 뒤로 가려 읽을 수 없었다.
  expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0)
  expect(body).toMatchObject({ key: 'GONE', name: '새 프로젝트', type: 'TEAM' })

  // key 를 고치면 서버 오류가 사라진다(다시 검증).
  await fill(user, KEY_LABEL, 'NEWKEY')
  await waitFor(() => expect(input).not.toHaveAttribute('aria-invalid', 'true'))
})

// WP-2944 리뷰 후속 — 서버가 409 사유를 비워 두면 칸 아래 기본 문구가 남는데, 그 문구도 같은 폼의 라벨과 같은 표기여야 한다
// (「이미 사용 중인 key 입니다」 처럼 영문 key 가 섞이면 「프로젝트 키 (예: WP)」 아래에 언어가 갈린다).
test('409 서버 문구가 비면 칸 아래 기본 오류가 영문 key 없이 한국어로 보인다 (WP-2944 리뷰 후속)', async () => {
  const { user } = await openCreateDialog(() => HttpResponse.json({}, { status: 409 }))
  await fill(user, KEY_LABEL, 'DUPKEY')
  await fill(user, /^이름/, '새 프로젝트')
  await user.click(screen.getByRole('button', { name: '생성' }))

  const input = document.getElementById('project-key')!
  await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
  const error = errorOf(input)
  expect(error).toHaveTextContent('이미 사용 중인 프로젝트 키입니다')
  // 오류 요소 전체 텍스트로 본다 — 메시지가 span 으로 감싸여도 영문 key 가 남아 있으면 잡는다.
  expect(error?.textContent).not.toContain('key')
  // 토스트로는 뜨지 않는다 — 대화상자 배경 뒤로 가려 읽을 수 없다(WP-692 와 같은 규칙).
  expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0)
})

// #178 — 닫혀 있는 동안 폼 상태가 남아 다시 열면 이전 입력이 보이던 결함.
test('Escape 로 닫고 다시 열면 key·이름 입력이 비어 있다 (#178)', async () => {
  const { user } = await openCreateDialog()
  await fill(user, KEY_LABEL, 'MYKEY')
  await fill(user, /^이름/, '내 프로젝트')
  expect(screen.getByLabelText(KEY_LABEL)).toHaveValue('MYKEY')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '새 프로젝트' })).not.toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: '+ 새 프로젝트' }))
  await screen.findByRole('dialog', { name: '새 프로젝트' })
  // 다시 열어도 양식은 첫 페인트 뒤에 붙는다(WP-2761).
  expect(await screen.findByLabelText(KEY_LABEL)).toHaveValue('')
  expect(screen.getByLabelText(/^이름/)).toHaveValue('')
})

// WP-96 — 1Password 등은 자동완성 메뉴를 body 직속 커스텀 엘리먼트(shadow root)로 주입한다. 그 메뉴를 누르는 것은 대화상자 바깥
// pointerdown 이지만 닫으면 안 된다. 진짜 바깥(오버레이)을 누르면 여전히 닫힌다 — 같은 화면에서 양성 대조로 본다.
test('비밀번호 관리자 메뉴를 눌러도 대화상자가 닫히지 않고, 오버레이를 누르면 닫힌다 (WP-96)', async () => {
  await openCreateDialog()
  const host = document.createElement('com-1password-menu')
  const button = document.createElement('button')
  button.textContent = '1Password로 채우기'
  host.attachShadow({ mode: 'open' }).appendChild(button)
  document.body.appendChild(host)
  // Radix 는 열린 직후 다음 틱에 바깥 pointerdown 리스너를 건다.
  await new Promise((r) => setTimeout(r, 0))
  try {
    // shadow root 안 버튼 — 문서 리스너에는 host 로 리타깃돼 도착한다(composed).
    fireEvent.pointerDown(button, { composed: true })
    fireEvent.click(button, { composed: true })
    expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()

    const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement
    fireEvent.pointerDown(overlay)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '새 프로젝트' })).not.toBeInTheDocument())
  } finally {
    host.remove()
  }
})

// ───────────────────────────────────────────────────────────────────────────
// 양식을 첫 페인트 뒤에 마운트한다(WP-2761) — 원래 projectCreateDialogMount.test.tsx 였고 「파일을 잘게 나누지 않는다」에 따라 여기로 합쳤다.
// 클릭 처리 안에서 폼·입력칸을 한꺼번에 그리면 목록이 긴 화면에서 창이 늦게 뜨므로, 열린 직후에는 제목·닫기만 그리고
// 두 프레임(최대 200ms) 뒤 양식이 붙는다. 붙는 순간 포커스가 Radix 가 준 자리(창 자체·닫기 단추)에 있을 때만 양식 첫 칸으로 옮기고,
// 이미 양식 안이거나 다른 곳으로 옮겨진 포커스는 건드리지 않는다.
// ───────────────────────────────────────────────────────────────────────────

/** 위 CreateDialogHost 만 띄운다 — 목록 GET 만 받는다. */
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

describe('양식 늦게 붙이기(WP-2761)', () => {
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
    expect(screen.getByLabelText(KEY_LABEL)).toHaveValue('')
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

  test('양식이 붙기 전에 포커스가 Radix 가 준 자리 밖으로 옮겨졌으면 양식 첫 칸으로 끌어오지 않는다', async () => {
    renderHost()
    await clickOpen()
    expect(document.querySelector('form')).toBeNull()

    // 창 안의 다른 요소(안내 글)로 포커스를 옮긴다 — 닫기 단추·창 자체가 아니다.
    const description = document.querySelector<HTMLElement>('[data-slot="dialog-description"]')!
    description.tabIndex = -1
    description.focus()
    expect(description).toHaveFocus()

    await screen.findByLabelText(/^이름/)
    // 양식이 붙은 뒤 두 프레임이 더 지나가도 포커스는 옮겨 둔 자리에 그대로다.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250))
    })
    expect(description).toHaveFocus()
    expect(screen.getByTestId('project-type-TEAM')).not.toHaveFocus()
  })
})
