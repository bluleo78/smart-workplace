// AI 실행(WP-1245) 화면 판정 — 실행 방식 구분·상태 알약·자원 표기. 화면과 분리해 vitest 로 지킨다.

import type { StatusBadgeType } from '../components/ui/status-badge';
import type {
  AgentLocation,
  AgentObservedState,
  AgentRuntimeSetting,
  AgentRuntimeStatus,
  AgentTemplate,
  LocationConnection,
} from '../types/agentRuntime';
import { AGENT_STATE_LABEL } from './agentWork';
import { formatLocalDayClock24 } from './formatters';

export interface StatusPill {
  label: string;
  type: StatusBadgeType;
}

/**
 * 작업 중인 AI 가 이 시간(2시간)을 넘겨 보고가 없으면 무소식으로 본다 — 이슈 작업 행의 stale 기준과 같은 2시간이다(WP-2689·WP-3006).
 * 다만 입력이 다르다: 행 stale 은 updated_at·heartbeat 중 늦은 쪽을 보지만, 여기 lastReportAt 은 heartbeat 를 일부러 보지 않는다(진행 보고만 센다).
 */
const REPORT_STALE_MS = 7_200_000;

/**
 * 마지막 진행 보고가 2시간을 넘었는지(WP-3006) — 시각이 없거나 해석 못 하면 false(경고하지 않는다).
 * 알약 색과 「보고 n분 전」 글자색이 같은 기준을 쓰도록 순수 함수 한 곳에 둔다.
 */
export function reportStale(lastReportAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastReportAt) return false;
  const reported = new Date(lastReportAt).getTime();
  if (Number.isNaN(reported)) return false;
  return now.getTime() - reported > REPORT_STALE_MS;
}

/**
 * 「작업 중」인데 무소식인지(WP-3006) — 실행 중(RUNNING·APPLY_PENDING)이고 AI 가 보고한 일 상태가 WORKING 이며 마지막 진행 보고가 2시간 넘었다.
 * 알약 경고 톤과 「보고 n분 전」 글자색이 둘 다 이 한 함수를 따라 어긋나지 않는다 — 대기 중·차단됨·시작 중은 오래된 행이 사람·일정을 기다릴 뿐이라 경고하지 않는다.
 */
export function workingReportStale(
  status: AgentRuntimeStatus,
  agentState: AgentObservedState['agentState'] | null | undefined,
  lastReportAt: string | null | undefined,
  now?: Date,
): boolean {
  if (status !== 'RUNNING' && status !== 'APPLY_PENDING') return false;
  return agentState === 'WORKING' && reportStale(lastReportAt, now);
}

/**
 * 상태 알약 — 실행 중이면(RUNNING·APPLY_PENDING) AI 가 보고한 일 상태로 나눈다. 아직 보고가 없으면 「시작 중」.
 * 문구는 에이전트 상세 시안(WP-1281)의 상태 종류를 일반 용어로(WP-1513) — 종료됨·시작 중·작업 중·대기 중·차단됨·오류·종료 중.
 * 접속 감시(WP-3034)의 두 상태는 일 상태와 무관하게 고정 문구다 — 다시 띄우는 중(info)·접속 실패(error).
 * 작업 중인데 마지막 진행 보고(lastReportAt)가 2시간 넘었으면 라벨은 그대로 두고 톤만 경고로 바꾼다(WP-3006) —
 * 「일하는 중」이라고 믿고 지나치지 않게. lastReportAt·now 는 선택이라 다른 호출부(위치 탭·상세)는 그대로 동작한다.
 */
export function statusPill(
  status: AgentRuntimeStatus,
  agentState: AgentObservedState['agentState'] | null | undefined,
  lastReportAt?: string | null,
  now?: Date,
): StatusPill {
  switch (status) {
    case 'OFF':
      return { label: '종료됨', type: 'inactive' };
    // WP-3056: 끊긴 실행 위치에서 끈 AI — 문구는 OFF 와 같고(좁은 화면에서도 잘리지 않게) 정지를 확인 못 했다는 뜻으로 톤만 주황.
    // 명시 case 가 없으면 default 로 흘러 「시작 중」으로 보인다.
    case 'OFF_UNCONFIRMED':
      return { label: '종료됨', type: 'warning' };
    case 'STARTING':
      return { label: '시작 중', type: 'info' };
    case 'STOPPING':
      return { label: '종료 중', type: 'inactive' };
    case 'FAILED':
      return { label: '오류', type: 'error' };
    // WP-3034: default 로 흘려 「작업 중」으로 보이지 않게 명시한다 — Works 에 붙지 않는 AI 가 일하는 것처럼 보이면 안 된다.
    case 'RECONNECTING':
      return { label: '다시 띄우는 중', type: 'info' };
    case 'CONNECT_FAILED':
      return { label: '접속 실패', type: 'error' };
    default:
      // 작업 중·차단됨은 AI 위임 작업 상태와 같은 말이라 AGENT_STATE_LABEL 을 그대로 쓴다(WP-1513).
      if (agentState === 'WORKING')
        return { label: AGENT_STATE_LABEL.WORKING, type: reportStale(lastReportAt, now) ? 'warning' : 'active' };
      if (agentState === 'IDLE') return { label: '대기 중', type: 'active' };
      if (agentState === 'BLOCKED') return { label: AGENT_STATE_LABEL.BLOCKED, type: 'warning' };
      return { label: '시작 중', type: 'info' };
  }
}

/** 접속 감시(WP-3034)의 상태인지 — 다시 띄우는 중(RECONNECTING)·접속 실패(CONNECT_FAILED). */
export function isConnectionWatchStatus(status: string): boolean {
  return status === 'RECONNECTING' || status === 'CONNECT_FAILED';
}

/**
 * Pod 가 떠 있는 상태인지(WP-3034) — 실행 중(RUNNING)·쉴 때 적용 대기(APPLY_PENDING)·접속 감시 상태({@link isConnectionWatchStatus}).
 * 접속 실패도 Pod 는 떠 있다.
 */
export function isPodUp(status: string): boolean {
  return status === 'RUNNING' || status === 'APPLY_PENDING' || isConnectionWatchStatus(status);
}

/**
 * 실행 중인 상태인지 — 「재시작」「종료」를 보일지. 켜는 중(STARTING)이거나 Pod 가 떠 있으면({@link isPodUp}) 실행 중이다.
 * 접속 감시의 두 상태(RECONNECTING·CONNECT_FAILED, WP-3034)도 Pod 가 떠 있으므로 실행 중이다 — 특히 접속 실패는 재시작이 사람의 해결책이다.
 */
export function isRunningStatus(status: AgentRuntimeStatus): boolean {
  return status === 'STARTING' || isPodUp(status);
}

/** 꺼진 AI 인지 — 정지를 확인 못 한 종료(OFF_UNCONFIRMED, WP-3056)도 꺼진 것으로 본다. */
export function isOffStatus(status: AgentRuntimeStatus): boolean {
  return status === 'OFF' || status === 'OFF_UNCONFIRMED';
}

/**
 * 시작 실패가 쉴 때까지 미뤄진 상태인지(WP-2000) — 켜져 있는데(desired RUN) 실패(FAILED)이고 서버 판정이 「쉴 때 적용」(AT_IDLE)이다.
 * 하던 일이 있어 서버가 바꾸지 않고 기다리는 중이라, 화면은 이때도 실행 중처럼 차단 근거·끊기 확인을 보인다.
 * 판정은 서버 pendingApply 만 따른다 — 화면이 실패 사유를 읽어 따로 정하지 않는다.
 */
export function isFailureHeldUntilIdle(
  saved: Pick<AgentRuntimeSetting, 'status' | 'desired' | 'pendingApply'> | null | undefined,
): boolean {
  return saved?.status === 'FAILED' && saved.desired === 'RUN' && saved.pendingApply === 'AT_IDLE';
}

/** 상태 옆 한 줄의 종류 — 화면이 글자를 다시 읽지 않고 모양(이슈 링크·오류 색)을 고른다. */
export type StatusDetail =
  | { kind: 'issue'; text: string; keys: string[] }
  | { kind: 'nextCheck' | 'error' | 'note'; text: string };

/** 현재 이슈 키 목록 — 칸별 합친 agentIssueKeys 가 있으면 그것, 비면(옛 서버 응답) agentIssueKey 하나. 화면의 이슈 표기는 모두 이 규칙을 쓴다. */
export function currentIssueKeys(s: { agentIssueKey?: string | null; agentIssueKeys?: string[] | null }): string[] {
  if (s.agentIssueKeys?.length) return s.agentIssueKeys;
  return s.agentIssueKey ? [s.agentIssueKey] : [];
}

/**
 * 상태 옆 한 줄 — 작업 중·차단됨이면 처리 중 이슈 키(여러 칸이 일하면 「첫 키 외 n건」, 전부는 keys — WP-1409),
 * 대기면 「다음 확인」+formatLocalDayClock24 표기(오늘이 아니면 날짜까지 — WP-2797), 실패면 사유. 보일 것이 없으면 null.
 * 정지 확인 못 한 종료(OFF_UNCONFIRMED, WP-3056)는 서버가 준 사유를 차분한 한 줄(note)로.
 * 접속 실패(CONNECT_FAILED, WP-3034)도 FAILED 처럼 사유 한 줄 — 이유가 비었을 때의 대체 문구는 서버가 채워 보내므로 여기서는 message 를 그대로 쓴다.
 * 다시 띄우는 중은 경고 아이콘(runtimeNotice)이 맡는다.
 */
export function statusDetail(s: {
  status: AgentRuntimeStatus;
  agentState: AgentObservedState['agentState'] | null | undefined;
  agentIssueKey: string | null | undefined;
  /** 칸별 보고를 합친 이슈 키 전부. 옛 서버 응답엔 없을 수 있어 비면 agentIssueKey 하나로 본다. */
  agentIssueKeys?: string[] | null;
  agentNextCheckAt: string | null | undefined;
  message: string | null | undefined;
  /** 「다음 확인」 날짜 판정의 기준 시각 — 기본은 지금, 테스트에서 고정한다. */
  now?: Date;
}): StatusDetail | null {
  if (s.status === 'FAILED' || s.status === 'CONNECT_FAILED') return s.message ? { kind: 'error', text: s.message } : null;
  // 정지 확인 못 한 종료(WP-3056) — 오류는 아니라 차분한 한 줄(note)로 서버가 준 사유(「실행 위치 연결 끊김 — 정지 확인 못 함」)를 보인다.
  if (s.status === 'OFF_UNCONFIRMED') return s.message ? { kind: 'note', text: s.message } : null;
  if (s.status !== 'RUNNING' && s.status !== 'APPLY_PENDING') return null;
  if (s.agentState === 'WORKING' || s.agentState === 'BLOCKED') {
    const keys = currentIssueKeys(s);
    if (keys.length > 0) return { kind: 'issue', text: keys.length > 1 ? `${keys[0]} 외 ${keys.length - 1}건` : keys[0], keys };
  }
  if (s.agentState === 'IDLE' && s.agentNextCheckAt)
    return { kind: 'nextCheck', text: `다음 확인 ${formatLocalDayClock24(s.agentNextCheckAt, s.now)}` };
  return null;
}

/**
 * 실행 중에도 보여야 하는 경고 한 줄(WP-1794) — 작업 공간이 메모리 한도로 다시 시작됐거나 쫓겨나 다시 떴다는 글.
 * agent-runner 가 최근 6시간 동안 observed message 에 싣는다. statusDetail 은 FAILED 에서만 message 를 보여 별도 함수로 둔다.
 * 실행 중(RUNNING·APPLY_PENDING·STARTING·RECONNECTING)이고 글이 비어 있지 않을 때만 그 글, 아니면 null(FAILED 는 기존 오류 사유가 맡는다).
 * 다시 띄우는 중(RECONNECTING, WP-3034)은 runner 의 「…다시 띄웠습니다」 글을 그대로 보인다. 접속 실패(CONNECT_FAILED)는 이유를
 * statusDetail 이 이미 보이므로 null — 같은 글이 두 번 나오지 않게.
 */
export function runtimeNotice(s: { status: AgentRuntimeStatus; message: string | null | undefined }): string | null {
  if (!isRunningStatus(s.status) || s.status === 'CONNECT_FAILED') return null;
  return s.message || null;
}

const GIB = 1024 ** 3;

/** 쿠버네티스 메모리 수량(8Gi·512Mi·16G) → 바이트. 해석 못 하면 null. */
export function parseMemoryQuantity(q: string | null | undefined): number | null {
  if (!q) return null;
  const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|K|M|G|T)?$/.exec(q.trim());
  if (!m) return null;
  const unit: Record<string, number> = {
    Ki: 1024, Mi: 1024 ** 2, Gi: GIB, Ti: 1024 ** 4, K: 1e3, M: 1e6, G: 1e9, T: 1e12,
  };
  return Number(m[1]) * (m[2] ? unit[m[2]] : 1);
}


/** CPU 상한 표기(WP-2823) — 밀리코어(500m)는 코어(0.5)로 바꾸고 숫자는 그대로. 해석 못 하면 원문. */
function cpuLimitCores(q: string): string {
  const m = /^(\d+(?:\.\d+)?)m$/.exec(q.trim());
  return m ? String(Number(m[1]) / 1000) : q;
}

/** 메모리 상한 GiB 표기(WP-2823) — 1GiB 미만(256Mi)이 0 으로 반올림되지 않게 정수가 아니면 소수 한 자리. 해석 못 하면 null. */
function memoryLimitGib(q: string | null | undefined): string | null {
  const bytes = parseMemoryQuantity(q);
  if (!bytes) return null;
  const gib = bytes / GIB;
  return Number.isInteger(gib) ? String(gib) : gib.toFixed(1);
}

/** 메모리 사용량 — 「3.0 / 16 GiB」(상한을 알면, 1GiB 미만 상한은 소수 한 자리) 또는 「3.0 GiB」. 모르면 「-」. */
export function formatMemory(bytes: number | null | undefined, limit: string | null | undefined): string {
  if (bytes == null) return '-';
  const used = (bytes / GIB).toFixed(1);
  const max = memoryLimitGib(limit);
  return max ? `${used} / ${max} GiB` : `${used} GiB`;
}

/**
 * 요약 카드의 사용량 한 줄(WP-2823) — 「CPU 0.3/8코어 · 메모리 2.4 / 16 GiB · 실행 환경」.
 * unknown 이면(사용량을 못 잼) 「사용량 알 수 없음」. 값을 모르는 칸은 상한 없이 「-」, 상한이 없으면 값만, 실행 환경 이름이 없으면 뺀다.
 */
export function usageLine(o: {
  unknown: boolean;
  cpuMillicores: number | null | undefined;
  memoryBytes: number | null | undefined;
  cpuLimit: string | null | undefined;
  memoryLimit: string | null | undefined;
  locationName: string | null | undefined;
}): string {
  if (o.unknown) return ['사용량 알 수 없음', o.locationName].filter(Boolean).join(' · ');
  const cpu =
    o.cpuMillicores == null
      ? 'CPU -'
      : `CPU ${(o.cpuMillicores / 1000).toFixed(1)}${o.cpuLimit ? `/${cpuLimitCores(o.cpuLimit)}` : ''}코어`;
  const memory = `메모리 ${formatMemory(o.memoryBytes, o.memoryLimit)}`;
  return [cpu, memory, o.locationName].filter(Boolean).join(' · ');
}

/** agent-runner 재시작 알림(observe.ts restartNotice) 한 조각의 모양 — 「<컨테이너> 컨테이너가 다시 시작됐습니다 — <사유> · MM-DD HH:mm」. */
const RESTART_NOTICE = /^.+? 컨테이너가 다시 시작됐습니다 — (.+) · (\d{2}-\d{2} \d{2}:\d{2})$/;

/**
 * 요약 카드용 짧은 경고(WP-2823) — 재시작 알림을 「메모리 한도로 재시작됨 · 11-19 11:43」·「재시작됨(사유) · 시각」으로 줄인다.
 * 「 / 」 로 합친 알림은 조각마다 줄여 다시 잇고, 형식 밖 글은 그대로 둔다(화면은 자르지 않고 줄바꿈해 끝까지 보인다).
 */
export function shortRuntimeNotice(message: string): string {
  return message
    .split(' / ')
    .map((part) => {
      const m = RESTART_NOTICE.exec(part);
      if (!m) return part;
      const why = m[1] === '메모리 한도 초과(OOMKilled)' ? '메모리 한도로 재시작됨' : `재시작됨(${m[1]})`;
      return `${why} · ${m[2]}`;
    })
    .join(' / ');
}

/** 켜진 시간 — 시작 시각부터 지금까지 「1시간 12분」「8분」. 모르면 「-」. */
export function formatUptime(startedAt: string | null | undefined, now: Date): string {
  if (!startedAt) return '-';
  const ms = now.getTime() - new Date(startedAt).getTime();
  if (Number.isNaN(ms) || ms < 0) return '-';
  const min = Math.floor(ms / 60000);
  if (min < 1) return '1분 미만';
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h}시간 ${min % 60}분` : `${h}시간`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}일 ${h % 24}시간` : `${d}일`;
}

/** 템플릿 config 기본값으로 채운 설정 — 저장된 값이 있으면 그것이 먼저다. */
export function configWithDefaults(t: AgentTemplate, saved: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of t.config) {
    const v = saved?.[f.key] ?? f.default;
    if (v != null) out[f.key] = v;
  }
  return out;
}

/** 위치 연결 알약. */
export function connectionPill(c: LocationConnection): StatusPill {
  if (c === 'CONNECTED') return { label: '연결됨', type: 'active' };
  if (c === 'DISCONNECTED') return { label: '끊김', type: 'error' };
  return { label: '설치 대기', type: 'pending' };
}

/** 위치에 남은 자리. */
export function freeSeats(l: Pick<AgentLocation, 'capacity' | 'used'>): number {
  return Math.max(0, l.capacity - l.used);
}

/** 실행 환경 이름과 여유 — 「운영 (기본) · 2명 더 띄울 수 있음」. 기본 표시가 따로 있는 자리(「워크스페이스 기본」)는 markDefault false. */
export function locationOptionLabel(l: AgentLocation, markDefault = true): string {
  return `${l.name}${markDefault && l.isDefault ? ' (기본)' : ''} · ${freeSeats(l)}명 더 띄울 수 있음`;
}

/** 실행 전 확인의 「실행 환경 여유」 설명 — 「PoC 에는 AI를 4명까지 띄울 수 있고 지금 2명이 쓰고 있습니다」. */
export function locationCapacityText(l: Pick<AgentLocation, 'name' | 'capacity' | 'used'>): string {
  return `${l.name} 에는 AI를 ${l.capacity}명까지 띄울 수 있고 지금 ${l.used}명이 쓰고 있습니다`;
}

/** 사용량을 잴 수 없는 이유(WP-1280) — 그 실행 환경 클러스터에 metrics-server 가 없다(runner 가 사용량 API 404 로 알린다). */
export const METRICS_UNAVAILABLE_REASON = '이 실행 환경에는 사용량을 재는 metrics-server 가 없습니다.'

/** 실행 환경 표에서 사용량을 잴 수 없을 때 마우스를 올리면 보이는 설치 안내. */
export const METRICS_INSTALL_HINT = 'CPU·메모리를 보려면 이 클러스터에 metrics-server 를 설치하세요(선택). 설치 명령은 실행 환경을 추가할 때의 설치 순서에 있습니다.'

/** 사용량을 잴 수 없다고 확인된 실행 환경인지 — 아직 모르면(null·환경 없음) false 라 지금처럼 값(없으면 -)을 보인다. */
export function metricsUnavailable(location: Pick<AgentLocation, 'metricsAvailable'> | null | undefined): boolean {
  return location?.metricsAvailable === false
}

/**
 * 실행 환경을 지울 수 없는 이유 — 서버 거절 조건과 같다: 기본 실행 환경이거나, 이 환경을 직접 고른 실행 설정이 하나라도 있으면(꺼져 있어도).
 * 지울 수 있으면 null. (예전 화면은 실행 중인 AI 가 있을 때만 막아 서버 409 를 그대로 맞았다.)
 */
export function locationDeleteBlockReason(l: Pick<AgentLocation, 'isDefault' | 'settingCount'>): string | null {
  if (l.isDefault) return '기본 실행 환경은 지울 수 없습니다';
  if (l.settingCount > 0) return '이 실행 환경을 쓰는 AI가 있어 지울 수 없습니다';
  return null;
}

/** 쿠버네티스 메모리 수량을 화면 표기로 — 16Gi → 16GiB, 512Mi → 512MiB. 그 밖은 그대로. */
function memoryText(q: string): string {
  return /i$/.test(q) ? `${q}B` : q;
}

/**
 * 작업 공간 방식의 자원 한 줄 — 「평소 4코어·8GiB, 많이 쓸 때 최대 8코어·16GiB」. 요청값이 없으면 null.
 * 에이전트 상세 AI 화면 참고(화면 값 facts)가 쓴다(WP-1507) — 방식 정의(template, 서버 agent-templates/*.yaml)에서 만들어 정의가 바뀌면 따라간다.
 */
export function workResourceText(t: AgentTemplate): string | null {
  const r = t.resources;
  if (!r || (!r.cpuRequest && !r.memoryRequest)) return null;
  // 코어·메모리 한 쌍 — 없는 쪽은 뺀다.
  const pair = (cpu: string | null, mem: string | null) => [cpu && `${cpu}코어`, mem && memoryText(mem)].filter(Boolean).join('·');
  const base = `평소 ${pair(r.cpuRequest, r.memoryRequest)}`;
  return r.cpuLimit || r.memoryLimit ? `${base}, 많이 쓸 때 최대 ${pair(r.cpuLimit, r.memoryLimit)}` : base;
}
