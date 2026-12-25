// @vitest-environment jsdom
// 드라이브 「Microsoft 365」(WP-2992) — 사이드바 묶음의 연결 상태별 표시·이동·연결 요청을 renderScreen 으로 본다.
import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { act } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { m365ViewerItem } from '@/api/m365Drive'
import { DriveSidebar } from '@/components/drive/DriveSidebar'
import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { m365DriveKeys } from '@/hooks/queries/m365DriveKeys'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { appUrl } from '@/lib/appUrl'
import { formatDateOnly } from '@/lib/formatters'
import { closeSendToChat, sendToChatTarget } from '@/lib/sendToChat'
import { DriveM365FileLink } from '@/pages/drive/DriveM365FileLink'
import { DriveM365LibraryView } from '@/pages/drive/DriveM365LibraryView'
import { settleHistory } from '@/test/history'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { controlOnline, pausedStatuses } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { M365AccountLibraries, M365LibrariesResponse, SharePointFolderResponse, SharePointItem } from '@/types/m365Drive'

const lib = (driveId: string, name: string) => ({ driveId, name, webUrl: `https://sp/${driveId}` })

const okAccount = (over: Partial<M365AccountLibraries> = {}): M365AccountLibraries => ({
  accountId: 7,
  email: 'a@corp.com',
  status: 'OK',
  oneDrive: null,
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

const ONE_DRIVE = { driveId: 'b!od', name: 'OneDrive', webUrl: 'https://sp-my/od' }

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
    expect(box).toHaveTextContent('Microsoft 계정을 연결하면 OneDrive·SharePoint·Teams 문서를 볼 수 있습니다')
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
    expect(window.localStorage.getItem('drive.m365.unconfigured')).toBe('1')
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

  /** 사이드바를 띄우고 라이브러리 목록의 링크 줄을 돌려준다. */
  async function libraryLinks(accounts: M365AccountLibraries[]) {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts }),
    })
    return within(await screen.findByTestId('drive-m365-libraries')).queryAllByRole('link')
  }

  test('OneDrive 가 있으면 맨 위에 「내 OneDrive」 줄(구름 아이콘, ?account=)', async () => {
    const links = await libraryLinks([okAccount({ oneDrive: ONE_DRIVE })])
    expect(links.map((a) => a.textContent)).toEqual(['내 OneDrive', '영업팀', '인사 사이트'])
    expect(links[0]).toHaveAttribute('href', '/drive/m365/drives/b!od?account=7')
    expect(links[0]).toHaveAttribute('data-testid', 'drive-m365-library-b!od')
    expect(links[0].querySelector('svg.lucide-cloud')).not.toBeNull()
  })

  test('oneDrive 가 null 이면 「내 OneDrive」 줄이 없다', async () => {
    const links = await libraryLinks([okAccount({ oneDrive: null })])
    expect(links.map((a) => a.textContent)).toEqual(['영업팀', '인사 사이트'])
    expect(screen.queryByText('내 OneDrive')).not.toBeInTheDocument()
  })

  test('팀·사이트 없이 OneDrive 만 있으면 줄 하나, 빈 안내는 없다', async () => {
    const links = await libraryLinks([okAccount({ oneDrive: ONE_DRIVE, teams: [], sites: [] })])
    expect(links.map((a) => a.textContent)).toEqual(['내 OneDrive'])
    expect(screen.queryByText('표시할 라이브러리가 없습니다')).not.toBeInTheDocument()
  })

  test('사이트 라이브러리에 내 OneDrive 가 있어도 줄은 「내 OneDrive」 하나', async () => {
    const sites = [{ id: 's1', name: '내 사이트', webUrl: 'https://sp/s1', libraries: [lib('b!od', 'OneDrive')] }]
    const links = await libraryLinks([okAccount({ oneDrive: ONE_DRIVE, teams: [], sites })])
    expect(links.map((a) => a.textContent)).toEqual(['내 OneDrive'])
    expect(screen.getAllByTestId('drive-m365-library-b!od')).toHaveLength(1)
  })

  test('계정 둘 — 각 이메일 소제목 아래 「내 OneDrive」 하나씩, account 는 각자 것', async () => {
    const second = okAccount({
      accountId: 8,
      email: 'b@corp.com',
      oneDrive: { ...ONE_DRIVE, driveId: 'b!od8' },
      teams: [],
      sites: [],
    })
    const links = await libraryLinks([okAccount({ oneDrive: ONE_DRIVE, teams: [], sites: [] }), second])
    expect(links.map((a) => a.textContent)).toEqual(['내 OneDrive', '내 OneDrive'])
    expect(links[0]).toHaveAttribute('href', '/drive/m365/drives/b!od?account=7')
    expect(links[1]).toHaveAttribute('href', '/drive/m365/drives/b!od8?account=8')
    // 문서 순서: 첫 계정 소제목 → 첫 줄 → 둘째 계정 소제목 → 둘째 줄.
    const order = [
      screen.getByTestId('drive-m365-account-7'),
      links[0],
      screen.getByTestId('drive-m365-account-8'),
      links[1],
    ]
    for (let i = 0; i < order.length - 1; i++) {
      expect(order[i].compareDocumentPosition(order[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  /** 같은 팀 라이브러리 b!t1 을 가진 계정 둘(7·8). */
  const twinAccounts = () => [okAccount({ sites: [] }), okAccount({ accountId: 8, email: 'b@corp.com', sites: [] })]
  const twinHref = (accountId: number) => `/drive/m365/drives/b!t1?account=${accountId}`

  /** 사이드바를 path 에서 띄우고, 선택 표시를 읽는 도구를 돌려준다. */
  async function renderTwins(path: string, accounts = twinAccounts()) {
    const screenUtils = renderScreen(<DriveSidebar />, {
      path,
      handlers: sidebarHandlers({ configured: true, connected: true, accounts }),
    })
    const list = await screen.findByTestId('drive-m365-libraries')
    const links = () => within(list).getAllByRole('link')
    const hrefs = (els: HTMLElement[]) => els.map((a) => a.getAttribute('href'))
    return {
      ...screenUtils,
      links,
      current: () => hrefs(links().filter((a) => a.getAttribute('aria-current') === 'page')),
      barred: () => hrefs(links().filter((a) => a.classList.contains('selection-bar'))),
    }
  }

  test.each([
    ['?account=8 이면 계정 8 의 줄만', '/drive/m365/drives/b!t1?account=8', [8]],
    ['하위 폴더에서도 유지', '/drive/m365/drives/b!t1/items/F1?account=8', [8]],
    ['account 가 없으면 첫 계정의 줄', '/drive/m365/drives/b!t1', [7]],
    ['숫자가 아닌 account 는 없는 것과 같다', '/drive/m365/drives/b!t1?account=abc', [7]],
    ['목록에 없는 계정이면 선택 없음', '/drive/m365/drives/b!t1?account=99', []],
    ['라이브러리 화면이 아니면 선택 없음', '/drive/spaces/1', []],
  ])('같은 라이브러리를 보는 계정 둘 — %s', async (_name, path, selected) => {
    const { current, barred } = await renderTwins(path)
    expect(current()).toEqual(selected.map(twinHref))
    expect(barred()).toEqual(selected.map(twinHref))
  })

  test('다른 계정의 같은 라이브러리 줄을 누르면 선택이 그 줄로 옮겨 간다', async () => {
    const { user, links, current } = await renderTwins(twinHref(7))
    expect(current()).toEqual([twinHref(7)])
    await user.click(links()[1])
    await waitFor(() => expect(current()).toEqual([twinHref(8)]))
  })

  test('둘째 계정에만 있는 내 OneDrive 를 account 없이 열면 그 줄이 선택된다', async () => {
    const [first, second] = twinAccounts()
    const accounts = [{ ...first, oneDrive: null }, { ...second, oneDrive: lib('b!od8', 'OneDrive') }]
    const { current } = await renderTwins('/drive/m365/drives/b!od8', accounts)
    expect(current()).toEqual(['/drive/m365/drives/b!od8?account=8'])
  })

  test('한 계정의 팀과 사이트에 같은 라이브러리가 있으면 선택된 줄은 하나', async () => {
    const sites = [{ id: 's1', name: '영업팀', webUrl: 'https://sp/s1', libraries: [lib('b!t1', '문서')] }]
    const { current } = await renderTwins(twinHref(7), [okAccount({ sites })])
    expect(current()).toEqual([twinHref(7)])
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
    await screen.findByTestId('drive-m365-libraries')
    const toggle = screen.getByRole('button', { name: 'Microsoft 365' })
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
    await screen.findByTestId('drive-m365-libraries')
    await first.user.click(screen.getByRole('button', { name: 'Microsoft 365' }))
    first.unmount()
    const second = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    // 제목은 로딩 중에도 보이므로 조회가 끝난 뒤에 본다.
    await waitFor(() => expect(second.queryClient.getQueryState(m365DriveKeys.libraries())?.status).toBe('success'))
    expect(screen.getByRole('button', { name: 'Microsoft 365' })).toHaveAttribute('aria-expanded', 'false')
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
    // 읽은 것이 없는 계정의 안내 — 계정마다 따로 붙는다.
    expect(screen.getByTestId('drive-m365-account-error-8')).toHaveTextContent('불러오지 못했습니다')
  })

  test('ERROR 계정도 읽은 내 OneDrive 는 보이고 그 아래에 「일부 목록을 불러오지 못했습니다」', async () => {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({
        configured: true,
        connected: true,
        accounts: [okAccount({ status: 'ERROR', oneDrive: ONE_DRIVE, teams: [], sites: [] })],
      }),
    })
    const row = await screen.findByTestId('drive-m365-library-b!od')
    expect(row).toHaveTextContent('내 OneDrive')
    const error = screen.getByText('일부 목록을 불러오지 못했습니다')
    expect(row.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  /** ERROR 계정 하나로 사이드바를 띄우고, 안내가 보인 뒤의 링크 줄과 안내를 돌려준다. */
  async function errorAccountRows(over: Partial<M365AccountLibraries>) {
    const links = await libraryLinks([okAccount({ status: 'ERROR', oneDrive: ONE_DRIVE, ...over })])
    return { links, error: screen.getByTestId('drive-m365-account-error-7') }
  }

  test('사이트 목록만 실패하면 팀 줄이 남고 그 아래에 「일부 목록을 불러오지 못했습니다」', async () => {
    const { links, error } = await errorAccountRows({ sites: [] })
    expect(links.map((a) => a.textContent)).toEqual(['내 OneDrive', '영업팀'])
    expect(links[1]).toHaveAttribute('href', '/drive/m365/drives/b!t1?account=7')
    expect(error).toHaveTextContent('일부 목록을 불러오지 못했습니다')
    expect(links[1].compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('팀 목록만 실패하면 사이트 줄이 남고 그 아래에 「일부 목록을 불러오지 못했습니다」', async () => {
    const { links, error } = await errorAccountRows({ teams: [] })
    expect(links.map((a) => a.textContent)).toEqual(['내 OneDrive', '인사 사이트'])
    expect(error).toHaveTextContent('일부 목록을 불러오지 못했습니다')
    expect(links[1].compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('ERROR 인데 읽은 것이 없으면 「불러오지 못했습니다」만 보인다', async () => {
    const { links, error } = await errorAccountRows({ oneDrive: null, teams: [], sites: [] })
    expect(error).toHaveTextContent('불러오지 못했습니다')
    expect(error).not.toHaveTextContent('일부')
    expect(screen.queryByText('표시할 라이브러리가 없습니다')).not.toBeInTheDocument()
    expect(links).toHaveLength(0)
  })

  test('OK 인데 비었으면 「표시할 라이브러리가 없습니다」', async () => {
    renderScreen(<DriveSidebar />, {
      path: '/drive/spaces/1',
      handlers: sidebarHandlers({ configured: true, connected: true, accounts: [okAccount({ teams: [], sites: [] })] }),
    })
    expect(await screen.findByText('표시할 라이브러리가 없습니다')).toBeInTheDocument()
  })

  /**
   * libraries 응답을 손으로 푸는 핸들러 — reply(n) 이 n 번째 요청의 응답(promise 를 돌려주면 풀 때까지 막힌다).
   * 사이드바 나머지 핸들러보다 앞에 둔다.
   */
  function librariesHandlers(reply: (call: number) => Response | Promise<Response>) {
    const calls = { count: 0 }
    const handlers = [
      http.get('/api/v1/drive/m365/libraries', () => reply(++calls.count)),
      ...sidebarHandlers(500),
    ]
    return { calls, handlers }
  }

  /** jsdom 은 레이아웃이 없어 getClientRects 가 비어 모두 「보이지 않음」이다 — LoadErrorState 의 초점 이동을 보려면 흉내 낸다. */
  const mockVisible = () =>
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList)

  const fail = () => HttpResponse.json({ message: 'x' }, { status: 500 })
  const succeed = () => HttpResponse.json({ configured: true, connected: true, accounts: [okAccount()] })
  /** 끝나지 않는 응답 — 로딩 상태를 붙잡아 둔다. */
  const never = () => new Promise<Response>(() => {})

  /** 문이 풀릴 때까지 막혀 있는 성공 응답. */
  const succeedAfter = async (held: Promise<void>) => {
    await held
    return succeed()
  }

  /** libraries 조회가 실패로 끝날 때까지 기다린다 — 「없음」 단언이 로딩 중에 거짓 통과하지 않게. */
  const waitForQueryError = (queryClient: QueryClient) =>
    waitFor(() => expect(queryClient.getQueryState(m365DriveKeys.libraries())?.status).toBe('error'))

  test('로딩 중에도 제목과 로딩 표시가 바로 보이고, 응답이 오면 그 자리가 목록으로 바뀐다', async () => {
    const response = gate()
    const { handlers } = librariesHandlers(() => succeedAfter(response.promise))
    renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    expect(await screen.findByTestId('drive-m365-header')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Microsoft 365 목록을 불러오는 중' })).toBe(
      screen.getByTestId('drive-m365-loading'),
    )
    act(() => response.release())
    expect(await screen.findByTestId('drive-m365-libraries')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-loading')).not.toBeInTheDocument()
  })

  test('접어 둔 상태면 로딩 중에도 접힌 채다', async () => {
    window.localStorage.setItem('drive.m365.open', '0')
    const { calls, handlers } = librariesHandlers(never)
    renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await waitFor(() => expect(calls.count).toBe(1))
    expect(screen.getByRole('button', { name: 'Microsoft 365' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('drive-m365-loading')).not.toBeInTheDocument()
  })

  test('조회 실패 — 제목은 남고 안내와 다시 시도가 보이며, 누르면 목록이 나온다', async () => {
    mockVisible()
    const response = gate()
    const { calls, handlers } = librariesHandlers((n) => (n === 1 ? fail() : succeedAfter(response.promise)))
    const { user } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    expect(await screen.findByTestId('drive-m365-group-error')).toHaveTextContent('Microsoft 365 목록을 불러오지 못했습니다')
    expect(screen.getByTestId('drive-m365-header')).toBeInTheDocument()
    // 다시 부르는 동안에도 안내·초점이 남는다 — 로딩 표시로 바뀌며 단추가 사라지지 않는다.
    await clickRetryAndExpectErrorKept(user, 'drive-m365-group-error', () => calls.count)
    expect(screen.queryByTestId('drive-m365-loading')).not.toBeInTheDocument()
    act(() => response.release())
    const list = await screen.findByTestId('drive-m365-libraries')
    await waitFor(() => expect(within(list).getAllByRole('link')[0]).toHaveFocus())
  })

  test('한쪽만 실패한 계정의 「다시 시도」를 누르면 목록을 다시 받아 안내가 사라지고, 초점은 목록에 남는다', async () => {
    mockVisible()
    const response = gate()
    const partial = () =>
      HttpResponse.json({ configured: true, connected: true, accounts: [okAccount({ status: 'ERROR', sites: [] })] })
    const { calls, handlers } = librariesHandlers((n) => (n === 1 ? partial() : succeedAfter(response.promise)))
    const { user } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await screen.findByTestId('drive-m365-account-error-7')
    // 다시 받는 동안 읽은 줄과 안내가 그대로 남는다.
    await clickRetryAndExpectErrorKept(user, 'drive-m365-account-error-7', () => calls.count)
    expect(screen.getByTestId('drive-m365-library-b!t1')).toBeInTheDocument()
    act(() => response.release())
    expect(await screen.findByTestId('drive-m365-library-b!s1')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-account-error-7')).not.toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByTestId('drive-m365-libraries')).getAllByRole('link')[0]).toHaveFocus())
  })

  test.each([
    ['빈 목록으로 끝나면', [okAccount({ teams: [], sites: [] })]],
    ['그 계정이 사라졌으면', [okAccount({ accountId: 8, email: 'b@corp.com' })]],
  ])('계정 안내의 「다시 시도」가 %s 초점을 묶음 제목 단추로 옮긴다', async (_, accounts) => {
    mockVisible()
    const response = gate()
    const { calls, handlers } = librariesHandlers(async (n) => {
      if (n > 1) await response.promise
      return HttpResponse.json({
        configured: true,
        connected: true,
        accounts: n === 1 ? [okAccount({ status: 'ERROR', teams: [], sites: [] })] : accounts,
      })
    })
    const { user } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await screen.findByTestId('drive-m365-account-error-7')
    await clickRetryAndExpectErrorKept(user, 'drive-m365-account-error-7', () => calls.count)
    act(() => response.release())
    await waitFor(() => expect(screen.queryByTestId('drive-m365-account-error-7')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('drive-m365-toggle')).toHaveFocus())
  })

  test('다시 시도가 앱 미설정으로 끝나 묶음이 통째로 사라지면 초점을 「팀 공간 만들기」 단추로 옮긴다', async () => {
    const response = gate()
    const { calls, handlers } = librariesHandlers(async (n) => {
      if (n === 1) return fail()
      await response.promise
      return HttpResponse.json({ configured: false, connected: false, accounts: [] })
    })
    const { user } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    const retry = await screen.findByTestId('drive-m365-group-error-retry')
    act(() => retry.focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.count).toBe(2))
    expect(retry).toHaveFocus()
    act(() => response.release())
    await waitFor(() => expect(screen.queryByTestId('drive-m365')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: '팀 공간 만들기' })).toHaveFocus())
  })

  test('접어 둔 상태에서 실패하면 안내도 접힌 채다', async () => {
    window.localStorage.setItem('drive.m365.open', '0')
    const { handlers } = librariesHandlers(fail)
    const { queryClient } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await waitForQueryError(queryClient)
    expect(screen.getByTestId('drive-m365-header')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-group-error')).not.toBeInTheDocument()
  })

  test('목록이 있는데 재조회가 실패하면 목록을 그대로 둔다', async () => {
    const { handlers } = librariesHandlers((n) => (n === 1 ? succeed() : fail()))
    const { queryClient } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await screen.findByTestId('drive-m365-libraries')
    await act(() => queryClient.invalidateQueries({ queryKey: m365DriveKeys.libraries() }))
    await waitForQueryError(queryClient)
    expect(screen.getByTestId('drive-m365-libraries')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-group-error')).not.toBeInTheDocument()
  })

  test('연결이 끊겨 첫 조회가 멈추면 안내를 보인다', async () => {
    onlineManager.setOnline(false)
    try {
      const { handlers } = librariesHandlers(succeed)
      renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
      expect(await screen.findByTestId('drive-m365-group-error')).toBeInTheDocument()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  test('미설정을 기억한 브라우저는 응답 전에도 제목을 그리지 않는다', async () => {
    window.localStorage.setItem('drive.m365.unconfigured', '1')
    const { calls, handlers } = librariesHandlers(never)
    renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    // 기억이 있어도 조회는 나간다.
    await waitFor(() => expect(calls.count).toBe(1))
    expect(screen.queryByTestId('drive-m365')).not.toBeInTheDocument()
  })

  test('미설정을 기억한 브라우저는 조회가 실패해도 숨긴 채다', async () => {
    window.localStorage.setItem('drive.m365.unconfigured', '1')
    const { handlers } = librariesHandlers(fail)
    const { queryClient } = renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    await waitForQueryError(queryClient)
    expect(screen.queryByTestId('drive-m365')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('drive.m365.unconfigured')).toBe('1')
  })

  test('미설정을 기억했어도 서버에 설정되면 다시 보이고 기억을 지운다', async () => {
    window.localStorage.setItem('drive.m365.unconfigured', '1')
    const { handlers } = librariesHandlers(succeed)
    renderScreen(<DriveSidebar />, { path: '/drive/spaces/1', handlers })
    expect(await screen.findByTestId('drive-m365-libraries')).toBeInTheDocument()
    await waitFor(() => expect(window.localStorage.getItem('drive.m365.unconfigured')).toBeNull())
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
    oneDrive: false,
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
      '내 Microsoft 권한으로 볼 수 있는 파일만 보입니다',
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
      '내 Microsoft 권한으로 볼 수 있는 파일만 보입니다',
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
    expect(box).toHaveTextContent('Microsoft 계정을 연결하면 OneDrive·SharePoint·Teams 문서를 볼 수 있습니다')
    expect(within(box).queryByRole('button')).toBeNull()
  })

  test('그 밖 오류는 다시 시도 가능한 LoadErrorState', async () => {
    const { handler } = childrenHandler({ status: 500 })
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    const box = await screen.findByTestId('drive-m365-error')
    expect(box).toHaveTextContent('목록을 불러오지 못했습니다')
    expect(box).not.toHaveTextContent('SharePoint 목록')
    expect(within(box).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  })

  test('머리 줄에 이동·복사 단추는 없고 새 폴더·업로드는 목록을 받은 뒤에 보인다', async () => {
    const { handler } = childrenHandler(listing())
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    expect(screen.queryByRole('button', { name: '업로드' })).toBeNull()
    expect(screen.queryByRole('button', { name: '새 폴더' })).toBeNull()
    await screen.findByTestId('drive-m365-row-F1')
    expect(screen.getByRole('button', { name: '업로드' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '새 폴더' })).toBeEnabled()
    for (const name of [/이동/, /복사/]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })

  /** 내 OneDrive 가 있는 계정의 libraries 응답. */
  const myOneDriveLibraries = () =>
    http.get('/api/v1/drive/m365/libraries', () =>
      HttpResponse.json({ configured: true, connected: true, accounts: [okAccount({ oneDrive: ONE_DRIVE })] }),
    )
  /** OneDrive 폴더 응답 — 서버가 준 루트 폴더 이름은 화면 이름으로 쓰지 않는다. */
  const oneDriveListing = (driveId: string, over: Partial<SharePointFolderResponse> = {}) =>
    listing({
      driveId,
      oneDrive: true,
      folder: spItem({ id: 'root', name: 'OneDrive', folder: true, webUrl: 'https://sp-my/root' }),
      ...over,
    })

  test('내 OneDrive 루트 — 이름·배지·단추·안내·표 이름·행 메뉴가 OneDrive 문구', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { handler } = childrenHandler(oneDriveListing('b!od', { truncated: true }))
    const { user } = renderLibrary('/drive/m365/drives/b!od?account=7', [myOneDriveLibraries(), handler])
    await screen.findByTestId('drive-m365-row-I1')
    expect(await screen.findByRole('heading', { level: 1, name: /내 OneDrive/ })).toBeInTheDocument()
    expect(screen.getByTestId('drive-m365-badge').textContent).toBe('OneDrive')
    const link = screen.getByTestId('drive-m365-open-sharepoint')
    expect(link).toHaveTextContent('OneDrive에서 열기')
    expect(link).toHaveAttribute('href', 'https://sp-my/root')
    expect(screen.getByTestId('drive-m365-notice').textContent).toBe(
      '내 Microsoft 권한으로 볼 수 있는 파일만 보입니다',
    )
    expect(screen.getByTestId('drive-m365-truncated').textContent).toBe(
      '항목이 많아 1000개까지만 보입니다 — 나머지는 OneDrive 에서 보세요',
    )
    expect(screen.getByRole('table', { name: 'OneDrive 파일' })).toBeInTheDocument()
    await user.click(screen.getByTestId('drive-m365-menu-I1'))
    await user.click(await screen.findByRole('menuitem', { name: 'OneDrive에서 열기' }))
    expect(open).toHaveBeenCalledWith('https://sp/i1', '_blank', 'noopener')
  })

  test('내 OneDrive 하위 폴더 — 경로 첫 칸은 「내 OneDrive」', async () => {
    const { handler } = childrenHandler(oneDriveListing('b!od'))
    renderLibrary('/drive/m365/drives/b!od/items/F1?account=7', [myOneDriveLibraries(), handler])
    const crumb = await screen.findByTestId('drive-m365-breadcrumb')
    await waitFor(() => expect(within(crumb).getByTestId('drive-m365-crumb-root')).toHaveTextContent('내 OneDrive'))
    expect(within(crumb).getByTestId('drive-m365-crumb-F1')).toHaveTextContent('계약')
  })

  test('남의 OneDrive 하위 폴더 — 경로 첫 칸·배지는 「OneDrive」, 「내 OneDrive」 는 없다', async () => {
    const { handler } = childrenHandler(oneDriveListing('b!other'))
    renderLibrary('/drive/m365/drives/b!other/items/F1', [myOneDriveLibraries(), handler])
    const crumb = await screen.findByTestId('drive-m365-breadcrumb')
    await waitFor(() => expect(within(crumb).getByTestId('drive-m365-crumb-root').textContent).toBe('OneDrive'))
    expect(screen.getByTestId('drive-m365-badge').textContent).toBe('OneDrive')
    expect(screen.queryByText(/내 OneDrive/)).toBeNull()
  })

  test('남의 OneDrive 가 403 이면 「볼 권한이 없습니다」만 있고 행·이름이 없다', async () => {
    const { handler } = childrenHandler({ status: 403, code: 'SHAREPOINT_FORBIDDEN' })
    renderLibrary('/drive/m365/drives/b!other', [myOneDriveLibraries(), handler])
    expect(await screen.findByRole('heading', { name: '볼 권한이 없습니다' })).toBeInTheDocument()
    expect(screen.queryAllByTestId(/^drive-m365-row-/)).toHaveLength(0)
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/내 OneDrive|김하나|문서\.docx/)).toBeNull()
    // 원본을 알 수 없으므로 SharePoint 라고 하지 않는다.
    expect(screen.queryByTestId('drive-m365-badge')).toBeNull()
    const crumb = screen.getByTestId('drive-m365-breadcrumb')
    expect(crumb).not.toHaveTextContent('SharePoint')
    expect(within(crumb).getByTestId('drive-m365-crumb-root').textContent).toBe('Microsoft 365')
    expect(document.title.match(/Microsoft 365/g)).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Microsoft 365')
  })

  test('남의 OneDrive 에서 하위 폴더 응답을 기다리는 동안에도 배지는 「OneDrive」', async () => {
    // 하위 폴더 응답은 끝나지 않게 붙잡는다.
    let childRequested = false
    const handler = http.get('/api/v1/drive/m365/drives/:driveId/children', async ({ request }) => {
      if (new URL(request.url).searchParams.get('itemId')) {
        childRequested = true
        await delay('infinite')
      }
      return HttpResponse.json(oneDriveListing('b!other'))
    })
    const { user, location } = renderLibrary('/drive/m365/drives/b!other', [myOneDriveLibraries(), handler])
    await user.click(await screen.findByRole('button', { name: '계약' }))
    await waitFor(() => expect(childRequested).toBe(true))
    expect(location()).toBe('/drive/m365/drives/b!other/items/F1')
    expect(screen.queryByTestId('drive-m365-row-I1')).toBeNull()
    expect(screen.getByTestId('drive-m365-badge').textContent).toBe('OneDrive')
    expect(screen.getByTestId('drive-m365-crumb-root').textContent).toBe('OneDrive')
  })

  test('사이드바 목록에 있는 SharePoint 라이브러리는 응답 전에도 「SharePoint」 배지', async () => {
    const handler = http.get('/api/v1/drive/m365/drives/:driveId/children', async () => {
      await delay('infinite')
      return HttpResponse.json(listing())
    })
    renderLibrary('/drive/m365/drives/b!t1', [handler])
    expect(await screen.findByTestId('drive-m365-badge')).toHaveTextContent('SharePoint')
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
    await waitFor(() => expect(rec.seen.map((q) => new URLSearchParams(q).get('accountId'))).toContain('7'))
    expect(rec.seen.some((q) => q.includes('format'))).toBe(false)
  })

  test('docx 는 m365ViewerItem.previewPath(+?start=true) 로 content?accountId=7&format=pdf 를 받는다', async () => {
    const rec = contentRecorder()
    renderAll('/drive/m365/drives/b!t1?account=7&preview=X1', [root(), rec.handler])
    await waitFor(() => expect(rec.seen.length).toBeGreaterThan(0))
    const item = m365ViewerItem('b!t1', 7, FILE)
    // 화면이 보낸 요청의 쿼리가 previewPath 의 쿼리 그대로다.
    expect(rec.seen[0]).toBe(item.previewPath?.slice(item.previewPath.indexOf('?')))
    const query = new URLSearchParams(rec.seen[0])
    expect([query.get('accountId'), query.get('format')]).toEqual(['7', 'pdf'])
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

describe('창으로 돌아왔을 때', () => {
  const OLD = '2026-03-05T10:00:00Z'
  const NEW = '2026-03-06T11:00:00Z'
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const docx = (lastModifiedAt: string, over: Partial<SharePointItem> = {}) =>
    spItem({ id: 'X1', name: '보고서.docx', lastModifiedAt, ...over })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** 브라우저 탭·창으로 돌아온 것처럼 — 두 이벤트가 함께 온다. */
  function comeBack() {
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
  }

  /** 호출마다 테스트가 바꾼 응답을 주는 children 핸들러. */
  function liveChildren(initial: SharePointFolderResponse) {
    const state: { res: SharePointFolderResponse; status: number; calls: number } = { res: initial, status: 200, calls: 0 }
    const handler = http.get('/api/v1/drive/m365/drives/:driveId/children', () => {
      state.calls++
      return state.status === 200 ? HttpResponse.json(state.res) : HttpResponse.json({ message: 'x' }, { status: state.status })
    })
    return { state, handler }
  }

  /** 잘린 목록 뒤 파일의 항목 조회 — item 을 바꿔 가며 준다. */
  function liveItem(initial: SharePointItem) {
    const state = { item: initial, status: 200, calls: 0 }
    const handler = http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId', () => {
      state.calls++
      if (state.status !== 200) return HttpResponse.json({ message: 'x' }, { status: state.status })
      return HttpResponse.json({ driveId: 'b!t1', accountId: 7, item: state.item, path: [{ id: state.item.id, name: state.item.name }] })
    })
    return { state, handler }
  }

  const versions = (seen: string[]) => seen.map((q) => new URLSearchParams(q).get('v'))

  test('돌아오면 30초 안이라도 목록을 한 번만 다시 읽어 수정한 사람·날이 바뀐다', async () => {
    const live = liveChildren(listing({ items: [docx(OLD)] }))
    renderLibrary('/drive/m365/drives/b!t1?account=7', [live.handler])
    const row = await screen.findByTestId('drive-m365-row-X1')
    expect(row).toHaveTextContent('김하나')
    expect(live.state.calls).toBe(1)

    live.state.res = listing({ items: [docx(NEW, { lastModifiedBy: '이둘' })] })
    comeBack()
    await waitFor(() => expect(row).toHaveTextContent('이둘'))
    expect(row).toHaveTextContent(formatDateOnly(NEW))
    await act(() => delay(50))
    expect(live.state.calls).toBe(2)
  })

  test('창 focus 만 와도 다시 읽는다(나란히 둔 창·설치한 앱)', async () => {
    const live = liveChildren(listing({ items: [docx(OLD)] }))
    renderLibrary('/drive/m365/drives/b!t1?account=7', [live.handler])
    await screen.findByTestId('drive-m365-row-X1')
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(live.state.calls).toBe(2))
  })

  test('탭이 다시 보이기만 해도 다시 읽는다(focus 없이)', async () => {
    const live = liveChildren(listing({ items: [docx(OLD)] }))
    renderLibrary('/drive/m365/drives/b!t1?account=7', [live.handler])
    await screen.findByTestId('drive-m365-row-X1')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(live.state.calls).toBe(2))
  })

  test('탭이 숨을 때는 다시 읽지 않는다', async () => {
    const live = liveChildren(listing({ items: [docx(OLD)] }))
    renderLibrary('/drive/m365/drives/b!t1?account=7', [live.handler])
    await screen.findByTestId('drive-m365-row-X1')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(() => delay(50))
    expect(live.state.calls).toBe(1)
  })

  test('다시 읽기가 실패해도 목록이 남는다', async () => {
    const live = liveChildren(listing({ items: [docx(OLD)] }))
    renderLibrary('/drive/m365/drives/b!t1?account=7', [live.handler])
    await screen.findByTestId('drive-m365-row-X1')
    live.state.status = 500
    comeBack()
    await waitFor(() => expect(live.state.calls).toBe(2))
    await act(() => delay(50))
    expect(screen.getByTestId('drive-m365-row-X1')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-error')).not.toBeInTheDocument()
  })

  test('다시 읽기가 실패해도 열어 둔 미리 보기가 그대로다', async () => {
    const live = liveChildren(listing({ items: [docx(OLD)] }))
    const rec = contentRecorder()
    renderLibrary('/drive/m365/drives/b!t1?account=7&preview=X1', [live.handler, rec.handler])
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD]))
    live.state.status = 500
    comeBack()
    await waitFor(() => expect(live.state.calls).toBe(2))
    await act(() => delay(50))
    expect(screen.getByRole('dialog')).toHaveTextContent('보고서.docx')
    expect(versions(rec.seen)).toEqual([OLD])
  })

  test('목록을 못 받은 오류 화면에서는 복귀로 다시 읽지 않는다', async () => {
    const live = liveChildren(listing())
    live.state.status = 403
    renderLibrary('/drive/m365/drives/b!t1?account=7', [live.handler])
    await waitFor(() => expect(live.state.calls).toBe(1))
    await act(() => delay(50))
    comeBack()
    await act(() => delay(50))
    expect(live.state.calls).toBe(1)
  })

  /** 미리 보기를 연 채 — 같은 시각으로 한 번, 바뀐 시각으로 한 번 돌아와 내용 요청의 v 를 본다. */
  async function expectRefetchOnlyWhenChanged(name: string, mimeType: string) {
    const at = (time: string, by: string) => listing({ items: [docx(time, { name, mimeType, lastModifiedBy: by })] })
    const live = liveChildren(at(OLD, '김하나'))
    const rec = contentRecorder()
    renderLibrary('/drive/m365/drives/b!t1?account=7&preview=X1', [live.handler, rec.handler])
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD]))

    // 파일은 그대로(다른 필드만 바뀌어 다시 읽은 것이 화면에 반영됐는지 안다).
    live.state.res = at(OLD, '이둘')
    comeBack()
    await waitFor(() => expect(screen.getByTestId('drive-m365-row-X1')).toHaveTextContent('이둘'))
    await act(() => delay(50))
    expect(versions(rec.seen)).toEqual([OLD])

    live.state.res = at(NEW, '이둘')
    comeBack()
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD, NEW]))
    return rec
  }

  test('docx 미리 보기는 수정 시각이 바뀌면 PDF 를 다시 받고, 그대로면 받지 않는다', async () => {
    const rec = await expectRefetchOnlyWhenChanged('보고서.docx', FILE.mimeType ?? '')
    expect(rec.seen.map((q) => new URLSearchParams(q).get('format'))).toEqual(['pdf', 'pdf'])
  })

  test('xlsx 미리 보기는 수정 시각이 바뀌면 원본을 다시 받는다', async () => {
    const rec = await expectRefetchOnlyWhenChanged('표.xlsx', XLSX_MIME)
    expect(rec.seen.some((q) => q.includes('format'))).toBe(false)
  })

  /** 이미지 내용 — v 마다 응답을 미룰 수 있게 문을 둔다. 여는 쪽이 상태를 정한다. */
  function gatedImage() {
    const gates: ((status: number) => void)[] = []
    const handler = http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId/content', async () => {
      const status = await new Promise<number>((resolve) => gates.push(resolve))
      return status === 200
        ? new HttpResponse('img', { headers: { 'Content-Type': 'image/png' } })
        : HttpResponse.json({ message: 'x' }, { status })
    })
    return { gates, handler }
  }

  test('새 내용을 받는 동안 보던 미리 보기가 남고, 받기에 실패하면 그대로 두었다가 다음에 돌아올 때 다시 받는다', async () => {
    const at = (time: string) => listing({ items: [docx(time, { name: '사진.png', mimeType: 'image/png' })] })
    const live = liveChildren(at(OLD))
    // 셋업의 가짜 주소는 늘 같으므로 blob 마다 다른 주소를 준다.
    let made = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++made}`)
    const { gates, handler } = gatedImage()
    renderLibrary('/drive/m365/drives/b!t1?account=7&preview=X1', [live.handler, handler])
    await waitFor(() => expect(gates).toHaveLength(1))
    act(() => gates[0](200))
    const shown = (await screen.findByRole('img', { name: '사진.png' })).getAttribute('src')

    live.state.res = at(NEW)
    comeBack()
    await waitFor(() => expect(gates).toHaveLength(2))
    expect(screen.getByRole('img', { name: '사진.png' })).toHaveAttribute('src', shown)
    expect(screen.queryByTestId('preview-loading')).not.toBeInTheDocument()

    act(() => gates[1](500))
    await act(() => delay(50))
    expect(screen.getByRole('img', { name: '사진.png' })).toHaveAttribute('src', shown)
    expect(screen.queryByTestId('preview-error')).not.toBeInTheDocument()

    // 수정 시각은 그대로지만 아직 못 받았으므로 다시 받는다.
    comeBack()
    await waitFor(() => expect(gates.length).toBeGreaterThan(2))
    await act(() => delay(50))
    act(() => gates.slice(2).forEach((open) => open(200)))
    await waitFor(() => expect(screen.getByRole('img', { name: '사진.png' })).not.toHaveAttribute('src', shown))
  })

  test('잘린 목록 뒤 파일도 돌아오면 항목을 다시 읽어 미리 보기를 다시 받는다', async () => {
    const live = liveChildren(listing({ items: [PNG], truncated: true }))
    const late = liveItem(docx(OLD, { id: 'LATE', name: '뒤쪽.docx' }))
    const rec = contentRecorder()
    renderLibrary('/drive/m365/drives/b!t1?account=7&preview=LATE', [live.handler, late.handler, rec.handler])
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD]))

    late.state.item = docx(NEW, { id: 'LATE', name: '뒤쪽.docx' })
    comeBack()
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD, NEW]))
    expect(late.state.calls).toBe(2)
  })

  test('잘린 목록 뒤 파일의 항목 다시 읽기가 500 이어도 열어 둔 미리 보기가 그대로다', async () => {
    const live = liveChildren(listing({ items: [PNG], truncated: true }))
    const late = liveItem(docx(OLD, { id: 'LATE', name: '뒤쪽.docx' }))
    const rec = contentRecorder()
    renderLibrary('/drive/m365/drives/b!t1?account=7&preview=LATE', [live.handler, late.handler, rec.handler])
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD]))
    late.state.status = 500
    comeBack()
    await waitFor(() => expect(late.state.calls).toBe(2))
    await act(() => delay(50))
    expect(screen.getByRole('dialog')).toHaveTextContent('뒤쪽.docx')
    expect(screen.queryByTestId('drive-m365-error')).not.toBeInTheDocument()
    expect(versions(rec.seen)).toEqual([OLD])
  })

  test('잘린 목록 뒤 파일의 조회 캐시가 비고 조회가 실패했어도, 기억한 파일을 보이는 중이면 돌아올 때 다시 읽는다', async () => {
    const live = liveChildren(listing({ items: [PNG], truncated: true }))
    const late = liveItem(docx(OLD, { id: 'LATE', name: '뒤쪽.docx' }))
    const rec = contentRecorder()
    const { queryClient } = renderLibrary('/drive/m365/drives/b!t1?account=7&preview=LATE', [live.handler, late.handler, rec.handler])
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD]))
    // 오래 다른 파일을 보다 돌아와 캐시가 치워진 것처럼 — 받은 값이 없고 조회는 실패한 상태로 만든다.
    late.state.status = 500
    await act(() => queryClient.resetQueries({ queryKey: m365DriveKeys.item('b!t1', 'LATE', 7) }))
    await waitFor(() => expect(late.state.calls).toBe(2))
    expect(screen.getByRole('dialog')).toHaveTextContent('뒤쪽.docx')

    late.state.status = 200
    late.state.item = docx(NEW, { id: 'LATE', name: '뒤쪽.docx' })
    comeBack()
    await waitFor(() => expect(versions(rec.seen)).toEqual([OLD, NEW]))
  })

  test('잘린 목록 뒤 파일이 다시 읽은 목록에 들어오면 묶음에 한 번만 있다', async () => {
    const x1 = docx(OLD)
    const live = liveChildren(listing({ items: [PNG], truncated: true }))
    const late = liveItem(x1)
    renderLibrary('/drive/m365/drives/b!t1?account=7&preview=X1', [live.handler, late.handler, contentRecorder().handler])
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog).toHaveTextContent('보고서.docx, 2개 중 2번째'))

    live.state.res = listing({ items: [PNG, x1], truncated: true })
    comeBack()
    await screen.findByTestId('drive-m365-row-X1')
    await act(() => delay(50))
    expect(dialog).toHaveTextContent('보고서.docx, 2개 중 2번째')
  })
})

describe('Office 웹 편집', () => {
  // action=default 가 든 주소를 써야 편집 주소(action=edit)와 원본 webUrl 이 갈린다.
  const WEB = 'https://sp/x?sourcedoc=1&action=default'
  const EDIT = 'https://sp/x?sourcedoc=1&action=edit'
  const DOCX = spItem({ id: 'X1', name: '보고서.docx', webUrl: WEB })
  const PDF = spItem({ id: 'D1', name: '계약서.pdf', mimeType: 'application/pdf', webUrl: WEB })

  const renderItems = (items: SharePointItem[], more: RequestHandler[] = []) =>
    renderLibrary('/drive/m365/drives/b!t1?account=7', [childrenHandler(listing({ items })).handler, contentRecorder().handler, ...more])

  test('docx 행에만 「편집」 링크가 있고 새 창으로 편집 주소를 연다', async () => {
    renderItems([
      { ...FOLDER, name: '묶음.docx', webUrl: WEB },
      DOCX,
      PDF,
      spItem({ id: 'P1', name: '사진.png', mimeType: 'image/png', webUrl: WEB }),
      spItem({ id: 'O1', name: '옛 문서.doc', webUrl: WEB }),
    ])
    const link = await screen.findByRole('link', { name: '보고서.docx 편집' })
    expect(link).toBe(screen.getByTestId('drive-m365-edit-X1'))
    expect(link).toHaveTextContent('편집')
    expect(link).toHaveAttribute('href', EDIT)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    for (const id of ['F1', 'D1', 'P1', 'O1']) expect(screen.queryByTestId(`drive-m365-edit-${id}`)).toBeNull()
  })

  test('행 메뉴 첫 항목 「Office에서 편집」은 누른 그 틱에 새 창을 연다 — pdf 메뉴에는 없다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { user } = renderItems([DOCX, PDF])
    await user.click(await screen.findByTestId('drive-m365-menu-X1'))
    const first = (await screen.findAllByRole('menuitem'))[0]
    expect(first).toHaveTextContent('Office에서 편집')
    expect(first).toBe(screen.getByTestId('drive-m365-action-edit-office'))
    // 기다리지 않고 확인한다 — 팝업 차단을 피하려면 클릭과 같은 틱이어야 한다.
    fireEvent.click(first)
    expect(open).toHaveBeenCalledWith(EDIT, '_blank', 'noopener')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await user.click(screen.getByTestId('drive-m365-menu-D1'))
    expect(await screen.findByTestId('drive-m365-action-download')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-action-edit-office')).toBeNull()
  })

  test('파일 이름은 전처럼 미리 보기를 열고, 머리 줄 「Office에서 편집」은 pdf 로 넘기면 사라진다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { user, location } = renderItems([DOCX, PDF])
    await user.click(await screen.findByRole('button', { name: '보고서.docx' }))
    await waitFor(() => expect(location()).toContain('preview=X1'))
    const dialog = await screen.findByRole('dialog')
    expect(open).not.toHaveBeenCalled()
    const link = within(dialog).getByTestId('viewer-office-edit')
    expect(link).toHaveAccessibleName('Office에서 편집')
    expect(link).toHaveAttribute('href', EDIT)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    await user.click(within(dialog).getByRole('button', { name: '다음 파일' }))
    await waitFor(() => expect(location()).toContain('preview=D1'))
    await waitFor(() => expect(screen.queryByTestId('viewer-office-edit')).toBeNull())
  })

  test('쓰기 동의 안내가 떠 있어도 행 「편집」이 있고, 메뉴로 열 때 서버 요청이 없다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const denied = http.post('/api/v1/drive/m365/drives/:driveId/upload-checks', () =>
      HttpResponse.json({ message: '쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다', errors: { code: 'SHAREPOINT_WRITE_CONSENT_REQUIRED' } }, { status: 409 }),
    )
    const { user } = renderItems([DOCX], [denied])
    await screen.findByTestId('drive-m365-row-X1')
    await user.upload(screen.getByTestId('drive-m365-file-input'), new File(['x'], 'a.txt'))
    expect(await screen.findByTestId('drive-m365-write-consent')).toBeInTheDocument()
    expect(screen.getByTestId('drive-m365-edit-X1')).toHaveAttribute('href', EDIT)

    await user.click(screen.getByTestId('drive-m365-menu-X1'))
    const item = await screen.findByTestId('drive-m365-action-edit-office')
    const requests: string[] = []
    const record = ({ request }: { request: Request }) => void requests.push(request.url)
    server.events.on('request:start', record)
    try {
      fireEvent.click(item)
      expect(open).toHaveBeenCalledWith(EDIT, '_blank', 'noopener')
      await act(() => delay(50))
      expect(requests).toEqual([])
    } finally {
      server.events.removeListener('request:start', record)
    }
  })
})

describe('끊김·목록 조회 실패(WP-3565)', () => {
  const { goOffline, goOnline } = controlOnline()

  /** children·item 응답 — state.status 로 실패를 바꾸고 state.wait 로 응답을 붙잡는다. */
  function switchable(res: SharePointFolderResponse = listing({ items: [FILE] })) {
    const state = { status: 200, calls: 0, wait: Promise.resolve() as Promise<void> }
    const reply = async (body: unknown) => {
      state.calls++
      await state.wait
      return state.status === 200
        ? HttpResponse.json(body as SharePointFolderResponse)
        : HttpResponse.json({ message: 'x' }, { status: state.status })
    }
    const children = http.get('/api/v1/drive/m365/drives/:driveId/children', () => reply(res))
    const item = (itemId: string, name: string) =>
      http.get('/api/v1/drive/m365/drives/:driveId/items/:itemId', () =>
        reply({ driveId: 'b!t1', accountId: 7, item: { ...FILE, id: itemId, name }, path: [{ id: itemId, name }] }),
      )
    return { state, children, item }
  }

  /** 끊김 안내 — 잠긴 「다시 시도」와 읽기 status 하나, 「불러오는 중…」은 없다. */
  async function expectPausedNotice() {
    const error = await screen.findByTestId('drive-m365-error')
    expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(screen.queryByText('불러오는 중…')).toBeNull()
    expect(within(error).getByRole('button', { name: /다시 시도/ })).toHaveAttribute('aria-disabled', 'true')
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  }

  test('끊긴 채 라이브러리를 열면 안내하고, 다시 연결되면 안내를 남긴 채 받아 와 목록을 보인다', async () => {
    goOffline()
    const hold = gate()
    const api = switchable()
    api.state.wait = hold.promise
    renderAll('/drive/m365/drives/b!t1?account=7', [api.children])
    await expectPausedNotice()
    expect(api.state.calls).toBe(0)

    goOnline()
    await waitFor(() => expect(api.state.calls).toBe(1))
    expect(screen.getByTestId('drive-m365-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(screen.queryByText('불러오는 중…')).toBeNull()

    act(() => hold.release())
    expect(await screen.findByTestId('drive-m365-list')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-error')).toBeNull()
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  })

  test('끊긴 채 파일 링크를 열면 안내하고, 다시 연결되면 보기 창이 열린다', async () => {
    goOffline()
    const api = switchable()
    renderAll('/drive/m365/drives/b!t1/files/X1', [api.item('X1', '보고서.docx'), api.children, contentRecorder().handler])
    await expectPausedNotice()

    goOnline()
    expect(await screen.findByRole('dialog')).toHaveTextContent('보고서.docx')
  })

  test('다시 연결됐는데 서버가 500 이면 실패 안내로 바뀌고 다시 시도할 수 있다', async () => {
    goOffline()
    const api = switchable()
    api.state.status = 500
    renderAll('/drive/m365/drives/b!t1?account=7', [api.children])
    await expectPausedNotice()

    goOnline()
    const error = screen.getByTestId('drive-m365-error')
    await waitFor(() => expect(error).toHaveTextContent('목록을 불러오지 못했습니다'))
    expect(within(error).getByRole('button', { name: /다시 시도/ })).not.toHaveAttribute('aria-disabled')
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  })

  test('?preview 로 열었는데 목록이 500 이면 없는 파일이 아니라 실패 안내, 다시 시도하면 보기 창', async () => {
    const api = switchable()
    api.state.status = 500
    const { user, location } = renderAll('/drive/m365/drives/b!t1?account=7&preview=X1', [api.children, contentRecorder().handler])
    const error = await screen.findByTestId('drive-m365-error')
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    expect(location()).toContain('preview=X1')

    api.state.status = 200
    await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
    expect(await screen.findByRole('dialog')).toHaveTextContent('보고서.docx')
  })

  test('잘린 목록 뒤 파일의 항목 조회를 다시 시도하는 동안 안내가 남고, 성공하면 열린다', async () => {
    const list = switchable(listing({ items: [PNG], truncated: true }))
    const late = switchable()
    late.state.status = 500
    const { user } = renderAll('/drive/m365/drives/b!t1?account=7&preview=LATE', [
      list.children,
      late.item('LATE', '뒤쪽.docx'),
      contentRecorder().handler,
    ])
    // 목록은 보이므로 못 불러온 것이 파일이라고 알린다.
    expect(await screen.findByTestId('drive-m365-error')).toHaveTextContent('파일을 불러오지 못했습니다')

    const hold = gate()
    late.state.wait = hold.promise
    late.state.status = 200
    await clickRetryAndExpectErrorKept(user, 'drive-m365-error', () => late.state.calls)
    expect(screen.queryByTestId('preview-not-found')).toBeNull()

    act(() => hold.release())
    expect(await screen.findByRole('dialog')).toHaveTextContent('뒤쪽.docx')
    expect(screen.queryByTestId('drive-m365-error')).toBeNull()
  })

  test('잘린 목록 뒤 파일의 항목 조회가 끊기면 끊김 안내, 다시 연결되면 열린다', async () => {
    const hold = gate()
    const list = switchable(listing({ items: [PNG], truncated: true }))
    list.state.wait = hold.promise
    const late = switchable()
    renderAll('/drive/m365/drives/b!t1?account=7&preview=LATE', [list.children, late.item('LATE', '뒤쪽.docx'), contentRecorder().handler])
    // 목록을 받는 중에 끊는다 — 받던 목록은 도착하고 그 뒤의 항목 조회가 멈춘다.
    await waitFor(() => expect(list.state.calls).toBe(1))
    goOffline()
    act(() => hold.release())
    await expectPausedNotice()
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    expect(late.state.calls).toBe(0)

    goOnline()
    expect(await screen.findByRole('dialog')).toHaveTextContent('뒤쪽.docx')
    expect(screen.queryByTestId('drive-m365-error')).toBeNull()
  })

  test('권한 요청 안내는 다시 조회하는 동안에도 그대로다', async () => {
    const hold = gate()
    let calls = 0
    const { queryClient } = renderAll('/drive/m365/drives/b!t1?account=7', [
      http.get('/api/v1/drive/m365/drives/:driveId/children', async () => {
        if (++calls > 1) await hold.promise
        return HttpResponse.json({ message: 'x', errors: { code: 'SHAREPOINT_CONSENT_REQUIRED' } }, { status: 409 })
      }),
    ])
    expect(await screen.findByRole('button', { name: '권한 요청' })).toBeInTheDocument()

    act(() => void queryClient.refetchQueries({ type: 'active', predicate: (q) => q.state.status === 'error' }))
    await waitFor(() => expect(calls).toBe(2))
    expect(screen.getByRole('button', { name: '권한 요청' })).toBeInTheDocument()
    expect(screen.queryByTestId('drive-m365-error')).toBeNull()
    act(() => hold.release())
  })
})
