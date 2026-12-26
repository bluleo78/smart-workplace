// 통합 검색 팔레트가 부르는 조회의 기본 핸들러 — 팔레트를 여는 화면 테스트가 함께 쓴다(WP-3640).
import { http, HttpResponse } from 'msw'

const API = '/api/v1'

/** 모든 앱이 빈 결과를 주는 기본 핸들러 — 처리 안 된 요청은 테스트를 깨므로 「전체」 탭도 이것으로 안전하다. */
export function emptySearchHandlers() {
  return [
    http.get(`${API}/wiki/search`, () => HttpResponse.json([])),
    http.get(`${API}/search/drive`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/search/ai-conversations`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/search/messages`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/me/issues`, () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
    http.get(`${API}/projects`, () =>
      HttpResponse.json({
        content: [],
        page: 0,
        size: 100,
        totalElements: 0,
        totalPages: 1,
      }),
    ),
    http.get(`${API}/contacts`, () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
    http.get(`${API}/search/mail`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/search/board-posts`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/messaging/channels/discover`, () => HttpResponse.json([])),
    http.get(`${API}/messaging/channels`, () => HttpResponse.json([])),
    http.get(`${API}/messaging/dms`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/events/search`, () => HttpResponse.json({ items: [], nextCursor: null, truncated: false })),
    http.get(`${API}/auth/me`, () => HttpResponse.json({ id: 1, name: '나' })),
  ]
}
