import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { WorkflowYamlEditor } from './WorkflowYamlEditor'

it('workflowYamlEditor_showsLineNumbers_andHighlightsProblemLines', () => {
  render(<WorkflowYamlEditor
    yaml={'name: 테스트\n\nnodes: {}'}
    problems={[{ severity: 'ERROR', code: 'NODES', message: '노드를 확인하세요.', line: 3, column: 1, nodeKey: null }]}
    textareaRef={null}
    onChange={() => {}}
    readOnly={false}
  />)
  const gutter = screen.getByTestId('workflow-yaml-gutter')
  expect(gutter.textContent).toBe('1\n2\n3')
  expect(screen.getByTestId('workflow-yaml-line-3')).toHaveClass('decoration-wavy')
  const editor = screen.getByRole('textbox', { name: '워크플로우 YAML' })
  fireEvent.scroll(editor, { target: { scrollTop: 24 } })
  expect(gutter.scrollTop).toBe(24)
})

/** 줄 수가 늘어도 줄 번호 층의 노드 수가 늘지 않는다 — 줄마다 div 를 두던 때는 1000줄에 1000노드였다 */
it('workflowYamlEditor_gutterNodeCount_doesNotGrowWithLines', () => {
  const yaml = Array.from({ length: 1000 }, (_, i) => 'k' + i + ': v').join('\n')
  render(<WorkflowYamlEditor yaml={yaml} problems={[]} textareaRef={null} onChange={() => {}} readOnly={false} />)
  const gutter = screen.getByTestId('workflow-yaml-gutter')
  expect(gutter.querySelectorAll('*').length).toBeLessThanOrEqual(5)
  expect(gutter.textContent?.split('\n')).toHaveLength(1000)
})

/** 1000줄에 문제 2개 — 밑줄 층 노드 수가 줄 수가 아닌 문제 수에 비례한다 */
it('workflowYamlEditor_underlineNodeCount_proportionalToProblems', () => {
  const yaml = Array.from({ length: 1000 }, (_, i) => (i === 5 ? '' : 'k' + i + ': v')).join('\n')
  const problems = [
    { severity: 'ERROR' as const, code: 'A', message: 'a', line: 3, column: 1, nodeKey: null },
    { severity: 'WARNING' as const, code: 'B', message: 'b', line: 900, column: 1, nodeKey: null },
  ]
  render(<WorkflowYamlEditor yaml={yaml} problems={problems} textareaRef={null} onChange={() => {}} readOnly={false} />)
  const pre = screen.getByTestId('workflow-yaml-editor').querySelector('pre')!
  expect(pre.querySelectorAll('*').length).toBeLessThanOrEqual(10)
  expect(screen.getByTestId('workflow-yaml-line-3')).toHaveClass('decoration-wavy')
  expect(screen.getByTestId('workflow-yaml-line-900')).toHaveClass('decoration-wavy')
  expect(screen.queryByTestId('workflow-yaml-line-4')).toBeNull()
  // 문제 줄은 글자 한 줄, 문제 없는 구간은 줄 수 × 1.5rem 높이 — 합이 입력 줄 수와 같아야 줄이 어긋나지 않는다
  const total = Array.from(pre.children).reduce((sum, el) => {
    const height = (el as HTMLElement).style.height
    return sum + (height ? parseFloat(height) / 1.5 : 1)
  }, 0)
  expect(total).toBe(1000)
})

/** scroll 이벤트 없이 textarea 의 scrollLeft 가 줄어들어도(긴 줄이 지워지는 문서 교체) 밑줄 층 이동값이 다시 맞춰진다 */
it('workflowYamlEditor_underlineShift_resyncsWhenYamlChangesWithoutScrollEvent', () => {
  const props = { problems: [], textareaRef: null, onChange: () => {}, readOnly: false }
  const { rerender } = render(<WorkflowYamlEditor yaml={'a: ' + 'x'.repeat(300)} {...props} />)
  const editor = screen.getByRole('textbox', { name: '워크플로우 YAML' })
  const pre = screen.getByTestId('workflow-yaml-editor').querySelector('pre')!
  fireEvent.scroll(editor, { target: { scrollLeft: 120 } })
  expect(pre.style.transform).toBe('translateX(-120px)')
  // 브라우저가 짧은 문서에 맞춰 scrollLeft 를 0 으로 줄이지만 scroll 이벤트는 오지 않는 경우를 흉내 낸다
  editor.scrollLeft = 0
  rerender(<WorkflowYamlEditor yaml="a: 1" {...props} />)
  expect(pre.style.transform).toBe('translateX(0px)')
})

/**
 * WP-2549: 터치 기기(index.css 의 coarse 규칙)는 textarea 만 16px 로 올린다.
 * 밑줄 층 pre·gutter 안쪽 div 도 같이 올라야 물결 밑줄이 입력 글자와 어긋나지 않는다.
 * jsdom 은 미디어 쿼리를 계산하지 않아 클래스로 지킨다.
 */
it('workflowYamlEditor_underlineLayer_followsCoarsePointerFontSize', () => {
  render(<WorkflowYamlEditor
    yaml={'name: 테스트'}
    problems={[{ severity: 'ERROR', code: 'NODES', message: '노드를 확인하세요.', line: 1, column: 1, nodeKey: null }]}
    textareaRef={null}
    onChange={() => {}}
    readOnly={false}
  />)
  const underlinePre = screen.getByTestId('workflow-yaml-line-1').closest('pre')
  const gutterInner = screen.getByTestId('workflow-yaml-gutter').firstElementChild
  const textarea = screen.getByRole('textbox', { name: '워크플로우 YAML' })
  // 줄 번호 폭(calc(Nch + 1.5rem))은 바깥 칸의 글자 크기로 재므로 바깥 칸도 같이 올라야 한다
  for (const el of [underlinePre, gutterInner, textarea, screen.getByTestId('workflow-yaml-gutter')]) {
    expect(el).toHaveClass('text-sm', 'pointer-coarse:text-[16px]')
  }
})
