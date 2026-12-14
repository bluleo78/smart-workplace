// @vitest-environment jsdom
// 이슈 요청 계수기(issueRequestCounter.ts, WP-2816)의 계약 — 숫자 번호의 상세만 detail 로 세고, 번호가 아닌 자리(null 등)는 issueLike 로만 센다.
// 파일이 .tsx 인 이유: MSW 서버(setup.ts)는 vitest 의 dom 프로젝트(.tsx)에만 깔려 있다.
import { describe, expect, it } from 'vitest'

import { countIssueRequests } from './issueRequestCounter'
import { unhandledRequests } from './server'

/** XHR 로 GET 한다(앱의 axios 와 같은 계층). 끝나면 status 를 돌려준다. */
function get(path: string) {
  return new Promise<number>((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', path)
    xhr.addEventListener('loadend', () => resolve(xhr.status))
    xhr.send()
  })
}

describe('이슈 요청 계수기(WP-2816)', () => {
  it('숫자 번호의 상세는 detail 과 issueLike 둘 다 센다', async () => {
    const counts = countIssueRequests({ marker: 'detail' })
    expect(await get('/api/v1/projects/WP/issues/5')).toBe(200)
    expect(counts).toMatchObject({ detail: 1, issueLike: 1, workflow: 0, paths: ['/api/v1/projects/WP/issues/5'] })
  })

  it('번호 자리가 null 인 잘못된 요청은 detail 이 아니라 issueLike 로 센다', async () => {
    const counts = countIssueRequests({ marker: 'detail' })
    await get('/api/v1/projects/null/issues/null')
    expect(counts).toMatchObject({ detail: 0, issueLike: 1, paths: ['/api/v1/projects/null/issues/null'] })
  })

  it('하위 경로(children)는 어느 쪽으로도 세지 않고 답하지도 않는다', async () => {
    const counts = countIssueRequests({ marker: 'detail' })
    expect(await get('/api/v1/projects/WP/issues/5/children')).not.toBe(200)
    expect(counts).toEqual({ detail: 0, issueLike: 0, workflow: 0, paths: [] })
    // 계수기에 걸리지 않아 「핸들러 없는 요청」으로 모였다 — 정상 동작이라 setup.ts 의 afterEach 가 실패시키지 않게 비운다.
    unhandledRequests.length = 0
  })
})
