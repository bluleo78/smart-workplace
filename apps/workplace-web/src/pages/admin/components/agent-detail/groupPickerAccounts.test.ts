// 계정 고르기 창의 그룹 나누기(WP-2905) — 소제목이 붙는 때·순서·빈 구간 생략.
import { expect, test } from 'vitest'

import { createAccount } from '@/test/kits/admin/agentAccounts'
import type { AgentAccountGroup } from '@/types/agentAccount'

import { groupPickerAccounts } from './groupPickerAccounts'

const acc = (id: number, groupId: number | null) => createAccount({ id, label: `계정${id}`, groupId })
const G = (id: number, name: string): AgentAccountGroup => ({ id, name, sortOrder: id })

test('noGroups_singleSectionWithoutName', () => {
  const accounts = [acc(1, null), acc(2, null)]
  expect(groupPickerAccounts(accounts, [])).toEqual([{ groupId: null, name: null, accounts }])
})

test('skipsGroupsWithoutFittingAccounts', () => {
  // 보안 그룹의 계정은 이 방식에 맞지 않아 이미 걸러졌다 — 빈 그룹은 소제목도 두지 않는다.
  const sections = groupPickerAccounts([acc(1, 1)], [G(1, '개발'), G(2, '보안')])
  expect(sections.map((s) => s.name)).toEqual(['개발'])
})

test('ungroupedLastWithName_whenGroupsExist', () => {
  const sections = groupPickerAccounts([acc(1, null), acc(2, 2), acc(3, 1)], [G(1, '개발'), G(2, '보안')])
  expect(sections.map((s) => [s.groupId, s.name, s.accounts.map((a) => a.id)])).toEqual([
    [1, '개발', [3]],
    [2, '보안', [2]],
    [null, '그룹 없음', [1]],
  ])
})

test('keepsServerOrderWithinGroup', () => {
  const sections = groupPickerAccounts([acc(5, 1), acc(2, 1), acc(9, 1)], [G(1, '개발')])
  expect(sections[0].accounts.map((a) => a.id)).toEqual([5, 2, 9])
})

test('unknownGroupId_fallsIntoUngrouped', () => {
  const sections = groupPickerAccounts([acc(1, 77)], [G(1, '개발')])
  expect(sections.map((s) => [s.name, s.accounts.map((a) => a.id)])).toEqual([['그룹 없음', [1]]])
})
