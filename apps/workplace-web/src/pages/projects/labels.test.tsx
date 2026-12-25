// 라벨 — 화면 테스트(WP-971, WP-980, WP-1002 에서 라벨 섹션·필터 바만 띄우게 바꿈).
// 설정 화면의 라벨 권한(WP-394)·편집(#160, WP-660)·삭제와 영향 안내(#148, WP-488)·행 hover 클래스(#308)·헤더 복귀(#667),
// 목록 화면의 라벨 필터 칩(AND 표기 #626, 삭제된 라벨 #609)은 브라우저 없이 판정되므로 e2e/pages/projects/labels.spec.ts 에서 옮겼다.
// 설정에서 만든 라벨을 목록 필터에 적용하는 여러 화면 흐름(@flow)은 E2E 에 남는다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { IssueFilterBar } from '@/pages/projects/components/IssueFilterBar'
import { LabelManagement } from '@/pages/projects/components/LabelManagement'
import ProjectSettingsPage from '@/pages/projects/ProjectSettingsPage'
import { openQuickFacet } from '@/test/kits/projects/quickFilter'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import type { ColorToken, LabelResponse } from '@/types/label'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createLabel } from '../../../e2e/factories/label.factory'
import { createMember, createProject } from '../../../e2e/factories/project.factory'
import { seedStatuses } from '../../../e2e/factories/projectStatus.factory'

const API = '/api/v1/projects/WP'
type Call = { method: string; path: string; body: unknown }

/** 설정 화면 목 — 라벨 목록은 labels 배열을 그대로 준다(POST 는 쌓는다). 쓰기 요청은 calls 에. */
function settingsApi(labels: LabelResponse[], role: 'OWNER' | 'MEMBER' = 'OWNER', extra: RequestHandler[] = []) {
  const calls: Call[] = []
  const record = async (request: Request) => {
    const text = await request.text()
    const call = { method: request.method, path: new URL(request.url).pathname, body: text ? JSON.parse(text) : null }
    calls.push(call)
    return call
  }
  const handlers = [
    ...extra,
    http.get(API, () => HttpResponse.json(createProject())),
    http.get(`${API}/members`, () =>
      HttpResponse.json([
        createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role }),
        createMember({ userId: 2, username: 'owner', name: '오너', role: 'OWNER' }),
      ]),
    ),
    // 팀 프로젝트 멤버 섹션의 조직도 부서(WP-1057) — 없음.
    http.get(`${API}/member-groups`, () => HttpResponse.json([])),
    http.get(`${API}/fields`, () => HttpResponse.json([])),
    http.get(`${API}/issues/group-counts`, () => HttpResponse.json({ groupBy: 'statusId', groups: [] })),
    http.get(`${API}/labels`, () => HttpResponse.json(labels)),
    http.post(`${API}/labels`, async ({ request }) => {
      const { body } = await record(request)
      const created = createLabel({ id: 3, ...(body as { name: string; colorToken: ColorToken }), viewerCanManage: true })
      labels.push(created)
      return HttpResponse.json(created)
    }),
  ]
  return { handlers, calls, record }
}

/** 목록 화면 목 — 이슈 1건, 라벨 목록은 labels. */
function listApi(labels: LabelResponse[]) {
  return [
    http.get(API, () => HttpResponse.json(createProject())),
    http.get(`${API}/labels`, () => HttpResponse.json(labels)),
    http.get(`${API}/views`, () => HttpResponse.json([])),
    http.get(`${API}/issues`, () => HttpResponse.json(createIssueSearchResponse([createIssue({ id: 1, number: 1, title: 'A', status: 'TODO' })], null))),
  ]
}

/**
 * 설정 화면의 「라벨」 섹션(LabelManagement)만 띄운다 — 설정 화면이 주는 것과 같은 props:
 * 멤버면 추가 가능(canCreate), OWNER 여부는 role 로. 수정·삭제 버튼은 라벨의 viewerCanManage 가 정한다.
 */
function renderLabels(api: ReturnType<typeof settingsApi>, role: 'OWNER' | 'MEMBER' = 'OWNER') {
  return renderScreen(<LabelManagement projectKey="WP" canCreate isOwner={role === 'OWNER'} />, {
    path: '/projects/WP/settings',
    handlers: api.handlers,
  })
}

/** 목록 화면의 필터 바(IssueFilterBar)만 띄운다 — 칩·facet 은 URL 을 읽고 쓴다. */
function renderFilterBar(path: string, labels: LabelResponse[]) {
  return renderScreen(<IssueFilterBar projectKey="WP" />, {
    path,
    handlers: [
      ...listApi(labels),
      // facet 후보 조회 — 이 테스트에선 라벨만 있고 나머지는 비어 있다(상태는 시드).
      http.get(`${API}/statuses`, () => HttpResponse.json(seedStatuses())),
      ...['members', 'member-groups', 'types', 'cycles', 'components', 'versions', 'issues/reporters'].map((sub) => http.get(`${API}/${sub}`, () => HttpResponse.json([]))),
    ],
  })
}

describe('라벨 — 설정 화면', () => {
  // WP-394 — 일반 멤버도 라벨을 추가하고(GRAY 기본), 수정·삭제 버튼은 viewerCanManage 라벨에만 보인다.
  test('멤버도 추가하고, 수정·삭제는 손댈 수 있는 라벨에만 보인다', async () => {
    const labels = [
      createLabel({ id: 1, name: '남의라벨', colorToken: 'RED', viewerCanManage: false }),
      createLabel({ id: 2, name: '내라벨', colorToken: 'BLUE', viewerCanManage: true }),
    ]
    const api = settingsApi(labels, 'MEMBER')
    const { user } = renderLabels(api, 'MEMBER')
    const form = await screen.findByTestId('label-create-form')
    expect(await screen.findByTestId('label-row-1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '남의라벨 편집' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '남의라벨 삭제' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '내라벨 편집' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '내라벨 삭제' })).toBeInTheDocument()

    await user.click(within(form).getByLabelText('이름'))
    await user.paste('새라벨')
    await user.click(within(form).getByRole('button', { name: '라벨 추가' }))
    await waitFor(() => expect(api.calls.map((c) => c.body)).toEqual([{ name: '새라벨', colorToken: 'GRAY' }]))
    expect(await screen.findByRole('button', { name: '새라벨 삭제' })).toBeInTheDocument()
  })

  // #160, WP-660 — 편집 창은 현재 이름·색으로 열리고, 겹치는 이름(409)이면 창 안 오류로 남고, 고친 이름+고른 색을 함께 보낸다.
  test('편집 — 이름·색 함께 수정, 이름이 겹치면 창 안 오류', async () => {
    const label = createLabel({ name: '원래이름', colorToken: 'GRAY' })
    const updates: unknown[] = []
    const api = settingsApi([label], 'OWNER', [
      http.all(`${API}/labels/${label.id}`, async ({ request }) => {
        if (request.method !== 'PUT' && request.method !== 'PATCH') return undefined
        const body = (await request.json()) as { name: string; colorToken: ColorToken }
        updates.push(body)
        if (body.name === '다른라벨') return HttpResponse.json({ status: 409, message: '이미 존재하는 라벨 이름입니다: 다른라벨' }, { status: 409 })
        Object.assign(label, body)
        return HttpResponse.json(label)
      }),
    ])
    const { user } = renderLabels(api)
    const row = await screen.findByTestId(`label-row-${label.id}`)
    await user.click(within(row).getByRole('button', { name: '원래이름 편집' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('라벨 편집')
    const input = within(dialog).getByLabelText('이름')
    expect(input).toHaveValue('원래이름')
    await waitFor(() => expect(input).toHaveFocus())
    expect(within(dialog).getByTestId('meta-edit-color-GRAY')).toHaveAttribute('aria-pressed', 'true')

    await user.clear(input)
    await user.paste('다른라벨')
    await user.click(within(dialog).getByTestId('meta-edit-color-BLUE'))
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('이미 존재하는 라벨 이름입니다: 다른라벨')
    expect(input).toHaveValue('다른라벨')

    await user.clear(input)
    await user.paste('새이름')
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(updates.at(-1)).toEqual({ name: '새이름', colorToken: 'BLUE' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  // WP-1386 — 쉼표가 든 이름은 목록 필터(label=)에서 찾을 수 없어 막는다. 칸 아래 문구를 보이고 추가 요청을 보내지 않는다.
  test('추가 — 쉼표가 든 이름은 칸 아래 오류, 요청 없음', async () => {
    const api = settingsApi([], 'OWNER')
    const { user } = renderLabels(api)
    const form = await screen.findByTestId('label-create-form')
    const input = within(form).getByLabelText('이름')
    await user.click(input)
    await user.paste('a,b')
    expect(within(form).getByRole('alert')).toHaveTextContent('라벨 이름에는 쉼표(,)를 쓸 수 없습니다')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(within(form).getByRole('button', { name: '라벨 추가' })).toBeDisabled()
    // Enter 로 제출해도 보내지 않는다.
    await user.keyboard('{Enter}')
    expect(api.calls).toEqual([])

    // 쉼표를 지우면 오류가 사라지고 그 이름으로 만든다.
    await user.clear(input)
    await user.paste('a-b')
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument()
    await user.click(within(form).getByRole('button', { name: '라벨 추가' }))
    await waitFor(() => expect(api.calls.map((c) => c.body)).toEqual([{ name: 'a-b', colorToken: 'GRAY' }]))
  })

  // WP-1561 — 이름이 비었거나 공백뿐인 채 「추가」하면 예전엔 아무 반응이 없었다. 칸 아래 안내·포커스, 요청 없음, 입력하면 안내가 사라진다.
  test('추가 — 공백뿐인 이름은 칸 아래 「이름을 입력해 주세요」, 요청 없음, 이름 칸 포커스', async () => {
    const api = settingsApi([], 'OWNER')
    const { user } = renderLabels(api)
    const form = await screen.findByTestId('label-create-form')
    const input = within(form).getByLabelText('이름')
    await user.click(input)
    await user.paste('   ')
    const add = within(form).getByRole('button', { name: '라벨 추가' })
    // 보이는 글자 「추가」만으로는 이 단추를 찾을 수 없어야 한다(접근 이름이 섹션 이름을 담는다).
    expect(within(form).queryByRole('button', { name: '추가' })).toBeNull()
    // 빈 이름 때문에 단추를 막지 않는다 — 눌러야 안내가 보인다.
    expect(add).toBeEnabled()
    await user.click(add)
    expect(within(form).getByRole('alert')).toHaveTextContent('이름을 입력해 주세요')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-describedby', 'new-label-name-error')
    expect(input).toHaveFocus()
    expect(api.calls).toEqual([])

    // 이어서 쉼표 든 이름을 넣으면 빈 이름 안내는 지워지고 쉼표 오류 하나만 보인다(칸 아래 오류는 한 번에 하나).
    await user.paste('a,b')
    expect(within(form).getAllByRole('alert')).toHaveLength(1)
    expect(within(form).getByRole('alert')).toHaveTextContent('라벨 이름에는 쉼표(,)를 쓸 수 없습니다')

    await user.clear(input)
    await user.paste('새라벨')
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument()
    await user.click(add)
    await waitFor(() => expect(api.calls.map((c) => c.body)).toEqual([{ name: '새라벨', colorToken: 'GRAY' }]))
  })

  // WP-1386 — 편집 창도 쉼표 든 새 이름은 창 안 오류로 막고, 이미 있는 쉼표 라벨은 이름 그대로 색만 바꿔 저장할 수 있다.
  test('편집 — 쉼표 든 새 이름은 막고, 기존 쉼표 라벨의 색만 바꾸기는 된다', async () => {
    const label = createLabel({ name: 'a,b', colorToken: 'GRAY' })
    const updates: unknown[] = []
    const api = settingsApi([label], 'OWNER', [
      http.patch(`${API}/labels/${label.id}`, async ({ request }) => {
        const body = (await request.json()) as { name: string; colorToken: ColorToken }
        updates.push(body)
        Object.assign(label, body)
        return HttpResponse.json(label)
      }),
    ])
    const { user } = renderLabels(api)
    const row = await screen.findByTestId(`label-row-${label.id}`)
    await user.click(within(row).getByRole('button', { name: 'a,b 편집' }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByLabelText('이름')
    // 지금 이름 그대로 열리면 오류가 없다.
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()

    await user.clear(input)
    await user.paste('a,c')
    const alert = within(dialog).getByRole('alert')
    expect(alert).toHaveTextContent('라벨 이름에는 쉼표(,)를 쓸 수 없습니다')
    // 오류 문구는 이름 칸에 이어져 보조기기가 칸과 함께 읽는다.
    expect(input).toHaveAttribute('aria-describedby', alert.id)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled()
    await user.keyboard('{Enter}')
    expect(updates).toEqual([])

    // 이름을 되돌리고 색만 바꾸면 저장된다(이름도 함께 보낸다).
    await user.clear(input)
    await user.paste('a,b')
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    await user.click(within(dialog).getByTestId('meta-edit-color-BLUE'))
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(updates).toEqual([{ name: 'a,b', colorToken: 'BLUE' }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  // #148, WP-488 — 삭제는 붙은 이슈 수를 알리는 확인창을 거쳐 DELETE, 행이 사라진다.
  test('삭제 — 영향 안내 확인창 뒤 DELETE', async () => {
    const label = createLabel({ name: '삭제대상', colorToken: 'RED' })
    const labels = [label]
    const deletes: string[] = []
    const api = settingsApi(labels, 'OWNER', [
      http.get(`${API}/labels/${label.id}/issue-count`, () => HttpResponse.json({ count: 3 })),
      http.delete(`${API}/labels/${label.id}`, ({ request }) => {
        deletes.push(new URL(request.url).pathname)
        labels.splice(0)
        return new HttpResponse(null, { status: 204 })
      }),
    ])
    const { user } = renderLabels(api)
    const row = await screen.findByTestId(`label-row-${label.id}`)
    await user.click(within(row).getByRole('button', { name: '삭제대상 삭제' }))
    const alert = await screen.findByRole('alertdialog')
    expect(await within(alert).findByTestId('delete-impact')).toHaveTextContent('이 라벨이 붙은 이슈 3개에서 라벨이 빠집니다.')
    const buttons = within(alert).getAllByRole('button', { name: '삭제' })
    await user.click(buttons[buttons.length - 1])
    await waitFor(() => expect(deletes).toEqual([`${API}/labels/${label.id}`]))
    await waitFor(() => expect(screen.queryByTestId(`label-row-${label.id}`)).not.toBeInTheDocument())
  })

  /** WP-3553 — 삭제가 목록에 반영되는 목. status 가 500 이면 목록은 그대로 두고 실패한다. 요청한 id 는 deletes 에. */
  function deletableApi(labels: LabelResponse[], role: 'OWNER' | 'MEMBER' = 'OWNER', status = 204) {
    const deletes: number[] = []
    const api = settingsApi(labels, role, [
      http.get(`${API}/labels/:id/issue-count`, () => HttpResponse.json({ count: 0 })),
      http.delete(`${API}/labels/:id`, ({ params }) => {
        const id = Number(params.id)
        deletes.push(id)
        if (status !== 204) return HttpResponse.json({ status, message: '삭제 실패' }, { status })
        labels.splice(labels.findIndex((l) => l.id === id), 1)
        return new HttpResponse(null, { status })
      }),
    ])
    return { api, deletes }
  }

  /** WP-3553 — 키보드만으로 지운다. 「삭제」 단추에서 Enter → 확인 창의 「삭제」에서 Enter. */
  async function deleteByKeyboard(user: ReturnType<typeof renderLabels>['user'], name: string) {
    ;(await screen.findByRole('button', { name: `${name} 삭제` })).focus()
    await user.keyboard('{Enter}')
    const alert = await screen.findByRole('alertdialog')
    within(alert).getByRole('button', { name: '삭제' }).focus()
    await user.keyboard('{Enter}')
  }

  const gone = (name: string) =>
    waitFor(() => expect(screen.queryByRole('button', { name: `${name} 삭제` })).not.toBeInTheDocument())

  // WP-3553 — 지운 행의 단추가 사라져도 초점이 body 로 떨어지지 않고 목록 가까이에 남는다.
  test('삭제 — 키보드로 지우면 초점이 다음 라벨의 삭제 단추로, 마지막 라벨이면 앞 라벨로, 다 지우면 이름 칸으로 간다(WP-3553)', async () => {
    const labels = ['A', 'B', 'C'].map((name) => createLabel({ name, viewerCanManage: true }))
    const { api } = deletableApi(labels)
    const { user } = renderLabels(api)

    await deleteByKeyboard(user, 'B')
    await gone('B')
    await waitFor(() => expect(screen.getByRole('button', { name: 'C 삭제' })).toHaveFocus())

    await deleteByKeyboard(user, 'C')
    await gone('C')
    await waitFor(() => expect(screen.getByRole('button', { name: 'A 삭제' })).toHaveFocus())

    await deleteByKeyboard(user, 'A')
    await gone('A')
    await waitFor(() => expect(screen.getByLabelText('이름')).toHaveFocus())
  })

  // WP-3553 — 같은 자리에 온 라벨에 「삭제」 단추가 없으면 행 자체가 초점을 받는다.
  test('삭제 — 다음 라벨을 손댈 수 없으면 그 행으로 간다(WP-3553)', async () => {
    const mine = createLabel({ name: '내라벨', viewerCanManage: true })
    const theirs = createLabel({ name: '남의라벨', viewerCanManage: false })
    const { api } = deletableApi([mine, theirs], 'MEMBER')
    const { user } = renderLabels(api, 'MEMBER')

    await deleteByKeyboard(user, '내라벨')
    await gone('내라벨')
    await waitFor(() => expect(screen.getByTestId(`label-row-${theirs.id}`)).toHaveFocus())
  })

  // WP-3553 — 실패하면 행이 남으니 초점도 연 단추에 그대로 있어야 한다(회귀 방지).
  test('삭제 — 실패하면 그 라벨의 삭제 단추에 초점이 남는다(WP-3553)', async () => {
    const label = createLabel({ name: '남는라벨', viewerCanManage: true })
    const { api, deletes } = deletableApi([label], 'OWNER', 500)
    const { user } = renderLabels(api)

    await deleteByKeyboard(user, '남는라벨')
    await waitFor(() => expect(deletes).toEqual([label.id]))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId(`label-row-${label.id}`)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '남는라벨 삭제' })).toHaveFocus())
  })

  // WP-488 — 붙은 이슈가 0건이면 영향 안내를 그리지 않는다.
  test('삭제 확인창 — 붙은 이슈가 없으면 영향 안내가 없다', async () => {
    const label = createLabel({ name: '빈라벨', colorToken: 'GRAY' })
    let counted = 0
    const api = settingsApi([label], 'OWNER', [
      http.get(`${API}/labels/${label.id}/issue-count`, () => {
        counted++
        return HttpResponse.json({ count: 0 })
      }),
    ])
    const { user } = renderLabels(api)
    const row = await screen.findByTestId(`label-row-${label.id}`)
    await user.click(within(row).getByRole('button', { name: '빈라벨 삭제' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    await waitFor(() => expect(counted).toBeGreaterThan(0))
    expect(screen.queryByTestId('delete-impact')).not.toBeInTheDocument()
  })

  // #308 — 라벨 행은 클릭 가능 행의 hover 피드백 클래스를 갖는다.
  test('라벨 행에 hover 스타일 클래스가 붙는다', async () => {
    const label = createLabel({ name: 'hover-test', colorToken: 'BLUE' })
    renderLabels(settingsApi([label]))
    const row = await screen.findByTestId(`label-row-${label.id}`)
    expect(row).toHaveClass('hover:bg-accent/50', 'transition-colors')
  })

  // WP-3136 — 라벨이 없을 때 공용 EmptyState 규격(text-sm font-medium)으로 안내한다.
  test('라벨이 없으면 공용 EmptyState 규격의 빈 상태 안내가 보인다', async () => {
    renderLabels(settingsApi([]))
    const empty = await screen.findByTestId('label-empty')
    const title = within(empty).getByText('라벨이 없습니다')
    expect(title).toHaveClass('text-sm', 'font-medium')
  })

  // #667 — 설정 화면 헤더에 프로젝트 키와 「프로젝트로 돌아가기」, 누르면 프로젝트 홈.
  test('헤더의 프로젝트 복귀 버튼', async () => {
    // 헤더는 설정 화면(ProjectSettingsPage) 것이라 화면 전체를 띄운다. 섹션들이 부르는 부가 조회는 셸 기본값이 받는다.
    const { user, location } = renderScreen(
      <Routes>
        <Route path="/projects/:key/settings" element={<ProjectSettingsPage />} />
      </Routes>,
      { path: '/projects/WP/settings', handlers: [...settingsApi([]).handlers, ...shellHandlers] },
    )
    const header = await screen.findByTestId('page-header')
    await waitFor(() => expect(header).toHaveTextContent('WP'))
    await user.click(within(header).getByRole('button', { name: '프로젝트로 돌아가기' }))
    await waitFor(() => expect(location()).toBe('/projects/WP/issues'))
  })
})

describe('라벨 — 목록 필터 칩', () => {
  // #626 — 라벨 facet 은 고르기 전부터 AND 안내, 1개면 표기 없음, 2개면 「외 1 (모두 포함)」과 title, URL 은 두 id.
  test('라벨 2개 이상이면 AND(모두 포함) 표기', async () => {
    const a = createLabel({ name: '라벨A', colorToken: 'RED' })
    const b = createLabel({ name: '라벨B', colorToken: 'BLUE' })
    const { user, location } = renderFilterBar('/projects/WP', [a, b])
    await openQuickFacet(user, 'label')
    expect(await screen.findByTestId('facet-value-label-and-hint')).toHaveTextContent('모두 가진')

    await user.click(screen.getByTestId(`facet-value-label-${a.id}`))
    const chip = await screen.findByTestId('quick-filter-label')
    expect(chip).not.toHaveTextContent('모두 포함')

    await user.click(screen.getByTestId(`facet-value-label-${b.id}`))
    await waitFor(() => expect(screen.getByTestId('quick-filter-label')).toHaveTextContent('외 1'))
    const chip2 = screen.getByTestId('quick-filter-label')
    expect(chip2).toHaveTextContent('모두 포함')
    expect(chip2.getAttribute('title')).toBe('선택한 라벨을 모두 가진 항목만 표시') // WP-2676 받침에 맞는 조사
    const label = new URLSearchParams(location().split('?')[1]).get('label')
    expect(label?.split(',').map(Number).sort()).toEqual([a.id, b.id].sort())
  })

  // #609 — 지워진 라벨 id 를 가리키는 URL 필터는 원시 id 대신 「알 수 없음」.
  test('삭제된 라벨을 가리키는 필터는 플레이스홀더를 보인다', async () => {
    const { user } = renderFilterBar('/projects/WP?label=99999', [createLabel({ id: 7, name: '남은라벨' })])
    const chip = await screen.findByTestId('quick-filter-label')
    // 칩을 열어 라벨 목록이 들어온 뒤에 본다 — 목록이 오기 전에는 어떤 값이든 플레이스홀더라 판정이 비어 버린다.
    await user.click(within(chip).getAllByRole('button')[0])
    expect(await screen.findByText('남은라벨')).toBeInTheDocument()
    expect(chip).toHaveTextContent('알 수 없음')
    expect(chip).not.toHaveTextContent('99999')
  })
})
