// 관리 라우트 ↔ 관리 화면 표(adminAccess) 대조 테스트(WP-3108 리뷰 후속).
//
// 왜: App.tsx 의 관리 라우트(<AdminRoute /> 아래)와 lib/adminAccess 의 ADMIN_SCREENS 접두는 따로 관리된다.
//   새 /settings/… 관리 라우트를 만들고 표에 넣지 않으면 findAdminScreen 이 못 찾아 조용히 ADMIN 전용으로 닫히므로,
//   「권한을 줬는데 왜 안 열리나」가 소리 없이 생긴다. 라우트 경로가 표의 어느 화면에 속하는지 소스에서 읽어 대조해 지킨다.
import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { ADMIN_SCREENS, findAdminScreen } from '@/lib/adminAccess'

/** App.tsx 소스에서 <AdminRoute /> 래퍼 아래 Route 의 path 들을 읽는다(앞에 '/' 를 붙인 전체 경로). */
function adminRoutePaths(): string[] {
  const source = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8')
  const start = source.indexOf('<Route element={<AdminRoute />}>')
  if (start < 0) throw new Error('App.tsx 에서 <AdminRoute /> 래퍼를 찾지 못함 — 이 테스트의 탐색 방식을 고쳐야 한다')
  // 래퍼 안쪽의 Route 는 중첩이 없는 한 줄짜리라, 닫는 </Route> 가 바로 래퍼의 끝이다.
  const end = source.indexOf('</Route>', start)
  const block = source.slice(start, end)
  return [...block.matchAll(/<Route path="([^"]+)"/g)].map((m) => `/${m[1]}`)
}

describe('관리 라우트와 ADMIN_SCREENS 표', () => {
  const routes = adminRoutePaths()

  it('App.tsx 에서 관리 라우트를 읽어 온다(탐색이 깨지면 아래 대조가 빈 채로 통과하지 않게)', () => {
    expect(routes.length).toBeGreaterThan(5)
    expect(routes).toContain('/settings/audit-logs')
  })

  it.each(routes)('관리 라우트 %s 는 ADMIN_SCREENS 의 한 화면에 속한다', (route) => {
    // :id 같은 자리표시는 값을 넣어 실제 주소처럼 만든 뒤 접두 경계로 찾는다.
    const concrete = route.replace(/:[A-Za-z]+/g, '1')
    expect(findAdminScreen(concrete), `${route} 가 표(lib/adminAccess ADMIN_SCREENS)에 없다 — 표에 넣지 않으면 ADMIN 전용으로 조용히 닫힌다`).toBeDefined()
  })

  it('표의 모든 화면은 App.tsx 에 그 화면의 라우트가 있다(표에만 있고 라우트가 없는 화면이 없게)', () => {
    for (const screen of ADMIN_SCREENS) {
      expect(
        routes.some((route) => screen.prefixes.some((prefix) => route === prefix || route.startsWith(`${prefix}/`))),
        `${screen.id}(${screen.href}) 의 라우트가 App.tsx 에 없다`,
      ).toBe(true)
    }
  })
})
