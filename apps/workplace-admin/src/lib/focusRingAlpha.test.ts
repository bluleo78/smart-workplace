// src/lib/focusRingAlpha.test.ts
// 단독 초점 링 알파 금지 회귀 테스트(WP-3186).
// 왜: 단독 링(같은 줄에 border-ring 테두리 초점이 없는 곳)에 ring-ring/40·/50 처럼 알파를 얹으면
// 링이 배경과 섞여 대비가 3:1 아래로 떨어진다(WCAG 2.4.11·1.4.11). 단독 링은 알파 없이 ring-ring 을 쓴다.
// 같은 줄에 border-ring 이 있는 덧댐 링(입력 칸 테두리 + 옅은 링)은 테두리가 대비를 맡으므로 대상이 아니다.
// 스캔은 src 아래 .ts · .tsx(테스트 파일 제외)를 줄 단위로 본다. 이 앱은 node 타입이 없어 import.meta.glob(?raw)로 읽는다.
import { describe, expect, it } from 'vitest'

const sources = import.meta.glob(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

describe('단독 초점 링 알파(WP-3186)', () => {
  it('단독 초점 링은 링 색에 알파를 얹지 않는다(WP-3186)', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50)
    const offenders = Object.entries(sources).flatMap(([file, text]) =>
      text
        .split('\n')
        .flatMap((line, i) =>
          /ring-ring\/(\[|[\d.])/.test(line) && !line.includes('border-ring') ? [`${file}:${i + 1}`] : [],
        ),
    )
    expect(offenders).toEqual([])
  })
})
