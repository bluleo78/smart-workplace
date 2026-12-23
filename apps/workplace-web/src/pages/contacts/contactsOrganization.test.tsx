// 외부 연락처 소속 칩·이름순/소속별 전환(WP-3320) — 주소·요청 파라미터·저장값은 브라우저 없이 판정된다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test } from 'vitest'

import { emptyTree, record, type Recorded, renderContacts } from '@/test/kits/contacts/testkit-b8'
import { controlIntersection } from '@/test/kits/layout'

import { external, externalDetail, page } from '../../../e2e/factories/contacts.factory'

afterEach(() => localStorage.clear())

const facetsHandler = () =>
  http.get('/api/v1/contacts/facets', () =>
    HttpResponse.json({
      organizations: ['A, Inc', 'Corp'],
      titles: ['대표'],
      organizationCounts: [
        { organization: 'A, Inc', count: 3 },
        { organization: 'Corp', count: 1 },
        { organization: null, count: 2 },
      ],
    }),
  )

/** 목록 요청을 기록하고, items 가 비었으면 빈 결과를 돌려준다. */
const listHandler = (lists: Recorded[], items = [external()]) =>
  http.get('/api/v1/contacts', async ({ request }) => {
    await record(lists, request)
    return HttpResponse.json(page(items))
  })

const handlers = (lists: Recorded[], items?: ReturnType<typeof external>[]) => [emptyTree(), facetsHandler(), listHandler(lists, items)]

const last = (lists: Recorded[]) => lists.at(-1)!.url.searchParams
const address = (location: () => string) => new URL(location(), 'http://x').searchParams

test('소속 칩에서 두 곳을 고르면 요청·주소에 organization 이 두 번 실리고, 쉼표가 든 소속은 값 하나다', async () => {
  const lists: Recorded[] = []
  const { user, location } = renderContacts('/contacts?type=EXTERNAL&contact=external:100', {
    handlers: [...handlers(lists), http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail()))],
  })
  await user.click(await screen.findByTestId('quick-filter-organization-trigger'))
  // 옵션은 이름 + 인원 수, 「소속 없음」은 고를 수 없다
  const first = await screen.findByTestId('facet-value-organization-A, Inc')
  expect(first).toHaveTextContent('A, Inc3')
  expect(screen.getAllByTestId(/^facet-value-organization-/)).toHaveLength(2)

  await user.click(within(first).getByRole('checkbox'))
  await waitFor(() => expect(last(lists).getAll('organization')).toEqual(['A, Inc']))
  // 소속을 바꾸면 열린 상세를 닫는다
  expect(address(location).has('contact')).toBe(false)

  await user.click(within(screen.getByTestId('facet-value-organization-Corp')).getByRole('checkbox'))
  await waitFor(() => expect(last(lists).getAll('organization')).toEqual(['A, Inc', 'Corp']))
  expect(address(location).getAll('organization')).toEqual(['A, Inc', 'Corp'])
})

test('연락처 화면 요청은 matchProfile=true 이고 기본 정렬은 sort 를 보내지 않는다', async () => {
  const lists: Recorded[] = []
  renderContacts('/contacts?type=EXTERNAL', { handlers: handlers(lists) })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(last(lists).get('matchProfile')).toBe('true')
  expect(last(lists).has('sort')).toBe(false)
  expect(screen.getByTestId('contact-search')).toHaveAttribute('placeholder', '이름·이메일·소속·직책')
  expect(screen.getByRole('button', { name: '이름순' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: '소속별' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByTestId('contact-filter-clear')).not.toBeInTheDocument()
})

test('소속별로 바꾸면 sort=organization 을 보내고, 다시 열어도 유지되며 다른 보기에는 싣지 않는다', async () => {
  const lists: Recorded[] = []
  const first = renderContacts('/contacts?type=EXTERNAL', { handlers: handlers(lists) })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await first.user.click(screen.getByRole('button', { name: '소속별' }))
  await waitFor(() => expect(last(lists).get('sort')).toBe('organization'))
  first.unmount()

  lists.length = 0
  const again = renderContacts('/contacts?type=EXTERNAL', { handlers: handlers(lists) })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(lists).toHaveLength(1)
  expect(last(lists).get('sort')).toBe('organization')
  expect(screen.getByRole('button', { name: '소속별' })).toHaveAttribute('aria-pressed', 'true')

  await again.user.click(screen.getByTestId('contact-filter-ALL'))
  await waitFor(() => expect(last(lists).get('type')).toBe('ALL'))
  expect(last(lists).has('sort')).toBe(false)
  expect(screen.queryByRole('button', { name: '소속별' })).not.toBeInTheDocument()
  expect(screen.queryByTestId('quick-filter-organization')).not.toBeInTheDocument()
  expect(screen.getByTestId('contact-search')).toHaveAttribute('placeholder', '이름·이메일')
})

test.each(['ALL', 'MEMBER', 'FAVORITE'])('다른 보기(%s)로 옮기면 organization·title 을 풀고, 외부를 다시 누르면 남긴다', async (view) => {
  const lists: Recorded[] = []
  const { user, location } = renderContacts('/contacts?type=EXTERNAL&organization=Corp&title=대표', { handlers: handlers(lists) })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await user.click(screen.getByTestId('contact-filter-EXTERNAL'))
  expect(address(location).getAll('organization')).toEqual(['Corp'])
  expect(address(location).get('title')).toBe('대표')

  await user.click(screen.getByTestId(`contact-filter-${view}`))
  await waitFor(() => expect(last(lists).has('organization')).toBe(false))
  expect(last(lists).has('title')).toBe(false)
  expect(address(location).has('organization')).toBe(false)
  expect(address(location).has('title')).toBe(false)
})

test('필터 줄의 「필터 지우기」는 q·organization·title 을 지우고 상세를 닫는다', async () => {
  const lists: Recorded[] = []
  const { user, location } = renderContacts('/contacts?type=EXTERNAL&q=kim&title=대표&contact=external:100', {
    handlers: [...handlers(lists), http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail()))],
  })
  // ?title= 링크는 요청에 그대로 실린다
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(last(lists).get('title')).toBe('대표')
  await user.click(screen.getByRole('button', { name: '필터 지우기' }))
  await waitFor(() => expect(location()).toBe('/contacts?type=EXTERNAL'))
  await waitFor(() => expect(last(lists).has('title')).toBe(false))
  expect(screen.getByTestId('contact-search')).toHaveValue('')
  // 누른 단추가 사라지므로 초점은 검색 칸으로 돌아간다
  expect(screen.getByTestId('contact-search')).toHaveFocus()
})

test('빈 결과의 「필터 지우기」도 조건을 모두 푼다', async () => {
  const lists: Recorded[] = []
  const { user, location } = renderContacts('/contacts?type=EXTERNAL&organization=Corp', { handlers: handlers(lists, []) })
  const empty = await screen.findByTestId('contact-empty')
  expect(empty).toHaveTextContent('선택한 소속·직책 조건에 맞는 연락처가 없습니다')
  await user.click(within(empty).getByRole('button', { name: '필터 지우기' }))
  await waitFor(() => expect(location()).toBe('/contacts?type=EXTERNAL'))
  expect(screen.getByTestId('contact-search')).toHaveFocus()
})

test('주소에 organization 이 있으면 전체 보기에서도 칩이 있고, 후보에 없는 소속도 이름으로 보인다', async () => {
  renderContacts('/contacts?organization=Gone', { handlers: handlers([]) })
  const chip = await screen.findByTestId('quick-filter-organization')
  expect(chip).toHaveTextContent('소속: Gone')
  expect(screen.queryByRole('button', { name: '소속별' })).not.toBeInTheDocument()
})

test('왼쪽 메뉴에 고급 필터가 없고 네 보기 모두 모바일 시트를 닫는다', async () => {
  renderContacts('/contacts?type=EXTERNAL', { handlers: handlers([]) })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(screen.queryByTestId('contact-advanced-filter')).not.toBeInTheDocument()
  expect(screen.queryByText('고급 필터')).not.toBeInTheDocument()
  for (const view of ['ALL', 'MEMBER', 'EXTERNAL', 'FAVORITE']) {
    expect(screen.getByTestId(`contact-filter-${view}`)).toHaveAttribute('data-sheet-dismiss')
  }
})

// ── 행 표시와 소속별 보기(WP-3320) ─────────────────────────────
const person = (id: number, organization: string | null, title: string | null = null) =>
  external({ id, name: `사람${id}`, email: `p${id}@corp.com`, organization, title })
const grouped = [person(1, 'A, Inc', '대표'), person(2, 'A, Inc'), person(3, 'Corp', '과장'), person(4, null)]
const row = (id: number) => screen.queryByTestId(`contact-row-EXTERNAL-${id}`)
const rowButton = (id: number) => within(row(id)!).getAllByRole('button')[0]
const inList = () => within(screen.getByTestId('contact-list'))
const heading = (name: RegExp) => within(inList().getByRole('heading', { level: 3, name })).getByRole('button')
const headings = () => inList().getAllByRole('heading', { level: 3 }).map((h) => h.textContent)

/** 저장된 보기 값 대신 화면의 「소속별」을 눌러 소속별 보기로 들어간다. */
async function openGrouped(path = '/contacts?type=EXTERNAL', items = grouped) {
  const view = renderContacts(path, { handlers: handlers([], items) })
  await view.user.click(await screen.findByRole('button', { name: '소속별' }))
  await screen.findByRole('list', { name: 'A, Inc' })
  return view
}

test('외부 행은 「소속 · 직책」과 이메일을 함께, 멤버는 직책만 보이고 빈 값이면 「·」가 없다', async () => {
  const items = [
    person(1, 'Corp', '대표'),
    external({ id: 2, name: '소속만', email: null, organization: 'Corp', title: null }),
    { ...person(3, 'Corp', '팀장'), type: 'MEMBER' as const },
  ]
  renderContacts('/contacts', { handlers: handlers([], items) })
  const full = await screen.findByTestId('contact-row-EXTERNAL-1')
  expect(within(full).getByText('Corp · 대표')).toHaveAttribute('title', 'Corp · 대표')
  expect(within(full).getByText('p1@corp.com')).toHaveAttribute('title', 'p1@corp.com')
  expect(screen.getByTestId('contact-row-EXTERNAL-2')).toHaveTextContent(/^외부소속만Corp$/)
  const memberRow = screen.getByTestId('contact-row-MEMBER-3')
  expect(within(memberRow).getByText('팀장')).toBeInTheDocument()
  expect(memberRow).not.toHaveTextContent('Corp')
})

test('소속별 보기는 소속마다 제목 줄·인원 수를 두고 「소속 없음」이 끝이며, 행은 직책만 보인다', async () => {
  await openGrouped()
  await waitFor(() => expect(headings()).toEqual(['A, Inc3', 'Corp1', '소속 없음2']))
  expect(within(screen.getByRole('list', { name: 'A, Inc' })).getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByRole('list', { name: '소속 없음' })).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: '연락처 목록' })).not.toBeInTheDocument()
  expect(row(1)).toHaveTextContent('대표')
  expect(row(1)).not.toHaveTextContent('A, Inc')
})

test('검색어를 넣으면 제목 줄의 수가 사라진다', async () => {
  const { user } = await openGrouped()
  await waitFor(() => expect(headings()).toEqual(['A, Inc3', 'Corp1', '소속 없음2']))
  await user.type(screen.getByTestId('contact-search'), 'kim')
  await waitFor(() => expect(headings()).toEqual(['A, Inc', 'Corp', '소속 없음']))
})

test('직책 조건이 있으면 후보를 받은 뒤에도 제목 줄에 수가 없다', async () => {
  const { user } = await openGrouped('/contacts?type=EXTERNAL&title=대표')
  // 칩 옵션에 인원 수가 보이면 후보(facets)를 받은 것이다
  await user.click(screen.getByTestId('quick-filter-organization-trigger'))
  expect(await screen.findByTestId('facet-value-organization-A, Inc')).toHaveTextContent('A, Inc3')
  await user.keyboard('{Escape}')
  expect(headings()).toEqual(['A, Inc', 'Corp', '소속 없음'])
})

test('제목 줄로 접고 펴며, 모두 접어도 다시 펼 수 있다', async () => {
  const { user } = await openGrouped()
  expect(heading(/A, Inc/)).toHaveAttribute('aria-expanded', 'true')
  for (const name of [/A, Inc/, /Corp/, /소속 없음/]) await user.click(heading(name))
  expect(heading(/A, Inc/)).toHaveAttribute('aria-expanded', 'false')
  expect([row(1), row(2), row(3), row(4)]).toEqual([null, null, null, null])
  expect(screen.queryByTestId('contact-empty')).not.toBeInTheDocument()
  await user.click(heading(/Corp/))
  expect(row(3)).toBeInTheDocument()
  expect(row(1)).toBeNull()
})

test('접은 뒤 검색하면 펼쳐 보인다', async () => {
  const { user } = await openGrouped()
  await user.click(heading(/Corp/))
  expect(row(3)).toBeNull()
  await user.type(screen.getByTestId('contact-search'), 'kim')
  await waitFor(() => expect(heading(/Corp/)).toHaveAttribute('aria-expanded', 'true'))
  expect(row(3)).toBeInTheDocument()
})

test('접은 소속에 다음 페이지가 이어져도 제목은 하나이고 접힌 채로, 뒤 소속까지 받는다', async () => {
  const io = controlIntersection()
  const { user } = renderContacts('/contacts?type=EXTERNAL', {
    handlers: [
      emptyTree(),
      facetsHandler(),
      http.get('/api/v1/contacts', ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.get('cursor')
            ? page([person(2, 'A, Inc'), person(3, 'Corp')])
            : { ...page([person(1, 'A, Inc')]), nextCursor: 'c2', hasMore: true },
        ),
      ),
    ],
  })
  await user.click(await screen.findByRole('button', { name: '소속별' }))
  await screen.findByRole('list', { name: 'A, Inc' })
  await user.click(heading(/A, Inc/))
  await waitFor(() => {
    io.set(() => true)
    expect(row(3)).toBeInTheDocument()
  })
  expect(inList().getAllByRole('heading', { level: 3, name: /A, Inc/ })).toHaveLength(1)
  expect(heading(/A, Inc/)).toHaveAttribute('aria-expanded', 'false')
  expect(row(2)).toBeNull()
  await user.click(heading(/A, Inc/))
  expect(within(screen.getByRole('list', { name: 'A, Inc' })).getAllByRole('listitem')).toHaveLength(2)
})

test.each([
  // 다음 행의 묶음이 접혀 있으면 건너뛰고 그 뒤의 보이는 행으로
  { name: '다음 행의 묶음이 접힘', open: 2, fold: /Corp/, expected: 4 },
  // 지우는 행의 묶음을 상세를 연 채 접어도 이웃 계산은 지운 자리에서 시작한다
  { name: '지우는 행의 묶음이 접힘', open: 3, fold: /Corp/, expected: 4 },
])('소속별 삭제 뒤 초점은 보이는 이웃 행으로 간다 — $name', async ({ open, fold, expected }) => {
  const deleted = new Set<number>()
  const { user } = renderContacts('/contacts?type=EXTERNAL', {
    handlers: [
      emptyTree(),
      facetsHandler(),
      http.get('/api/v1/contacts', () => HttpResponse.json(page(grouped.filter((c) => !deleted.has(c.id))))),
      http.get('/api/v1/contacts/external/:id', ({ params }) => HttpResponse.json(externalDetail({ id: Number(params.id) }))),
      http.delete('/api/v1/contacts/external/:id', ({ params }) => {
        deleted.add(Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await user.click(await screen.findByRole('button', { name: '소속별' }))
  await screen.findByRole('list', { name: 'A, Inc' })
  await user.click(rowButton(open))
  await user.click(heading(fold))
  await user.click(await screen.findByTestId('contact-delete'))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(rowButton(expected)).toHaveFocus())
})
