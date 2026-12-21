// 설정 › 역할 목록·상세(/settings/roles, /settings/roles/:id) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 할당된 역할 삭제 400 사유 토스트(#678), 커스텀 역할 편집 가능(#185), 설명 255자 초과 안내·전송 차단(WP-570)은
// 응답 → 화면, 입력 → 검증이라 브라우저 없이 판정되므로 e2e/pages/admin/role-list.spec.ts · role-detail.spec.ts 에서 옮겼다.
// E2E 에 남는 것: 삭제 성공 배선(role-list @wiring), 역할 이름 링크 키보드 진입(@input, WP-1555), 시스템 역할 잠금 배선(role-detail @wiring).
// 목록·상세 페이지 컴포넌트를 renderScreen 으로 띄운다(상세는 useParams 를 위해 라우트 패턴으로 감싼다).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test, vi } from 'vitest'

import { useAdminActions } from '@/hooks/useAdminActions'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { renderScreen } from '@/test/renderScreen'

import { createPermissions, createRoleDetail } from '../../../e2e/factories/admin.factory'
import { createRole } from '../../../e2e/factories/auth.factory'
import RoleDetailPage from './RoleDetailPage'
import RoleListPage from './RoleListPage'

// 행마다 달린 DeleteConfirmDialog 의 렌더 횟수를 센다 — 실제 컴포넌트를 그대로 그리되 호출 수만 센다(WP-2622).
const { deleteDialogRenders } = vi.hoisted(() => ({ deleteDialogRenders: vi.fn() }))
vi.mock('@/components/ui/delete-confirm-dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/delete-confirm-dialog')>()
  return {
    ...actual,
    DeleteConfirmDialog: (props: React.ComponentProps<typeof actual.DeleteConfirmDialog>) => {
      deleteDialogRenders()
      return actual.DeleteConfirmDialog(props)
    },
  }
})

const ROLES = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
  createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
]

test('사용자에게 할당된 역할을 지우려 하면 서버 400 사유를 토스트로 보이고 목록에 남긴다 (#678)', async () => {
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', () => HttpResponse.json(ROLES)),
      http.delete('/api/v1/roles/3', () =>
        HttpResponse.json({ message: '1명의 사용자에게 할당된 역할은 삭제할 수 없습니다: EDITOR' }, { status: 400 }),
      ),
    ],
  })
  await user.click(await screen.findByRole('button', { name: 'EDITOR 역할 삭제' }))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))

  expect(await screen.findByText('1명의 사용자에게 할당된 역할은 삭제할 수 없습니다: EDITOR')).toBeInTheDocument()
  // 확인창이 닫힌 뒤(열려 있는 동안 표는 aria-hidden) 행이 그대로인지 본다.
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  // 행은 버튼이 아니라 이름 링크가 상세 진입점이다(WP-1555) — 링크로 행이 남았는지 본다.
  expect(screen.getByRole('link', { name: 'EDITOR' })).toBeInTheDocument()
})

test('역할 추가 409 오류는 이름을 고치면 사라지고, 칸 검증에 막힌 재제출에도 되살아나지 않는다 (WP-1558)', async () => {
  const posts: unknown[] = []
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', () => HttpResponse.json(ROLES)),
      http.post('/api/v1/roles', async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json({ message: '이미 존재하는 역할 이름입니다: ADMIN' }, { status: 409 })
      }),
    ],
  })
  await user.click(await screen.findByRole('button', { name: '역할 추가' }))
  const dialog = await screen.findByRole('dialog', { name: '새 역할 생성' })
  const name = within(dialog).getByLabelText('역할 이름')
  await user.click(name)
  await user.paste('ADMIN')
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  expect(await within(dialog).findByText('이미 존재하는 역할 이름입니다: ADMIN')).toBeInTheDocument()

  // 제출 전, 이름을 고치기만 해도 옛 서버 오류가 사라진다.
  await user.click(name)
  await user.paste('_X')
  expect(within(dialog).queryByText('이미 존재하는 역할 이름입니다: ADMIN')).not.toBeInTheDocument()

  // 51자로 바꿔 생성 — 클라이언트 검증이 막아 칸 오류만 보이고 요청은 더 나가지 않는다.
  await user.clear(name)
  await user.paste('A'.repeat(51))
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  expect(await within(dialog).findByText('역할 이름은 50자 이하여야 합니다')).toBeInTheDocument()
  expect(within(dialog).queryByText('이미 존재하는 역할 이름입니다: ADMIN')).not.toBeInTheDocument()
  expect(posts).toHaveLength(1)
})

// 다이얼로그 열림 상태를 페이지가 들면 「역할 추가」 클릭이 행 전체(행마다 DeleteConfirmDialog)를 다시 그려 행 수에 비례해 느려진다(WP-2622).
// 상태를 작은 컴포넌트가 들어 목록 행은 그대로 둔다.
test('roleList_openCreateDialog_doesNotRerenderRows — 역할 추가를 눌러 다이얼로그를 열어도 목록 행을 다시 그리지 않는다 (WP-2622)', async () => {
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [http.get('/api/v1/roles', () => HttpResponse.json(ROLES))],
  })
  await screen.findByRole('button', { name: 'EDITOR 역할 삭제' })
  // 첫 조회가 끝나 표가 다시 불러오는 중(aria-busy)이 아닐 때까지 기다린 뒤 센다
  await waitFor(() => expect(screen.getByRole('table', { name: '역할 목록' })).not.toHaveAttribute('aria-busy'))
  deleteDialogRenders.mockClear()

  await user.click(screen.getByRole('button', { name: '역할 추가' }))
  await screen.findByRole('dialog', { name: '새 역할 생성' })

  expect(deleteDialogRenders).not.toHaveBeenCalled()
})

/** 역할 목록을 띄운다 — USER·ADMIN(시스템)·EDITOR(커스텀). */
function renderRoleList() {
  return renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [http.get('/api/v1/roles', () => HttpResponse.json(ROLES))],
  })
}

test('역할 행은 버튼이 아니고 이름 링크가 상세로 간다 (WP-1555)', async () => {
  renderRoleList()
  const link = await screen.findByRole('link', { name: 'EDITOR' })
  const row = screen.getByTestId('role-row-3')
  expect(row).not.toHaveAttribute('role')
  expect(row).not.toHaveAttribute('tabindex')
  expect(link.getAttribute('href')).toMatch(/\/settings\/roles\/3$/)
  expect(screen.getByRole('link', { name: 'USER' })).toBeInTheDocument()
})

test('삭제 버튼 Enter 는 확인창을 열고 이동하지 않는다 (WP-1555)', async () => {
  const { user, location } = renderRoleList()
  const del = await screen.findByRole('button', { name: 'EDITOR 역할 삭제' })
  del.focus()
  await user.keyboard('{Enter}')

  const dialog = await screen.findByRole('alertdialog')
  expect(location()).toBe('/settings/roles')
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  expect(location()).toBe('/settings/roles')
})

// 한 번의 클릭이 history 항목을 정확히 하나만 늘리는지(이중 이동 방지) 본다.
test('행 빈 곳 클릭은 상세로 한 번 이동한다 (WP-1555)', async () => {
  const { user, location } = renderRoleList()
  await screen.findByRole('link', { name: 'EDITOR' })
  // 설명은 모바일 줄과 설명 열 두 곳에 있다 — 설명 열(마지막)을 누른다.
  const descriptions = within(screen.getByTestId('role-row-3')).getAllByText('편집자')
  const before = window.history.length
  await user.click(descriptions[descriptions.length - 1])
  expect(location()).toBe('/settings/roles/3')
  expect(window.history.length - before).toBe(1)
})

test('이름 링크 클릭은 행 클릭과 겹치지 않고 상세로 한 번 이동한다 (WP-1555)', async () => {
  const { user, location } = renderRoleList()
  const link = await screen.findByRole('link', { name: 'EDITOR' })
  const before = window.history.length
  await user.click(link)
  expect(location()).toBe('/settings/roles/3')
  expect(window.history.length - before).toBe(1)
})

/** 역할 상세를 띄운다 — 커스텀 역할(EDITOR). 역할 정보 PUT 횟수를 센다. */
function renderCustomRoleDetail() {
  const puts: unknown[] = []
  const view = renderScreen(
    <Routes>
      <Route path="/settings/roles/:id" element={<RoleDetailPage />} />
    </Routes>,
    {
      path: '/settings/roles/3',
      auth: { isAdmin: true },
      handlers: [
        http.get('/api/v1/roles/3', () =>
          HttpResponse.json(createRoleDetail({ id: 3, name: 'EDITOR', description: '편집자 역할', isSystem: false })),
        ),
        http.get('/api/v1/permissions', () => HttpResponse.json(createPermissions())),
        http.put('/api/v1/roles/3', async ({ request }) => {
          puts.push(await request.json())
          return HttpResponse.json({})
        }),
      ],
    },
  )
  return { ...view, puts }
}

test('커스텀 역할 상세는 역할 이름·설명·저장이 모두 편집 가능하다 (#185)', async () => {
  renderCustomRoleDetail()
  expect(await screen.findByRole('textbox', { name: '역할 이름' })).toBeEnabled()
  expect(screen.getByRole('textbox', { name: '설명' })).toBeEnabled()
  // name 은 전체 일치라 「권한 저장」 버튼과 구분된다.
  expect(screen.getByRole('button', { name: '저장' })).toBeEnabled()
  expect(screen.queryByText('시스템 역할은 이름·설명·권한을 수정할 수 없습니다.')).not.toBeInTheDocument()
})

test('커스텀 역할 설명이 255자를 넘으면 칸 아래 한국어 안내가 뜨고 저장 요청을 보내지 않는다 (WP-570)', async () => {
  const { user, puts } = renderCustomRoleDetail()
  const description = await screen.findByRole('textbox', { name: '설명' })
  await user.clear(description)
  await user.click(description)
  await user.paste('x'.repeat(256))
  await user.click(screen.getByRole('button', { name: '저장' }))

  expect(await screen.findByText('역할 설명은 255자까지 쓸 수 있습니다', { exact: false })).toBeInTheDocument()
  await waitFor(() => expect(puts).toEqual([]))
})

// 조회 실패를 빈 목록으로 그리면 「역할이 없습니다」로 읽혀 역할이 사라진 것처럼 보인다 — 표 안 오류 안내로 구분한다(WP-2573).
test('목록 조회가 실패하면 표에 오류 안내와 다시 시도를 보이고 빈 문구는 숨긴다 — 다시 시도 성공이면 목록 (WP-2573)', async () => {
  let fail = true
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [http.get('/api/v1/roles', () => (fail ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(ROLES)))],
  })
  const table = await screen.findByRole('table', { name: '역할 목록' })
  expect(await within(table).findByText('역할을 불러오지 못했습니다')).toBeInTheDocument()
  expect(within(table).queryByText('역할이 없습니다.')).not.toBeInTheDocument()
  // 첫 조회 실패에도 토스트가 실패 한 번에 하나 뜬다(고정 id 중복 방지 자체는 StrictMode 가 없어 여기서 증명하지 않는다)
  expect(await screen.findAllByText('역할 목록을 불러오는데 실패했습니다.')).toHaveLength(1)
  fail = false
  await user.click(within(table).getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByRole('link', { name: 'EDITOR' })).toBeInTheDocument()
  expect(screen.queryByText('역할을 불러오지 못했습니다')).not.toBeInTheDocument()
  // 오류 행이 사라져도 초점이 body 로 빠지지 않고 첫 역할 이름 링크로 간다
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'USER' })))
  // 성공한 목록과 모순되는 앞 실패 토스트는 닫힌다
  await waitFor(() => expect(screen.queryByText('역할 목록을 불러오는데 실패했습니다.')).not.toBeInTheDocument())
})

test('다시 시도가 0건으로 성공하면 초점이 「역할 추가」 단추로 간다 (WP-2573)', async () => {
  let fail = true
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [http.get('/api/v1/roles', () => (fail ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json([])))],
  })
  const table = await screen.findByRole('table', { name: '역할 목록' })
  await within(table).findByText('역할을 불러오지 못했습니다')
  fail = false
  await user.click(within(table).getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByText('역할이 없습니다.')).toBeInTheDocument()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '역할 추가' })))
})

test('먼저 낸 조회의 늦은 응답은 뒤에 낸 조회 결과를 덮지 않는다 (WP-2573)', async () => {
  let gets = 0
  const first = gate()
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', async () => {
        gets += 1
        if (gets === 1) {
          await first.promise
          return HttpResponse.json([ROLES[0]])
        }
        return HttpResponse.json(ROLES)
      }),
      http.post('/api/v1/roles', () => HttpResponse.json(ROLES[2], { status: 201 })),
    ],
  })
  // 첫 조회가 끝나기 전에 역할을 만들어 두 번째 조회를 낸다
  await user.click(await screen.findByRole('button', { name: '역할 추가' }))
  const dialog = await screen.findByRole('dialog', { name: '새 역할 생성' })
  await user.click(within(dialog).getByLabelText('역할 이름'))
  await user.paste('EDITOR')
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  expect(await screen.findByRole('link', { name: 'EDITOR' })).toBeInTheDocument()
  // 늦게 온 첫 응답(USER 하나)은 버린다
  first.release()
  await waitFor(() => expect(gets).toBe(2))
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.getByRole('link', { name: 'EDITOR' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'ADMIN' })).toBeInTheDocument()
})

test('다시 시도도 실패하면 안내가 남고 빈 문구는 나오지 않는다 — 다시 부르는 동안에도 안내·초점이 남는다 (WP-2573)', async () => {
  let calls = 0
  const second = gate()
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', async () => {
        calls += 1
        if (calls === 2) await second.promise
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      }),
    ],
  })
  const table = await screen.findByRole('table', { name: '역할 목록' })
  await within(table).findByText('역할을 불러오지 못했습니다')
  await clickRetryAndExpectErrorKept(user, 'role-list-error', () => calls)
  second.release()
  await waitFor(() => expect(within(table).getByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-busy'))
  expect(within(table).getByText('역할을 불러오지 못했습니다')).toBeInTheDocument()
  expect(within(table).queryByText('역할이 없습니다.')).not.toBeInTheDocument()
})

test('조회가 성공했는데 0건이면 빈 문구만 보인다 (WP-2573)', async () => {
  renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [http.get('/api/v1/roles', () => HttpResponse.json([]))],
  })
  expect(await screen.findByText('역할이 없습니다.')).toBeInTheDocument()
  expect(screen.queryByText('역할을 불러오지 못했습니다')).not.toBeInTheDocument()
})

test('목록이 보이는 상태에서 삭제 뒤 다시 불러오기가 실패하면 목록을 그대로 둔다 (WP-2573)', async () => {
  let gets = 0
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', () => {
        gets += 1
        return gets === 1 ? HttpResponse.json(ROLES) : HttpResponse.json({ message: 'x' }, { status: 500 })
      }),
      http.delete('/api/v1/roles/3', () => new HttpResponse(null, { status: 204 })),
    ],
  })
  await user.click(await screen.findByRole('button', { name: 'EDITOR 역할 삭제' }))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
  expect(await screen.findByText('역할 목록을 불러오는데 실패했습니다.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'USER' })).toBeInTheDocument()
  expect(screen.queryByText('역할을 불러오지 못했습니다')).not.toBeInTheDocument()
})

// 삭제·생성 뒤 다시 불러오는 동안 보이던 목록을 스켈레톤으로 갈아 끼우면 깜박이고, 초점이 있던 삭제 단추가 사라져 body 로 빠진다(WP-2577).
test('역할을 만든 뒤 다시 불러오는 동안 기존 행이 그대로 보이고 스켈레톤이 나오지 않는다 (WP-2577)', async () => {
  let gets = 0
  const second = gate()
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', async () => {
        gets += 1
        if (gets === 2) {
          await second.promise
          return HttpResponse.json([...ROLES, createRole({ id: 9, name: 'NEW', isSystem: false })])
        }
        return HttpResponse.json(ROLES)
      }),
      http.post('/api/v1/roles', () => HttpResponse.json(ROLES[2], { status: 201 })),
    ],
  })
  await screen.findByRole('link', { name: 'EDITOR' })
  await user.click(screen.getByRole('button', { name: '역할 추가' }))
  const dialog = await screen.findByRole('dialog', { name: '새 역할 생성' })
  await user.click(within(dialog).getByLabelText('역할 이름'))
  await user.paste('NEW')
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  // 두 번째 조회가 붙잡힌 동안 — 생성은 끝났고 목록 재조회가 진행 중이다
  await waitFor(() => expect(gets).toBe(2))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  const table = screen.getByRole('table', { name: '역할 목록' })
  expect(within(table).getByRole('link', { name: 'EDITOR' })).toBeInTheDocument()
  expect(table.querySelector('[data-slot="skeleton"]')).toBeNull()
  second.release()
  // 다시 불러온 목록(NEW 포함)으로 바뀐 뒤에도 스켈레톤이 없다
  expect(await within(table).findByRole('link', { name: 'NEW' })).toBeInTheDocument()
  expect(table.querySelector('[data-slot="skeleton"]')).toBeNull()
})

test('역할을 지우면 다시 불러오기가 끝나기 전에도 그 행이 바로 빠진다 (WP-2577)', async () => {
  let gets = 0
  const second = gate()
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', async () => {
        gets += 1
        if (gets === 2) await second.promise
        return HttpResponse.json(gets === 1 ? ROLES : ROLES.slice(0, 2))
      }),
      http.delete('/api/v1/roles/3', () => new HttpResponse(null, { status: 204 })),
    ],
  })
  await deleteRoleByClick(user, 'EDITOR')
  await waitFor(() => expect(gets).toBe(2))
  await waitFor(() => expect(screen.queryByRole('link', { name: 'EDITOR' })).not.toBeInTheDocument())
  expect(screen.getByRole('link', { name: 'USER' })).toBeInTheDocument()
  const table = screen.getByRole('table', { name: '역할 목록' })
  expect(table).toHaveAttribute('aria-busy', 'true')
  second.release()
  // 붙잡은 다시 불러오기가 끝날 때까지 기다린다 — 테스트가 끝난 뒤 풀리면 act() 경고·다음 테스트 오염이 난다(WP-2577 리뷰 후속)
  await waitFor(() => expect(table).not.toHaveAttribute('aria-busy'))
  expect(gets).toBe(2)
  expect(within(table).getByRole('link', { name: 'ADMIN' })).toBeInTheDocument()
  expect(within(table).queryByRole('link', { name: 'EDITOR' })).not.toBeInTheDocument()
})

test('역할을 만들면 다시 불러오기가 끝나기 전에도 새 역할이 바로 목록에 보이고 표가 진행 중으로 표시된다 (WP-2577 리뷰 후속)', async () => {
  let gets = 0
  const second = gate()
  const NEW = createRole({ id: 9, name: 'NEW', isSystem: false })
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', async () => {
        gets += 1
        if (gets === 2) {
          await second.promise
          return HttpResponse.json([...ROLES, NEW])
        }
        return HttpResponse.json(ROLES)
      }),
      http.post('/api/v1/roles', () => HttpResponse.json(NEW, { status: 201 })),
    ],
  })
  await screen.findByRole('link', { name: 'EDITOR' })
  await user.click(screen.getByRole('button', { name: '역할 추가' }))
  const dialog = await screen.findByRole('dialog', { name: '새 역할 생성' })
  await user.click(within(dialog).getByLabelText('역할 이름'))
  await user.paste('NEW')
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  await waitFor(() => expect(gets).toBe(2))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  const table = screen.getByRole('table', { name: '역할 목록' })
  // 다시 불러오기가 붙잡힌 동안에도 만든 역할이 보이고, 표는 진행 중이다
  expect(within(table).getByRole('link', { name: 'NEW' })).toBeInTheDocument()
  expect(table).toHaveAttribute('aria-busy', 'true')
  second.release()
  await waitFor(() => expect(table).not.toHaveAttribute('aria-busy'))
  // 다시 불러온 목록에도 NEW 는 한 번만 있다
  expect(within(table).getAllByRole('link', { name: 'NEW' })).toHaveLength(1)
})

test('목록 조회가 실패한 채로 역할을 만들면 새 역할만 있는 목록 대신 표 안 오류 안내가 그대로 남는다 (WP-2577 리뷰 후속)', async () => {
  let gets = 0
  const { user } = renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', () => {
        gets += 1
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      }),
      http.post('/api/v1/roles', () => HttpResponse.json(createRole({ id: 9, name: 'NEW', isSystem: false }), { status: 201 })),
    ],
  })
  const table = await screen.findByRole('table', { name: '역할 목록' })
  expect(await within(table).findByText('역할을 불러오지 못했습니다')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '역할 추가' }))
  const dialog = await screen.findByRole('dialog', { name: '새 역할 생성' })
  await user.click(within(dialog).getByLabelText('역할 이름'))
  await user.paste('NEW')
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  await waitFor(() => expect(gets).toBe(2))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(within(table).getByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-busy'))
  expect(within(table).getByText('역할을 불러오지 못했습니다')).toBeInTheDocument()
  expect(within(table).queryByRole('link', { name: 'NEW' })).not.toBeInTheDocument()
})

/** 커스텀 역할 둘(EDITOR·VIEWER)을 둔 목록 — 삭제하면 두 번째 조회부터 지운 역할을 뺀다. */
function renderTwoCustomRoles(deleteId: number) {
  const all = [
    ...ROLES.slice(0, 2),
    createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
    createRole({ id: 4, name: 'VIEWER', description: '열람자', isSystem: false }),
  ]
  let deleted = false
  return renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/roles', () => HttpResponse.json(deleted ? all.filter((r) => r.id !== deleteId) : all)),
      http.delete('/api/v1/roles/:id', () => {
        deleted = true
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
}

async function deleteRoleByClick(user: ReturnType<typeof renderScreen>['user'], name: string) {
  const del = await screen.findByRole('button', { name: `${name} 역할 삭제` })
  await user.click(del)
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
}

test('역할을 지우면 초점이 같은 자리의 다음 행 이름 링크로 간다 (WP-2577)', async () => {
  const { user } = renderTwoCustomRoles(3)
  await deleteRoleByClick(user, 'EDITOR')
  await waitFor(() => expect(screen.queryByRole('link', { name: 'EDITOR' })).not.toBeInTheDocument())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'VIEWER' })))
})

test('마지막 행을 지우면 초점이 앞 행 이름 링크로 간다 (WP-2577)', async () => {
  const { user } = renderTwoCustomRoles(4)
  await deleteRoleByClick(user, 'VIEWER')
  await waitFor(() => expect(screen.queryByRole('link', { name: 'VIEWER' })).not.toBeInTheDocument())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'EDITOR' })))
})

test('역할 목록 표의 마지막 열 머리는 스크린 리더용 이름 「작업」을 갖는다 (WP-2861)', async () => {
  renderScreen(<RoleListPage />, {
    path: '/settings/roles',
    auth: { isAdmin: true },
    handlers: [http.get('/api/v1/roles', () => HttpResponse.json(ROLES))],
  })
  const table = await screen.findByRole('table', { name: '역할 목록' })
  await screen.findByRole('link', { name: 'EDITOR' })
  const heads = within(table).getAllByRole('columnheader')
  expect(heads.map((h) => h.textContent)).toEqual(['이름', '유형', '설명', '작업'])
  expect(within(heads[3]).getByText('작업')).toHaveClass('sr-only')
  // 글자만이 아니라 보조 기술이 읽는 열 이름으로도 확인한다 — aria-hidden 등으로 가려지면 실패하게
  expect(within(table).getByRole('columnheader', { name: '작업' })).toBe(heads[3])
})

// ---- WP-3109 — 쓰기 단추를 서버 API 권한대로 보인다(권한 없는 단추는 비활성이 아니라 보이지 않는다) ----

/** 일반 사용자 + 주어진 권한으로 역할 목록을 연다. 내 권한 조회가 끝난 신호(permsDone)를 함께 준다. */
function renderListWith(permissions: string[]) {
  const view = renderScreen(<><RoleListPage /><ActionsReadyProbe /></>, {
    path: '/settings/roles',
    auth: { isAdmin: false },
    handlers: [
      myPermissionsHandler(permissions),
      http.get('/api/v1/roles', () => HttpResponse.json(ROLES)),
    ],
  })
  return view
}

/**
 * 권한 판정 완료 신호 — 화면과 같은 훅(같은 쿼리)을 읽는 곁다리. 판정이 끝나야(isLoading 해제) 표식이 생긴다.
 * 같은 쿼리를 보므로 표식이 보일 때 화면도 같은 판정으로 그려져 있어, 「없음」 단언이 로딩 중 거짓 통과가 되지 않는다.
 */
function ActionsReadyProbe() {
  const { isLoading } = useAdminActions()
  return isLoading ? null : <span data-testid="actions-ready" />
}

/** 판정 완료 표식을 기다린다. */
async function settleActions() {
  await screen.findByTestId('actions-ready')
}

test('role:read 만 있으면 목록은 열리고 「역할 추가」·삭제 단추·「작업」 열이 없다 (WP-3109)', async () => {
  renderListWith(['role:read'])
  await screen.findByRole('link', { name: 'EDITOR' })
  await settleActions()
  expect(screen.queryByRole('button', { name: '역할 추가' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'EDITOR 역할 삭제' })).not.toBeInTheDocument()
  const heads = within(screen.getByRole('table', { name: '역할 목록' })).getAllByRole('columnheader')
  expect(heads.map((h) => h.textContent)).toEqual(['이름', '유형', '설명'])
})

test('role:write 가 있으면 「역할 추가」, role:delete 가 있으면 삭제 단추가 보인다 (WP-3109)', async () => {
  renderListWith(['role:read', 'role:write'])
  expect(await screen.findByRole('button', { name: '역할 추가' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'EDITOR 역할 삭제' })).not.toBeInTheDocument()
})

test('role:delete 만 더하면 삭제 단추와 「작업」 열이 보이고 「역할 추가」는 없다 (WP-3109)', async () => {
  renderListWith(['role:read', 'role:delete'])
  expect(await screen.findByRole('button', { name: 'EDITOR 역할 삭제' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '역할 추가' })).not.toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument()
})

/** 커스텀 역할 상세를 일반 사용자 + 권한으로 연다. 권한 카탈로그 조회 수·저장 본문을 센다. */
function renderDetailWith(permissions: string[], opts: { isSystem?: boolean; permsGate?: Promise<void>; catalogFails?: () => boolean; hasThisRole?: boolean } = {}) {
  const calls = { permGets: 0, catalogGets: 0, rolePuts: [] as unknown[], permissionPuts: [] as unknown[] }
  const view = renderScreen(
    <>
      <Routes>
        <Route path="/settings/roles/:id" element={<RoleDetailPage />} />
      </Routes>
      <ActionsReadyProbe />
    </>,
    {
      path: '/settings/roles/3',
      // hasThisRole — 내가 이 역할(id 3)을 가진 경우(저장 뒤 내 권한 재조회 여부가 갈린다)
      auth: { isAdmin: false, roles: opts.hasThisRole ? [{ id: 3, name: 'EDITOR', description: null, isSystem: false }] : [] },
      handlers: [
        http.get('/api/v1/auth/me/permissions', async () => {
          calls.permGets += 1
          await opts.permsGate
          return HttpResponse.json(permissions)
        }),
        http.get('/api/v1/roles/3', () =>
          HttpResponse.json(createRoleDetail({ id: 3, name: 'EDITOR', description: '편집자 역할', isSystem: opts.isSystem ?? false })),
        ),
        http.get('/api/v1/permissions', () => {
          calls.catalogGets += 1
          if (opts.catalogFails?.()) return HttpResponse.json({}, { status: 500 })
          return HttpResponse.json(createPermissions())
        }),
        http.put('/api/v1/roles/3', async ({ request }) => {
          calls.rolePuts.push(await request.json())
          return HttpResponse.json({})
        }),
        http.put('/api/v1/roles/3/permissions', async ({ request }) => {
          calls.permissionPuts.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    },
  )
  return { ...view, calls }
}

test('role:read 만 있으면 상세는 읽기 전용이다 — 저장·권한 저장·체크박스가 없고 카탈로그를 부르지 않고 가진 권한 코드를 보인다 (WP-3109)', async () => {
  const { calls } = renderDetailWith(['role:read'])
  expect(await screen.findByText('DATASET_READ')).toBeInTheDocument()
  expect(screen.getByText('DATASET_WRITE')).toBeInTheDocument()
  await settleActions()
  expect(screen.getByRole('textbox', { name: '역할 이름' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '권한 저장' })).not.toBeInTheDocument()
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  expect(calls.catalogGets).toBe(0)
})

test('role:write 만 있고 permission:read 가 없으면 이름·설명 저장은 되고 권한 체크박스 편집은 없다 (WP-3109)', async () => {
  const { user, calls } = renderDetailWith(['role:read', 'role:write'])
  const name = await screen.findByRole('textbox', { name: '역할 이름' })
  await waitFor(() => expect(name).toBeEnabled())
  await user.clear(name)
  await user.paste('EDITOR2')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.rolePuts).toEqual([{ name: 'EDITOR2', description: '편집자 역할' }]))
  expect(screen.queryByRole('button', { name: '권한 저장' })).not.toBeInTheDocument()
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  expect(calls.catalogGets).toBe(0)
})

test('role:write + permission:read 이면 카탈로그로 체크박스를 편집하고 「권한 저장」 payload 를 보낸다 (WP-3109)', async () => {
  const { user, calls } = renderDetailWith(['role:read', 'role:write', 'permission:read'])
  const box = await screen.findByRole('checkbox', { name: 'PIPELINE_READ' })
  await user.click(box)
  await user.click(screen.getByRole('button', { name: '권한 저장' }))
  await waitFor(() => expect(calls.permissionPuts).toEqual([{ permissionIds: [1, 2, 3] }]))
  expect(calls.catalogGets).toBe(1)
})

test('내가 가진 역할의 「권한 저장」이 성공하면 내 권한(/auth/me/permissions)을 다시 부른다 (WP-3109)', async () => {
  const { user, calls } = renderDetailWith(['role:read', 'role:write', 'permission:read'], { hasThisRole: true })
  await user.click(await screen.findByRole('checkbox', { name: 'PIPELINE_READ' }))
  await waitFor(() => expect(calls.permGets).toBe(1))
  await user.click(screen.getByRole('button', { name: '권한 저장' }))
  await waitFor(() => expect(calls.permissionPuts).toHaveLength(1))
  await waitFor(() => expect(calls.permGets).toBe(2))
})

test('내가 갖지 않은 역할의 「권한 저장」은 내 권한을 다시 부르지 않는다 (WP-3109)', async () => {
  const { user, calls } = renderDetailWith(['role:read', 'role:write', 'permission:read'])
  await user.click(await screen.findByRole('checkbox', { name: 'PIPELINE_READ' }))
  await waitFor(() => expect(calls.permGets).toBe(1))
  await user.click(screen.getByRole('button', { name: '권한 저장' }))
  await waitFor(() => expect(calls.permissionPuts).toHaveLength(1))
  // 저장 뒤 목록 재조회가 끝나 화면이 갱신될 시간을 준 뒤에도 그대로여야 한다
  await screen.findByText('권한이 저장되었습니다.')
  expect(calls.permGets).toBe(1)
})

test('권한 카탈로그 조회가 500 이면 「권한 저장」·체크박스 없이 가진 권한을 읽기 전용으로 보이고, 다시 시도가 성공하면 편집이 열린다 (WP-3109)', async () => {
  let fail = true
  const { user, calls } = renderDetailWith(['role:read', 'role:write', 'permission:read'], { catalogFails: () => fail })
  expect(await screen.findByText('권한 목록을 불러오지 못했습니다')).toBeInTheDocument()
  expect(screen.getByText('DATASET_READ')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '권한 저장' })).not.toBeInTheDocument()
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  expect(screen.queryByText('등록된 권한이 없습니다.')).not.toBeInTheDocument()
  // 이름·설명 저장은 카탈로그와 무관하게 남는다
  expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument()

  fail = false
  await user.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByRole('checkbox', { name: 'PIPELINE_READ' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '권한 저장' })).toBeInTheDocument()
  expect(screen.queryByText('권한 목록을 불러오지 못했습니다')).not.toBeInTheDocument()
  expect(calls.catalogGets).toBe(2)
})

test('권한 판정이 늦게 와도 먼저 그려진 이름·설명 값이 유지되고 판정 뒤 편집이 열린다 (WP-3109)', async () => {
  let release: () => void = () => {}
  const permsGate = new Promise<void>((resolve) => {
    release = resolve
  })
  renderDetailWith(['role:read', 'role:write'], { permsGate })
  const name = await screen.findByRole('textbox', { name: '역할 이름' })
  expect(name).toHaveValue('EDITOR')
  expect(name).toBeDisabled()
  release()
  await waitFor(() => expect(name).toBeEnabled())
  expect(name).toHaveValue('EDITOR')
  expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('편집자 역할')
})

test('시스템 역할은 role:write 가 있어도 「저장」이 비활성이다 (WP-3109)', async () => {
  renderDetailWith(['role:read', 'role:write', 'permission:read'], { isSystem: true })
  const save = await screen.findByRole('button', { name: '저장' })
  expect(save).toBeDisabled()
  expect(screen.getByRole('textbox', { name: '역할 이름' })).toBeDisabled()
  expect(await screen.findByRole('button', { name: '권한 저장' })).toBeDisabled()
})
