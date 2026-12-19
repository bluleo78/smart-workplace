// AI 실행(WP-1245) 화면 판정 순수 함수 — 실행 방식 구분·상태 알약·자원 표기·위치 라벨.
import { describe, expect, test } from 'vitest'

import { CLAUDE_TEMPLATE, createLocation, DEFAULT_TEMPLATE } from '../test/kits/admin/agentRuntime'
import {
  configWithDefaults,
  connectionPill,
  formatMemory,
  formatUptime,
  freeSeats,
  isOffStatus,
  isPodUp,
  isRunningStatus,
  locationDeleteBlockReason,
  locationOptionLabel,
  metricsUnavailable,
  parseMemoryQuantity,
  reportStale,
  runtimeNotice,
  shortRuntimeNotice,
  statusDetail,
  statusPill,
  usageLine,
  workingReportStale,
  workResourceText,
} from './agentRuntimeStatus'

describe('statusPill — 상태 알약', () => {
  test.each([
    ['OFF', null, '종료됨', 'inactive'],
    // WP-3056: 끊긴 실행 위치에서 끈 AI — OFF 와 같은 문구, 정지를 확인 못 했다는 뜻으로 주황(warning). 「시작 중」으로 빠지지 않는다.
    ['OFF_UNCONFIRMED', null, '종료됨', 'warning'],
    ['STARTING', null, '시작 중', 'info'],
    ['STOPPING', null, '종료 중', 'inactive'],
    ['FAILED', null, '오류', 'error'],
  ] as const)('%s 는 AI 보고와 무관하게 %s', (status, state, label, type) => {
    expect(statusPill(status, state)).toEqual({ label, type })
    // 켜짐 계열이 아니면 AI 가 보고한 일 상태가 있어도 무시한다.
    expect(statusPill(status, 'WORKING')).toEqual({ label, type })
  })
  test.each(['RUNNING', 'APPLY_PENDING'] as const)('%s 는 AI 가 보고한 일 상태로 나뉜다', (status) => {
    expect(statusPill(status, 'WORKING')).toEqual({ label: '작업 중', type: 'active' })
    expect(statusPill(status, 'IDLE')).toEqual({ label: '대기 중', type: 'active' })
    expect(statusPill(status, 'BLOCKED')).toEqual({ label: '차단됨', type: 'warning' })
  })
  test('실행 중인데 아직 보고가 없으면 시작 중', () => {
    expect(statusPill('RUNNING', null)).toEqual({ label: '시작 중', type: 'info' })
    expect(statusPill('RUNNING', undefined)).toEqual({ label: '시작 중', type: 'info' })
  })
})

// 무소식 경고(WP-3006) — 작업 중인데 마지막 진행 보고가 2시간 넘게 없으면 알약이 warning, 라벨은 그대로.
describe('statusPill — 무소식 경고', () => {
  const NOW = new Date('2026-11-02T03:00:00Z')
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
  const H = 3_600_000

  test.each(['RUNNING', 'APPLY_PENDING'] as const)('%s 작업 중이고 11시간 전 보고면 warning(라벨은 작업 중)', (status) => {
    expect(statusPill(status, 'WORKING', ago(11 * H), NOW)).toEqual({ label: '작업 중', type: 'warning' })
  })
  test('6분 전 보고면 지금처럼 active', () => {
    expect(statusPill('RUNNING', 'WORKING', ago(6 * 60_000), NOW)).toEqual({ label: '작업 중', type: 'active' })
  })
  test('보고 시각이 없으면 active', () => {
    expect(statusPill('RUNNING', 'WORKING', null, NOW)).toEqual({ label: '작업 중', type: 'active' })
    expect(statusPill('RUNNING', 'WORKING', undefined, NOW)).toEqual({ label: '작업 중', type: 'active' })
  })
  test('대기 중은 오래된 보고여도 경고가 아니다', () => {
    expect(statusPill('RUNNING', 'IDLE', ago(11 * H), NOW)).toEqual({ label: '대기 중', type: 'active' })
  })
  test('reportStale — 정확히 2시간은 아니고 넘어야 경고, 없거나 해석 못 하면 false', () => {
    expect(reportStale(ago(2 * H), NOW)).toBe(false)
    expect(reportStale(ago(2 * H + 1), NOW)).toBe(true)
    expect(reportStale(null, NOW)).toBe(false)
    expect(reportStale('not-a-date', NOW)).toBe(false)
  })

  test('workingReportStale — 실행 중 + 작업 중 + 2시간 넘게 무소식일 때만 true (알약·글자색 공용)', () => {
    expect(workingReportStale('RUNNING', 'WORKING', ago(3 * H), NOW)).toBe(true)
    expect(workingReportStale('APPLY_PENDING', 'WORKING', ago(3 * H), NOW)).toBe(true)
    expect(workingReportStale('RUNNING', 'WORKING', ago(10 * 60_000), NOW)).toBe(false)
    expect(workingReportStale('RUNNING', 'IDLE', ago(11 * H), NOW)).toBe(false)
    expect(workingReportStale('RUNNING', 'BLOCKED', ago(11 * H), NOW)).toBe(false)
    expect(workingReportStale('RUNNING', null, ago(11 * H), NOW)).toBe(false)
    expect(workingReportStale('OFF', 'WORKING', ago(11 * H), NOW)).toBe(false)
  })
})

test('isRunningStatus — 켜는 중·켜짐·적용 대기만 켜진 상태', () => {
  expect(['STARTING', 'RUNNING', 'APPLY_PENDING'].every((s) => isRunningStatus(s as never))).toBe(true)
  expect(['OFF', 'OFF_UNCONFIRMED', 'STOPPING', 'FAILED'].some((s) => isRunningStatus(s as never))).toBe(false)
})

test('isOffStatus — 종료됨과 정지 확인 못 한 종료만 꺼진 상태 (WP-3056)', () => {
  expect(['OFF', 'OFF_UNCONFIRMED'].every((s) => isOffStatus(s as never))).toBe(true)
  expect(['STOPPING', 'STARTING', 'RUNNING', 'FAILED'].some((s) => isOffStatus(s as never))).toBe(false)
})

// TZ 전제: vitest 는 TZ=Asia/Seoul 고정이라(vitest.config.ts) 로컬 시각 == KST 다 — now·기대 문구(「12:30」)는 그 전제로 만든다.
describe('statusDetail — 상태 옆 한 줄', () => {
  const base = { status: 'RUNNING', agentState: null, agentIssueKey: null, agentNextCheckAt: null, message: null } as const
  test('실패면 사유(없으면 null)', () => {
    expect(statusDetail({ ...base, status: 'FAILED', message: 'ImagePullBackOff' })).toEqual({ kind: 'error', text: 'ImagePullBackOff' })
    expect(statusDetail({ ...base, status: 'FAILED', message: '' })).toBeNull()
    expect(statusDetail({ ...base, status: 'FAILED', message: null })).toBeNull()
  })
  test('종료됨·종료 중·시작 중에는 보일 것이 없다', () => {
    for (const status of ['OFF', 'STOPPING', 'STARTING'] as const) {
      expect(statusDetail({ ...base, status, agentState: 'WORKING', agentIssueKey: 'WD-1' })).toBeNull()
    }
  })
  test('정지 확인 못 한 종료(OFF_UNCONFIRMED)는 서버가 준 사유를 한 줄로, 사유가 없으면 null (WP-3056)', () => {
    expect(statusDetail({ ...base, status: 'OFF_UNCONFIRMED', message: '실행 위치 연결 끊김 — 정지 확인 못 함' })).toEqual({
      kind: 'note',
      text: '실행 위치 연결 끊김 — 정지 확인 못 함',
    })
    expect(statusDetail({ ...base, status: 'OFF_UNCONFIRMED', message: null })).toBeNull()
  })
  test('작업 중·차단됨이면 이슈 키, 키가 없으면 null', () => {
    expect(statusDetail({ ...base, agentState: 'WORKING', agentIssueKey: 'WD-319' })).toEqual({ kind: 'issue', text: 'WD-319', keys: ['WD-319'] })
    expect(statusDetail({ ...base, status: 'APPLY_PENDING', agentState: 'BLOCKED', agentIssueKey: 'WP-1203' })).toEqual({ kind: 'issue', text: 'WP-1203', keys: ['WP-1203'] })
    expect(statusDetail({ ...base, agentState: 'WORKING' })).toBeNull()
  })
  test('여러 칸이 일하면 첫 키 외 n건으로 줄이고 keys 에 모두 담는다 (WP-1409)', () => {
    expect(statusDetail({ ...base, agentState: 'WORKING', agentIssueKeys: ['HR-2', 'WP-1'] })).toEqual({
      kind: 'issue',
      text: 'HR-2 외 1건',
      keys: ['HR-2', 'WP-1'],
    })
    expect(statusDetail({ ...base, agentState: 'WORKING', agentIssueKeys: ['A-1', 'B-2', 'C-3'] })?.text).toBe('A-1 외 2건')
  })
  test('agentIssueKeys 가 비면 옛 서버 응답처럼 agentIssueKey 하나로 본다 (WP-1409)', () => {
    expect(statusDetail({ ...base, agentState: 'WORKING', agentIssueKeys: [], agentIssueKey: 'WD-1' })).toEqual({
      kind: 'issue',
      text: 'WD-1',
      keys: ['WD-1'],
    })
  })
  test('대기면 「다음 확인 HH:mm」(KST), 시각이 없으면 null', () => {
    expect(statusDetail({ ...base, agentState: 'IDLE', agentNextCheckAt: '2026-11-02T03:30:00Z', now: new Date(2026, 10, 2, 12, 0) })).toEqual({ kind: 'nextCheck', text: '다음 확인 12:30' })
    expect(statusDetail({ ...base, agentState: 'IDLE' })).toBeNull()
  })
  test('다음 확인 — 내일이면 날짜를 함께(WP-2797)', () => {
    const now = new Date(2026, 11, 13, 20, 0)
    expect(statusDetail({ ...base, agentState: 'IDLE', agentNextCheckAt: '2026-12-14T00:30:00+09:00', now }))
      .toEqual({ kind: 'nextCheck', text: '다음 확인 내일 00:30' })
    expect(statusDetail({ ...base, agentState: 'IDLE', agentNextCheckAt: '2026-12-15T09:00:00+09:00', now }))
      .toEqual({ kind: 'nextCheck', text: '다음 확인 12/15(화) 09:00' })
  })
  test('보고가 없으면 null', () => {
    expect(statusDetail(base)).toBeNull()
  })
})

describe('자원 표기', () => {
  test('parseMemoryQuantity — 이진·십진 단위와 접미사 없는 바이트', () => {
    expect(parseMemoryQuantity('8Gi')).toBe(8 * 1024 ** 3)
    expect(parseMemoryQuantity('512Mi')).toBe(512 * 1024 ** 2)
    expect(parseMemoryQuantity('1Ki')).toBe(1024)
    expect(parseMemoryQuantity('2Ti')).toBe(2 * 1024 ** 4)
    expect(parseMemoryQuantity('16G')).toBe(16e9)
    expect(parseMemoryQuantity('5M')).toBe(5e6)
    expect(parseMemoryQuantity('3K')).toBe(3e3)
    expect(parseMemoryQuantity('1T')).toBe(1e12)
    expect(parseMemoryQuantity('1.5Gi')).toBe(1.5 * 1024 ** 3)
    expect(parseMemoryQuantity('1048576')).toBe(1048576)
    expect(parseMemoryQuantity(' 8Gi ')).toBe(8 * 1024 ** 3)
  })
  test('parseMemoryQuantity — 해석 못 하면 null', () => {
    expect(parseMemoryQuantity('abc')).toBeNull()
    expect(parseMemoryQuantity('8GB')).toBeNull()
    expect(parseMemoryQuantity('')).toBeNull()
    expect(parseMemoryQuantity(null)).toBeNull()
    expect(parseMemoryQuantity(undefined)).toBeNull()
  })
  test('formatMemory — 상한을 알면 「사용 / 상한 GiB」, 모르면 사용량만, 값이 없으면 -', () => {
    expect(formatMemory(3 * 1024 ** 3, '16Gi')).toBe('3.0 / 16 GiB')
    expect(formatMemory(3 * 1024 ** 3, null)).toBe('3.0 GiB')
    expect(formatMemory(3 * 1024 ** 3, '이상한값')).toBe('3.0 GiB')
    expect(formatMemory(null, '16Gi')).toBe('-')
  })
})

describe('formatUptime — 켜진 시간', () => {
  const now = new Date('2026-11-02T12:00:00Z')
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString()
  test('시작 시각이 없거나 무효이거나 미래면 -', () => {
    expect(formatUptime(null, now)).toBe('-')
    expect(formatUptime(undefined, now)).toBe('-')
    expect(formatUptime('not-a-date', now)).toBe('-')
    expect(formatUptime(ago(-5), now)).toBe('-')
  })
  test('1분 미만·분·시간·일 단위', () => {
    expect(formatUptime(ago(0.5), now)).toBe('1분 미만')
    expect(formatUptime(ago(8), now)).toBe('8분')
    expect(formatUptime(ago(72), now)).toBe('1시간 12분')
    expect(formatUptime(ago(120), now)).toBe('2시간')
    expect(formatUptime(ago(26 * 60), now)).toBe('1일 2시간')
    expect(formatUptime(ago(48 * 60), now)).toBe('2일')
  })
})

test('configWithDefaults — 저장값이 먼저, 없으면 기본값, 기본값도 없으면 칸을 비운다', () => {
  expect(configWithDefaults(CLAUDE_TEMPLATE, undefined)).toEqual({ model: 'opus', effort: 'high', queue: 'AI 개발팀' })
  expect(configWithDefaults(CLAUDE_TEMPLATE, { model: 'sonnet' })).toEqual({ model: 'sonnet', effort: 'high', queue: 'AI 개발팀' })
  // 저장된 빈 문자열도 값이다(기본값으로 되돌리지 않는다).
  expect(configWithDefaults(CLAUDE_TEMPLATE, { queue: '' })).toEqual({ model: 'opus', effort: 'high', queue: '' })
  const noDefault = { ...CLAUDE_TEMPLATE, config: [{ ...CLAUDE_TEMPLATE.config.find((f) => f.key === 'queue')!, default: null }] }
  expect(configWithDefaults(noDefault, undefined)).toEqual({})
  expect(configWithDefaults(DEFAULT_TEMPLATE, { x: 'y' })).toEqual({})
})

test('connectionPill — 연결됨·끊김·설치 대기', () => {
  expect(connectionPill('CONNECTED')).toEqual({ label: '연결됨', type: 'active' })
  expect(connectionPill('DISCONNECTED')).toEqual({ label: '끊김', type: 'error' })
  expect(connectionPill('PENDING')).toEqual({ label: '설치 대기', type: 'pending' })
})

test('freeSeats — 남은 자리는 0 아래로 내려가지 않는다', () => {
  expect(freeSeats({ capacity: 4, used: 3 })).toBe(1)
  expect(freeSeats({ capacity: 2, used: 2 })).toBe(0)
  expect(freeSeats({ capacity: 2, used: 5 })).toBe(0)
})

test('locationOptionLabel — 기본이면 (기본) 표시, 더 띄울 수 있는 AI 수 포함', () => {
  expect(locationOptionLabel(createLocation())).toBe('운영 (기본) · 1명 더 띄울 수 있음')
  expect(locationOptionLabel(createLocation({ name: 'PoC', isDefault: false, capacity: 2, used: 0 }))).toBe('PoC · 2명 더 띄울 수 있음')
})

describe('locationDeleteBlockReason — 실행 환경을 지울 수 없는 이유', () => {
  test('기본 실행 환경은 쓰는 설정이 없어도 막는다', () => {
    expect(locationDeleteBlockReason({ isDefault: true, settingCount: 0 })).toBe('기본 실행 환경은 지울 수 없습니다')
  })
  test('쓰는 실행 설정이 있으면 꺼져 있어도 막는다', () => {
    expect(locationDeleteBlockReason({ isDefault: false, settingCount: 1 })).toBe('이 실행 환경을 쓰는 AI가 있어 지울 수 없습니다')
  })
  test('기본이면서 쓰는 설정도 있으면 기본 사유가 먼저', () => {
    expect(locationDeleteBlockReason({ isDefault: true, settingCount: 2 })).toBe('기본 실행 환경은 지울 수 없습니다')
  })
  test('기본도 아니고 쓰는 설정도 없으면 지울 수 있다(null)', () => {
    expect(locationDeleteBlockReason({ isDefault: false, settingCount: 0 })).toBeNull()
  })
})

test('metricsUnavailable — 잴 수 없다고 확인된(false) 실행 환경만, 모름(null)·환경 없음은 아니다 (WP-1280)', () => {
  expect(metricsUnavailable(createLocation({ metricsAvailable: false }))).toBe(true)
  expect(metricsUnavailable(createLocation({ metricsAvailable: true }))).toBe(false)
  expect(metricsUnavailable(createLocation({ metricsAvailable: null }))).toBe(false)
  expect(metricsUnavailable(null)).toBe(false)
  expect(metricsUnavailable(undefined)).toBe(false)
})

// WP-1507: 에이전트 상세 AI 화면 참고의 자원 한 줄 — 옛 가이드 문장(workResourceText)을 화면 값 facts 로 되살렸다.
describe('workResourceText — 평소·최대 자원 한 줄', () => {
  test('요청값과 상한이 모두 있으면 평소·많이 쓸 때 최대를 함께', () => {
    expect(workResourceText(CLAUDE_TEMPLATE)).toBe('평소 4코어·8GiB, 많이 쓸 때 최대 8코어·16GiB')
  })
  test('상한이 없으면 평소만, 한쪽 값만 있으면 그 값만', () => {
    const r = { cpuRequest: '2', memoryRequest: null, cpuLimit: null, memoryLimit: null, workDisk: null }
    expect(workResourceText({ ...CLAUDE_TEMPLATE, resources: r })).toBe('평소 2코어')
    expect(workResourceText({ ...CLAUDE_TEMPLATE, resources: { ...r, memoryLimit: '4096M' } })).toBe('평소 2코어, 많이 쓸 때 최대 4096M')
  })
  test('자원 정의나 요청값이 없으면 null', () => {
    expect(workResourceText(DEFAULT_TEMPLATE)).toBeNull()
    const r = { cpuRequest: null, memoryRequest: null, cpuLimit: '8', memoryLimit: null, workDisk: null }
    expect(workResourceText({ ...CLAUDE_TEMPLATE, resources: r })).toBeNull()
  })
})

describe('runtimeNotice — 다시 시작됐다는 경고 한 줄 (WP-1794)', () => {
  const msg = 'agent 컨테이너가 다시 시작됐습니다 — 메모리 한도 초과(OOMKilled) · 11-19 11:43'
  test.each(['RUNNING', 'STARTING', 'APPLY_PENDING'] as const)('%s 이고 message 가 있으면 그 글', (status) => {
    expect(runtimeNotice({ status, message: msg })).toBe(msg)
  })
  test.each(['FAILED', 'OFF', 'OFF_UNCONFIRMED', 'STOPPING'] as const)('%s 는 message 가 있어도 null', (status) => {
    expect(runtimeNotice({ status, message: msg })).toBeNull()
  })
  test('message 가 null·빈 글이면 null', () => {
    expect(runtimeNotice({ status: 'RUNNING', message: null })).toBeNull()
    expect(runtimeNotice({ status: 'RUNNING', message: '' })).toBeNull()
    expect(runtimeNotice({ status: 'RUNNING', message: undefined })).toBeNull()
  })
})

describe('접속 감시 상태 — 다시 띄우는 중·접속 실패 (WP-3034)', () => {
  const base = { agentState: null, agentIssueKey: null, agentNextCheckAt: null } as const
  test('RECONNECTING 은 info 「다시 띄우는 중」, CONNECT_FAILED 는 error 「접속 실패」', () => {
    expect(statusPill('RECONNECTING', 'WORKING')).toEqual({ label: '다시 띄우는 중', type: 'info' })
    expect(statusPill('CONNECT_FAILED', 'IDLE')).toEqual({ label: '접속 실패', type: 'error' })
  })
  test('CONNECT_FAILED 는 서버가 채운 이유를 FAILED 처럼 한 줄로 보이고, 경고 아이콘 글은 없다', () => {
    expect(statusDetail({ ...base, status: 'CONNECT_FAILED', message: '다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다' })).toEqual({
      kind: 'error',
      text: '다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다',
    })
    // 이유가 비었을 때의 대체 문구는 서버(AgentRuntimeStatusResolver.reason)가 채워 보낸다 — 화면은 따로 만들지 않는다
    expect(statusDetail({ ...base, status: 'CONNECT_FAILED', message: null })).toBeNull()
    expect(runtimeNotice({ status: 'CONNECT_FAILED', message: 'x' })).toBeNull()
    expect(runtimeNotice({ status: 'RECONNECTING', message: 'Works 접속이 30분 넘게 없어 작업 공간을 다시 띄웠습니다' })).toContain('다시 띄웠습니다')
  })
  test('RECONNECTING 은 한 줄 설명이 없다(다시 띄운 글은 경고 아이콘이 맡는다)', () => {
    expect(statusDetail({ ...base, status: 'RECONNECTING', message: 'Works 접속이 30분 넘게 없어 작업 공간을 다시 띄웠습니다' })).toBeNull()
  })
  test('isPodUp — Pod 가 떠 있는 네 상태만', () => {
    expect(['RUNNING', 'APPLY_PENDING', 'RECONNECTING', 'CONNECT_FAILED'].every((x) => isPodUp(x))).toBe(true)
    expect(['OFF', 'OFF_UNCONFIRMED', 'STARTING', 'STOPPING', 'FAILED'].some((x) => isPodUp(x))).toBe(false)
  })
  test('두 상태 모두 실행 중으로 본다(재시작·종료 단추)', () => {
    expect(isRunningStatus('RECONNECTING')).toBe(true)
    expect(isRunningStatus('CONNECT_FAILED')).toBe(true)
  })
})

describe('쿼터 거절 — 오류 알약과 사유 (WP-1819)', () => {
  const reason = '클러스터 자원 상한이 차서 AI를 띄우지 못했습니다 — CPU 상한 6코어(사용 4.57 · 요청 2.26). 자리가 나면 저절로 뜹니다.'
  test('FAILED + 쿼터 사유 → 「오류」 알약, 상세는 그 문구 그대로', () => {
    expect(statusPill('FAILED', null)).toEqual({ label: '오류', type: 'error' })
    expect(statusDetail({ status: 'FAILED', agentState: null, agentIssueKey: null, agentNextCheckAt: null, message: reason })).toEqual({ kind: 'error', text: reason })
  })
})

describe('usageLine — 요약 카드의 사용량 한 줄 (WP-2823)', () => {
  const base = { unknown: false, cpuMillicores: 300, memoryBytes: 2.4 * 1024 ** 3, cpuLimit: '8', memoryLimit: '16Gi', locationName: 'iacloud-k8s' }

  test('상한이 있으면 CPU·메모리에 상한을 붙이고 실행 환경 이름을 잇는다', () => {
    expect(usageLine(base)).toBe('CPU 0.3/8코어 · 메모리 2.4 / 16 GiB · iacloud-k8s')
  })
  test('CPU 상한이 밀리코어면 코어로, 1GiB 미만 메모리 상한은 소수 한 자리로 보인다', () => {
    expect(usageLine({ ...base, cpuLimit: '500m' })).toContain('CPU 0.3/0.5코어')
    expect(usageLine({ ...base, memoryBytes: 0.2 * 1024 ** 3, memoryLimit: '256Mi' })).toContain('메모리 0.2 / 0.3 GiB')
  })
  test('상한·실행 환경이 없으면 값만', () => {
    expect(usageLine({ ...base, cpuLimit: null, memoryLimit: null, locationName: null })).toBe('CPU 0.3코어 · 메모리 2.4 GiB')
  })
  test('값을 모르는 칸은 상한 없이 「-」', () => {
    expect(usageLine({ ...base, cpuMillicores: null, memoryBytes: null })).toBe('CPU - · 메모리 - · iacloud-k8s')
  })
  test('사용량을 알 수 없으면 한 문구로', () => {
    expect(usageLine({ ...base, unknown: true })).toBe('사용량 알 수 없음 · iacloud-k8s')
    expect(usageLine({ ...base, unknown: true, locationName: null })).toBe('사용량 알 수 없음')
  })
})

describe('shortRuntimeNotice — 재시작 경고 줄이기 (WP-2823)', () => {
  test('메모리 한도 초과는 「메모리 한도로 재시작됨」', () => {
    expect(shortRuntimeNotice('agent 컨테이너가 다시 시작됐습니다 — 메모리 한도 초과(OOMKilled) · 11-19 11:43')).toBe('메모리 한도로 재시작됨 · 11-19 11:43')
  })
  test('그 밖의 사유는 괄호로', () => {
    expect(shortRuntimeNotice('agent 컨테이너가 다시 시작됐습니다 — Error(exit 1) · 11-19 11:43')).toBe('재시작됨(Error(exit 1)) · 11-19 11:43')
  })
  test('형식 밖 글은 그대로', () => {
    expect(shortRuntimeNotice('무언가 다른 알림')).toBe('무언가 다른 알림')
  })
  test(' / 로 합친 알림은 조각마다 줄여 다시 잇는다', () => {
    expect(
      shortRuntimeNotice('agent 컨테이너가 다시 시작됐습니다 — 메모리 한도 초과(OOMKilled) · 11-19 11:43 / 파드가 쫓겨났어요'),
    ).toBe('메모리 한도로 재시작됨 · 11-19 11:43 / 파드가 쫓겨났어요')
  })
})
