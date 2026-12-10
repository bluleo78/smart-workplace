// 「AI 초안 작성」 대화상자(WikiAiDraftDialog) — WikiEditor 가 쓰는 상한·안내를 직접 본다(WP-2675 리뷰 후속).
// WikiEditor 통째 렌더는 동기화 서버·멘션·AI 를 끌고 와 무겁다(wikiAttachments.test 류와 같이)라 여기선 대화상자를
// 띄워 긴 주제가 이름용 40자에 잘리지 않는지 본다. WikiEditor → WikiAiDraftDialog 배선(4000자 상한·안내)은
// e2e/pages/wiki/wiki-ai.spec.ts(WP-2675)가 잡는다.
import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { WIKI_AI_DRAFT_TOPIC_MAX, WikiAiDraftDialog } from './WikiAiDraftDialog'

describe('WikiAiDraftDialog 초안 주제 상한 (WP-2675)', () => {
  test('초안 주제는 이름용 40자에 잘리지 않고 40자 넘게 붙여넣어도 그대로 남는다', async () => {
    const { user } = renderScreen(<WikiAiDraftDialog open onConfirm={() => {}} onClose={() => {}} />)
    const input = await screen.findByRole('textbox', { name: '초안 주제' })
    const topic = '긴 주제 문장 '.repeat(6) // 42자 — 이름용 40자 상한을 넘는다
    expect(topic.length).toBeGreaterThan(40)
    await user.click(input)
    await user.paste(topic)
    expect(input).toHaveValue(topic)
  })

  test('상한은 서버 초안 상한(4000자)과 같고, 넘겨 붙여넣으면 4000자에서 멈추고 안내가 뜬다', async () => {
    const { user } = renderScreen(<WikiAiDraftDialog open onConfirm={() => {}} onClose={() => {}} />)
    const input = await screen.findByRole('textbox', { name: '초안 주제' })
    expect(WIKI_AI_DRAFT_TOPIC_MAX).toBe(4000)
    expect(input).toHaveAttribute('maxlength', '4000')
    await user.click(input)
    await user.paste('가'.repeat(4100))
    expect(input).toHaveValue('가'.repeat(4000))
    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('최대 4000자까지 입력할 수 있습니다.')
    // 안내는 알림 — 오류 상태를 켜지 않는다(리뷰 글 지적 1).
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})