import { describe, expect, it } from 'vitest'

import { runsNodeFromParam, workflowTabSearch } from './workflowView'

describe('workflowTabSearch', () => {
  const base = new URLSearchParams('workflow=7&view=runs&run=3&runsView=graph')

  it('workflowTabSearch_runsLinkKeepsWorkflowAndClearsRunsView', () => {
    const next = workflowTabSearch(base, { view: 'runs', run: '9' })
    expect(next.get('workflow')).toBe('7')
    expect(next.get('view')).toBe('runs')
    expect(next.get('run')).toBe('9')
    expect(next.has('runsView')).toBe(false)
  })

  it('workflowTabSearch_runNullDropsRun', () => {
    const next = workflowTabSearch(base, { view: 'runs', run: null })
    expect(next.has('run')).toBe(false)
    expect(next.get('workflow')).toBe('7')
  })

  it('workflowTabSearch_leavingRunsClearsRunState', () => {
    const next = workflowTabSearch(base, { view: 'yaml' })
    expect(next.get('view')).toBe('yaml')
    expect(next.has('run')).toBe(false)
    expect(next.has('runsView')).toBe(false)
    expect(next.get('workflow')).toBe('7')
  })

  it('workflowTabSearch_switchingToRunsKeepsRunButDropsOldRunsView', () => {
    const next = workflowTabSearch(new URLSearchParams('view=graph&run=3&runsView=graph'), { view: 'runs' })
    expect(next.get('run')).toBe('3')
    expect(next.has('runsView')).toBe(false)
  })
})

describe('workflowTabSearch node(WP-2179)', () => {
  it('setsAndDropsNode', () => {
    const base = new URLSearchParams('workflow=7&view=runs')
    const withNode = workflowTabSearch(base, { node: 'develop' })
    expect(withNode.get('node')).toBe('develop')
    expect(workflowTabSearch(withNode, { node: null }).has('node')).toBe(false)
  })

  it('leavingRunsDropsNode', () => {
    const next = workflowTabSearch(new URLSearchParams('view=runs&node=develop'), { view: 'graph' })
    expect(next.has('node')).toBe(false)
  })

  // 리뷰 #3 — 게시본에 없는 키도 그대로 거른다(서버는 어떤 노드 키든 받는다). 빈 값만 null
  it('runsNodeFromParam_keepsAnyKey_emptyIsNull', () => {
    expect(runsNodeFromParam(new URLSearchParams('node=nope'))).toBe('nope')
    expect(runsNodeFromParam(new URLSearchParams('node=develop'))).toBe('develop')
    expect(runsNodeFromParam(new URLSearchParams('node='))).toBeNull()
    expect(runsNodeFromParam(new URLSearchParams(''))).toBeNull()
  })

})
