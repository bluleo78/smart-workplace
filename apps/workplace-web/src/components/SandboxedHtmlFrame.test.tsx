// SandboxedHtmlFrame sandbox 속성 단언(WP-2605) — 메일 본문의 파일 링크가 다운로드로 이어지도록 allow-downloads 를 주되,
// 스크립트·폼·same-origin 은 계속 막혀 있는지 지킨다. 실제 다운로드 동작은 e2e/pages/mail/mail-body-download.spec.ts(@platform).
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { SandboxedHtmlFrame } from './SandboxedHtmlFrame'

/** 렌더한 iframe 의 sandbox 토큰 목록. */
function sandboxTokens(allowScripts: boolean): string[] {
  render(<SandboxedHtmlFrame title="본문" html="<p>x</p>" allowScripts={allowScripts} />)
  return (screen.getByTitle('본문').getAttribute('sandbox') ?? '').split(/\s+/)
}

describe('SandboxedHtmlFrame sandbox', () => {
  it('스크립트 꺼짐: 다운로드·팝업은 허용하고 스크립트·폼·same-origin 은 막는다', () => {
    const tokens = sandboxTokens(false)
    expect(tokens).toContain('allow-downloads')
    // 링크 새 탭 열기(WP-427) 회귀 방지 — 팝업과 sandbox 탈출 토큰이 함께 있어야 한다.
    expect(tokens).toContain('allow-popups')
    expect(tokens).toContain('allow-popups-to-escape-sandbox')
    expect(tokens).not.toContain('allow-scripts')
    expect(tokens).not.toContain('allow-same-origin')
    expect(tokens).not.toContain('allow-forms')
  })

  it('스크립트 켜짐: 다운로드는 유지하고 same-origin 은 주지 않는다', () => {
    const tokens = sandboxTokens(true)
    expect(tokens).toContain('allow-downloads')
    expect(tokens).toContain('allow-scripts')
    expect(tokens).not.toContain('allow-same-origin')
  })
})
