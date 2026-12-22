// 에이전트 화면 「실행 환경」 탭(WP-1281) — 예전 「AI 실행 위치」 화면(WP-1256)을 옮겼다. 실행 환경 = 연결 프로그램을 설치한 클러스터 네임스페이스 하나.
// 설명·이름은 줄바꿈한다(WP-2762 — 390px 에서 「⋯」 메뉴가 밀려나지 않게).
// 표(이름·설명·기본·연결 상태·이 환경의 AI·최대 AI 수) + 「+ 실행 환경 추가」(머리 단추) → 연결 토큰 1회 표시 + 설치 순서 + ⋯ 메뉴(기본 지정·이름/최대 AI 수·토큰 재발급·삭제).
// 화면 위 설명 문단과 설치 문제 해결은 매뉴얼 17장 도움말 절(agents.locations 층, WP-1507)로 옮겼다 — 칸·대화상자의 data-help 가 그 절로 잇는다.

import { AlertTriangle, MoreHorizontal, Plus, Server } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu';
import { IconHint } from '@/components/overlay/IconHint';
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
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { StatusBadge } from '@/components/ui/status-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { formatRelativeTime } from '@/lib/formatters';

import {
  useAgentLocations,
  useAgentRuntimeSummaries,
  useDeleteAgentLocation,
  useRotateAgentLocationToken,
  useSetDefaultAgentLocation,
} from '../../../hooks/queries/useAgentRuntime';
import {
  connectionPill,
  locationDeleteBlockReason,
  METRICS_INSTALL_HINT,
  metricsUnavailable,
  statusPill,
} from '../../../lib/agentRuntimeStatus';
import type { AgentLocation, AgentLocationTokenResponse, AgentRuntimeSummary } from '../../../types/agentRuntime';
import { AgentLocationFormDialog } from './AgentLocationFormDialog';
import { AgentLocationTokenDialog } from './AgentLocationTokenDialog';

/** AI 열에 이름을 보일 최대 수 — 넘으면 「외 N명」. */
const MAX_AGENT_NAMES = 3;

interface Props {
  /** 머리 「+ 실행 환경 추가」로 여는 창 — 단추는 페이지 머리(AgentManagementPage)에 있다. */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}

export function AgentLocationsTab({ createOpen, onCreateOpenChange }: Props) {
  const locations = useAgentLocations();
  // AI 열의 상태 글자(작업 중·대기 중 등) — 목록 「상태」 열과 같은 요약을 AI id 로 찾는다(실행 환경 응답을 넓히지 않게).
  const summaries = useAgentRuntimeSummaries();
  const summaryById = useMemo(() => new Map(summaries.data?.map((s) => [s.agentUserId, s])), [summaries.data]);
  const setDefault = useSetDefaultAgentLocation();
  const rotate = useRotateAgentLocationToken();
  const remove = useDeleteAgentLocation();
  // 고칠 실행 환경 — null 이면 닫힘. 추가는 머리 단추(createOpen)가 연다.
  const [editing, setEditing] = useState<AgentLocation | null>(null);
  // 발급 직후 한 번만 보이는 토큰 + 처음 만든 실행 환경인지(설치 순서를 보일지).
  const [issued, setIssued] = useState<{ res: AgentLocationTokenResponse; created: boolean } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'rotate' | 'delete'; location: AgentLocation } | null>(null);

  const rows = locations.data ?? [];

  return (
    // 탭 본문 전체가 「실행 환경」 도움말 절로 이어진다(WP-1507). 행 메뉴·대화상자는 각자 더 좁은 절을 단다.
    <div className="space-y-6" data-help="agents.locations">
      <div className="rounded-md border">
        <Table aria-label="실행 환경 목록">
          <TableHeader>
            <TableRow>
              <TableHead>실행 환경</TableHead>
              {/* 좁은 화면은 연결·AI·최대 AI 수 열을 숨기고 이름 아래 줄로 모은다. */}
              <TableHead className="hidden md:table-cell">연결</TableHead>
              <TableHead className="hidden md:table-cell">AI</TableHead>
              <TableHead className="hidden text-right md:table-cell">최대 AI 수</TableHead>
              {/* WP-2866: 동작 열 이름을 스크린 리더에 알린다 */}
              <TableHead className="w-10"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {locations.isLoading ? (
              <TableSkeletonRows columns={5} rows={3} />
            ) : rows.length === 0 ? (
              <TableEmptyRow
                colSpan={5}
                icon={Server}
                message="실행 환경 없음"
                description="AI가 실행될 클러스터 실행 환경을 추가해 연결하세요."
                emptyAction={
                  <Button size="sm" onClick={() => onCreateOpenChange(true)}>
                    <Plus className="mr-1.5 size-4" aria-hidden="true" />
                    실행 환경 추가
                  </Button>
                }
              />
            ) : (
              rows.map((l) => {
                const pill = connectionPill(l.connection);
                const deleteBlocked = locationDeleteBlockReason(l);
                const quotaShort = quotaShortBy(l);
                const reported = l.lastSeenAt ? `${formatRelativeTime(l.lastSeenAt)} 보고` : null;
                return (
                  <TableRow key={l.id} data-testid={`agent-location-row-${l.id}`} className="align-top">
                    <TableCell className="whitespace-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium [overflow-wrap:anywhere] whitespace-normal">{l.name}</span>
                        {l.isDefault && <Badge variant="secondary">기본</Badge>}
                      </div>
                      {/* 표 칸은 줄바꿈을 막으므로(whitespace-nowrap) 긴 설명이 한 줄로 늘어 「⋯」 메뉴를 화면 밖으로 밀었다(WP-2762) — 설명만 줄바꿈을 켠다. 하이픈·공백 없는 긴 낱말(긴 이름·URL)도 끊도록 break-words 가 아니라 overflow-wrap:anywhere(자동 표 레이아웃의 최소 폭을 줄인다). */}
                      {l.description && <p className="mt-0.5 text-xs [overflow-wrap:anywhere] whitespace-normal text-muted-foreground">{l.description}</p>}
                      {quotaShort !== null && <QuotaCapacityNote quotaCapacity={quotaShort} testId={`agent-location-quota-capacity-${l.id}`} />}
                      {/* 모바일 전용 — 숨긴 연결·최대 AI 수·AI 열의 값 */}
                      <div className="mt-1.5 space-y-1 md:hidden" data-testid={`agent-location-meta-${l.id}`}>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <StatusBadge type={pill.type}>{pill.label}</StatusBadge>
                          <span>
                            {reported ? `${reported} · ` : ''}AI {l.used} / {l.capacity}
                          </span>
                          {metricsUnavailable(l) && <MetricsUnavailableNote testId={`agent-location-metrics-unavailable-m-${l.id}`} />}
                        </div>
                        {l.agents.length > 0 && <LocationAgents agents={l.agents} summaryById={summaryById} compact />}
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <div className="flex flex-col items-start gap-0.5">
                        <div className="flex flex-wrap items-center gap-x-1.5">
                          <StatusBadge type={pill.type} data-testid={`agent-location-connection-${l.id}`}>
                            {pill.label}
                          </StatusBadge>
                          {metricsUnavailable(l) && <MetricsUnavailableNote testId={`agent-location-metrics-unavailable-${l.id}`} />}
                        </div>
                        {reported && <span className="text-xs text-muted-foreground">{reported}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell" data-testid={`agent-location-agents-${l.id}`}>
                      {l.agents.length > 0 ? (
                        <LocationAgents agents={l.agents} summaryById={summaryById} />
                      ) : (
                        <span className="text-xs text-muted-foreground">AI 없음</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-right md:table-cell" data-testid={`agent-location-seats-${l.id}`}>
                      <span className="tabular-nums">
                        {l.used} / {l.capacity}
                      </span>
                      <p className="text-xs text-muted-foreground">실행 중 / 최대</p>
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`${l.name} 메뉴`}
                            data-testid={`agent-location-menu-${l.id}`}
                            data-help="agents.locations.menu"
                          >
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        {/* 메뉴는 포털로 그려져 행 밖에 있다 — 열린 메뉴 항목을 만질 때도 같은 절이 보이게 메뉴에도 단다. */}
                        <DropdownMenuContent align="end" className="max-w-72" data-help="agents.locations.menu">
                          {!l.isDefault && <DropdownMenuItem onSelect={() => setDefault.mutate(l.id)}>기본으로 지정</DropdownMenuItem>}
                          <DropdownMenuItem onSelect={() => setEditing(l)}>이름·최대 AI 수 바꾸기</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setConfirm({ kind: 'rotate', location: l })}>토큰 재발급</DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {/* 삭제 막힘은 서버 거절 조건과 같다(기본이거나 이 환경을 고른 실행 설정이 있음) — 막힌 이유를 항목 안에 보인다. */}
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={deleteBlocked != null}
                            onSelect={() => setConfirm({ kind: 'delete', location: l })}
                            data-testid={`agent-location-delete-${l.id}`}
                          >
                            <span className="flex flex-col">
                              <span>삭제</span>
                              {deleteBlocked && <span className="text-xs text-muted-foreground">{deleteBlocked}</span>}
                            </span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {(createOpen || editing != null) && (
        <AgentLocationFormDialog
          location={editing}
          onClose={() => {
            setEditing(null);
            onCreateOpenChange(false);
          }}
          onCreated={(res) => setIssued({ res, created: true })}
        />
      )}

      <AgentLocationTokenDialog
        // 실행 환경마다 새로 그린다 — 앞 환경에 넣은 내부 IP 가 다음 환경의 설치 명령에 남지 않게.
        key={issued?.res.location.id ?? 'closed'}
        issued={issued?.res ?? null}
        showInstall={issued?.created ?? false}
        onClose={() => setIssued(null)}
      />

      <DeleteConfirmDialog
        open={confirm?.kind === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        entityName="실행 환경"
        itemName={confirm?.location.name ?? ''}
        description={`「${confirm?.location.name ?? ''}」 실행 환경을 삭제합니다. 설치한 연결 프로그램은 더 이상 연결되지 않으니 클러스터에서 helm uninstall 로 지우세요.`}
        onConfirm={() => confirm && remove.mutate(confirm.location.id, { onSuccess: () => setConfirm(null) })}
        data-help="agents.locations.menu"
      />
      <AlertDialog open={confirm?.kind === 'rotate'} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent data-help="agents.locations.menu">
          <AlertDialogHeader>
            <AlertDialogTitle>토큰 재발급</AlertDialogTitle>
            <AlertDialogDescription>
              「{confirm?.location.name}」의 연결 토큰을 새로 만듭니다. 지금 설치된 연결 프로그램은 바로 끊기니 새 토큰으로 바꿔
              주세요. 그동안 돌던 AI는 그대로 실행됩니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                confirm &&
                rotate.mutate(confirm.location.id, {
                  onSuccess: (res) => {
                    setConfirm(null);
                    setIssued({ res, created: false });
                  },
                })
              }
            >
              재발급
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * 이 실행 환경의 AI — 이름(상세로 가는 링크) · 지금 상태. 셋이 넘으면 「외 N명」.
 * compact(모바일)는 상태 없이 이름만 가운뎃점으로 잇는다.
 */
function LocationAgents({
  agents,
  summaryById,
  compact = false,
}: {
  agents: AgentLocation['agents'];
  summaryById: Map<number, AgentRuntimeSummary>;
  compact?: boolean;
}) {
  const shown = agents.slice(0, MAX_AGENT_NAMES);
  const rest = agents.length - shown.length;
  const restText = rest > 0 ? `외 ${rest}명` : null;
  if (compact) {
    return (
      <p className="text-xs text-muted-foreground">
        {shown.map((a, i) => (
          <span key={a.id}>
            {i > 0 && ' · '}
            <Link to={`/settings/agents/${a.id}`} className="text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
              {a.name}
            </Link>
          </span>
        ))}
        {restText && ` ${restText}`}
      </p>
    );
  }
  return (
    <ul className="space-y-0.5 text-sm">
      {shown.map((a) => {
        const s = summaryById.get(a.id);
        return (
          <li key={a.id} className="flex flex-wrap items-center gap-x-1.5">
            <Link to={`/settings/agents/${a.id}`} className="text-primary hover:underline">
              {a.name}
            </Link>
            {s && <span className="text-xs text-muted-foreground">· {statusPill(s.status, s.agentState).label}</span>}
          </li>
        );
      })}
      {restText && <li className="text-xs text-muted-foreground">{restText}</li>}
    </ul>
  );
}

/**
 * 사용량을 잴 수 없는 실행 환경 표시(WP-1280) — 연결 배지 옆 흐린 글씨. 마우스는 hover·포커스 툴팁, 터치는 탭 팝오버({@link IconHint})로
 * 이유와 metrics-server 설치 안내를 보인다. 글씨만으로도 뜻이 통해 안내를 못 봐도 잃는 정보가 없다.
 */
function MetricsUnavailableNote({ testId }: { testId: string }) {
  return (
    <IconHint label={METRICS_INSTALL_HINT} data-testid={testId}>
      <span className="cursor-default text-xs text-muted-foreground">사용량 측정 안 됨</span>
    </IconHint>
  );
}

/** 최대 AI 수가 클러스터 쿼터가 담을 수 있는 수보다 크면 그 수용량(경고 문구에 쓴다), 아니면 null(WP-1819) — 쿼터 없음·모름도 null 이라 경고하지 않는다. */
function quotaShortBy(l: AgentLocation): number | null {
  return l.quotaCapacity !== null && l.capacity > l.quotaCapacity ? l.quotaCapacity : null;
}

/**
 * 최대 AI 수가 클러스터 상한을 넘는다는 경고 한 줄(WP-1819) — 아이콘+문구의 정적 안내(role 없음, 경고 글자색 `text-warning-text` — AgentWorkBits 의 경고 줄과 같은 결).
 * 이름 칸 아래라 데스크톱·모바일 행에 모두 보인다. 넘는 만큼은 띄우려 해도 클러스터가 거절하기 때문에 미리 알린다.
 */
function QuotaCapacityNote({ quotaCapacity, testId }: { quotaCapacity: number; testId: string }) {
  return (
    <p className="mt-1 flex items-center gap-1 text-xs [overflow-wrap:anywhere] whitespace-normal text-warning-text" data-testid={testId}>
      <AlertTriangle className="size-3 shrink-0" aria-hidden />
      <span>클러스터 상한으로는 {quotaCapacity}명까지 띄울 수 있습니다</span>
    </p>
  );
}
