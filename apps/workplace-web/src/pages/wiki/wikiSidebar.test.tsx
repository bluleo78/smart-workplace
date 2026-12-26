// 노트 사이드바(스페이스 선택·만들기·삭제·멤버·트리 행 액션·이동 대화상자) — 화면 컴포넌트 테스트(WP-971, WP-995, WP-983).
// 폼 → payload, 응답 → 트리, 권한·조건부 렌더, 4xx 안내, 이동 주소는 브라우저 없이 판정되므로 아래 E2E 에서 옮겼다.
//   wiki-space-create · wiki-space-delete · wiki-members · wiki-tree · wiki-move-dialog(자기 하위 제외) · wiki-permissions(VIEWER 트리)
//   · wiki.spec(사이드바 삭제·스페이스 선택기)
// 끌어 옮기기(@input)·버튼 크기·터치 ⋯ 배치(@layout)는 E2E 에 남는다. 사이드바만 renderScreen 으로 띄운다(에디터 모듈을 불러오지 않는다).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, onTestFinished, test } from 'vitest'

import { WikiSidebar } from '@/components/wiki/WikiSidebar'
import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { DRAGGABLE_PAGE_ROLE_DESCRIPTION } from '@/lib/dnd/useSortableItem'
import { listenRenderProbe } from '@/lib/renderProbe'
import { wikiLastSpaceKey, writeWikiLastVisited } from '@/lib/wikiLastVisited'
import { fireAtTimeStamp } from '@/test/imeEvents'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { WikiMember, WikiPageSummary, WikiSpace } from '@/types/wiki'

import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiSidebarRoutes } from './testkit-b3'

const PERSONAL = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })

type Opts = {
  path?: string
  spaces?: () => WikiSpace[]
  tree?: (spaceId: number) => WikiPageSummary[]
  handlers?: RequestHandler[]
}

/** 사이드바를 띄운다 — 스페이스·트리 조회는 함수로 받아 쓰기 뒤 재조회에 바뀐 값을 돌려줄 수 있다. */
function open({ path = '/wiki/spaces/1', spaces = () => [PERSONAL], tree = () => [], handlers = [] }: Opts = {}) {
  return renderScreen(<WikiSidebarRoutes />, {
    path,
    handlers: [
      ...handlers,
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json(spaces())),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) => HttpResponse.json(tree(Number(params.id)))),
    ],
  })
}

/** 처리되지 않은 거부를 이 테스트 동안만 삼킨다(vitest 의 전역 감시를 잠시 떼었다가 되돌린다). */
function swallowRejections() {
  const listeners = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  const swallow = () => {}
  process.on('unhandledRejection', swallow)
  return () => {
    process.off('unhandledRejection', swallow)
    for (const l of listeners) process.on('unhandledRejection', l)
  }
}

/** 스페이스 선택 상자를 열어 「새 스페이스」 항목으로 만들기 대화상자를 띄운다. */
async function openCreateDialog(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(await screen.findByRole('combobox'))
  await user.click(await screen.findByTestId('wiki-space-create-item'))
  return screen.findByTestId('wiki-space-create-dialog')
}

/** 행의 ⋯ 메뉴를 열어 항목을 고른다(호버로만 보이는 버튼이지만 DOM 에는 있다 — 호버 노출은 E2E 몫). */
async function rowMenu(user: ReturnType<typeof renderScreen>['user'], id: number, item: string) {
  const row = await screen.findByTestId(`wiki-tree-row-${id}`)
  await user.click(within(row).getByRole('button', { name: /페이지 메뉴$/ }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

/** 값을 넣기만 하므로 user.type(키당 25ms) 대신 change 로 넣는다 — 조합 이벤트와 섞이지 않게(WP-1928 리뷰 후속 ③, #1696). */
function setInputValue(input: Element, value: string) {
  fireEvent.change(input, { target: { value } })
}

// ── 스페이스 만들기(wiki-space-create) ─────────────────────────────────────────

test('드롭다운의 새 스페이스 → 이름만 POST 하고 새 스페이스로 이동하며 목록에 반영된다', async () => {
  let created: WikiSpace | null = null
  const posts: unknown[] = []
  const { user, location } = open({
    spaces: () => [PERSONAL, ...(created ? [created] : [])],
    handlers: [
      http.post('/api/v1/wiki/spaces', async ({ request }) => {
        const body = (await request.json()) as { name: string }
        posts.push(body)
        created = wikiSpace({ id: 5, type: 'TEAM', name: body.name, role: 'OWNER' })
        return HttpResponse.json(created)
      }),
    ],
  })
  await openCreateDialog(user)
  // placeholder 예시 문구는 「노트」 용어로 통일(#634).
  expect(screen.getByTestId('wiki-space-create-input')).toHaveAttribute('placeholder', '예: 제품팀 노트')
  await user.type(screen.getByTestId('wiki-space-create-input'), '제품팀 노트')
  await user.click(screen.getByTestId('wiki-space-create-confirm'))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/5'))
  expect(posts).toEqual([{ name: '제품팀 노트' }])
  await user.click(await screen.findByRole('combobox'))
  expect(await screen.findByRole('option', { name: '제품팀 노트' })).toBeInTheDocument()
})

test('스페이스 이름이 비거나 공백뿐이면 만들기 버튼이 비활성이다', async () => {
  const { user } = open()
  await openCreateDialog(user)
  expect(screen.getByTestId('wiki-space-create-confirm')).toBeDisabled()
  await user.type(screen.getByTestId('wiki-space-create-input'), '   ')
  expect(screen.getByTestId('wiki-space-create-confirm')).toBeDisabled()
})

test('만들기 버튼을 같은 틱에 두 번 눌러도 생성 요청은 1번만 나간다', async () => {
  let posts = 0
  const { user, location } = open({
    handlers: [
      http.post('/api/v1/wiki/spaces', async ({ request }) => {
        posts++
        const { name } = (await request.json()) as { name: string }
        return HttpResponse.json(wikiSpace({ id: 5, name, role: 'OWNER' }))
      }),
    ],
  })
  await openCreateDialog(user)
  await user.type(screen.getByTestId('wiki-space-create-input'), '동시생성테스트공간')
  // React 가 disabled 를 반영하기 전에 두 번 — fireEvent 는 클릭마다 다시 그려 두 번째가 막히므로 원시 이벤트를 연달아 보낸다.
  const confirm = screen.getByTestId('wiki-space-create-confirm')
  act(() => {
    confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await waitFor(() => expect(location()).toBe('/wiki/spaces/5'))
  expect(posts).toBe(1)
})

test('조합 중 Enter(isComposing / keyCode 229)는 스페이스를 만들지 않는다', async () => {
  let posts = 0
  const { user } = open({
    handlers: [
      http.post('/api/v1/wiki/spaces', async () => {
        posts++
        return HttpResponse.json(wikiSpace({ id: 5, name: '조합 중', role: 'OWNER' }))
      }),
    ],
  })
  await openCreateDialog(user)
  const input = screen.getByTestId('wiki-space-create-input')
  // 이름이 있어야 제출 가드(빈 이름)가 막지 않고 실제 제출이 시도된다.
  setInputValue(input, '조합확인중')
  // 한글 조합 확정용 Enter — 글자를 확정하는 키이지 제출이 아니다(WP-1928).
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  await new Promise((r) => setTimeout(r, 100))
  expect(posts).toBe(0)
  expect(screen.getByTestId('wiki-space-create-dialog')).toBeInTheDocument()
})

// WP-1928: macOS Chrome 꼬리 Enter — 조합 Enter → compositionend 직후에 오는 비조합 Enter 도 제출이 아니다(훅의 trailingFromRef 가 한 번만 무시).
test('조합 종료 뒤 따라오는 Enter(꼬리 Enter)도 스페이스를 만들지 않는다', async () => {
  let posts = 0
  const { user, location } = open({
    handlers: [
      http.post('/api/v1/wiki/spaces', async () => {
        posts++
        return HttpResponse.json(wikiSpace({ id: 5, name: '조합 중', role: 'OWNER' }))
      }),
    ],
  })
  await openCreateDialog(user)
  const input = screen.getByTestId('wiki-space-create-input')
  setInputValue(input, '조합확인중')
  // 세 이벤트의 timeStamp 를 고정값으로 넣는다 — 실제 시각에 기대면 바쁜 CI 에서 세 이벤트 사이가 100ms(훅의 창)를 넘겨 흔들린다(WP-1928 리뷰 후속 ①, #1696).
  fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }), 1000)
  fireAtTimeStamp(input, new CompositionEvent('compositionend', { bubbles: true }), 1010)
  fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), 1020)
  await new Promise((r) => setTimeout(r, 100))
  expect(posts).toBe(0)
  expect(screen.getByTestId('wiki-space-create-dialog')).toBeInTheDocument()
  // 전달 반증 — 위 세 이벤트가 실제로 React 에 도달해 꼬리를 한 번 소비했는지, 그 뒤의 Enter 는 제출된다(공허 통과 방어, WP-1928 리뷰 후속).
  fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), 5000)
  await waitFor(() => expect(location()).toBe('/wiki/spaces/5'))
  expect(posts).toBe(1)
})

// WP-1928: 조합 중 Enter 만 막는다 — 조합이 아닌 평소 Enter 로는 여전히 만들어진다(제출 경로 회귀 방지).
test('조합이 아닌 Enter 는 스페이스를 만든다', async () => {
  let posts = 0
  const { user, location } = open({
    handlers: [
      http.post('/api/v1/wiki/spaces', async ({ request }) => {
        posts++
        const { name } = (await request.json()) as { name: string }
        return HttpResponse.json(wikiSpace({ id: 5, name, role: 'OWNER' }))
      }),
    ],
  })
  await openCreateDialog(user)
  const input = screen.getByTestId('wiki-space-create-input')
  setInputValue(input, '엔터로생성')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(location()).toBe('/wiki/spaces/5'))
  expect(posts).toBe(1)
  // 제출이 끝나면 대화상자도 닫힌다 — 드라이브 쪽 테스트와 같은 단언(WP-1928 리뷰 후속 ②, #1696).
  expect(screen.queryByTestId('wiki-space-create-dialog')).not.toBeInTheDocument()
})

test('취소하고 다시 열면 이전 입력값이 남지 않는다', async () => {
  const { user } = open()
  await openCreateDialog(user)
  await user.type(screen.getByTestId('wiki-space-create-input'), '임시 테스트 스페이스')
  await user.click(screen.getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('wiki-space-create-dialog')).not.toBeInTheDocument())
  await openCreateDialog(user)
  expect(screen.getByTestId('wiki-space-create-input')).toHaveValue('')
})

test('이미 있는 이름이면 409 메시지를 인라인으로 보이고 대화상자를 유지한다(#696)', async () => {
  const { user, location } = open({
    handlers: [
      http.post('/api/v1/wiki/spaces', () =>
        HttpResponse.json({ message: '이미 존재하는 스페이스 이름입니다: 중복 스페이스' }, { status: 409 }),
      ),
    ],
  })
  await openCreateDialog(user)
  await user.type(screen.getByTestId('wiki-space-create-input'), '중복 스페이스')
  await user.click(screen.getByTestId('wiki-space-create-confirm'))
  expect(await screen.findByTestId('wiki-space-create-error')).toHaveTextContent('이미 존재하는 스페이스 이름입니다: 중복 스페이스')
  expect(screen.getByTestId('wiki-space-create-dialog')).toBeInTheDocument()
  expect(location()).toBe('/wiki/spaces/1')
})

test('스페이스 선택기는 shadcn Select(combobox)이고 다른 스페이스를 고르면 그 주소로 간다(#244)', async () => {
  const second = wikiSpace({ id: 2, type: 'PERSONAL', name: '두 번째 스페이스', role: 'OWNER' })
  const { user, location, container } = open({ spaces: () => [PERSONAL, second] })
  // 선택기는 「노트 스페이스」라는 이름으로 읽히고 값(지금 스페이스)은 그대로 보인다(WP-1436).
  const trigger = await screen.findByRole('combobox', { name: '노트 스페이스' })
  await waitFor(() => expect(trigger).toHaveTextContent('내 노트'))
  expect(container.querySelector('select')).toBeNull()
  await user.click(trigger)
  await user.click(await screen.findByRole('option', { name: '두 번째 스페이스' }))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/2'))
})

test('스페이스 선택 상자는 개인 / 팀 / 프로젝트 묶음으로 나뉘고, 프로젝트 공간은 이름 순에 key 가 붙는다(WP-1480)', async () => {
  const team = wikiSpace({ id: 2, name: '제품팀', role: 'OWNER' })
  const mobile = wikiSpace({ id: 3, name: '모바일 앱', projectKey: 'MOB', role: 'EDITOR' })
  const wp = wikiSpace({ id: 4, name: 'Gen:iA Works 프로젝트', projectKey: 'WP', role: 'EDITOR' })
  const { user, location } = open({ path: '/wiki/spaces/3', spaces: () => [PERSONAL, mobile, team, wp] })
  const trigger = await screen.findByRole('combobox', { name: '노트 스페이스' })
  // 선택 칸에는 이름만 — 프로젝트 key 는 목록 항목에만 붙는다.
  await waitFor(() => expect(trigger).toHaveTextContent(/^모바일 앱$/))
  await user.click(trigger)
  const groups = await screen.findAllByRole('group')
  expect(groups.map((g) => [within(g).getAllByRole('option').map((o) => o.textContent)])).toEqual([
    [['내 노트']],
    [['제품팀']],
    // 한국어 정렬 — 한글 이름이 로마자 이름보다 앞선다.
    [['모바일 앱 MOB', 'Gen:iA Works 프로젝트 WP']],
  ])
  expect(screen.getByTestId('wiki-space-group-personal')).toHaveTextContent(/^개인/)
  expect(screen.getByTestId('wiki-space-group-team')).toHaveTextContent(/^팀/)
  expect(screen.getByTestId('wiki-space-group-project')).toHaveTextContent(/^프로젝트/)
  // 상자 아래로 펼친다(popper) — 기본(item-aligned)은 프로젝트 공간을 고른 채 열면 목록을 위로 밀어 「개인 / 팀」 제목이 잘린다.
  expect(screen.getByRole('listbox').closest('[data-radix-popper-content-wrapper]')).not.toBeNull()
  await user.click(screen.getByRole('option', { name: 'Gen:iA Works 프로젝트 WP' }))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/4'))
})

test('목록에 없는 공간 id 면 선택 칸이 비지 않고 자리표시 문구를 보인다(WP-1480)', async () => {
  open({ path: '/wiki/spaces/99', spaces: () => [PERSONAL] })
  const trigger = await screen.findByRole('combobox', { name: '노트 스페이스' })
  await waitFor(() => expect(trigger).toHaveTextContent('노트 스페이스 선택'))
  expect(screen.getByTestId('wiki-space-select-placeholder')).toBeInTheDocument()
})

test('팀 공간이 없으면 「팀」 묶음은 제목도 없다(WP-1480)', async () => {
  const { user } = open({ spaces: () => [PERSONAL, wikiSpace({ id: 3, name: '모바일 앱', projectKey: 'MOB' })] })
  await user.click(await screen.findByRole('combobox', { name: '노트 스페이스' }))
  expect(await screen.findByTestId('wiki-space-group-project')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-space-group-personal')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-space-group-team')).not.toBeInTheDocument()
})

// ── 스페이스 삭제(wiki-space-delete) ─────────────────────────────────────────

const TEAM = wikiSpace({ id: 2, name: '제품기획팀', role: 'OWNER' })
const TEAM_TREE = [
  wikiPageSummary({ id: 11, title: '제품 로드맵', position: 0 }),
  wikiPageSummary({ id: 12, parentId: 11, title: '2026 하반기', position: 0 }),
  wikiPageSummary({ id: 13, title: '회의록', position: 1 }),
]

/** 팀 스페이스(2)를 연 사이드바 — DELETE 응답 상태를 정하고, 성공하면 목록에서 팀이 빠진다. */
function openTeam(deleteStatus = 204, team: WikiSpace = TEAM) {
  let spaces: WikiSpace[] = [PERSONAL, team]
  const deletes: string[] = []
  const view = open({
    path: '/wiki/spaces/2',
    spaces: () => spaces,
    tree: (id) => (id === 2 ? TEAM_TREE : []),
    handlers: [
      http.delete('/api/v1/wiki/spaces/2', ({ request }) => {
        deletes.push(new URL(request.url).pathname)
        if (deleteStatus !== 204) return HttpResponse.json({ status: deleteStatus, message: '서버 오류' }, { status: deleteStatus })
        spaces = [PERSONAL]
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  return { ...view, deletes }
}

test('OWNER 가 ⋯ 메뉴에서 팀 스페이스를 지우면 페이지 수를 알린 뒤 DELETE 하고 /wiki 로 간다', async () => {
  const { user, location, deletes } = openTeam()
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  await user.click(await screen.findByTestId('wiki-space-delete'))
  const dialog = await screen.findByTestId('wiki-space-delete-dialog')
  // 함께 지워지는 규모 — 하위 페이지까지 센 페이지 수와 스페이스 이름.
  expect(dialog).toHaveTextContent('"제품기획팀" 스페이스와 페이지 3개가 함께 영구 삭제됩니다')
  await user.click(within(dialog).getByTestId('wiki-space-delete-confirm'))
  expect(await screen.findByText('스페이스를 삭제했습니다')).toBeInTheDocument()
  expect(deletes).toEqual(['/api/v1/wiki/spaces/2'])
  // /wiki 의 첫 스페이스 이동은 wikiPage.test.tsx(WikiIndexRedirect)가 본다.
  await waitFor(() => expect(location()).toBe('/wiki'))
})

test('스페이스 삭제가 실패하면 서버 사유를 안내하고 확인 창을 남긴 채 그 스페이스에 머문다', async () => {
  const { user, location } = openTeam(500)
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  await user.click(await screen.findByTestId('wiki-space-delete'))
  await user.click(await screen.findByTestId('wiki-space-delete-confirm'))
  expect(await screen.findByText('서버 오류')).toBeInTheDocument()
  expect(location()).toBe('/wiki/spaces/2')
  expect(screen.getByTestId('wiki-space-delete-confirm')).toBeEnabled()
})

test('팀 스페이스 OWNER 가 아니면 ⋯ 메뉴에 멤버만 있고 삭제는 없다', async () => {
  const { user } = openTeam(204, { ...TEAM, role: 'EDITOR' })
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  expect(await screen.findByTestId('wiki-space-members')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-space-delete')).not.toBeInTheDocument()
})

test('프로젝트 노트 공간은 OWNER 여도 ⋯ 메뉴에 삭제가 없다(WP-1480)', async () => {
  const { user } = openTeam(204, { ...TEAM, projectKey: 'WP' })
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  expect(await screen.findByTestId('wiki-space-members')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-space-delete')).not.toBeInTheDocument()
})

// ── 스페이스 이름 바꾸기(wiki-space-rename, WP-2271) ─────────────────────────────

/** 팀 스페이스(2)를 연 사이드바 — PATCH 응답 상태를 정하고, 성공하면 목록의 이름이 바뀐다. hold 가 있으면 그 약속이 풀릴 때까지 응답을 붙든다. */
function openRename(team: WikiSpace = TEAM, patchStatus = 200, hold?: Promise<void>) {
  let spaces: WikiSpace[] = [PERSONAL, team]
  const patches: unknown[] = []
  const view = open({
    path: '/wiki/spaces/2',
    spaces: () => spaces,
    tree: (id) => (id === 2 ? TEAM_TREE : []),
    handlers: [
      http.patch('/api/v1/wiki/spaces/2', async ({ request }) => {
        const body = (await request.json()) as { name: string }
        patches.push(body)
        if (hold) await hold
        if (patchStatus !== 200)
          return HttpResponse.json({ status: patchStatus, message: '이미 존재하는 스페이스 이름입니다' }, { status: patchStatus })
        const renamed = { ...team, name: body.name }
        spaces = [PERSONAL, renamed]
        return HttpResponse.json(renamed)
      }),
    ],
  })
  return { ...view, patches }
}

/** ⋯ 메뉴를 열어 「이름 바꾸기」로 창을 띄운다. */
async function openRenameDialog(user: ReturnType<typeof renderScreen>['user']) {
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  await user.click(await screen.findByTestId('wiki-space-rename'))
  return screen.findByTestId('wiki-rename-space-dialog')
}

test('소유자 팀 스페이스 메뉴 맨 위에 이름 바꾸기', async () => {
  const { user } = openRename()
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  const items = await screen.findAllByRole('menuitem')
  expect(items[0]).toHaveTextContent('이름 바꾸기')
  expect(items[0]).toHaveAttribute('data-testid', 'wiki-space-rename')
  expect(screen.queryByTestId('wiki-space-rename-disabled')).not.toBeInTheDocument()
})

test('편집자·보기·개인 스페이스에는 없다', async () => {
  for (const role of ['EDITOR', 'VIEWER'] as const) {
    const { user, unmount } = openRename({ ...TEAM, role })
    await screen.findByText('회의록')
    await user.click(screen.getByTestId('wiki-space-menu'))
    expect(await screen.findByTestId('wiki-space-members')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-space-rename')).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-space-rename-disabled')).not.toBeInTheDocument()
    unmount()
  }
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-space-menu'))
  expect(await screen.findByTestId('wiki-space-shared-pages')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-space-rename')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-space-rename-disabled')).not.toBeInTheDocument()
})

test('프로젝트 노트 공간 소유자에게 비활성 항목', async () => {
  const { user, unmount } = openRename({ ...TEAM, projectKey: 'WP' })
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  const disabled = await screen.findByTestId('wiki-space-rename-disabled')
  expect(disabled).toHaveAttribute('aria-disabled', 'true')
  expect(disabled).toHaveTextContent('이름 바꾸기')
  // 왜 못 바꾸는지를 보조기기에도 잇는다 — 항목 이름에는 섞이지 않는다.
  expect(disabled).toHaveAccessibleDescription('프로젝트 이름을 따라갑니다 — 프로젝트 설정에서 바꾸세요')
  expect(disabled).toHaveAccessibleName('이름 바꾸기')
  expect((await screen.findAllByRole('menuitem'))[0]).toBe(disabled)
  expect(screen.queryByTestId('wiki-space-rename')).not.toBeInTheDocument()
  // 키보드 사용자도 이 항목에 닿아 이유를 들을 수 있다 — 화살표 이동이 건너뛰지 않는다.
  await user.keyboard('{ArrowDown}')
  expect(disabled).toHaveFocus()
  // 골라도 아무 일도 없다 — 이름 창이 열리지 않는다.
  await user.click(disabled)
  expect(screen.queryByTestId('wiki-rename-space-dialog')).not.toBeInTheDocument()
  unmount()

  // 편집자에게는 프로젝트 공간이어도 보이지 않는다.
  const editor = openRename({ ...TEAM, role: 'EDITOR', projectKey: 'WP' })
  await screen.findByText('회의록')
  await editor.user.click(screen.getByTestId('wiki-space-menu'))
  expect(await screen.findByTestId('wiki-space-members')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-space-rename-disabled')).not.toBeInTheDocument()
})

test('새 이름 저장 → PATCH payload {name:"새 이름"} 후 창 닫힘', async () => {
  const { user, patches } = openRename()
  const dialog = await openRenameDialog(user)
  expect(dialog).toHaveTextContent('스페이스 이름 바꾸기')
  expect(dialog).toHaveTextContent('페이지·멤버·공유 링크는 그대로 유지됩니다')
  const input = within(dialog).getByTestId('wiki-rename-space-name') as HTMLInputElement
  expect(input).toHaveValue('제품기획팀')
  setInputValue(input, '  새 이름 ')
  await user.click(within(dialog).getByTestId('wiki-rename-space-submit'))
  expect(await screen.findByText('스페이스 이름을 바꿨습니다')).toBeInTheDocument()
  expect(patches).toEqual([{ name: '새 이름' }])
  await waitFor(() => expect(screen.queryByTestId('wiki-rename-space-dialog')).not.toBeInTheDocument())
})

test('같은 이름 미전송', async () => {
  const { user, patches } = openRename()
  const dialog = await openRenameDialog(user)
  setInputValue(within(dialog).getByTestId('wiki-rename-space-name'), '  제품기획팀 ')
  await user.click(within(dialog).getByTestId('wiki-rename-space-submit'))
  await waitFor(() => expect(screen.queryByTestId('wiki-rename-space-dialog')).not.toBeInTheDocument())
  expect(patches).toEqual([])
})

test('취소하면 요청 없이 창이 닫힌다', async () => {
  const { user, patches } = openRename()
  const dialog = await openRenameDialog(user)
  setInputValue(within(dialog).getByTestId('wiki-rename-space-name'), '다른 이름')
  await user.click(within(dialog).getByTestId('wiki-rename-space-cancel'))
  await waitFor(() => expect(screen.queryByTestId('wiki-rename-space-dialog')).not.toBeInTheDocument())
  expect(patches).toEqual([])
})

test('빈 이름 → 문구, 요청 없음, 창 유지', async () => {
  const { user, patches } = openRename()
  const dialog = await openRenameDialog(user)
  setInputValue(within(dialog).getByTestId('wiki-rename-space-name'), '   ')
  await user.click(within(dialog).getByTestId('wiki-rename-space-submit'))
  expect(await within(dialog).findByTestId('wiki-rename-space-error')).toHaveTextContent('스페이스 이름을 입력해 주세요')
  expect(screen.getByTestId('wiki-rename-space-dialog')).toBeInTheDocument()
  expect(patches).toEqual([])
})

test('256자 → 길이 문구, 요청 없음', async () => {
  const { user, patches } = openRename()
  const dialog = await openRenameDialog(user)
  const input = within(dialog).getByTestId('wiki-rename-space-name')
  setInputValue(input, '가'.repeat(256))
  // 입력칸이 잘라 내지 않는다(maxLength 없음) — 붙여넣은 이름이 모르게 바뀌지 않게.
  expect(input).toHaveValue('가'.repeat(256))
  await user.click(within(dialog).getByTestId('wiki-rename-space-submit'))
  expect(await within(dialog).findByTestId('wiki-rename-space-error')).toHaveTextContent(
    '스페이스 이름은 255자 이하로 입력해 주세요',
  )
  expect(patches).toEqual([])
})

test('409 → 「이미 같은 이름의 스페이스가 있습니다」, 입력 유지', async () => {
  const { user, patches } = openRename(TEAM, 409)
  const dialog = await openRenameDialog(user)
  const input = within(dialog).getByTestId('wiki-rename-space-name')
  setInputValue(input, '디자인팀')
  await user.click(within(dialog).getByTestId('wiki-rename-space-submit'))
  expect(await within(dialog).findByTestId('wiki-rename-space-error')).toHaveTextContent(
    '이미 같은 이름의 스페이스가 있습니다',
  )
  expect(patches).toEqual([{ name: '디자인팀' }])
  expect(screen.getByTestId('wiki-rename-space-dialog')).toBeInTheDocument()
  expect(input).toHaveValue('디자인팀')
})

test('저장 중 중복 제출 없음', async () => {
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  const { user, patches } = openRename(TEAM, 200, hold)
  const dialog = await openRenameDialog(user)
  setInputValue(within(dialog).getByTestId('wiki-rename-space-name'), '새 이름')
  // React 가 저장 중 표시를 반영하기 전에 두 번 — 원시 이벤트를 같은 틱에 연달아 보낸다(만들기 「같은 틱 두 번 클릭」과 같은 방식).
  const submit = within(dialog).getByTestId('wiki-rename-space-submit')
  act(() => {
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await waitFor(() => expect(patches).toHaveLength(1))
  release()
  expect(await screen.findByText('스페이스 이름을 바꿨습니다')).toBeInTheDocument()
  expect(patches).toHaveLength(1)
})

// ── 스페이스 멤버(wiki-members) ─────────────────────────────────────────────

const teamSpace = (over: Partial<WikiSpace> = {}) => wikiSpace({ id: 1, type: 'TEAM', name: '팀 위키', role: 'OWNER', ...over })

test('OWNER 가 멤버를 검색해 추가하면 {userId, role: EDITOR} 를 POST 하고 목록에 반영한다', async () => {
  const members: WikiMember[] = [{ userId: 1, name: '나', role: 'OWNER' }]
  const adds: unknown[] = []
  const { user } = open({
    spaces: () => [teamSpace()],
    handlers: [
      http.get('/api/v1/wiki/spaces/1/members', () => HttpResponse.json(members)),
      http.post('/api/v1/wiki/spaces/1/members', async ({ request }) => {
        adds.push(await request.json())
        members.push({ userId: 2, name: '김편집', role: 'EDITOR' })
        return new HttpResponse(null, { status: 201 })
      }),
      // 멤버인 조직도 부서(WP-1052) — 없음. 추가 창(사람·조직 공통 선택 창)은 조직도를 받는다.
      http.get('/api/v1/wiki/spaces/1/member-groups', () => HttpResponse.json([])),
      http.get('/api/v1/user-groups', () => HttpResponse.json({ shared: [], personal: [] })),
      http.get('/api/v1/members', () =>
        HttpResponse.json({
          content: [
            { userId: 2, username: 'editor', email: 'e@x.com', name: '김편집', title: null, kind: 'HUMAN', active: true, membershipRole: 'MEMBER', membershipStatus: 'ACTIVE' },
          ],
          page: 0, size: 20, totalElements: 1, totalPages: 1,
        }),
      ),
    ],
  })
  await user.click(await screen.findByTestId('wiki-space-menu'))
  await user.click(await screen.findByTestId('wiki-space-members'))
  await screen.findByTestId('wiki-members-dialog')
  // 마지막 소유자(나)는 역할 변경이 잠기고, 역할은 한국어로 보인다.
  const mine = await screen.findByTestId('wiki-member-role-select-1')
  expect(mine).toBeDisabled()
  expect((mine as HTMLSelectElement).selectedOptions[0]).toHaveTextContent('소유자')
  await user.click(screen.getByTestId('wiki-member-add-trigger'))
  await screen.findByTestId('wiki-member-picker-search')
  await user.type(screen.getByRole('combobox', { name: '이름·부서로 검색' }), '김편집')
  // 검색어 결과가 오기 전(300ms debounce)의 사람 줄은 고를 수 없다 — 지금 검색어의 결과가 되어 고를 수 있을 때 누른다.
  await waitFor(() => expect(screen.getByTestId('wiki-member-picker-person-2')).not.toHaveAttribute('aria-disabled', 'true'))
  await user.click(screen.getByTestId('wiki-member-picker-person-2'))
  await waitFor(() => expect(adds).toEqual([{ userId: 2, role: 'EDITOR' }]))
  expect(await screen.findByTestId('wiki-member-row-2')).toHaveTextContent('김편집')
})

test('승격된 OWNER 의 내 행·생성자 행은 읽기 전용이고 다른 멤버 행만 편집할 수 있다(WP-656)', async () => {
  const members: WikiMember[] = [
    { userId: 9, name: '생성자', role: 'OWNER' },
    { userId: 1, name: '나', role: 'OWNER' },
    { userId: 3, name: '박열람', role: 'VIEWER' },
  ]
  const { user } = open({
    spaces: () => [teamSpace({ ownerId: 9 })],
    handlers: [
      http.get('/api/v1/wiki/spaces/1/members', () => HttpResponse.json(members)),
      http.get('/api/v1/wiki/spaces/1/member-groups', () => HttpResponse.json([])),
      http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
    ],
  })
  await user.click(await screen.findByTestId('wiki-space-menu'))
  await user.click(await screen.findByTestId('wiki-space-members'))
  expect(await screen.findByTestId('wiki-member-role-select-3')).toBeEnabled()
  expect(screen.getByTestId('wiki-member-role-select-1')).toBeDisabled()
  expect(screen.getByTestId('wiki-member-remove-1')).toBeDisabled()
  expect(screen.getByTestId('wiki-member-role-select-9')).toBeDisabled()
  expect(screen.getByTestId('wiki-member-remove-9')).toBeDisabled()
})

// ── 트리 행(wiki-tree · wiki.spec · wiki-permissions) ───────────────────────

test('하위 페이지 ＋ → POST {parentId, title: ""} 후 새 페이지로 이동하고 트리에 보인다(#596)', async () => {
  let created = false
  const creates: unknown[] = []
  const { user, location } = open({
    tree: () => [
      wikiPageSummary({ id: 1, title: '제품 문서' }),
      ...(created ? [wikiPageSummary({ id: 2, parentId: 1, title: '제목 없음' })] : []),
    ],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        created = true
        return HttpResponse.json(wikiPageDetail({ id: 2, parentId: 1, title: '' }), { status: 201 })
      }),
    ],
  })
  const row = await screen.findByTestId('wiki-tree-row-1')
  await user.click(within(row).getByRole('button', { name: /하위 페이지 추가$/ }))
  // 「제목 없음」은 표시용 폴백일 뿐 — 저장 title 은 빈 문자열이다.
  await waitFor(() => expect(creates).toEqual([{ parentId: 1, title: '' }]))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/2'))
  expect(await screen.findByTestId('wiki-tree-row-2')).toBeInTheDocument()
})

test('사이드바 「새 페이지」는 최상위에 title "" 로 만든다(#596)', async () => {
  const creates: unknown[] = []
  const { user, location } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 2, title: '' }), { status: 201 })
      }),
    ],
  })
  await screen.findByTestId('wiki-tree-row-1')
  await user.click(screen.getByRole('button', { name: '새 페이지' }))
  await waitFor(() => expect(creates).toEqual([{ parentId: null, title: '' }]))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/2'))
})

test('하위 페이지 생성이 400 이면 서버 사유를 토스트로 보인다(#758)', async () => {
  // 생성 훅(useCreateWikiPageAndOpen)은 mutateAsync 실패를 다시 던진다 — 브라우저에선 콘솔 오류일 뿐이라 이 테스트에서만 삼킨다.
  const restore = swallowRejections()
  onTestFinished(restore)
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', () =>
        HttpResponse.json({ status: 400, message: '다른 공간의 페이지를 부모로 지정할 수 없습니다: page=1' }, { status: 400 }),
      ),
    ],
  })
  const row = await screen.findByTestId('wiki-tree-row-1')
  await user.click(within(row).getByRole('button', { name: /하위 페이지 추가$/ }))
  expect(await screen.findByText('다른 공간의 페이지를 부모로 지정할 수 없습니다: page=1')).toBeInTheDocument()
})

test('열린 페이지 노드만 선택 표시(aria-current=page·bg-selected·selection-bar)를 갖는다(WP-368)', async () => {
  open({
    path: '/wiki/spaces/1/pages/1',
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' }), wikiPageSummary({ id: 2, parentId: 1, title: '기획' })],
  })
  const picked = within(await screen.findByTestId('wiki-tree-row-1')).getByRole('button', { name: '제품 문서' })
  const other = within(screen.getByTestId('wiki-tree-row-2')).getByRole('button', { name: '기획' })
  expect(picked).toHaveAttribute('aria-current', 'page')
  expect(other).not.toHaveAttribute('aria-current')
  expect(picked.className).toMatch(/bg-selected/)
  expect(picked.className).toMatch(/selection-bar/)
  expect(other.className).not.toMatch(/bg-selected|selection-bar/)
})

test('부모의 접기/펼치기는 자손을 숨기고 다시 보이며 aria-expanded 로 상태를 알린다(WP-923)', async () => {
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' }), wikiPageSummary({ id: 2, parentId: 1, title: '기획' })],
  })
  await screen.findByTestId('wiki-tree-row-2')
  const collapse = screen.getByRole('button', { name: '제품 문서 접기' })
  expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await user.click(collapse)
  await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-2')).not.toBeInTheDocument())
  const expand = screen.getByRole('button', { name: '제품 문서 펼치기' })
  expect(expand).toHaveAttribute('aria-expanded', 'false')
  await user.click(expand)
  expect(await screen.findByTestId('wiki-tree-row-2')).toBeInTheDocument()
})

test('트리 행은 role=listitem 이고 열기 버튼 이름은 제목 그대로다(#801·WP-2601)', async () => {
  open({ tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })] })
  const row = await screen.findByTestId('wiki-tree-row-1')
  expect(row).toHaveAttribute('role', 'listitem')
  expect(row).toHaveAttribute('aria-level', '1')
  // 끌어 옮길 수 있는 행의 스크린리더 설명은 dnd-kit 기본 영어 「sortable」이 아니라 한국어(WP-1549).
  expect(row).toHaveAttribute('aria-roledescription', DRAGGABLE_PAGE_ROLE_DESCRIPTION)
  expect(within(row).getByRole('button', { name: '제품 문서' })).toBeInTheDocument()
})

test('트리 행은 목록 안의 항목이고 화면 들여쓰기 단계를 aria-level 로 알린다(WP-2601)', async () => {
  const { user } = open({
    tree: () => [
      wikiPageSummary({ id: 1, title: '제품 문서' }),
      wikiPageSummary({ id: 2, parentId: 1, title: '기획' }),
      wikiPageSummary({ id: 3, parentId: 2, title: '세부' }),
      wikiPageSummary({ id: 4, title: '회의록' }),
    ],
  })
  // 트리 응답 전에는 행이 없어 list 역할도 없다 — 역할이 붙을 때까지 기다린다.
  const list = await screen.findByRole('list')
  expect(list).toHaveAttribute('data-testid', 'wiki-tree-list')
  const levels = () => within(list).getAllByRole('listitem').map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-level')])
  expect(levels()).toEqual([['제품 문서', '1'], ['기획', '2'], ['세부', '3'], ['회의록', '1']])
  await user.click(screen.getByRole('button', { name: '제품 문서 접기' }))
  await waitFor(() => expect(levels()).toEqual([['제품 문서', '1'], ['회의록', '1']]))
})

test('페이지가 0개면 빈 목록(role=list)을 그리지 않는다(WP-2601)', async () => {
  const { queryClient } = open({ tree: () => [] })
  await screen.findByTestId('wiki-tree-nav')
  await waitFor(() => expect(queryClient.getQueryState(wikiKeys.tree(1))?.status).toBe('success'))
  expect(screen.queryByRole('list')).toBeNull()
})

/** WP-1779 용 트리 — 부모(1) 아래 자식(2). */
const ENTER_TREE = () => [wikiPageSummary({ id: 1, title: '제품 문서' }), wikiPageSummary({ id: 2, parentId: 1, title: '기획' })]

/** 페이지 이동(PATCH …/move) 요청을 모으는 핸들러 — 드래그로 옮겼는지(놓기) 아닌지를 요청 유무로 본다(WP-1779). */
function moveSpy(movedId: number) {
  const moves: string[] = []
  const handler = http.patch('/api/v1/wiki/pages/:id/move', ({ request }) => {
    moves.push(new URL(request.url).pathname)
    return HttpResponse.json(wikiPageDetail({ id: movedId }))
  })
  return { moves, handler }
}

test('트리 행에 초점을 두고 Enter 를 누르면 그 페이지가 열린다(WP-1779)', async () => {
  const { user, location } = open({ tree: ENTER_TREE })
  const row = await screen.findByTestId('wiki-tree-row-2')
  act(() => row.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/2'))
})

// Space 뒤 드래그가 실제로 시작됐다가(행 z-10) Esc 로 취소된 뒤, 수식키 Enter 가 열기를 일으키지 않는다.
test.each([['Control'], ['Meta'], ['Shift'], ['Alt']])('트리 행에서 Space 로 집었다 Esc 로 취소한 뒤 %s+Enter 는 페이지를 열지 않는다(WP-1779)', async (mod) => {
  const { user, location } = open({ tree: ENTER_TREE })
  const row = await screen.findByTestId('wiki-tree-row-2')
  act(() => row.focus())
  // Space 는 키보드 드래그 집기 — 집힌 행은 위로 올라오고 본문이 반투명(isDragging).
  await user.keyboard('{ }')
  await waitFor(() => expect(row).toHaveClass('z-10'))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(row).not.toHaveClass('z-10'))
  await user.keyboard(`{${mod}>}{Enter}{/${mod}}`)
  // 열기가 일어났다면 반영될 시간을 한 틱 이상 준다.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50))
  })
  expect(location()).toBe('/wiki/spaces/1')
})

test('펼치기 단추에서 Enter 는 접기만 하고 행을 열거나 끌지 않는다(WP-1779)', async () => {
  const { user, location } = open({ tree: ENTER_TREE })
  await screen.findByTestId('wiki-tree-row-2')
  act(() => screen.getByRole('button', { name: '제품 문서 접기' }).focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByRole('button', { name: '제품 문서 펼치기' })).toHaveAttribute('aria-expanded', 'false'))
  expect(location()).toBe('/wiki/spaces/1')
})

test('접기 단추에서 Space 는 접기만 하고 행을 끌지 않는다 — 이동 요청 없음·경로 그대로(WP-1779)', async () => {
  const { moves, handler } = moveSpy(1)
  const { user, location } = open({ tree: ENTER_TREE, handlers: [handler] })
  await screen.findByTestId('wiki-tree-row-2')
  act(() => screen.getByRole('button', { name: '제품 문서 접기' }).focus())
  await user.keyboard('{ }')
  await waitFor(() => expect(screen.getByRole('button', { name: '제품 문서 펼치기' })).toHaveAttribute('aria-expanded', 'false'))
  expect(screen.queryByTestId('wiki-tree-row-2')).not.toBeInTheDocument()
  expect(moves).toEqual([])
  expect(location()).toBe('/wiki/spaces/1')
})

test('Space 로 집은 뒤 Enter 로 놓아도 페이지가 열리지 않는다(WP-1779)', async () => {
  const { moves, handler } = moveSpy(2)
  const { user, location } = open({ tree: ENTER_TREE, handlers: [handler] })
  const row = await screen.findByTestId('wiki-tree-row-2')
  act(() => row.focus())
  await user.keyboard('{ }')
  await user.keyboard('{Enter}')
  // 놓기(Enter)로 이동 요청이 나갔다 = 실제 키보드 드래그가 jsdom 에서 돌았다. 그래도 페이지는 열리지 않는다.
  await waitFor(() => expect(moves).toEqual(['/api/v1/wiki/pages/2/move']))
  expect(location()).toBe('/wiki/spaces/1')
})

test('깊은 단계에서 잘리는 제목은 title 속성으로 전체 제목을 보이고, 열기 버튼 이름은 그대로다(WP-1440)', async () => {
  const long = '아주 긴 하위 페이지 제목이라 깊은 단계에서는 몇 글자만 보인다'
  open({
    tree: () => [
      wikiPageSummary({ id: 1, title: '부모' }),
      wikiPageSummary({ id: 2, parentId: 1, title: '자식' }),
      wikiPageSummary({ id: 3, parentId: 2, title: long }),
      wikiPageSummary({ id: 4, title: '', position: 1 }),
    ],
  })
  const deep = await screen.findByTestId('wiki-tree-row-3')
  const openDeep = within(deep).getByRole('button', { name: long })
  // 전체 제목은 버튼 안 제목 요소의 title 로 — 같은 문자열이라 버튼의 접근 이름은 바뀌지 않는다.
  expect(within(openDeep).getByText(long)).toHaveAttribute('title', long)
  // 제목이 비면 화면 글자와 같은 「제목 없음」을 title 로 보인다.
  const untitled = within(screen.getByTestId('wiki-tree-row-4')).getByRole('button', { name: '제목 없음' })
  expect(within(untitled).getByText('제목 없음')).toHaveAttribute('title', '제목 없음')
})

test('행 ⋯ 삭제 — 취소하면 요청이 없고, 확인하면 DELETE 후 트리에서 사라진다', async () => {
  let deleted = false
  const deletes: string[] = []
  const { user } = open({
    tree: () => (deleted ? [] : [wikiPageSummary({ id: 200, title: '삭제 대상' })]),
    handlers: [
      http.delete('/api/v1/wiki/pages/:id', ({ request }) => {
        deletes.push(new URL(request.url).pathname)
        deleted = true
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await rowMenu(user, 200, '삭제')
  await screen.findByTestId('wiki-delete-dialog')
  await user.click(screen.getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('wiki-delete-dialog')).not.toBeInTheDocument())
  expect(deletes).toEqual([])
  await rowMenu(user, 200, '삭제')
  await user.click(within(await screen.findByTestId('wiki-delete-dialog')).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(deletes).toEqual(['/api/v1/wiki/pages/200']))
  await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-200')).not.toBeInTheDocument())
})

test('삭제 확인 창 — 리프 페이지는 하위 경고가 없고, 하위가 있는 부모는 경고한다', async () => {
  const { user } = open({
    tree: () => [
      wikiPageSummary({ id: 1, title: '부모 페이지' }),
      wikiPageSummary({ id: 2, parentId: 1, title: '자식 페이지' }),
      wikiPageSummary({ id: 3, title: '리프 페이지', position: 1 }),
    ],
  })
  await rowMenu(user, 3, '삭제')
  const leaf = await screen.findByTestId('wiki-delete-dialog')
  expect(leaf).not.toHaveTextContent('하위 페이지도 함께 삭제되며')
  expect(leaf).toHaveTextContent('되돌릴 수 없습니다')
  await user.click(within(leaf).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('wiki-delete-dialog')).not.toBeInTheDocument())
  await rowMenu(user, 1, '삭제')
  expect(await screen.findByTestId('wiki-delete-dialog')).toHaveTextContent('하위 페이지도 함께 삭제되며')
})

test('AI 생성 이력이 있는 페이지만 트리 제목 옆에 attribution 배지가 뜬다(#736)', async () => {
  open({
    tree: () => [
      wikiPageSummary({ id: 1, title: 'AI 이력 있음', aiLastUsedAt: '2026-07-20T00:00:00Z' }),
      wikiPageSummary({ id: 2, title: 'AI 이력 없음', position: 1 }),
    ],
  })
  expect(await screen.findByTestId('wiki-tree-ai-badge-1')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-tree-ai-badge-2')).not.toBeInTheDocument()
})

test('팀 노트 VIEWER 에게는 새 페이지·하위 페이지·행 메뉴가 없고, 행은 열 수 있는 그대로다(WP-602·WP-713)', async () => {
  open({
    spaces: () => [wikiSpace({ id: 1, type: 'TEAM', name: '팀 노트', ownerId: 9, role: 'VIEWER' })],
    tree: () => [wikiPageSummary({ id: 310, title: '문서' })],
  })
  const row = await screen.findByTestId('wiki-tree-row-310')
  expect(screen.queryByRole('button', { name: '새 페이지' })).not.toBeInTheDocument()
  expect(within(row).queryByRole('button', { name: /하위 페이지 추가$/ })).not.toBeInTheDocument()
  expect(within(row).queryByRole('button', { name: /페이지 메뉴$/ })).not.toBeInTheDocument()
  // 끌 수 없을 뿐 페이지는 열 수 있다 — dnd-kit 의 aria-disabled 가 행·열기 버튼을 「사용 불가」로 만들지 않는다.
  expect(row).toHaveAttribute('role', 'listitem')
  expect(row).toHaveAttribute('aria-level', '1')
  expect(row).not.toHaveAttribute('aria-disabled')
  expect(within(row).getByRole('button', { name: '문서' })).toBeEnabled()
})

// ── HTML 파일로 새 노트(WP-1241) ─────────────────────────────────────────────

/** 들여올 HTML 파일 — <title> 이 노트 제목이 되고, 같은 글자의 첫 h1 은 본문에서 빠진다. */
const htmlFile = (name = '보고서.html') =>
  new File(
    ['<!doctype html><html><head><title>3분기 보고서</title><style>.card{padding:8px}</style></head><body><h1>3분기 보고서</h1><div class="card"><p>매출 증가</p></div></body></html>'],
    name,
    { type: 'text/html' },
  )

test('스페이스 ⋯ 「HTML 파일로 새 노트」 → 파일 제목으로 최상위에 만들고, 만든 version 으로 본문을 PUT 한 뒤 연다', async () => {
  const creates: unknown[] = []
  const saves: unknown[] = []
  const { user, location } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 9, title: '3분기 보고서', version: 4 }), { status: 201 })
      }),
      http.put('/api/v1/wiki/pages/9', async ({ request }) => {
        saves.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 9, title: '3분기 보고서', version: 5 }))
      }),
    ],
  })
  await screen.findByTestId('wiki-tree-row-1')
  await user.click(screen.getByTestId('wiki-space-menu'))
  const input = screen.getByTestId<HTMLInputElement>('wiki-html-new-page-input')
  expect(input).toHaveAttribute('accept', '.html,.htm,text/html')
  // 메뉴 항목이 숨은 파일 input 을 연다 — 대화상자 대신 input 의 click 이 불렸는지 본다.
  let opened = 0
  const onClick = (e: Event) => {
    opened++
    e.preventDefault()
  }
  input.addEventListener('click', onClick)
  await user.click(await screen.findByRole('menuitem', { name: 'HTML 파일로 새 노트' }))
  expect(opened).toBe(1)
  input.removeEventListener('click', onClick)
  await user.upload(input, htmlFile())
  await waitFor(() => expect(creates).toEqual([{ parentId: null, title: '3분기 보고서' }]))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/9'))
  // 본문 심기는 이동 전에 끝난다 — 제목과 같은 첫 h1 은 빠지고 페이지 스타일·모양 영역이 그대로 간다.
  expect(saves).toEqual([
    { title: null, body: '<style data-wp-style>\n.card{padding:8px}\n</style>\n\n<div class="card">\n\n매출 증가\n\n</div>', version: 4 },
  ])
})

test('행 ⋯ 「HTML 파일로 하위 노트」 → 그 페이지 하위에 만든다. <title>·h1 이 없으면 파일 이름이 제목이다', async () => {
  const creates: unknown[] = []
  const saves: unknown[] = []
  const { user, location } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 3, parentId: 1, title: '메모', version: 1 }), { status: 201 })
      }),
      http.put('/api/v1/wiki/pages/3', async ({ request }) => {
        saves.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 3 }))
      }),
    ],
  })
  await rowMenu(user, 1, 'HTML 파일로 하위 노트')
  await user.upload(screen.getByTestId('wiki-html-new-page-input'), new File(['<p>그냥 문단</p>'], '메모.htm', { type: 'text/html' }))
  await waitFor(() => expect(creates).toEqual([{ parentId: 1, title: '메모' }]))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/3'))
  expect(saves).toEqual([{ title: null, body: '그냥 문단', version: 1 }])
})

test('본문 심기가 실패하면 알리고 제목만 있는 새 노트를 그대로 연다', async () => {
  const { user, location } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', () => HttpResponse.json(wikiPageDetail({ id: 5, title: '3분기 보고서' }), { status: 201 })),
      http.put('/api/v1/wiki/pages/5', () => HttpResponse.json({ message: '동기화 서버 오류' }, { status: 503 })),
    ],
  })
  await screen.findByTestId('wiki-tree-row-1')
  await user.upload(screen.getByTestId('wiki-html-new-page-input'), htmlFile())
  expect(await screen.findByText('HTML 파일 내용을 넣지 못했습니다 — 제목만 있는 노트를 열었습니다.')).toBeInTheDocument()
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/5'))
})

/** '주간 업무 보고'·'이번 주 매출' 의 EUC-KR 바이트(WP-3734). */
const EUC_KR_TITLE = [0xc1, 0xd6, 0xb0, 0xa3, 0x20, 0xbe, 0xf7, 0xb9, 0xab, 0x20, 0xba, 0xb8, 0xb0, 0xed]
const EUC_KR_BODY = [0xc0, 0xcc, 0xb9, 0xf8, 0x20, 0xc1, 0xd6, 0x20, 0xb8, 0xc5, 0xc3, 0xe2]

/** meta 로 euc-kr 을 밝힌 HTML 파일. */
const eucKrFile = () =>
  new File(
    [
      '<html><head><meta charset="euc-kr"><title>',
      new Uint8Array(EUC_KR_TITLE),
      '</title></head><body><p>',
      new Uint8Array(EUC_KR_BODY),
      '</p></body></html>',
    ],
    '보고.html',
    { type: 'text/html' },
  )

test('EUC-KR 파일로 새 노트를 만들면 제목과 본문의 한글이 그대로다', async () => {
  const creates: unknown[] = []
  const saves: { body?: string }[] = []
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 6, title: '주간 업무 보고', version: 1 }), { status: 201 })
      }),
      http.put('/api/v1/wiki/pages/6', async ({ request }) => {
        saves.push((await request.json()) as { body?: string })
        return HttpResponse.json(wikiPageDetail({ id: 6 }))
      }),
    ],
  })
  await screen.findByTestId('wiki-tree-row-1')
  await user.upload(screen.getByTestId('wiki-html-new-page-input'), eucKrFile())
  await waitFor(() => expect(creates).toEqual([{ parentId: null, title: '주간 업무 보고' }]))
  await waitFor(() => expect(saves.map((s) => s.body)).toEqual(['이번 주 매출']))
})

test('읽을 수 없는 HTML 파일은 알리고 노트를 만들지 않는다', async () => {
  const creates: unknown[] = []
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 7 }), { status: 201 })
      }),
    ],
  })
  await screen.findByTestId('wiki-tree-row-1')
  const broken = new File(['<p>', new Uint8Array(20).fill(0xff), '</p>'], '깨짐.html', { type: 'text/html' })
  await user.upload(screen.getByTestId('wiki-html-new-page-input'), broken)
  expect(
    await screen.findByText('파일의 글자를 읽지 못했습니다 — 글자 인코딩을 UTF-8 로 바꿔 저장한 뒤 다시 올려 주세요.'),
  ).toBeInTheDocument()
  expect(creates).toEqual([])
})

test('5MB 넘는 HTML 파일은 읽지 않고 알리며 노트를 만들지 않는다', async () => {
  const creates: unknown[] = []
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 4 }), { status: 201 })
      }),
    ],
  })
  await screen.findByTestId('wiki-tree-row-1')
  const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], '큰 파일.html', { type: 'text/html' })
  let read = false
  big.arrayBuffer = async () => {
    read = true
    return new ArrayBuffer(0)
  }
  await user.upload(screen.getByTestId('wiki-html-new-page-input'), big)
  expect(await screen.findByText('HTML 파일이 너무 큽니다 — 5MB 이하 파일만 가져올 수 있습니다.')).toBeInTheDocument()
  expect(read).toBe(false)
  expect(creates).toEqual([])
})

test('VIEWER 에게는 「HTML 파일로 새 노트」가 없다', async () => {
  const { user } = open({
    spaces: () => [wikiSpace({ id: 1, type: 'TEAM', name: '팀 노트', ownerId: 9, role: 'VIEWER' })],
    tree: () => [wikiPageSummary({ id: 310, title: '문서' })],
  })
  await screen.findByTestId('wiki-tree-row-310')
  await user.click(screen.getByTestId('wiki-space-menu'))
  await screen.findByTestId('wiki-space-shared-pages')
  expect(screen.queryByTestId('wiki-space-import-html')).not.toBeInTheDocument()
})

// ── 스페이스 ⋯ › 링크 복사(WP-2860) ─────────────────────────────────────────

test('⋯ 메뉴의 「링크 복사」는 스페이스 주소를 복사하고 토스트로 알린다', async () => {
  const { user } = openTeam()
  await screen.findByText('회의록')
  await user.click(screen.getByTestId('wiki-space-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '링크 복사' }))
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/wiki/spaces/2`))
  expect(await screen.findByText('링크를 복사했어요')).toBeInTheDocument()
})

test('읽기 전용(VIEWER) 스페이스에도 「링크 복사」가 있다', async () => {
  const { user } = open({
    spaces: () => [wikiSpace({ id: 1, type: 'TEAM', name: '팀 노트', ownerId: 9, role: 'VIEWER' })],
    tree: () => [wikiPageSummary({ id: 310, title: '문서' })],
  })
  await screen.findByTestId('wiki-tree-row-310')
  await user.click(screen.getByTestId('wiki-space-menu'))
  expect(await screen.findByTestId('wiki-space-copy-link')).toHaveTextContent('링크 복사')
})

// ── 새 노트 ▾ › HTML 문서(WP-1307) ───────────────────────────────────────────

/** 「HTML 문서」 만들기 요청을 모으는 핸들러 — 응답은 kind HTML 상세. */
function htmlPageCreates(id = 12) {
  const posts: unknown[] = []
  const handler = http.post('/api/v1/wiki/spaces/1/html-pages', async ({ request }) => {
    const body = (await request.json()) as { title: string }
    posts.push(body)
    return HttpResponse.json(wikiPageDetail({ id, title: body.title, kind: 'HTML', html: '' }), { status: 201 })
  })
  return { posts, handler }
}

test('▾ 「소스 붙여 넣기」 → 제목·소스로 {parentId:null, title, html} 을 /html-pages 에 보내고 새 문서로 간다', async () => {
  const { posts, handler } = htmlPageCreates(12)
  const { user, location } = open({ handlers: [handler] })
  await user.click(await screen.findByTestId('wiki-new-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '소스 붙여 넣기' }))
  const dialog = await screen.findByTestId('wiki-html-paste-dialog')
  // 소스가 비면 만들 수 없다.
  expect(within(dialog).getByTestId('wiki-html-paste-create')).toBeDisabled()
  await user.click(within(dialog).getByTestId('wiki-html-paste-title'))
  await user.paste('차트 보고서')
  await user.click(within(dialog).getByTestId('wiki-html-paste-source'))
  await user.paste('<h1>차트</h1><script>draw()</script>')
  await user.click(within(dialog).getByTestId('wiki-html-paste-create'))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/12'))
  expect(posts).toEqual([{ parentId: null, title: '차트 보고서', html: '<h1>차트</h1><script>draw()</script>' }])
  await waitFor(() => expect(screen.queryByTestId('wiki-html-paste-dialog')).not.toBeInTheDocument())
})

test('「소스 붙여 넣기」 제목을 비우면 소스의 <title> 을 제목으로 쓴다', async () => {
  const { posts, handler } = htmlPageCreates(13)
  const { user, location } = open({ handlers: [handler] })
  await user.click(await screen.findByTestId('wiki-new-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '소스 붙여 넣기' }))
  await user.click(await screen.findByTestId('wiki-html-paste-source'))
  await user.paste('<html><head><title>월간 지표</title></head><body></body></html>')
  await user.click(screen.getByTestId('wiki-html-paste-create'))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/13'))
  expect(posts).toEqual([{ parentId: null, title: '월간 지표', html: '<html><head><title>월간 지표</title></head><body></body></html>' }])
})

test('▾ 「빈 문서」 → html "" 로 만들고 연다. 「노트」는 지금처럼 빈 노트를 만든다', async () => {
  const { posts, handler } = htmlPageCreates(14)
  const notes: unknown[] = []
  const { user, location } = open({
    handlers: [
      handler,
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        notes.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 15 }), { status: 201 })
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-new-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '빈 문서' }))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/14'))
  expect(posts).toEqual([{ parentId: null, title: '', html: '' }])
  await user.click(screen.getByTestId('wiki-new-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '노트' }))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/15'))
  expect(notes).toEqual([{ parentId: null, title: '' }])
})

test('▾ 「파일 올리기」 → 원본 그대로 HTML 문서로 만든다(블록 변환 없음). 제목은 <title>', async () => {
  const { posts, handler } = htmlPageCreates(16)
  const { user, location } = open({ handlers: [handler] })
  await user.click(await screen.findByTestId('wiki-new-menu'))
  const input = screen.getByTestId<HTMLInputElement>('wiki-html-document-input')
  let opened = 0
  const onClick = (e: Event) => {
    opened++
    e.preventDefault()
  }
  input.addEventListener('click', onClick)
  await user.click(await screen.findByRole('menuitem', { name: '파일 올리기' }))
  expect(opened).toBe(1)
  input.removeEventListener('click', onClick)
  await user.upload(input, htmlFile())
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/16'))
  expect(posts).toEqual([
    {
      parentId: null,
      title: '3분기 보고서',
      html: '<!doctype html><html><head><title>3분기 보고서</title><style>.card{padding:8px}</style></head><body><h1>3분기 보고서</h1><div class="card"><p>매출 증가</p></div></body></html>',
    },
  ])
})

test('EUC-KR 파일을 「파일 올리기」 하면 한글 그대로, 선언은 utf-8 로 바꿔 보낸다', async () => {
  const { posts, handler } = htmlPageCreates(17)
  const { user, location } = open({ handlers: [handler] })
  await screen.findByTestId('wiki-new-menu')
  await user.upload(screen.getByTestId('wiki-html-document-input'), eucKrFile())
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/17'))
  expect(posts).toEqual([
    {
      parentId: null,
      title: '주간 업무 보고',
      html: '<html><head><meta charset="utf-8"><title>주간 업무 보고</title></head><body><p>이번 주 매출</p></body></html>',
    },
  ])
})

test('「파일 올리기」에서 5MB 넘는 파일은 읽지 않고 알리며 요청하지 않는다', async () => {
  const { posts, handler } = htmlPageCreates()
  const { user } = open({ handlers: [handler] })
  await screen.findByTestId('wiki-new-menu')
  const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], '큰 파일.html', { type: 'text/html' })
  let read = false
  big.arrayBuffer = async () => {
    read = true
    return new ArrayBuffer(0)
  }
  await user.upload(screen.getByTestId('wiki-html-document-input'), big)
  expect(await screen.findByText('HTML 파일이 너무 큽니다 — 5MB 이하 파일만 가져올 수 있습니다.')).toBeInTheDocument()
  expect(read).toBe(false)
  expect(posts).toEqual([])
})

test('서버가 413 이면 서버 문구를 알리고 대화상자를 연 채 둔다', async () => {
  const { user, location } = open({
    handlers: [
      http.post('/api/v1/wiki/spaces/1/html-pages', () =>
        HttpResponse.json({ status: 413, message: 'HTML 문서는 5MB 까지 올릴 수 있습니다' }, { status: 413 }),
      ),
    ],
  })
  await user.click(await screen.findByTestId('wiki-new-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '소스 붙여 넣기' }))
  await user.click(await screen.findByTestId('wiki-html-paste-source'))
  await user.paste('<p>큰 문서</p>')
  await user.click(screen.getByTestId('wiki-html-paste-create'))
  expect(await screen.findByText('HTML 문서는 5MB 까지 올릴 수 있습니다')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-paste-dialog')).toBeInTheDocument()
  expect(location()).toBe('/wiki/spaces/1')
})

test('VIEWER 에게는 ＋·▾ 가 없다', async () => {
  open({
    spaces: () => [wikiSpace({ id: 1, type: 'TEAM', name: '팀 노트', ownerId: 9, role: 'VIEWER' })],
    tree: () => [wikiPageSummary({ id: 310, title: '문서' })],
  })
  await screen.findByTestId('wiki-tree-row-310')
  expect(screen.queryByTestId('wiki-new-menu')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '새 페이지' })).not.toBeInTheDocument()
})

test('트리 행은 kind HTML 일 때만 「HTML」 표시를 붙인다', async () => {
  open({
    tree: () => [
      wikiPageSummary({ id: 1, title: '대시보드', kind: 'HTML', position: 0 }),
      wikiPageSummary({ id: 2, title: '회의록', kind: 'NOTE', position: 1 }),
      wikiPageSummary({ id: 3, title: '옛 노트', position: 2 }),
    ],
  })
  expect(await screen.findByTestId('wiki-tree-html-badge-1')).toHaveTextContent('HTML')
  expect(screen.queryByTestId('wiki-tree-html-badge-2')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-tree-html-badge-3')).not.toBeInTheDocument()
})

// ── 이동 대화상자(wiki-move-dialog) ─────────────────────────────────────────

test('「이동…」 목록에는 자기 자신과 자기 하위 페이지가 없다 — 「회의록」을 옮길 때 그 아래 페이지들은 빠진다', async () => {
  const { user } = open({
    tree: () => [
      wikiPageSummary({ id: 1, parentId: null, position: 0, title: '회의록' }),
      wikiPageSummary({ id: 2, parentId: 1, position: 0, title: '2026년 10월 정기 회의' }),
      wikiPageSummary({ id: 3, parentId: 2, position: 0, title: '10월 23일 — 노트 협업 기능 회고와 다음 분기 우선순위 정리' }),
      wikiPageSummary({ id: 4, parentId: 1, position: 1, title: '11월' }),
      wikiPageSummary({ id: 5, parentId: null, position: 1, title: '설계 문서' }),
      wikiPageSummary({ id: 6, parentId: 5, position: 0, title: '노트 동시 편집 설계' }),
      wikiPageSummary({ id: 7, parentId: null, position: 2, title: '신규 입사자 온보딩 가이드' }),
    ],
  })
  await rowMenu(user, 1, '이동…')
  const dialog = await screen.findByTestId('wiki-move-dialog')
  expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual([
    '최상위지금 위치',
    '설계 문서',
    '노트 동시 편집 설계',
    '신규 입사자 온보딩 가이드',
  ])
})

// ── 「최근」 입구(WP-1764) ─────────────────────────────────────────────────────────

test('showsRecentLinkAboveSpacePicker — 「최근」 링크가 공간 선택 상자보다 앞에 있고 /wiki/recent 로 간다', async () => {
  open()
  const link = await screen.findByTestId('wiki-nav-recent')
  expect(link).toHaveAttribute('href', '/wiki/recent')
  expect(link).toHaveTextContent('최근')
  const combo = await screen.findByRole('combobox')
  // 문서 순서상 링크가 선택 상자보다 먼저(compareDocumentPosition: FOLLOWING = 4).
  expect(link.compareDocumentPosition(combo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('hidesRecentInEmbedded — 프로젝트 탭(embedded)에는 「최근」을 그리지 않는다', async () => {
  renderScreen(<WikiSidebar spaceId={1} embedded />, {
    path: '/projects/P/notes',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([PERSONAL])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([])),
    ],
  })
  await screen.findByTestId('wiki-new-menu')
  expect(screen.queryByTestId('wiki-nav-recent')).not.toBeInTheDocument()
})

test('keepsRememberedSpaceOnRecentRoute — /wiki/recent 에서도 마지막으로 고른 공간과 그 트리를 보여 준다', async () => {
  const TEAM = wikiSpace({ id: 7, type: 'TEAM', name: '팀 공간', role: 'OWNER' })
  writeWikiLastVisited(wikiLastSpaceKey(1, 1), 7)
  onTestFinished(() => localStorage.clear())
  renderScreen(<WikiSidebar />, {
    path: '/wiki/recent',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([PERSONAL, TEAM])),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) =>
        HttpResponse.json(Number(params.id) === 7 ? [wikiPageSummary({ id: 70, title: '팀 노트' })] : []),
      ),
    ],
  })
  expect(await screen.findByTestId('wiki-tree-row-70')).toBeInTheDocument()
  expect(await screen.findByRole('combobox')).toHaveTextContent('팀 공간')
})

test('keepsRememberedSpaceOnRecentRouteWithTrailingSlash — 끝 슬래시가 붙은 /wiki/recent/ 에서도 같은 공간 트리를 보여 준다', async () => {
  const TEAM = wikiSpace({ id: 7, type: 'TEAM', name: '팀 공간', role: 'OWNER' })
  writeWikiLastVisited(wikiLastSpaceKey(1, 1), 7)
  onTestFinished(() => localStorage.clear())
  renderScreen(<WikiSidebar />, {
    path: '/wiki/recent/',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([PERSONAL, TEAM])),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) =>
        HttpResponse.json(Number(params.id) === 7 ? [wikiPageSummary({ id: 70, title: '팀 노트' })] : []),
      ),
    ],
  })
  expect(await screen.findByTestId('wiki-tree-row-70')).toBeInTheDocument()
})

// WP-1765: 「최근」 아래 「즐겨찾기」 줄.
test('sidebarShowsRecentAndStarred — 「최근」 다음 「즐겨찾기」 두 줄, 즐겨찾기 주소', async () => {
  open()
  const recent = await screen.findByTestId('wiki-nav-recent')
  const starred = await screen.findByTestId('wiki-nav-starred')
  expect(starred).toHaveTextContent('즐겨찾기')
  expect(starred).toHaveAttribute('href', '/wiki/starred')
  expect(recent.compareDocumentPosition(starred) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('embeddedHasNoStarred — 프로젝트 탭(embedded)에는 「즐겨찾기」도 그리지 않는다', async () => {
  renderScreen(<WikiSidebar spaceId={1} embedded />, {
    path: '/projects/P/notes',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([PERSONAL])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([])),
    ],
  })
  await screen.findByTestId('wiki-new-menu')
  expect(screen.queryByTestId('wiki-nav-starred')).not.toBeInTheDocument()
})

test('사이드바에 이름이 있다 — 랜드마크 이름(WP-1774)', async () => {
  open({ tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })] })
  expect(await screen.findByRole('complementary', { name: '노트 사이드바' })).toBeInTheDocument()
  // 페이지 트리 nav 도 이름이 있다 — 페이지가 불러와진 뒤(WP-1774)
  const nav = await screen.findByRole('navigation', { name: '페이지 목록' })
  expect(await within(nav).findByText('제품 문서')).toBeInTheDocument()
})

test('트리 행이 없으면 「페이지 목록」 을 랜드마크로 내지 않는다 — 빈 navigation 방지(WP-1774)', async () => {
  const { queryClient } = open({ tree: () => [] })
  const scroller = await screen.findByTestId('wiki-tree-nav')
  // 이 스페이스(1)의 트리 조회가 끝난 뒤에 본다 — 응답 전 단언이 공허하게 통과하지 않도록.
  await waitFor(() => expect(queryClient.getQueryState(wikiKeys.tree(1))?.status).toBe('success'))
  expect(scroller).toHaveAttribute('role', 'none')
  expect(screen.queryByRole('navigation', { name: '페이지 목록' })).toBeNull()
})


// WP-2526: 한 부모 아래 자식이 10개를 넘으면 처음 10개만 보이고 「N개 더 보기」 로 20개씩 늘린다.
describe('노트 트리 「더 보기」(WP-2526)', () => {
  /** 부모 1 아래 id 100.. 의 자식 n개(position 0..n-1) 를 가진 트리 — 최상위는 부모 하나. */
  const withKids = (n: number) => () => [
    wikiPageSummary({ id: 1, title: '부모', position: 0 }),
    ...Array.from({ length: n }, (_, i) => wikiPageSummary({ id: 100 + i, parentId: 1, title: `자식 ${i + 1}`, position: i })),
  ]
  const kidRows = () => screen.queryAllByTestId(/^wiki-tree-row-1\d\d$/)

  test('자식 28개는 10개와 「18개 더 보기」, 누르면 모두 보이고 행이 사라진다', async () => {
    const { user } = open({ tree: withKids(28) })
    const more = await screen.findByTestId('wiki-tree-show-more-1')
    expect(more).toHaveTextContent('18개 더 보기')
    expect(kidRows()).toHaveLength(10)
    await user.click(more)
    await waitFor(() => expect(kidRows()).toHaveLength(28))
    expect(screen.queryByTestId('wiki-tree-show-more-1')).toBeNull()
  })

  test('자식 50개는 누를 때마다 20개씩 늘고 남은 수를 다시 알린다', async () => {
    const { user } = open({ tree: withKids(50) })
    expect(await screen.findByTestId('wiki-tree-show-more-1')).toHaveTextContent('20개 더 보기')
    await user.click(screen.getByTestId('wiki-tree-show-more-1'))
    await waitFor(() => expect(kidRows()).toHaveLength(30))
    expect(screen.getByTestId('wiki-tree-show-more-1')).toHaveTextContent('20개 더 보기')
    await user.click(screen.getByTestId('wiki-tree-show-more-1'))
    await waitFor(() => expect(kidRows()).toHaveLength(50))
    expect(screen.queryByTestId('wiki-tree-show-more-1')).toBeNull()
  })

  // 리뷰 후속 — 눌린 단추가 사라지거나 옮겨 가도 키보드 포커스가 body 로 떨어지지 않는다.
  test('마지막 「더 보기」를 누르면 포커스가 새로 보인 첫 자식 행으로 간다', async () => {
    const { user } = open({ tree: withKids(28) })
    await user.click(await screen.findByTestId('wiki-tree-show-more-1'))
    // 처음 10개(자식 1~10) 다음 새로 보이는 첫 자식 = 자식 11(id 110)
    await waitFor(() => expect(screen.getByTestId('wiki-tree-open-110')).toHaveFocus())
    expect(screen.queryByTestId('wiki-tree-show-more-1')).toBeNull()
  })

  test('「더 보기」가 남아 있으면 포커스가 그 단추에 머문다', async () => {
    const { user } = open({ tree: withKids(50) })
    await user.click(await screen.findByTestId('wiki-tree-show-more-1'))
    await waitFor(() => expect(kidRows()).toHaveLength(30))
    await waitFor(() => expect(screen.getByTestId('wiki-tree-show-more-1')).toHaveFocus())
  })

  test('열린 페이지가 25번째 자식이면 거기까지 보이고 선택 표시되며 나머지만 센다', async () => {
    open({ path: '/wiki/spaces/1/pages/124', tree: withKids(28) })
    expect(await screen.findByTestId('wiki-tree-show-more-1')).toHaveTextContent('3개 더 보기')
    expect(kidRows()).toHaveLength(25)
    expect(screen.getByTestId('wiki-tree-row-124')).toBeInTheDocument()
  })

  test('최상위 페이지는 30개여도 자르지 않는다', async () => {
    open({ tree: () => Array.from({ length: 30 }, (_, i) => wikiPageSummary({ id: 200 + i, title: `최상위 ${i}`, position: i })) })
    await screen.findByTestId('wiki-tree-row-229')
    expect(screen.queryByTestId(/^wiki-tree-show-more-/)).toBeNull()
  })

  test('자식이 10개면 「더 보기」 가 없다', async () => {
    open({ tree: withKids(10) })
    await screen.findByTestId('wiki-tree-row-109')
    expect(screen.queryByTestId(/^wiki-tree-show-more-/)).toBeNull()
  })

  test('손자가 열려 있으면 그 부모가 조상의 11번째 자식이어도 조상 사슬이 보인다', async () => {
    const tree = () => [
      ...withKids(12)(),
      wikiPageSummary({ id: 500, parentId: 110, title: '손자', position: 0 }),
    ]
    open({ path: '/wiki/spaces/1/pages/500', tree })
    expect(await screen.findByTestId('wiki-tree-row-500')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-tree-row-110')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-tree-show-more-1')).toHaveTextContent('1개 더 보기')
  })
})

// ── 행 본문 다시 그리기 범위(WP-2882) ─────────────────────────────────────────
// 접기·펼치기에 바뀐 행의 본문만 다시 그린다. 본문을 감싼 Profiler(onRenderProbe)가 알리는 id 로 센다 — 데이터 훅을 vi.mock 하지 않는다.

describe('행 본문 다시 그리기 범위·안정 콜백(WP-2882)', () => {
  const TEAM = wikiSpace({ id: 2, type: 'TEAM', name: '팀 노트', role: 'OWNER' })
  const TREE = [
    wikiPageSummary({ id: 1, title: '루트1', parentId: null, position: 0 }),
    wikiPageSummary({ id: 2, title: '루트2', parentId: null, position: 1 }),
    wikiPageSummary({ id: 3, title: '루트3', parentId: null, position: 2 }),
    ...[1, 2, 3].flatMap((p) =>
      [1, 2].map((n) => wikiPageSummary({ id: p * 10 + n, title: `하위${p}${n}`, parentId: p, position: n - 1 })),
    ),
  ]
  const openTree = () =>
    open({
      spaces: () => [PERSONAL, TEAM],
      tree: (id) => (id === 2 ? [wikiPageSummary({ id: 201, title: '팀페이지', parentId: null, position: 0 })] : TREE),
    })

  /** 다시 그려진 행 본문의 페이지 id 를 모은다 — 테스트가 끝나면 그만 듣는다. */
  function recordBodyRenders() {
    const ids: number[] = []
    onTestFinished(listenRenderProbe((pid) => ids.push(Number(pid.replace('wiki-tree-row-body-', '')))))
    return ids
  }

  /** 모든 행이 그려지고 늦게 오는 조회(즐겨찾기 id 등)까지 끝나 더는 다시 그릴 것이 없을 때까지 기다린다. */
  async function settled(view: ReturnType<typeof openTree>) {
    for (const p of TREE) await screen.findByTestId(`wiki-tree-row-${p.id}`)
    await waitFor(() => expect(view.queryClient.isFetching() + view.queryClient.isMutating()).toBe(0))
    // 조회가 끝난 뒤 남은 다시 그리기(결과 반영)까지 비운다.
    await act(async () => {})
  }

  test('행 하나를 접으면 그 행 본문만 다시 그린다', async () => {
    const view = openTree()
    const renders = recordBodyRenders()
    await settled(view)
    renders.length = 0
    await view.user.click(screen.getByRole('button', { name: '루트2 접기' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-21')).not.toBeInTheDocument())
    // StrictMode 이중 렌더가 있어도 id 집합으로 비교한다.
    expect(new Set(renders)).toEqual(new Set([2]))
  })

  test('다시 펼치면 그 행 본문과 다시 나타난 하위만 그린다', async () => {
    const view = openTree()
    const renders = recordBodyRenders()
    await settled(view)
    await view.user.click(screen.getByRole('button', { name: '루트2 접기' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-21')).not.toBeInTheDocument())
    renders.length = 0
    await view.user.click(screen.getByRole('button', { name: '루트2 펼치기' }))
    await screen.findByTestId('wiki-tree-row-21')
    await screen.findByTestId('wiki-tree-row-22')
    expect(new Set(renders)).toEqual(new Set([2, 21, 22]))
  })

  test('행을 누르면 그 페이지가 열린다', async () => {
    const { user, location } = openTree()
    await user.click(await screen.findByTestId('wiki-tree-open-11'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/11'))
  })

  // 안정 콜백(한 번 만든 참조)이 옛 공간의 openPage 를 붙잡지 않는지 — 공간을 바꾼 뒤 연 행은 새 공간 주소로 간다.
  test('공간을 바꾼 뒤 행을 누르면 새 공간의 페이지로 간다', async () => {
    const view = openTree()
    await settled(view)
    await view.user.click(await screen.findByRole('combobox'))
    await view.user.click(await screen.findByRole('option', { name: /팀 노트/ }))
    await view.user.click(await screen.findByTestId('wiki-tree-open-201'))
    await waitFor(() => expect(view.location()).toBe('/wiki/spaces/2/pages/201'))
  })
})

// ── 같은 틱 중복 생성 가드(WP-2893) ─────────────────────────────────────────
// ＋ 단추의 잠금 판정(createPending)은 re-render 후에 반영되므로 같은 틱 두 번째 클릭은 막지 못한다 — 훅의 동기(참조) 가드가 POST 를 1회로 잡는다.

test('「새 페이지」를 같은 틱에 두 번 눌러도 페이지는 1건만 만든다(WP-2893)', async () => {
  const creates: unknown[] = []
  open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        await new Promise((r) => setTimeout(r, 20))
        return HttpResponse.json(wikiPageDetail({ id: 2, title: '' }), { status: 201 })
      }),
    ],
  })
  const btn = await screen.findByRole('button', { name: '새 페이지' })
  // fireEvent 는 클릭마다 다시 그릴 수 있어 두 번째 클릭이 단추의 createPending 판정에 걸리면 훅 가드를 시험하지 못한다 — 같은 틱 경합은 act 안에서 dispatchEvent 로 잡는다(WP-2893).
  act(() => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await waitFor(() => expect(creates).toHaveLength(1))
  await new Promise((r) => setTimeout(r, 50))
  expect(creates).toHaveLength(1)
})

test('생성 400 뒤에는 다시 시도할 수 있다 — 가드가 실패에도 해제된다(WP-2893)', async () => {
  const restore = swallowRejections()
  onTestFinished(restore)
  let failFirst = true
  const creates: unknown[] = []
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        if (failFirst) {
          failFirst = false
          return HttpResponse.json({ status: 400, message: '만들지 못했습니다' }, { status: 400 })
        }
        return HttpResponse.json(wikiPageDetail({ id: 2, title: '' }), { status: 201 })
      }),
    ],
  })
  const btn = await screen.findByRole('button', { name: '새 페이지' })
  await user.click(btn)
  await screen.findByText('만들지 못했습니다')
  await user.click(btn)
  await waitFor(() => expect(creates).toHaveLength(2))
})

// ── 생성 요청 중 비활성 표시(WP-2893) ────────────────────────────────────────
// 요청 동안 「노트」 메뉴 항목은 비활성이고(「빈 문서」와 같음), ＋ 단추는 끄지 않고 aria-disabled·aria-busy 로 알리기만 한다(WP-3556 —
// 끄면 키보드 초점이 본문으로 떨어진다). 완료되면 둘 다 다시 눌린다.

test('생성 요청 중 「새 페이지」는 잠금을 알리며 누르기를 무시하고 「노트」 메뉴는 비활성이며, 끝나면 다시 눌린다(WP-2893)', async () => {
  // 응답 시점을 테스트가 정한다 — pending 상태를 안정적으로 잡기 위한 게이트.
  let release: (() => void) | undefined
  const gate = new Promise<void>((r) => {
    release = r
  })
  const creates: unknown[] = []
  const { user } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        creates.push(await request.json())
        await gate
        return HttpResponse.json(wikiPageDetail({ id: 2, title: '' }), { status: 201 })
      }),
    ],
  })
  const btn = await screen.findByRole('button', { name: '새 페이지' })
  expect(btn).toBeEnabled()
  await user.click(btn)
  expect(btn).toBeEnabled()
  expect(btn).toHaveAttribute('aria-disabled', 'true')
  expect(btn).toHaveAttribute('aria-busy', 'true')
  expect(btn).toHaveClass('cursor-progress', 'text-muted-foreground/50', 'hover:bg-transparent')
  expect(btn).not.toHaveClass('hover:bg-accent')
  await user.click(btn) // 만드는 중에 다시 눌러도 요청이 늘지 않는다
  // 같은 DropdownMenu 의 「노트」 항목도 요청 동안 비활성이다(「빈 문서」와 같은 표시).
  // Radix 메뉴 항목은 div 라서 disabled 속성이 아니라 aria-disabled 로 비활성을 나타낸다(파일 내 기존 단언과 동일).
  await user.click(screen.getByTestId('wiki-new-menu'))
  expect(screen.getByTestId('wiki-new-note')).toHaveAttribute('aria-disabled', 'true')
  release!()
  await waitFor(() => expect(btn).not.toHaveAttribute('aria-disabled'))
  expect(btn).not.toHaveAttribute('aria-busy')
  expect(creates).toHaveLength(1)
})

test('누르고 있는 Enter 의 반복 입력은 페이지를 더 만들지 않는다(WP-3556)', async () => {
  open({ tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })] })
  const btn = await screen.findByRole('button', { name: '새 페이지' })
  // 반복 keydown 은 기본 동작(클릭)이 막히고, 첫 입력은 그대로 눌린다.
  expect(fireEvent.keyDown(btn, { key: 'Enter', repeat: true })).toBe(false)
  expect(fireEvent.keyDown(btn, { key: 'Enter' })).toBe(true)
})

test('HTML 문서를 만드는 중에는 「새 페이지」를 눌러도 만들지 않는다(WP-3556)', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((r) => {
    release = r
  })
  const notes: unknown[] = []
  const { user, location } = open({
    tree: () => [wikiPageSummary({ id: 1, title: '제품 문서' })],
    handlers: [
      http.post('/api/v1/wiki/spaces/1/html-pages', async () => {
        await gate
        return HttpResponse.json(wikiPageDetail({ id: 14, title: '', kind: 'HTML', html: '' }), { status: 201 })
      }),
      http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
        notes.push(await request.json())
        return HttpResponse.json(wikiPageDetail({ id: 15 }), { status: 201 })
      }),
    ],
  })
  const btn = await screen.findByRole('button', { name: '새 페이지' })
  await user.click(screen.getByTestId('wiki-new-menu'))
  await user.click(await screen.findByRole('menuitem', { name: '빈 문서' }))
  await waitFor(() => expect(btn).toHaveAttribute('aria-disabled', 'true'))
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  // 훅의 creatingRef 는 HTML 문서 만들기를 모르므로 단추의 판정만이 막는다. 잘못 나간 요청이 도착할 틈을 주고 센다.
  await user.click(btn)
  await settleAbsence()
  expect(notes).toHaveLength(0)
  release!()
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/14'))
})

// 페이지 트리 조회 실패 안내(WP-3079) — 트리 첫 조회가 실패하면 빈 트리 대신 실패 안내 + 다시 시도를 보인다.
// 데이터가 남은 재조회 실패는 failedWithoutData 단위 테스트가 지킨다 — 여기서 다시 쓰지 않는다.
describe('페이지 트리 조회 실패 안내', () => {
  const spacesOk = () => http.get('/api/v1/wiki/spaces', () => HttpResponse.json([PERSONAL]))
  const serverError = () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })

  test('트리 조회가 500 이면 실패 안내와 다시 시도를 보이고, 다시 시도가 성공하면 트리를 그린다', async () => {
    const { user } = renderScreen(<WikiSidebarRoutes />, {
      path: '/wiki/spaces/1',
      handlers: [spacesOk(), http.get('/api/v1/wiki/spaces/:id/pages', serverError)],
    })
    const error = await screen.findByTestId('wiki-sidebar-tree-error')
    expect(error).toHaveTextContent('페이지 목록을 불러오지 못했습니다')
    const retry = screen.getByRole('button', { name: '다시 시도' })
    // 성공 응답으로 바꾼 뒤 다시 시도 — 안내가 사라지고 트리가 그려진다.
    server.use(http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([wikiPageSummary({ id: 7, title: '첫 노트', position: 0 })])))
    await user.click(retry)
    expect(await screen.findByText('첫 노트')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-sidebar-tree-error')).not.toBeInTheDocument()
    // 다시 시도로 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 새로 그린 사이드바 안에 남는다(body 면 사이드바가 품지 않아 실패).
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: '노트 사이드바' })).toContainElement(document.activeElement as HTMLElement),
    )
  })

  // 실패 안내를 그리지 않아야 하는 응답들 — 진짜 0개(200 빈 배열), 목록에 없는 공간의 404(공간 없음 처리가 먼저).
  test.each([
    { name: '트리가 빈 배열', path: '/wiki/spaces/1', reply: () => HttpResponse.json([]) },
    { name: '없는 공간 주소의 트리 404', path: '/wiki/spaces/99', reply: () => HttpResponse.json({ message: '없음' }, { status: 404 }) },
  ])('$name 이면 트리 실패 안내를 그리지 않는다', async ({ path, reply }) => {
    let treeRequested = false
    renderScreen(<WikiSidebarRoutes />, {
      path,
      handlers: [
        spacesOk(),
        http.get('/api/v1/wiki/spaces/:id/pages', () => {
          treeRequested = true
          return reply()
        }),
      ],
    })
    await waitFor(() => expect(treeRequested).toBe(true))
    // 응답이 쿼리 상태에 반영된 뒤(act 로 감싼 대기) 안내가 없음을 본다.
    await settleAbsence()
    expect(screen.queryByTestId('wiki-sidebar-tree-error')).not.toBeInTheDocument()
  })

  // 목록에 남은 공간의 트리 403·404(WP-3079 리뷰 후속) — 공간 목록을 한 번 다시 불러, 사라졌으면 공간 없음 처리에 맡기고
  // 그래도 남았으면 빈 트리 대신 실패 안내 + 다시 시도를 보인다.
  test.each([
    { name: '403 뒤 다시 부른 목록에서 공간이 사라지면', status: 403, after: [] as WikiSpace[], showsError: false },
    { name: '404 뒤 다시 부른 목록에서 공간이 사라지면', status: 404, after: [] as WikiSpace[], showsError: false },
    { name: '403 뒤 다시 부른 목록에도 공간이 남으면', status: 403, after: [PERSONAL], showsError: true },
  ])('목록에 있는 공간의 트리 $name — 목록을 다시 불러 판정한다', async ({ status, after, showsError }) => {
    let spacesCalls = 0
    // 트리 실패가 첫 목록 응답보다 늦게 오게 한다 — 목록이 실패보다 낡은 경우를 재현한다(응답 순서에 기대지 않게, /code-review).
    let firstSpacesServed!: () => void
    const spacesServed = new Promise<void>((resolve) => (firstSpacesServed = resolve))
    renderScreen(<WikiSidebarRoutes />, {
      path: '/wiki/spaces/1',
      handlers: [
        http.get('/api/v1/wiki/spaces', () => {
          const body = spacesCalls++ === 0 ? [PERSONAL] : after
          firstSpacesServed()
          return HttpResponse.json(body)
        }),
        http.get('/api/v1/wiki/spaces/:id/pages', async () => {
          await spacesServed
          await new Promise((r) => setTimeout(r, 20))
          return HttpResponse.json({ message: '없음' }, { status })
        }),
      ],
    })
    await waitFor(() => expect(spacesCalls).toBe(2))
    if (showsError) {
      expect(await screen.findByTestId('wiki-sidebar-tree-error')).toHaveTextContent('페이지 목록을 불러오지 못했습니다')
    } else {
      await settleAbsence()
      expect(screen.queryByTestId('wiki-sidebar-tree-error')).not.toBeInTheDocument()
    }
    // 목록은 한 번만 다시 부른다(실패·남음에도 되풀이하지 않는다).
    await settleAbsence()
    expect(spacesCalls).toBe(2)
  })

  test('목록에 남은 공간의 트리 403 안내에서 다시 시도가 또 403 이어도 안내와 초점이 사이드바에 남는다', async () => {
    let spacesCalls = 0
    const { user } = renderScreen(<WikiSidebarRoutes />, {
      path: '/wiki/spaces/1',
      handlers: [
        http.get('/api/v1/wiki/spaces', async () => {
          // 다시 부르는 목록은 늦게 와서, 그 사이(목록 조회 중)의 화면을 볼 수 있게 한다.
          if (spacesCalls++ > 0) await new Promise((r) => setTimeout(r, 150))
          return HttpResponse.json([PERSONAL])
        }),
        http.get('/api/v1/wiki/spaces/:id/pages', async () => {
          await new Promise((r) => setTimeout(r, 20))
          return HttpResponse.json({ message: '권한 없음' }, { status: 403 })
        }),
      ],
    })
    await screen.findByTestId('wiki-sidebar-tree-error')
    const before = spacesCalls
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    // 다시 시도가 또 403 이라 목록을 다시 부른다 — 그동안에도 안내가 빠지지 않고 초점이 사이드바 안에 남는다.
    await waitFor(() => expect(spacesCalls).toBeGreaterThan(before))
    expect(screen.getByTestId('wiki-sidebar-tree-error')).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '노트 사이드바' })).toContainElement(document.activeElement as HTMLElement)
    await settleAbsence()
    expect(screen.getByTestId('wiki-sidebar-tree-error')).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '노트 사이드바' })).toContainElement(document.activeElement as HTMLElement)
  })

  test('공간 목록과 트리가 함께 실패하면 두 안내를 각자 자리에 보인다', async () => {
    renderScreen(<WikiSidebarRoutes />, {
      path: '/wiki/spaces/1',
      handlers: [http.get('/api/v1/wiki/spaces', serverError), http.get('/api/v1/wiki/spaces/:id/pages', serverError)],
    })
    expect(await screen.findByTestId('wiki-sidebar-spaces-error')).toBeInTheDocument()
    expect(await screen.findByTestId('wiki-sidebar-tree-error')).toBeInTheDocument()
  })
})

// ── 페이지 삭제 뒤 포커스(WP-3156) ─────────────────────────────────────────────
describe('페이지 삭제 뒤 포커스(WP-3156)', () => {
  /** 행 ⋯ 단추를 키보드로 열어 「삭제」 항목을 Enter 로 골라 확인창을 띄운다. */
  async function keyboardDelete(user: ReturnType<typeof renderScreen>['user'], id: number) {
    const row = await screen.findByTestId(`wiki-tree-row-${id}`)
    const more = within(row).getByRole('button', { name: /페이지 메뉴$/ })
    act(() => more.focus())
    await user.keyboard('{Enter}')
    const item = await screen.findByRole('menuitem', { name: '삭제' })
    act(() => item.focus())
    await user.keyboard('{Enter}')
    return { more, dialog: await screen.findByTestId('wiki-delete-dialog') }
  }

  /** 지운 페이지를 빼고 돌려주는 트리 + DELETE 핸들러(status 로 실패도 만든다). */
  function openWith(pages: WikiPageSummary[], status = 204, path?: string) {
    let deletedId: number | null = null
    const view = open({
      path,
      tree: () => pages.filter((p) => p.id !== deletedId),
      handlers: [
        http.delete('/api/v1/wiki/pages/:id', ({ params }) => {
          if (status !== 204) return HttpResponse.json({ message: '실패' }, { status })
          deletedId = Number(params.id)
          return new HttpResponse(null, { status })
        }),
      ],
    })
    return view
  }

  const openButton = (id: number) => document.querySelector(`[data-open-page="${id}"]`)

  test('형제가 있는 행을 지우면 다음 형제 행으로 포커스가 간다', async () => {
    const { user } = openWith([
      wikiPageSummary({ id: 1, title: '첫째', position: 0 }),
      wikiPageSummary({ id: 2, title: '둘째', position: 1 }),
      wikiPageSummary({ id: 3, title: '셋째', position: 2 }),
    ])
    const { dialog } = await keyboardDelete(user, 2)
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(openButton(3)))
  })

  test('외동 하위 페이지를 지우면 부모 행으로 포커스가 간다', async () => {
    const { user } = openWith([
      wikiPageSummary({ id: 1, title: '부모', position: 0 }),
      wikiPageSummary({ id: 2, parentId: 1, title: '자식', position: 0 }),
    ])
    const { dialog } = await keyboardDelete(user, 2)
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(openButton(1)))
  })

  test('공간의 마지막 페이지를 지우면 이름 있는 「새 페이지」 단추로 포커스가 간다', async () => {
    const { user } = openWith([wikiPageSummary({ id: 1, title: '하나뿐', position: 0 })])
    const { dialog } = await keyboardDelete(user, 1)
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-1')).not.toBeInTheDocument())
    // 빈 트리 영역은 이름 없는 role=none 이라(WP-1774) 화면 읽기가 읽을 이름이 있는 단추로 보낸다.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '새 페이지' })))
  })

  test('삭제 요청이 실패해도 사용자가 트리 밖으로 옮겼으면 포커스를 빼앗지 않는다', async () => {
    const restore = swallowRejections()
    onTestFinished(restore)
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const { user } = open({
      tree: () => [wikiPageSummary({ id: 1, title: '첫째', position: 0 }), wikiPageSummary({ id: 2, title: '둘째', position: 1 })],
      handlers: [
        http.delete('/api/v1/wiki/pages/:id', async () => {
          await gate
          return HttpResponse.json({ message: '실패' }, { status: 500 })
        }),
      ],
    })
    const { dialog } = await keyboardDelete(user, 1)
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-delete-dialog')).not.toBeInTheDocument())
    // 응답이 오기 전에 트리 밖(「새 페이지」 단추)으로 옮긴다.
    const outside = screen.getByRole('button', { name: '새 페이지' })
    act(() => outside.focus())
    release()
    await waitFor(() => expect(screen.getByTestId('wiki-tree-row-1')).toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 50))
    expect(document.activeElement).toBe(outside)
  })

  test('열려 있던 페이지를 지워 공간 루트로 이동해도 포커스는 트리에 남는다', async () => {
    const { user } = openWith(
      [wikiPageSummary({ id: 1, title: '첫째', position: 0 }), wikiPageSummary({ id: 2, title: '둘째', position: 1 })],
      204,
      '/wiki/spaces/1/pages/2',
    )
    const { dialog } = await keyboardDelete(user, 2)
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(openButton(1)))
  })

  test('삭제 요청이 실패하면 지우려던 행으로 포커스가 돌아온다', async () => {
    const restore = swallowRejections()
    onTestFinished(restore)
    const { user } = openWith(
      [wikiPageSummary({ id: 1, title: '첫째', position: 0 }), wikiPageSummary({ id: 2, title: '둘째', position: 1 })],
      500,
    )
    const { dialog } = await keyboardDelete(user, 1)
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(document.activeElement).toBe(openButton(1)))
  })

  test('취소하면 지금처럼 그 행의 ⋯ 단추로 포커스가 돌아온다', async () => {
    const { user } = openWith([wikiPageSummary({ id: 1, title: '첫째', position: 0 }), wikiPageSummary({ id: 2, title: '둘째', position: 1 })])
    const { more, dialog } = await keyboardDelete(user, 1)
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-delete-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(more))
  })
})

// WP-3534: 깊은 단계에서도 제목 자리가 남게 들여쓰기는 depth 4(64px)에서 멈춘다 — 단계는 aria-level 이 그대로 알린다.
test('5단계부터는 들여쓰기가 64px 에서 멈추고 aria-level 은 실제 단계다', async () => {
  const chain = Array.from({ length: 6 }, (_, i) =>
    wikiPageSummary({ id: i + 1, parentId: i === 0 ? null : i, title: `${i + 1}단계`, position: 0 }),
  )
  open({ tree: () => chain })
  // 행 본문 = 행 루트의 첫 자식 div(들여쓰기를 주는 곳).
  const body = async (id: number) => (await screen.findByTestId(`wiki-tree-row-${id}`)).querySelector<HTMLElement>(':scope > div')!
  expect((await body(5)).style.paddingLeft).toBe('64px')
  expect((await body(6)).style.paddingLeft).toBe('64px')
  expect(screen.getByTestId('wiki-tree-row-6')).toHaveAttribute('aria-level', '6')
})
