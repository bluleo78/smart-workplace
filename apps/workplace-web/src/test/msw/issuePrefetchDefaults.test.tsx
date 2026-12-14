// 이슈 상세·워크플로우 미리 받기 기본 핸들러(issuePrefetchDefaults.ts, WP-2816)의 계약 —
// 숫자 번호의 상세만 답하고, 테스트가 건 server.use 가 이기며, reporters 같은 비숫자 경로는 답하지 않는다.
import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { NO_ISSUE_WORKFLOW_RUN } from './baseHandlers'
import { server, unhandledRequests } from './server'

/** XHR 로 GET 한다(앱의 axios 와 같은 계층). 응답이 없거나 네트워크 오류여도 끝나면 status 0 으로 돌려준다. */
function get(path: string) {
  return new Promise<{ status: number; body: unknown }>((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', path)
    xhr.addEventListener('loadend', () => {
      let body: unknown = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        // 본문이 JSON 이 아니면 null 로 둔다.
      }
      resolve({ status: xhr.status, body })
    })
    xhr.send()
  })
}

describe('이슈 미리 받기 기본 핸들러(WP-2816)', () => {
  it('핸들러를 따로 걸지 않아도 이슈 상세(숫자)와 워크플로우에 답한다', async () => {
    const detail = await get('/api/v1/projects/WP/issues/3')
    expect(detail.status).toBe(200)
    expect(detail.body).toHaveProperty('summary')
    const workflow = await get('/api/v1/issues/7/workflow')
    expect(workflow).toEqual({ status: 200, body: NO_ISSUE_WORKFLOW_RUN })
  })

  it('테스트가 건 server.use 핸들러가 기본보다 먼저 걸린다', async () => {
    server.use(http.get('/api/v1/projects/WP/issues/3', () => HttpResponse.json({ marker: 'override' })))
    const detail = await get('/api/v1/projects/WP/issues/3')
    expect(detail.body).toEqual({ marker: 'override' })
  })

  it('번호 자리가 숫자가 아닌 경로(reporters)는 기본이 답하지 않는다', async () => {
    const res = await get('/api/v1/projects/WP/issues/reporters')
    expect(res.status).not.toBe(200)
    // 기본에 먹히지 않고 「핸들러 없는 요청」으로 모였다 — 정상 동작이라 setup.ts 의 afterEach 가 실패시키지 않게 비운다.
    await waitFor(() => expect(unhandledRequests).toEqual(['GET /api/v1/projects/WP/issues/reporters']))
    unhandledRequests.length = 0
  })
})
