// mailRowHeight — 메일 행 어림 높이 테스트(WP-3280). 값은 MailMessageRow 의 클래스에서 계산한 것이다.
import { describe, expect, it } from 'vitest'

import { summary } from '../../e2e/factories/mail.factory'
import { mailRowBadges } from './mailRowBadges'
import { estimateMailRowHeight } from './mailRowHeight'

const VIEW = { aiSignalsVisible: true, viewCategory: null, pendingVisible: true }
const height = (over: Parameters<typeof summary>[0], hasSnippet = false) =>
  estimateMailRowHeight({ hasSnippet, badges: mailRowBadges(summary(over), VIEW) })
const NONE = { aiCategory: null, aiNeedsReply: null, confidential: false, categoryPending: false }

describe('estimateMailRowHeight', () => {
  it('보낸 사람·제목 두 줄은 71px', () => {
    expect(height(NONE)).toBe(71)
  })

  it('미리보기 줄이 있으면 18px 더한다', () => {
    expect(height(NONE, true)).toBe(89)
  })

  it('테두리 없는 배지(AI 분류·답장필요)만 있으면 24px 더한다', () => {
    expect(height({ ...NONE, aiCategory: '업무' })).toBe(95)
    expect(height({ ...NONE, aiNeedsReply: true, seen: false }, true)).toBe(113)
  })

  it('테두리 있는 배지(기밀·분류 전)가 들면 26px 더한다', () => {
    expect(height({ ...NONE, confidential: true })).toBe(97)
    expect(height({ ...NONE, categoryPending: true })).toBe(97)
    expect(height({ ...NONE, confidential: true, aiCategory: '업무' }, true)).toBe(115)
  })

  it('보이지 않는 배지는 더하지 않는다 — 보기와 같은 분류, AI 배지를 끈 보기, 분류 전을 감춘 보기', () => {
    const m = summary({ ...NONE, aiCategory: '업무', aiNeedsReply: true, seen: false, categoryPending: true })
    const badges = (view: Partial<Parameters<typeof mailRowBadges>[1]>) => mailRowBadges(m, { ...VIEW, ...view })
    expect(badges({ viewCategory: '업무' }).category).toBeNull()
    expect(estimateMailRowHeight({ hasSnippet: false, badges: badges({ aiSignalsVisible: false, pendingVisible: false }) })).toBe(71)
  })
})
