// 에이전트 화면 「목록」 탭(WP-1281) — 표에서 행을 누르면 상세 페이지(/settings/agents/:id)로 간다(예전 오른쪽 시트는 없앴다).
// 화면에는 목록과 지금 해야 할 일(공통 비서 지정 배너 — 0건 추가 안내는 표 빈 행, WP-2476)만 두고, 왜·주의는 매뉴얼 15장 도움말 절(agents.list 층, WP-1507)로 옮겼다.

import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { formatDateOnly } from '@/lib/formatters';
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea';
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink';

import { AvatarPicture } from '../../../components/users/AvatarPicture';
import { useAgentAccounts } from '../../../hooks/queries/useAgentAccounts';
import { useAgentRuntimeSummaries } from '../../../hooks/queries/useAgentRuntime';
import { useAgents } from '../../../hooks/queries/useAgents';
import { useWorkspaceAssistant } from '../../../hooks/queries/useAssistant';
import { type AssistantDesignationBanner, assistantDesignationBanner } from '../../../lib/agentAssistantBanner';
import type { AgentResponse } from '../../../types/agent';
import type { AgentAccountResponse } from '../../../types/agentAccount';
import { AgentAccountCell, AgentRunLocationCell, AgentRunModeCell, AgentRunStateCell, AgentRuntimeMetaBadge } from './AgentRuntimeCell';
import { NewAgentDialog } from './NewAgentDialog';

interface Props {
  /** 머리 「+ 새 에이전트」로 여는 창 — 단추는 페이지 머리(AgentManagementPage)에 있다. */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}

/** 공통 비서 지정 배너 문구 — 종류별(WP-2480). enableFirst 는 사용 중지·외부 실행 에이전트만 있어 서버가 지정을 거절하므로 먼저 바꿀 것을 안내한다(리뷰 후속). */
const DESIGNATION_BANNER_TEXT: Record<AssistantDesignationBanner, string> = {
  designate: '아직 공통 비서가 없어요. AI 계정이 연결된 에이전트를 골라 공통 비서로 지정하세요.',
  enableFirst:
    '아직 공통 비서가 없어요. 지금은 지정할 수 있는 에이전트가 없으니, 에이전트를 사용으로 켜고 외부 실행이면 실행 방식을 내부로 바꾼 뒤 공통 비서로 지정하세요.',
};

export function AgentListTab({ createOpen, onCreateOpenChange }: Props) {
  const navigate = useNavigate();
  // 개인 비서(자동 생성 AGENT) 포함 여부 토글. 기본 숨김 — 켜면 개인 비서까지 보인다.
  // 개인 비서는 주인이 관리하므로 관리자 목록에서는 숨기는 것이 기본이다(WP-1361 — WP-1281 의 기본 표시를 되돌림).
  const [includePersonal, setIncludePersonal] = useState(false);
  // 토글로 새 목록을 받는 동안 이전 목록을 둔다 — 표와 공통 비서 배너가 사라졌다 다시 생기지 않게(WP-2480).
  const agents = useAgents(includePersonal, { keepPrevious: true });
  // Works 가 실행하는 AI 의 실행 요약(WP-1255) — 목록 「상태」·「실행 환경」 열(WP-1513)의 상태 알약·처리 중 이슈·실행 위치.
  const summaries = useAgentRuntimeSummaries();
  // 행마다 찾지 않게 한 번 표로 — 표·모바일 두 배치가 같은 렌더에서 함께 부른다.
  const summaryById = useMemo(() => new Map(summaries.data?.map((s) => [s.agentUserId, s])), [summaries.data]);
  const summaryOf = (id: number) => summaryById.get(id) ?? null;
  // AI 계정 목록(WP-1451) — 목록 「계정」 열(WP-1513). 서버를 바꾸지 않고 계정마다 실린 「쓰는 AI」(agents[])를 뒤집어 AI id → 계정 표를 만든다.
  // 계정 목록을 못 읽으면(오류·권한) data 가 없어 모든 칸이 「—」 — 에이전트 목록 자체는 그대로 보인다.
  const accounts = useAgentAccounts();
  const accountByAgentId = useMemo(() => {
    const map = new Map<number, AgentAccountResponse>();
    for (const account of accounts.data ?? []) for (const bound of account.agents) map.set(bound.userId, account);
    return map;
  }, [accounts.data]);
  // 공통 비서 상태 — 표 배지 + 공통 비서 지정 배너.
  const ws = useWorkspaceAssistant();
  const isEmpty = !agents.isLoading && !agents.isError && (agents.data ?? []).length === 0;
  // WP-2476: 0건일 때만 숨은 개인 비서가 실제로 있는지 따로 조회한다 — 있을 때만 「개인 비서 표시」 힌트를 보이고,
  // 조회 실패·0건이면 힌트 없이 빈 행 문구만 보인다. 1건 이상이면 조회하지 않아 요청이 늘지 않는다.
  // 개인 비서만 센다 — 두 조회 사이에 다른 관리자가 일반 에이전트를 만들면 그 행이 섞여 들어와 힌트가 거짓이 된다.
  // 스위치를 켜면 표 목록과 같은 키(list(true))라 0건일 때 이 값도 비어 힌트가 저절로 사라진다 — 조건은 enabled 한 곳에만 둔다.
  const hiddenPersonal = useAgents(true, { enabled: isEmpty && !includePersonal });
  const hasHiddenPersonal = (hiddenPersonal.data ?? []).some((a) => a.type === 'PERSONAL');
  // 공통 비서 지정 배너 종류(WP-2480) — 표가 행을 보이는 동안(토글 중 이전 목록 포함)만 그 목록으로 판정한다.
  // 조회가 실패하면 표가 오류 행만 보이므로 배너도 숨긴다(표와 배너가 다른 말을 하지 않게).
  // WP-2476: 0건일 때 추가 안내는 표 빈 행 한 곳에만 둔다 — 빈 목록이면 판정 함수가 배너를 숨긴다(배너·빈 행·힌트 3중 노출 방지).
  const designationBanner = assistantDesignationBanner({
    agents: agents.isError ? undefined : agents.data,
    assistantLoaded: ws.data != null,
    assistantAgentUserId: ws.data?.agentUserId,
  });

  return (
    // 탭 본문 전체가 「목록」 도움말 절로 이어진다(WP-1507) — 더 좁은 칸(개인 비서 표시)은 안쪽에서 덮는다.
    <div className="space-y-6" data-help="agents.list">
      {/* 지금 해야 할 일 배너 — 공통 비서가 없으면 지정 안내, 사용 중지·외부 실행 에이전트만 있으면 먼저 바꾸라는 안내(WP-2480).
          개인 비서만 있으면 지정할 길이 없어 숨긴다. 이유(공통 비서가 없으면…)는 매뉴얼 도움말로 옮겼다. */}
      {designationBanner ? (
        <div
          data-testid="workspace-assistant-empty"
          data-kind={designationBanner}
          className="rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning-foreground"
        >
          {DESIGNATION_BANNER_TEXT[designationBanner]}
        </div>
      ) : null}

      {/* 개인 비서 표시 토글 — 켜면 구성원이 만든 개인 비서까지 목록에 보인다. */}
      <div className="flex items-center justify-end gap-2" data-help="agents.list.personal">
        <Switch
          id="include-personal"
          checked={includePersonal}
          onCheckedChange={setIncludePersonal}
          // 32×18 스위치 — 터치에서는 눌림 영역을 넓힌다(WP-734).
          className={HIT_AREA_COARSE_TIGHT}
          data-testid="include-personal-toggle"
        />
        <Label htmlFor="include-personal" className="text-sm text-muted-foreground">
          개인 비서 표시
        </Label>
      </div>

      <div className="rounded-md border">
        <Table aria-label="에이전트 목록">
          <TableHeader>
            <TableRow>
              <TableHead>에이전트</TableHead>
              {/* 좁은 화면은 나머지 열을 숨기고 이름 아래 한 줄로 모은다 — 표가 휴대폰 폭을 넘었다(WP-639) */}
              <TableHead className="hidden md:table-cell">아이디</TableHead>
              <TableHead className="hidden md:table-cell">유형</TableHead>
              {/* 실행 방식·상태·실행 환경을 세 열로 나눴다(WP-1513) — 한 칸에 쌓으면 행마다 높이가 달라졌다. */}
              <TableHead className="hidden md:table-cell">실행 방식</TableHead>
              {/* 묶인 AI 계정 이름(WP-1513) — 어느 계정으로 도는지 상세에 들어가지 않고 본다. */}
              <TableHead className="hidden md:table-cell">계정</TableHead>
              <TableHead className="hidden md:table-cell">상태</TableHead>
              <TableHead className="hidden md:table-cell">실행 환경</TableHead>
              <TableHead className="hidden md:table-cell">생성일</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {agents.isLoading ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                  로딩 중…
                </TableCell>
              </TableRow>
            ) : agents.isError ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-destructive">
                  목록을 불러오지 못했습니다
                </TableCell>
              </TableRow>
            ) : isEmpty ? (
              <TableEmptyRow
                colSpan={8}
                message="아직 에이전트가 없어요. 「+ 새 에이전트」로 추가한 뒤 공통 비서로 지정하세요."
                emptyAction={
                  hasHiddenPersonal ? (
                    <span data-testid="agent-personal-hint" className="text-xs">
                      개인 비서는 「개인 비서 표시」를 켜면 보여요.
                    </span>
                  ) : undefined
                }
              />
            ) : (
              (agents.data ?? []).map((a) => (
                <TableRow
                  key={a.id}
                  className="cursor-pointer"
                  data-testid={`agent-row-${a.id}`}
                  // WP-2529: 행은 포커스 대상(tabindex·aria-label)이 아니다 — 마우스는 행 클릭,
                  // 키보드·스크린 리더는 이름 링크가 진입점(RoleListPage 와 같은 방식)
                  onClick={() => navigate(`/settings/agents/${a.id}`)}
                >
                  <TableCell>
                    <div className="flex items-start gap-2.5 md:items-center">
                      {/* 아바타 — 올린 이미지(WP-1222) 또는 이름 첫 글자. AGENT 정체성 색(ai-accent)·둥근 네모. */}
                      <span
                        className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ai-accent-subtle text-xs font-semibold text-ai-accent"
                        aria-hidden
                        data-testid={`agent-avatar-${a.id}`}
                      >
                        <AvatarPicture userId={a.id} name={a.name} px={28} className="rounded-md">
                          {a.name.slice(0, 1)}
                        </AvatarPicture>
                      </span>
                      <div className="min-w-0">
                        {/* 행 onClick 과 겹쳐 두 번 이동하지 않게 전파를 막는다. 링크 글자 = 이름 그대로(낭독기 「이름, 링크」).
                            overflow 를 자르는 부모가 없어 포커스 링이 잘리지 않는다(WP-2529).
                            inline-block — 긴 이름이 두 줄로 꺾여도 포커스 링이 줄마다 조각나지 않고 한 상자로 둘러진다(WP-2529 리뷰 후속) */}
                        <Link
                          to={`/settings/agents/${a.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className={`inline-block max-w-full align-top font-medium break-words whitespace-normal md:whitespace-nowrap ${ROW_ENTRY_LINK_CLASS}`}
                        >
                          {a.name}
                        </Link>
                        {/* 사용 중지된 AI(삭제 때 기록이 남아 정지된 경우 포함, WP-705) — 상세의 「사용」으로 다시 쓸 수 있다. */}
                        {!a.isActive && (
                          <Badge variant="secondary" className="ml-2 align-middle" data-testid={`agent-inactive-${a.id}`}>
                            사용 중지
                          </Badge>
                        )}
                        {/* 모바일 전용 — 숨긴 아이디·유형·실행 방식·상태 열의 값(WP-639, 실행 환경은 상세에서) */}
                        <div
                          className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground md:hidden"
                          data-testid={`agent-meta-${a.id}`}
                        >
                          <span className="max-w-[60vw] truncate">{a.username}</span>
                          <AgentTypeBadge agent={a} />
                          <AgentRuntimeMetaBadge agent={a} summary={summaryOf(a.id)} />
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{a.username}</TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-type-${a.id}`}>
                    <AgentTypeBadge agent={a} />
                  </TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-cell-${a.id}`}>
                    <AgentRunModeCell agent={a} summary={summaryOf(a.id)} />
                  </TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-account-cell-${a.id}`}>
                    <AgentAccountCell agentId={a.id} account={accountByAgentId.get(a.id) ?? null} />
                  </TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-state-cell-${a.id}`}>
                    <AgentRunStateCell agent={a} summary={summaryOf(a.id)} />
                  </TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-location-cell-${a.id}`}>
                    <AgentRunLocationCell agent={a} summary={summaryOf(a.id)} />
                  </TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                    {formatDateOnly(a.createdAt)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <NewAgentDialog open={createOpen} onOpenChange={onCreateOpenChange} />
    </div>
  );
}

/** 에이전트 유형 배지 — 표의 유형 열과 모바일 이름 아래 줄이 같이 쓴다. */
export function AgentTypeBadge({ agent }: { agent: AgentResponse }) {
  if (agent.type === 'WORKSPACE') {
    // 공통 비서 = 이 화면의 초점이므로 채워진 primary 배지로 강조.
    return <Badge variant="default">공통</Badge>;
  }
  if (agent.type === 'PERSONAL') {
    // 개인 비서 = secondary 배지 + 소유자 이름(누구의 비서인지). 줄바꿈 방지.
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <Badge variant="secondary">개인</Badge>
        <span className="text-xs text-muted-foreground">{agent.ownerName ?? '소유자 미상'}</span>
      </span>
    );
  }
  // 일반 에이전트 = 가장 낮은 강조의 outline 배지.
  return <Badge variant="outline">일반</Badge>;
}
