// 연락처 사이드바 그룹 트리(조직도·내 그룹) 조회 실패 안내 — 화면 테스트(WP-3054).
// 실패를 「조직도가 없습니다」·「그룹이 없습니다」로 그리면 데이터가 사라진 것처럼 읽히므로 실패 안내와 다시 시도를 보인다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { emptyTree, renderContacts } from '@/test/kits/contacts/testkit-b8'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'

import { page as makePage } from '../../../e2e/factories/contacts.factory'
import { personalNode, tree } from '../../../e2e/factories/userGroups.factory'

/** 사이드바가 늘 부르는 목록·조직 후보 GET — 이 파일은 그룹 트리만 본다. */
const listHandlers = () => [
  http.get('/api/v1/contacts', () => HttpResponse.json(makePage([]))),
  http.get('/api/v1/contacts/facets', () => HttpResponse.json({ organizations: [], titles: [] })),
]

/** 사이드바 영역 — 본문 목록의 「불러오는 중…」과 섞이지 않게 범위를 좁힌다. */
const sidebar = () => screen.findByRole('complementary', { name: '연락처 사이드바' })

test('user-groups 500 → 두 칸에 실패 안내, 「없습니다」 없음', async () => {
  renderContacts('/contacts', {
    handlers: [http.get('/api/v1/user-groups', () => HttpResponse.json({ message: 'boom' }, { status: 500 })), ...listHandlers()],
  })
  expect(await screen.findByTestId('org-tree-error')).toHaveTextContent('조직도를 불러오지 못했습니다')
  expect(screen.getByTestId('group-tree-error')).toHaveTextContent('내 그룹을 불러오지 못했습니다')
  expect(screen.queryByText('조직도가 없습니다')).toBeNull()
  expect(screen.queryByText('그룹이 없습니다')).toBeNull()
})

test('다시 시도 성공 → 목록 표시, 안내 사라짐', async () => {
  let calls = 0
  const { user } = renderContacts('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups', () => {
        calls += 1
        if (calls === 1) return HttpResponse.json({ message: 'boom' }, { status: 500 })
        return HttpResponse.json(tree({ personal: [personalNode({ name: '내 팀' })] }))
      }),
      ...listHandlers(),
    ],
  })
  const error = await screen.findByTestId('org-tree-error')
  await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
  expect(await screen.findByText('개발본부')).toBeInTheDocument()
  expect(screen.getByText('내 팀')).toBeInTheDocument()
  expect(screen.queryByTestId('org-tree-error')).toBeNull()
  expect(screen.queryByTestId('group-tree-error')).toBeNull()
})

test('다시 시도도 실패 → 안내가 남고 초점이 단추에 있다', async () => {
  let calls = 0
  const { promise, release } = gate()
  const { user } = renderContacts('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups', async () => {
        calls += 1
        if (calls >= 2) await promise
        return HttpResponse.json({ message: 'boom' }, { status: 500 })
      }),
      ...listHandlers(),
    ],
  })
  await clickRetryAndExpectErrorKept(user, 'org-tree-error', () => calls)
  await act(async () => { release() })
  await waitFor(() => expect(screen.getByTestId('org-tree-error-retry')).not.toHaveAttribute('aria-busy'))
  expect(screen.getByTestId('org-tree-error')).toBeInTheDocument()
  expect(screen.getByTestId('group-tree-error')).toBeInTheDocument()
})

test('성공 + 빈 목록 → 「없습니다」, 안내 없음', async () => {
  renderContacts('/contacts', { handlers: [emptyTree(), ...listHandlers()] })
  expect(await screen.findByText('조직도가 없습니다')).toBeInTheDocument()
  expect(screen.getByText('그룹이 없습니다')).toBeInTheDocument()
  expect(screen.queryByTestId('org-tree-error')).toBeNull()
  expect(screen.queryByTestId('group-tree-error')).toBeNull()
})

test('조회 중에는 조직도·내 그룹 두 칸 모두 「불러오는 중…」', async () => {
  const { promise, release } = gate()
  renderContacts('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups', async () => {
        await promise
        return HttpResponse.json({ shared: [], personal: [] })
      }),
      ...listHandlers(),
    ],
  })
  const aside = await sidebar()
  await waitFor(() => expect(within(aside).getAllByText('불러오는 중…')).toHaveLength(2))
  expect(within(aside).queryByText('그룹이 없습니다')).toBeNull()
  await act(async () => { release() })
  expect(await within(aside).findByText('그룹이 없습니다')).toBeInTheDocument()
})
