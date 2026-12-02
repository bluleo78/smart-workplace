// WorkflowHandoffBox(WP-2266) — 「볼 것」 상자: 머리 줄·접기·댓글/챗 링크·질문 첫 줄. 배너 통합 판정은 issueWorkflowBanner.test.tsx.
import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { WorkflowHandoffBox } from './WorkflowHandoffBox'

const handoff = { fromNodeKey: 'review', fromNodeName: null, by: null, at: new Date(Date.now() - 5 * 60_000).toISOString(), commentId: 77, comment: '본문' }

describe('WorkflowHandoffBox', () => {
  test('headFallsBackToNodeKey_andLinksPointToCommentAndChat', () => {
    renderScreen(<WorkflowHandoffBox handoff={handoff} question={'크기는?\n둘째 줄'} commentTo="/projects/WP/issues/3#comment-77" chatTo="/projects/WP/issues/3?chat=1" />)
    expect(screen.getByTestId('workflow-handoff-head')).toHaveTextContent('볼 것 · review · 5분 전')
    expect(screen.getByRole('link', { name: '댓글에서 보기' })).toHaveAttribute('href', '/projects/WP/issues/3#comment-77')
    expect(screen.getByRole('link', { name: '챗에서 보기' })).toHaveAttribute('href', '/projects/WP/issues/3?chat=1')
    expect(screen.getByTestId('workflow-handoff-question')).toHaveTextContent('「크기는?」')
    expect(screen.getByTestId('workflow-handoff-question')).not.toHaveTextContent('둘째 줄')
  })

  test('headShowsNodeNameAndSender_withoutDuplicateSuffix', () => {
    const named = { ...handoff, fromNodeName: '검토 대기 보고', by: { id: 1, username: 'dev', name: '김개발', kind: 'AGENT' } }
    renderScreen(<WorkflowHandoffBox handoff={named as never} question={null} />)
    expect(screen.getByTestId('workflow-handoff-head')).toHaveTextContent('볼 것 · 검토 대기 보고 · 김개발 · 5분 전')
  })

  test('mentionTokensInComment_showAsNameChips_andQuestionAsPlainNames', () => {
    const withMention = {
      ...handoff,
      comment: '<@7> 님 확인 바랍니다',
      mentions: [{ id: 7, name: '김개발', kind: 'AGENT' }],
    }
    renderScreen(<WorkflowHandoffBox handoff={withMention as never} question={'<@7> 크기는?'} />)
    expect(screen.getByTestId('comment-mention-chip-7')).toHaveTextContent('@김개발')
    expect(screen.getByTestId('workflow-handoff-body')).not.toHaveTextContent('<@7>')
    expect(screen.getByTestId('workflow-handoff-question')).toHaveTextContent('「@김개발 크기는?」')
  })

  test('questionMentions_resolveNames_whenHandoffIsNull', () => {
    renderScreen(<WorkflowHandoffBox handoff={null} question={'<@7> 크기는?'} questionMentions={[{ id: 7, name: '김개발' }]} />)
    expect(screen.getByTestId('workflow-handoff-question')).toHaveTextContent('「@김개발 크기는?」')
  })

  test('nothingToShow_rendersNothing', () => {
    renderScreen(<WorkflowHandoffBox handoff={null} question={null} />)
    expect(screen.queryByTestId('workflow-handoff-box')).not.toBeInTheDocument()
  })
})
