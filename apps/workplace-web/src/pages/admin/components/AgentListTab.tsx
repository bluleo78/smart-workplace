// 에이전트 화면 「목록」 탭(WP-1281) — 표에서 행을 누르면 상세 페이지(/settings/agents/:id)로 간다(예전 오른쪽 시트는 없앴다).
// 폭별 배치(WP-2762): 모든 행은 이름/이메일 두 줄 고정, 모바일은 오른쪽에 상태·유형·실행 방식 두 줄, 데스크톱은 열 정리.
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
import { AgentAccountCell, AgentMobileRuntime, AgentRunLocationCell, AgentRunModeCell, AgentRunStateCell, AgentTypeBadge } from './AgentRuntimeCell';
import { NewAgentDialog } from './NewAgentDialog';

interface Props {
  /** 머리 「+ 새 에이전트」로 여는 창 — 단추는 페이지 머리(AgentManagementPage)에 있다. */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}

/** 공통 비서 지정 배너 문구 — 종류별(WP-2480). enableFirst 는 사용 중지·외부 실행 에이전트만 있어 서버가 지정을 거절하므로 먼저 바꿀 것(사용 켜기, 외부 실행이면 내부로)을 조건을 두어 한 줄로 안내한다. */
const DESIGNATION_BANNER_TEXT: Record<AssistantDesignationBanner, string> = {
  designate: '공통 비서 미지정',
  enableFirst: '공통 비서 미지정 — 사용으로 켜거나, 외부 실행이면 내부로 바꿔야 지정할 수 있음',
};

/** 표 열 수(에이전트·실행 방식·계정·상태·실행 환경·생성일) — 로딩·오류·빈 행의 colSpan. 폭에 따라 숨는 열이 있어도 가장 넓을 때 기준. */
const COLUMN_COUNT = 6;

/** 에이전트 칸 둘째 줄 — 아이디(멘션 handle)와 이메일. 이메일이 없거나 아이디와 같으면 하나만. */
function agentContact(a: AgentResponse): string {
  return a.email && a.email !== a.username ? `${a.username} · ${a.email}` : a.username;
}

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
              {/* 폭별 열(WP-2762) — 768~1279px 은 에이전트·실행 방식·상태, 1280px~ 에 계정·실행 환경, 1536px~ 에 생성일.
                  모바일(768 미만)은 에이전트 칸 안 오른쪽에 상태·유형·실행 방식을 두 줄로 모은다. 「아이디」 열은 에이전트 칸 둘째 줄로 합쳤다. */}
              <TableHead className="hidden md:table-cell">실행 방식</TableHead>
              {/* 묶인 AI 계정 이름(WP-1513) — 어느 계정으로 도는지 상세에 들어가지 않고 본다. */}
              <TableHead className="hidden xl:table-cell">계정</TableHead>
              <TableHead className="hidden md:table-cell">상태</TableHead>
              <TableHead className="hidden xl:table-cell">실행 환경</TableHead>
              <TableHead className="hidden 2xl:table-cell">생성일</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {agents.isLoading ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-8 text-center text-muted-foreground">
                  로딩 중…
                </TableCell>
              </TableRow>
            ) : agents.isError ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-8 text-center text-destructive">
                  목록을 불러오지 못했습니다
                </TableCell>
              </TableRow>
            ) : isEmpty ? (
              <TableEmptyRow
                colSpan={COLUMN_COUNT}
                message="에이전트 없음"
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
                  <TableCell className="w-full max-w-0">
                    {/* 모든 폭에서 이름/이메일 두 줄 고정(WP-2762) — 긴 글은 말줄임, title 로 전체. max-w-0 은 칸이 내용 폭으로 늘어 표가 넘치는 것을 막는다. */}
                    <div className="flex items-center gap-2.5">
                      {/* 아바타 — 올린 이미지(WP-1222) 또는 이름 첫 글자. AGENT 정체성 색(ai-accent)·둥근 네모, 32px. */}
                      <span
                        className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-ai-accent-subtle text-sm font-semibold text-ai-accent"
                        aria-hidden
                        data-testid={`agent-avatar-${a.id}`}
                      >
                        <AvatarPicture userId={a.id} name={a.name} px={32} className="rounded-md">
                          {a.name.slice(0, 1)}
                        </AvatarPicture>
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {/* 행 onClick 과 겹쳐 두 번 이동하지 않게 전파를 막는다. 링크 글자 = 이름 그대로(낭독기 「이름, 링크」).
                              말줄임(truncate)은 링크 자신에 둔다 — 부모에 두면 포커스 링이 잘린다(WP-2529). */}
                          <Link
                            to={`/settings/agents/${a.id}`}
                            onClick={(e) => e.stopPropagation()}
                            title={a.name}
                            className={`min-w-0 truncate font-medium ${ROW_ENTRY_LINK_CLASS}`}
                          >
                            {a.name}
                          </Link>
                          {/* 사용 중지된 AI(삭제 때 기록이 남아 정지된 경우 포함, WP-705) — 상세의 「사용」으로 다시 쓸 수 있다. */}
                          {!a.isActive && (
                            <Badge variant="secondary" className="shrink-0" data-testid={`agent-inactive-${a.id}`}>
                              사용 중지
                            </Badge>
                          )}
                          {/* 데스크톱 — 이름 옆 공통·개인 배지(일반은 표시 안 함). 모바일은 오른쪽 둘째 줄에 있다. */}
                          {(a.type === 'WORKSPACE' || a.type === 'PERSONAL') && (
                            <span className="hidden shrink-0 md:inline-flex" data-testid={`agent-type-${a.id}`}>
                              <AgentTypeBadge agent={a} />
                            </span>
                          )}
                        </div>
                        {/* 아이디 · 이메일 — 한 줄 말줄임 */}
                        <div className="truncate text-xs text-muted-foreground" title={agentContact(a)} data-testid={`agent-contact-${a.id}`}>
                          {agentContact(a)}
                        </div>
                      </div>
                      <AgentMobileRuntime agent={a} summary={summaryOf(a.id)} />
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-cell-${a.id}`}>
                    <AgentRunModeCell agent={a} summary={summaryOf(a.id)} />
                  </TableCell>
                  <TableCell className="hidden xl:table-cell" data-testid={`agent-account-cell-${a.id}`}>
                    <AgentAccountCell agentId={a.id} account={accountByAgentId.get(a.id) ?? null} />
                  </TableCell>
                  <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-state-cell-${a.id}`}>
                    <AgentRunStateCell agent={a} summary={summaryOf(a.id)} />
                  </TableCell>
                  <TableCell className="hidden xl:table-cell" data-testid={`agent-runtime-location-cell-${a.id}`}>
                    <AgentRunLocationCell agent={a} summary={summaryOf(a.id)} />
                  </TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground 2xl:table-cell">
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
