// 모바일·태블릿 드라이브 행 액션 페이지 테스트 공용 키트(WP-2432) — driveRowActions·driveRowActionsTablet 이 같이 쓴다.
// 뷰포트(mockViewport)는 파일마다 다르므로 각 파일이 건다. 여기엔 화면 렌더와 같은 모양의 고정 데이터만 둔다.
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'

import { DriveModuleLayout } from '@/components/drive/DriveModuleLayout'
import { renderMobileScreen } from '@/test/kits/mobile/mobileScreen'

import { createFile, createFolder } from '../../../../e2e/factories/drive.factory'
import { DrivePage } from '../../../pages/drive/DrivePage'

export const SPACE_ID = 1
export const LONG_FILE = '2026_하반기_스마트워크플레이스_도입제안서_최종_검토반영_v3_고객사송부본.pdf'
export const FOLDER = createFolder({ id: 10, name: '고객사별 견적 및 계약 검토 자료' })
export const FILE = createFile({ id: 70, name: LONG_FILE, mimeType: 'application/pdf', category: 'PDF', sizeBytes: 4_400_000 })

/** 드라이브 공간 화면을 모듈 레이아웃과 함께 띄운다. */
export function renderDrive(handlers: RequestHandler[]) {
  return renderMobileScreen(
    <Routes>
      <Route element={<DriveModuleLayout />}>
        <Route path="/drive/spaces/:spaceId" element={<DrivePage />} />
      </Route>
    </Routes>,
    { path: `/drive/spaces/${SPACE_ID}`, handlers },
  )
}

/** 파일 70 다운로드 요청 핸들러 — 요청이 나간 경로를 downloads 에 쌓는다. */
export function downloadHandler(downloads: string[]) {
  return http.get('/api/v1/drive/files/70/download', ({ request }) => {
    downloads.push(new URL(request.url).pathname)
    return new HttpResponse('x', { headers: { 'Content-Type': 'application/pdf' } })
  })
}
