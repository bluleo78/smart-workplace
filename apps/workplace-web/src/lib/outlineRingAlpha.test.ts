/**
 * 기본 포커스 윤곽 색에 알파를 얹지 않도록 고정한다(WP-3182).
 *
 * outline-ring/50 처럼 알파를 얹으면 배경과 섞여 대비가 2:1 로 떨어져 WCAG SC 1.4.11(3:1)에 미달한다.
 * 그래서 src 아래 소스에 outline-ring·outline-sidebar-ring 의 알파 표기(/<숫자>·/[...]·/(--변수))가 다시 들어오면 실패시킨다.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))
const SELF = fileURLToPath(import.meta.url)
// 금지 패턴 — 이 파일 자신도 문자열을 담으므로 스캔에서 뺀다.
const FORBIDDEN = /outline-(sidebar-)?ring\/[[(\d]/

/** src 아래 .ts·.tsx·.css 파일 경로를 모은다(자기 파일 제외). */
const sourceFiles = (): string[] =>
  readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
    .filter((rel) => /\.(ts|tsx|css)$/.test(rel))
    .map((rel) => join(SRC_DIR, rel))
    .filter((p) => p !== SELF)

describe('기본 포커스 윤곽 색(WP-3182)', () => {
  it('src 아래 어디에도 outline-ring 알파 표기가 없다', () => {
    const offenders = sourceFiles()
      .filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(SRC_DIR.length))
    expect(offenders).toEqual([])
  })

  it('전역 base 레이어가 알파 없는 outline-ring 을 쓴다', () => {
    const css = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')
    expect(css).toContain('@apply border-border outline-ring;')
  })
})
