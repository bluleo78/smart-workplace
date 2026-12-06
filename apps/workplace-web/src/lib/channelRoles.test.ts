// 채널 역할 선택지 단위 테스트(WP-412) — 이전 E2E chat-members(AGENT 역할 select 에 OWNER 없음, #598)를 대체.
import { describe, expect, it } from 'vitest'

import type { ChannelRole } from '@/types/messaging'

import { assignableChannelRoles, canJoinChannel, canManageChannel, channelRoleLabel } from './channelRoles'

describe('assignableChannelRoles', () => {
  it('사람은 OWNER·ADMIN·MEMBER 모두(active 가 없으면 활성으로 본다)', () => {
    expect(assignableChannelRoles({ kind: 'HUMAN', role: 'MEMBER' })).toEqual(['OWNER', 'ADMIN', 'MEMBER'])
  })
  it('AGENT(AI 봇)는 OWNER 로 지정할 수 없다', () => {
    expect(assignableChannelRoles({ kind: 'AGENT', role: 'MEMBER' })).toEqual(['ADMIN', 'MEMBER'])
  })
  it('정지된 사람은 OWNER 로 지정할 수 없다(WP-1131)', () => {
    expect(assignableChannelRoles({ kind: 'HUMAN', role: 'ADMIN', active: false })).toEqual(['ADMIN', 'MEMBER'])
  })
  it('지금 역할은 걸러져도 남긴다 — 정지된 소유자의 select 가 「관리자」로 보이지 않게(WP-1131)', () => {
    expect(assignableChannelRoles({ kind: 'HUMAN', role: 'OWNER', active: false })).toEqual(['OWNER', 'ADMIN', 'MEMBER'])
  })
})

describe('channelRoleLabel', () => {
  it('역할을 한국어 이름으로, 모르는 역할은 코드 그대로(WP-1131)', () => {
    expect(['OWNER', 'ADMIN', 'MEMBER'].map((r) => channelRoleLabel(r as ChannelRole))).toEqual(['소유자', '관리자', '멤버'])
    expect(channelRoleLabel('GUEST' as ChannelRole)).toBe('GUEST')
  })
})

// WP-1859: 헤더·멤버 패널·빈 채널 「멤버 초대」가 같은 관리 권한 규칙을 쓴다.
describe('canManageChannel', () => {
  it('OWNER·ADMIN 은 관리할 수 있다', () => {
    expect(canManageChannel('OWNER')).toBe(true)
    expect(canManageChannel('ADMIN')).toBe(true)
  })
  it('MEMBER·비멤버(null·undefined)는 관리할 수 없다', () => {
    expect(canManageChannel('MEMBER')).toBe(false)
    expect(canManageChannel(null)).toBe(false)
    expect(canManageChannel(undefined)).toBe(false)
  })
})

describe('canJoinChannel', () => {
  it('공개·미보관 채널의 비멤버만 참여할 수 있다(WP-2453)', () => {
    expect(canJoinChannel({ member: false, visibility: 'PUBLIC', archived: false })).toBe(true)
  })
  it('이미 멤버면, 비공개면, 보관됐으면 참여할 수 없다', () => {
    expect(canJoinChannel({ member: true, visibility: 'PUBLIC', archived: false })).toBe(false)
    expect(canJoinChannel({ member: false, visibility: 'PRIVATE', archived: false })).toBe(false)
    expect(canJoinChannel({ member: false, visibility: 'PUBLIC', archived: true })).toBe(false)
  })
})
