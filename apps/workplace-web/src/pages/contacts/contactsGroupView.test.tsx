// 연락처 그룹 보기에서 조직도 카드를 없앤 것과 사이드바 ⋯ 권한(WP-978) — 페이지 테스트(WP-971).
// 예전 조직도 카드(OrgChartView)를 없애고 가운데엔 소속 멤버만 둔다 — 하위 조직은 왼쪽 트리가 보인다.
// 조직도 관리(⋯)는 ADMIN 만 보인다. 조건부 렌더라 브라우저 없이 판정된다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { MOCK_ADMIN_ROLE, MOCK_USER_ROLE } from '@/test/msw/baseHandlers'
import { nextFrames } from '@/test/nextFrames'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { externalDetail, page } from '../../../e2e/factories/contacts.factory'
import { personalNode, sharedDetail, sharedNode, tree } from '../../../e2e/factories/userGroups.factory'

/** 개발본부(10) › 플랫폼팀(11, 하위 1) · 인프라팀(12) › 스토리지 셀(13). */
function handlers() {
  const t = tree({
    shared: [
      sharedNode({
        children: [
          sharedNode({ id: 11, name: '플랫폼팀', parentId: 10, children: [sharedNode({ id: 13, name: '스토리지 셀', parentId: 11 })] }),
          sharedNode({ id: 12, name: '인프라팀', parentId: 10 }),
        ],
      }),
    ],
    personal: [personalNode()],
  })
  return [
    http.get('/api/v1/user-groups', () => HttpResponse.json(t)),
    http.get('/api/v1/user-groups/:id', ({ params }) => HttpResponse.json(sharedDetail({ id: Number(params.id) }))),
    http.get('/api/v1/contacts', () => HttpResponse.json(page([]))),
  ]
}

test('하위 조직이 있어도 가운데엔 조직도 카드·하위 목록 없이 소속 멤버만 보인다', async () => {
  renderPage('/contacts?group=10', { handlers: handlers() })
  await screen.findByTestId('group-member-MEMBER-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const view = screen.getByTestId('group-contact-view')
  // 하위 조직은 왼쪽 트리가 보인다 — 가운데에서 다시 그리지 않는다(양동희 2277).
  expect(within(view).queryByText('플랫폼팀')).not.toBeInTheDocument()
  expect(within(view).queryByText('인프라팀')).not.toBeInTheDocument()
  expect(screen.queryByTestId('org-chart-view')).not.toBeInTheDocument()
  expect(screen.getByTestId('group-node-11')).toBeInTheDocument()
})

test('일반 사용자는 조직도 행에 ⋯ 가 없고, 내 그룹 행엔 있다', async () => {
  renderPage('/contacts', { handlers: handlers() })
  await screen.findByTestId('group-node-10', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.queryByTestId('org-more-10')).not.toBeInTheDocument()
  expect(screen.getByTestId('group-more-20')).toHaveAccessibleName('내 분류 더보기')
})

test('관리자는 조직도 행마다 ⋯ 가 있다', async () => {
  renderPage('/contacts', { handlers: handlers(), roles: [MOCK_ADMIN_ROLE, MOCK_USER_ROLE] })
  await screen.findByTestId('group-node-10', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByTestId('org-more-10')).toHaveAccessibleName('개발본부 더보기')
  expect(screen.getByTestId('org-more-13')).toBeInTheDocument()
})

/** 그룹 멤버 검색 응답 한 건(WP-1943). */
const hit = (id: number, name: string) => ({
  targetType: 'MEMBER',
  targetId: id,
  name,
  email: `${id}@example.com`,
  title: null,
  organization: null,
  groupId: 11,
  groupPath: ['플랫폼팀'],
})

// WP-1943 — 그룹 보기의 검색 결과 건수를 스크린리더에 알린다(하위 조직 포함 문구 그대로).
test('그룹 검색 결과 건수를 알린다 (WP-1943)', async () => {
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([hit(2, '이개발'), hit(3, '최개발')])),
      ...handlers(),
    ],
  })
  await screen.findByTestId('group-member-MEMBER-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 채움은 0ms 타이머라 잠시 기다린 뒤에도 비어 있어야 첫 키가 잘못 안내되지 않았음을 보장한다.
  await nextFrames()
  expect(screen.getByTestId('contact-result-status').textContent).toBe('')
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('하위 조직 포함 검색 결과 2명'))
})

// WP-1943 — 그룹 검색 결과가 0건이면 빈 결과 문구를 알린다.
test('그룹 검색 결과가 없으면 빈 결과를 알린다 (WP-1943)', async () => {
  renderPage('/contacts?group=10', {
    handlers: [http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([])), ...handlers()],
  })
  await screen.findByTestId('group-member-MEMBER-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: 'zzzz' } })
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('검색 결과가 없습니다'))
})

// WP-1943 — 그룹 상세 조회가 실패해 「그룹을 불러오지 못했습니다」가 보이면, 멤버 검색이 성공해도 결과를 알리지 않는다.
test('그룹 상세가 실패하면 검색 결과를 알리지 않는다 (WP-1943)', async () => {
  let searched = false
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => {
        searched = true
        return HttpResponse.json([hit(2, '이개발')])
      }),
      http.get('/api/v1/user-groups/:id', () => HttpResponse.json({ message: 'error' }, { status: 500 })),
      ...handlers(),
    ],
  })
  await screen.findByTestId('contact-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(searched).toBe(true))
  // 검색 응답이 반영될 시간을 준 뒤에도 비어 있어야 한다.
  await nextFrames()
  expect(screen.getByTestId('contact-result-status').textContent).toBe('')
})

// WP-1943 리뷰 후속 — 목록↔그룹 전환 때 안내 영역은 그대로 두고(통합 PR #1622 반려) 조건 키가 바뀌어
// 이전 모드의 결과를 잇는다.
test('그룹에서 나가면 목록 결과를 이어 알린다 (WP-1943 리뷰 후속)', async () => {
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([hit(2, '이개발')])),
      http.get('/api/v1/contacts', () => HttpResponse.json(page([]))),
      ...handlers(),
    ],
  })
  await screen.findByTestId('contact-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('하위 조직 포함 검색 결과 1명'))
  // 범위 칩 × — 그룹을 풀고 검색어는 남겨 통합 목록에서 같은 말로 찾는다(leaveGroup).
  fireEvent.click(screen.getByTestId('contact-search-scope'))
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('검색 결과가 없습니다'))
})

// WP-1943 리뷰 후속 — 통합 목록에서 검색해도 그룹 멤버 조회가 돌지 않는지 가드한다.
// (분리 전에는 목록 모드에서도 그룹 훅이 호출되던 자리다 — 구조적으로 더는 훅 자체를 부르지 않는다.)
test('통합 목록 검색은 그룹 멤버 조회를 부르지 않는다 (WP-1943 리뷰 후속)', async () => {
  let groupSearched = false
  renderPage('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => {
        groupSearched = true
        return HttpResponse.json([])
      }),
      ...handlers(),
    ],
  })
  await screen.findByTestId('contact-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('검색 결과가 없습니다'))
  await nextFrames()
  expect(groupSearched).toBe(false)
})

// WP-1943 리뷰 후속 — 목록→그룹 전환에서도 그룹 결과를 곧바로 알린다(안내 영역은 그대로, 키만 바뀐다).
// 목록에서 검색어를 친 뒤 사이드바 그룹을 누르면 q 가 남아(WP-976) 그룹 안내 영역이 첫 키부터 그 결과를 읽어야 한다.
test('목록에서 그룹으로 가면 그룹 결과를 이어 알린다 (WP-1943 리뷰 후속)', async () => {
  renderPage('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([hit(2, '이개발'), hit(3, '최개발')])),
      ...handlers(),
    ],
  })
  await screen.findByTestId('group-node-10', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('검색 결과가 없습니다'))
  fireEvent.click(screen.getByTestId('group-node-10'))
  await waitFor(() => expect(screen.getByTestId('contact-result-status').textContent).toBe('하위 조직 포함 검색 결과 2명'))
})

// WP-1943 반려(통합 PR #1622) — 스크린리더는 미리 등록되지 않은 live region 의 글을 자주 읽지 않으므로,
// 목록↔그룹 전환 때 role=status 안내 영역이 새로 만들어지면 안내가 끊긴다. 늘 같은 노드여야 한다.
test('목록↔그룹을 오가도 안내 영역은 새로 만들어지지 않는다 (WP-1943 반려)', async () => {
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([hit(2, '이개발')])),
      ...handlers(),
    ],
  })
  await screen.findByTestId('contact-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const region = screen.getByTestId('contact-result-status')
  expect(region).toHaveAttribute('role', 'status')
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(region.textContent).toBe('하위 조직 포함 검색 결과 1명'))
  // 그룹 나가기 — 목록으로(검색어는 남는다).
  fireEvent.click(screen.getByTestId('contact-search-scope'))
  await waitFor(() => expect(region.textContent).toBe('검색 결과가 없습니다'))
  expect(screen.getByTestId('contact-result-status')).toBe(region)
  // 목록에서 다시 그룹으로.
  fireEvent.click(screen.getByTestId('group-node-10'))
  await waitFor(() => expect(region.textContent).toBe('하위 조직 포함 검색 결과 1명'))
  expect(screen.getByTestId('contact-result-status')).toBe(region)
})

// WP-1943 — 그룹 보기는 검색어가 없으면 안내할 결과가 없어 안내하지 않는다(ready 가드).
// 검색어를 지워도 다른 화면이 채워 둔 같은 쿼리 키 캐시로 「검색 결과 N명」이 잘못 안내되면 안 된다.
test('그룹에서 검색어를 지우면 안내하지 않는다 (WP-1943)', async () => {
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([hit(2, '이개발')])),
      ...handlers(),
    ],
  })
  await screen.findByTestId('contact-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const region = screen.getByTestId('contact-result-status')
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await waitFor(() => expect(region.textContent).toBe('하위 조직 포함 검색 결과 1명'))
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '' } })
  await waitFor(() => expect(region.textContent).toBe(''))
})

// WP-2681 — 그룹 보기에서 외부 연락처를 지우면 그룹 상세(소속 멤버) 캐시도 무효화돼 행이 바로 사라진다.
// 연락처 목록·상세만 갱신하고 그룹 상세를 두면 지운 사람이 소속 멤버 목록에 남았다.
test('외부 연락처를 삭제하면 열린 그룹의 소속 멤버 목록에서 바로 사라진다 (WP-2681)', async () => {
  let deleted = false
  const { user } = renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/10', () =>
        HttpResponse.json(
          sharedDetail({
            members: deleted
              ? []
              : [{ targetType: 'EXTERNAL', targetId: 500, name: '박외부', email: 'park@corp.com', title: null, organization: 'Corp' }],
          }),
        ),
      ),
      http.get('/api/v1/contacts/external/500', () => HttpResponse.json(externalDetail({ id: 500 }))),
      http.delete('/api/v1/contacts/external/500', () => {
        deleted = true
        return new HttpResponse(null, { status: 204 })
      }),
      ...handlers(),
    ],
  })
  // 소속 멤버 행을 눌러 상세 패널을 연다.
  await user.click(await screen.findByTestId('group-member-EXTERNAL-500', {}, { timeout: PAGE_LOAD_TIMEOUT }))
  await user.click(await screen.findByTestId('contact-delete'))
  const confirm = await screen.findByRole('alertdialog')
  await user.click(within(confirm).getByRole('button', { name: '삭제' }))
  // 삭제 뒤 그룹 상세를 다시 받아 빈 상태가 된다.
  expect(await screen.findByTestId('group-members-empty')).toHaveTextContent('소속 멤버가 없습니다')
  expect(screen.queryByTestId('group-member-EXTERNAL-500')).not.toBeInTheDocument()
})

// WP-2746 — 그룹 보기 구성원 행의 이름·보조 줄(소속 경로 › · 이메일)도 말줄임이라 호버 title 로 전체를 읽게 한다.
test('그룹 보기 — 구성원 긴 이름과 보조 줄에 title (WP-2746)', async () => {
  const longName = '매우긴이름을가진연락처최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본'
  const longMail = 'very.long.address.segmentsegmentsegmentsegmentsegmentsegmentsegmentsegmentsegmentsegment@example-corporation-with-long-domain.com'
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () =>
        HttpResponse.json([
          { ...hit(2, longName), email: longMail, leader: true, groupPath: ['플랫폼팀', '스토리지 셀'] },
          { ...hit(3, longName + '외부'), targetType: 'EXTERNAL', email: longMail, groupPath: [] },
          // 경로만 있는 구성원(이메일·조직·직함 없음) / 보조 줄이 전부 빈 구성원.
          { ...hit(4, '경로뿐'), email: null, groupPath: ['플랫폼팀'] },
          { ...hit(5, '빈보조'), email: null, groupPath: [] },
        ]),
      ),
      ...handlers(),
    ],
  })
  await screen.findByTestId('contact-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '긴' } })
  // 검색 결과가 오기 전엔 직속 멤버 행(이개발)이 먼저 보이므로, 긴 이름 행으로 바뀔 때까지 기다린다.
  await waitFor(() => expect(screen.getByTestId('group-member-MEMBER-2')).toHaveTextContent(longName))
  const memberRow = screen.getByTestId('group-member-MEMBER-2')
  const externalRow = await screen.findByTestId('group-member-EXTERNAL-3')
  // 이름 span 은 리더 배지와 형제 — 이름 글 그대로가 title.
  expect(within(memberRow).getByText(longName)).toHaveAttribute('title', longName)
  expect(within(externalRow).getByText(longName + '외부')).toHaveAttribute('title', longName + '외부')
  // 보조 줄 span = 소속 경로 span 의 부모(경로가 있을 때) / 이메일이 든 span — 화면 글과 title 이 같다.
  const subWithPath = within(memberRow).getByTestId('group-member-path-MEMBER-2').parentElement!
  expect(subWithPath).toHaveAttribute('title', '플랫폼팀 › 스토리지 셀 · ' + longMail)
  const subNoPath = within(externalRow).getByText(longMail)
  expect(subNoPath).toHaveAttribute('title', longMail)
  expect(subNoPath).toHaveAttribute('title', subNoPath.textContent)
  // 경로만 있으면 경로만(끝에 「 · 」 없이), 보조 줄이 비면 title 자체가 없다.
  const pathOnly = (await screen.findByTestId('group-member-path-MEMBER-4')).parentElement!
  expect(pathOnly).toHaveAttribute('title', '플랫폼팀')
  const emptySub = screen.getByTestId('group-member-MEMBER-5').querySelector('.block.truncate')!
  expect(emptySub).not.toHaveAttribute('title')
})

// WP-3179 — 그룹 보기의 멤버 목록도 list/listitem 이라 화면 읽기가 소속 멤버 수를 센다. 이름은 보이는 머리 글(검색 중 「하위 조직 포함 검색 결과 N명」)과 같다.
test('그룹 멤버 목록은 「소속 멤버」 list, 검색하면 머리 글 이름의 list 이고 행마다 listitem 이다 (WP-3179)', async () => {
  renderPage('/contacts?group=10', {
    handlers: [
      http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([hit(2, '이개발'), hit(3, '최개발')])),
      ...handlers(),
    ],
  })
  await screen.findByTestId('group-member-MEMBER-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const members = screen.getByRole('list', { name: '소속 멤버' })
  const rows = within(screen.getByTestId('group-contact-view')).getAllByTestId(/^group-member-(MEMBER|EXTERNAL)-\d+$/)
  expect(within(members).getAllByRole('listitem')).toHaveLength(rows.length)
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  const found = await screen.findByRole('list', { name: '하위 조직 포함 검색 결과 2명' })
  expect(within(found).getAllByRole('listitem')).toHaveLength(2)
})
