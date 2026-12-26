// 버전 상세(WP-888) — 머리(이름·상태·기간·설명·편집·출시), 진행 막대, 「영향 버전으로 붙은 결함 N건」, 두 탭
// (이 버전에 나가는 것 = 수정 버전 / 이 버전에서 난 결함 = 영향 버전). 각 탭은 이슈를 유형별로 묶어(프로젝트 유형 순서) 보인다.
import { ArrowLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext';
import { IssueStatusIcon } from '@/components/issues/IssueStatusIcon';
import { Page } from '@/components/layout/Page';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useIsMobile } from '@/hooks/useIsMobile';
import { showsUnavailable } from '@/lib/queryFailure';

import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { useIssueTypes } from '../../../hooks/queries/useIssueTypes';
import { useProject } from '../../../hooks/queries/useProjects';
import { useVersionIssues, useVersions, type VersionIssueKind } from '../../../hooks/queries/useVersions';
import { buildVersionDetailContext } from '../../../lib/aiScreenContext/builders/version';
import { kstDateKey } from '../../../lib/formatters';
import { peopleLabel } from '../../../lib/userStatus';
import {
  alsoInOtherVersions,
  daysLeftLabel,
  groupIssuesByType,
  versionDateText,
  versionDueState,
  versionIssuesUrl,
} from '../../../lib/versions';
import type { IssueResponse } from '../../../types/issue';
import { IssueStatusBadge } from '../components/IssueStatusBadge';
import { ProjectUnavailableState } from '../components/ProjectUnavailableState';
import { useVersionActions } from './useVersionActions';
import { useVersionStatusFocus } from './useVersionStatusFocus';
import { VersionFormDialog } from './VersionFormDialog';
import { VersionProgressBar } from './VersionProgressBar';
import { VersionReleaseDialog } from './VersionReleaseDialog';
import { VersionStatusBadge } from './VersionStatusBadge';

export default function VersionDetailPage() {
  const { key = '', versionId = '' } = useParams();
  const id = Number(versionId);
  const navigate = useNavigate();
  const project = useProject(key);
  // 버전 관리 권한은 서버 판정 플래그(WP-2264) — 멤버 역할로 다시 계산하지 않는다.
  const canManage = project.data?.viewerCanManageVersions === true;
  const versions = useVersions(key);
  const types = useIssueTypes(key);
  const fixIssues = useVersionIssues(key, 'fixVersion', id);
  const affectsIssues = useVersionIssues(key, 'affectsVersion', id);
  const actions = useVersionActions(key);
  // 상태 배지는 늘 한 곳에만 보인다 — 데스크톱은 머리 줄(meta), 본문 폭이 58rem(928px) 미만이면 머리 줄에서 빼고 본문 기간 줄 위(WP-3652).
  // 58rem 은 잰 값이다 — AI 단추까지 있으면 본문 860px 에서도 배지가 「2026년 1월 정기 배포」 길이의 이름을 자르고, 920px 부터 온전하다.
  // 모바일 헤더는 meta 를 그리지 않아 모바일에선 폭과 상관없이 본문 배지를 보인다(WP-1089).
  // 헤더가 모바일 모양으로 바뀌는 판정(useIsMobile)과 같은 훅을 써야 두 곳에 함께 보이거나 둘 다 빠지는 폭이 없다.
  const isMobile = useIsMobile();
  const [tab, setTab] = useState<VersionIssueKind>('fixVersion');
  const [editing, setEditing] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const version = (versions.data ?? []).find((v) => v.id === id) ?? null;
  // 출시·출시 취소·복원 뒤 누른 단추가 사라져도 포커스를 잃지 않게 한다(WP-3652).
  const statusFocus = useVersionStatusFocus(version?.status);
  const today = kstDateKey(new Date());
  useDocumentTitle([version?.name ?? '버전', project.data?.name]);
  // AI 화면 컨텍스트 — 조기 반환 앞에서 한 번만 등록한다(버전을 못 찾으면 null).
  useRegisterAiScreenContext(version ? buildVersionDetailContext({ projectKey: key, version, today }) : null);

  // 404·403 은 접근 불가, 그 밖의 실패(5xx·연결 끊김)는 다시 시도 안내 — 다시 부르는 동안에도 안내를 지킨다(WP-3049).
  // 이 화면의 다른 조회(버전·유형·버전 이슈)도 넘겨 다시 시도가 함께 실패한 것을 다시 부르게 한다(WP-3049).
  // WP-3057: 데이터가 있는 채 일시 실패한 재조회는 화면을 유지한다 — 판정은 showsUnavailable.
  if (showsUnavailable(project)) {
    return (
      <ProjectUnavailableState query={project} projectKey={key} relatedQueries={[versions, types, fixIssues, affectsIssues]} />
    );
  }

  const back = () => navigate(`/projects/${key}/versions`);
  const dueLabel = version ? daysLeftLabel(version, today) : null;
  const overdue = version ? versionDueState(version, today) === 'overdue' : false;
  const start = versionDateText(version?.startDate);
  const rel = versionDateText(version?.releaseDate);
  const statusBadge = version ? <VersionStatusBadge status={version.status} /> : undefined;

  // 머리 줄 단추(WP-3652) — 편집 → 출시/출시 취소/복원 전부 보조 단추라, 제목 자리가 모자라면 ⋯ 로 접힌다.
  // AI 패널을 열면 화면이 364px 뿐이라 「출시」 하나만 남겨도 버전 이름이 잘린다.
  // 관리 권한이 없거나 버전이 없으면 undefined 라 빈 ⋯ 가 생기지 않는다.
  const manageable = canManage ? (version ?? undefined) : undefined;
  const headerButtons = manageable && (
    <>
      <Button variant="outline" onClick={() => setEditing(true)} data-testid="version-edit">
        편집
      </Button>
      {/* 상태마다 자리를 따로 둔다 — 한 자리에서 바꾸면 같은 단추가 재사용돼, 출시 뒤 돌아온 초점이 「출시 취소」에 놓인다. */}
      {manageable.status === 'UNRELEASED' && (
        <Button
          onClick={() => {
            statusFocus.remember();
            setReleasing(true);
          }}
          data-testid="version-release"
        >
          출시
        </Button>
      )}
      {manageable.status === 'RELEASED' && (
        <Button
          variant="outline"
          {...statusFocus.actionProps((onFailed) => actions.cancelRelease(manageable, onFailed))}
          data-testid="version-unrelease"
        >
          출시 취소
        </Button>
      )}
      {manageable.status === 'ARCHIVED' && (
        <Button
          variant="outline"
          {...statusFocus.actionProps((onFailed) => actions.restore(manageable, onFailed))}
          data-testid="version-restore"
        >
          복원
        </Button>
      )}
    </>
  );

  return (
    // 창 폭이 아니라 본문 폭(도움말·AI 패널이 열리면 줄어든다)으로 배지 자리를 정하려고 루트를 컨테이너로 둔다(WP-3652).
    <Page width="reading" className="@container/version-page" data-testid="version-detail-page">
      <Page.Header
        icon={
          <Button variant="ghost" size="icon" aria-label="버전 목록으로 돌아가기" onClick={back}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        }
        title={version?.name ?? '버전'}
        meta={
          statusBadge && (
            // 좁으면 버전 이름 자리를 남기려고 머리 줄에서 숨긴다(WP-3652).
            <div className="shrink-0 @max-[58rem]/version-page:hidden" data-testid="version-status-header">
              {statusBadge}
            </div>
          )
        }
        auxiliaryActions={headerButtons}
        // 모바일 헤더는 auxiliaryActions 를 보지 않으므로 같은 단추 묶음을 ⋯ 메뉴에도 넘긴다.
        mobileActions={headerButtons}
      />
      <Page.Body>
        {versions.isLoading ? (
          <p className="text-muted-foreground">로딩 중…</p>
        ) : !version ? (
          <div className="space-y-3" data-testid="version-not-found">
            <p className="text-sm text-muted-foreground">버전을 찾을 수 없습니다. 지워졌거나 다른 프로젝트의 버전일 수 있습니다.</p>
            <Button variant="outline" onClick={back}>
              버전 목록으로
            </Button>
          </div>
        ) : (
          <div className="space-y-6">
            <section className="space-y-2">
              <div className={isMobile ? undefined : 'hidden @max-[58rem]/version-page:block'} data-testid="version-status-body">
                {statusBadge}
              </div>
              <p className="text-sm text-muted-foreground" data-testid="version-period">
                {start ?? '시작일 없음'} ~ {rel ?? '출시일 없음'}
                {dueLabel && (
                  <span className={overdue ? 'ml-2 font-medium text-destructive' : 'ml-2'}>{dueLabel}</span>
                )}
              </p>
              {version.description && <p className="whitespace-pre-wrap text-sm">{version.description}</p>}
            </section>
            {/* 이슈도 영향 결함도 없으면 칸을 비워 두지 않는다 — 빈 칸도 위아래 간격을 한 번 더 차지한다(WP-1136). */}
            {(version.progress.done + version.progress.inProgress + version.progress.todo > 0 || version.affectsCount > 0) && (
              <section className="space-y-2">
                <VersionProgressBar progress={version.progress} testId="version-progress" />
                {version.affectsCount > 0 && (
                  <p className="text-sm text-muted-foreground" data-testid="version-affects-note">
                    영향 버전으로 붙은 결함 {version.affectsCount}건
                  </p>
                )}
              </section>
            )}

            <Tabs value={tab} onValueChange={(t) => setTab(t as VersionIssueKind)}>
              <TabsList>
                <TabsTrigger value="fixVersion" data-testid="version-tab-fix">
                  이 버전에 나가는 것 {fixIssues.data?.length ?? 0}
                </TabsTrigger>
                <TabsTrigger value="affectsVersion" data-testid="version-tab-affects">
                  이 버전에서 난 결함 {affectsIssues.data?.length ?? 0}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <IssueGroups
              projectKey={key}
              versionId={id}
              kind={tab}
              query={tab === 'fixVersion' ? fixIssues : affectsIssues}
              types={types.data ?? []}
            />
          </div>
        )}
      </Page.Body>

      <VersionFormDialog projectKey={key} open={editing} target={version} onClose={() => setEditing(false)} />
      <VersionReleaseDialog
        projectKey={key}
        version={releasing ? version : null}
        onClose={() => setReleasing(false)}
        onReleased={statusFocus.released}
      />
    </Page>
  );
}

/** 한 탭의 이슈 — 유형별 묶음 + 「이슈 목록에서 열기」. */
function IssueGroups({
  projectKey,
  versionId,
  kind,
  query,
  types,
}: {
  projectKey: string;
  versionId: number;
  kind: VersionIssueKind;
  query: { isLoading: boolean; isError: boolean; data: IssueResponse[] | undefined };
  types: Parameters<typeof groupIssuesByType>[1];
}) {
  const issues = query.data ?? [];
  // 묶음은 이슈·유형 목록이 바뀔 때만 다시 만든다(탭 전환·대화상자 열기 같은 다른 렌더에선 그대로).
  const groups = useMemo(() => groupIssuesByType(query.data ?? [], types), [query.data, types]);
  return (
    <div className="space-y-4" data-testid={`version-issues-${kind}`}>
      {query.isLoading ? (
        <p className="text-muted-foreground">로딩 중…</p>
      ) : query.isError ? (
        <p className="text-sm text-destructive">이슈를 불러오지 못했습니다.</p>
      ) : issues.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {kind === 'fixVersion' ? '이 버전에 나가는 이슈가 아직 없습니다.' : '이 버전에서 난 결함이 아직 없습니다.'}
        </p>
      ) : (
        <>
          <Link
            to={versionIssuesUrl(projectKey, kind, versionId)}
            className="inline-block text-sm text-primary hover:underline"
            data-testid="version-open-list"
          >
            이슈 목록에서 열기
          </Link>
          {groups.map((g) => (
            <section key={g.type?.id ?? 'none'} className="space-y-1" data-testid={`version-group-${g.type?.id ?? 'none'}`}>
              <h3 className="flex items-center gap-2 text-sm font-medium">
                {g.type ? <IssueTypeBadge type={g.type} /> : <span>유형 없음</span>}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">{g.issues.length}</span>
              </h3>
              <ul className="divide-y border-y">
                {g.issues.map((it) => (
                  <IssueRow key={it.number} issue={it} projectKey={projectKey} versionId={versionId} showAlso={kind === 'fixVersion'} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

/** 이슈 한 줄 — 상태 아이콘·키·제목·(다른 버전에도 포함)·상태·담당자. */
function IssueRow({
  issue: it,
  projectKey,
  versionId,
  showAlso,
}: {
  issue: IssueResponse;
  projectKey: string;
  versionId: number;
  showAlso: boolean;
}) {
  const also = showAlso ? alsoInOtherVersions(it, versionId) : [];
  // 정지된 첫 담당자는 「(비활성)」 꼬리(WP-1080 — 작업 목록·담당자 칸과 같은 표기), 「외 N」에 묶인 정지된 사람은 「(비활성 n)」(WP-1100)
  const assignee = peopleLabel(it.assignees);
  return (
    <li>
      <Link
        to={`/projects/${projectKey}/issues/${it.number}`}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:bg-accent"
        data-testid={`version-issue-${it.number}`}
      >
        <IssueStatusIcon status={it.status} name={it.statusName} color={it.statusColor} />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {projectKey}-{it.number}
        </span>
        {/* WP-2776 — 말줄임으로 잘리는 제목은 호버로 전체를 읽게 title 을 단다. */}
        <span className="min-w-0 flex-1 basis-48 truncate text-sm" title={it.title}>
          {it.title}
        </span>
        {also.length > 0 && (
          <span className="text-xs text-muted-foreground" data-testid={`version-issue-${it.number}-also`}>
            {also.map((n) => `${n} 에도 포함`).join(' · ')}
          </span>
        )}
        <IssueStatusBadge status={it.status} name={it.statusName} className="max-w-32" />
        {/* 좁은 칸이라 「(비활성 n)」 꼬리가 잘릴 수 있어 전체 글을 title 로도 보인다(WP-1100). */}
        {assignee && (
          <span className="max-w-28 truncate text-xs text-muted-foreground" title={assignee}>
            {assignee}
          </span>
        )}
      </Link>
    </li>
  );
}
