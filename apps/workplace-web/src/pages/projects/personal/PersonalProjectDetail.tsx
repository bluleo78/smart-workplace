// 개인 프로젝트 전용 상세 셸 — 팀과 동일 레이아웃으로 재수렴.
// 상단 팀 툴바(IssueFilterBar, 개인 옵션) + 공유 보드(IssueBoardView, 개인 컬럼·drawer cardTo)
// + 그룹핑 연동 체크리스트. URL = single source of truth: /projects/:key/issues?view=&group=&task= (목록; /projects/:key = 홈)
import { ListChecks, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext';
import { Page, pageGutterClass } from '@/components/layout/Page';
import { HeaderIconAction } from '@/components/mobile/HeaderIconAction';
import { Button } from '@/components/ui/button';
import { useIsProjectOwner } from '@/hooks/useCanManageProject';
import { useIsMobile } from '@/hooks/useIsMobile';
import { parseId } from '@/lib/historyParam';
import { cn } from '@/lib/utils';
import type { IssueResponse, IssueStatus } from '@/types/issue';
import type { ProjectResponse } from '@/types/project';

import { useIssueTypes } from '../../../hooks/queries/useIssueTypes';
import { useLabels } from '../../../hooks/queries/useLabels';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { buildIssueListContext } from '../../../lib/aiScreenContext/builders/issue';
import { filterIncludesCanceled, parseFilters, parseGroupBy, parseView, toClientGroupBy, withoutSort } from '../../../lib/issueFilters';
import { IssueBoardView } from '../components/IssueBoardView';
import { IssueCreateDialog } from '../components/IssueCreateDialog';
import { IssueFilterBar } from '../components/IssueFilterBar';
import { IssueResultStatus } from '../components/IssueResultStatus';
import { MobileIssueToolbar } from '../components/mobile/MobileIssueToolbar';
import { ProjectStatusesGate } from '../components/ProjectStatusesGate';
import type { IssueFilterBarOptions } from '../hooks/useIssueFilterControls';
import { PersonalBoardAiBox } from './PersonalBoardAiBox';
import { PersonalChecklistView } from './PersonalChecklistView';
import { PersonalTaskPanel } from './PersonalTaskPanel';

// 개인 보드 — 평소에는 시드된 상태에서 취소 범주를 뺀 3컬럼이고, 상태 필터에 취소가 있을 때만 취소 컬럼을 함께 보인다(WP-3383).
// 주인은 컬럼 머리에서 상태를 편집하지만 범주 띠는 그리지 않는다(WP-2971). 모듈 상수라 보드 memo 가 깨지지 않는다.
const PERSONAL_EXCLUDED: IssueStatus[] = ['CANCELED'];

// 개인 툴바 옵션 — 사이클·유형·담당자그룹 제외, 뷰토글 'list'='체크리스트'.
const PERSONAL_FILTER_OPTIONS: IssueFilterBarOptions = {
  showCycle: false,
  showType: false,
  showClosedToggle: false,
  // 완료일 기간 필터도 종료 이슈 숨김 범위와 함께 쓰는 기능이라 개인 화면엔 없다(WP-873).
  showClosedFilter: false,
  // 개인 목록은 이슈 표가 아니라 체크리스트라 고를 열이 없다(WP-270).
  showColumnPicker: false,
  // 내보내기도 없다(WP-2314) — 개인 화면의 필터(topLevel·기본 범위 없음)와 내보내기가 거는 필터가 달라 같은 조건으로 내보낼 수 없다.
  showExport: false,
  // 정렬 칩도 없다(WP-1238) — 체크리스트는 서버 checklist 순서(order=checklist)라 사용자 정렬과 배타다. 보드도 같은 툴바를 써 함께 숨긴다.
  showSort: false,
  listLabel: '체크리스트',
  listIcon: ListChecks,
  // 빠른 필터 칩(WP-1020) — 개인 체크리스트는 상태·우선순위만 칩으로, 나머지(상태 범주·라벨·담당자)는 「더 보기」. 칩 설정은 팀 목록과 따로 기억한다.
  quickChips: ['statusId', 'priority'],
  quickFilterScreen: 'personal-issues',
  groupOptions: [
    { value: null, label: '없음' },
    { value: 'status', label: '상태' },
    { value: 'priority', label: '우선순위' },
  ],
};

// 개인 프로젝트 상세 본체. 프로젝트 탭 레이아웃(ProjectTabsLayout)이 개인 프로젝트의 이슈 길에서 바로 그린다(WP-1477).
export function PersonalProjectDetail({ project }: { project: ProjectResponse }) {
  const isMobile = useIsMobile();
  const key = project.key;
  // 상태 편집 권한(WP-2971) — 설정 화면과 같은 규칙: 개인 프로젝트의 주인은 OWNER 멤버다.
  const statusEditable = useIsProjectOwner(key);
  const [params] = useSearchParams();
  const view = parseView(params);
  // 개인 뷰는 기존대로 최상위 이슈만 — topLevel 기본값이 팀 보드·목록 기본 범위(에픽 제외·하위 노출)로 바뀌어도
  // 개인 보드/체크리스트의 노출 범위는 유지한다.
  // 정렬(WP-1238)은 뺀다 — 개인 화면엔 정렬 칩이 없어, 팀 링크에서 온 sort 가 보이지 않게 보드 순서를 바꾸지 않게.
  // params 기준 memo(WP-3118) — 매 렌더 새 객체가 안 나가 화면 컨텍스트 재등록·리렌더가 늘지 않는다.
  const filters = useMemo(() => ({ ...withoutSort(parseFilters(params)), topLevel: true }), [params]);
  // 개인 화면엔 사이클이 없다 — URL 에 group=cycle 이 와도(팀 링크 복사 등) 그룹 없음으로 본다.
  const groupBy = toClientGroupBy(parseGroupBy(params));
  // WP-3118: 개인 작업 화면도 AI 화면 참고를 등록한다 — 팀 화면(ProjectDetailPage)과 같은 이슈 목록 컨텍스트를 쓰되,
  // 개인 화면에 없는 사이클·마일스톤은 빈 목록, 구성요소·버전은 생략한다. 멤버·라벨·유형·상태는 필터 바(useIssueFilterControls)와
  // 같은 쿼리 키라 새 요청이 늘지 않는다.
  const members = useProjectMembers(key);
  const labels = useLabels(key);
  const types = useIssueTypes(key);
  const statuses = useProjectStatusList(key);
  // 상태 필터에 취소가 걸렸는지(WP-3383) — 체크리스트가 「취소」 묶음을 펼친다. 상태 id 필터는 상태 목록을 받아야 판정된다.
  const canceledFiltered = filterIncludesCanceled(filters, statuses);
  const screenContext = useMemo(
    () =>
      buildIssueListContext({
        projectKey: key,
        projectName: project.name,
        view,
        groupBy,
        filters,
        lookups: {
          members: members.data ?? [],
          labels: labels.data ?? [],
          types: types.data ?? [],
          cycles: [],
          milestones: [],
          statuses,
        },
      }),
    [key, project.name, view, groupBy, filters, members.data, labels.data, types.data, statuses],
  );
  // ?task= 가 열려 있는 동안엔 위 목록 컨텍스트를 등록하지 않고, 닫히면 다시 등록한다 — 작업 패널(usePersonalTask)의 focus 도
  // page 층이라, 뒤에 도착한 페이지 재등록이 "가장 최근 등록" 규칙으로 칩을 목록으로 튀게 하기 때문이다(양쪽이 같은 층이라
  // 한쪽만 등록하는 상호 배제 — 누가 이기는 경쟁이 아니다). task 는 패널 열림의 단일 원천이라 이 값이 사라지면 복귀한다.
  useRegisterAiScreenContext(parseId(params.get('task')) != null ? null : screenContext);
  const [createOpen, setCreateOpen] = useState(false);
  // 새 이슈의 처음 상태(WP-464·WP-808) — 보드 컬럼의 「이슈 추가」가 그 컬럼 상태(id)로 만든다.
  const [createStatusId, setCreateStatusId] = useState<number | undefined>(undefined);
  // 본문 스크롤 컨테이너 — 체크리스트 무한 로드 sentinel 의 root(WP-918). state ref 라 마운트 뒤 observer 가 다시 붙는다.
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  // 설정 화면 주소(WP-1362) — 데스크톱 버튼과 모바일 헤더 링크가 같은 곳으로 간다.
  const settingsTo = `/projects/${key}/settings`;
  // 빠른 추가 — 처음 상태 없이(기본 상태로) 만들기 창을 연다. 데스크톱 버튼·모바일 ＋·체크리스트 빈 상태가 함께 쓴다.
  const openQuickAdd = () => { setCreateStatusId(undefined); setCreateOpen(true); };

  // 낭독 건수에서 뺄 범주(WP-3383) — 취소를 숨기는 화면은 필터에 취소가 없는 보드뿐이다(체크리스트는 「취소」 묶음이 늘 있다).
  // 상태 id 를 고른 때는 따로 본다 — 상태 목록을 받기 전에는 canceledFiltered 가 false 라서다. 상태 id 를 골랐으면 서버가 그 상태만 세어 제외가 필요 없고,
  // 목록 도착 때 조건 키가 바뀌지 않아 첫 진입에 건수가 읽히지 않는다.
  const announceExcluded =
    view === 'board' && filters.statusIds.length === 0 && !canceledFiltered ? PERSONAL_EXCLUDED : undefined;

  // 개인 보드 카드 클릭 → 같은 라우트의 ?task=N 상세 모달 오픈(view=board 보존). 풀페이지 이동 없음.
  // 기존 URLSearchParams 를 복제해 병합(#616) — priority 등 활성 필터 파라미터가 유실되지 않도록 한다.
  // 지금 주소(홈 /projects/:key 또는 고정 주소 /projects/:key/issues, WP-2085)를 그대로 두고 쿼리만 바꾼다 — 복사한 주소가 들어온 모양 그대로 남게.
  const { pathname } = useLocation();
  const cardTo = (issue: IssueResponse) => {
    const next = new URLSearchParams(params);
    next.set('view', 'board');
    next.set('task', String(issue.number));
    return `${pathname}?${next.toString()}`;
  };

  return (
    // 페이지 틀 — 헤더는 전체 폭, 그 아래 본문(툴바 + 체크리스트/보드). 작업 상세는 본문 위에 뜨는 모달이다(WP-1374).
    <Page data-testid="personal-project-detail">
      <Page.Header
        title={project.name}
        // 설정 진입(WP-1362) — 팀 화면과 같은 순서로 보조 링크 → 주 액션.
        actions={
          <>
            {/* 링크 안에 버튼을 중첩하지 않는다 — 탭 정지 하나·이름 있는 링크 하나(WP-1435). */}
            <Button asChild variant="outline">
              <Link to={settingsTo}>설정</Link>
            </Button>
            <Button onClick={openQuickAdd}>+ 빠른 추가</Button>
          </>
        }
        // 모바일: 설정은 바로 누르는 링크를 유지한다(개인 프로젝트에는 워크플로우 진입점이 없다, WP-2638).
        mobilePrimaryAction={
          <>
            <HeaderIconAction label="빠른 추가" onClick={openQuickAdd}><Plus /></HeaderIconAction>
          </>
        }
        mobileActions={<Link to={settingsTo}>설정</Link>}
      />
      <Page.Body padded={false} className="overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* 팀과 동일한 상단 툴바(검색·필터·그룹·뷰토글). 개인 옵션으로 사이클·유형 숨김.
              모바일은 팀과 같은 한 줄 툴바(WP-221) — 저장 뷰·에픽이 없으므로 뷰 칩·에픽 칩 없이. */}
          <div className={cn('border-b', pageGutterClass)}>
            {isMobile ? (
              <MobileIssueToolbar projectKey={key} options={PERSONAL_FILTER_OPTIONS} showViewChip={false} />
            ) : (
              <IssueFilterBar projectKey={key} options={PERSONAL_FILTER_OPTIONS} />
            )}
            {/* WP-2515: 검색·필터 결과 건수를 스크린리더에 알린다(모바일·데스크톱 공통). 개인 화면은 기본 범위 없이 filters 그대로 보여 주고,
                보이는 범위와 같은 조건으로 센다(announceExcluded). 보기만 바꾼 것은 조건 변경이 아니라서 key 에 view 를 넣어 새로 마운트한다(WP-3383). */}
            <IssueResultStatus key={`${key}-${view}`} projectKey={key} filters={filters} applyDefaultScope={false} excludeStatuses={announceExcluded} />
          </div>
          <div ref={setScrollRoot} data-testid="personal-scroll" className="min-h-0 flex-1 overflow-y-auto">
            {/* 개인 화면 본문 — 전체폭. 좌우 여백은 헤더와 같은 페이지 여백(pageGutterClass) 축.
                보드는 h-full 로 높이를 받아 자체 스크롤(컬럼 헤더 sticky·가로 스크롤바 하단 고정 — 팀 보드와 동일),
                모바일(<lg)은 탭이 상단에 붙도록 위·아래 여백을 줄인다(WP-195). 체크리스트는 콘텐츠 높이대로 늘어나 바깥 래퍼가 스크롤한다. */}
            <div className={cn('w-full py-6', pageGutterClass, view === 'board' && 'flex h-full flex-col max-lg:pt-2 max-lg:pb-0')}>
              {view === 'board' ? (
                <>
                {/* AI 위임 상자 띠(WP-2636) — 보드 위에 shrink-0 로 두고 보드는 남은 높이(min-h-0 flex-1)만 쓴다. 띠가 없으면(0건) 아무것도 그리지 않는다. */}
                <div className="shrink-0 empty:hidden [&:has([data-testid=ai-delegation-box])]:mb-3 max-lg:[&:has([data-testid=ai-delegation-box])]:mb-2">
                  <PersonalBoardAiBox projectKey={key} filters={filters} cardTo={cardTo} />
                </div>
                <div className="min-h-0 flex-1">
                {/* 보드는 상태 목록을 받은 뒤에만 그린다(WP-870, 팀 화면과 같은 관문) — 실패면 다시 시도. */}
                <ProjectStatusesGate projectKey={key}>
                  <IssueBoardView
                    projectKey={key}
                    filters={filters}
                    groupBy={groupBy}
                    excludeAiDelegated
                    canEditStatuses={statusEditable}
                    excludeCategories={canceledFiltered ? undefined : PERSONAL_EXCLUDED}
                    showCategoryBand={false}
                    cardTo={cardTo}
                    showType={false}
                    onOpenCreate={(statusId) => {
                      setCreateStatusId(statusId);
                      setCreateOpen(true);
                    }}
                  />
                </ProjectStatusesGate>
                </div>
                </>
              ) : (
                <PersonalChecklistView
                  projectKey={key}
                  filters={filters}
                  groupBy={groupBy}
                  scrollRoot={scrollRoot}
                  onCreate={openQuickAdd}
                  canceledFiltered={canceledFiltered}
                />
              )}
            </div>
          </div>
        </div>
        {/* 작업 상세 — 체크리스트·보드 모두 넓은 모달(WP-1374), 모바일은 전체 화면. */}
        <PersonalTaskPanel projectKey={key} />
      </Page.Body>
      {/* 개인 프로젝트 — TASK 단일 유형(#226): 유형 select 숨김 */}
      <IssueCreateDialog projectKey={key} personal open={createOpen} onOpenChange={setCreateOpen} initialStatusId={createStatusId} />
    </Page>
  );
}
