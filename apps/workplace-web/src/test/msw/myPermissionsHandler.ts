// 내 권한 조회(GET /auth/me/permissions) MSW 핸들러 도우미(WP-3108) — 관리 화면 라우트 가드·설정 사이드바 테스트가 같이 쓴다.
// 권한 코드 배열을 주면 200 으로 그 목록을, `{ status }` 를 주면 그 상태로 실패(본문 `{ message: 'boom' }`)한다.
// 요청 횟수·응답 지연은 테스트가 필요하면 자기 핸들러로 직접 쓴다 — 여기서는 단순한 응답만 맡는다.
import { http, HttpResponse } from 'msw'

export function myPermissionsHandler(permissions: string[] | { status: number }) {
  return http.get('/api/v1/auth/me/permissions', () =>
    Array.isArray(permissions)
      ? HttpResponse.json(permissions)
      : HttpResponse.json({ message: 'boom' }, { status: permissions.status }),
  )
}
