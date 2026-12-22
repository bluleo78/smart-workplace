// @vitest-environment jsdom
// WP-3153: 앱별 마지막 위치 복원 주소 정규화·저장 테스트
import { beforeEach, describe, expect, test } from 'vitest'

import {
  clearAppLastLocation,
  lastLocationAppForRailHref,
  readAppLastLocation,
  restorableLocation,
  writeAppLastLocation,
} from './appLastLocation'
import { userScopedKey } from './userScopedKey'

/** [입력 pathname+search, 기대 결과(app,path) 또는 null] */
const cases: Array<[string, { app: string; path: string } | null]> = [
  ['/projects', { app: 'work', path: '/projects' }],
  ['/issues', { app: 'work', path: '/issues' }],
  ['/me/tasks/assigned', { app: 'work', path: '/me/tasks/assigned' }],
  ['/me/tasks', null],
  ['/me/ai-tasks', { app: 'work', path: '/me/ai-tasks' }],
  ['/projects/WP', { app: 'work', path: '/projects/WP' }],
  ['/projects/WP/', { app: 'work', path: '/projects/WP' }],
  ['/projects/WP/issues', { app: 'work', path: '/projects/WP/issues' }],
  ['/projects/WP/overview', { app: 'work', path: '/projects/WP/overview' }],
  ['/projects/WP/notes', { app: 'work', path: '/projects/WP/notes' }],
  ['/projects/WP/timeline', { app: 'work', path: '/projects/WP/timeline' }],
  ['/projects/WP/cycles', { app: 'work', path: '/projects/WP/cycles' }],
  ['/projects/WP/workflow', { app: 'work', path: '/projects/WP/workflow' }],
  ['/projects/WP/versions', { app: 'work', path: '/projects/WP/versions' }],
  ['/projects/WP/notes/77', { app: 'work', path: '/projects/WP/notes' }],
  ['/projects/WP/issues/12', { app: 'work', path: '/projects/WP' }],
  ['/projects/WP/settings', { app: 'work', path: '/projects/WP' }],
  ['/projects/WP/cycles/3', { app: 'work', path: '/projects/WP' }],
  ['/projects/WP/versions/4', { app: 'work', path: '/projects/WP' }],
  ['/projects/WP/issues?status=open', { app: 'work', path: '/projects/WP/issues' }],
  ['/chat', { app: 'chat', path: '/chat' }],
  ['/chat/channels/12?thread=5', { app: 'chat', path: '/chat/channels/12' }],
  ['/chat/dms/34', { app: 'chat', path: '/chat/dms/34' }],
  ['/chat/threads/inbox', { app: 'chat', path: '/chat/threads/inbox' }],
  ['/chat/new', null],
  ['/chat/dms/self', null],
  ['/chat/channels/abc', null],
  ['/chat/channels/0', null],
  ['/mail', null],
  ['/mail/3?box=5&unread=true&messageId=9', { app: 'mail', path: '/mail/3?box=5&unread=true' }],
  ['/mail/3', { app: 'mail', path: '/mail/3' }],
  ['/mail/x', null],
  ['/drive', null],
  ['/drive/spaces/5?folderId=88&preview=1', { app: 'drive', path: '/drive/spaces/5?folderId=88' }],
  ['/drive/spaces/5?folderId=abc', { app: 'drive', path: '/drive/spaces/5' }],
  ['/drive/recent', { app: 'drive', path: '/drive/recent' }],
  ['/drive/starred', { app: 'drive', path: '/drive/starred' }],
  ['/drive/shared', { app: 'drive', path: '/drive/shared' }],
  ['/drive/attachments', { app: 'drive', path: '/drive/attachments' }],
  ['/drive/shared/abc', { app: 'drive', path: '/drive/shared' }],
  ['/drive/m365/drives/d1/items/i1', { app: 'drive', path: '/drive/m365/drives/d1/items/i1' }],
  ['/drive/m365/drives/d1', { app: 'drive', path: '/drive/m365/drives/d1' }],
  ['/drive/m365/drives/d1/files/i1', null],
  ['/wiki/1', null],
  ['/calendar', null],
  ['/', null],
]

describe('restorableLocation', () => {
  test.each(cases)('%s', (input, expected) => {
    const q = input.indexOf('?')
    const pathname = q < 0 ? input : input.slice(0, q)
    const search = q < 0 ? '' : input.slice(q)
    expect(restorableLocation(pathname, search)).toEqual(expected)
  })
})

describe('lastLocationAppForRailHref', () => {
  test.each([
    ['/projects', 'work'],
    ['/chat', 'chat'],
    ['/mail', 'mail'],
    ['/drive', 'drive'],
    ['/calendar', null],
  ])('%s', (href, expected) => {
    expect(lastLocationAppForRailHref(href)).toBe(expected)
  })
})

describe('저장·읽기', () => {
  const A = { userId: 1, tenantId: 1 }
  const B = { userId: 2, tenantId: 1 }
  const C = { userId: 1, tenantId: 2 }
  beforeEach(() => localStorage.clear())

  test('주인별로 분리된다', () => {
    writeAppLastLocation('chat', A, '/chat/dms/34')
    expect(readAppLastLocation('chat', A)).toBe('/chat/dms/34')
    expect(readAppLastLocation('chat', B)).toBeNull()
    expect(readAppLastLocation('chat', C)).toBeNull()
  })

  test('clear 뒤에는 null', () => {
    writeAppLastLocation('chat', A, '/chat/dms/34')
    clearAppLastLocation('chat', A)
    expect(readAppLastLocation('chat', A)).toBeNull()
  })

  test('손상값·다른 앱 값은 null', () => {
    const key = userScopedKey('app.lastLocation.chat', A)
    localStorage.setItem(key, 'javascript:alert(1)')
    expect(readAppLastLocation('chat', A)).toBeNull()
    localStorage.setItem(key, '/wiki/1')
    expect(readAppLastLocation('chat', A)).toBeNull()
    localStorage.setItem(key, '/mail/3')
    expect(readAppLastLocation('chat', A)).toBeNull()
  })
})
