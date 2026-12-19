// 사이클 상세(WP-2504) — 사이클 하나의 결과: 머리(이름·상태·기간·목표), 진행 막대, 요약 한 줄,
// 두 탭(완료 / 이월·남은)과 에픽별·유형별 묶기. 끝난 사이클은 「기간 안 완료 vs 이월」, 진행 중이면 「완료 vs 남은」을 보인다.
import { ArrowLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { CycleProgressBar } from '@/components/cycle/CycleProgressBar';
import { CYCLE_STATUS_BADGE_TYPE } from '@/components/cycle/cycleStatusBadge';
import { IssueStatusIcon } from '@/components/issues/IssueStatusIcon';
import { Page } from '@/components/layout/Page';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useIsMobile } from '@/hooks/useIsMobile';
import { isNotFoundError } from '@/lib/api-error';
import { showsUnavailable } from '@/lib/queryFailure';
import { cn } from '@/lib/utils';

import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { useCycleReview } from '../../../hooks/queries/useCycles';
import { useIssueTypes } from '../../../hooks/queries/useIssueTypes';
import { useProject } from '../../../hooks/queries/useProjects';
import {
  closedDayText,
  completedOnText,
  type CycleGroupBy,
  cycleOutcomeText,
  cycleReviewProgress,
  cycleReviewSummaryText,
  groupReviewByEpic,
  readCycleGroupBy,
  writeCycleGroupBy,
} from '../../../lib/cycleReview';
import { projectIssuesPath } from '../../../lib/projectTabPaths';
import { peopleLabel } from '../../../lib/userStatus';
import { groupIssuesByType } from '../../../lib/versions';
import { CYCLE_STATUS_LABEL, type CycleReviewItem } from '../../../types/cycle';
import { IssueStatusBadge } from '../components/IssueStatusBadge';
import { ProjectUnavailableState } from '../components/ProjectUnavailableState';

type ReviewTab = 'completed' | 'rest';


/** 묶음 하나 — 머리에 보일 노드와 행 목록. */
interface Group {
  key: string;
  heading: React.ReactNode;
  items: CycleReviewItem[];
}

export default function CycleDetailPage() {
  const { key = '', cycleId = '' } = useParams();
  // 사이클마다 새로 띄운다 — 주소의 cycleId 만 바뀌면 같은 인스턴스를 다시 써 고른 탭이 남으므로, key 로 다른 사이클은 「완료」 탭부터 보이게 한다.
  return <CycleDetail key={cycleId} projectKey={key} cycleId={cycleId} />;
}

/** 사이클 하나의 상세 — 머리·요약·탭·묶기·행. */
function CycleDetail({ projectKey: key, cycleId }: { projectKey: string; cycleId: string }) {
  const id = Number(cycleId);
  const validId = Number.isInteger(id) && id > 0;
  const navigate = useNavigate();
  const project = useProject(key);
  const types = useIssueTypes(key);
  const review = useCycleReview(key, id);
  // 모바일 헤더는 meta(상태 배지)를 그리지 않는다 — 모바일에선 같은 배지를 본문 기간 줄 위에 보인다(버전 상세와 같다).
  const isMobile = useIsMobile();
  const [tab, setTab] = useState<ReviewTab>('completed');
  const [groupBy, setGroupBy] = useState<CycleGroupBy>(readCycleGroupBy);

  const data = review.data;
  const items = data?.[tab];
  // 묶음은 항목·유형·기준이 바뀔 때만 다시 만든다(탭 전환 외의 렌더에선 그대로).
  const groups = useMemo<Group[]>(() => {
    const list = items ?? [];
    if (groupBy === 'epic') {
      return groupReviewByEpic(list, key).map((g) => ({
        key: g.key,
        heading: <span>{g.label}</span>,
        items: g.items,
      }));
    }
    return groupIssuesByType(list, types.data ?? []).map((g) => ({
      key: String(g.type?.id ?? 'none'),
      heading: g.type ? <IssueTypeBadge type={g.type} /> : <span>유형 없음</span>,
      items: g.issues,
    }));
  }, [items, groupBy, key, types.data]);

  // 404(보던 사이클이 지워짐)면 react-query 가 들고 있는 옛 data 를 쓰지 않는다 — 머리·배지·문서 제목에 옛 이름이 남지 않게 한다.
  const notFound = !validId || isNotFoundError(review.error);
  const cycle = notFound ? undefined : data?.cycle;

  useDocumentTitle([cycle?.name ?? '사이클', project.data?.name]);

  // 404·403 은 접근 불가, 그 밖의 실패(5xx·연결 끊김)는 다시 시도 안내 — 다시 부르는 동안에도 안내를 지킨다(WP-3049).
  // 이 화면의 다른 조회(유형·사이클 리뷰)도 넘겨 다시 시도가 함께 실패한 것을 다시 부르게 한다(WP-3049).
  // WP-3057: 데이터가 있는 채 일시 실패(5xx·네트워크)한 재조회는 화면을 유지 — 데이터 없이 실패했거나 권한 잃음·삭제(401·403·404)일 때만 전체 안내(showsUnavailable).
  if (showsUnavailable(project)) return <ProjectUnavailableState query={project} projectKey={key} relatedQueries={[types, review]} />;

  const back = () => navigate(`/projects/${key}/cycles`);
  // 같은 문구를 조건과 본문에 두 번 쓰지 않도록 한 번만 만든다.
  const completedOn = cycle?.status === 'COMPLETED' ? completedOnText(cycle.completedAt) : '';
  // 유형별 묶음은 유형 목록이 와야 만들 수 있다 — 오기 전엔 전부 「유형 없음」으로 깜빡이므로 로딩을 보인다.
  const typesPending = groupBy === 'type' && types.isLoading;
  // 유형 목록을 못 받으면 전부 「유형 없음」으로 묶여 유형이 없는 것처럼 보이므로 오류를 알린다.
  const typesFailed = groupBy === 'type' && types.isError;
  const statusBadge = cycle ? (
    <StatusBadge type={CYCLE_STATUS_BADGE_TYPE[cycle.status] ?? 'unknown'}>{CYCLE_STATUS_LABEL[cycle.status] ?? cycle.status}</StatusBadge>
  ) : undefined;

  const changeGroupBy = (v: CycleGroupBy) => {
    setGroupBy(v);
    writeCycleGroupBy(v);
  };

  return (
    <Page width="reading" data-testid="cycle-detail-page">
      <Page.Header
        icon={
          <Button variant="ghost" size="icon" aria-label="사이클 목록으로 돌아가기" onClick={back}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        }
        title={cycle?.name ?? '사이클'}
        meta={statusBadge}
      />
      <Page.Body>
        {notFound ? (
          <div className="space-y-3" data-testid="cycle-not-found">
            <p className="text-sm text-muted-foreground">사이클을 찾을 수 없습니다.</p>
            <Button variant="outline" onClick={back}>
              사이클 목록으로
            </Button>
          </div>
        ) : review.isLoading ? (
          <p className="text-muted-foreground">로딩 중…</p>
        ) : !data || !cycle ? (
          // 받은 결과가 없을 때만 오류 화면 — 배경 재조회 실패로 이미 보던 결과를 지우지 않는다.
          <p className="text-sm text-destructive">사이클 결과를 불러오지 못했습니다.</p>
        ) : (
          <div className="space-y-6">
            {review.isError && (
              <p className="text-sm text-muted-foreground" data-testid="cycle-refetch-error">
                최신 결과를 불러오지 못해 이전 결과를 보여 줍니다.
              </p>
            )}
            <section className="space-y-2">
              {isMobile && <div data-testid="cycle-status-mobile">{statusBadge}</div>}
              <p className="text-sm text-muted-foreground" data-testid="cycle-period">
                {cycle.startDate ?? '시작일 없음'} ~ {cycle.endDate ?? '종료일 없음'}
                {completedOn && <> · {completedOn}</>}
              </p>
              {cycle.goal && (
                <p className="whitespace-pre-wrap text-sm" data-testid="cycle-goal">
                  {cycle.goal}
                </p>
              )}
              <CycleProgressBar progress={cycleReviewProgress(data)} />
              <p className="text-sm text-muted-foreground" data-testid="cycle-review-summary">
                {cycleReviewSummaryText(data)}
              </p>
            </section>

            {data.summary.total === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="cycle-empty">
                이 사이클에 이슈가 아직 없습니다.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Tabs value={tab} onValueChange={(t) => setTab(t as ReviewTab)}>
                    <TabsList>
                      <TabsTrigger value="completed" data-testid="cycle-tab-completed">
                        완료 {data.summary.completed}
                      </TabsTrigger>
                      <TabsTrigger value="rest" data-testid="cycle-tab-rest">
                        {data.ended ? '이월' : '남은'} {data.summary.rest}
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                  {/* 모바일은 탭 아래 한 줄을 따로 쓴다(basis-full) — 좁은 폭에서 탭과 나란히 두면 꺾인다. */}
                  <div className={cn('flex gap-1', isMobile && 'basis-full')} role="group" aria-label="묶기 기준">
                    <Button
                      size="sm"
                      variant={groupBy === 'epic' ? 'secondary' : 'ghost'}
                      aria-pressed={groupBy === 'epic'}
                      onClick={() => changeGroupBy('epic')}
                      data-testid="cycle-groupby-epic"
                    >
                      에픽별
                    </Button>
                    <Button
                      size="sm"
                      variant={groupBy === 'type' ? 'secondary' : 'ghost'}
                      aria-pressed={groupBy === 'type'}
                      onClick={() => changeGroupBy('type')}
                      data-testid="cycle-groupby-type"
                    >
                      유형별
                    </Button>
                  </div>
                </div>
                <Link
                  to={projectIssuesPath(key, `view=list&cycle=${id}`)}
                  className="inline-block text-sm text-primary hover:underline"
                  data-testid="cycle-open-list"
                >
                  이슈 목록에서 열기
                </Link>
                {typesPending ? (
                  <p className="text-muted-foreground">로딩 중…</p>
                ) : typesFailed ? (
                  <p className="text-sm text-destructive">이슈 유형을 불러오지 못했습니다. 에픽별로 바꿔 보세요.</p>
                ) : groups.length === 0 ? (
                  <p className="text-sm text-muted-foreground">이 탭에 이슈가 없습니다.</p>
                ) : (
                  groups.map((g) => (
                    <section key={g.key} className="space-y-1" data-testid={`cycle-group-${g.key}`}>
                      <h3 className="flex items-center gap-2 text-sm font-medium">
                        {g.heading}
                        <span className="text-xs font-normal text-muted-foreground tabular-nums">{g.items.length}</span>
                      </h3>
                      <ul className="divide-y border-y">
                        {g.items.map((it) => (
                          <ReviewRow
                            key={it.number}
                            item={it}
                            projectKey={key}
                            isMobile={isMobile}
                            meta={tab === 'completed' ? 'closed' : data.ended ? 'outcome' : 'status'}
                          />
                        ))}
                      </ul>
                    </section>
                  ))
                )}
              </>
            )}
          </div>
        )}
      </Page.Body>
    </Page>
  );
}

/** 이슈 한 줄 — 상태 아이콘·키·제목, 그 뒤(모바일은 둘째 줄)에 메타: 완료일/이월 결과/상태 배지 + 담당자. */
function ReviewRow({
  item: it,
  projectKey,
  isMobile,
  meta,
}: {
  item: CycleReviewItem;
  projectKey: string;
  isMobile: boolean;
  meta: 'closed' | 'outcome' | 'status';
}) {
  // 정지된 첫 담당자는 「(비활성)」 꼬리, 「외 N」에 묶인 정지된 사람은 「(비활성 n)」 — 버전 상세·작업 목록과 같은 표기.
  const assignee = peopleLabel(it.assignees);
  const outcome = meta === 'outcome' ? cycleOutcomeText(it) : null;
  return (
    <li>
      <Link
        to={`/projects/${projectKey}/issues/${it.number}`}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:bg-accent"
        data-testid={`cycle-issue-${it.number}`}
      >
        <IssueStatusIcon status={it.status} name={it.statusName ?? undefined} color={it.statusColor} />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{it.key}</span>
        {/* 첫 줄은 아이콘·키·제목(제목만 말줄임). 취소된 이슈 제목은 흐리게. */}
        <span
          // WP-2776 — 말줄임으로 잘리는 제목은 호버로 전체를 읽게 title 을 단다.
          title={it.title}
          className={cn(
            'min-w-0 flex-1 truncate text-sm',
            !isMobile && 'basis-48',
            it.status === 'CANCELED' && 'text-muted-foreground',
          )}
        >
          {it.title}
        </span>
        {/* 모바일은 메타가 한 줄을 다 써서 둘째 줄로 접힌다(왼쪽은 상태 아이콘 폭만큼 들여쓴다). */}
        <span
          className={cn('flex items-center gap-x-3 text-xs text-muted-foreground', isMobile && 'basis-full pl-7')}
          data-testid={`cycle-issue-${it.number}-meta`}
        >
          {meta === 'closed' && closedDayText(it.closedAt)}
          {meta === 'outcome' && outcome}
          {meta === 'status' && <IssueStatusBadge status={it.status} name={it.statusName ?? undefined} className="max-w-32" />}
          {/* 좁은 칸이라 「(비활성 n)」 꼬리가 잘릴 수 있어 전체 글을 title 로도 보인다. */}
          {assignee && (
            <span className="max-w-28 truncate" title={assignee}>
              {assignee}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}
