// resource.changed SSE → TanStack Query 무효화 규칙 (WP-36/WP-59).
// 서버의 모든 C/U/D(AI Chat 의 MCP·확인카드, 다른 탭/사용자)가 이 한 경로로 열린 화면을 갱신한다.
// 쿼리 키가 리소스마다 루트가 흩어져 있어(me-issues, attachments …) 리소스별로 prefix 목록을 둔다.

import type { QueryClient, QueryKey } from '@tanstack/react-query';

// 쿼리 키는 api 모듈을 끌어오지 않는 순수 *Keys 팩토리에서만 가져온다(훅 파일 import 시 api·axios 가 딸려 온다).
import { agentRuntimeLiveKeys } from '../hooks/queries/agentRuntimeKeys';
import { approvalKeys } from '../hooks/queries/approvalKeys';
import { avatarKeys } from '../hooks/queries/avatarKeys';
import { boardKeys } from '../hooks/queries/boardKeys';
import { calendarKeys } from '../hooks/queries/calendarKeys';
import { contactKeys } from '../hooks/queries/contactKeys';
import { driveKeys } from '../hooks/queries/driveKeys';
import { issueKeyStatusKeys } from '../hooks/queries/issueKeyStatusKeys';
import { issueWorkflowKeys } from '../hooks/queries/issueWorkflowKeys';
import { mailMessageKeys } from '../hooks/queries/mailMessageKeys';
import { messagingKeys } from '../hooks/queries/messagingKeys';
import { notificationKeys } from '../hooks/queries/notificationKeys';
import { ACCESSIBLE_VIEWS_KEY, ALL_ISSUES_VIEWS_KEY } from '../hooks/queries/savedViewKeys';
import { projectStatusesKey } from '../hooks/queries/useProjectStatuses';
import { userGroupKeys } from '../hooks/queries/userGroupKeys';
import { wikiKeys } from '../hooks/queries/wikiKeys';
import { workflowRunKeys } from '../hooks/queries/workflowRunKeys';

/** 서버 ResourceSseDispatcher payload — attrs 는 평탄화되어 온다. */
export interface ResourceChangedPayload {
  resource: string;
  op: 'created' | 'updated' | 'deleted';
  scopeType?: string;
  scopeId?: number;
  ids?: number[];
  actorId?: number | null;
  /** 즐겨찾기 변경 이벤트를 해당 별 mutation 과 연결한다. */
  favorite?: boolean;
  favoriteTargetType?: 'MEMBER' | 'EXTERNAL';
  favoriteTargetId?: number;
  /** 즐겨찾기를 요청한 브라우저 탭 id — 작성 탭은 HTTP 성공 후 조회를 맡는다. */
  favoriteOriginId?: string;
  projectKey?: string;
  issueNumber?: number;
  /** workflow-run 이벤트가 싣는 정의·이슈 id — 열린 실행 화면·이슈 카드만 좁혀 다시 읽는다(WP-2289). */
  workflowId?: number;
  issueId?: number;
  channelId?: number;
  /** board·board-post 이벤트의 게시판 id(WP-3633). */
  boardId?: number;
  spaceId?: number;
  accountId?: number;
  messageId?: number;
  pageId?: number;
  /** 규칙이 범위를 좁힐 때 본다 — 예: mail-account 의 'notify-mode'(알림 범위만 바뀜, WP-1789), mail 의 'read-all'(모두 읽음, WP-2617), board-post 의 'confirmed'(필독 확인, WP-3633). */
  change?: string;
  /** saved-view 이벤트의 범위 — 'all-issues' 면 프로젝트에 속하지 않는 「모든 이슈」 뷰(WP-2318). */
  scope?: string;
}

export interface InvalidationTarget {
  queryKey: QueryKey;
  exact?: boolean;
}

type Rule = (p: ResourceChangedPayload) => InvalidationTarget[];

/** 이벤트에 이슈 id 가 있으면 그 이슈 키만, 없으면 접두사 키로 무효화한다(워크플로우 실행·미리보기가 함께 쓴다). */
function byIssueIds(ids: number[] | undefined, all: QueryKey, detail: (id: number) => QueryKey): InvalidationTarget[] {
  return ids && ids.length > 0 ? ids.map((id) => ({ queryKey: detail(id) })) : [{ queryKey: all }]
}

/**
 * issue 리소스 무효화 대상 — projectKey(pk) 기준. 다른 리소스 규칙(예: 프로젝트 변경)도 재사용한다.
 * ids(이벤트가 실은 이슈 id)가 있으면 워크플로우 캐시는 그 이슈 것만, 없으면 접두사 전체를 다시 읽는다.
 */
export function issueTargets(pk: string, ids?: number[]): InvalidationTarget[] {
  return [
    { queryKey: ['issues', 'search', pk] }, // 목록·보드·타임라인·하위 이슈
    { queryKey: ['issues', pk] }, // 상세(detail) 전체
    { queryKey: ['me-issues'] },
    // 「모든 이슈」 목록·묶음 건수(WP-2316) — 그 프로젝트 목록 캐시가 없어도(바로 /issues 진입) 다른 사람 변경이 반영되게 직접 무효화한다.
    { queryKey: ['all-issues'] },
    // 본문 이슈 키 링크의 상태 캐시(WP-2102) — 완료·취소로 바뀌면 삭선이 따라가야 한다. 쿼리 키가 [.., pk, 키] 꼴이라 그 프로젝트 것만 무효화한다.
    { queryKey: issueKeyStatusKeys.project(pk) },
    { queryKey: ['ai-tasks'] }, // AI 작업 목록·건수(WP-377)
    // 이슈 워크플로우 카드·배너(WP-1989) — 다른 사람·AI 가 단계를 옮겨도 이슈 갱신 알림으로 단계를 다시 읽는다(키에 pk 가 없어 id 가 없으면 접두사로).
    ...byIssueIds(ids, issueWorkflowKeys.all, issueWorkflowKeys.detail),
    // 시작 창 미리보기(담당 기준) — 다른 사람이 담당을 바꾸면 낡으므로 같은 방식으로 함께 무효화한다.
    ...byIssueIds(ids, issueWorkflowKeys.previewAll, issueWorkflowKeys.preview),
    { queryKey: ['watched-issues'] },
    { queryKey: ['my-issue-dues'] },
    { queryKey: ['home', 'myIssues'] },
    { queryKey: ['home', 'watched'] },
    { queryKey: ['home', 'activity'] },
    { queryKey: ['issue-dependencies', pk] },
    { queryKey: ['attachments', pk] },
    { queryKey: ['watchers', pk] },
    { queryKey: ['issue-drive-links', pk] },
    { queryKey: ['issueCycles', pk] },
    { queryKey: ['cycleProgress', pk] },
    // 사이클 상세 결과(WP-2504) — 이슈가 끝나거나 사이클 연결이 바뀌면 완료·이월 칸이 달라진다.
    { queryKey: ['cycleReview', pk] },
    { queryKey: ['versions', pk] }, // 버전 진행 막대·상세 이슈 목록(WP-888) — 이슈 상태·수정 버전이 바뀌면 달라진다
    // 내 작업 개요·홈 위젯 어제/오늘(WP-1484) — 닫기·마감·담당이 바뀌면 숫자와 목록이 달라진다. prefix 라 개요(기간·칸별)와 today(로컬 날짜 키 포함)를 함께 다시 받는다.
    // 「할 일 n건」(WP-2930)은 목록(['home','myIssues'])이 50건 넘으면 today 의 assignedOpen 을 쓰므로, 둘이 같은 이벤트로 함께 다시 받아야 닫기·담당 변경 뒤 총수가 낡지 않는다.
    { queryKey: ['me-overview'] },
    { queryKey: ['projectOverview', pk] }, // 프로젝트 개요 — 열린 이슈 수·새로 생김(WP-1652)
  ];
}

// 설정 값이 표시되는 이슈 화면 — 목록·보드·상세와 내 이슈·워치 목록. 의존성·첨부·워처·드라이브 링크·홈 위젯은 설정 변경과 무관해 뺀다.
function issueValueTargets(pk: string): InvalidationTarget[] {
  return [
    { queryKey: ['issues', 'search', pk] },
    { queryKey: ['issues', pk] },
    { queryKey: ['me-issues'] },
    { queryKey: ['all-issues'] }, // 「모든 이슈」 목록(WP-2316)
    { queryKey: ['watched-issues'] },
  ];
}

// 설정 삭제·수정은 이슈 값을 간접적으로 바꾼다(라벨·사이클 cascade, 마일스톤 SET NULL, 필드값 cascade, 표시명) — 생성만 이슈를 건드리지 않는다.
const configRule =
  (own: (pk: string) => InvalidationTarget[]): Rule =>
  (p) => {
    const pk = p.projectKey;
    if (!pk) return [];
    return p.op === 'created' ? own(pk) : [...own(pk), ...issueValueTargets(pk)];
  };

// 내 이슈·홈 계열 — 프로젝트 삭제 시 다른 프로젝트 화면의 내 이슈 목록에서도 빠져야 한다.
const MY_ISSUE_TARGETS: InvalidationTarget[] = [
  { queryKey: ['me-issues'] },
  { queryKey: ['all-issues'] }, // 「모든 이슈」 목록에서도 빠져야 한다(WP-2316)
  { queryKey: ['ai-tasks'] }, // 삭제된 프로젝트 이슈는 AI 작업 목록·건수에서도 빠진다(WP-377)
  { queryKey: ['watched-issues'] },
  { queryKey: ['my-issue-dues'] },
  { queryKey: ['home', 'myIssues'] },
  { queryKey: ['home', 'watched'] },
  { queryKey: ['me-overview'] }, // 삭제된 프로젝트의 이슈는 내 작업 개요 숫자·목록에서도 빠진다(WP-1484)
];

// 게시판 글 목록(그 게시판·최근·북마크·필독) — 홈 위젯과 필독 배지도 여기서 읽는다(WP-3633).
const boardPostListTargets = (p: ResourceChangedPayload): InvalidationTarget[] =>
  boardKeys.postLists(p.boardId).map((queryKey) => ({ queryKey }));

// 일정·이슈 삭제는 그 알림 행을 cascade 로 함께 지우지만 notification 이벤트는 따로 발행되지 않는다(WP-83).
// 삭제 이벤트에 알림 목록·안 읽음 배지를 얹어야 열린 화면의 배지가 옛 값으로 남지 않는다.
const notificationsOnDelete = (p: ResourceChangedPayload): InvalidationTarget[] =>
  p.op === 'deleted' ? [{ queryKey: notificationKeys.all }] : [];

// 리소스 → 무효화 대상. 새 리소스는 resource-contract.json 과 함께 여기에 규칙을 추가한다.
const RULES: Record<string, Rule> = {
  // 워크플로우 실행 변화(WP-2289) — 서버가 커밋 뒤 실행당 1건 낸다. 내용은 싣지 않으니 열린 실행 상세·목록·건수·노드 방문·내 차례·이슈 카드를 다시 읽는다.
  // workflowId·issueId 를 모르는 이벤트는 접두사로 넓게 무효화한다.
  'workflow-run': (p) => [
    ...(p.workflowId != null
      ? [
          { queryKey: workflowRunKeys.lists(p.workflowId) },
          { queryKey: workflowRunKeys.counts(p.workflowId) },
          { queryKey: [...workflowRunKeys.all, 'node-visits', p.workflowId] },
        ]
      : [{ queryKey: workflowRunKeys.all }]),
    ...(p.ids ?? []).map((id) => ({ queryKey: workflowRunKeys.detail(id) })),
    { queryKey: workflowRunKeys.myTurns() },
    ...(p.issueId != null ? [{ queryKey: issueWorkflowKeys.detail(p.issueId) }] : [{ queryKey: issueWorkflowKeys.all }]),
    { queryKey: ['ai-tasks'] },
  ],
  // 결재 상신·처리·회수(WP-3633) — 함·홈 위젯·건수·그 문서를 다시 읽어 회수된 항목과 「승인」 버튼이 남지 않게 한다. 회수는 알림을
  // 내지 않아 차례 알림 행의 버튼도 알림 목록을 다시 받아야 사라진다. 양식·기본 결재선은 문서 처리로 바뀌지 않아 뺀다.
  approval: (p) => [
    { queryKey: approvalKeys.boxAll() },
    { queryKey: approvalKeys.topAll() },
    { queryKey: approvalKeys.countAll() },
    ...(p.ids ?? []).map((id) => ({ queryKey: approvalKeys.detail(id) })),
    { queryKey: notificationKeys.all },
  ],
  // 글 쓰기·고치기·지우기·필독 확인(WP-3633). 글 상세(['boards','post',…])는 넣지 않는다 — 지운 글을 다시 불러 404 가 된다.
  // 필독 확인(change 'confirmed')만 예외다 — 확인한 본인에게만 오며, 다른 탭에 열어 둔 글의 「확인」 단추와 읽음 현황을 바꾼다.
  'board-post': (p) => [
    ...boardPostListTargets(p),
    ...(p.change === 'confirmed' ? (p.ids ?? []).flatMap(boardKeys.confirmTargets) : []),
    // 글을 지우면 그 글의 알림 행도 cascade 로 지워진다.
    ...notificationsOnDelete(p),
  ],
  // 게시판 만들기·설정·삭제(WP-3633). 글 목록은 지운 게시판도 다시 부른다 — 403·404 를 받은 목록 화면이 「없는 게시판」 안내로 바뀐다.
  // 알림은 삭제(cascade)뿐 아니라 설정 저장에도 다시 읽는다 — 범위에서 빠진 사람의 알림이 읽기 필터로 목록·안 읽음 수에서 빠진다.
  board: (p) => [
    { queryKey: boardKeys.list() },
    ...boardPostListTargets(p),
    // 이름·쓰기 권한·목록 모양이 바뀌고, 새로 범위에 든 사람의 「볼 수 없음」 화면도 풀린다. 쓰기·설정 폼은 연 때의 값을 붙잡아 덮이지 않는다.
    ...(p.boardId != null && p.op === 'updated' ? [{ queryKey: boardKeys.detail(p.boardId) }] : []),
    // 게시판을 지우면 그 게시판의 AI 초안도 cascade 로 지워진다.
    ...(p.op === 'deleted' ? [{ queryKey: boardKeys.draftsAll() }] : []),
    ...(p.op !== 'created' ? [{ queryKey: notificationKeys.all }] : []),
  ],
  // 이벤트가 이슈 id 를 실으면 워크플로우 캐시는 그 이슈 것만 다시 읽는다(없으면 접두사 전체).
  issue: (p) => (p.projectKey ? [...issueTargets(p.projectKey, p.ids), ...notificationsOnDelete(p)] : []),
  project: (p) => [
    { queryKey: ['projects'] }, // 목록·상세·멤버(['projects','detail',pk,'members'])
    { queryKey: ['pinnedViews'] },
    // 이름 변경·삭제로 볼 수 있는 저장 뷰 목록(프로젝트 이름·존재)이 달라진다 — 홈 위젯이 낡은 뷰에 매이지 않게(WP-2319).
    { queryKey: ACCESSIBLE_VIEWS_KEY },
    ...(p.op === 'deleted' ? MY_ISSUE_TARGETS : []),
    // 프로젝트 삭제로 그 알림이 읽기 필터로 목록·안 읽음 수에서 빠지는데(다시 들어오면 다시 보인다) 별도 알림 이벤트가 없어, WP-83 처럼 삭제 이벤트에 알림 배지를 얹는다.
    ...notificationsOnDelete(p),
  ],
  // 멤버 추가·역할 변경은 사이드바 프로젝트 목록과 담당자 선택기(['projects',…] 아래)를 바꾸고, 추가(created)는 옛 알림이 다시 세어져 알림 목록·안 읽음 배지 쿼리도 함께 무효화한다(WP-2909).
  // 제거만 담당자 해제로 이슈 값을 바꾸므로 그때만 이슈 대상을 더한다.
  'project-member': (p) => [
    { queryKey: ['projects'] },
    // 멤버를 잃으면 그 프로젝트의 뷰가 볼 수 있는 뷰 목록에서 빠진다(WP-2319).
    { queryKey: ACCESSIBLE_VIEWS_KEY },
    // 멤버로 (다시) 들어오면 서버가 읽기 시점 필터로 옛 알림을 다시 목록·안 읽음 수에 넣는다 —
    // 배지(안 읽음 수)가 옛 수로 남지 않게 함께 다시 받는다(WP-2909, WP-2900 deleted 의 반대 방향).
    ...(p.op === 'created' ? [{ queryKey: notificationKeys.all }] : []),
    ...(p.op === 'deleted' && p.projectKey ? issueTargets(p.projectKey) : []),
    // 멤버 제거로 볼 수 없게 된 알림이 읽기 필터로 목록·안 읽음 수에서 빠지는데(다시 들어오면 다시 보인다) 별도 알림 이벤트가 없어, 삭제 이벤트에 알림 배지를 얹는다(WP-2900).
    ...notificationsOnDelete(p),
  ],
  // 멤버로 둔 조직도 부서 행(WP-1057) — 부서 추가·제거·조직도 변경(부서 삭제·이동·구성원 감소·증가 — 증가는 새로 들어온 사람의 프로젝트 목록을 띄운다, WP-1166). 부서 목록(['projects','detail',pk,'member-groups'])과
  // 부서로 들어오는 사람이 바뀐 멤버(후보) 목록이 모두 ['projects'] 아래다. 빠진 사람의 담당 해제는 같이 오는 project-member/deleted 가 이슈 대상을 맡는다.
  // 부서가 프로젝트 멤버로 들어오거나(구성원 증가) 빠지거나 이동하면(updated 어느 쪽이든) 그 안 사람의 알림 볼 권한이 바뀐다(WP-2909).
  // 삭제(deleted) 때는 사람이 프로젝트에서 빠질 때 함께 오는 project-member deleted 가 알림을 맡는다.
  'project-member-group': (p) => [
    { queryKey: ['projects'] },
    { queryKey: ACCESSIBLE_VIEWS_KEY },
    ...(p.op !== 'deleted' ? [{ queryKey: notificationKeys.all }] : []),
  ],
  // 라벨 삭제는 템플릿의 기본 라벨 연결도 지우므로(CASCADE) 템플릿 목록도 다시 받는다(WP-2310).
  label: configRule((pk) => [{ queryKey: ['labels', pk] }, { queryKey: ['issueTemplates', pk] }]),
  milestone: configRule((pk) => [{ queryKey: ['milestones', pk] }]),
  cycle: configRule((pk) => [
    { queryKey: ['cycles', pk] },
    { queryKey: ['cycleProgress', pk] },
    { queryKey: ['cycleReview', pk] },
    { queryKey: ['issueCycles', pk] },
  ]),
  'field-def': configRule((pk) => [{ queryKey: ['customFields', pk] }]),
  // 유형 삭제는 FK CASCADE 로 그 유형의 템플릿도 지우므로 템플릿 목록도 다시 받는다(WP-2310).
  'issue-type': configRule((pk) => [{ queryKey: ['issueTypes', pk] }, { queryKey: ['issueTemplates', pk] }]),
  // 이슈 템플릿(WP-2310) — 설정 절·새 이슈 창의 템플릿 목록. 유형 삭제 확인의 templateCount 도 바뀌므로 유형 목록도 함께 다시 받는다.
  'issue-template': configRule((pk) => [{ queryKey: ['issueTemplates', pk] }, { queryKey: ['issueTypes', pk] }]),
  // 구성요소(WP-933) — 설정·피커·필터의 목록. 이름 변경·보관·삭제는 이슈 칩도 바꾸므로 configRule 이 수정·삭제에 이슈 대상을 더한다.
  component: configRule((pk) => [{ queryKey: ['components', pk] }]),
  // 버전(WP-888) — 목록·상세·붙은 이슈 수. 이름 변경·보관·출시·삭제는 이슈 칩과(출시·삭제는) 옮겨진 이슈도 바꾸므로 configRule 이 이슈 대상을 더한다.
  version: configRule((pk) => [{ queryKey: ['versions', pk] }]),
  // 프로젝트별 이슈 상태(WP-807) — 보드 컬럼·상태 고르기가 쓰는 상태 목록.
  // 이름 변경·삭제는 statusName 을 싣는 교차 프로젝트 이슈 목록(AI 작업·마감·홈 위젯)도 바꾼다 — 행위자 탭을 포함한 모든 화면이 이 이벤트로 맞춘다.
  // 삭제(WP-809)는 그 상태를 가리키던 저장된 뷰 쿼리를 서버가 다시 쓰므로 저장된 뷰·고정 뷰(쿼리를 싣는다)도 다시 받는다.
  // 이슈 검색·상세는 configRule 이 수정·삭제에 이미 더한다.
  'project-status': (p) => {
    const own = configRule((pk) => [
      { queryKey: projectStatusesKey(pk) },
      ...(p.op === 'deleted' ? [{ queryKey: ['savedViews', pk] }, { queryKey: ['pinnedViews'] }, { queryKey: ACCESSIBLE_VIEWS_KEY }] : []),
    ])(p);
    if (p.op === 'created' || !p.projectKey) return own;
    const seen = new Set(own.map((t) => JSON.stringify(t.queryKey)));
    return [...own, ...MY_ISSUE_TARGETS.filter((t) => !seen.has(JSON.stringify(t.queryKey)))];
  },
  // attrs.scope=all-issues 면 「모든 이슈」 뷰 이벤트(WP-2318) — 예약 키 __all__ 목록을 다시 읽는다. 그 밖에는 프로젝트 뷰.
  // projectKey 도 scope 도 없는 이벤트는 목록 무효화를 건너뛴다 — ['savedViews', undefined] 를 만들지 않게(WP-2318 리뷰 후속).
  // 볼 수 있는 뷰 목록(WP-2319, 홈 위젯) — 어느 범위 이벤트든 이름·공개범위 변경이 반영돼야 해 항상 다시 읽는다.
  'saved-view': (p) => {
    const list = p.scope === 'all-issues' ? ALL_ISSUES_VIEWS_KEY : p.projectKey ? ['savedViews', p.projectKey] : null;
    return [...(list ? [{ queryKey: list }] : []), { queryKey: ['pinnedViews'] }, { queryKey: ACCESSIBLE_VIEWS_KEY }];
  },
  // 범위 목록·상세(['calendar','events',…]·['calendar','event',id])·캘린더 목록·홈 위젯이 모두 ['calendar'] 아래에 있다.
  'calendar-event': (p) => [{ queryKey: calendarKeys.all }, ...notificationsOnDelete(p)],
  // 캘린더 변경(동기화로 읽기 전용·연결 해제 등)은 실효 기본 캘린더를 바꿀 수 있어 설정(all 접두 밖, WP-2169)도 다시 읽는다.
  calendar: () => [{ queryKey: calendarKeys.all }, { queryKey: calendarKeys.calendarSettings }],
  // 메시지 캐시(['messaging','messages'|'thread'…])는 기존 messaging.* 핸들러가 패치하므로 건드리지 않는다 — 목록·상세·멤버만.
  // 메시지 안 드라이브 링크의 잠김은 hooks/messageDriveLinkRefresh 가 링크만 다시 읽어 맞춘다(WP-3411).
  // 채널 멤버십은 연결된 드라이브 채널 스페이스 멤버도 바꾼다(ChannelDriveListener) → 드라이브 스페이스 목록도 무효화.
  // 비공개 채널의 멤버 부서(WP-1058, ['messaging','members',id,'groups'])는 멤버 키 아래라 멤버 무효화가 함께 다시 받는다.
  channel: (p) => [
    { queryKey: messagingKeys.channels() },
    { queryKey: messagingKeys.discoverAll() },
    ...(p.channelId != null
      ? [{ queryKey: messagingKeys.detail(p.channelId) }, { queryKey: messagingKeys.members(p.channelId) }]
      : []),
    { queryKey: ['messaging-summary'] },
    { queryKey: driveKeys.spaces() },
    // 채널 구성원 변화는 채널 드라이브 공간 구성원도 바꿔 이슈 드라이브 링크의 잠김이 달라진다(WP-3317).
    { queryKey: ['issue-drive-links'] },
  ],
  // 콘텐츠(의미) 검색·파일 요약·썸네일은 재계산 비용이 커서 제외 — 목록·휴지통·용량·첨부 뷰만. spaceId 로만 무효화(ids 비의존).
  // 「별표」 목록(WP-1698)은 공간을 가리지 않아 spaceId 와 상관없이 함께 — 이름·이동·휴지통·삭제·되살리기가 별표한 행을 바꾼다.
  drive: (p) => [
    ...(p.spaceId != null
      ? [
          { queryKey: driveKeys.itemsAll(p.spaceId) },
          { queryKey: driveKeys.trash(p.spaceId) },
        ]
      : []),
    { queryKey: driveKeys.starred() },
    { queryKey: driveKeys.quota },
    { queryKey: ['drive-attachments'] },
    { queryKey: ['drive-file-backlinks'] },
    // 이슈의 드라이브 링크(WP-3317) — 파일이 다른 공간으로 옮겨지면 링크가 잠긴다. 이벤트는 원래·대상 공간의 구성원에게만
    // 오고(두 공간 모두에 없는 이슈 열람자는 다시 열 때 반영), 어느 이슈에 걸렸는지 모르므로 접두사로 통째로.
    { queryKey: ['issue-drive-links'] },
  ],
  // 멤버 목록도 함께(WP-582) — 다른 소유자가 멤버를 바꾸면 열어 둔 멤버 창에 바로 보이게(노트 wiki-space 와 같은 규칙).
  // 「별표」 목록(WP-1698)도 — 구성원에서 빠지거나 공간이 지워지면 그 공간의 별표한 항목이 목록에서 빠진다.
  // 「최근」·「공유받은 항목」도 같다 — 그 화면에 머문 채 공간을 지울 수 있어, 지운 공간의 파일이 남지 않게 한다(WP-3485).
  'drive-space': (p) => [
    { queryKey: driveKeys.spaces() },
    { queryKey: driveKeys.starred() },
    { queryKey: driveKeys.recent() },
    { queryKey: driveKeys.sharedWithMe() },
    // 저장 공간도 — 공간을 지우면 그 파일이 내역의 「드라이브」에서 빠진다. 합계는 서버가 만료 파일을 치운 뒤에야 준다(WP-3485).
    { queryKey: driveKeys.quota },
    ...(p.spaceId != null
      ? [
          { queryKey: driveKeys.space(p.spaceId) },
          { queryKey: driveKeys.members(p.spaceId) },
          // 멤버인 조직도 부서(WP-1056) — 다른 소유자가 부서를 바꾸거나 부서 구성원이 줄면 열어 둔 멤버 창의 부서 행·인원도 바로.
          { queryKey: driveKeys.memberGroups(p.spaceId) },
          { queryKey: driveKeys.itemsAll(p.spaceId) },
        ]
      : []),
    // 구성원에서 빠지거나 들어오면 이슈 드라이브 링크의 잠김 여부가 바뀐다(WP-3317).
    { queryKey: ['issue-drive-links'] },
  ],
  dm: () => [{ queryKey: messagingKeys.dms() }, { queryKey: ['messaging-summary'] }],
  // 아바타(WP-1226) — 누가 아바타를 바꾸거나 되돌리면 그 사람과 워크스페이스를 함께 쓰는 구성원 모두가 받는다. 표가 하나라 통째로 다시 받는다.
  avatar: () => [{ queryKey: avatarKeys.all }],
  // AI 실행(WP-1245) — 실행 설정·runner 관찰·AI 상태 보고·실행 위치가 바뀌면 관리자 화면(목록 실행 열·상세 상태 카드·실행 위치)을 다시 받는다.
  'agent-runtime': () => agentRuntimeLiveKeys.map((queryKey) => ({ queryKey })),
  // 연락처·알림 — 즐겨찾기/전체 읽음처럼 ids 가 비어도 루트 전체를 갱신한다.
  // 연락처는 그룹 화면의 「소속 멤버」(['user-groups', …])에도 이름·이메일로 실리고 삭제되면 소속에서 빠지므로 함께 다시 받는다 —
  // 다른 탭·다른 사람·AI 가 고치거나 지워도 열린 그룹 목록에 옛 행이 남지 않게(WP-2681). 즐겨찾기·새 연락처는 그룹 소속을
  // 바꾸지 않으므로 그룹 트리까지 다시 받지 않는다.
  contact: (p) =>
    p.favorite || p.op === 'created'
      ? [{ queryKey: contactKeys.all }]
      : [{ queryKey: contactKeys.all }, { queryKey: userGroupKeys.all }],
  notification: () => [{ queryKey: notificationKeys.all }],
  // 이슈 채팅 스레드 응답(멤버 목록 포함)만 — 메시지 캐시(['chat','messages',…])는 chat.* 핸들러가 패치.
  'chat-thread': (p) =>
    p.projectKey && p.issueNumber != null ? [{ queryKey: ['chat', 'thread', p.projectKey, p.issueNumber] }] : [],
  // 메시지별 AI 요약(['mail-summary', id])은 재생성 비용이 커서 위젯 키만 exact 로.
  mail: (p) => [
    ...(p.accountId != null
      ? [
          { queryKey: ['mail-messages', p.accountId] },
          { queryKey: mailMessageKeys.unreadCounts(p.accountId) },
          { queryKey: mailMessageKeys.unreadSummary() },
        ]
      : []),
    ...(p.messageId != null
      ? [{ queryKey: mailMessageKeys.detail(p.messageId) }, { queryKey: ['mail', 'linked-issue', p.messageId] }]
      : []),
    { queryKey: ['mail-summary'], exact: true },
    // WP-2982 펼친 대화 묶음(['mail','conversation',대표 id]) — 새 답장·읽음·별표가 오면 펼쳐 둔 메일 목록도 다시 받는다.
    // 대표 id 로 키가 갈려 어느 대화가 바뀌었는지 알 수 없으므로 접두사로 통째로(펼친 것만 활성이라 비용은 작다).
    { queryKey: mailMessageKeys.conversationAll() },
  ],
  // 계정 추가·해제는 모든 계정 목록에 영향 — 개별 계정 수정(accountId>0)은 그 계정의 메일 목록만 다시 받는다(0 은 전 계정 일괄 설정).
  // ['calendar'] 는 op 와 무관하게 유지: M365 연결(신규·IMAP→Graph 전환)이 upsert 라 updated 로 오는데 외부 캘린더 표시가 생긴다.
  // 알림 범위(notify-mode, WP-1789)만 바뀐 경우 메일 목록·안 읽은 수·일정은 그대로라 계정 목록만 다시 받는다.
  // 값 'notify-mode' 는 서버 MailChangeNotifier.CHANGE_NOTIFY_MODE 와 같고 서버 테스트가 고정한다 — 바꾸면 양쪽을 함께 바꾼다.
  'mail-account': (p) => {
    if (p.change === 'notify-mode') return [{ queryKey: ['mail-accounts'] }];
    return [
      { queryKey: ['mail-accounts'] },
      {
        queryKey:
          p.op === 'updated' && p.accountId != null && p.accountId > 0 ? ['mail-messages', p.accountId] : ['mail-messages'],
      },
      { queryKey: mailMessageKeys.unreadCountsAll() },
      { queryKey: mailMessageKeys.unreadSummary() },
      { queryKey: ['mail-summary'], exact: true },
      { queryKey: calendarKeys.all },
    ];
  },
  // 삭제(WP-580)는 목록·프로젝트 공간 요약만 — 지운 스페이스의 트리·멤버를 다시 받으면 404 만 난다. 그 스페이스를 보던 멤버는 목록에서 빠진 것으로
  // "볼 수 없는 공간" 안내(WP-559)를 본다. 그 안의 노트를 보던 화면의 상세는 handleResourceEvent 가 따로 다시 받게 한다(WP-3636).
  'wiki-space': (p) => [
    { queryKey: wikiKeys.spaces() },
    // 프로젝트 이름 변경(WP-2559) — 서버가 프로젝트에 묶인 노트 공간 이름도 바꾸며 이 이벤트를 보낸다. 열어 둔 프로젝트 설정의
    // 노트 공간 링크(['wiki','projectSpace', ...])가 옛 이름에 남던 결함이라 접두로 무효화한다. 삭제에도 목록과 함께 갱신.
    { queryKey: wikiKeys.projectSpaces() },
    ...(p.spaceId != null && p.op !== 'deleted'
      ? [
          { queryKey: wikiKeys.members(p.spaceId) },
          // 부서 멤버(WP-1052) — 다른 소유자가 부서를 넣고 빼거나 부서 구성원이 바뀌면 열린 멤버 창의 부서 행·인원 수도 다시 받는다.
          { queryKey: wikiKeys.memberGroups(p.spaceId) },
          { queryKey: wikiKeys.tree(p.spaceId) },
          // 이름 바꾸기(WP-2271) — 즐겨찾기·최근 목록 행에 실린 스페이스 이름도 새로 받는다(둘 다 작은 내 목록이라 멤버 변경 때 함께 받아도 싸다).
          { queryKey: wikiKeys.starred() },
          { queryKey: wikiKeys.recent() },
          // WP-2271 리뷰 후속: 공유 중 목록·백링크도 스페이스 이름을 싣는다 — 다른 멤버 화면에서도 옛 이름이 남지 않게.
          { queryKey: wikiKeys.sharedPages(p.spaceId) },
          { queryKey: wikiKeys.myShares() },
          { queryKey: wikiKeys.allShares() },
          { queryKey: ['wiki', 'backlinks'] },
        ]
      : []),
  ],
  'wiki-attachment': (p) => (p.pageId != null ? [{ queryKey: wikiKeys.page(p.pageId) }] : []),
  // WP-3231: 녹음 올리기·상태 변화 — 그 노트의 녹음 목록만.
  'wiki-recording': (p) => (p.pageId != null ? [{ queryKey: wikiKeys.recordings(p.pageId) }] : []),
};

/** 무효화 규칙이 있는 리소스 이름 — 백엔드 RESOURCE_* 상수와의 계약 테스트(resource-contract.json)용. */
export function ruleResourceNames(): string[] {
  return Object.keys(RULES);
}

export function invalidationTargets(p: ResourceChangedPayload): InvalidationTarget[] {
  // RULES 는 plain object 라 'toString'/'constructor' 같은 상속 키가 함수로 풀린다 — 자기 키만 인정.
  if (!p || !Object.hasOwn(RULES, p.resource)) return [];
  return RULES[p.resource](p);
}

/**
 * 무효화하면 안 되는 키 — AI 요약(재생성 비용)·배치 결과·세션 상태. 재연결 catch-up(전체 무효화)에서 제외 판정에 쓴다.
 * ['mail-summary'] 단독(홈 위젯)은 일반 키지만 ['mail-summary', id](메시지별 AI 요약)는 보호.
 */
export function isProtectedKey(key: QueryKey): boolean {
  const [a, b] = key as unknown[];
  if (a === 'mail-summary') return key.length > 1;
  if (a === 'messaging' && b === 'catchup') return true;
  if (a === 'home' && b === 'sessions') return true;
  // 옛 주소의 지금 위치(WP-3317) — 다시 부르면 이미 보인 「찾을 수 없음」 안내가 「확인하는 중」으로 깜빡인다. 못 찾을 때마다 새로 묻는 키라 catch-up 이 필요 없다.
  if (a === 'drive' && b === 'location') return true;
  return a === 'drive-file-summary' || a === 'drive-thumbnail' || a === 'priority-items' || a === 'chat' || a === 'api-blob'; // api-blob: 이미지/첨부 blob 재다운로드 방지
}

/**
 * 트레일링 디바운스 타이머 — 연속 호출을 모아 flush 를 한 번 부르되, 첫 호출 뒤 maxWaitMs 를 넘기지 않는다.
 * 무엇을 모을지는 부르는 쪽이 갖는다(무효화 대상, 드라이브 링크 범위).
 */
export function createTrailingDebounce(flush: () => void, delayMs = 100, maxWaitMs = 500): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstAt = 0; // 대기 중인 첫 호출 시각 — maxWait 기준
  return () => {
    const now = Date.now();
    if (!timer) firstAt = now;
    else clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, Math.max(0, Math.min(delayMs, firstAt + maxWaitMs - now)));
  };
}

/**
 * 짧은 간격의 연속 이벤트를 모아 한 번만 invalidate 하는 배처. MCP update_issue 처럼 한 번의 AI 작업이 여러 엔드포인트를 호출하면
 * 이벤트가 연달아 오는데, 건마다 invalidate 하면 같은 목록을 여러 번 재조회한다.
 */
export function createInvalidationBatcher(qc: QueryClient, delayMs = 100, maxWaitMs = 500) {
  const pending = new Map<string, InvalidationTarget>();
  const schedule = createTrailingDebounce(() => {
    const targets = [...pending.values()];
    pending.clear();
    for (const t of targets) void qc.invalidateQueries({ queryKey: t.queryKey, exact: t.exact ?? false });
  }, delayMs, maxWaitMs);
  return {
    enqueue(targets: InvalidationTarget[]) {
      if (targets.length === 0) return;
      for (const t of targets) pending.set(`${t.exact ? 'x' : 'p'}:${JSON.stringify(t.queryKey)}`, t);
      schedule();
    },
  };
}
