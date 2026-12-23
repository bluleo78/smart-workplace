// @vitest-environment jsdom
// 드라이브 「Microsoft 365」(WP-2992) — 사이드바 묶음의 연결 상태별 표시·이동·연결 요청을 renderScreen 으로 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { act } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { m365ViewerItem } from '@/api/m365Drive'
import { DriveSidebar } from '@/components/drive/DriveSidebar'
import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { appUrl } from '@/lib/appUrl'
import { closeSendToChat, sendToChatTarget } from '@/lib/sendToChat'
import { DriveM365FileLink } from '@/pages/drive/DriveM365FileLink'
import { DriveM365LibraryView } from '@/pages/drive/DriveM365LibraryView'
import { settleHistory } from '@/test/history'
import { renderScreen } from '@/test/renderScreen'
import type { M365AccountLibraries, M365LibrariesResponse, SharePointFolderResponse, SharePointItem } from '@/types/m365Drive'

const lib = (driveId: string, name: string) => ({ driveId, name, webUrl: `https://sp/${driveId}` })

const okAccount = (over: Partial<M365AccountLibraries> = {}): M365AccountLibraries => ({
  accountId: 7,
  email: 'a@corp.com',
  status: 'OK',
  teams: [{ id: 't1', name: '영업팀', libraries: [lib('b!t1', '문서')] }],
  sites: [{ id: 's1', name: '인사 사이트', webUrl: 'https://sp/s1', libraries: [lib('b!s1', '문서')] }],
  ...over,
})

/** 사이드바 기본 핸들러(quota·spaces·shared-with-me) + libraries 응답. */
function sidebarHandlers(libraries: M365LibrariesResponse | number): RequestHandler[] {
  return [
    http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 })),
    http.get('/api/v1/drive/spaces', () => HttpResponse.json([])),
    http.get('/api/v1/drive/shared-with-me', () => HttpResponse.json([])),
    http.get('/api/v1/drive/m365/libraries', () =>
      typeof libraries === 'number' ? HttpResponse.json({ message: 'x' }, { status: libraries }) : HttpResponse.json(libraries),
    ),
  ]
}

/** /start 요청을 기록하는 핸들러 — sharepoint 쿼리 값(없으면 null). */
function startRecorder() {
  const seen: (string | null)[] = []
  const handler = http.get('/api/v1/mail/oauth/m365/start', ({ request }) => {
    seen.push(new URL(request.url).searchParams.get('sharepoint'))
    return HttpResponse.json({ authorizeUrl: 'https://login.microsoftonline.com/auth' })
  })
  return { seen, handler }
}

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: { ...actual.toast, error: toastError } }
})

afterEach(() => {
  vi.restoreAllMocks()
  toastError.mockClear()
})

describe('사이드바 Microsoft 365 묶음', () => {
  test('연결 안 됨 — 안내와 「Microsoft 계정 연결」, 누르면 sharepoint 없이 /start', async () => {
    const popup = { location: { href: '' }, closed: false, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { seen, handler } = startRecorder()
    const { user } = renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: [...sidebarHandlers({ configured: true, connected: false, accounts: [] }), handler],
    })
    const box = await screen.findByTestId('drive-m365-connect')
    expect(box).toHaveTextContent('Microsoft 계정을 연결하면 SharePoint·Teams 문서를 볼 수 있습니다')
    await user.click(within(box).getByRole('button', { name: 'Microsoft 계정 연결' }))
    await waitFor(() => expect(seen).toEqual([null]))
  })

  test('서버에 Microsoft 앱 설정이 없으면(configured=false) 묶음 전체를 그리지 않는다', async () => {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: false, connected: false, accounts: [] }),
    })
    await waitFor(() => expect(screen.queryByTestId('drive-m365')).not.toBeInTheDocument())
    expect(screen.queryByTestId('drive-m365-header')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-divider')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Microsoft 계정 연결' })).not.toBeInTheDocument()
  })

  test('권한 없음 계정 — 안내 문구와 「권한 요청」, 누르면 ?sharepoint=true', async () => {
    const popup = { location: { href: '' }, closed: false, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { seen, handler } = startRecorder()
    const { user } = renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: [
        ...sidebarHandlers({ configured: true, connected: true, accounts: [okAccount({ status: 'CONSENT_REQUIRED', teams: [], sites: [] })] }),
        handler,
      ],
    })
    const list = await screen.findByTestId('drive-m365-libraries')
    expect(list).toHaveTextContent('SharePoint 권한이 아직 없습니다 — 관리자 동의 뒤 보입니다')
    await user.click(within(list).getByRole('button', { name: '권한 요청' }))
    await waitFor(() => expect(seen).toEqual(['true']))
  })

  test('계정 하나 OK — 팀 다음 사이트가 한 목록, 줄 설명·아이콘으로 종류를 가르고 링크는 ?account=', async () => {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [okAccount()] }),
    })
    const list = await screen.findByTestId('drive-m365-libraries')
    expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['영업팀', '인사 사이트'])
    // 종류별 소제목은 없다 — 종류는 줄 설명(title)과 아이콘이 알려 준다.
    expect(screen.queryByText('내가 속한 팀')).toBeNull()
    expect(screen.queryByText('팔로우한 사이트')).toBeNull()
    const team = screen.getByTestId('drive-m365-library-b!t1')
    expect(team).toHaveAttribute('href', '/drive/m365/drives/b!t1?account=7')
    expect(team).toHaveAccessibleDescription('내가 속한 팀')
    expect(team.querySelector('svg.lucide-hard-drive')).not.toBeNull()
    const site = screen.getByTestId('drive-m365-library-b!s1')
    expect(site).toHaveAccessibleDescription('팔로우한 사이트')
    expect(site.querySelector('svg.lucide-globe')).not.toBeNull()
    expect(screen.queryByTestId('drive-m365-account-7')).not.toBeInTheDocument()
  })

  test('라이브러리 없는 팀은 줄을 만들지 않고 사이트만 있으면 사이트 줄만', async () => {
    const account = okAccount({ teams: [{ id: 't0', name: '빈 팀', libraries: [] }] })
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [account] }),
    })
    const list = await screen.findByTestId('drive-m365-libraries')
    expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['인사 사이트'])
    expect(list.querySelector('svg.lucide-hard-drive')).toBeNull()
  })

  test('제목 「Microsoft 365」 단추로 접고 펼친다 — 클릭·Enter·Space, 상태는 저장', async () => {
    const { user } = renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [okAccount()] }),
    })
    const toggle = await screen.findByRole('button', { name: 'Microsoft 365' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('drive-m365-libraries')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('drive.m365.open')).toBe('0')
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('drive-m365-libraries')).toBeInTheDocument()
    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  test('접은 뒤 다시 띄워도 접힌 채다', async () => {
    const handlers = sidebarHandlers({ configured: true, connected: true, accounts: [okAccount()] })
    const first = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await first.user.click(await screen.findByRole('button', { name: 'Microsoft 365' }))
    first.unmount()
    renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    expect(await screen.findByRole('button', { name: 'Microsoft 365' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('drive-m365-libraries')).not.toBeInTheDocument()
  })

  test('머리 줄은 모바일 목록 규약(.justify-between > .uppercase)을 지키고 제목 글자는 대문자로 바꾸지 않는다', async () => {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [okAccount()] }),
    })
    const header = await screen.findByTestId('drive-m365-header')
    expect(header).toHaveClass('justify-between')
    expect(header.querySelector(':scope > .uppercase')).not.toBeNull()
    expect(within(header).getByText('Microsoft 365')).toHaveClass('normal-case')
  })

  test('미연결 상태에서도 제목으로 접고 펼친다', async () => {
    const { user } = renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: false, accounts: [] }),
    })
    await screen.findByTestId('drive-m365-connect')
    const toggle = screen.getByRole('button', { name: 'Microsoft 365' })
    await user.click(toggle)
    expect(screen.queryByTestId('drive-m365-connect')).not.toBeInTheDocument()
    await user.click(toggle)
    expect(screen.getByTestId('drive-m365-connect')).toBeInTheDocument()
  })

  test('내가 속한 팀의 사이트를 팔로우해도 같은 라이브러리는 팀 줄 하나만 — 사이트에만 있는 라이브러리는 남는다', async () => {
    const account = okAccount({
      sites: [{ id: 's1', name: '영업팀', webUrl: 'https://sp/s1', libraries: [lib('b!t1', '문서'), lib('b!only', '계약서')] }],
    })
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [account] }),
    })
    const links = within(await screen.findByTestId('drive-m365-libraries')).getAllByRole('link')
    // 남은 사이트 줄은 라이브러리 이름까지 보여 팀 줄과 이름이 겹치지 않는다.
    expect(links.map((a) => a.textContent)).toEqual(['영업팀', '영업팀 · 계약서'])
    expect(links[0]).toHaveAccessibleDescription('내가 속한 팀')
  })

  test('라이브러리 둘인 팀은 「영업팀 · 계약서」 처럼 한 줄씩', async () => {
    const account = okAccount({
      teams: [{ id: 't1', name: '영업팀', libraries: [lib('b!a', '문서'), lib('b!b', '계약서')] }],
      sites: [],
    })
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [account] }),
    })
    expect(await screen.findByTestId('drive-m365-library-b!a')).toHaveTextContent('영업팀 · 문서')
    expect(screen.getByTestId('drive-m365-library-b!b')).toHaveTextContent('영업팀 · 계약서')
    expect(screen.getAllByRole('link').filter((a) => a.title === '팔로우한 사이트')).toEqual([])
  })

  test('계정 둘 — 이메일 소제목으로 나눈다, ERROR 계정은 「불러오지 못했습니다」', async () => {
    const accounts = [okAccount(), okAccount({ accountId: 8, email: 'b@corp.com', status: 'ERROR', teams: [], sites: [] })]
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts }),
    })
    expect(await screen.findByTestId('drive-m365-account-7')).toHaveTextContent('a@corp.com')
    expect(screen.getByTestId('drive-m365-account-8')).toHaveTextContent('b@corp.com')
    // 이메일 소제목은 자기 계정 줄보다 앞에 온다.
    const subhead = screen.getByTestId('drive-m365-account-7')
    const row = screen.getByTestId('drive-m365-library-b!t1')
    expect(subhead.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(screen.getByTestId('drive-m365')).getByText('불러오지 못했습니다')).toBeInTheDocument()
  })

  test('OK 인데 비었으면 「표시할 라이브러리가 없습니다」', async () => {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [okAccount({ teams: [], sites: [] })] }),
    })
    expect(await screen.findByText('표시할 라이브러리가 없습니다')).toBeInTheDocument()
  })

  test('조회 실패(설정 여부를 모름) — 묶음 전체를 숨기고 공간 목록은 그대로', async () => {
    let libraryCalls = 0
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: [
        http.get('/api/v1/drive/m365/libraries', () => {
          libraryCalls++
          return HttpResponse.json({ message: 'x' }, { status: 500 })
        }),
        ...sidebarHandlers(500),
      ],
    })
    expect(await screen.findByTestId('drive-spaces-header')).toBeInTheDocument()
    // libraries 요청이 실제로 실패로 끝난 뒤에 부재를 본다.
    await waitFor(() => expect(libraryCalls).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 100))
    expect(screen.queryByTestId('drive-m365')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-error')).not.toBeInTheDocument()
  })

  test('로딩 중에는 머리도 그리지 않는다', async () => {
    let requested = false
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: [
        // 끝나지 않는 libraries 핸들러를 맨 앞에 둬 나머지 목록 순서와 무관하게 이긴다.
        http.get('/api/v1/drive/m365/libraries', async () => {
          requested = true
          await delay('infinite')
          return HttpResponse.json({})
        }),
        ...sidebarHandlers({ configured: true, connected: false, accounts: [] }),
      ],
    })
    expect(await screen.findByTestId('drive-spaces-header')).toBeInTheDocument()
    await waitFor(() => expect(requested).toBe(true))
    expect(screen.queryByTestId('drive-m365')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-header')).not.toBeInTheDocument()
  })

  test('줄을 누르면 라이브러리 주소로 간다', async () => {
    const { user, location } = renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [okAccount()] }),
    })
    await user.click(await screen.findByTestId('drive-m365-library-b!t1'))
    await waitFor(() => expect(location()).toBe('/drive/m365/drives/b!t1?account=7'))
  })
})


const spItem = (over: Partial<SharePointItem>): SharePointItem => ({
  id: 'I1',
  name: '문서.docx',
  folder: false,
  childCount: null,
  size: 2048,
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  lastModifiedBy: '김하나',
  lastModifiedAt: '2026-03-05T10:00:00Z',
  webUrl: 'https://sp/i1',
  ...over,
})

const FOLDER = spItem({ id: 'F1', name: '계약', folder: true, childCount: 3, size: null, mimeType: null })

function listing(over: Partial<SharePointFolderResponse> = {}): SharePointFolderResponse {
  return {
    driveId: 'b!t1',
    accountId: 7,
    folder: spItem({ id: 'root', name: '문서', folder: true, webUrl: 'https://sp/root' }),
    path: [],
    items: [FOLDER, spItem({})],
    truncated: false,
    ...over,
  }
}

/** children 응답 핸들러 — 요청 쿼리(itemId·accountId)를 기록한다. */
function childrenHandler(res: SharePointFolderResponse | { status: number; code?: string }) {
  const seen: { itemId: string | null; accountId: string | null }[] = []
  const handler = http.get('/api/v1/drive/m365/drives/:driveId/children', ({ request }) => {
    const q = new URL(request.url).searchParams
    seen.push({ itemId: q.get('itemId'), accountId: q.get('accountId') })
    if ('status' in res) return HttpResponse.json({ message: 'x', errors: { code: res.code } }, { status: res.status })
    // 폴더 진입 요청이면 그 폴더의 응답(경로 한 칸)을 준다.
    if (q.get('itemId') === 'F1') {
      return HttpResponse.json({ ...res, folder: FOLDER, path: [{ id: 'F1', name: '계약' }], items: [] })
    }
    return HttpResponse.json(res)
  })
  return { seen, handler }
}

function renderLibrary(path: string, handlers: RequestHandler[]) {
  return renderScreen(
    // 라이브러리 화면은 전역 업로드 큐를 쓴다(WP-3310) — 앱처럼 Provider 안에 둔다.
    <DriveUploadProvider>
      <Routes>
        <Route path="/drive/m365/drives/:driveId" element={<DriveM365LibraryView />} />
        <Route path="/drive/m365/drives/:driveId/items/:itemId" element={<DriveM365LibraryView />} />
      </Routes>
    </DriveUploadProvider>,
    {
      path,
      // 테스트가 준 핸들러가 먼저 맞도록 앞에 둔다(libraries 를 덮어쓸 수 있게).
      handlers: [
        ...handlers,
        http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: true, connected: true, accounts: [okAccount()] })),
      ],
    },
  )
}

describe('라이브러리 화면', () => {
  test('루트 — 제목은 라이브러리 이름, 칸 값, 배지', async () => {
    const { handler } = childrenHandler(listing())
    renderLibrary('/drive/m365/drives/b!t1?account=7', [handler])
    const folderRow = await screen.findByTestId('drive-m365-row-F1')
    expect(folderRow).toHaveTextContent('3개 항목')
    const fileRow = screen.getByTestId('drive-m365-row-I1')
    expect(fileRow).toHaveTextContent('김하나')
    expect(fileRow).toHaveTextContent('2026-03-05')
    expect(fileRow).toHaveTextContent('2.0 KB')
    expect(screen.getByTestId('drive-m365-meta-I1')).toHaveTextContent('김하나')
    expect(screen.getByTestId('drive-m365-badge').textContent).toBe('SharePoint')
    expect(screen.getByTestId('drive-m365-notice')).toHaveTextContent(
      '내 Microsoft 권한으로 볼 수 있는 파일만 보이고, 이름 변경·이동·삭제는 SharePoint 에서 합니다',
    )
    expect(screen.getByRole('heading', { level: 1, name: /영업팀 · 문서|문서/ })).toBeInTheDocument()
  })

  test('?account=7 이면 children 을 accountId=7 로, 없으면 accountId 없이 부른다', async () => {
    const a = childrenHandler(listing())
    const first = renderLibrary('/drive/m365/drives/b!t1?account=7', [a.handler])
    await screen.findByTestId('drive-m365-row-F1')
    expect(a.seen).toEqual([{ itemId: null, accountId: '7' }])
    first.unmount()
    const b = childrenHandler(listing())
    renderLibrary('/drive/m365/drives/b!t1', [b.handler])
    await screen.findByTestId('drive-m365-row-F1')
    expect(b.seen).toEqual([{ itemId: null, accountId: null }])
  })

  test('폴더를 누르면 /items/F1?account=7 로 가고 경로 줄이 라이브러리 › 폴더, 뒤로 가기는 루트로', async () => {
    const { handler } = childrenHandler(listing())
    const { user, location } = renderLibrary('/drive/m365/drives/b!t1?account=7', [handler])
    await user.click(await screen.findByRole('button', { name: '계약' }))
    await waitFor(() => expect(location()).toBe('/drive/m365/drives/b!t1/items/F1?account=7'))
    const crumb = await screen.findByTestId('drive-m365-breadcrumb')
    await waitFor(() => expect(within(crumb).getByTestId('drive-m365-crumb-F1')).toHaveTextContent('계약'))
    expect(within(crumb).getByTestId('drive-m365-crumb-root')).toHaveAttribute('href', '/drive/m365/drives/b!t1?account=7')
    window.history.back()
    await settleHistory()
    await waitFor(() => expect(location()).toBe('/drive/m365/drives/b!t1?account=7'))
  })

  test('하위 폴더 경로 첫 칸은 libraries 캐시의 라이브러리 이름', async () => {
    const { handler } = childrenHandler(listing())
    renderLibrary('/drive/m365/drives/b!t1/items/F1?account=7', [handler])
    const crumb = await screen.findByTestId('drive-m365-breadcrumb')
    await waitFor(() => expect(within(crumb).getByTestId('drive-m365-crumb-root')).toHaveTextContent('문서'))
    expect(within(crumb).getByTestId('drive-m365-crumb-F1')).toHaveTextContent('계약')
  })

  test('「SharePoint에서 열기」는 folder.webUrl 을 새 탭(noopener)으로', async () => {
    const { handler } = childrenHandler(listing())
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    const link = await screen.findByTestId('drive-m365-open-sharepoint')
    expect(link).toHaveAttribute('href', 'https://sp/root')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
  })

  test('안내 한 줄과 truncated 안내, 빈 폴더 안내', async () => {
    const full = childrenHandler(listing({ truncated: true }))
    const first = renderLibrary('/drive/m365/drives/b!t1', [full.handler])
    expect(await screen.findByTestId('drive-m365-notice')).toHaveTextContent(
      '내 Microsoft 권한으로 볼 수 있는 파일만 보이고, 이름 변경·이동·삭제는 SharePoint 에서 합니다',
    )
    expect(screen.getByTestId('drive-m365-truncated')).toHaveTextContent(
      '항목이 많아 1000개까지만 보입니다 — 나머지는 SharePoint 에서 보세요',
    )
    first.unmount()
    const empty = childrenHandler(listing({ items: [] }))
    renderLibrary('/drive/m365/drives/b!t1', [empty.handler])
    expect(await screen.findByTestId('drive-m365-empty')).toHaveTextContent('이 폴더는 비어 있습니다')
    expect(screen.queryByTestId('drive-m365-truncated')).not.toBeInTheDocument()
  })

  test.each([
    ['M365_NOT_CONNECTED', 409, 'Microsoft 계정 연결'],
    ['SHAREPOINT_CONSENT_REQUIRED', 409, '권한 요청'],
    ['SHAREPOINT_FORBIDDEN', 403, '볼 권한이 없습니다'],
    ['SHAREPOINT_NOT_FOUND', 404, '찾을 수 없습니다'],
  ])('오류 %s → 안내', async (code, status, text) => {
    const { handler } = childrenHandler({ status, code })
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    const target = code === 'M365_NOT_CONNECTED' || code === 'SHAREPOINT_CONSENT_REQUIRED' ? 'button' : 'heading'
    expect(await screen.findByRole(target, { name: text })).toBeInTheDocument()
  })

  test('앱 설정이 없으면(configured=false) 연결·권한 요청 단추 없이 문구만 보인다', async () => {
    const { handler } = childrenHandler({ status: 409, code: 'M365_NOT_CONNECTED' })
    renderLibrary('/drive/m365/drives/b!t1', [
      http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
      handler,
    ])
    const box = await screen.findByTestId('drive-m365-notice-not-connected')
    expect(box).toHaveTextContent('Microsoft 계정 연결')
    expect(within(box).queryByRole('button')).toBeNull()
  })

  test('그 밖 오류는 다시 시도 가능한 LoadErrorState', async () => {
    const { handler } = childrenHandler({ status: 500 })
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    const box = await screen.findByTestId('drive-m365-error')
    expect(within(box).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  })

  test('쓰기는 「업로드」뿐 — 새 폴더·이름 변경·이동·삭제 단추는 없고, 업로드는 목록을 받은 뒤에 보인다', async () => {
    const { handler } = childrenHandler(listing())
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    expect(screen.queryByRole('button', { name: '업로드' })).toBeNull()
    await screen.findByTestId('drive-m365-row-F1')
    expect(screen.getByRole('button', { name: '업로드' })).toBeEnabled()
    for (const name of [/새 폴더/, /이름 (변경|바꾸기)/, /이동/, /삭제/]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })
})

/** 세 라우트(라이브러리·폴더·파일 링크)를 모두 둔 화면 — 파일 링크 이동 뒤 라이브러리 화면이 그려진다. */
function renderAll(path: string, handlers: RequestHandler[]) {
  return renderScreen(
    <DriveUploadProvider>
      <Routes>
        <Route path="/drive/m365/drives/:driveId" element={<DriveM365LibraryView />} />
        <Route path="/drive/m365/drives/:driveId/items/:itemId" element={<DriveM365LibraryView />} />
        <Route path="/drive/m365/drives/:driveId/files/:itemId" element={<DriveM365FileLink />} />
      </Routes>
    </DriveUploadProvider>,
    {
      path,
      handlers: [
        http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: true, connected: true, accounts: [okAccount()] })),
        ...handlers,
      ],
    },
  )
}

const FILE = spItem({ id: 'X1', name: '보고서.docx' })
const PNG = spItem({ id: 'P1', name: '사진.png', mimeType: 'image/png' })

/** content 요청의 쿼리(search)를 기록하며 간단한 본문을 돌려준다. */
function contentRecorder() {
  const seen: string[] = []
  const handler = http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId/content', ({ request }) => {
    seen.push(new URL(request.url).search)
    return new HttpResponse('x', { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="r.docx"' } })
  })
  return { seen, handler }
}

describe('보기 창·행 메뉴', () => {
  const root = () => childrenHandler(listing({ items: [FOLDER, FILE] })).handler

  test('파일 이름을 누르면 ?preview=X1 로 보기 창이 열리고, 원본을 /content?accountId=7 로 받는다', async () => {
    const rec = contentRecorder()
    const { user, location } = renderAll('/drive/m365/drives/b!t1?account=7', [
      childrenHandler(listing({ items: [FOLDER, FILE, PNG] })).handler,
      rec.handler,
    ])
    await user.click(await screen.findByRole('button', { name: '사진.png' }))
    await waitFor(() => expect(location()).toContain('preview=P1'))
    expect(await screen.findByRole('dialog')).toHaveTextContent('사진.png')
    // 이미지는 변환 없이 원본을 받는다 — format=pdf 가 붙지 않는다.
    await waitFor(() => expect(rec.seen).toContain('?accountId=7'))
    expect(rec.seen.some((q) => q.includes('format'))).toBe(false)
  })

  test('docx 는 m365ViewerItem.previewPath(+?start=true) 로 content?accountId=7&format=pdf 를 받는다', async () => {
    const rec = contentRecorder()
    renderAll('/drive/m365/drives/b!t1?account=7&preview=X1', [root(), rec.handler])
    await waitFor(() => expect(rec.seen).toContain('?accountId=7&format=pdf'))
    const item = m365ViewerItem('b!t1', 7, FILE)
    expect(item.previewPath).toBe('/drive/m365/drives/b!t1/items/X1/content?accountId=7&format=pdf')
    // 실제 previewPath 에 뷰어가 덧붙이는 꼬리를 m365 출처가 떼는지 — 꼬리가 남은 요청은 없어야 한다.
    expect(rec.seen.some((s) => s.includes('start'))).toBe(false)
  })

  test('행 「링크 복사」는 계정 없는 파일 링크를 복사한다', async () => {
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7', [root()])
    await user.click(await screen.findByTestId('drive-m365-menu-X1'))
    await user.click(await screen.findByTestId('drive-m365-action-copy-link'))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(appUrl('/drive/m365/drives/b!t1/files/X1')))
  })

  test('행 「채팅·이슈로 보내기」 대상은 그 파일 링크·이름', async () => {
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7', [root()])
    await user.click(await screen.findByTestId('drive-m365-menu-X1'))
    await user.click(await screen.findByTestId('drive-m365-action-send-to-chat'))
    await waitFor(() => expect(sendToChatTarget()).toMatchObject({ kind: 'file', title: '보고서.docx' }))
    expect(sendToChatTarget()?.url.endsWith('/files/X1')).toBe(true)
    act(() => closeSendToChat())
  })

  test('폴더 행 「링크 복사」는 계정 없는 폴더 주소', async () => {
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7', [root()])
    await user.click(await screen.findByTestId('drive-m365-menu-F1'))
    await user.click(await screen.findByTestId('drive-m365-action-copy-link'))
    await waitFor(async () => {
      const t = await navigator.clipboard.readText()
      expect(t.endsWith('/items/F1')).toBe(true)
      expect(t).not.toContain('account')
    })
  })

  test('「SharePoint에서 열기」는 item.webUrl 을 새 탭으로', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7', [root()])
    await user.click(await screen.findByTestId('drive-m365-menu-X1'))
    await user.click(await screen.findByTestId('drive-m365-action-open-sharepoint'))
    expect(open).toHaveBeenCalledWith('https://sp/i1', '_blank', 'noopener')
  })

  test('「다운로드」는 download=true 로 받는다(파일만, 폴더 메뉴에는 없음)', async () => {
    const rec = contentRecorder()
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7', [root(), rec.handler])
    await user.click(await screen.findByTestId('drive-m365-menu-F1'))
    expect(await screen.findByRole('menuitem', { name: '링크 복사' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: '다운로드' })).toBeNull()
    await user.keyboard('{Escape}')
    await user.click(screen.getByTestId('drive-m365-menu-X1'))
    await user.click(await screen.findByTestId('drive-m365-action-download'))
    await waitFor(() => expect(rec.seen).toContain('?accountId=7&download=true'))
  })

  test('「다운로드」가 403 으로 실패하면 뷰어와 같은 토스트를 한 번 보인다', async () => {
    const denied = http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId/content', () =>
      HttpResponse.json({ message: 'x' }, { status: 403 }),
    )
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7', [root(), denied])
    await user.click(await screen.findByTestId('drive-m365-menu-X1'))
    await user.click(await screen.findByTestId('drive-m365-action-download'))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('파일을 내려받지 못했습니다'))
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})

describe('파일 링크', () => {
  /** 항목 조회 핸들러 — path 는 항목 자신을 포함한다. */
  function itemHandler(path: { id: string; name: string }[] | { status: number; code: string }) {
    return http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId', ({ params }) => {
      if (!Array.isArray(path)) return HttpResponse.json({ message: 'x', errors: { code: path.code } }, { status: path.status })
      return HttpResponse.json({ driveId: 'b!t1', accountId: 7, item: { ...FILE, id: String(params.itemId), name: path[path.length - 1]?.name ?? FILE.name }, path })
    })
  }
  const childrenAny = http.get('/api/v1/drive/m365/drives/:driveId/children', () =>
    HttpResponse.json(listing({ items: [FILE] })),
  )

  test('하위 폴더 파일이면 부모 폴더 + ?preview 로 replace 이동', async () => {
    const before = window.history.length
    const { location } = renderAll('/drive/m365/drives/b!t1/files/X1', [
      itemHandler([{ id: 'A', name: '폴더A' }, { id: 'X1', name: '보고서.docx' }]),
      childrenAny,
      contentRecorder().handler,
    ])
    await waitFor(() => expect(location()).toBe('/drive/m365/drives/b!t1/items/A?preview=X1'))
    expect(window.history.length).toBe(before)
  })

  test('루트 파일이면 루트 + ?preview', async () => {
    const { location } = renderAll('/drive/m365/drives/b!t1/files/X1', [
      itemHandler([{ id: 'X1', name: '보고서.docx' }]),
      childrenAny,
      contentRecorder().handler,
    ])
    await waitFor(() => expect(location()).toBe('/drive/m365/drives/b!t1?preview=X1'))
  })

  test('잘린 목록(truncated)에 없는 파일은 항목 조회로 받아 보기 창을 연다', async () => {
    renderAll('/drive/m365/drives/b!t1?account=7&preview=LATE', [
      childrenHandler(listing({ items: [FOLDER, FILE], truncated: true })).handler,
      itemHandler([{ id: 'LATE', name: '뒤쪽.docx' }]),
      contentRecorder().handler,
    ])
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    // 뷰어에 항목 조회로 받은 파일 이름이 보이고, 「찾을 수 없습니다」 안내는 없다.
    expect(await screen.findByRole('dialog')).toHaveTextContent('뒤쪽.docx')
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
  })

  test('받은 항목이 다른 폴더 파일이면 없는 파일로 본다', async () => {
    renderAll('/drive/m365/drives/b!t1?account=7&preview=LATE', [
      childrenHandler(listing({ items: [FOLDER, FILE], truncated: true })).handler,
      // 부모가 A 인 파일 — 지금은 루트라 이 폴더 파일이 아니다.
      itemHandler([{ id: 'A', name: '폴더A' }, { id: 'LATE', name: '뒤쪽.docx' }]),
    ])
    expect(await screen.findByTestId('preview-not-found')).toBeInTheDocument()
    expect(screen.queryByText('뒤쪽.docx')).not.toBeInTheDocument()
  })

  test('받은 항목은 이전 → 다음으로 돌아와도 묶음에 남는다(목록 끝)', async () => {
    const { user, location } = renderAll('/drive/m365/drives/b!t1?account=7&preview=LATE', [
      childrenHandler(listing({ items: [FOLDER, FILE], truncated: true })).handler,
      itemHandler([{ id: 'LATE', name: '뒤쪽.docx' }]),
      contentRecorder().handler,
    ])
    expect(await screen.findByText('뒤쪽.docx')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /이전/ }))
    await waitFor(() => expect(location()).toContain('preview=X1'))
    await user.click(await screen.findByRole('button', { name: /다음/ }))
    await waitFor(() => expect(location()).toContain('preview=LATE'))
    // 보기 창이 목록 끝(2 / 2)의 받은 파일로 돌아왔다.
    expect(await screen.findByRole('dialog')).toHaveTextContent('뒤쪽.docx, 2개 중 2번째')
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
  })

  test('항목 조회가 500 으로 실패하면 「찾을 수 없습니다」 대신 실패 안내', async () => {
    renderAll('/drive/m365/drives/b!t1?account=7&preview=LATE', [
      childrenHandler(listing({ items: [FOLDER, FILE], truncated: true })).handler,
      itemHandler({ status: 500, code: 'OTHER' }),
    ])
    expect(await screen.findByTestId('drive-m365-error')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
  })

  test('잘리지 않은 목록에 없는 id 는 항목 조회 없이 그대로 찾을 수 없음', async () => {
    let itemCalls = 0
    renderAll('/drive/m365/drives/b!t1?account=7&preview=NOPE', [
      childrenHandler(listing({ items: [FOLDER, FILE], truncated: false })).handler,
      http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId', () => {
        itemCalls++
        return HttpResponse.json({})
      }),
    ])
    expect(await screen.findByTestId('preview-not-found')).toBeInTheDocument()
    expect(itemCalls).toBe(0)
  })

  test('SHAREPOINT_FORBIDDEN 이면 「볼 권한이 없습니다」', async () => {
    renderAll('/drive/m365/drives/b!t1/files/X1', [itemHandler({ status: 403, code: 'SHAREPOINT_FORBIDDEN' })])
    expect(await screen.findByRole('heading', { name: '볼 권한이 없습니다' })).toBeInTheDocument()
  })
})
