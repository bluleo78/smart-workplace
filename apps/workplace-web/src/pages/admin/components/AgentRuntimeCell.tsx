// 에이전트 목록의 실행 관련 세 열(WP-1255 → WP-1513 에서 「실행」 한 열을 셋으로 나눔) — 실행 방식 | 상태 | 실행 환경.
// - 실행 방식: 배지(기본·Claude Code 등·외부, 서버가 판정한 runMode).
// - 상태: Works 가 실행하는 AI 면 상태 알약 + 한 줄(이슈 키·다음 확인·오류 사유), 외부는 마지막 접속 시각(+ 옛 플러그인이면 「업데이트 필요」, WP-1707),
//   기본은 「—」.
// - 실행 환경: Works 가 실행하는 AI 면 기본 환경이어도 이름(서버가 실제 실행 위치 이름을 싣는다), 그 밖은 「—」.
// 행 높이를 맞추려고 칸마다 줄바꿈 없이 가로로 놓고, 긴 글은 잘라 title 로 전부 보인다 —
// 고정 표(xl table-fixed)라 글이 길어도 칸이 넓어지지 않아, 자르지 않으면 옆 칸을 덮는다(WP-2997).
// 모바일은 에이전트 칸 오른쪽 두 줄에 알약·배지만(AgentMobileRuntime, WP-2762).
// 「실행 방식」 옆 「계정」 칸(AgentAccountCell, WP-1513)도 여기 둔다 — 같은 한 줄·「—」 규칙을 따른다.

import { TriangleAlert } from 'lucide-react';

import { relTime } from '@/components/ai/relTime';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/ui/status-badge';

import { externalKeyStatusText, pluginUpdateInfo } from '../../../lib/agentRuntime';
import { isOffStatus, runtimeNotice, statusDetail, statusPill, workingReportStale } from '../../../lib/agentRuntimeStatus';
import type { AgentResponse } from '../../../types/agent';
import type { AgentAccountResponse } from '../../../types/agentAccount';
import type { AgentRuntimeSummary } from '../../../types/agentRuntime';

interface Props {
  agent: AgentResponse;
  /** 작업 공간 템플릿 실행 요약 — 없으면 「기본」 또는 외부. */
  summary: AgentRuntimeSummary | null;
}

const DETAIL_CLASS = {
  error: 'max-w-48 truncate text-xs text-destructive',
  // issue·nextCheck 도 error 처럼 줄 안에서 잘린다(WP-2997) — 말줄임은 truncate 만으로 먹는다(overflow:hidden 이라 flex 항목의 최소 폭이 0). min-w-0 은 둘러싼 flex 줄에 둔다.
  issue: 'truncate font-mono text-xs',
  nextCheck: 'truncate text-xs text-muted-foreground',
  // 정지 확인 못 한 종료의 사유(WP-3056) — 오류가 아니라 차분하게, 줄 안에서 잘린다.
  note: 'truncate text-xs text-muted-foreground',
} as const;

/** 값이 없는 칸 — 비워 두면 데이터가 아직 안 온 것처럼 보여 「—」로 「해당 없음」을 밝힌다. */
function EmptyValue() {
  return <span className="text-xs text-muted-foreground">—</span>;
}

/** 실행 방식 라벨 — 배지와 글자 칸이 같은 말을 쓴다. */
function runModeLabel(agent: AgentResponse, summary: AgentRuntimeSummary | null): string {
  if (summary) return summary.templateTitle ?? `${summary.templateName} (지원 끝남)`;
  return agent.runMode === 'EXTERNAL' ? '외부' : '기본';
}

/** 실행 방식 배지 — 기본 / (Works 실행 방식 이름, 예: Claude Code) / 외부. */
function RuntimeBadge({ agent, summary }: Props) {
  // 방식 정의가 릴리스에서 빠졌으면 이름 뒤에 「(지원 끝남)」 — 빈 배지로 두면 무엇이 문제인지 알 수 없다.
  const label = runModeLabel(agent, summary);
  if (!summary && agent.runMode === 'EXTERNAL') return <Badge variant="info">{label}</Badge>;
  return <Badge variant="secondary">{label}</Badge>;
}

/** 「실행 방식」 칸 — 배지 대신 같은 라벨을 글자로(WP-2955, 표 칸이 좁아 배지가 옆 칸을 밀지 않게). 모바일 셀의 배지는 그대로. */
export function AgentRunModeCell({ agent, summary }: Props) {
  // 라벨이 길면(예: 긴 방식 이름 + 「(지원 끝남)」) 고정 폭 칸을 넘어 「계정」 칸을 덮으므로 잘라 title 로 전부 보인다(WP-2997).
  const label = runModeLabel(agent, summary);
  return (
    <span className="block truncate text-sm" title={label}>
      {label}
    </span>
  );
}

/**
 * 「계정」 칸 — 이 AI 가 묶인 AI 계정(WP-1451)의 이름. 잘린 이름도 읽히게 title 에 이름 전체를, 로그인 계정이면 뒤에 이메일을 붙여 보인다.
 * 묶인 계정이 없거나 계정 목록을 못 읽었으면(account=null) 「—」.
 */
export function AgentAccountCell({ agentId, account }: { agentId: number; account: AgentAccountResponse | null }) {
  if (!account) return <EmptyValue />;
  return (
    <span
      className="block max-w-40 truncate text-xs"
      title={account.accountEmail ? `${account.label} (${account.accountEmail})` : account.label}
      data-testid={`agent-account-${agentId}`}
    >
      {account.label}
    </span>
  );
}

/**
 * 「새 작업 받기」를 끈 AI 인지(WP-1514) — 옛 서버 응답(값 없음)은 받는 것으로 본다.
 * 종료됐거나 종료 중인 AI 는 시작할 때 값이 다시 켜지므로 상세 화면처럼 배지를 보이지 않는다.
 */
function newWorkPaused(summary: AgentRuntimeSummary): boolean {
  // 정지 확인 못 한 종료(OFF_UNCONFIRMED, WP-3056)도 꺼진 AI — 다시 시작할 때 값이 켜지므로 OFF 와 같이 배지를 보이지 않는다.
  if (isOffStatus(summary.status) || summary.status === 'STOPPING') return false;
  return summary.acceptNewWork === false;
}

/**
 * 「새 작업 안 받음」 경고 아이콘(WP-2762) — 목록은 칸·줄이 좁아 배지 대신 상태 옆 아이콘 하나로 알린다(모바일·데스크톱 같음).
 * 글자 없이 아이콘만이라 title·aria-label 로 이름을 준다.
 */
function NewWorkPausedIcon({ 'data-testid': testId }: { 'data-testid'?: string }) {
  return (
    <span className="shrink-0 text-warning-text" role="img" title="새 작업 안 받음" aria-label="새 작업 안 받음" data-testid={testId}>
      <TriangleAlert className="size-3.5" aria-hidden />
    </span>
  );
}

/**
 * 「보고 n분 전」(WP-3006) — 실행 중(RUNNING·APPLY_PENDING)이고 AI 가 상태를 보고한(agentState 있음) AI 의 마지막 진행 보고 시각.
 * 보고 시각이 없거나 아직 상태 보고 전(시작 중)이면 null.
 * 경고 글자색은 알약이 경고 톤일 때(작업 중 + 2시간 넘게 무소식, workingReportStale 한 곳)만, 그 밖은 muted —
 * 대기 중·차단됨·시작 중인 AI 는 사람·일정을 기다리는 오래된 행이 있어도 경고하지 않는다.
 * 데스크톱 상태 칸과 모바일 1줄이 같이 쓴다(둘 다 DOM 에 있어 testid 가 겹치지 않게 호출부가 준다).
 */
function ReportAgo({ summary, 'data-testid': testId }: { summary: AgentRuntimeSummary; 'data-testid': string }) {
  if (summary.status !== 'RUNNING' && summary.status !== 'APPLY_PENDING') return null;
  // AI 상태 보고가 아직 없으면(방금 재시작해 「시작 중」) 이전 실행 때의 낡은 행 시각을 보이지 않는다.
  if (!summary.agentLastReportAt || !summary.agentState) return null;
  const text = `보고 ${relTime(summary.agentLastReportAt)}`;
  return (
    <span
      className={`shrink-0 whitespace-nowrap text-xs ${workingReportStale(summary.status, summary.agentState, summary.agentLastReportAt) ? 'text-warning-text' : 'text-muted-foreground'}`}
      title={text}
      data-testid={testId}
    >
      {text}
    </span>
  );
}

/**
 * 「업데이트 필요」 배지(WP-1707) — 외부 AI 가 보고한 플러그인이 이 릴리스의 버전보다 낮을 때만(판정은 pluginUpdateInfo 한 곳).
 * 목록 상태 칸과 모바일 오른쪽 둘째 줄이 같이 쓴다. title 로 「플러그인 0.1.49 → 0.1.51」을 보인다.
 */
export function PluginUpdateBadge({ agent, ...rest }: { agent: AgentResponse; 'data-testid'?: string }) {
  const info = pluginUpdateInfo(agent);
  if (!info?.updateNeeded) return null;
  return (
    <Badge variant="warning" className="shrink-0" title={info.title ?? undefined} {...rest}>
      업데이트 필요
    </Badge>
  );
}

/**
 * 「상태」 칸 — Works 실행 AI 는 알약 + (「새 작업 받기」를 껐으면 「새 작업 안 받음」) + 한 줄 설명,
 * 외부는 마지막 접속 시각(+ 옛 플러그인이면 「업데이트 필요」 — 열을 늘리지 않고 같은 칸에), 기본은 「—」.
 */
export function AgentRunStateCell({ agent, summary }: Props) {
  if (!summary) {
    if (agent.runMode !== 'EXTERNAL') return <EmptyValue />;
    // 마지막 접속 글 — title 과 본문이 같은 값이라 한 번만 계산한다.
    const keyStatus = externalKeyStatusText(agent.lastKeyUsedAt);
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        {/* 마지막 접속 글은 줄 안에서 잘리고(전체는 title), 「업데이트 필요」 배지는 줄어들지 않는다(WP-2997). */}
        <span
          className="truncate text-xs text-muted-foreground"
          title={keyStatus}
          data-testid={`agent-key-status-${agent.id}`}
        >
          {keyStatus}
        </span>
        <PluginUpdateBadge agent={agent} data-testid={`agent-plugin-update-${agent.id}`} />
      </div>
    );
  }
  const pill = statusPill(summary.status, summary.agentState, summary.agentLastReportAt);
  const detail = statusDetail(summary);
  // 다시 시작된 사유(WP-1794) — 칸이 좁아 아이콘만 두고 글은 title·aria-label 로.
  const notice = runtimeNotice(summary);
  return (
    // 알약과 설명을 한 줄로(칸의 줄바꿈 막기는 TableCell 이 한다) — 긴 설명(이슈 키·다음 확인·오류 사유)은 DETAIL_CLASS 가 잘라 title 로 보인다.
    // 줄(flex 컨테이너)에 min-w-0 이 있어야 줄이 칸 밑으로 줄고, 설명은 truncate 만으로 잘린다. 알약·아이콘은 shrink-0 이라 설명만 잘린다(WP-2997).
    <div className="flex min-w-0 items-center gap-1.5">
      <StatusBadge type={pill.type} className="shrink-0" data-testid={`agent-runtime-status-${agent.id}`}>
        {pill.label}
      </StatusBadge>
      <ReportAgo summary={summary} data-testid={`agent-runtime-report-${agent.id}`} />
      {newWorkPaused(summary) && <NewWorkPausedIcon data-testid={`agent-new-work-paused-${agent.id}`} />}
      {detail && (
        <span
          className={DETAIL_CLASS[detail.kind]}
          title={detail.kind === 'issue' ? detail.keys.join(', ') : detail.text}
          data-testid={`agent-runtime-detail-${agent.id}`}
        >
          {detail.text}
        </span>
      )}
      {notice && (
        <span className="shrink-0 text-warning-text" role="img" title={notice} aria-label={notice} data-testid={`agent-runtime-notice-${agent.id}`}>
          <TriangleAlert className="size-3.5" aria-hidden />
        </span>
      )}
    </div>
  );
}

/** 「실행 환경」 칸 — Works 실행 AI 면 실제 실행 위치 이름(기본 환경 포함), 그 밖(기본·외부, 이름 없음)은 「—」. */
export function AgentRunLocationCell({ agent, summary }: Props) {
  if (!summary?.locationName) return <EmptyValue />;
  return (
    <span
      className="block max-w-40 truncate text-xs text-muted-foreground"
      title={summary.locationName}
      data-testid={`agent-runtime-location-${agent.id}`}
    >
      {summary.locationName}
    </span>
  );
}

/**
 * 모바일(768px 미만) 에이전트 칸 오른쪽 두 줄(WP-2762) — 1줄 상태 알약(+ 경고 아이콘, 외부는 마지막 접속), 2줄 유형·실행 방식 배지(+ 「업데이트 필요」).
 * 기본 실행 AI 는 상태 자리를 비운다(「—」 안 씀). 줄 높이를 고정(h-5)해 상태가 없어도 모든 행이 같은 두 줄 높이다.
 * 처리 중 이슈 키·다음 확인은 데스크톱 상태 칸에만 둔다. 데스크톱 칸과 testid 가 겹치지 않게 컨테이너(agent-meta-N)에만 단다.
 */
export function AgentMobileRuntime({ agent, summary }: Props) {
  return (
    <div className="flex max-w-[55%] shrink-0 flex-col items-end gap-0.5 md:hidden" data-testid={`agent-meta-${agent.id}`}>
      <div className="flex h-5 max-w-full items-center gap-1 overflow-hidden">
        <MobileStateLine agent={agent} summary={summary} />
      </div>
      <div className="flex h-5 max-w-full items-center gap-1 overflow-hidden whitespace-nowrap">
        {/* 「업데이트 필요」는 잘리면 안 되는 경고라 맨 앞에 둔다 — 좁은 폭에서는 뒤쪽 배지가 잘린다. */}
        {!summary && <PluginUpdateBadge agent={agent} />}
        <AgentTypeBadge agent={agent} />
        <RuntimeBadge agent={agent} summary={summary} />
      </div>
    </div>
  );
}

/** 모바일 1줄 — Works 실행 AI 는 상태 알약(+ 새 작업 안 받음 아이콘, 접속 실패면 이유), 외부는 마지막 접속, 기본은 비움. */
function MobileStateLine({ agent, summary }: Props) {
  if (!summary) {
    if (agent.runMode !== 'EXTERNAL') return null;
    return <span className="truncate text-xs text-muted-foreground">{externalKeyStatusText(agent.lastKeyUsedAt)}</span>;
  }
  const pill = statusPill(summary.status, summary.agentState, summary.agentLastReportAt);
  // 오류 이유(접속 실패 등, WP-3034) — 모바일 1줄에서도 알약 뒤에 한 줄로 보인다. 이슈 키·다음 확인은 데스크톱 상태 칸에만 둔다.
  const detail = statusDetail(summary);
  return (
    <>
      <StatusBadge type={pill.type} className="shrink-0">{pill.label}</StatusBadge>
      <ReportAgo summary={summary} data-testid={`agent-runtime-report-${agent.id}-m`} />
      {newWorkPaused(summary) && <NewWorkPausedIcon />}
      {detail?.kind === 'error' && (
        <span className="truncate text-xs text-destructive" title={detail.text} data-testid={`agent-runtime-detail-${agent.id}-m`}>
          {detail.text}
        </span>
      )}
    </>
  );
}

/**
 * 에이전트 유형 배지 — 「공통」·「개인」만(WP-2762). 일반은 기본값이라 표시하지 않는다(null).
 * 개인 비서의 소유자 이름은 「개인 · 김민수」로 글자에 둔다 — 터치 화면에서는 title 이 보이지 않는다. 길면 말줄임(전체는 title).
 * 표의 이름 옆과 모바일 둘째 줄이 같이 쓴다.
 */
export function AgentTypeBadge({ agent }: { agent: AgentResponse }) {
  if (agent.type === 'WORKSPACE') {
    // 공통 비서 = 이 화면의 초점이므로 채워진 primary 배지로 강조.
    return <Badge variant="default">공통</Badge>;
  }
  if (agent.type === 'PERSONAL') {
    const owner = agent.ownerName ?? '소유자 미상';
    return (
      <Badge variant="secondary" className="max-w-28 min-w-0 md:max-w-40" title={`개인 · ${owner}`}>
        <span className="truncate">개인 · {owner}</span>
      </Badge>
    );
  }
  return null;
}
