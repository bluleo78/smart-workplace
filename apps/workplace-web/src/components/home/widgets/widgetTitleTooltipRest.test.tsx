// 홈 노트·프로젝트·메일·채널·드라이브·연락처·활동 위젯 — 말줄임(truncate) 이름에 호버 title 이 붙는지 본다(WP-2754).
// 잘린 이름은 title 이 없으면 끝까지 읽을 수 없다. 보이는 이름과 같은 값을 title 로 단다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { ContactSummary } from '@/types/contact'
import type { DriveSpace } from '@/types/drive'
import type { ActivityPage } from '@/types/home'
import type { EmailMessageSummary } from '@/types/mailMessage'
import type { ChannelResponse } from '@/types/messaging'
import type { ProjectResponse } from '@/types/project'
import type { WikiSpace } from '@/types/wiki'

import ActivityWidget from './ActivityWidget'
import ChannelsWidget from './ChannelsWidget'
import ContactsWidget from './ContactsWidget'
import DriveWidget from './DriveWidget'
import MailListWidget from './MailListWidget'
import ProjectsWidget from './ProjectsWidget'
import WikiPageWidget from './WikiPageWidget'
import WikiWidget from './WikiWidget'

const API = '/api/v1'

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

test('조직·직책·이메일이 없는 연락처는 그 칸에 title 속성이 없다', () => {
  const contacts = [
    { type: 'EXTERNAL', id: 1, name: '이름만 있는 사람', email: null, title: null, organization: null, isFavorite: false },
  ] as unknown as ContactSummary[]
  renderScreen(<ContactsWidget previewData={contacts} />)
  const link = screen.getByRole('link')
  // 이름 칸만 title 을 가진다 — 빈 칸에 빈 title 이 붙지 않는다.
  expect(link.querySelectorAll('[title]')).toHaveLength(1)
  expect(screen.getByTitle('이름만 있는 사람')).toBeInTheDocument()
})

test('활동 목록의 이슈 제목 링크에 title 이 붙는다', () => {
  const page = {
    items: [
      { id: 1, actorKind: 'USER', actorName: '홍길동', eventType: 'ISSUE_CREATED', projectKey: 'WP', issueNumber: 1, issueTitle: '아주 긴 활동 이슈 제목' },
    ],
  } as unknown as ActivityPage
  renderScreen(<ActivityWidget previewData={page} />)
  expect(screen.getByTitle('아주 긴 활동 이슈 제목')).toHaveClass('truncate')
})
