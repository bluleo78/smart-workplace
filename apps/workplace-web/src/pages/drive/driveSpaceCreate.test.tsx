// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 날짜 칸·글자 수 제한·포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 드라이브 사이드바(DriveSidebar) — 화면 컴포넌트 테스트(WP-971, WP-995, WP-984).
// 팀 공간 만들기 대화상자(#582·#696): 빈 이름 비활성·연속 클릭 1회 요청·취소 뒤 입력 초기화·409 인라인 에러·만든 공간이 목록에 보임·조합 중 Enter 차단·일반 Enter 제출 유지(WP-1928)
// — e2e/pages/drive/drive-space-create.spec.ts·drive.spec.ts 에서 옮겼다.
// 사이드바 머리말·저장 공간 막대(경고색·클램프)·종류별 내역 펼침(WP-1391)·채널 공간 숨김, 팀 공간 ⋯ 이름 변경·삭제·멤버 창(추가·역할·제거·잠금)도 브라우저 없이 판정되므로
// drive.spec.ts·drive-space-rename-delete.spec.ts·drive-space-members.spec.ts 에서 옮겼다.
// 포커스 복원·타이머 지연 입력·터치 태블릿 ⋯ 크기는 E2E(@input·@layout)가, 드라이브 화면 배선은 drive.spec.ts 의 E2E 가 지킨다.
// 대화상자를 가진 사이드바만 renderScreen 으로 띄운다 — App 전체(renderPage)일 때 11.7초, 지금 6.3초.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { DriveSidebar } from '@/components/drive/DriveSidebar'
import { createGate, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { fireAtTimeStamp } from '@/test/imeEvents'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { DriveMember, DriveQuota, DriveSpace } from '@/types/drive'

import { createMember } from '../../../e2e/factories/auth.factory'

const NEW_SPACE_ID = 9

const personalSpace: DriveSpace = {
  id: 1,
  type: 'PERSONAL',
  name: '내 드라이브',
  ownerId: 1,
  role: 'OWNER',
  archived: false,
  createdAt: '2026-06-01T00:00:00Z',
}

/** 사이드바가 부르는 공간 목록·쿼터(공간·항목 조회는 이동한 뒤 화면 몫이라 여기선 쓰이지 않을 수 있다). POST 는 테스트마다 따로 준다. */
const driveHandlers = (created: { space: DriveSpace | null }) => [
  http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 * 1024 * 1024 })),
  http.get('/api/v1/drive/shared-with-me', () => HttpResponse.json([])),
  http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
  http.get('/api/v1/drive/spaces', () =>
    HttpResponse.json([personalSpace, ...(created.space ? [created.space] : [])]),
  ),
  // /drive 는 개인 공간(/drive/spaces/1)으로 넘어가며 공간 하나를 조회한다.
  http.get('/api/v1/drive/spaces/:id', () => HttpResponse.json(personalSpace)),
  http.get('/api/v1/drive/spaces/:id/items', () => HttpResponse.json({ folders: [], files: [] })),
]

/** 드라이브를 열고 「팀 공간 만들기」 대화상자를 띄운다. */
async function openCreateDialog(extra: NonNullable<Parameters<typeof renderScreen>[1]> = {}) {
  const created: { space: DriveSpace | null } = { space: null }
  const view = renderScreen(<DriveSidebar />, { path: '/drive', ...extra, handlers: [...(extra.handlers ?? []), ...driveHandlers(created)] })
  await view.user.click(await screen.findByRole('button', { name: '팀 공간 만들기' }))
  await screen.findByTestId('space-name-dialog')
  return { ...view, created }
}

/** 값을 넣기만 하므로 user.type(키당 25ms) 대신 change 로 넣는다 — 조합 이벤트와 섞이지 않게(WP-1928 리뷰 후속 ③, #1696). */
function setInputValue(input: Element, value: string) {
  fireEvent.change(input, { target: { value } })
}

test('팀 공간 이름이 비거나 공백뿐이면 만들기 버튼이 비활성', async () => {
  const { user } = await openCreateDialog()
  expect(screen.getByTestId('space-name-confirm')).toBeDisabled()
  await user.type(screen.getByTestId('space-name-input'), '   ')
  expect(screen.getByTestId('space-name-confirm')).toBeDisabled()
})

test('만들기 버튼을 같은 틱에 두 번 눌러도 생성 요청은 1번만 나가고 새 공간으로 간다', async () => {
  let posts = 0
  const { user, location } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', async ({ request }) => {
        posts++
        const { name } = (await request.json()) as { name: string }
        return HttpResponse.json({ ...personalSpace, id: NEW_SPACE_ID, type: 'TEAM', name })
      }),
    ],
  })
  await user.type(screen.getByTestId('space-name-input'), '동시생성테스트공간')
  // React 가 다시 그려 disabled 를 반영하기 전에 두 번 — 실제 결함(#582)의 조건.
  // fireEvent 는 act 로 감싸 클릭마다 다시 그리므로(두 번째 클릭이 disabled 에 막힘) 쓰지 않고 원시 이벤트를 연달아 보낸다.
  const confirm = screen.getByTestId('space-name-confirm')
  act(() => {
    confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await waitFor(() => expect(location()).toBe(`/drive/spaces/${NEW_SPACE_ID}`))
  expect(posts).toBe(1)
})

test('조합 중 Enter(isComposing / keyCode 229)는 공간을 만들지 않는다', async () => {
  let posts = 0
  await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', async () => {
        posts++
        return HttpResponse.json({ ...personalSpace, id: NEW_SPACE_ID, type: 'TEAM' })
      }),
    ],
  })
  const input = screen.getByTestId('space-name-input')
  setInputValue(input, '조합확인중')
  // 한글 조합 확정용 Enter — 글자를 확정하는 키이지 제출이 아니다(WP-1928).
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  await new Promise((r) => setTimeout(r, 100))
  expect(posts).toBe(0)
  expect(screen.getByTestId('space-name-dialog')).toBeInTheDocument()
})

// WP-1928: macOS Chrome 꼬리 Enter — 조합 Enter → compositionend 직후에 오는 비조합 Enter 도 제출이 아니다(훅의 trailingFromRef 가 한 번만 무시).
test('조합 종료 뒤 따라오는 Enter(꼬리 Enter)도 공간을 만들지 않는다', async () => {
  let posts = 0
  const { location } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', async () => {
        posts++
        return HttpResponse.json({ ...personalSpace, id: NEW_SPACE_ID, type: 'TEAM' })
      }),
    ],
  })
  const input = screen.getByTestId('space-name-input')
  setInputValue(input, '조합확인중')
  // 세 이벤트의 timeStamp 를 고정값으로 넣는다 — 실제 시각에 기대면 바쁜 CI 에서 세 이벤트 사이가 100ms(훅의 창)를 넘겨 흔들린다(WP-1928 리뷰 후속 ①, #1696).
  fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }), 1000)
  fireAtTimeStamp(input, new CompositionEvent('compositionend', { bubbles: true }), 1010)
  fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), 1020)
  await new Promise((r) => setTimeout(r, 100))
  expect(posts).toBe(0)
  expect(screen.getByTestId('space-name-dialog')).toBeInTheDocument()
  // 전달 반증 — 위 세 이벤트가 실제로 React 에 도달해 꼬리를 한 번 소비했는지, 그 뒤의 Enter 는 제출된다(공허 통과 방어, WP-1928 리뷰 후속).
  fireAtTimeStamp(input, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), 5000)
  await waitFor(() => expect(location()).toBe(`/drive/spaces/${NEW_SPACE_ID}`))
  expect(posts).toBe(1)
})

// WP-1928: 조합 중 Enter 만 막는다 — 조합이 아닌 평소 Enter 로는 여전히 만들어진다(제출 경로 회귀 방지).
test('조합이 아닌 Enter 는 공간을 만든다', async () => {
  let posts = 0
  const { location } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', async () => {
        posts++
        return HttpResponse.json({ ...personalSpace, id: NEW_SPACE_ID, type: 'TEAM' })
      }),
    ],
  })
  const input = screen.getByTestId('space-name-input')
  setInputValue(input, '엔터로생성')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(location()).toBe(`/drive/spaces/${NEW_SPACE_ID}`))
  expect(posts).toBe(1)
  expect(screen.queryByTestId('space-name-dialog')).not.toBeInTheDocument()
})

test('취소하고 다시 열면 이전 입력값이 남지 않는다', async () => {
  const { user } = await openCreateDialog()
  await user.type(screen.getByTestId('space-name-input'), '임시 테스트 공간')
  await user.click(screen.getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('space-name-dialog')).not.toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: '팀 공간 만들기' }))
  expect(await screen.findByTestId('space-name-input')).toHaveValue('')
})

test('이미 있는 이름이면 409 메시지를 인라인으로 보이고 대화상자를 유지한다', async () => {
  const { user, location } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', () =>
        HttpResponse.json({ message: '이미 존재하는 공간 이름입니다: 중복 공간' }, { status: 409 }),
      ),
    ],
  })
  await user.type(screen.getByTestId('space-name-input'), '중복 공간')
  await user.click(screen.getByTestId('space-name-confirm'))
  expect(await screen.findByTestId('space-name-error')).toHaveTextContent('이미 존재하는 공간 이름입니다: 중복 공간')
  expect(screen.getByTestId('space-name-dialog')).toBeInTheDocument()
  expect(location()).not.toBe(`/drive/spaces/${NEW_SPACE_ID}`)
})

// WP-2749: placeholder 만으로는 이름 칸에 접근 가능한 이름이 없고 오류 문단도 칸과 이어지지 않았다 — 보이는 라벨 + aria-describedby 로 잇는다.
test('팀 공간 이름 칸에 보이는 라벨 「공간 이름」이 있고 오류 문단과 이어진다', async () => {
  const { user } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', () =>
        HttpResponse.json({ message: '이미 존재하는 공간 이름입니다: 중복 공간' }, { status: 409 }),
      ),
    ],
  })
  const input = screen.getByTestId('space-name-input')
  // 라벨로 칸을 찾을 수 있고, placeholder 가 라벨을 대신하지 않는다.
  expect(screen.getByLabelText('공간 이름')).toBe(input)
  expect(input).not.toHaveAttribute('placeholder')
  // 오류가 없을 때는 aria-invalid·aria-describedby 가 없다.
  expect(input).not.toHaveAttribute('aria-invalid')
  expect(input).not.toHaveAttribute('aria-describedby')

  await user.type(input, '중복 공간')
  await user.click(screen.getByTestId('space-name-confirm'))
  const error = await screen.findByTestId('space-name-error')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(error.id).not.toBe('')
  expect(input).toHaveAttribute('aria-describedby', error.id)

  // 다시 입력하면 오류가 걷히고 연결도 풀린다.
  setInputValue(input, '다른 이름')
  await waitFor(() => expect(screen.queryByTestId('space-name-error')).not.toBeInTheDocument())
  expect(input).not.toHaveAttribute('aria-invalid')
  expect(input).not.toHaveAttribute('aria-describedby')
})

// WP-1901: 제출 실패 안내는 나타나는 순간 스크린리더가 읽도록 role=alert 여야 한다.
test('공간 만들기 실패 안내는 alert 로 읽힌다', async () => {
  const { user } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', () =>
        HttpResponse.json({ message: '이미 존재하는 공간 이름입니다: 중복 공간' }, { status: 409 }),
      ),
    ],
  })
  await user.type(screen.getByTestId('space-name-input'), '중복 공간')
  await user.click(screen.getByTestId('space-name-confirm'))
  expect(await screen.findByRole('alert')).toHaveTextContent('이미 존재하는 공간 이름입니다: 중복 공간')
})

test('만든 팀 공간이 사이드바 목록에 나타난다(#148)', async () => {
  const { user, created } = await openCreateDialog({
    handlers: [
      http.post('/api/v1/drive/spaces', async ({ request }) => {
        const { name } = (await request.json()) as { name: string }
        created.space = { ...personalSpace, id: NEW_SPACE_ID, type: 'TEAM', name }
        return HttpResponse.json(created.space, { status: 201 })
      }),
    ],
  })
  await user.type(screen.getByTestId('space-name-input'), '신규팀')
  await user.click(screen.getByTestId('space-name-confirm'))
  expect(await within(screen.getByTestId('drive-space-list')).findByText('신규팀')).toBeInTheDocument()
})

describe('공간을 만드는 동안 옮긴 화면(WP-3485)', () => {
  /** 만들기를 눌러 요청이 나간 채로 멈춘다 — release 하면 새 공간이 목록에 생긴다. */
  async function submitHeld(path: string) {
    const gate = createGate()
    let requested = false
    const view = await openCreateDialog({
      path,
      handlers: [
        http.post('/api/v1/drive/spaces', async () => {
          requested = true
          await gate.opened
          view.created.space = { ...personalSpace, id: NEW_SPACE_ID, type: 'TEAM', name: '신규팀' }
          return HttpResponse.json(view.created.space, { status: 201 })
        }),
      ],
    })
    setInputValue(screen.getByTestId('space-name-input'), '신규팀')
    await view.user.click(screen.getByTestId('space-name-confirm'))
    await waitFor(() => expect(requested).toBe(true))
    return { ...view, gate }
  }

  // 같은 공간 안에서 폴더만 바꿔도(쿼리만 다름) 옮긴 것이다.
  test.each(['/drive/recent', '/drive/spaces/1?folderId=7'])('%s 에서 다른 화면으로 옮기면 새 공간으로 끌려오지 않는다', async (path) => {
    const { user, location, gate } = await submitHeld(path)
    await user.click(screen.getByRole('button', { name: '취소' }))
    const list = screen.getByTestId('drive-space-list')
    await user.click(within(list).getByRole('link', { name: '내 드라이브' }))
    expect(location()).toBe('/drive/spaces/1')
    await gate.release()
    // 만든 공간은 목록에 보이고, 보던 화면은 그대로다.
    expect(await within(list).findByText('신규팀')).toBeInTheDocument()
    await settle()
    expect(location()).toBe('/drive/spaces/1')
  })

  test('드라이브를 떠나면 떠난 화면에 그대로 있다', async () => {
    const { unmount, gate, created } = await submitHeld('/drive/spaces/1')
    unmount()
    window.history.pushState(null, '', '/mail')
    await gate.release()
    await waitFor(() => expect(created.space).not.toBeNull())
    await settle()
    expect(window.location.pathname).toBe('/mail')
  })

  test('시작한 화면에 그대로 있으면 새 공간으로 간다', async () => {
    const { location, gate } = await submitHeld('/drive/spaces/1?folderId=7')
    await gate.release()
    await waitFor(() => expect(location()).toBe(`/drive/spaces/${NEW_SPACE_ID}`))
  })
})

describe('머리말·사용량·공간 목록', () => {
  /** 사이드바만 띄운다 — 공간 목록·쿼터를 준다. */
  function renderSidebar(spaces: DriveSpace[], quota: DriveQuota = { usedBytes: 0, quotaBytes: 10_737_418_240 }) {
    return renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: [
        http.get('/api/v1/drive/quota', () => HttpResponse.json(quota)),
        http.get('/api/v1/drive/shared-with-me', () => HttpResponse.json([])),
        http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
        http.get('/api/v1/drive/spaces', () => HttpResponse.json(spaces)),
      ],
    })
  }

  // LNB 표준화(#98) — 레일과 같은 「드라이브」 타이틀 헤더(공간 링크 「내 드라이브」와 구분).
  // 채널 연동 공간은 사이드바 어디에도 없다 — 진입은 채널 드로워가 맡는다.
  test('표준 「드라이브」 타이틀이 있고 채널 공간은 노출하지 않는다', async () => {
    renderSidebar([personalSpace, { ...personalSpace, id: 2, type: 'CHANNEL', name: '마케팅', role: 'EDITOR' }])
    const sidebar = screen.getByTestId('drive-sidebar')
    expect(within(sidebar).getByText('드라이브', { exact: true })).toBeInTheDocument()
    // 공간 목록 nav 는 공간이 불러와진 뒤에야 그려진다(빈 nav 를 내지 않음, WP-1774).
    const spaceList = await screen.findByTestId('drive-space-list')
    expect(await within(spaceList).findByText('내 드라이브')).toBeInTheDocument()
    expect(spaceList).not.toHaveTextContent('마케팅')
    expect(screen.queryByTestId('drive-channel-space-list')).not.toBeInTheDocument()
    expect(sidebar).not.toHaveTextContent('마케팅')
  })

  // WP-3313: 공간 줄 아이콘은 종류(개인·팀)와 무관하게 드라이브 모양 — 채널 공간은 줄 자체가 없다.
  test('개인·팀 공간 줄의 아이콘은 모두 드라이브 모양이다', async () => {
    renderSidebar([
      personalSpace,
      { ...personalSpace, id: 2, type: 'TEAM', name: '기획팀' },
      { ...personalSpace, id: 3, type: 'CHANNEL', name: '마케팅', role: 'EDITOR' },
    ])
    const spaceList = await screen.findByTestId('drive-space-list')
    const icons = within(spaceList).getAllByTestId('drive-space-icon')
    expect(icons).toHaveLength(2)
    for (const icon of icons) expect(icon).toHaveClass('lucide-hard-drive')
  })

  // #81·#822: 사용량/한도 문구는 모든 구간에서 유지(색만으로 알리지 않음), 막대 색은 <80% 기본 · 80~99% warning · ≥100% destructive(배타),
  // 초과분은 폭 100% 로 클램프.
  const QUOTA = 10_737_418_240
  for (const c of [
    { name: '80% 미만 → 기본색', usedBytes: 2_147_483_648, level: 'normal', cls: 'bg-primary', text: '2 GB', width: '20%' },
    { name: '80% 이상 → warning', usedBytes: 9_126_805_504, level: 'warning', cls: 'bg-warning', text: '8.5 GB', width: '85%' },
    { name: '100% 이상 → destructive', usedBytes: 11_811_160_064, level: 'critical', cls: 'bg-destructive', text: '11 GB', width: '100%' },
  ]) {
    test(`사용량 바 — ${c.name}`, async () => {
      renderSidebar([personalSpace], { usedBytes: c.usedBytes, quotaBytes: QUOTA })
      const fill = await screen.findByTestId('drive-usage-fill')
      expect(screen.getByTestId('drive-usage-bar')).toBeInTheDocument()
      expect(fill).toHaveAttribute('data-usage-level', c.level)
      expect(fill).toHaveClass(c.cls)
      for (const other of ['bg-primary', 'bg-warning', 'bg-destructive']) if (other !== c.cls) expect(fill).not.toHaveClass(other)
      expect(fill.style.width).toBe(c.width)
      expect(screen.getByTestId('drive-usage-text')).toHaveTextContent(c.text)
      expect(screen.getByTestId('drive-usage-text')).toHaveTextContent('10 GB')
    })
  }

  // WP-1391: 라벨은 「저장 공간」, 합계만 보이다가 머리 줄(버튼)을 누르면 종류별 내역이 펼쳐지고 다시 누르면 접힌다.
  // 「올리는 중·임시」는 0 이면 숨기고, 메일 첨부 임시 보관은 「한도 미포함」 설명과 함께 따로 보인다.
  const MB = 1024 * 1024
  const withBreakdown: DriveQuota = {
    usedBytes: 1_500 * MB,
    quotaBytes: QUOTA,
    breakdown: { drive: 791 * MB, trash: 2 * MB, wiki: 64 * MB, issue: 302 * MB, issueChat: 207 * MB, otherAttachments: 8 * MB, unlinked: 0 },
    mailCacheBytes: 18 * MB,
  }

  test('저장 공간 — 머리 줄을 누르면 종류별 내역이 펼쳐지고 다시 누르면 접힌다', async () => {
    const { user } = renderSidebar([personalSpace], withBreakdown)
    const toggle = await screen.findByTestId('drive-usage-toggle')
    expect(toggle).toHaveTextContent('저장 공간')
    expect(screen.getByTestId('drive-usage-text')).toHaveTextContent('1.5 GB / 10 GB')
    // 기본은 접힘 — 내역이 없다.
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('drive-usage-breakdown')).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByTestId('drive-usage-breakdown')
    expect(toggle).toHaveAttribute('aria-controls', list.id)
    // 시안 순서: 드라이브 → 이슈 → 이슈챗 → 노트 → 채팅·홈·메일 초안 → 휴지통 → (구분선) 메일 첨부 임시 보관.
    expect(within(list).getAllByRole('listitem').map((li) => li.dataset.testid)).toEqual([
      'drive-usage-row-drive',
      'drive-usage-row-issue',
      'drive-usage-row-issueChat',
      'drive-usage-row-wiki',
      'drive-usage-row-otherAttachments',
      'drive-usage-row-trash',
      'drive-usage-row-mailCache',
    ])
    expect(screen.getByTestId('drive-usage-row-drive')).toHaveTextContent('드라이브791 MB옛 버전 포함')
    expect(screen.getByTestId('drive-usage-row-issue')).toHaveTextContent('이슈 첨부·본문 이미지302 MB')
    expect(screen.getByTestId('drive-usage-row-issueChat')).toHaveTextContent('이슈챗 첨부207 MB')
    expect(screen.getByTestId('drive-usage-row-wiki')).toHaveTextContent('노트 첨부64 MB')
    expect(screen.getByTestId('drive-usage-row-otherAttachments')).toHaveTextContent('채팅·홈·메일 초안8 MB보낸 메일 사본 포함')
    expect(screen.getByTestId('drive-usage-row-trash')).toHaveTextContent('휴지통2 MB')
    expect(screen.getByTestId('drive-usage-row-mailCache')).toHaveTextContent('메일 첨부 임시 보관18 MB한도 미포함 · 7일 뒤 자동 삭제')
    // 올리는 중·임시가 0 이면 줄이 없다.
    expect(screen.queryByTestId('drive-usage-row-unlinked')).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('drive-usage-breakdown')).not.toBeInTheDocument()
  })

  // 올리는 중·임시 파일이 있으면 휴지통 뒤에 보이고, 옛 API 처럼 mailCacheBytes 가 없으면 메일 임시 보관 줄은 없다.
  test('저장 공간 — 올리는 중·임시는 값이 있을 때만, 메일 임시 보관은 필드가 있을 때만 보인다', async () => {
    const { user } = renderSidebar([personalSpace], {
      usedBytes: withBreakdown.usedBytes,
      quotaBytes: QUOTA,
      breakdown: { ...withBreakdown.breakdown!, unlinked: 3 * MB },
    })
    await user.click(await screen.findByTestId('drive-usage-toggle'))
    expect(screen.getByTestId('drive-usage-row-unlinked')).toHaveTextContent('올리는 중·임시3 MB')
    expect(screen.queryByTestId('drive-usage-row-mailCache')).not.toBeInTheDocument()
  })

  // 롤링 배포 중 옛 API(내역 없음)면 펼침 버튼 없이 「저장 공간」 합계만 보인다.
  test('저장 공간 — 내역이 없으면 펼침 버튼 없이 합계만 보인다', async () => {
    renderSidebar([personalSpace], { usedBytes: 2_147_483_648, quotaBytes: QUOTA })
    const text = await screen.findByTestId('drive-usage-text')
    expect(text).toHaveTextContent('2 GB / 10 GB')
    expect(screen.getByTestId('drive-usage-bar')).toHaveTextContent('저장 공간')
    expect(screen.queryByTestId('drive-usage-toggle')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /저장 공간/ })).not.toBeInTheDocument()
  })
})

describe('팀 공간 ⋯ 메뉴', () => {
  const team: DriveSpace = { ...personalSpace, id: 2, type: 'TEAM', name: '기획팀' }

  /** 사이드바(공간 목록: 개인 + 팀) — 테스트별 PATCH/DELETE/멤버 핸들러를 더한다. */
  async function openSpaceMenu(space: DriveSpace, handlers: Parameters<typeof renderScreen>[1] extends infer O ? (O extends { handlers?: infer H } ? NonNullable<H> : never) : never = [], path = '/drive/spaces/1') {
    const view = renderScreen(<DriveSidebar />, {
      path,
      handlers: [
        ...handlers,
        http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 ** 3 })),
        http.get('/api/v1/drive/shared-with-me', () => HttpResponse.json([])),
        http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
        http.get('/api/v1/drive/spaces', () => HttpResponse.json([personalSpace, space])),
        // 멤버 창이 함께 받는 부서 멤버·조직도(WP-1056) — 부서는 DriveSpaceMemberDialog.test.tsx 가 보고 여기선 비워 둔다.
        http.get(`/api/v1/drive/spaces/${space.id}/member-groups`, () => HttpResponse.json([])),
        http.get('/api/v1/user-groups', () => HttpResponse.json({ shared: [], personal: [] })),
      ],
    })
    await view.user.click(await screen.findByTestId(`drive-space-menu-${space.id}`))
    return view
  }

  // 이름 변경 → PATCH { name }(⋯ 노출 판정은 src/lib/driveSpaces.test.ts).
  test('이름 변경은 PATCH name 을 보내고 목록에 반영된다', async () => {
    const patches: unknown[] = []
    let current = team
    const { user } = await openSpaceMenu(team, [
      http.patch('/api/v1/drive/spaces/2', async ({ request }) => {
        const body = (await request.json()) as { name: string }
        patches.push(body)
        current = { ...team, name: body.name }
        return HttpResponse.json(current)
      }),
      http.get('/api/v1/drive/spaces', () => HttpResponse.json([personalSpace, current])),
    ])
    await user.click(await screen.findByTestId('drive-space-rename-2'))
    const input = await screen.findByTestId('rename-dialog-input')
    await user.clear(input)
    await user.paste('제품팀')
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    await waitFor(() => expect(patches).toEqual([{ name: '제품팀' }]))
    expect(await within(screen.getByTestId('drive-space-list')).findByText('제품팀')).toBeInTheDocument()
  })

  // #696: 다른 팀 공간과 이름이 겹치면 409 — 대화상자를 유지하고(입력 유지) 서버 문구를 인라인으로.
  test('이름이 겹치면(409) 인라인 오류를 보이고 대화상자를 유지한다', async () => {
    const { user } = await openSpaceMenu(team, [
      http.patch('/api/v1/drive/spaces/2', () => HttpResponse.json({ message: '이미 존재하는 공간 이름입니다: 다른팀공간' }, { status: 409 })),
    ])
    await user.click(await screen.findByTestId('drive-space-rename-2'))
    const input = await screen.findByTestId('rename-dialog-input')
    await user.clear(input)
    await user.paste('다른팀공간')
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    expect(await screen.findByTestId('rename-dialog-error')).toHaveTextContent('이미 존재하는 공간 이름입니다: 다른팀공간')
    expect(input).toHaveValue('다른팀공간')
  })

  // 삭제는 공간 이름을 담은 경고 대화상자를 거쳐 DELETE 한다.
  test('삭제는 공간 이름을 보인 경고 뒤 DELETE 한다', async () => {
    let deletes = 0
    const { user } = await openSpaceMenu(team, [
      http.delete('/api/v1/drive/spaces/2', () => {
        deletes++
        return new HttpResponse(null, { status: 204 })
      }),
    ])
    await user.click(await screen.findByTestId('drive-space-delete-2'))
    expect(await screen.findByTestId('drive-space-delete-dialog')).toHaveTextContent('기획팀')
    await user.click(screen.getByTestId('drive-space-delete-confirm'))
    await waitFor(() => expect(deletes).toBe(1))
  })

  // WP-3466: 닫히는 동안에도 공간 이름이 남고, 닫히는 창의 삭제를 다시 눌러도 요청은 늘지 않는다.
  test.each([
    ['취소', 0],
    ['삭제', 1],
  ])('삭제 확인 창을 %s(으)로 닫는 동안 문구가 그대로고, 다시 눌러도 DELETE 는 %s번이다(WP-3466)', async (name, count) => {
    keepClosingDialogContent()
    let deletes = 0
    const { user } = await openSpaceMenu(team, [
      http.delete('/api/v1/drive/spaces/2', () => {
        deletes++
        return new HttpResponse(null, { status: 204 })
      }),
    ])
    await user.click(await screen.findByTestId('drive-space-delete-2'))
    const dialog = await screen.findByTestId('drive-space-delete-dialog')
    expect(dialog).toHaveTextContent('기획팀')
    const before = dialog.textContent
    fireEvent.click(within(dialog).getByRole('button', { name }))
    expect(dialog).toHaveAttribute('data-state', 'closed')
    expect(dialog.textContent).toBe(before)
    fireEvent.click(within(dialog).getByTestId('drive-space-delete-confirm'))
    await settle()
    expect(deletes).toBe(count)
  })

  // WP-3466: 삭제가 실패하면 토스트로 알리고, 보던 화면과 목록을 그대로 둔다.
  test('삭제가 실패하면 토스트로 알리고 자리를 옮기지 않는다(WP-3466)', async () => {
    const { user, location } = await openSpaceMenu(team, [
      http.delete('/api/v1/drive/spaces/2', () => new HttpResponse(null, { status: 500 })),
    ])
    const at = location()
    await confirmDelete(user)
    const message = await screen.findByText(/공간을 삭제하지 못했습니다/)
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    expect(within(screen.getByTestId('drive-space-list')).getByText('기획팀')).toBeInTheDocument()
    expect(location()).toBe(at)
  })

  /** DELETE 뒤의 목록 조회가 지운 공간을 빼는 핸들러. hold 를 주면 응답을 그때까지 붙들고, respond 로 응답(기본 204)을 바꾼다. */
  function deletingHandlers({ hold, respond = () => new HttpResponse(null, { status: 204 }) }: { hold?: Promise<unknown>; respond?: () => Response } = {}) {
    const state = { requested: false, responded: false }
    let deleted = false
    const handlers = [
      http.delete('/api/v1/drive/spaces/2', async () => {
        state.requested = true
        await hold
        deleted = true
        state.responded = true
        return respond()
      }),
      http.get('/api/v1/drive/spaces', () => HttpResponse.json(deleted ? [personalSpace] : [personalSpace, team])),
    ]
    return { state, handlers }
  }

  /** ⋯ 가 열린 상태에서 삭제를 확정한다. */
  async function confirmDelete(user: ScreenUser) {
    await user.click(await screen.findByTestId('drive-space-delete-2'))
    await user.click(await screen.findByTestId('drive-space-delete-confirm'))
  }

  /** 지운 공간이 목록에서 빠지고 뒤따르는 이동까지 끝날 때까지 기다린다 — 「이동 안 함」이 거짓 통과하지 않게. */
  async function waitForSpaceRemoved() {
    await waitFor(() => expect(screen.getByTestId('drive-space-list')).not.toHaveTextContent('기획팀'))
    await settle()
  }

  // WP-3485: 다른 곳을 보며 지웠으면 보던 폴더(쿼리까지)를 잃지 않는다. 번호 앞부분이 같은 공간(21)도 다른 공간이다.
  test.each(['/drive/spaces/1?folderId=7', '/drive/spaces/21', '/drive/recent'])(
    '보고 있지 않은 공간을 지우면 보던 화면에 그대로 있다(WP-3485) — %s',
    async (path) => {
      const { user, location } = await openSpaceMenu(team, deletingHandlers().handlers, path)
      await confirmDelete(user)
      await waitForSpaceRemoved()
      expect(location()).toBe(path)
    },
  )

  // WP-3485: 목록 재조회가 늦어도 없는 공간의 화면에 머물지 않는다.
  test('보고 있던 공간을 지우면 목록을 다시 받기 전에 드라이브 홈으로 간다(WP-3485)', async () => {
    const gate = createGate()
    const { state, handlers } = deletingHandlers()
    const { user, location } = await openSpaceMenu(
      team,
      [
        // 삭제 뒤의 목록 조회만 붙든다 — 그 앞의 조회는 다음 핸들러로 넘긴다.
        http.get('/api/v1/drive/spaces', async () => {
          if (state.responded) await gate.opened
        }),
        ...handlers,
      ],
      '/drive/spaces/2?folderId=7',
    )
    await confirmDelete(user)
    await waitFor(() => expect(location()).toBe('/drive'))
    expect(screen.getByTestId('drive-space-list')).toHaveTextContent('기획팀')
    await gate.release()
    await waitForSpaceRemoved()
    expect(location()).toBe('/drive')
  })

  // WP-3485: 누른 때가 아니라 삭제가 끝난 때 보는 화면으로 판정한다.
  test('삭제를 기다리는 동안 다른 공간으로 옮기면 옮긴 화면에 그대로 있다(WP-3485)', async () => {
    const gate = createGate()
    const { state, handlers } = deletingHandlers({ hold: gate.opened })
    const { user, location } = await openSpaceMenu(team, handlers, '/drive/spaces/2')
    await confirmDelete(user)
    await waitFor(() => expect(state.requested).toBe(true))
    await user.click(within(screen.getByTestId('drive-space-list')).getByRole('link', { name: '내 드라이브' }))
    expect(location()).toBe('/drive/spaces/1')
    await gate.release()
    await waitForSpaceRemoved()
    expect(location()).toBe('/drive/spaces/1')
  })

  // WP-3485: 사이드바가 사라진 뒤(다른 앱으로 이동) 끝난 삭제가 화면을 드라이브로 끌어오지 않는다.
  test('삭제를 기다리는 동안 드라이브를 떠나면 떠난 화면에 그대로 있다(WP-3485)', async () => {
    const gate = createGate()
    const { state, handlers } = deletingHandlers({ hold: gate.opened })
    const { user, unmount } = await openSpaceMenu(team, handlers, '/drive/spaces/2')
    await confirmDelete(user)
    await waitFor(() => expect(state.requested).toBe(true))
    unmount()
    window.history.pushState(null, '', '/mail')
    await gate.release()
    await waitFor(() => expect(state.responded).toBe(true))
    await settle()
    expect(window.location.pathname).toBe('/mail')
  })

  // WP-3485: 다른 소유자가 먼저 지운 공간 — 실패를 알리고 목록을 다시 받아 남아 있지 않게 한다.
  test('이미 없어진 공간의 삭제가 실패하면 알리고 목록에서 뺀다(WP-3485)', async () => {
    const { handlers } = deletingHandlers({ respond: () => HttpResponse.json({ message: '공간을 찾을 수 없습니다' }, { status: 404 }) })
    const { user, location } = await openSpaceMenu(team, handlers)
    await confirmDelete(user)
    const message = await screen.findByText('공간을 찾을 수 없습니다')
    expect(message.closest('[data-sonner-toaster]')).not.toBeNull()
    await waitForSpaceRemoved()
    expect(location()).toBe('/drive/spaces/1')
  })

  // WP-582: 소유자 — ⋯ → 멤버 창: 명단·마지막 소유자 잠금, 추가(POST 편집자)·역할 변경(PATCH)·제거(확인 뒤 DELETE)가 다시 조회돼 반영된다.
  test('소유자는 멤버를 추가·역할 변경·제거하고 목록에 반영된다', async () => {
    const owned: DriveSpace = { ...team, name: '제품기획팀' }
    let members: DriveMember[] = [
      { userId: 1, name: '테스트 사용자', role: 'OWNER' },
      { userId: 3, name: '박서준', role: 'EDITOR' },
    ]
    const calls: { method: string; body: unknown }[] = []
    const { user } = await openSpaceMenu(owned, [
      http.get('/api/v1/drive/spaces/2/members', () => HttpResponse.json(members)),
      http.post('/api/v1/drive/spaces/2/members', async ({ request }) => {
        calls.push({ method: 'POST', body: await request.json() })
        members = [...members, { userId: 2, name: '김민지', role: 'EDITOR' }]
        return new HttpResponse(null, { status: 201 })
      }),
      http.patch('/api/v1/drive/spaces/2/members/3', async ({ request }) => {
        const body = (await request.json()) as { role: DriveMember['role'] }
        calls.push({ method: 'PATCH', body })
        members = members.map((m) => (m.userId === 3 ? { ...m, role: body.role } : m))
        return new HttpResponse(null, { status: 204 })
      }),
      http.delete('/api/v1/drive/spaces/2/members/3', () => {
        calls.push({ method: 'DELETE', body: null })
        members = members.filter((m) => m.userId !== 3)
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/members', () =>
        HttpResponse.json({ content: [createMember({ userId: 2, username: 'minji', name: '김민지' })], page: 0, size: 20, totalElements: 1, totalPages: 1 }),
      ),
    ])
    await user.click(await screen.findByTestId('drive-space-members-2'))
    const dialog = await screen.findByTestId('drive-members-dialog')
    expect(await within(dialog).findByText('멤버 2명')).toBeInTheDocument()
    expect(screen.getByTestId('drive-member-role-select-1')).toBeDisabled()
    expect((screen.getByTestId('drive-member-role-select-3') as HTMLSelectElement).selectedOptions[0]).toHaveTextContent('편집자')

    await user.click(screen.getByTestId('drive-member-add-trigger'))
    // 사람·조직 선택 창(WP-1056) — 사람 후보 행을 고른다.
    await user.click(await screen.findByTestId('drive-member-picker-person-2'))
    expect(await screen.findByTestId('drive-member-row-2')).toHaveTextContent('김민지')
    await user.keyboard('{Escape}')

    await user.selectOptions(screen.getByTestId('drive-member-role-select-3'), 'VIEWER')
    await waitFor(() => expect((screen.getByTestId('drive-member-role-select-3') as HTMLSelectElement).selectedOptions[0]).toHaveTextContent('보기 전용'))

    await user.click(screen.getByTestId('drive-member-remove-3'))
    await user.click(await screen.findByTestId('drive-member-remove-confirm'))
    await waitFor(() => expect(screen.queryByTestId('drive-member-row-3')).not.toBeInTheDocument())
    expect(within(screen.getByTestId('drive-members-dialog')).getByText('멤버 2명')).toBeInTheDocument()
    expect(calls).toEqual([
      { method: 'POST', body: { userId: 2, role: 'EDITOR' } },
      { method: 'PATCH', body: { role: 'VIEWER' } },
      { method: 'DELETE', body: null },
    ])
  })

  // WP-656: 내 행과 공간을 만든 사람의 행은 소유자가 여럿이어도 잠기고, 그 밖의 멤버 행은 바꿀 수 있다.
  test('내 행·생성자 행은 소유자가 여럿이어도 잠긴다', async () => {
    const { user } = await openSpaceMenu({ ...team, ownerId: 4 }, [
      http.get('/api/v1/drive/spaces/2/members', () =>
        HttpResponse.json([
          { userId: 1, name: '테스트 사용자', role: 'OWNER' },
          { userId: 4, name: '정도윤', role: 'OWNER' },
          { userId: 3, name: '박서준', role: 'EDITOR' },
        ]),
      ),
      http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
    ])
    await user.click(await screen.findByTestId('drive-space-members-2'))
    expect(await screen.findByTestId('drive-member-role-select-3')).toBeEnabled()
    expect(screen.getByTestId('drive-member-role-select-1')).toBeDisabled()
    expect(screen.getByTestId('drive-member-remove-1')).toBeDisabled()
    expect(screen.getByTestId('drive-member-role-select-4')).toBeDisabled()
    expect(screen.getByTestId('drive-member-remove-4')).toBeDisabled()
  })

  // 소유자가 아닌 멤버 — ⋯ 에는 「멤버」만(이름 변경·삭제 없음), 멤버 창은 명단(역할 배지)만 있고 추가 버튼이 없다.
  test('소유자가 아니면 ⋯ 에 멤버만 있고 멤버 창은 명단만 보인다', async () => {
    const { user } = await openSpaceMenu({ ...team, role: 'EDITOR' }, [
      http.get('/api/v1/drive/spaces/2/members', () =>
        HttpResponse.json([{ userId: 9, name: '김소유', role: 'OWNER' }, { userId: 1, name: '테스트 사용자', role: 'EDITOR' }]),
      ),
    ])
    await screen.findByTestId('drive-space-members-2')
    expect(screen.queryByTestId('drive-space-rename-2')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-space-delete-2')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('drive-space-members-2'))
    expect(await screen.findByTestId('drive-member-role-9')).toHaveTextContent('소유자')
    expect(screen.queryByTestId('drive-member-add-trigger')).not.toBeInTheDocument()
  })
})

// WP-2767 리뷰 후속 — 「팀 공간 만들기」 단추는 박스가 이미 24px 라 터치 영역은 사방 5px(TIGHT)만 넓힌다.
// 10px(COARSE)면 머리 줄 아래 첫 공간 행 위쪽을 덮는다. ::after 기하는 jsdom 이 못 재므로 클래스로 지킨다.
describe('팀 공간 만들기 단추 터치 영역 (WP-2767)', () => {
  test('터치 영역은 TIGHT(사방 5px)이고 COARSE(10px)가 아니다', async () => {
    renderScreen(<DriveSidebar />, { path: '/drive', handlers: driveHandlers({ space: null }) })
    const btn = await screen.findByRole('button', { name: '팀 공간 만들기' })
    expect(btn.className).toContain('pointer-coarse:after:-inset-[5px]')
    expect(btn.className).not.toContain('pointer-coarse:after:-inset-2.5')
  })
})
