// WorkflowHandoffBox(WP-2266) — 「볼 것」 상자: 한 줄 요약·자세히(WP-2344)·머리 줄·댓글/챗 링크·질문 첫 줄. 배너 통합 판정은 issueWorkflowBanner.test.tsx.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { WorkflowHandoffBox } from './WorkflowHandoffBox'

const handoff = { fromNodeKey: 'review', fromNodeName: null, by: null, at: new Date(Date.now() - 5 * 60_000).toISOString(), commentId: 77, comment: '본문\n\n둘째 문단' }

describe('WorkflowHandoffBox', () => {
  test('headFallsBackToNodeKey_andLinksPointToCommentAndChat', async () => {
    renderScreen(<WorkflowHandoffBox handoff={handoff} question={'크기는?\n둘째 줄'} commentTo="/projects/WP/issues/3#comment-77" chatTo="/projects/WP/issues/3?chat=1" />)
    await userEvent.click(screen.getByRole('button', { name: '자세히' }))
    expect(screen.getByTestId('workflow-handoff-head')).toHaveTextContent('볼 것 · review · 5분 전')
    expect(screen.getByRole('link', { name: '댓글에서 보기' })).toHaveAttribute('href', '/projects/WP/issues/3#comment-77')
    expect(screen.getByRole('link', { name: '챗에서 보기' })).toHaveAttribute('href', '/projects/WP/issues/3?chat=1')
    expect(screen.getByTestId('workflow-handoff-question')).toHaveTextContent('「크기는?」')
    expect(screen.getByTestId('workflow-handoff-question')).not.toHaveTextContent('둘째 줄')
  })

  test('headShowsNodeNameAndSender_withoutDuplicateSuffix', async () => {
    const named = { ...handoff, fromNodeName: '검토 대기 보고', by: { id: 1, username: 'dev', name: '김개발', kind: 'AGENT' } }
    renderScreen(<WorkflowHandoffBox handoff={named as never} question={null} />)
    await userEvent.click(screen.getByRole('button', { name: '자세히' }))
    expect(screen.getByTestId('workflow-handoff-head')).toHaveTextContent('볼 것 · 검토 대기 보고 · 김개발 · 5분 전')
  })

  test('mentionTokensInComment_showAsNameChips_andQuestionAsPlainNames', async () => {
    const withMention = {
      ...handoff,
      comment: '요약\n\n<@7> 님 확인 바랍니다',
      mentions: [{ id: 7, name: '김개발', kind: 'AGENT' }],
    }
    renderScreen(<WorkflowHandoffBox handoff={withMention as never} question={'<@7> 크기는?'} />)
    await userEvent.click(screen.getByRole('button', { name: '자세히' }))
    expect(screen.getByTestId('comment-mention-chip-7')).toHaveTextContent('@김개발')
    expect(screen.getByTestId('workflow-handoff-body')).not.toHaveTextContent('<@7>')
    expect(screen.getByTestId('workflow-handoff-question')).toHaveTextContent('「@김개발 크기는?」')
  })

  test('questionMentions_resolveNames_whenHandoffIsNull', () => {
    renderScreen(<WorkflowHandoffBox handoff={null} question={'<@7> 크기는?'} questionMentions={[{ id: 7, name: '김개발' }]} />)
    expect(screen.getByTestId('workflow-handoff-question')).toHaveTextContent('「@김개발 크기는?」')
  })

  // 리뷰 후속: 80자 아래 한 줄이어도 좁은 화면에서 line-clamp 로 잘리면 「자세히」를 둔다 — 요소의 내용 높이가 칸보다 크면 잘린 것.
  // jsdom 은 레이아웃이 없어 높이를 직접 준다(실제 360px 잘림은 라이브 검증으로 확인).
  // 요약 줄 요소에만 크기를 준다 — 다른 요소까지 잘린 것으로 보이면 엉뚱한 요소를 재도 통과하므로.
  function stubSummarySize(size: { scrollHeight?: number; clientHeight?: number; scrollWidth?: number; clientWidth?: number }) {
    const spies = (['scrollHeight', 'clientHeight', 'scrollWidth', 'clientWidth'] as const).map((prop) => {
      const original = Object.getOwnPropertyDescriptor(Element.prototype, prop)?.get ?? Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)?.get
      return vi.spyOn(HTMLElement.prototype, prop, 'get').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'workflow-handoff-summary' && size[prop] != null) return size[prop]
        return original ? (original.call(this) as number) : 0
      })
    })
    return () => spies.forEach((s) => s.mockRestore())
  }

  test('shortOneLine_clampedByLayout_showsMore', async () => {
    const restore = stubSummarySize({ scrollHeight: 40, clientHeight: 20 })
    try {
      renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: '짧은 한 줄 의견' }} question={null} />)
      await userEvent.click(await screen.findByRole('button', { name: '자세히' }))
      expect(screen.getByTestId('workflow-handoff-body')).toHaveTextContent('짧은 한 줄 의견')
    } finally {
      restore()
    }
  })

  test('shortOneLine_widthOverflow_showsMore', async () => {
    const restore = stubSummarySize({ scrollHeight: 20, clientHeight: 20, scrollWidth: 300, clientWidth: 200 })
    try {
      renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: '짧은 한 줄 의견' }} question={null} />)
      expect(await screen.findByRole('button', { name: '자세히' })).toBeInTheDocument()
    } finally {
      restore()
    }
  })

  test('shortOneLine_subPixelDifference_noMore', () => {
    const restore = stubSummarySize({ scrollHeight: 21, clientHeight: 20, scrollWidth: 201, clientWidth: 200 })
    try {
      renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: '짧은 한 줄 의견' }} question={null} />)
      expect(screen.queryByRole('button', { name: '자세히' })).not.toBeInTheDocument()
    } finally {
      restore()
    }
  })

  test('shortOneLine_notClamped_noMore', () => {
    renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: '짧은 한 줄 의견' }} question={null} />)
    expect(screen.queryByRole('button', { name: '자세히' })).not.toBeInTheDocument()
  })

  test('nothingToShow_rendersNothing', () => {
    renderScreen(<WorkflowHandoffBox handoff={null} question={null} />)
    expect(screen.queryByTestId('workflow-handoff-box')).not.toBeInTheDocument()
  })

  test('summary_showsSenderAndFirstLine_collapsed', () => {
    const h = { ...handoff, by: { id: 1, username: 'lead', name: 'AI 팀장', kind: 'AGENT' }, comment: '승인 — 하위 작업 4개\n\n자세한 근거 줄' }
    renderScreen(<WorkflowHandoffBox handoff={h as never} question={null} />)
    expect(screen.getByText('AI 팀장: 승인 — 하위 작업 4개')).toBeInTheDocument()
    expect(screen.queryByText('자세한 근거 줄')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '자세히' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('workflow-handoff-head')).not.toBeInTheDocument()
  })

  test('summary_nullSender_usesFromNodeNameThenKey', () => {
    renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, fromNodeName: '검토 보고', comment: '한 줄' }} question={null} />)
    expect(screen.getByText('검토 보고: 한 줄')).toBeInTheDocument()
  })

  test('detail_expandsFullMarkdown_andCollapses', async () => {
    const user = userEvent.setup()
    const h = { ...handoff, comment: '요약 줄\n\n자세한 근거 줄' }
    renderScreen(<WorkflowHandoffBox handoff={h} question={null} />)
    await user.click(screen.getByRole('button', { name: '자세히' }))
    expect(screen.getByTestId('workflow-handoff-head')).toHaveTextContent('볼 것 · ')
    expect(screen.getByTestId('workflow-handoff-body')).toHaveTextContent('자세한 근거 줄')
    const close = screen.getByRole('button', { name: '접기' })
    expect(close).toHaveAttribute('aria-expanded', 'true')
    await user.click(close)
    expect(screen.queryByTestId('workflow-handoff-body')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '자세히' })).toBeInTheDocument()
  })

  test('singleLineWithLink_detailButtonShowsMarkdown', async () => {
    renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: '[PR](https://x.y/1)' }} question={null} />)
    await userEvent.click(screen.getByRole('button', { name: '자세히' }))
    expect(screen.getByRole('link', { name: 'PR' })).toHaveAttribute('href', 'https://x.y/1')
  })

  test('singleLine_noDetailButton_commentLinkStays', () => {
    renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: '한 줄뿐' }} question={null} commentTo="/projects/WP/issues/3#comment-77" />)
    expect(screen.queryByRole('button', { name: '자세히' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '댓글에서 보기' })).toBeInTheDocument()
    // 펼칠 곳이 없어도 넘긴 시각은 보이고, 머리 줄(앞 노드·사람)은 title 로 남는다.
    const time = screen.getByTestId('workflow-handoff-time')
    expect(time).toHaveTextContent(/전/)
    expect(time.getAttribute('title')).toMatch(/^볼 것 · /)
  })

  test('summary_stripsMarkdownAndMentions', () => {
    const h = { ...handoff, comment: '### <@3> 확인 필요', mentions: [{ id: 3, name: '김개발', kind: 'HUMAN' }] }
    renderScreen(<WorkflowHandoffBox handoff={h as never} question={null} />)
    expect(screen.getByTestId('workflow-handoff-summary')).toHaveTextContent('@김개발 확인 필요')
  })

  test('longSingleLine_clampedWithTitle_andDetailButton', () => {
    // 한 문단짜리 긴 의견도 접힌 줄은 한 줄로 잘리고(line-clamp), 전문은 title·「자세히」로 본다(WP-2344).
    const long = '긴 보고 '.repeat(30).trim()
    renderScreen(<WorkflowHandoffBox handoff={{ ...handoff, comment: long }} question={null} />)
    const summary = screen.getByTestId('workflow-handoff-summary')
    expect(summary.className).toContain('line-clamp-1')
    expect(summary.getAttribute('title')).toContain(long)
    expect(screen.getByRole('button', { name: '자세히' })).toBeInTheDocument()
  })
})
