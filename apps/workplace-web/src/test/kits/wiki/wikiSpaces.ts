// 노트 공간 목록 테스트 도구(WP-3097) — 빈 상태 다음 행동 단추가 정해지는 공간 목록 응답을 여러 테스트가 같은 모양으로 만든다.
import { http, HttpResponse } from 'msw'

import type { WikiRole, WikiSpace, WikiSpaceType } from '@/types/wiki'

/** 테스트용 공간 — 고르기에 쓰이는 id·type·role 만 의미가 있다. */
export const wikiSpace = (id: number, type: WikiSpaceType, role: WikiRole): WikiSpace => ({
  id, type, name: `공간${id}`, ownerId: 1, role, createdAt: '2026-01-01T00:00:00Z',
})

/** GET /wiki/spaces 를 주어진 목록으로 답한다. onCall 은 요청마다 불린다(조회가 끝났는지 기다릴 때). */
export const wikiSpacesHandler = (spaces: WikiSpace[], onCall?: () => void) =>
  http.get('/api/v1/wiki/spaces', () => {
    onCall?.()
    return HttpResponse.json(spaces)
  })
