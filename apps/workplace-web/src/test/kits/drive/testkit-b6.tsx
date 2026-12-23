// 드라이브 화면 테스트 공용 MSW 스텁(WP-984, WP-966 웨이브 3) — e2e/fixtures/drive-mock.ts 의 vitest 판.
// 드라이브 E2E 에서 옮긴 화면 테스트(DrivePage·DriveSidebar·DriveAttachmentsView)가 공간·목록·쿼터·파일별 콘텐츠/요약/참조된 곳 응답을 같은 모양으로 쓴다.
// 데이터는 E2E 와 같은 팩토리(e2e/factories/drive.factory)로 만든다.
import { http, HttpResponse, type RequestHandler } from 'msw'
import type { ReactNode } from 'react'
import { Route, Routes } from 'react-router-dom'
import { vi } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { DriveUploadPanelHost } from '@/components/drive/upload/DriveUploadPanelHost'
import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import type { AuthContextValue } from '@/hooks/auth-context-value'
import { DrivePage } from '@/pages/drive/DrivePage'
import { renderScreen } from '@/test/renderScreen'
import type { DriveFile, DriveFolder, DriveSpace } from '@/types/drive'

import { createFile, createSpace, personalSpace } from '../../../../e2e/factories/drive.factory'

export const API = '/api/v1/drive'

/**
 * 드라이브 화면 기본 조회 — 공간 목록·공간 하나·쿼터·공간 목록 항목(folders/files).
 * items 는 함수로 주면 요청(URL)마다 다시 계산한다(folderId 별 목록·저장 뒤 재조회 반영).
 */
export function driveBaseHandlers({
  spaces = [personalSpace(), createSpace()],
  items = { folders: [], files: [] },
  quota = { usedBytes: 0, quotaBytes: 10 * 1024 * 1024 * 1024 },
}: {
  spaces?: DriveSpace[]
  items?: { folders: DriveFolder[]; files: DriveFile[] } | ((url: URL) => { folders: DriveFolder[]; files: DriveFile[] })
  quota?: { usedBytes: number; quotaBytes: number }
} = {}): RequestHandler[] {
  return [
    http.get(`${API}/spaces`, () => HttpResponse.json(spaces)),
    http.get(`${API}/spaces/:id`, ({ params }) =>
      HttpResponse.json(spaces.find((s) => String(s.id) === params.id) ?? spaces[0]),
    ),
    http.get(`${API}/spaces/:id/items`, ({ request }) =>
      HttpResponse.json(typeof items === 'function' ? items(new URL(request.url)) : items),
    ),
    http.get(`${API}/quota`, () => HttpResponse.json(quota)),
    // 사이드바 「공유받은 항목」 개수(WP-1539) — 사이드바를 함께 띄우는 판정이 모킹 누락으로 깨지지 않게 빈 목록.
    http.get(`${API}/shared-with-me`, () => HttpResponse.json([])),
    // 못 찾은 항목의 지금 위치 조회(WP-3317) — 기본은 「지금 위치도 없음」.
    http.get(`${API}/locations`, () => HttpResponse.json({ message: '찾을 수 없습니다' }, { status: 404 })),
    http.get(`${API}/m365/libraries`, () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
  ]
}

/** 파일 하나의 미리보기 부속 조회 — 썸네일(404)·요약·참조된 곳. 콘텐츠는 테스트마다 준다. */
export function fileSideHandlers(
  id: number,
  {
    summary = { summary: null, status: 'PENDING' },
    backlinks = [],
    security = { status: null, risk: null, headline: null, evidence: [], checkedAt: null, reason: null },
  }: { summary?: Record<string, unknown> | number; backlinks?: Record<string, unknown>[]; security?: Record<string, unknown> } = {},
): RequestHandler[] {
  return [
    http.get(`${API}/files/${id}/thumbnail`, () => new HttpResponse(null, { status: 404 })),
    http.get(`${API}/files/${id}/summary`, () =>
      typeof summary === 'number' ? new HttpResponse(null, { status: summary }) : HttpResponse.json(summary),
    ),
    http.get(`${API}/files/${id}/backlinks`, () => HttpResponse.json(backlinks)),
    // WP-1262: HTML 파일의 보안 점검 조회 — 기본은 점검 행 없음(status null).
    http.get(`${API}/files/${id}/security-check`, () => HttpResponse.json(security)),
  ]
}

/**
 * 드라이브 공간 화면을 앱과 같은 풀페이지 모드로 띄운다 — 라우트 /drive/spaces/:spaceId(useParams·?folderId·?preview 를 주소로 읽음).
 * spaceId prop 을 주면 채널 드로워용 임베드 모드(filesFolder 키)가 되므로 쓰지 않는다. 미리보기가 AI 진입점(useAssistant)을 쓰므로
 * 앱 셸(AppLayout)이 까는 AIAssistantProvider 만 함께 감싼다(단축키 끔). extra 는 같은 트리에 함께 그릴 컴포넌트(사이드바 등).
 */
export function renderDrivePage(
  spaceId: number,
  {
    search = '',
    handlers = [],
    auth,
    extra,
  }: { search?: string; handlers?: RequestHandler[]; auth?: Partial<AuthContextValue>; extra?: ReactNode } = {},
) {
  return renderScreen(
    <AIAssistantProvider hotkeysEnabled={false}>
      {/* WP-1534: 업로드 큐·패널은 앱 셸이 갖는다 — 테스트 셸도 같은 Provider·호스트로 감싼다. */}
      <DriveUploadProvider>
        {extra}
        <Routes>
          <Route path="/drive/spaces/:spaceId" element={<DrivePage />} />
          <Route path="*" element={null} />
        </Routes>
        <DriveUploadPanelHost />
      </DriveUploadProvider>
    </AIAssistantProvider>,
    { path: `/drive/spaces/${spaceId}${search}`, handlers, auth },
  )
}

/**
 * 「드라이브에서 열기」 도착 강조(WP-1732) 테스트용 — 한 화면을 넘는 30개 파일(id 100~129, 이름 「01 회의록.md」~「30 회의록.md」).
 * 마지막 파일(129)이 첫 화면 밖이라 그 행으로 스크롤하는지 볼 수 있다.
 */
export function manyMeetingNotes(): DriveFile[] {
  return Array.from({ length: 30 }, (_, i) => createFile({ id: 100 + i, name: `${String(i + 1).padStart(2, '0')} 회의록.md` }))
}

/**
 * Element.scrollIntoView 를 가로채 스크롤 대상 요소를 모은다(jsdom 은 스크롤하지 않는다) — 어느 행으로 스크롤했는지 단언할 때.
 * 복원은 호출한 테스트 파일의 afterEach(vi.restoreAllMocks)가 한다.
 */
export function spyScrollIntoView(): Element[] {
  const scrolled: Element[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    scrolled.push(this)
  })
  return scrolled
}
