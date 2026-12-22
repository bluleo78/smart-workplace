// 에이전트 상세 「상태」 섹션(WP-1281) — 이 AI 를 쓸 수 있는지(「사용」 스위치)와 지금 무엇을 하는지.
// 말 구분: 워크스페이스에서 쓸 수 있는지는 「사용 / 사용 중지」, Works 가 띄운 AI 를 돌리는 것은 「시작 / 종료 / 재시작」(WP-1513 일반 용어).
// Works 가 실행하는 AI 는 「실행」 묶음(상태 알약·이슈·경과·실행 환경·CPU/메모리·쉴 때 적용·실행 전 확인), 외부 AI 는 마지막 접속과
// 보고한 플러그인 버전(옛 버전이면 「업데이트 필요」, WP-1707)을 보인다.
// 도움말 문맥(WP-1507): 섹션·스위치·묶음·확인 창에 매뉴얼 17장 agent.status 층의 data-help 를 글자 그대로 단다.

import { Check, Ellipsis, Info, Minus, MonitorPlay, Power, RotateCw, TriangleAlert, X } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';

import { SettingsSection, SettingsToggleRow } from '@/components/layout/SettingsSection';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu';
import { IconHint } from '@/components/overlay/IconHint';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';

import { usersApi } from '../../../../api/users';
import {
  useAgentRuntimeAction,
  useInvalidateRuntimeAndWaitAgents,
  useSaveAgentRuntimeSetting,
  useSetAgentAcceptNewWork,
  useSetAgentSlotLimit,
} from '../../../../hooks/queries/useAgentRuntime';
import { accountLabel } from '../../../../lib/agentAccount';
import { externalKeyStatusText, pluginUpdateInfo } from '../../../../lib/agentRuntime';
import {
  currentIssueKeys,
  formatUptime,
  isFailureHeldUntilIdle,
  isRunningStatus,
  locationCapacityText,
  METRICS_UNAVAILABLE_REASON,
  metricsUnavailable,
  runtimeNotice,
  shortRuntimeNotice,
  statusDetail,
  statusPill,
  usageLine,
} from '../../../../lib/agentRuntimeStatus';
import { canViewScreen, workingPaneKeys } from '../../../../lib/agentScreen';
import { handleApiError } from '../../../../lib/api-error';
import { issuePath } from '../../../../lib/appUrl';
import { isMemberConflict } from '../../../../lib/memberConflict';
import { parseIssueKeyQuery } from '../../../../lib/sendToChat';
import { cn, subjectParticle } from '../../../../lib/utils';
import type { AgentResponse } from '../../../../types/agent';
import type { AgentRuntimeSetting, AgentTemplate } from '../../../../types/agentRuntime';
import { NewWorkPausedBadge } from '../NewWorkPausedBadge';
import { AgentScreenDialog } from './AgentScreenDialog';
import { confirmSituation, keyObjectParticle, keySubjectParticle } from './confirmSituation';
import { useAgentStartChecks } from './useAgentStartChecks';
import type { WorkSettingsDraft } from './useWorkSettingsDraft';

/** 사용량 줄 ⓘ 힌트의 짧은 이름 — 아이콘·툴팁·터치 팝오버가 화면 읽기에 이 이름만 내고, 이유는 줄의 화면 읽기 글로 한 번만 읽힌다(WP-2836). */
const USAGE_REASON_NAME = '사용량을 잴 수 없는 이유';

/** Works 가 실행하는 AI 의 실행 정보 — 상세 페이지가 한 번 읽어 상태·실행 섹션에 함께 내려준다. */
export interface WorksRun {
  template: AgentTemplate;
  saved: AgentRuntimeSetting | null;
  draft: WorkSettingsDraft | null;
}

interface Props {
  agent: AgentResponse;
  worksRun: WorksRun | null;
  /** 지금 실행 방식 이름(기본·Claude Code 등) — 「실행 · <방식>」 제목에 붙인다(WP-2823). 방식 정의를 받는 중이면 null. */
  modeTitle: string | null;
}

export function AgentStatusSection({ agent, worksRun, modeTitle }: Props) {
  return (
    <SettingsSection
      data-help="agent.status"
      title="상태"
      data-testid="agent-status-section"
    >
      <UseToggle agent={agent} running={worksRun?.saved?.desired === 'RUN'} />
      {agent.runMode === 'WORKSPACE' && worksRun && <RunGroup agent={agent} run={worksRun} modeTitle={modeTitle} />}
      {agent.runMode === 'EXTERNAL' && (
        <div className="space-y-1 border-t pt-4 text-sm">
          {/* 목록 「실행」 열과 같은 문구(마지막 접속 5분 전·아직 접속 안 함). */}
          <div data-testid="agent-last-access">{externalKeyStatusText(agent.lastKeyUsedAt)}</div>
          <PluginVersionLine agent={agent} />
        </div>
      )}
    </SettingsSection>
  );
}

/**
 * 외부 AI 의 플러그인 버전 한 줄(WP-1707) — 보고가 있을 때만. 옛 버전이면 「플러그인 0.1.49 · 최신 0.1.51 [업데이트 필요]」,
 * 최신이거나 최신을 모르면(로컬) 「플러그인 0.1.51」만. 판정은 목록과 같은 pluginUpdateInfo 한 곳.
 */
function PluginVersionLine({ agent }: { agent: AgentResponse }) {
  const info = pluginUpdateInfo(agent);
  if (!info) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground" data-testid="agent-plugin-version">
      <span>
        플러그인 {info.reported}
        {info.updateNeeded && ` · 최신 ${info.latest}`}
      </span>
      {info.updateNeeded && (
        <Badge variant="warning" data-testid="agent-plugin-update-needed">
          업데이트 필요
        </Badge>
      )}
    </div>
  );
}

/**
 * 「사용」 스위치 — 사용 중지는 확인 창 ③을 거치고, 사용으로 바꿀 때는 바로 반영한다(#50).
 * 공통 비서는 지정을 먼저 풀어야 중지할 수 있고(서버도 409), 개인 비서는 주인이 관리해 관리자는 바꾸지 않는다(WP-1163).
 */
function UseToggle({ agent, running }: { agent: AgentResponse; running: boolean }) {
  const invalidateRuntime = useInvalidateRuntimeAndWaitAgents();
  const [pending, setPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const lockReason =
    agent.type === 'PERSONAL'
      ? '주인이 관리'
      : agent.type === 'WORKSPACE' && agent.isActive
        ? '공통 비서 지정을 먼저 풀어야 함'
        : null;

  const setActive = async (active: boolean) => {
    setPending(true);
    try {
      // 화면이 본 값을 함께 보낸다 — 그 사이 다른 관리자가 바꿨으면 서버가 409 MEMBER_CONFLICT 로 막는다(WP-2919).
      await usersApi.setUserActive(agent.id, { active, expectedActive: agent.isActive });
      // 목록의 「사용 중지」 배지·이 상세와, 사용 중지가 함께 멈춘 실행(상태·실행 환경 자리)을 같이 다시 읽는다.
      // 에이전트 목록·상세 재조회가 끝나 agent.isActive 가 새 값이 된 뒤에 pending 을 푼다 — 먼저 풀면 빠른 두 번째 클릭이 낡은 expectedActive 로
      // 거짓 409 를 만든다. 실행 상태 조회는 기다리지 않는다(실행기가 느려도 스위치가 오래 잠기지 않게).
      await invalidateRuntime();
    } catch (e) {
      // 서버 문구(충돌이면 「다른 관리자가 먼저…」)를 알린다.
      handleApiError(e, '사용 상태를 바꾸지 못했습니다.');
      // 충돌이면 목록·상세를 다시 읽어 스위치를 최신 값으로 맞춘다(이 화면은 에이전트 캐시가 단일 원본이다, WP-2919).
      if (isMemberConflict(e)) await invalidateRuntime();
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <SettingsToggleRow
        label="사용"
        description={lockReason ?? undefined}
        data-testid="agent-use-toggle"
        data-help="agent.status.use"
        control={
          <Switch
            checked={agent.isActive}
            onCheckedChange={(next) => (next ? void setActive(true) : setConfirmOpen(true))}
            disabled={pending || lockReason != null}
            aria-label="사용"
          />
        }
      />
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent size="sm" data-help="agent.status.use">
          <AlertDialogHeader>
            <AlertDialogTitle>사용을 중지할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {agent.name}
              {subjectParticle(agent.name)} 이 워크스페이스에 접속하거나 일할 수 없게 됩니다.
              {running ? ' 지금 실행 중이라 실행도 멈춥니다.' : ''} 다시 사용으로 바꿔도 실행은 직접 시작해야 합니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false);
                void setActive(false);
              }}
            >
              사용 중지
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** 「WD-319」 → 이슈 상세 경로. 형식이 아니면 null. */
function issueKeyPath(key: string): string | null {
  const k = parseIssueKeyQuery(key);
  return k ? issuePath(k.projectKey, k.number) : null;
}

/** 확인 창 ①의 종류 — 지금 적용(apply) / 실행 중 재시작(restart) / 실패 경로의 재시작(retry) — 확정 단추가 각 본문을 부른다. */
type NowConfirmKind = 'apply' | 'restart' | 'retry';

/**
 * 확인 창 ①을 열 때 고정해 둔 값(WP-2018 리뷰 후속) — 문구·이슈 키·보낼 동작을 여는 시점의 것으로 저장한다.
 * 확정은 이 값을 그대로 쓰므로, 창이 떠 있는 사이 폴링으로 held·설정·이슈 키가 바뀌어도 창에서 보고 확인한 것과 같은 요청이 나간다.
 * 지금 적용(apply)만 예외다 — 설정은 확정 때의 최신 값을 보내야 하므로 동작을 고정하지 않는다(WP-2018 리뷰).
 * `kind` 로 갈라지는 union 이라 apply 가 아닐 때만 `run` 은 반드시 있다 — 비어 있는 run 이 조용히 아무것도 안 보내는 것을 막는다(WP-2018 리뷰).
 * null 이면 닫힘(종료 확인 창 stopConfirm 은 이미 같은 방식으로 키를 고정해 둔다).
 */
type NowConfirmBase = { situation: string; issueKey: string | null };
type NowConfirm =
  | ({ kind: 'apply'; run: null } & NowConfirmBase)
  | ({ kind: Exclude<NowConfirmKind, 'apply'>; run: () => void } & NowConfirmBase)
  | null;

/**
 * 「실행」 묶음 — 상태 종류: 종료됨 · 시작 중 · 작업 중 · 대기 중 · 차단됨 · 오류 · 종료 중(statusPill).
 * 꺼져 있으면 실행 전 확인(Claude 연결 · 저장소 연결 · 맡는 프로젝트 · 실행 환경 여유)과 시작, 저장 안 한 작업 설정이 있으면 「저장하고 시작」.
 */
function RunGroup({ agent, run, modeTitle }: { agent: AgentResponse; run: WorksRun; modeTitle: string | null }) {
  const { template, saved, draft } = run;
  const save = useSaveAgentRuntimeSetting(agent.id);
  const action = useAgentRuntimeAction(agent.id);
  const acceptMut = useSetAgentAcceptNewWork(agent.id);
  const [nowConfirm, setNowConfirm] = useState<NowConfirm>(null);
  const restartConfirm = nowConfirm != null && nowConfirm.kind !== 'apply';
  // 종료 확인 창 — 열릴 때의 이슈 키를 고정해 둔다(폴링으로 키가 비어도 문구가 깨지지 않게). null 이면 닫힘.
  const [stopConfirm, setStopConfirm] = useState<string[] | null>(null);
  const confirmKeys = stopConfirm ?? [];
  const [screenOpen, setScreenOpen] = useState(false);

  const status = saved?.status ?? 'OFF';
  const observed = saved?.observed ?? null;
  // 일하는 칸 키 — 이슈 표기와 같은 규칙(칸별 목록이 비면 옛 서버의 agentIssueKey 하나). 매 렌더 새 배열이어도 된다 — 창의 자동 칸 고르기(nextAutoPick)는 같은 입력에 다시 보내지 않는다.
  const workingKeys = workingPaneKeys(observed);
  const running = isRunningStatus(status);
  // 원하는 상태가 RUN 인데 실패면 자리는 이미 잡혀 있어 「재시작」·「종료」 단추를 보인다(하던 일이 있으면 확인 창은 아래 게이트가 맡는다).
  const failedOn = status === 'FAILED' && saved?.desired === 'RUN';
  const off = !running && !failedOn && status !== 'STOPPING';
  // 시작 실패가 쉴 때까지 미뤄진 상태(FAILED + 서버 판정 AT_IDLE) — 하던 일이 있어 서버가 바꾸지 않고 기다린다.
  // 이때도 지금 적용·재시작·종료는 하던 일을 끊으니 running 과 같은 확인을 거친다. 판정은 서버 pendingApply 만 따른다(WP-2000).
  const held = isFailureHeldUntilIdle(saved);
  // 「바꾼 설정은 쉴 때 적용됩니다」 배너 — 서버가 쉴 때로 미뤘을 때만(바로 적용이면 말하지 않는다).
  const applyHeld = saved?.pendingApply === 'AT_IDLE' && (status === 'APPLY_PENDING' || status === 'FAILED');
  // 서버가 바로 적용으로 판정해 새 설정으로 다시 띄우는 중 — 이미 한 번 떠 본 작업 공간(startedAt)이 있을 때만.
  const restartingWithNew = running && saved?.pendingApply === 'NOW' && observed?.startedAt != null;
  const pill = statusPill(status, observed?.agentState);
  const detail = saved
    ? statusDetail({
        status,
        agentState: observed?.agentState,
        agentIssueKey: observed?.agentIssueKey,
        agentIssueKeys: observed?.agentIssueKeys,
        agentNextCheckAt: observed?.agentNextCheckAt,
        message: observed?.message,
      })
    : null;
  // 다시 시작된 사유 경고(WP-1794) — 실행 중일 때만. 오류는 위 detail 이 사유를 보인다.
  const notice = runtimeNotice({ status, message: observed?.message });
  const working = running && observed?.agentState === 'WORKING';
  // 하던 일을 끊게 되는지 — 지금 적용·재시작 확인 창을 거칠지(일하는 중이면 누구나, 아니면 확인 없이 바로).
  // 하던 일 — 작업 중·차단됨(서버 판정과 같은 기준). 실패(FAILED)도 하던 일이 있으니 failedOn 을 함께 본다.
  const live = running || failedOn;
  // 차단됨(사람의 답 대기) — 하던 일의 하나이자, 확인 창 문구를 작업 중과 나눠 쓰는 기준이다(WP-2018 리뷰 후속).
  const blockedNow = observed?.agentState === 'BLOCKED';
  const hasWork = observed?.agentState === 'WORKING' || blockedNow;
  const interrupts = live && hasWork;
  // 확인 창에 적을 현재 이슈 — 여러 칸이 일하면 모두(쉼표로 이음), 조사는 마지막 키 기준. 없으면 null.
  const issueKeys = currentIssueKeys(observed ?? {});
  const issueKey = issueKeys.length > 0 ? issueKeys.join(', ') : null;
  // 「새 작업 받기」(WP-1514) — 요청 중이면 보낸 값을 바로 보이고(실패하면 진행 중 값이 사라져 저장된 값으로 돌아간다),
  // 종료된 AI(desired STOP)는 시작할 때 다시 켜지는 값이라 스위치·표시를 두지 않는다.
  const acceptSwitchShown = saved != null && saved.desired !== 'STOP';
  const acceptNewWork = acceptMut.isPending ? acceptMut.variables : (saved?.acceptNewWork ?? true);
  const newWorkPaused = acceptSwitchShown && !acceptNewWork;
  // 종료하면 끊길 하던 작업 — 알약 옆 이슈 키와 같은 목록을 쓰되, 하던 일이 있을 수 있는 축(live: 실행 중·실패)일 때만 담는다.
  // 키가 비어도 하던 일이 있으면(interrupts) 확인 창을 먼저 띄운다(WP-2018).
  const stopKeys = live ? issueKeys : [];
  const onStop = () => ((interrupts || stopKeys.length > 0) ? setStopConfirm(stopKeys) : action.mutate('stop'));
  // 알약 옆 설명 — 이슈 키·다음 확인·실패 사유가 없을 때 그 상태가 무엇인지 한 줄로.
  const stateNote =
    restartingWithNew
      ? '새 설정으로 작업 공간을 다시 띄우고 있습니다'
      : status === 'STARTING' || (running && observed?.agentState == null)
      ? '작업 공간을 준비하고 있습니다'
      : status === 'STOPPING'
        ? '하던 일을 정리하고 있습니다'
        : running && observed?.agentState === 'BLOCKED'
          ? '사람의 답을 기다리고 있습니다'
          : null;

  // 실행 전 확인 — 계산은 useAgentStartChecks 가 하고(AI 화면 참고도 같은 판정을 쓴다), 여기서는 그리기만 한다.
  const { projects, account, accountCheck, accountOk, connected, needsRepos, missingRepoHosts, projectCount, seatOk, target, blockReason: blocked } =
    useAgentStartChecks(agent, run);
  const dirty = draft?.dirty ?? false;
  const pendingReq = save.isPending || action.isPending;

  // 시작 — 저장 안 한 작업 설정이 있으면 먼저 저장하고 시작한다.
  const onStart = () => {
    if (dirty && draft) save.mutate(draft.body(), { onSuccess: () => action.mutate('start') });
    else action.mutate('start');
  };
  // 재시작 본문 — 바뀐 설정은 NOW 로 저장해 바로 다시 만들고, 없으면 쉴 때까지 미룬 실패(held)는 restart(서버 start 는 미룬 실패를 바꾸지 않는다),
  // 그 밖의 실패는 기존 start(서버가 다시 만든다). 확인 창 ①의 확정 단추도 이 본문을 그대로 부른다(WP-2018).
  const runRetry = () => {
    if (dirty && draft) save.mutate(draft.body('NOW'));
    else if (held) action.mutate('restart');
    else action.mutate('start');
  };
  // 확인 창 ①을 연다 — 문구·이슈 키를 이 순간 것으로 고정해 둔다(WP-2018 리뷰 후속).
  // 창이 떠 있는 사이 폴링으로 held·설정·이슈 키가 바뀌어도 확정은 창에서 보고 확인한 그대로 보낸다.
  // run 은 열 때의 렌더 스코프를 잡는다 — 이를 ref 로 바꾸거나 최신값 읽기로 다시 쓰면 고정이 풀리니 회귀 테스트를 함께 민다.
  const nowConfirmBody = (): NowConfirmBase => ({
    situation: confirmSituation({ name: agent.name, failedOn, blocked: blockedNow, issueKey }),
    issueKey,
  });
  const openNowConfirm = (kind: Exclude<NowConfirmKind, 'apply'>, run: () => void) => setNowConfirm({ kind, ...nowConfirmBody(), run });
  // 지금 적용(apply)만 run 을 두지 않는다 — 확정 시점의 최신 설정을 보내기 때문이다(아래 applyNow 주석).
  const openApplyConfirm = () => setNowConfirm({ kind: 'apply', ...nowConfirmBody(), run: null });
  // 실패 경로의 재시작 단추 — 하던 일이 있으면(작업 중·차단됨) 확인 창을 먼저 띄우고, 없으면 재시작 본문을 그대로 보낸다(WP-2018).
  const onRetryClick = () => {
    if (interrupts) openNowConfirm('retry', runRetry);
    else runRetry();
  };
  // 지금 적용 — 같은 설정을 NOW 로 다시 보내 작업 중이어도 바로 다시 만든다. 일하는 중이면 확인 창 ①.
  // applyNow 는 렌더마다 다시 만들어지므로, 확인 창에서 확정할 때도 지금 그린 applyNow 를 부른다 — 창을 열 때 읽은 config 를 그대로 보내면
  // 창이 떠 있는 사이 다른 관리자가 저장한 설정을 옛 값으로 덮어쓴다(WP-2018 리뷰 — run 을 비워 두는 까닭이다).
  const applyNow = () => saved && save.mutate({ templateName: saved.templateName, locationId: saved.locationId, config: saved.config, applyMode: 'NOW' });
  const onApplyNow = () => (interrupts ? openApplyConfirm() : applyNow());
  const onRestart = () => (interrupts ? openNowConfirm('restart', () => action.mutate('restart')) : action.mutate('restart'));
  // 실제로 도는 실행 환경이 사용량을 잴 수 없다고 알려 왔으면 CPU·메모리를 「알 수 없음」으로(WP-1280)
  const usageUnknown = metricsUnavailable(saved?.effectiveLocation);
  // ⋯ 메뉴의 「작업 화면 보기」(WP-1277) — 작업 공간이 떠 있을 때만(시작 중·종료 중·오류는 붙을 화면이 없다). 접속 감시 상태는 Pod 단계까지 본다(WP-3034).
  const showScreenItem = canViewScreen(status, observed?.phase ?? null);
  // 경고 줄 — 줄인 문구가 원문과 다르면 원문을 화면 읽기 전용으로 함께 둔다.
  const shortNotice = notice ? shortRuntimeNotice(notice) : null;

  return (
    <div className="space-y-3 border-t pt-4" data-testid="agent-run-group" data-help="agent.status.run">
      <h3 className="text-sm font-semibold">
        실행
        {modeTitle && <span className="font-normal text-muted-foreground"> · {modeTitle}</span>}
      </h3>
      {/* 요약 카드(WP-2823) — 1줄 상태·이슈·경과 + ⋯ 메뉴, 2줄 사용량(또는 실패 때 실행 환경), 3줄 재시작 경고. 설정은 아래 별도 상자. */}
      <div data-testid="agent-run-card" className="max-w-2xl space-y-1.5 rounded-md border px-3 py-2.5">
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <StatusBadge type={pill.type} data-testid="agent-runtime-status">
            {pill.label}
          </StatusBadge>
          {newWorkPaused && <NewWorkPausedBadge data-testid="agent-new-work-paused" />}
          {detail &&
            (detail.kind === 'issue' ? (
              // 여러 칸이 일하면 현재 이슈를 모두 링크로 — 형식이 아닌 키는 링크 없이 글자만.
              <span className="font-mono text-xs" data-testid="agent-runtime-detail">
                {detail.keys.map((key, i) => {
                  const path = issueKeyPath(key);
                  return (
                    <Fragment key={key}>
                      {i > 0 && <span className="text-muted-foreground"> · </span>}
                      {path ? (
                        <Link to={path} className="text-primary hover:underline">
                          {key}
                        </Link>
                      ) : (
                        key
                      )}
                    </Fragment>
                  );
                })}
              </span>
            ) : (
              <span className={cn('text-xs', detail.kind === 'error' ? 'text-destructive' : 'text-muted-foreground')} data-testid="agent-runtime-detail">
                {detail.text}
              </span>
            ))}
          {stateNote && <span className="text-xs text-muted-foreground">{stateNote}</span>}
          {working && observed?.startedAt && (
            <span className="text-xs text-muted-foreground">{formatUptime(observed.startedAt, new Date())}째</span>
          )}
          </div>
          {/* ⋯ 메뉴 — 작업 화면 보기(WP-1277, 작업 공간이 떠 있을 때만)·재시작·종료. 항목이 없으면 트리거도 그리지 않는다. */}
          {(showScreenItem || running) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label="실행 메뉴" data-testid="agent-run-menu">
                  <Ellipsis aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              {/* 메뉴는 포털로 그려져 agent-run-group 의 data-help 를 물려받지 못하니 메뉴 본문에 한 번 단다 — 항목이 늘어도 따라간다(WP-2823 리뷰 후속). */}
              <DropdownMenuContent align="end" data-help="agent.status.run">
                {showScreenItem && (
                  <DropdownMenuItem onSelect={() => setScreenOpen(true)} data-testid="agent-screen-open" data-help="agent.status.screen">
                    <MonitorPlay aria-hidden />
                    작업 화면 보기
                  </DropdownMenuItem>
                )}
                {running && (
                  <>
                    <DropdownMenuItem disabled={pendingReq} onSelect={onRestart} data-testid="agent-runtime-restart">
                      <RotateCw aria-hidden />
                      재시작
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" disabled={pendingReq} onSelect={onStop} data-testid="agent-runtime-stop">
                      <Power aria-hidden />
                      종료
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {/* 2줄 — 실행 중이면 사용량 한 줄(잴 수 없는 실행 환경이면 「사용량 알 수 없음」, 이유는 줄의 화면 읽기 글과 옆 ⓘ 힌트). 실패는 실행 환경 이름만. */}
        {running && observed && (
          <div className="flex min-w-0 items-start gap-2">
            <p
              className="min-w-0 break-words text-xs text-muted-foreground tabular-nums"
              data-testid="agent-runtime-usage"
            >
              {usageLine({
                unknown: usageUnknown,
                cpuMillicores: observed.cpuMillicores,
                memoryBytes: observed.memoryBytes,
                cpuLimit: template.resources?.cpuLimit,
                memoryLimit: template.resources?.memoryLimit,
                locationName: saved?.effectiveLocation?.name,
              })}
              {/* 화면 읽기가 이유를 읽는 곳은 여기 하나다 — 줄을 차례로 읽어도(가상 커서) 늘 들린다. title 은 두지 않는다(두 번 읽힘, WP-2836). */}
              {usageUnknown && <span className="sr-only"> {METRICS_UNAVAILABLE_REASON}</span>}
            </p>
            {/* 눈으로는 ⓘ 힌트로 이유를 본다 — 마우스 hover·키보드 포커스는 툴팁, 터치는 탭 팝오버(IconHint).
                화면 읽기에는 아이콘·툴팁·팝오버 대화상자가 모두 짧은 이름(「사용량을 잴 수 없는 이유」)만 내 이유가 줄의 글과 겹쳐 읽히지 않는다(WP-2836 리뷰).
                gap-2 — IconHint 터치 단추가 음수 여백으로 넓힌 누름 자리가 옆 글자에 닿지 않게. */}
            {usageUnknown && (
              <IconHint label={METRICS_UNAVAILABLE_REASON} srLabel={USAGE_REASON_NAME} data-testid="agent-runtime-usage-reason">
                <Info className="mt-px size-3.5 text-muted-foreground" role="img" aria-label={USAGE_REASON_NAME} />
              </IconHint>
            )}
          </div>
        )}
        {(failedOn || (running && !observed)) && saved?.effectiveLocation && (
          <p className="truncate text-xs text-muted-foreground">실행 환경 {saved.effectiveLocation.name}</p>
        )}
        {notice && (
          <div className="flex items-start gap-1.5 text-xs text-warning-text" data-testid="agent-runtime-notice">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {/* 자르지 않고 줄바꿈한다 — 형식 밖(줄이지 못한) 긴 알림도 키보드·화면 읽기·터치로 끝까지 읽게(WP-2823 리뷰 후속). */}
            <span className="min-w-0 break-words">
              {shortNotice}
              {/* 줄인 문구와 원문이 다르면 원문(컨테이너 이름 등)을 화면 읽기 전용으로 함께 둔다 — 마우스 전용 title 대신. */}
              {shortNotice !== notice && <span className="sr-only"> — {notice}</span>}
            </span>
          </div>
        )}
      </div>
      {screenOpen && (
        <AgentScreenDialog
          agentUserId={agent.id}
          agentName={agent.name}
          open={screenOpen}
          onOpenChange={setScreenOpen}
          workingKeys={workingKeys}
        />
      )}

      {/* 설정 상자(WP-2823) — 「새 작업 받기」·「동시 진행」을 한 상자에 모은다(진행 중 문구와 자리 조회는 뺐다). */}
      {(acceptSwitchShown || saved != null) && (
        <div data-testid="agent-run-settings" className="max-w-2xl divide-y rounded-md border px-3">
          {/* 「새 작업 받기」 스위치(WP-1514) — 끄면 다시 띄우지 않고 하던 일만 마친 뒤 새 이슈를 가져가지 않는다. 종료 전에 끄면 일이 끊기지 않는다. */}
          {acceptSwitchShown && (
            <div className="py-2">
              <SettingsToggleRow
                label="새 작업 받기"
                data-testid="agent-accept-new-work"
                data-help="agent.status.new-work"
                control={
                  <Switch
                    checked={acceptNewWork}
                    onCheckedChange={(next) => acceptMut.mutate(next)}
                    disabled={acceptMut.isPending}
                    aria-label="새 작업 받기"
                  />
                }
              />
            </div>
          )}
          {/* 「동시 진행」(WP-1754) — 한 번에 맡는 이슈 수. 실행 설정이 있으면 켜져 있든 종료됐든 고를 수 있다(종료된 AI 도 다음 시작부터 적용). */}
          {saved != null && <SlotLimitRow agentId={agent.id} saved={saved} />}
        </div>
      )}

      {applyHeld && (
        <div
          className="flex max-w-2xl flex-wrap items-center gap-2 rounded-md border border-info/30 bg-info/10 px-3 py-2 text-xs text-foreground"
          data-testid="agent-runtime-apply-pending"
        >
          {/* 작업 설정뿐 아니라 사람이 바꾼 AI 계정도 쉴 때 적용돼(WP-1515) 「작업」을 뺀 말로 둘 다 가리킨다. */}
          <span className="flex-1">바꾼 설정은 쉴 때 적용됩니다.</span>
          <Button size="sm" variant="outline" disabled={pendingReq} onClick={onApplyNow} data-testid="agent-runtime-apply-now">
            지금 적용
          </Button>
        </div>
      )}

      {off && (
        <>
          <ul className="max-w-2xl space-y-1.5 text-sm" data-testid="agent-runtime-checks">
            {account && (
              <li className="flex flex-wrap items-center gap-x-2" data-testid="agent-runtime-check-account">
                {accountCheck ? <UnknownMark /> : <CheckMark ok={accountOk} />}
                <span>{accountLabel(account)} 연결</span>
                {accountCheck === 'loading' && <span className="text-xs text-muted-foreground">— 확인 중</span>}
                {accountCheck === 'error' && (
                  <span className="text-xs text-muted-foreground" data-testid="agent-runtime-check-account-error">
                    — 계정 정보를 불러오지 못함
                  </span>
                )}
                {accountCheck == null && !accountOk && (
                  <span className="text-xs text-muted-foreground">
                    {connected
                      ? `— ${accountLabel(connected)} 연결됨 · 실행 › AI 계정에서 변경`
                      : '— 실행 › AI 계정에서 선택'}
                  </span>
                )}
              </li>
            )}
            {needsRepos && (
              <li className="flex flex-wrap items-center gap-x-2" data-testid="agent-runtime-check-repos">
                <CheckMark ok={missingRepoHosts.length === 0} />
                <span>저장소 연결</span>
                {missingRepoHosts.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    — {missingRepoHosts.join(', ')} 연결 필요
                  </span>
                )}
              </li>
            )}
            <li className="flex flex-wrap items-center gap-x-2">
              <CheckMark ok={projectCount > 0} />
              {projectCount > 0 ? (
                <>
                  <span>맡는 프로젝트 {projectCount}개</span>
                  <span className="text-xs text-muted-foreground">{projects.data?.map((p) => p.projectKey).join(' · ')}</span>
                </>
              ) : (
                <span>
                  맡는 프로젝트{' '}
                  <span className="text-xs text-muted-foreground">— 멤버이고 저장소가 연결된 프로젝트 없음</span>{' '}
                  <Link to="/projects" className="text-xs text-primary hover:underline">
                    프로젝트에 추가하러 가기
                  </Link>
                </span>
              )}
            </li>
            <li className="flex flex-wrap items-center gap-x-2">
              <CheckMark ok={seatOk} />
              {target ? (
                <>
                  <span>실행 환경 여유</span>
                  <span className="text-xs text-muted-foreground">{locationCapacityText(target)}</span>
                </>
              ) : (
                <>
                  <span>실행 환경 없음</span>
                  <Link to="/settings/agents/locations" className="text-xs text-primary hover:underline">
                    실행 환경 추가
                  </Link>
                </>
              )}
            </li>
          </ul>
          {dirty && draft && (
            <p
              className="max-w-2xl rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
              data-testid="agent-runtime-unsaved"
            >
              저장하지 않은 작업 설정 변경({draft.dirtyLabels.join(', ')})
            </p>
          )}
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {failedOn && (
          <>
            {/* 실행 중의 재시작·종료는 요약 카드 ⋯ 메뉴로 옮겼다(WP-2823). 실패면 고친 설정을 저장하고 다시 켠다 — 하던 일이 있으면 확인 창을 먼저 거친다. */}
            <Button size="sm" variant="outline" disabled={pendingReq || (draft?.missingRequired ?? false)} onClick={onRetryClick} data-testid="agent-runtime-start">
              재시작
            </Button>
            <Button size="sm" variant="outline" disabled={pendingReq} onClick={onStop} data-testid="agent-runtime-stop">
              종료
            </Button>
          </>
        )}
        {off && (
          <>
            <Button size="sm" disabled={pendingReq || blocked != null} onClick={onStart} data-testid="agent-runtime-start">
              {dirty ? '저장하고 시작' : '시작'}
            </Button>
            {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
          </>
        )}
      </div>

      {/* 확인 창 ① — 하던 일이 있는 중(작업 중·차단됨, 실패 포함)에 지금 적용·재시작. 하던 일이 없으면 확인 없이 바로 한다.
          문구·이슈 키·보낼 동작은 창을 열 때 것으로 고정된다(WP-2018 리뷰 후속) — 지금 적용만 확정 시점의 최신 설정을 보낸다. */}
      <AlertDialog open={nowConfirm != null} onOpenChange={(o) => !o && setNowConfirm(null)}>
        <AlertDialogContent size="sm" data-help="agent.status.run">
          <AlertDialogHeader>
            <AlertDialogTitle>{restartConfirm ? '지금 재시작할까요?' : '지금 적용할까요?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {nowConfirm?.situation}{' '}
              {restartConfirm ? '지금 재시작하면' : '지금 적용하면'} 작업 공간을 새 설정으로 다시 띄우고, 뜬 뒤{' '}
              {nowConfirm?.issueKey ? `${nowConfirm.issueKey} ${keyObjectParticle(nowConfirm.issueKey)}` : '하던 이슈를'} 이어 받습니다.
              커밋하지 않은 변경은 작업 공간에 남습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                // 게이트는 단추를 누른 시점에 거쳤고, 문구·이슈 키·보낼 동작(retry·restart)은 창을 열 때 것으로 고정한다 — 확정 시점에 held 를 다시 읽지 않는다(WP-2018 리뷰 후속).
                // 지금 적용만 applyNow 를 불러 확정 시점의 최신 설정을 보낸다(위 applyNow 주석).
                if (nowConfirm != null) {
                  if (nowConfirm.kind === 'apply') applyNow();
                  else nowConfirm.run();
                }
                setNowConfirm(null);
              }}
            >
              {restartConfirm ? '재시작' : '지금 적용'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 종료 확인 창(WP-1514) — 하던 일이 있을 때만(차단됐는데 이슈 키가 아직 없어도). 종료는 작업 공간을 지우니 끊길 이슈와, 마치게 하는 방법(「새 작업 받기」 끄기)을 알린다. */}
      <AlertDialog open={stopConfirm != null} onOpenChange={(open) => !open && setStopConfirm(null)}>
        <AlertDialogContent size="sm" data-help="agent.status.run">
          <AlertDialogHeader>
            <AlertDialogTitle>{agent.name} {keyObjectParticle(agent.name)} 종료할까요?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-1">
                {/* 키가 있으면 끊길 이슈를 조사와 함께 적고, 비면 「하던 일이」로 받친다 — 문장 자리만 바꾼다(WP-2018). */}
                <p>
                  {confirmKeys.length > 0
                    ? `하던 작업 ${confirmKeys.join(', ')} ${keySubjectParticle(confirmKeys.at(-1) ?? '')} 끊기고, 작업 공간의 커밋·push 하지 않은 변경은 지워집니다.`
                    : '하던 일이 끊기고, 작업 공간의 커밋·push 하지 않은 변경은 지워집니다.'}
                </p>
                <p>하던 작업을 마치게 하려면 「새 작업 받기」를 먼저 끄세요.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setStopConfirm(null);
                action.mutate('stop');
              }}
            >
              종료
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** 「동시 진행」에서 고를 수 있는 값 — 서버(PUT slot-limit)는 1~20 을 받고, 화면은 고르기 쉬운 값만 보인다(WP-2239). */
const SLOT_LIMIT_CHOICES = [1, 2, 3, 5, 10, 15, 20];

/**
 * 「동시 진행」 행(WP-1754) — 이 AI 가 한 번에 맡는 이슈 수. 템플릿 기본값을 고르면 null 을 보내 「기본을 따름」으로 되돌린다.
 * 바꿔도 다시 띄우지 않고, 이미 맡은 이슈는 마친 뒤 새 상한이 적용된다.
 * 「지금 n개 진행 중」 설명과 그 자리 조회는 뺐다(WP-2823) — 요약 카드를 줄이려는 정돈이라 행은 값 고르기만 한다.
 */
function SlotLimitRow({ agentId, saved }: { agentId: number; saved: AgentRuntimeSetting }) {
  const mut = useSetAgentSlotLimit(agentId);
  // 요청 중이면 보낸 값을 바로 보인다(null 은 기본값). 실패하면 진행 중 값이 사라져 저장된 값으로 돌아간다.
  const value = mut.isPending ? (mut.variables ?? saved.defaultSlotLimit) : saved.effectiveSlotLimit;
  // 지금 값과 템플릿 기본값이 선택지 밖이어도(템플릿·API 는 1~20 아무 값이나 줄 수 있다, WP-2239) 목록에 끼워 기본으로 되돌릴 수 있게 한다.
  const choices = [...new Set([...SLOT_LIMIT_CHOICES, value, saved.defaultSlotLimit])].sort((a, b) => a - b);
  const onChange = (next: string) => {
    const n = Number(next);
    mut.mutate(n === saved.defaultSlotLimit ? null : n);
  };
  return (
    <div className="py-2">
      <SettingsToggleRow
        label="동시 진행"
        data-testid="agent-slot-limit"
        control={
          <Select value={String(value)} onValueChange={onChange} disabled={mut.isPending}>
            <SelectTrigger className="w-32" aria-label="동시 진행" data-testid="agent-slot-limit-select">
              {/* 선택값에는 「(기본)」을 붙이지 않는다(WP-2823) — 목록 항목에만 붙는다. */}
              <SelectValue>{value}개</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {choices.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}개{n === saved.defaultSlotLimit ? ' (기본)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </div>
  );
}

/** 아직 판정하지 못한 항목 — 통과·필요 어느 쪽도 아니라 흐린 줄표로 둔다(계정 정보를 받는 중·못 받음). */
function UnknownMark() {
  return <Minus className="size-4 shrink-0 text-muted-foreground" aria-label="확인 못 함" />;
}

/** 확인 항목 표시 — 통과 ✓(성공 색), 아니면 ✗(경고 색). */
function CheckMark({ ok }: { ok: boolean }) {
  return ok ? (
    <Check className="size-4 shrink-0 text-success" aria-label="통과" />
  ) : (
    <X className="size-4 shrink-0 text-warning" aria-label="필요" />
  );
}
