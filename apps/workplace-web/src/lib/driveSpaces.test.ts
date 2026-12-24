import { describe, expect, it } from 'vitest'

import type { DriveSpace } from '../types/drive'
import {
  canManageDriveSpace,
  driveSpaceTypeLabel,
  driveTransferNotice,
  hasDriveSpaceMembers,
  isDriveSpaceReadOnly,
  isDriveSpaceViewer,
  partitionSpaces,
  saveTargetSpaces,
  spaceDisplayName,
  transferTargetSpaces,
} from './driveSpaces'

function space(id: number, type: DriveSpace['type'], name: string): DriveSpace {
  return { id, type, name, ownerId: 1, role: 'EDITOR', archived: false, createdAt: '2026-06-01T00:00:00Z' }
}

describe('partitionSpaces', () => {
  it('CHANNEL 은 channel, 나머지는 primary 로 분리하고 순서를 보존한다', () => {
    const spaces = [
      space(1, 'PERSONAL', '내 드라이브'),
      space(2, 'CHANNEL', '마케팅'),
      space(3, 'TEAM', '디자인팀'),
      space(4, 'CHANNEL', '개발'),
    ]
    const { primary, channel } = partitionSpaces(spaces)
    expect(primary.map((s) => s.id)).toEqual([1, 3])
    expect(channel.map((s) => s.id)).toEqual([2, 4])
  })

  it('빈 입력은 빈 배열 둘을 반환한다', () => {
    expect(partitionSpaces([])).toEqual({ primary: [], channel: [] })
  })
})

describe('canManageDriveSpace — 사이드바 ⋯(이름 변경/삭제) 노출', () => {
  it('TEAM 공간 OWNER 에게만 true', () => {
    expect(canManageDriveSpace({ type: 'TEAM', role: 'OWNER' })).toBe(true)
  })

  it('TEAM 이라도 OWNER 가 아니면 false', () => {
    expect(canManageDriveSpace({ type: 'TEAM', role: 'EDITOR' })).toBe(false)
    expect(canManageDriveSpace({ type: 'TEAM', role: 'VIEWER' })).toBe(false)
  })

  it('개인·채널 공간은 OWNER 여도 false', () => {
    expect(canManageDriveSpace({ type: 'PERSONAL', role: 'OWNER' })).toBe(false)
    expect(canManageDriveSpace({ type: 'CHANNEL', role: 'OWNER' })).toBe(false)
  })
})

describe('driveSpaceTypeLabel (WP-522)', () => {
  it('space 유형을 한국어로 표기한다', () => {
    expect(driveSpaceTypeLabel('PERSONAL')).toBe('개인')
    expect(driveSpaceTypeLabel('TEAM')).toBe('팀')
    expect(driveSpaceTypeLabel('CHANNEL')).toBe('채널')
  })
})

describe('hasDriveSpaceMembers — 사이드바 ⋯ 「멤버」 노출(WP-582)', () => {
  it('팀 공간이면 보인다 — 역할은 보지 않는다(명단은 모든 멤버가 본다)', () => {
    expect(hasDriveSpaceMembers({ type: 'TEAM' })).toBe(true)
  })

  it('개인·채널 공간에는 없다', () => {
    expect(hasDriveSpaceMembers({ type: 'PERSONAL' })).toBe(false)
    expect(hasDriveSpaceMembers({ type: 'CHANNEL' })).toBe(false)
  })
})

describe('isDriveSpaceReadOnly·isDriveSpaceViewer(WP-582)', () => {
  it('보기 전용 역할이면 읽기 전용이고 viewer', () => {
    expect(isDriveSpaceReadOnly({ archived: false, role: 'VIEWER' })).toBe(true)
    expect(isDriveSpaceViewer({ role: 'VIEWER' })).toBe(true)
  })

  it('보관된 공간은 편집자여도 읽기 전용이지만 viewer 는 아니다(공유 링크 끊기는 허용)', () => {
    expect(isDriveSpaceReadOnly({ archived: true, role: 'EDITOR' })).toBe(true)
    expect(isDriveSpaceViewer({ role: 'EDITOR' })).toBe(false)
  })

  it('보관되지 않은 공간의 소유자·편집자는 쓸 수 있다', () => {
    expect(isDriveSpaceReadOnly({ archived: false, role: 'OWNER' })).toBe(false)
    expect(isDriveSpaceReadOnly({ archived: false, role: 'EDITOR' })).toBe(false)
  })

  it('공간 정보가 오기 전(null)엔 막지 않는다 — 기존 보관 판정과 같은 폴백', () => {
    expect(isDriveSpaceReadOnly(null)).toBe(false)
    expect(isDriveSpaceViewer(null)).toBe(false)
  })
})

describe('spaceDisplayName', () => {
  it('개인 공간은 서버 이름과 상관없이 「내 드라이브」, 그 밖은 서버 이름', () => {
    expect(spaceDisplayName(space(1, 'PERSONAL', '홍길동'))).toBe('내 드라이브')
    expect(spaceDisplayName(space(2, 'TEAM', '개발팀'))).toBe('개발팀')
    expect(spaceDisplayName(space(3, 'CHANNEL', '#general'))).toBe('#general')
  })
})

describe('saveTargetSpaces', () => {
  it('채널·읽기 전용(보관·보기 전용)을 빼고 개인·팀 그룹으로 나눠 입력 순서로 돌려준다', () => {
    const spaces: DriveSpace[] = [
      space(1, 'TEAM', '마케팅'),
      space(2, 'CHANNEL', '채널'),
      space(3, 'PERSONAL', '내 드라이브'),
      { ...space(4, 'TEAM', '보관'), archived: true },
      { ...space(5, 'TEAM', '보기'), role: 'VIEWER' },
    ]
    const { personal, team, all } = saveTargetSpaces(spaces)
    expect(personal.map((s) => s.id)).toEqual([3])
    expect(team.map((s) => s.id)).toEqual([1])
    // all = 개인 뒤에 팀
    expect(all.map((s) => s.id)).toEqual([3, 1])
  })

  it('TEAM 이 아닌 공유 공간 유형도 PERSONAL·CHANNEL 이 아니면 팀 그룹에 넣는다', () => {
    const odd = { ...space(8, 'TEAM', '기타'), type: 'PROJECT' as unknown as DriveSpace['type'] }
    expect(saveTargetSpaces([odd]).team.map((s) => s.id)).toEqual([8])
  })
})

describe('transferTargetSpaces — 이동·복사 창의 공간 후보(WP-3318)', () => {
  const spaces: DriveSpace[] = [
    space(1, 'CHANNEL', '개발'),
    space(2, 'TEAM', '마케팅'),
    { ...space(3, 'PERSONAL', '홍길동'), role: 'OWNER' },
    { ...space(4, 'TEAM', '보관'), archived: true },
    { ...space(5, 'TEAM', '보기'), role: 'VIEWER' },
    { ...space(6, 'CHANNEL', '보관 채널'), archived: true },
    space(7, 'TEAM', '디자인'),
  ]

  it('보관·보기 전용을 빼고 채널까지 입력 순서대로 돌려준다', () => {
    expect(transferTargetSpaces(spaces, 2).map((s) => s.id)).toEqual([1, 2, 3, 7])
  })

  it('원본 공간은 보관·보기 전용이어도 늘 들어 있다', () => {
    expect(transferTargetSpaces(spaces, 5).map((s) => s.id)).toEqual([1, 2, 3, 5, 7])
    expect(transferTargetSpaces(spaces, 6).map((s) => s.id)).toEqual([1, 2, 3, 6, 7])
  })
})

describe('driveTransferNotice — 다른 공간 안내 문구(WP-3318)', () => {
  const team = { type: 'TEAM' as const, name: '교육사업팀' }
  const head = '「교육사업팀」 멤버가 볼 수 있게 됩니다.'
  const move = (links: Parameters<typeof driveTransferNotice>[0]['links']) =>
    driveTransferNotice({ action: 'move', target: team, links })

  it('첫 줄 — 개인은 나만, 팀·채널은 공간 멤버', () => {
    expect(
      driveTransferNotice({ action: 'copy', target: { type: 'PERSONAL', name: '홍길동' }, links: undefined }),
    ).toEqual(['나만 볼 수 있게 됩니다.'])
    expect(
      driveTransferNotice({ action: 'copy', target: { type: 'CHANNEL', name: '#general' }, links: undefined }),
    ).toEqual(['「#general」 멤버가 볼 수 있게 됩니다.'])
  })

  it('이동 — 끊기는 링크 종류에 따른 둘째 줄', () => {
    expect(move({ external: 2, internal: 0 })).toEqual([head, '외부 공유 링크 2개가 끊깁니다.'])
    expect(move({ external: 2, internal: 1 })).toEqual([head, '외부 공유 링크 2개, 사내 공유 링크 1개가 끊깁니다.'])
    expect(move({ external: 0, internal: 1 })).toEqual([head, '사내 공유 링크 1개가 끊깁니다.'])
    expect(move('failed')).toEqual([head, '공유 링크가 있으면 끊깁니다.'])
  })

  it('이동 — 링크가 없거나 아직 모르면 첫 줄만', () => {
    expect(move({ external: 0, internal: 0 })).toEqual([head])
    expect(move(undefined)).toEqual([head])
  })

  it('복사는 링크 수·조회 실패와 상관없이 첫 줄만', () => {
    expect(driveTransferNotice({ action: 'copy', target: team, links: { external: 2, internal: 1 } })).toEqual([head])
    expect(driveTransferNotice({ action: 'copy', target: team, links: 'failed' })).toEqual([head])
  })
})
