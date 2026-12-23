// 모바일 앱 레지스트리 테스트 — 앱 목록의 순서와 아이콘이 데스크톱 레일과 어긋나지 않게 고정(WP-3303).
import { expect, test } from 'vitest'

import { RAIL_MODULES } from '@/components/layout/appRailModules'

import { ALL_TAB_IDS, MOBILE_TABS } from './tabs'

test('모바일 앱 목록은 데스크톱 레일과 순서·아이콘이 같다(WP-3303)', () => {
  expect(ALL_TAB_IDS).toEqual(['home', 'chat', 'mail', 'calendar', 'tasks', 'approval', 'drive', 'wiki', 'board', 'contacts', 'notifications'])
  // 앱 이름(label)은 다른 곳이 있어(채팅/대화 등) 아이콘으로 맞춘다. 알림은 레일 표에, 설정은 이 표에 없다.
  const mobileIcons = ALL_TAB_IDS.filter((id) => id !== 'notifications').map((id) => MOBILE_TABS[id].icon)
  const railIcons = RAIL_MODULES.filter((m) => m.href !== '/settings/profile').map((m) => m.icon)
  expect(mobileIcons).toEqual(railIcons)
})
