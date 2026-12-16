// src/components/home/focusRing.test.ts
// 홈 위젯 포커스 링 회귀 테스트(WP-2923).
// 왜: 링 색에 알파를 얹으면 라이트 카드 대비가 떨어져 3:1 기준에 못 미친다(알파 50% 는 2.05:1,
// 다른 알파(/60 등)도 같은 방식으로 대비가 낮아진다). 따라서 상수 값과 home 아래 파일에서
// ring-ring/50 같은 특정 값뿐 아니라 임의의 알파 접미사(ring-ring/[\d.]+) 가 다시 붙지 않는 것을 고정한다.
// 스캔은 components/home 아래 .tsx · .ts 를 재귀로 모두 본다(이 테스트 파일 자신은 패턴 문자열을 담고 있어 제외).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { HOME_FOCUS_RING } from './focusRing'

const homeDir = fileURLToPath(new URL('.', import.meta.url))
const thisFile = fileURLToPath(import.meta.url)
const homeFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return homeFiles(path)
    return /\.(ts|tsx)$/.test(e.name) && path !== thisFile ? [path] : []
  })

describe('홈 위젯 포커스 링(WP-2923)', () => {
  it('알파 없이 ring-ring 을 쓴다(ring-2 두께 유지)', () => {
    expect(HOME_FOCUS_RING).toBe('focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')
  })
  it('home 아래 어떤 파일도 알파가 붙은 ring-ring 을 쓰지 않는다', () => {
    const offenders = homeFiles(homeDir).filter((f) => /ring-ring\/[\d.]+/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
})
