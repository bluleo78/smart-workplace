// meIssuesQueryParams(WP-518) — 이슈 목록 위젯 담당자 「전체」가 서버가 모르는 username 'all' 로 나가지 않게 한다.
import { describe, expect, it, vi } from 'vitest'

import { client } from './client'
import { homeApi, meIssuesQueryParams } from './home'

describe('meIssuesQueryParams (WP-518)', () => {
  it('assignee=all 은 담당자 조건 없음으로 쿼리에서 빠지고 나머지 필터는 그대로 간다', () => {
    expect(meIssuesQueryParams({ assignee: 'all', priority: 'HIGH' })).toEqual({ priority: 'HIGH' })
    expect(meIssuesQueryParams({ assignee: 'ALL' })).toEqual({})
  })

  it('me·username 담당자는 그대로 보낸다', () => {
    expect(meIssuesQueryParams({ assignee: 'me', size: 50 })).toEqual({ assignee: 'me', size: '50' })
    expect(meIssuesQueryParams({ assignee: 'kim' })).toEqual({ assignee: 'kim' })
  })

  // WP-888: AI 목록 카드(show_issue_list)의 params 는 그대로 /me/issues 쿼리가 된다 — component 와 같이 fixVersion·affectsVersion 도 걸러내지 않는다.
  it('수정 버전·영향 버전 params 는 이름·id·none 그대로 쿼리에 실린다', () => {
    expect(meIssuesQueryParams({ assignee: 'me', fixVersion: '1.2, none', affectsVersion: [3, 4], component: 'Compute' })).toEqual({
      assignee: 'me',
      fixVersion: '1.2, none',
      affectsVersion: '3,4',
      component: 'Compute',
    })
  })
})

// E2E 에서 옮김 — e2e/pages/ai-multi-session.spec.ts (WP-268: 복원 조회의 시간 제한 값이 axios 로 전달되는지. 제한 뒤 잠금 해제는 aiChatPanelLive.test.tsx)
describe('homeApi 복원 조회 시간 제한 (WP-268)', () => {
  it('sessionMessages·sessionProposals 는 timeoutMs 를 axios timeout 옵션으로 넘기고, 없으면 옵션을 주지 않는다', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: [] })
    // 단언이 실패해도 스파이가 같은 파일의 뒤 테스트로 새지 않게 finally 에서 되돌린다.
    try {
      await homeApi.sessionMessages('s-1', 10_000)
      await homeApi.sessionProposals('s-1', 10_000)
      expect(get).toHaveBeenCalledWith('/home/sessions/s-1/messages', { timeout: 10_000 })
      expect(get).toHaveBeenCalledWith('/home/sessions/s-1/proposals', { timeout: 10_000 })
      await homeApi.sessionMessages('s-2')
      expect(get).toHaveBeenLastCalledWith('/home/sessions/s-2/messages', undefined)
    } finally {
      get.mockRestore()
    }
  })
})
