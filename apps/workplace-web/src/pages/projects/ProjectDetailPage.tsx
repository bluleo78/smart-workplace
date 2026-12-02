import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext';
import { Page, pageGutterClass } from '@/components/layout/Page';
import { ResizableSidebar } from '@/components/layout/ResizableSidebar';
import { EPIC_PANEL_WIDTH_KEY } from '@/components/layout/sidebarWidth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useIsMobile } from '@/hooks/useIsMobile';
import { cn } from '@/lib/utils';

import { useComponents } from '../../hooks/queries/useComponents';
import { useCycles } from '../../hooks/queries/useCycles';
import { useIssueSearchKeepingPrevious } from '../../hooks/queries/useIssueSearch';
import { useIssueTypes } from '../../hooks/queries/useIssueTypes';
import { useLabels } from '../../hooks/queries/useLabels';
import { useMilestones } from '../../hooks/queries/useMilestones';
import { useProjectEpics } from '../../hooks/queries/useProjectEpics';
import { useProjectMembers } from '../../hooks/queries/useProjectMembers';
import { useProjectStatusList } from '../../hooks/queries/useProjectStatuses';
import { useVersions } from '../../hooks/queries/useVersions';
import { useAuth } from '../../hooks/useAuth';
import { useEpicPanelOpen } from '../../hooks/useEpicPanelOpen';
import { useIssueGroupBy } from '../../hooks/useIssueGroupBy';
import { buildIssueListContext } from '../../lib/aiScreenContext/builders/issue';
import { parseFilters, parseView, toClientGroupBy, withDefaultIssueScope, withListOrder } from '../../lib/issueFilters';
import { canCreateIssueIn, canManageProject, isProjectOwner } from '../../lib/projectPermissions';
import { canEditStatuses } from '../../lib/projectStatuses';
import type { ProjectResponse } from '../../types/project';
import { EpicSidePanel } from './components/EpicSidePanel';
import { IgnoredFilterNotice } from './components/IgnoredFilterNotice';
import { IssueBoardView } from './components/IssueBoardView';
import { IssueCycleGroupedList, IssueCycleListSkeleton } from './components/IssueCycleGroupedList';
import { IssueDndProvider, useIssueDnd } from './components/IssueDndProvider';
import { IssueFilterBar } from './components/IssueFilterBar';
import { IssueListView } from './components/IssueListView';
import { IssueResultStatus } from './components/IssueResultStatus';
import { MobileEpicChip } from './components/mobile/MobileEpicSheet';
import { MobileIssueToolbar } from './components/mobile/MobileIssueToolbar';
import { ProjectStatusesGate } from './components/ProjectStatusesGate';
import { ViewChipBar } from './components/ViewChipBar';
import { useIssueListColumns } from './hooks/useIssueListColumns';
import { useRememberedIssueQuery } from './hooks/useRememberedIssueQuery';
import { useProjectTabs } from './tabs/ProjectTabsContext';

// 팀·공개 프로젝트 이슈 탭 — 이슈 필터/뷰 영역. URL: /projects/:key/issues = 목록, /projects/:key = 홈(같은 화면을 그리되 마지막 탭을 되살린다) (ProjectTabsLayout 의 index·issues 자식, WP-1477·WP-2085)
// view / 필터는 URL SearchParams 가 단일 source of truth. 로딩·오류·머리줄·탭 줄·새 이슈 대화상자는 레이아웃이 맡는다.
// 개인 프로젝트는 레이아웃이 이 화면 대신 개인 전용 화면(PersonalProjectDetail)을 바로 그린다 — 여기는 팀 전용.
export default function ProjectDetailPage() {
  const { key = '' } = useParams();
  // 프로젝트는 레이아웃이 불러와 컨텍스트로 넘긴다(같은 쿼리를 다시 부르지 않는다).
  const { project } = useProjectTabs();
  // 필터·보기·그룹 기억(WP-1035) — 주소에 조건이 없으면 지난번 조건으로 되살린다.
  // 레이아웃의 탭 되돌리기가 이슈 탭에 남기로 정한 뒤에만 이 화면이 그려지므로, 되살리기도 그 뒤에만 돈다.
  const restoring = useRememberedIssueQuery(key, true);
  // 탭 제목 — 「이슈 · {프로젝트}」(WP-814).
  useDocumentTitle(['이슈', project.name]);

  if (restoring) return <p className="w-full p-6 text-muted-foreground">로딩 중…</p>;
  return <TeamIssuesTab projectKey={key} project={project} />;
}

/** 팀·공개 프로젝트 이슈 탭 본문 — 새 이슈 열기는 레이아웃 컨텍스트에서 받는다. */
function TeamIssuesTab({ projectKey, project }: { projectKey: string; project: ProjectResponse }) {
  const { openCreate } = useProjectTabs();
  const isMobile = useIsMobile();
  // OPEN 프로젝트: 테넌트 전원 이슈 생성 허용. TEAM 은 멤버만(canCreateIssueIn).
  const canCreateIssue = canCreateIssueIn(project);
  // 모바일은 드래그 대신 길게 누르기 액션(WP-193) — dnd-kit PointerSensor(distance 5)가 터치 스크롤과 충돌한다.
  // 길게 누르기 액션 권한은 드래그가 아니라 멤버 여부(isMember)다.
  const isMember = project.viewerIsMember ?? false;
  const canDragStatus = isMember && !isMobile;

  return (
    // 본문 래퍼(자체 레이아웃 — padded=false)는 스크롤하지 않고 남은 높이만 고정한다. 스크롤은 IssueArea 안에서
    // 에픽 패널(자체 목록 스크롤)과 우측 목록/보드 영역이 각자 독립적으로 담당한다.
    // (래퍼가 스크롤하면 패널과 목록이 한 덩어리로 같이 스크롤된다.) 좌우 여백은 헤더와 같은 pageGutterClass 축.
    <Page.Body padded={false} className={cn('flex-col overflow-hidden', pageGutterClass, isMobile ? 'pt-1 pb-0' : 'py-6')}>
      <IssueArea
        projectKey={projectKey}
        onOpenCreate={canCreateIssue ? openCreate : undefined}
        canDragStatus={canDragStatus}
        canEdit={isMember}
      />
    </Page.Body>
  );
}

// IssueFilterBar 와 활성 뷰(list/board) 를 묶는 영역.
// FilterBar 가 URL 을 갱신하면 useSearchParams 의 재렌더로 자식 뷰가 같이 갱신된다.
// 패널+보드/목록을 하나의 드래그 컨텍스트로 감싸 이슈를 에픽 패널로 끌어다 놓을 수 있게 한다.
function IssueArea({
  projectKey,
  onOpenCreate,
  canDragStatus = true,
  canEdit,
}: {
  projectKey: string;
  onOpenCreate?: (statusId?: number) => void;
  canDragStatus?: boolean;
  canEdit: boolean;
}) {
  return (
    <IssueDndProvider projectKey={projectKey}>
      <ProjectIssuesSection projectKey={projectKey} onOpenCreate={onOpenCreate} canDragStatus={canDragStatus} canEdit={canEdit} />
    </IssueDndProvider>
  );
}

// 패널+보드/목록 영역 — provider 안에서 드래그 상태(activeIssue)를 읽어야 하므로 분리.
function ProjectIssuesSection({
  projectKey,
  onOpenCreate,
  canDragStatus,
  canEdit,
}: {
  projectKey: string;
  onOpenCreate?: (statusId?: number) => void;
  canDragStatus: boolean;
  // 길게 누르기 액션(상태·에픽) 권한 = 멤버 여부 — 모바일에선 canDragStatus 가 꺼져도 유지된다.
  canEdit: boolean;
}) {
  // 에픽 만들기는 유형 지정이라 멤버 전용(WP-477) — OPEN 비멤버는 접수(TASK)만 하므로 진입점을 숨긴다.
  const canCreateEpic = onOpenCreate != null && canEdit;
  const [params] = useSearchParams();
  // params 가 바뀔 때만 새 필터 객체 — 매 렌더 새 객체면 아래 화면 컨텍스트 useMemo 가 매번 재계산된다.
  const filters = useMemo(() => parseFilters(params), [params]);
  const view = parseView(params);
  // 그룹 기준 — URL 에 없으면 진행 중·예정 사이클이 있을 때 사이클 그룹이 목록 기본값(#878).
  // pending(사이클 목록 로딩 중)엔 스켈레톤 — 평면 목록이 잠깐 떴다 구간 목록으로 바뀌는 깜빡임과 헛요청을 막는다(#878).
  // 명시 ?group=cycle 진입은 판정이 즉시 확정이라 거기선 기존 사이클 스켈레톤이 그대로다.
  const { groupBy, pending: groupPending } = useIssueGroupBy(projectKey, true);
  // 평면 목록이 필요한 자리 — 보드는 컬럼별(size/statusId) 쿼리만, 사이클 구간은 구간 쿼리만 쓴다.
  // 이 판정 하나가 프리페치 on/off 와 건수 보고(listLoaded)가 공유한다 — 두 값이 어긋날 일이 없다.
  const showsFlatList = view !== 'board' && groupBy !== 'cycle';
  // WP-1929: 목록 쿼리를 게이트(ProjectStatusesGate)보다 위에서 발사한다 — 같은 queryKey·size(기본 30) 라 아래
  // IssueListView 와 요청이 하나로 합쳐져, 판정이 끝나 그려지는 순간 응답이 이미 캐시에 있다. 캐시에 응답이 남아도
  // 판정 대기 동안엔 위 스켈레톤을 그린다(요청만 먼저 나가고 화면엔 아무것도 그리지 않는다) —
  // 사이클로 판정되면 그 응답은 쓰지 않지만, 요청을 판정 뒤로 미루면 목록이 다시 사이클 응답을 기다려 ① 기준이 깨진다.
  // 보드·사이클 구간은 평면 쿼리를 쓰지 않으므로 끈다 — 켜 두면 안 보이는 평면 요청이 필터·검색 변경과
  // ['issues','search',projectKey] 무효화(이슈 생성·수정·상태·사이클 변경)마다 같이 살아나기 때문이다.
  // 이 쿼리가 상태 목록보다 먼저 올 수 있으므로(게이트 위 발사), 모르는 statusId 판정은 쿼리 안의
  // refreshStatusesOnUnknown(캐시가 비면 건너뜀)과 그 뒤 useProjectStatuses 의 도착 시 재검사가 맡는다 —
  // 「목록이 먼저 온 뒤 상태 목록이 올 때 모르는 상태를 다시 받는다」를 페이지 테스트로 고정해 뒀다.
  // 목록 요청용 필터 — filters·groupBy 가 바뀔 때만 새 객체(매 렌더 새 객체면 쿼리 키 계산이 매번 다시 돈다).
  const listFilters = useMemo(() => withListOrder(withDefaultIssueScope(filters), toClientGroupBy(groupBy)), [filters, groupBy]);
  useIssueSearchKeepingPrevious(projectKey, listFilters, undefined, showsFlatList);
  // 목록 선택 열(WP-270) — URL cols → 개인 저장값 → 기본, 완료일 기간 필터가 걸리면 완료일 열 자동 추가.
  // 필터 막대의 열 메뉴도 같은 훅을 부르며, URL·저장값을 공유 구독해 두 곳이 같은 열을 본다.
  const { columns: listColumns } = useIssueListColumns(projectKey, filters.closedIn != null);
  // 에픽 패널 열림 상태 — ViewChipBar(토글 버튼)와 EpicSidePanel(조건 마운트)이 공유.
  const { open: epicPanelOpen, toggle: toggleEpicPanel } = useEpicPanelOpen(projectKey);
  const isMobile = useIsMobile();
  const dragging = useIssueDnd()?.activeIssue != null;
  // 패널이 닫혀 있어도 드래그 시작 즉시 에픽이 보이도록 에픽 목록을 미리 받아 둔다(패널과 같은 캐시).
  // 드래그 권한(멤버)이 있을 때만 — 비멤버는 드래그 자체가 없으므로 불필요한 요청을 막는다.
  useProjectEpics(projectKey, canDragStatus);

  // WP-54: 필터 id → 이름 해석용 목록(IssueFilterBar 와 같은 쿼리 키 → 캐시 공유). 프로젝트(이름·유형)는 레이아웃 컨텍스트에서.
  const { project } = useProjectTabs();
  const members = useProjectMembers(projectKey);
  const labels = useLabels(projectKey);
  const types = useIssueTypes(projectKey);
  const cycles = useCycles(projectKey);
  const milestones = useMilestones(projectKey);
  // 구성요소(WP-933) — 필터 바 facet 과 같은 쿼리 키(캐시 공유). 이 화면은 팀 전용이라(개인은 레이아웃이 따로 그린다) 늘 요청한다.
  const components = useComponents(projectKey);
  // 버전(WP-888) — AI 화면 맥락이 버전 필터를 이름으로 풀게 한다. 필터 바 facet 과 같은 쿼리(캐시 공유).
  const versions = useVersions(projectKey);
  // 프로젝트 상태(WP-808) — 보드 컬럼, 「상태」 필터(statusIds)를 AI 화면 컨텍스트에 이름으로 싣기.
  const projectStatuses = useProjectStatusList(projectKey);
  // 보드에서 상태 추가·이름 변경 — 프로젝트 OWNER 만(서버와 같은 규칙, 개인 프로젝트는 이 화면에 오지 않는다).
  const { user, isAdmin } = useAuth();
  const isOwner = isProjectOwner(members.data, user?.id);
  const statusEditable = canEditStatuses(isOwner, project.type);
  // 다른 멤버의 공유 뷰 삭제(모더레이션, WP-655) — 서버 assertWithRole(OWNER) 와 같은 규칙(OWNER, 개인 프로젝트가 아닌 곳의 ADMIN).
  const canManage = canManageProject(isOwner, isAdmin, project.type === 'PERSONAL');
  // 리스트 뷰가 보고하는 로드 건수 — 보드는 컬럼별 로드, 사이클 그룹(#878)은 구간별 로드라 건수를 싣지 않는다.
  const [loaded, setLoaded] = useState<{ count: number; hasMore: boolean } | null>(null);
  // 목록 정체성(보기 + 리스트 쿼리 키와 같은 기본 범위 적용 필터)이 바뀌면 이전 건수를 버린다 —
  // 필터 변경 직후 전송 시 새 필터와 옛 건수가 짝지어지지 않게. 렌더 중 조정이라 한 프레임도 옛 건수가 남지 않는다.
  const listIdentity = `${view}:${JSON.stringify(withDefaultIssueScope(filters))}`;
  const [prevListIdentity, setPrevListIdentity] = useState(listIdentity);
  if (prevListIdentity !== listIdentity) {
    setPrevListIdentity(listIdentity);
    setLoaded(null);
  }
  // 값이 같으면 이전 상태를 그대로 돌려 리렌더·컨텍스트 재계산을 건너뛴다(리스트가 data 변경마다 보고하므로).
  const onLoadedChange = useCallback(
    (count: number, hasMore: boolean) =>
      setLoaded((prev) => (prev && prev.count === count && prev.hasMore === hasMore ? prev : { count, hasMore })),
    [],
  );
  const listLoaded = showsFlatList ? loaded : null;
  const screenContext = useMemo(
    () =>
      buildIssueListContext({
        projectKey,
        projectName: project.name,
        view,
        groupBy,
        filters,
        lookups: {
          members: members.data ?? [],
          labels: labels.data ?? [],
          types: types.data ?? [],
          cycles: cycles.data ?? [],
          milestones: milestones.data ?? [],
          statuses: projectStatuses,
          components: components.data ?? [],
          versions: versions.data ?? [],
        },
        count: listLoaded?.count,
        hasMore: listLoaded?.hasMore,
      }),
    [projectKey, project.name, view, groupBy, filters, members.data, labels.data, types.data, cycles.data, milestones.data, projectStatuses, components.data, versions.data, listLoaded],
  );
  useRegisterAiScreenContext(screenContext);

  // 목록·보드 본문 — 보드 → 판정 대기 스켈레톤 → 사이클 구간 → 평면 목록 순으로 판정한다.
  // 판정 대기(pending) 동안엔 스켈레톤을 그린다(#878) — 평면 목록이 잠깐 떴다 구간 목록으로 바뀌는 깜빡임을 막는다.
  // 그 아래 평면 목록은 위에서 게이트보다 먼저 발사해 둔 쿼리(가능하면 이미 캐시)를 그린다(WP-1929).
  // 전환으로 IssueListView 가 unmount 되면 그 안의 로컬 상태(예: 선택)도 초기화되는데, 이는
  // 「그룹 기준이 바뀌면 초기화」하던 기존 동작과 같은 결과다(상태 보존 로직은 없다).
  let viewBody: ReactNode;
  if (view === 'board') {
    viewBody = (
      <IssueBoardView
        projectKey={projectKey}
        // 팀 보드 기본 범위 — 에픽 카드 제외, 에픽 하위 이슈 노출, SUBTASK 숨김(목록과 동일 규칙).
        filters={withDefaultIssueScope(filters)}
        groupBy={toClientGroupBy(groupBy)}
        canEditStatuses={statusEditable}
        onOpenCreate={onOpenCreate}
        canDragStatus={canDragStatus}
        canEdit={canEdit}
      />
    );
  } else if (groupPending) {
    viewBody = <IssueCycleListSkeleton />;
  } else if (groupBy === 'cycle') {
    viewBody = (
      <IssueCycleGroupedList
        projectKey={projectKey}
        filters={filters}
        canDrag={canDragStatus}
        canEdit={canEdit}
        columns={listColumns}
      />
    );
  } else {
    viewBody = (
      <IssueListView
        projectKey={projectKey}
        filters={filters}
        columns={listColumns}
        groupBy={toClientGroupBy(groupBy)}
        onOpenCreate={onOpenCreate}
        onLoadedChange={onLoadedChange}
        canDrag={canDragStatus}
        canEdit={canEdit}
      />
    );
  }

  return (
    <section aria-label="이슈" className="flex min-h-0 flex-1 items-stretch gap-4">
      {/* 모바일엔 패널 토글이 없으므로 저장된 열림 상태(데스크톱용)를 무시한다 — 닫을 수 없는 패널이 목록을 좁히지 않게. */}
      {/* 폭은 경계선 끌기로 조절·기억(WP-1343) — 앱 목록과 같은 ResizableSidebar, 키만 따로(epic-panel). */}
      {epicPanelOpen && !isMobile && (
        <ResizableSidebar widthKey={EPIC_PANEL_WIDTH_KEY} testIdPrefix="epic-panel" label="에픽 패널 폭 조절" collapsible={false}>
          <EpicSidePanel projectKey={projectKey} canCreateIssue={canCreateEpic} />
        </ResizableSidebar>
      )}
      {/* 우측 영역: 뷰 칩바·필터바는 고정, 아래 콘텐츠 슬롯에서 목록/보드가 스스로 스크롤한다
          (목록=테이블 영역, 보드=컬럼 행 — 각자 가로·세로 스크롤 + 헤더 sticky). 에픽 패널은 따로 고정. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="shrink-0">
          {/* 모바일은 한 줄 툴바(WP-194) — 데스크톱 칩 바+필터 바는 좁은 폭에서 여러 줄로 꺾여 목록을 밀어낸다. */}
          {isMobile ? (
            <MobileIssueToolbar
              projectKey={projectKey}
              epicSlot={<MobileEpicChip projectKey={projectKey} canCreateIssue={canCreateEpic} />}
            />
          ) : (
            <>
              <ViewChipBar
                projectKey={projectKey}
                epicPanelOpen={epicPanelOpen}
                onToggleEpicPanel={toggleEpicPanel}
                canManageProject={canManage}
              />
              <IssueFilterBar projectKey={projectKey} />
            </>
          )}
          {/* WP-2083: 주소의 알 수 없는 필터 값이 무시됐음을 알린다(모바일·데스크톱 공통). */}
          <IgnoredFilterNotice />
          {/* WP-1777: 필터·검색 결과 건수를 스크린리더에 알리는 화면 밖 live region(모바일·데스크톱 공통). 프로젝트가 바뀌면 key 로 다시 마운트해 첫 진입처럼 조용히 둔다. */}
          <IssueResultStatus key={projectKey} projectKey={projectKey} filters={filters} />
        </div>
        {/* overflow-auto: 목록/보드는 h-full 로 슬롯을 정확히 채워 자체 스크롤하고,
            로딩·빈 상태·사이클 구간 목록처럼 자체 스크롤이 없는 화면이 넘칠 때만 이 슬롯이 스크롤한다. */}
        {/* has-[[data-sticky-bulk-bar]]:scroll-pt-11 — 사이클 그룹 목록의 sticky 일괄 작업 바(표지 data-sticky-bulk-bar)가 떠 있으면
            스크롤 위 여백을 준다(WP-2070). 44px = 바 38px + 초점 링 3px(체크박스 focus-visible:ring-[3px]) + 여유 3px — 바 높이를 바꾸면 함께 고친다. */}
        <div className="min-h-0 flex-1 overflow-auto has-[[data-sticky-bulk-bar]]:scroll-pt-11">
          {/* 목록·보드는 상태 목록을 받은 뒤에만 그린다(WP-870) — 받기 전엔 로딩, 실패면 다시 시도. */}
          <ProjectStatusesGate projectKey={projectKey}>{viewBody}</ProjectStatusesGate>
        </div>
      </div>
      {/* 닫힌 패널은 드래그 동안만 떠 있는 드롭 대상으로 잠시 띄운다 — 저장된 열림 설정은 그대로. */}
      {/* 떠 있는 패널은 끌어 조절할 수 없지만, 저장된 에픽 패널 폭(WP-1343)은 따라간다 — 열었을 때와 폭이 달라 튀지 않게. */}
      {!epicPanelOpen && dragging && !isMobile && <EpicSidePanel projectKey={projectKey} floating />}
    </section>
  );
}
