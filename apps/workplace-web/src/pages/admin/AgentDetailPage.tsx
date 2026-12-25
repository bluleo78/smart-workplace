// ADMIN — 에이전트 상세 페이지(WP-1281) /settings/agents/:id. 예전 목록 오른쪽 시트를 설정 폼 페이지로 옮겼다.
// 섹션 순서: 상태 → 기본 정보 → 역할 할당 → 맡은 일과 지시 → 실행 → 코드 저장소 → 위험 구역.
// 실행 방식은 서버가 판정한 runMode(WP-1273)로 고른다. Works 가 실행하는 AI 의 작업 설정 초안은 상태(저장하고 시작)와 실행(작업 설정)이
// 함께 보므로 여기서 한 번 만들어 내려준다.
// 설명·주의는 매뉴얼 17장 「에이전트 상세를 연다」(agent) 이하 도움말 절에 있다(WP-1507) — 섹션·묶음·대화상자의 data-help 가 맞는 절로 잇고,
// AI 화면 참고는 그 대표 절 요약 + 이 에이전트(focus)로 만든다. 로딩·오류 화면도 같은 화면 이름으로 등록해 칩이 흔들리지 않게 한다.

import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { useProvideHelpValues } from '@/components/help/helpValues';
import { SettingsPage } from '@/components/layout/SettingsPage';
import { LoadErrorState } from '@/components/LoadErrorState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AgentBadge } from '@/components/users/AgentBadge';
import { agentRunEvidence } from '@/lib/aiScreenContext/builders/agentRun';
import type { SettingsAiContextInput } from '@/lib/aiScreenContext/builders/settings';
import type { FactValue } from '@/lib/aiScreenContext/common';
import { isNotFoundError } from '@/lib/api-error';
import { parseId } from '@/lib/historyParam';
import { cn, usernameHandle } from '@/lib/utils';

import { useAgentRuntimeSetting, useAgentTemplates } from '../../hooks/queries/useAgentRuntime';
import { useAgent } from '../../hooks/queries/useAgents';
import { runModeCards } from '../../lib/agentRunMode';
import { isFailureHeldUntilIdle, workResourceText } from '../../lib/agentRuntimeStatus';
import type { AgentResponse } from '../../types/agent';
import type { AgentRuntimeSetting, AgentTemplate } from '../../types/agentRuntime';
import {
  AgentBasicInfoSection,
  AgentDangerSection,
  AgentDutySection,
  AgentRepoSection,
  AgentRolesSection,
} from './components/agent-detail/AgentProfileSections';
import { AgentRunSection } from './components/agent-detail/AgentRunSection';
import { AgentStatusSection, type WorksRun } from './components/agent-detail/AgentStatusSection';
import { useAgentStartChecks } from './components/agent-detail/useAgentStartChecks';
import { useWorkSettingsDraft } from './components/agent-detail/useWorkSettingsDraft';

/**
 * 에이전트 상세의 대표 도움말 절과 화면 이름(WP-1507) — 로딩·오류·본 화면 모든 분기가 같은 값을 쓴다.
 * 화면 이름은 옛 설정 가이드 제목(「설정 · 에이전트 상세」)과 같게 둬 AI 칩 문구가 바뀌지 않게 한다.
 */
const AGENT_DETAIL_HELP = { id: 'agent', name: '에이전트 상세' };

/**
 * 에이전트 상세 화면 틀 — 모든 분기(로딩·오류·없음·본 화면)가 같은 뒤로가기·폼 폭·도움말 절로 SettingsPage 를 띄우게 한 곳에 묶는다.
 * 제목은 본 화면만 에이전트 이름으로 바꾸고, 나머지 분기는 화면 이름 그대로 둔다.
 */
function AgentDetailFrame({
  backButton,
  title = '에이전트 상세',
  ...rest
}: {
  backButton: ReactNode;
  title?: ReactNode;
  meta?: ReactNode;
  aiContext?: SettingsAiContextInput | null;
  'data-testid'?: string;
  children: ReactNode;
}) {
  return <SettingsPage title={title} icon={backButton} width="form" help={AGENT_DETAIL_HELP} {...rest} />;
}

export default function AgentDetailPage() {
  const params = useParams<{ id: string }>();
  const navigate = useNavigate();
  const id = parseId(params.id ?? null);
  const agent = useAgent(id);

  // 뒤로가기 단추 — 제목 왼쪽에 두는 관례(#102, UserDetailPage 와 같다). 모바일은 상세 헤더의 ‹ 가 대신한다.
  const backButton = (
    <Button variant="ghost" size="icon" onClick={() => navigate('/settings/agents')} aria-label="목록으로 돌아가기" title="목록으로 돌아가기">
      <ArrowLeft className="h-4 w-4" />
    </Button>
  );

  if (agent.isLoading) {
    return (
      <AgentDetailFrame backButton={backButton}>
        <div className="space-y-4 py-6">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-56" />
        </div>
      </AgentDetailFrame>
    );
  }
  if (agent.isError && !agent.data && !isNotFoundError(agent.error)) {
    // 일시적인 실패(네트워크·5xx) — 지워졌다고 말하지 않고 다시 시도할 수 있게 한다.
    // 받아 둔 상세가 있으면(저장 뒤 다시 받기만 실패) 화면을 그대로 둔다 — 오류 화면으로 바꾸면 저장하지 않은 입력을 잃는다(WP-2279).
    return (
      <AgentDetailFrame backButton={backButton}>
        <LoadErrorState title="에이전트를 불러오지 못했습니다" queries={[agent]} testId="agent-detail-error" />
      </AgentDetailFrame>
    );
  }
  if (!agent.data || (agent.isError && isNotFoundError(agent.error))) {
    // 잘못된 주소·지워진 AI — 주소를 조용히 고치지 않고 안내한다.
    // 받아 둔 상세가 있어도 다시 받기가 404 면(열어 둔 사이 지워짐) 다시 시도 줄 대신 이 안내를 보인다 — 다시 해도 되지 않는다(WP-2279).
    return (
      <AgentDetailFrame backButton={backButton}>
        <p className="py-6 text-sm text-muted-foreground" data-testid="agent-detail-notfound">
          에이전트를 찾을 수 없습니다. 삭제됐거나 주소가 잘못됐습니다.
        </p>
      </AgentDetailFrame>
    );
  }
  // 받아 둔 상세는 있는데 다시 받기가 실패했다(저장 뒤·다시 열 때·창 포커스) — 화면은 그대로 두고(입력을 잃지 않게)
  // 보이는 값이 낡았을 수 있다고 위에 한 줄 알리고 다시 시도할 수 있게 한다(WP-2279 리뷰 후속).
  const staleNotice = agent.isError ? (
    <LoadErrorState
      variant="banner"
      className="rounded-md border"
      title="최신 내용을 불러오지 못했습니다 — 보이는 값이 낡았을 수 있습니다."
      queries={[agent]}
      testId="agent-detail-stale"
    />
  ) : null;
  // key — 다른 AI 로 바뀌면(목록 → 다른 상세, 캐시된 상세로 바로 옮김 포함) 모든 섹션의 입력 초안을 새로 채운다.
  // 섹션마다 key 를 따로 달지 않는다 — 형제 섹션에 같은 key(agent.id)를 달면 React 가 중복 key 로 섹션을 겹쳐 그린다(WP-2377).
  return <AgentDetail key={agent.data.id} agent={agent.data} backButton={backButton} staleNotice={staleNotice} />;
}

function AgentDetail({ agent, backButton, staleNotice }: { agent: AgentResponse; backButton: ReactNode; staleNotice: ReactNode }) {
  const templates = useAgentTemplates();
  // 도움말 패널의 `{agent.username}` 자리표시를 이 에이전트의 아이디로 채운다(WP-1505 — 화면이 값을 주는 첫 예).
  useProvideHelpValues({ placeholders: { 'agent.username': agent.username } });
  const worksMode = agent.runMode === 'WORKSPACE';
  const setting = useAgentRuntimeSetting(agent.id, worksMode);
  const saved = worksMode ? (setting.data ?? null) : null;
  const template = templates.data?.find((t) => t.name === saved?.templateName) ?? null;
  const draft = useWorkSettingsDraft(template, saved);
  const worksRun: WorksRun | null = template ? { template, saved, draft } : null;
  // 실행 근거(WP-1511) — 실행 전 확인 계산을 여기서 한 번 부른다(상태 섹션과 같은 쿼리 키라 다시 받지 않음).
  // worksRun 이 null 이면(Works 가 실행하지 않음·실행 설정 403) 훅은 조회를 끄고, 근거도 싣지 않는다(받지 못한 값은 싣지 않는다).
  const { blockReason } = useAgentStartChecks(agent, worksRun);
  const runEvidence = worksRun
    ? agentRunEvidence({ status: saved?.status ?? 'OFF', desired: saved?.desired ?? null, observed: saved?.observed ?? null, held: isFailureHeldUntilIdle(saved), blockReason })
    : [];
  return (
    <AgentDetailView
        agent={agent}
        backButton={backButton}
        templates={templates.data}
        saved={saved}
        template={template}
        worksRun={worksRun}
        runEvidence={runEvidence}
        staleNotice={staleNotice}
      />
  );
}

type AgentDetailViewProps = {
  agent: AgentResponse;
  backButton: ReactNode;
  templates: AgentTemplate[] | undefined;
  saved: AgentRuntimeSetting | null;
  template: AgentTemplate | null;
  worksRun: WorksRun | null;
  /** 다시 받기 실패 안내 — 받아 둔 값을 보이는 중일 때만 있다(WP-2279). */
  staleNotice: ReactNode;
};

function AgentDetailView({
  agent,
  backButton,
  templates,
  saved,
  template,
  worksRun,
  runEvidence,
  staleNotice,
}: AgentDetailViewProps & { runEvidence: Array<[string, FactValue]> }) {
  // 머리 배지 — 지금 실행 방식(기본·Claude Code 등·외부).
  const modeTitle =
    agent.runMode === 'WORKSPACE' ? (template?.card.title ?? null) : runModeCards(templates).find((c) => c.id === agent.runMode)?.title;
  const personal = agent.type === 'PERSONAL';

  return (
    <AgentDetailFrame
      backButton={backButton}
      // 모바일은 Page.Header 가 meta 를 그리지 않아, AI 표식(에이전트 배지)을 이름 옆 제목에 둔다(WP-2823).
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate" title={agent.name}>
            {agent.name}
          </span>
          <AgentBadge size="xs" />
        </span>
      }
      meta={
        // 좁은 창에서는 이름보다 먼저 줄어든다(WP-3548) — shrink 를 제목보다 훨씬 크게 두고, 들어가지 않는 항목은 통째로 다음 줄로 밀려
        // h-6 한 줄 밖에서 가려진다(반쯤 잘린 조각이 없다). 폭 0 의 before 가 첫 줄을 차지해 배지 하나도 안 들어가면 배지까지 밀린다.
        // row-reverse 라 DOM 앞 항목이 마지막까지 남는다: 아이디 → 실행 방식 → 「사용 중지」 순으로 숨고, 보이는 순서는 아이디·방식·사용 중지다.
        // 꺼진 에이전트면 「사용 중지」 한 칸 5rem(배지 65px + 간격 8px, 글꼴 폭 차이 여유)은 줄이지 않아 긴 이름이 대신 말줄임된다. 다만 왼쪽 묶음(100%)에서
        // 이름 몫 --name-share(← 단추·이름·에이전트 배지, 앱 메뉴를 숨겼으면 여는 단추까지)를 빼고 그 칸이 안 남으면 자리를 0 으로 풀어 이름을 먼저 보인다.
        // *999 는 자리를 0 아니면 5rem 으로 만든다.
        <span
          className={cn(
            !agent.isActive &&
              'min-w-[clamp(0px,(100%-var(--name-share)-5rem)*999,5rem)] [--name-share:12.5rem] [[data-ai-left-group]:has([data-sidebar-open])_&]:[--name-share:15rem]',
            "flex h-6 shrink-[99999] flex-row-reverse flex-wrap content-start items-center justify-end gap-x-2 overflow-hidden text-sm text-muted-foreground before:h-6 before:w-0 before:content-['']",
          )}
        >
          {!agent.isActive && <Badge variant="outline">사용 중지</Badge>}
          {/* 작업 공간 방식의 이름은 「실행 · 방식」 제목이 보이니 여기선 빼고(WP-2823), 그 밖(기본·외부)은 이 배지가 유일한 표기다. */}
          {agent.runMode !== 'WORKSPACE' && modeTitle && <Badge variant="secondary">{modeTitle}</Badge>}
          <span className="whitespace-nowrap">{usernameHandle(agent.username)}</span>
        </span>
      }
      // 화면에서 뺀 설명(계정 조건·자원·키 교체·연결 방법)은 매뉴얼 도움말 절에 있다 — AI 화면 참고는 그 대표 절 요약으로(WP-1507, AgentDetailFrame).
      data-testid="agent-detail-page"
      // WP-414: AI 화면 맥락 — 저장된 값만(이름·아이디·실행 방식·사용 여부).
      // WP-1507: 옛 가이드가 실행 방식마다 고르던 문장 중 화면 값인 것(지금 실행 방식·작업 공간 자원)은 받은 데이터에서 싣는다 —
      // 방식 정의를 받는 동안(modeTitle·template 이 없음)에는 싣지 않는다(null 은 buildFacts 가 뺀다).
      aiContext={{
        focus: {
          type: '에이전트',
          label: agent.name,
          refs: { username: agent.username },
          facts: [
            ['아이디', agent.username],
            ['실행 방식', modeTitle ?? null],
            ['사용', agent.isActive ? '사용 중' : '사용 중지'],
            ['자원', template ? workResourceText(template) : null],
            // WP-1511 실행 상태 근거 — 이 화면이 이미 받은 값만(상태·실패 사유·AI 상태·실행 전 확인). 합쳐도 상한(12) 안.
            ...runEvidence,
          ],
        },
      }}
    >
      {staleNotice}
      <AgentStatusSection agent={agent} worksRun={worksRun} modeTitle={modeTitle ?? null} />
      <AgentBasicInfoSection agent={agent} />
      {!personal && <AgentRolesSection agent={agent} />}
      <AgentDutySection agent={agent} />
      <AgentRunSection agent={agent} templates={templates} worksRun={worksRun} savedTemplateName={saved?.templateName ?? null} savedLocationId={saved?.locationId ?? null} />
      {agent.runMode !== 'SERVER' && !personal && <AgentRepoSection agent={agent} />}
      {!personal && <AgentDangerSection agent={agent} />}
    </AgentDetailFrame>
  );
}
