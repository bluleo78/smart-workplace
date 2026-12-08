// 유형 라벨·아이콘 매핑 — INITIATIVE 추가분(WP-2511).
import { expect, test } from 'vitest'

import { ISSUE_TYPE_ICONS } from './issueTypeIcons'
import { getIssueTypeLabel } from './issueTypeLabels'

test('INITIATIVE 라벨은 이니셔티브', () => expect(getIssueTypeLabel('INITIATIVE')).toBe('이니셔티브'))
test('Layers 아이콘이 매핑돼 있다', () => expect(ISSUE_TYPE_ICONS.Layers).toBeDefined())
