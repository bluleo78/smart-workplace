// 홈 위젯의 말줄임 이름 호버 툴팁 — 잘린 글자를 title 로 전부 읽을 수 있어야 한다(WP-2752·WP-2754).
// 보이는 이름과 같은 값을 title 로 달고, 값이 없는 칸에는 title 속성을 달지 않는다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { ContactSummary } from '@/types/contact'
import type { DriveSpace } from '@/types/drive'
import type { IssueSearchResponse } from '@/types/issue'
import type { EmailMessageSummary } from '@/types/mailMessage'
import type { ChannelResponse } from '@/types/messaging'
import type { ProjectResponse } from '@/types/project'
import type { WikiSpace } from '@/types/wiki'

import { calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { external } from '../../../../e2e/factories/contacts.factory'
import CalendarWidget from './CalendarWidget'
import ChannelsWidget from './ChannelsWidget'
import ContactsWidget from './ContactsWidget'
import DriveWidget from './DriveWidget'
import IssueListWidget from './IssueListWidget'
import MailListWidget from './MailListWidget'
import ProjectsWidget from './ProjectsWidget'
import WikiPageWidget from './WikiPageWidget'
import WikiWidget from './WikiWidget'

const API = '/api/v1'
const LONG_TITLE = '아주 긴 이슈 제목이라서 위젯 폭에서는 말줄임으로 잘려 뒷부분을 읽을 수 없는 경우'

test('이슈 목록 위젯 — 행 라벨에 「키 제목」 전체가 title 로 달린다', () => {
  const data = {
    items: [{ id: 7, projectKey: 'WP', number: 7, title: LONG_TITLE, status: 'TODO', statusName: '할 일' }],
    nextCursor: null,
    hasMore: false,
  } as unknown as IssueSearchResponse
  renderScreen(<IssueListWidget previewData={data} />)
  expect(screen.getByTitle(`WP-7 ${LONG_TITLE}`)).toHaveTextContent('WP-7')
})

const LONG_EVENT = '아주 긴 일정 제목이라서 위젯 폭에서는 말줄임으로 잘려 뒷부분을 읽을 수 없는 경우'

test('캘린더 위젯 — 일정 제목 전체가 title 로 달린다', () => {
  renderScreen(<CalendarWidget previewData={[calendarEvent({ title: LONG_EVENT })]} />)
  expect(screen.getByTitle(LONG_EVENT)).toHaveTextContent(LONG_EVENT)
})

test('노트 스페이스 목록의 이름에 title 이 붙는다', () => {
  const spaces = [{ id: 1, name: '아주 긴 팀 스페이스 이름' }] as unknown as WikiSpace[]
  renderScreen(<WikiWidget previewData={spaces} />)
  expect(screen.getByTitle('아주 긴 팀 스페이스 이름')).toHaveClass('truncate')
})

test('노트 페이지 트리의 제목에 title 이 붙는다', async () => {
  const handlers = [
    // 스페이스 목록 훅도 항상 불리므로 빈 응답을 깐다.
    http.get(`${API}/wiki/spaces`, () => HttpResponse.json([])),
    http.get(`${API}/wiki/spaces/5/pages`, () => HttpResponse.json([{ id: 9, title: '아주 긴 노트 페이지 제목', parentId: null }])),
  ]
  renderScreen(<WikiWidget params={{ spaceId: 5 }} />, { handlers })
  expect(await screen.findByTitle('아주 긴 노트 페이지 제목')).toHaveClass('truncate')
})

test('노트 페이지 상세 위젯의 제목에 title 이 붙는다', async () => {
  const handlers = [
    http.get(`${API}/wiki/pages/7`, () =>
      HttpResponse.json({ id: 7, spaceId: 1, parentId: null, title: '상세 위젯의 긴 제목', body: '본문', version: 1 }),
    ),
  ]
  renderScreen(<WikiPageWidget params={{ pageId: 7 }} />, { handlers })
  expect(await screen.findByTitle('상세 위젯의 긴 제목')).toHaveClass('truncate')
})

test('프로젝트 목록의 프로젝트명에 title 이 붙는다', () => {
  const projects = [{ id: 1, key: 'WP', name: '아주 긴 프로젝트 이름' }] as unknown as ProjectResponse[]
  renderScreen(<ProjectsWidget previewData={projects} />)
  expect(screen.getByTitle('아주 긴 프로젝트 이름')).toHaveClass('truncate')
})

test('메일 목록의 보낸이·제목에 title 이 붙는다', () => {
  const mails = [
    { id: 1, fromName: '아주 긴 보낸이 이름', fromAddress: 'a@x.kr', subject: '아주 긴 메일 제목', seen: false, receivedAt: null },
  ] as unknown as EmailMessageSummary[]
  renderScreen(<MailListWidget previewData={mails} />)
  expect(screen.getByTitle('아주 긴 보낸이 이름')).toHaveClass('truncate')
  expect(screen.getByTitle('아주 긴 메일 제목')).toHaveClass('truncate')
})

test('채널 목록의 채널명에 title 이 붙는다', () => {
  const channels = [{ id: 1, kind: 'CHANNEL', name: '아주 긴 채널 이름' }] as unknown as ChannelResponse[]
  renderScreen(<ChannelsWidget previewData={channels} />)
  expect(screen.getByTitle('아주 긴 채널 이름')).toHaveClass('truncate')
})

test('드라이브 스페이스 목록의 이름에 title 이 붙는다', () => {
  const spaces = [{ id: 1, type: 'TEAM', name: '아주 긴 드라이브 스페이스 이름' }] as unknown as DriveSpace[]
  renderScreen(<DriveWidget previewData={spaces} />)
  expect(screen.getByTitle('아주 긴 드라이브 스페이스 이름')).toHaveClass('truncate')
})

test('드라이브 폴더 내용의 폴더명·파일명에 title 이 붙는다', async () => {
  const handlers = [
    http.get(`${API}/drive/spaces`, () => HttpResponse.json([])),
    http.get(`${API}/drive/spaces/3/items`, () =>
      HttpResponse.json({
        folders: [{ id: 1, name: '아주 긴 폴더 이름' }],
        files: [{ id: 2, name: '아주 긴 파일 이름.pdf' }],
      }),
    ),
  ]
  renderScreen(<DriveWidget params={{ spaceId: 3 }} />, { handlers })
  expect(await screen.findByTitle('아주 긴 폴더 이름')).toHaveClass('truncate')
  expect(screen.getByTitle('아주 긴 파일 이름.pdf')).toHaveClass('truncate')
})

test('연락처의 이름·조직/직책·이메일에 title 이 붙는다', () => {
  const contacts = [
    { type: 'EXTERNAL', id: 1, name: '아주 긴 연락처 이름', email: 'long@example.com', title: '팀장', organization: '아주 긴 조직', isFavorite: false },
  ] as unknown as ContactSummary[]
  renderScreen(<ContactsWidget previewData={contacts} />)
  expect(screen.getByTitle('아주 긴 연락처 이름')).toHaveClass('truncate')
  expect(screen.getByTitle('아주 긴 조직 / 팀장')).toHaveClass('truncate')
  expect(screen.getByTitle('long@example.com')).toHaveClass('truncate')
})

test('조직·직책이 없고 이메일이 빈 문자열인 연락처는 이름 칸에만 title 속성이 있다', () => {
  const contacts = [
    { type: 'EXTERNAL', id: 1, name: '이름만 있는 사람', email: '', title: null, organization: null, isFavorite: false },
  ] as unknown as ContactSummary[]
  renderScreen(<ContactsWidget previewData={contacts} />)
  const link = screen.getByRole('link')
  // 이름 칸만 title 을 가진다 — 값이 없는 칸은 그리지 않는다(WP-3528).
  expect(link.querySelectorAll('[title]')).toHaveLength(1)
  expect(screen.getByTitle('이름만 있는 사람')).toBeInTheDocument()
})

test('연락처는 값이 있는 칸만 그린다 — 조직·직책이나 이메일이 없으면 그 칸이 없다 (WP-3528)', () => {
  renderScreen(
    <ContactsWidget
      previewData={[
        external({ id: 1, name: '조직 없는 사람', email: 'a@example.com', organization: null, title: null }),
        external({ id: 2, name: '이메일 없는 사람', email: '', organization: '한빛', title: null }),
        external({ id: 3, name: '직책만 있는 사람', email: 'b@example.com', organization: null, title: '팀장' }),
      ]}
    />,
  )
  const [noOrg, noEmail, titleOnly] = screen.getAllByRole('listitem')
  expect(within(noOrg).queryByTestId('contacts-item-org')).toBeNull()
  expect(within(noOrg).getByTestId('contacts-item-email')).toHaveTextContent('a@example.com')
  expect(within(noEmail).getByTestId('contacts-item-org')).toHaveTextContent('한빛')
  expect(within(noEmail).queryByTestId('contacts-item-email')).toBeNull()
  // 하나만 있으면 구분자 없이 그 값만 보인다.
  expect(within(titleOnly).getByTestId('contacts-item-org')).toHaveTextContent(/^팀장$/)
})
