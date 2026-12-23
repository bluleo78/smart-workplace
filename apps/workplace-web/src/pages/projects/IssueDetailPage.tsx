// 이슈 상세 — 본문 + 코멘트 + 우측 사이드바(상태/우선순위/마감일 인라인 편집 + 라벨 + watch 토글 + 활동).

import { useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, Eye, EyeOff, FileQuestion, MoreHorizontal, Trash2 } from 'lucide-react';
import { type ReactNode, type Ref, useCallback, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { useAssistant } from '@/components/ai/AIAssistantContext';
import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext';
import { Page, pageGutterClass } from '@/components/layout/Page';
import { ResourceErrorState } from '@/components/layout/ResourceErrorState';
import { LoadErrorState } from '@/components/LoadErrorState';
import { type EditBarControls, MobileEditBar } from '@/components/mobile/MobileEditBar';
import { useRegisterMobilePageHeading } from '@/components/mobile/MobilePageHeadingContext';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu';
import { CopyLinkButton } from '@/components/share/CopyLinkButton';
import { LinkMenuItems } from '@/components/share/LinkMenuItems';
import { ShareSheetButton } from '@/components/share/ShareSheetButton';
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget';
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
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { focusRow } from '@/hooks/useListFocusRescue';
import { appUrl, issuePath } from '@/lib/appUrl';
import { BUSY_OUTLINE_CLASS } from '@/lib/busyControl';
import { hasIssueChatParam, ISSUE_CHAT_OPEN, ISSUE_CHAT_PARAM } from '@/lib/issueChatParam';
import { commentIdFromHash } from '@/lib/issueCommentLink';
import { isClosedStatus } from '@/lib/issueGrouping';
import { parseIssueNumberParam } from '@/lib/issueKey';
import { projectIssuesPath } from '@/lib/projectTabPaths';
import { failedWithoutData, useFailureKindWithoutData } from '@/lib/queryFailure';
import type { ShareTarget } from '@/lib/shareTarget';
import { cn } from '@/lib/utils';

import { AgentWorkCard } from '../../components/issue/agentWork/AgentWorkCard';
import { DeferredBody } from '../../components/issue/DeferredBody';
import { IssueInstantContextCard } from '../../components/issue/IssueInstantContextCard';
import { IssueTypeSelectPopover, type ParentLink } from '../../components/issueTypes/IssueTypeSelectPopover';
import { MobileSheetShell } from '../../components/mobile/MobileSheetShell';
import { useGenerateAiSummary, useIssue, useUpdateIssue } from '../../hooks/queries/useIssue';
import { useIssueAiClassify } from '../../hooks/queries/useIssueAiClassify';
import { useDeleteIssue } from '../../hooks/queries/useIssues';
import { useIssueTypes } from '../../hooks/queries/useIssueTypes';
import { useLabels } from '../../hooks/queries/useLabels';
import { useProjectMembers } from '../../hooks/queries/useProjectMembers';
import { useProject } from '../../hooks/queries/useProjects';
import { useUpdateIssueLabels } from '../../hooks/queries/useUpdateIssueLabels';
import { useUpdateIssueType } from '../../hooks/queries/useUpdateIssueType';
import { useWatchers, useWatchToggle } from '../../hooks/queries/useWatchToggle';
import { useAiAvailable } from '../../hooks/useAiAvailable';
import { useAuth } from '../../hooks/useAuth';
import { useCanManageProjectOf } from '../../hooks/useCanManageProject';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useReturnOnEscape, useReturnToIssueOrigin } from '../../hooks/useIssueOrigin';
import { aiClassifyApplyToast } from '../../lib/aiClassifyResult';
import { buildIssueDetailContext } from '../../lib/aiScreenContext/builders/issue';
import { extractApiError, isNotFoundOrForbiddenError } from '../../lib/api-error';
import { issueDeleteChildrenWarning, issueDeleteEntityName } from '../../lib/issueDeleteText';
import { releasesParentType } from '../../lib/issueTypeParentLink';
import { isProjectOwner, isViewerOnly, viewerLockCopy, workflowLockedNotice } from '../../lib/projectPermissions';
import { eulReul } from '../../lib/utils';
import type { UpdateIssueRequest } from '../../types/issue';
import { IssueChatButton } from './components/chat/IssueChatButton';
import { IssueChatDrawer } from './components/chat/IssueChatDrawer';
import { useIssueChatDrawerParam } from './components/chat/useIssueChatDrawerParam';
import { InitiativeEpicsSection } from './components/InitiativeEpicsSection';
import { InlineEditableTitle } from './components/InlineEditableTitle';
import { IssueAttachmentStrip } from './components/IssueAttachmentStrip';
import { IssueBodyTabs } from './components/IssueBodyTabs';
import { IssueBreadcrumbHeader } from './components/IssueBreadcrumbHeader';
import { IssueChildrenSection } from './components/IssueChildrenSection';
import { IssueCommentComposer } from './components/IssueCommentComposer';
import { CommentLockedNotice } from './components/IssueCommentList';
import { IssuePropertyRail } from './components/IssuePropertyRail';
import { IssueReporterField } from './components/IssueReporterField';
import { IssueWorkflowBanner } from './components/IssueWorkflowBanner';
import { IssueWorkflowLimitWaitBanner } from './components/IssueWorkflowLimitWaitBanner';
import { IssueWorkflowSuspendedBanner } from './components/IssueWorkflowSuspendedBanner';
import { IssueMobilePropertyChips } from './components/mobile/IssueMobilePropertyChips';
import { PersonCardAssignHost } from './components/PersonCardAssignHost';
import { SaveAsTemplateDialog } from './components/SaveAsTemplateDialog';
import { WorkflowLockedHint } from './components/WorkflowLockedHint';
import { fetchLatestIssueValues } from './hooks/fetchLatestIssueValues';
import { useExternalEditNotice } from './hooks/useExternalEditNotice';
import { useVersionedPatch } from './hooks/useVersionedPatch';
import { ISSUES_TAB_STATE, projectTabPath } from './tabs/projectTabs';

/**
 * 이슈 상세 본문 제목 h1 — 그리는 동안 모바일 문맥에 등록해 상세 바(‹ + 이슈 키)를 span 으로 내린다(보이는 h1 하나, WP-3062).
 * 보기 모드엔 aria-label 명시 — 없으면 자식 편집 버튼 이름("제목 편집")이 heading 이름에 붙어 "{제목} 제목 편집"으로 읽힌다(#791, WCAG 1.3.1).
 * 편집 중엔 h1 이 입력칸을 감싸 이름이 입력 값에서 계산되므로 저장된 제목을 붙이지 않는다 — 화면 읽기 도구가 옛 제목을 읽지 않게(WP-3083).
 */
function IssueTitleHeading({ ref, title, editing, children }: { ref: Ref<HTMLHeadingElement>; title: string; editing: boolean; children: ReactNode }) {
  useRegisterMobilePageHeading(true);
  return (
    <h1 ref={ref} className="text-2xl leading-8 font-semibold tracking-tight" aria-label={editing ? undefined : title}>
      {children}
    </h1>
  );
}

// 이슈 상세 페이지 — URL 파라미터에서 프로젝트 키와 이슈 번호를 받아 단건 조회.
export default function IssueDetailPage() {
  const { key = '', number = '' } = useParams();
  // 번호 자리는 「12」뿐 아니라 「WP-12」(GitLab 외부 이슈 트래커 링크)도 받는다 — 읽을 수 없으면 NaN 이라 아래에서 not-found.
  const issueNumber = parseIssueNumberParam(key, number);
  const navigate = useNavigate();
  // 개인 프로젝트 여부 판별 — 개인 프로젝트의 이슈는 풀페이지 대신 패널로 귀결시킨다.
  const project = useProject(key);
  const issueQuery = useIssue(key, issueNumber, { prefetchWorkflow: true });
  const { data, isLoading, error } = issueQuery;
  // 탭 제목 — 「{키-번호} {제목}」(WP-814). 불러오기 전에는 주소 기본값(작업 관리).
  useDocumentTitle([data && `${data.summary.projectKey}-${data.summary.number} ${data.summary.title}`]);
  // 409(버전 충돌)는 useVersionedPatch 가 판정해 안내하므로 useUpdateIssue 의 충돌 토스트는 끈다(WP-2095).
  const update = useUpdateIssue(key, issueNumber, { quietConflict: true });
  const queryClient = useQueryClient();
  // 409 뒤 최신 상세를 실제로 다시 받아(staleTime 0) 제목·본문 값과 version 을 돌려준다 — 필드별 충돌 판정 재료.
  const fetchLatest = () => fetchLatestIssueValues(queryClient, key, issueNumber);
  // #611 제목·본문은 편집을 시작한 순간의 version 을 저장 기준으로 고정한다 — 편집하는 사이 코멘트 SSE·창 포커스 리페치로 캐시 version 이
  // 올라가도, 그 사이 다른 사람이 바꾼 내용을 모른 채 덮어쓰지 않고 409 로 알 수 있게(개인 작업 메모와 같은 공용 훅).
  const versioned = useVersionedPatch<'title' | 'body'>(update, data?.summary.version, fetchLatest, `${key}-${issueNumber}`);
  // 다른 사람이 먼저 저장해 제목·본문이 바뀌면 토스트로 알린다(내 저장·내가 편집 중인 필드는 제외, WP-2095).
  const externalEditDialog = useExternalEditNotice(
    data && { projectKey: key, number: data.summary.number, version: data.summary.version, title: data.summary.title, body: data.body },
    versioned.savedVersions,
    (f) => versioned.baseVersion(f) !== undefined,
  );
  const remove = useDeleteIssue(key, issueNumber);
  // AI 현황 요약 온디맨드 생성 mutation — Rules of Hooks: 조기 반환 이전에 선언.
  const genSummary = useGenerateAiSummary(key, issueNumber);
  // AI 분류 제안 mutation — 편집 화면 속성 레일 버튼에서 사용.
  const classify = useIssueAiClassify(key);
  const [classifyReason, setClassifyReason] = useState<string | null>(null);
  // 라벨 목록 — AI 제안 라벨 이름→ID 매핑에 사용.
  const allLabels = useLabels(key);
  // 라벨 증분 mutation — AI 제안 라벨 적용 시 별도 엔드포인트로 호출.
  // silent: true — handleClassify 가 개별 토스트 대신 통합 토스트 하나로 대체 (#578).
  const updateLabels = useUpdateIssueLabels(key, issueNumber, { silent: true });
  // 이슈 유형 목록 — AI 제안 유형 이름→ID 매핑에 사용.
  const allIssueTypes = useIssueTypes(key);
  // 이슈 유형 변경 mutation — AI 제안 유형 적용 시 별도 엔드포인트로 호출.
  // silent: true — handleClassify 가 개별 토스트 대신 통합 토스트 하나로 대체 (#578).
  const updateType = useUpdateIssueType(key, issueNumber, { silent: true });
  const { user } = useAuth();
  // AI 가용성 — 비서 없으면 AI 카드 미렌더(#517 게이트).
  const aiAvailable = useAiAvailable();
  const watchers = useWatchers(key, issueNumber);
  const toggleWatch = useWatchToggle(key, issueNumber, user?.id ?? null);
  const isWatching = !!watchers.data?.some((w) => w.userId === user?.id);
  // 모바일 ⋯ 메뉴 항목 문구 — 메뉴 안에선 동작("구독하기")·상태("구독 중 · n명")를 글자로 풀어 쓴다(U3-R6). 데스크톱은 기존 버튼 그대로.
  const isMobile = useIsMobile();
  // 모바일 하단 작성창으로 방금 쓴 코멘트 id — 활동 목록이 그 코멘트까지 스크롤한 뒤 비운다(WP-1016).
  const [postedCommentId, setPostedCommentId] = useState<number | null>(null);
  // 방금 올린 코멘트·채팅 글 본문 — 사람 차례 배너가 「답으로 보내기」로 쓴다(WP-1989).
  const [lastPosted, setLastPosted] = useState<{ body: string; at: number } | null>(null);
  // WP-2055: 배너에서 넘겨 내 차례가 끝나면 눌렀던 단추가 사라지므로 초점을 제목(h1)으로 옮긴다.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusTitle = useCallback(() => {
    if (titleRef.current) focusRow(titleRef.current);
  }, []);
  // 글을 올린 시각과 함께 기록 — 배너가 지금 노드에 들어온 뒤의 글만 답 후보로 삼는다.
  const notePosted = (body: string) => setLastPosted({ body, at: Date.now() });
  // 코멘트 링크(#comment-<id>)로 들어온 코멘트(WP-1175) — 해시 값마다 한 번만 그리로 스크롤한다.
  // 처리한 해시를 기억해, 코멘트를 달거나 채팅 드로워·첨부 미리보기를 열고 닫아도(useHistoryParam 이 해시를 그대로 둔 채 이동한다)
  // 되돌아가지 않게 한다. 해시가 사라지거나 다른 코멘트로 바뀌면 다시 처리한다.
  // 상세를 마운트 뒤 아직 다시 받지 않았으면(캐시가 오래됨) 기다린다 — 옛 목록에는 그 사이 달린 코멘트가 없어 「찾을 수 없음」으로
  // 잘못 끝난다. isFetching 대신 한 번만 바뀌는 값을 읽는다(읽은 값이 바뀔 때마다 react-query 가 화면 전체를 다시 그린다).
  const location = useLocation();
  const [handledHash, setHandledHash] = useState<string | null>(null);
  if (!location.hash && handledHash !== null) setHandledHash(null);
  const linkHashId = handledHash === location.hash ? null : commentIdFromHash(location.hash);
  const linkedCommentId =
    linkHashId != null && (issueQuery.isFetchedAfterMount || !issueQuery.isStale) ? linkHashId : null;
  const onLinkedCommentHandled = useCallback(() => setHandledHash(location.hash), [location.hash]);
  // 모바일 하단 편집 바(WP-196) — 제목·본문은 동시에 편집 중일 수 있다(모바일 제목은 blur 저장이 없어 본문을 탭해도 편집 유지).
  // 그래서 편집기별 슬롯을 따로 두고, 마지막에 편집을 시작한 쪽 컨트롤을 보여주되 그쪽이 끝나면 남은 편집기로 넘어간다.
  // 한 슬롯만 쓰면 먼저 끝난 쪽의 cleanup(null)이 다른 편집기의 저장·취소 경로까지 지워버린다.
  const [titleControls, setTitleControls] = useState<EditBarControls | null>(null);
  const [bodyControls, setBodyControls] = useState<EditBarControls | null>(null);
  // 마지막 편집 진입 — onEditStart 에서만 갱신(컨트롤 재전송은 disabled 변화로도 일어나므로 기준으로 쓰지 않는다).
  const [lastEditor, setLastEditor] = useState<'title' | 'body'>('title');
  const editControls =
    lastEditor === 'title' ? (titleControls ?? bodyControls) : (bodyControls ?? titleControls);
  // 모바일 「＋ 속성」 시트 open 상태 — 칩 줄의 「＋ 속성」 버튼이 열고, 아래 MobileSheetShell(issue-more-props-sheet)이 이 값으로 열림/닫힘을 제어한다.
  const [moreOpen, setMoreOpen] = useState(false);
  // 「템플릿으로 저장」 창 열림(WP-2356) — 아래 이슈 키 변경 블록이 닫으므로 그보다 먼저 선언한다.
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  // 시트 안 링크(의존성·상위 배지)로 다른 이슈로 이동하면 같은 라우트라 페이지 인스턴스가 재사용된다 — 이슈가 바뀌면 시트를 닫는다(렌더 중 상태 조정).
  const [prevIssueKey, setPrevIssueKey] = useState(`${key}/${issueNumber}`);
  if (prevIssueKey !== `${key}/${issueNumber}`) {
    setPrevIssueKey(`${key}/${issueNumber}`);
    setMoreOpen(false);
    // 「템플릿으로 저장」 창도 함께 닫는다 — 안 닫으면 다른 이슈의 제목·본문으로 열려 있던 창이 새 이슈 값으로 바뀐다(WP-2356).
    setSaveTemplateOpen(false);
    // 다른 이슈의 「방금 쓴 글」이 새 이슈 배너의 답 후보로 넘어가지 않게 비운다(WP-1989).
    setLastPosted(null);
  }
  const watcherCount = watchers.data?.length ?? 0;
  const mobileWatchLabel = isWatching ? `구독 중 · ${watcherCount}명` : '구독하기';
  // 삭제 확인 다이얼로그 open 상태 — shadcn AlertDialog 제어형.
  const [deletePending, setDeletePending] = useState(false);
  // 채팅 드로워 open 상태 — URL ?chat=1 (시스템 뒤로가기가 드로워부터 닫도록, H2). 헤더 채팅 버튼으로 연다.
  // 없거나 볼 수 없는 이슈(404·403)인지 — 다시 부르는 동안(TanStack 이 pending 으로 돌림)에도 마지막 실패 종류를 잇는다(WP-3048, lib/queryFailure).
  // 아래 「찾을 수 없음」 카드와 준비 판정이 함께 쓴다 — 남은 데이터가 있는 채 403 이 와도 서랍·ESC 가 카드 뒤에서 걸리지 않게.
  const issueGone = useFailureKindWithoutData(issueQuery, `${key}-${issueNumber}`, isNotFoundOrForbiddenError) === true;
  // 팀 이슈 상세를 그릴 준비가 됐는지 — 이슈를 받았고, 없거나 볼 수 없는 이슈가 아니며, 팀 프로젝트로 확정됐다(개인이면 패널로 리다이렉트).
  // 채팅 서랍 펴기(WP-1414)와 ESC 복귀(#885)가 같은 조건을 쓴다.
  const teamIssueReady = !!data && !issueGone && project.data != null && project.data.type !== 'PERSONAL';
  // 알림·링크로 서랍이 열린 채 들어오면 「이슈 → 채팅」 두 항목으로 펴서 닫기가 이슈 상세로 돌아오게 한다(WP-1414).
  // 준비된 뒤에만 편다 — 개인 프로젝트는 아래 리다이렉트(WP-1372)가 chat 을 넘겨받아야 하고,
  // 로딩·없는 이슈 화면엔 서랍이 없어 항목만 늘어난다.
  const { open: chatOpen, openChat, closeChat } = useIssueChatDrawerParam({
    unmarkedEntry: 'expand',
    unmarkedEntryReady: teamIssueReady,
  });
  // 첨부 삭제 권한 UI 토글용 — 첨부자 또는 OWNER. 백엔드 가드가 최종 검증.
  const members = useProjectMembers(key);
  const isOwner = isProjectOwner(members.data, user?.id);
  // 워크플로우 「다른 노드로 옮기기」 노출 — 서버 isManager(프로젝트 OWNER·ADMIN)와 같은 프로젝트 관리 판정을 쓴다. 최종 검증은 서버.
  const canManageWorkflow = useCanManageProjectOf(key, project.data);

  // WP-54: AI 채팅 화면 컨텍스트 — 이 이슈를 "보고 있는 대상"으로 등록(데이터 로딩 전엔 미등록).
  // Rules of Hooks: 아래 조기 반환 이전에 호출한다. 개인 프로젝트 리다이렉트 경로에선 곧 언마운트되어 해제된다.
  const screenContext = useMemo(
    () => (data ? buildIssueDetailContext({ projectKey: key, issue: data.summary }) : null),
    [data, key],
  );
  useRegisterAiScreenContext(screenContext);

  // WP-1234 지금 보는 대상 — 🔗·⬆︎·⇧⌘,·⌘. 가 이 이슈의 링크·키를 쓴다. 로딩 전·개인 프로젝트는 여기서 등록하지 않는다 — 개인 작업은 usePersonalTask 가 등록한다(곧 패널로 옮겨 감).
  const issueTitle = data?.summary.title;
  const shareTarget = useMemo<ShareTarget | null>(
    () =>
      issueTitle != null && project.data != null && project.data.type !== 'PERSONAL'
        ? { kind: 'issue', url: appUrl(issuePath(key, issueNumber)), title: issueTitle, key: `${key}-${issueNumber}` }
        : null,
    [issueTitle, project.data, key, issueNumber],
  );
  useRegisterShareTarget(shareTarget);

  // #885 이전 화면으로 돌아가기 — 헤더 ← 버튼과 ESC 가 같은 복귀 동작을 쓴다.
  // 로딩·오류·개인 프로젝트 리다이렉트 중에는 헤더가 없으므로 ESC 도 걸지 않는다.
  // AI 패널이 열려 있으면 ESC 는 패널을 닫는 데 쓰이므로(AIChip) 그동안은 양보한다.
  const returnToOrigin = useReturnToIssueOrigin(key);
  const { mode: aiMode } = useAssistant();
  const canReturn = teamIssueReady && aiMode === 'closed';
  useReturnOnEscape(returnToOrigin, canReturn);

  // 프로젝트 타입이 확정되기 전에는 렌더 보류 — 팀 화면 반짝임 방지.
  if (project.isLoading) return <p className="w-full p-6 text-muted-foreground">로딩 중…</p>;
  if (project.error)
    return (
      <ResourceErrorState
        icon={FileQuestion}
        title="프로젝트를 불러올 수 없습니다"
        titleAs="h1"
        description="요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다."
        actionLabel="프로젝트 목록으로"
        onAction={() => navigate('/projects')}
      />
    );
  // 개인 프로젝트의 이슈 풀페이지 진입(알림/북마크)은 프로젝트 화면의 우측 패널로 리다이렉트한다.
  // 팀 프로젝트는 기존 풀페이지 유지.
  // 채팅 딥링크(`?chat=1` — 이슈챗 알림·「내 AI 작업」 채팅 링크)는 이어 붙여 개인 작업 상세가 채팅 칸으로 이동하게 한다(WP-1372).
  // 다른 쿼리는 지금처럼 버린다.
  if (project.data?.type === 'PERSONAL') {
    const params = new URLSearchParams({ task: String(issueNumber) });
    if (hasIssueChatParam(location.search)) params.set(ISSUE_CHAT_PARAM, ISSUE_CHAT_OPEN);
    return <Navigate to={projectIssuesPath(key, params.toString())} replace />; // 이슈 목록 고정 주소(WP-2085)
  }

  // 원격 삭제(resource.changed deleted) 후 재조회가 404 면 TanStack Query 가 마지막 data 를 남기므로,
  // data 유무보다 먼저 404 를 확인해 stale 이슈(편집 컨트롤 포함) 대신 not-found 상태를 보여준다.
  // 주소의 번호가 1 이상의 정수가 아니면(/issues/abc) 조회 자체를 하지 않으므로 같은 not-found 로 보인다(WP-925).
  // 403(접근 권한 없음)도 같은 카드다 — 카드 설명이 「삭제되었거나 접근 권한이 없습니다」이고 다시 시도해도 같다(WP-3048).
  if (issueGone || !(Number.isInteger(issueNumber) && issueNumber > 0))
    return (
      <ResourceErrorState
        icon={FileQuestion}
        title="이슈를 찾을 수 없습니다"
        description="이슈가 삭제되었거나 접근 권한이 없습니다."
        actionLabel="프로젝트로 돌아가기"
        onAction={() => navigate(projectTabPath(key, 'issues'), { state: ISSUES_TAB_STATE })}
      />
    );
  // 그 밖의 데이터 없는 실패(5xx·네트워크)는 이슈가 없다는 뜻이 아니다 — 불러오기 실패 안내와 다시 시도(WP-3048).
  // 로딩 판정보다 먼저 본다 — 다시 시도로 pending 이 되어도 안내를 그대로 두어 「로딩 중…」으로 바뀌며 초점을 잃지 않게(failedWithoutData, WP-881).
  if (failedWithoutData(issueQuery) || (!isLoading && !data))
    return (
      <LoadErrorState
        title="이슈를 불러오지 못했습니다"
        titleAs="h1"
        testId="issue-detail-load-error"
        queries={[issueQuery]}
        error={error}
      />
    );
  if (isLoading || !data) return <p className="w-full p-6 text-muted-foreground">로딩 중…</p>;

  const { summary, body, comments, history } = data;
  // SUBTASK 여부 — 부모 슬롯(SUBTASK 만) / 자식 섹션(비SUBTASK 만) 분기에 사용 (Phase 4a).
  const isSubtask = summary.type?.name === 'SUBTASK';
  // EPIC 여부 — 부모 슬롯 숨김(EPIC 은 부모를 가질 수 없음) 분기에 사용 (EPIC 계층 확장).
  const isEpic = summary.type?.name === 'EPIC';
  // 이니셔티브(WP-2511) — 상위를 두지 않고, 하위 이슈 대신 담긴 에픽 영역을 보인다.
  const isInitiative = summary.type?.name === 'INITIATIVE';
  // WP-2097 — 「상위 연결 변경」 확인 창용 지금 상위 요약. 부모가 보이면 상위 정보를 넘기고,
  // 부모가 가려졌으면(다른 프로젝트 부모를 읽을 수 없음) 키·제목 없이 { hidden: true } 만 넘겨 「권한 없음」 안내 창을 띄운다(WP-2131).
  // 보이는 부모의 제목·유형이 응답에서 비어도 창은 띄운다(WP-2131) — 제목은 '(제목 없음)', 유형이 없으면 parentTypeName 이 undefined 이고
  // 창은 배지를 그리지 않는다(빈 문자열 센티널은 쓰지 않는다). 이렇게 확인 없이 상위가 풀리지 않게 한다. 부모가 없을 때만 parentLink 없이 그려 기존 저장 경로로 간다(서버 미리보기 API 없이 상세 데이터만 쓴다).
  const parentSummary = summary.parent;
  // 할아버지 에픽 — 서버가 에픽일 때만 싣고(WP-1692) 가려지면 번호 0·제목 없음이므로 없음으로 친다.
  const grandparentEpic =
    parentSummary?.epic && parentSummary.epic.number > 0 && parentSummary.epic.title
      ? {
          key: `${parentSummary.epic.projectKey ?? parentSummary.projectKey ?? key}-${parentSummary.epic.number}`,
          title: parentSummary.epic.title,
          status: parentSummary.epic.status,
        }
      : null;
  const parentLink: ParentLink | undefined = parentSummary?.hidden
    ? { hidden: true }
    : parentSummary
      ? {
          parentKey: `${parentSummary.projectKey ?? key}-${parentSummary.number}`,
          parentTypeName: parentSummary.type?.name,
          parentTitle: parentSummary.title || '(제목 없음)',
          grandparent: grandparentEpic,
          issueStatus: summary.status,
        }
      : undefined;

  // 서버 플래그 기반 UI 권한 분기 — 클라이언트에서 재파생하지 않는다.
  // 미지정(구 응답 호환)은 false 로 안전하게 처리 — 실제 API 는 항상 명시적으로 내려준다.
  const canEditContent = data.viewerCanEditContent ?? false;
  const canEditWorkflow = data.viewerCanEditWorkflow ?? false;
  const canDelete = data.viewerCanDelete ?? false;
  // 댓글 작성 권한(WP-1495) — 구버전 서버(필드 없음)는 이전처럼 작성 가능. 없으면 입력 대신 안내를 그린다.
  const canComment = data.viewerCanComment ?? true;
  // 보고자 바꾸기(WP-944) — 서버 플래그가 참일 때만 레일·모바일 시트의 보고자 필드가 고르기 트리거가 된다.
  const reporterEdit = data.viewerCanChangeReporter
    ? { projectKey: key, issueNumber: issueNumber, currentUserId: user?.id, isOpenProject: project.data?.type === 'OPEN' }
    : undefined;
  // 워크플로 필드가 권한으로 막혔을 때 안내(WP-503) — 제목 아래 속성 줄 끝엔 짧은 표시(누르면 문구), 모바일 「속성」 시트 맨 위엔 문구 한 줄.
  // 보기 전용 멤버(WP-3066)면 잠김 문구·힌트 글자·댓글 안내를 보기 전용 문구로 바꾼다(접수함 VIEWER 는 기존 그대로).
  const viewerOnly = isViewerOnly(project.data);
  const baseLockedNotice = workflowLockedNotice(canEditWorkflow, canEditContent);
  const lockedNotice = baseLockedNotice && viewerOnly ? viewerLockCopy.notice : baseLockedNotice;
  const lockedLabel = viewerOnly ? viewerLockCopy.hint : undefined;
  const commentLockedMessage = viewerOnly ? viewerLockCopy.comment : undefined;

  // 삭제 — cascade soft-delete. childCount > 0 이면 AlertDialog 경고 문구에 자식 수 포함.
  // 성공 시 프로젝트 이슈 목록(이슈 탭)으로 이동 — 기본 탭이 개요라도(WP-1478) 목록으로 돌아가게 이슈 탭 표시를 싣는다. 권한(첨부자/OWNER) 검증은 백엔드가 수행.
  const onDelete = () => setDeletePending(true);
  const onDeleteConfirm = () => {
    remove.mutate(undefined, {
      onSuccess: () => navigate(projectTabPath(key, 'issues'), { state: ISSUES_TAB_STATE }),
    });
  };

  // 인라인 편집 patch — 단일 필드 변경마다 호출되며 onSuccess invalidate 로 detail 재조회.
  // silent: true 면 성공 토스트를 억제 — AI 분류 적용(handleClassify)처럼 여러 필드 변경을
  // 하나의 통합 토스트로 묶는 호출부에서 사용 (#578).
  // 성공 여부를 돌려준다 — 제목·본문 편집기가 실패 시 입력을 버리지 않고 편집을 다시 열 때 쓴다(#611).
  // 편집 기준 version 올리기(내 저장)·풀기(409)는 useVersionedPatch 가 맡는다(#611). 버전 충돌(409) 안내는 useVersionedPatch 가 맡아 편집기 배너로 띄우고(토스트는 quietConflict 로 끈다), 그 밖의 실패 토스트는 useUpdateIssue 가 띄운다.
  const patch = async (changes: UpdateIssueRequest, options?: { silent?: boolean }): Promise<boolean> => {
    const ok = await versioned.patch(changes);
    if (ok && !options?.silent) toast.success('이슈 필드가 업데이트되었습니다');
    return ok;
  };

  // 편집 중 그사이 다른 사람이 저장했는가 — 편집기에 최신 값과 함께 넘긴다(없으면 null).
  const staleOf = (field: 'title' | 'body', current: string) =>
    versioned.changedWhileEditing(field, current, data?.summary.version) ? { latest: current } : null;

  // 편집 화면 AI 분류 핸들러 — 현재 제목·본문으로 제안 요청 후 즉시 반영.
  // 우선순위·유형·라벨 3개 mutation 이 각자 토스트를 띄우면 한 번의 클릭에 토스트가
  // 중복 스택되므로(#578), 각 mutation 은 silent 로 호출하고 모두 끝난 뒤 통합 토스트 1개만 노출한다.
  const handleClassify = () => {
    classify.mutate(
      { title: summary.title, body: body ?? '' },
      {
        onSuccess: async (result) => {
          const tasks: Promise<unknown>[] = [];
          // 우선순위 패치 적용.
          tasks.push(patch({ priority: result.priority }, { silent: true }));
          // 유형 제안 — 이름→ID 매핑 후 별도 엔드포인트로 적용.
          // 왜: IssueTypeSelectPopover 에서 유형 변경 시 updateType.mutate({ typeId }) 패턴과 동일.
          // classifySkippedType — 유형을 건너뛴 사실(WP-2097), 통합 토스트에 이유를 더할 때 쓴다.
          let classifySkippedType = false;
          if (result.type && allIssueTypes.data) {
            const suggestedType = allIssueTypes.data.find((t) => t.name === result.type);
            if (suggestedType) {
              // WP-2097 — 제안 유형이 상위를 풀면(서버 releasesParent 와 같은 lib 판정) 유형 PATCH 를 아예 보내지 않는다:
              // 확인 창 없이 상위 해제가 일어나는 것을 막고, 스킵 사실을 통합 토스트에 이유로 알린다.
              const releasesParentLink =
                summary.type != null &&
                summary.parent != null &&
                releasesParentType(summary.type.name, suggestedType.name);
              if (releasesParentLink) {
                classifySkippedType = true;
              } else {
                tasks.push(updateType.mutateAsync({ typeId: suggestedType.id }));
              }
            }
          }
          // 라벨 제안 — 이름→ID 매핑 후 제안 라벨만 add 한다(WP-2642). 현재 라벨을 합쳐 교체하지 않아 그사이 붙은 라벨을 지우지 않는다.
          if (result.labels.length > 0 && allLabels.data) {
            const suggestedIds = result.labels
              .map((name) => allLabels.data!.find((l) => l.name === name)?.id)
              .filter((id): id is number => id !== undefined);
            // 프로젝트에 없는 이름만 제안됐으면 빈 증분이라 요청도 성공 토스트도 만들지 않는다.
            if (suggestedIds.length > 0) {
              tasks.push(updateLabels.mutateAsync({ add: Array.from(new Set(suggestedIds)), remove: [] }));
            }
          }
          // 각 mutation 의 실패는 훅 자체 onError 가 이미 에러 토스트로 알리므로
          // 여기서는 완료 대기만 하고(allSettled) 성공 토스트 1개만 통합 노출한다 — 하나도 적용되지 않았으면 띄우지 않는다(WP-503).
          // 유형 스킵 안내 문구 — 통합 토스트에 덧붙일 때와 통합 토스트가 없을 때 같은 말을 쓴다(WP-2097 리뷰 후속 ③).
          const typeSkippedNote = '상위 연결 때문에 유형은 적용하지 않음';
          // 이유 서브텍스트는 제안이 받아와졌으면 항상 채운다 — 통합 토스트가 없어도 제안 근거는 보인다.
          setClassifyReason(result.reason);
          const message = aiClassifyApplyToast(await Promise.allSettled(tasks));
          // 유형만 스킵하고 적용된 제안이 없어 통합 토스트 문구가 비면, 건너뛴 사실도 무음으로 사라진다(WP-2097 리뷰 후속 ③).
          // 그때도 이유를 알린다 — 사용자가 「제안이 한 건도 안 먹혔다」로만 읽지 않게.
          if (message === null) {
            if (classifySkippedType) toast.success(typeSkippedNote);
            return;
          }
          // 유형을 스킵했을 때만 이유를 덧붙인다 — 기존 통합 토스트 문구는 그대로 둔다(WP-2097).
          toast.success(classifySkippedType ? `${message} — ${typeSkippedNote}` : message);
        },
        // 서버 문구를 우선한다 — AI 연동 꺼짐(409 AI_DISABLED, WP-1640)·비서 없음(422)의 이유가 보이게.
        onError: (e) => toast.error(extractApiError(e, 'AI 제안을 받지 못했습니다')),
      },
    );
  };

  // 채팅 드로워 토글 — actions(우측 고정) 슬롯. meta/icon 슬롯은 제목 길이에 따라
  // 위치가 흔들려 글로벌 AI 런처(fixed top-center)와 겹쳤던 회귀(#558) 이력이 있다.
  const chatButton = (
    <IssueChatButton
      projectKey={key}
      issueNumber={issueNumber}
      open={chatOpen}
      onOpen={openChat}
      variant={isMobile ? 'icon' : 'default'}
    />
  );
  // 템플릿으로 저장(WP-2356) — 프로젝트 구성원만(서버 플래그 viewerIsMember, 클라 재파생 금지). 유형이 있어야 템플릿 유형을 정한다.
  const canSaveAsTemplate = project.data?.viewerIsMember === true && summary.type != null;
  // 구독·삭제 — 데스크톱은 채팅 옆 버튼, 모바일은 ⋯ 메뉴 항목.
  const secondaryActions = (
    <>
      <Button
        variant="outline"
        size="sm"
        // 요청 중엔 disabled 대신 aria-disabled + 누름 무시 — disabled 로 꺼지면 키보드 초점이 body 로 사라진다(WP-847).
        onClick={() => { if (!toggleWatch.isPending) toggleWatch.mutate(!isWatching) }}
        aria-pressed={isWatching}
        aria-label={isMobile ? mobileWatchLabel : isWatching ? '구독 중' : '구독'}
        data-testid="watch-toggle"
        aria-disabled={toggleWatch.isPending || undefined}
        aria-busy={toggleWatch.isPending || undefined}
        className={cn(toggleWatch.isPending && ['cursor-progress', BUSY_OUTLINE_CLASS])}
      >
        {isWatching ? <Eye className="h-4 w-4 mr-1" /> : <EyeOff className="h-4 w-4 mr-1" />}
        {isMobile ? (
          mobileWatchLabel
        ) : (
          <>
            {isWatching ? '구독 중' : '구독'}
            <span className="ml-1 text-xs text-muted-foreground">
              {watchers.data?.length ?? 0}
            </span>
          </>
        )}
      </Button>
      {/* 모바일 ⋯ 패널의 「템플릿으로 저장」(WP-2356) — 데스크톱은 ⋯ DropdownMenu 항목이라 중복을 피한다. */}
      {isMobile && canSaveAsTemplate && (
        <Button variant="outline" size="sm" onClick={() => setSaveTemplateOpen(true)} data-testid="issue-save-as-template">
          <BookmarkPlus className="h-4 w-4 mr-1" />
          템플릿으로 저장
        </Button>
      )}
      {canDelete && (
        <Button
          variant="outline"
          size="sm"
          onClick={onDelete}
          aria-label="이슈 삭제"
          data-testid="issue-delete"
          disabled={remove.isPending}
          // 모바일 ⋯ 메뉴에선 파괴적 항목을 빨간 글자로(메뉴가 text-destructive 색을 유지한다, U3-R6).
          className={isMobile ? 'text-destructive' : undefined}
        >
          <Trash2 className="h-4 w-4 mr-1" />
          삭제
        </Button>
      )}
    </>
  );

  // 속성 레일 — 데스크톱 aside(variant=rail)와 모바일 ＋ 속성 시트(variant=sheet)가 같은 컴포넌트를 공유한다.
  const renderRail = (variant: 'rail' | 'sheet', sheetBasics?: ReactNode) => (
            <IssuePropertyRail
              projectKey={key}
              issueNumber={issueNumber}
              isSubtask={isSubtask}
              isEpic={isEpic}
              isInitiative={isInitiative}
              epicColor={summary.epicColor}
              epicFallbackColor={summary.type?.colorToken}
              parent={summary.parent}
              status={summary.status}
              statusId={summary.statusId}
              statusName={summary.statusName}
              priority={summary.priority}
              dueDate={summary.dueDate}
              startDate={summary.startDate}
              milestoneId={summary.milestoneId}
              assignees={summary.assignees}
              reporter={data.reporter}
              scheduleSource={data.scheduleSource}
              reporterEdit={reporterEdit}
              createdAt={summary.createdAt}
              closedAt={summary.closedAt}
              labels={summary.labels}
              components={summary.components ?? []}
              fixVersions={summary.fixVersions ?? []}
              affectsVersions={summary.affectsVersions ?? []}
              blockedBy={summary.blockedBy}
              blocks={summary.blocks}
              relations={data.relations ?? []}
              externalLinks={data.externalLinks ?? []}
              customFields={summary.customFields}
              updatePending={update.isPending}
              onPatch={patch}
              canEditWorkflow={canEditWorkflow}
              onAiClassify={handleClassify}
              isAiClassifying={classify.isPending}
              aiClassifyReason={classifyReason}
              variant={variant}
              // 「시간」 절(WP-2306) — 상세 응답의 예상·쓴·남은 값과 기록 권한.
              issueDetail={data}
              sheetBasics={sheetBasics}
              // AI 작업 단계 카드(WP-1989) — 시작은 담당 지정이 한다(WP-2120).
              workflow={
                project.data
                  ? { issueId: summary.id, projectId: project.data.id, isManager: canManageWorkflow }
                  : undefined
              }
            />
  );

  // 모바일 시트 기본 카드 맨 위(WP-2829) — 유형·보고자.
  const sheetBasics = (
    <>
      {/* 유형은 레일에 없고 모바일 제목 아래 유형 줄도 칩 줄로 대체됐으므로 시트 기본 카드 맨 위에서 편집한다(WP-2829). */}
      {summary.type && (
        <div className="flex items-center justify-between gap-2" data-testid="issue-more-props-type">
          <span className="text-xs font-medium text-muted-foreground">유형</span>
          <IssueTypeSelectPopover
            projectKey={key}
            issueNumber={issueNumber}
            current={summary.type}
            disabled={!canEditWorkflow}
            parentLink={parentLink}
            childCount={summary.childCount}
          />
        </div>
      )}
      {/* 보고자(WP-272) — 시트는 상태·담당 그룹을 숨기므로 유형 바로 아래 같은 라벨↔값 행으로 둔다. */}
      <IssueReporterField reporter={data.reporter} scheduleSource={data.scheduleSource} createdAt={summary.createdAt} layout="sheet" edit={reporterEdit} />
    </>
  );

  return (
    // 사람 카드의 「일 맡기기」가 이 프로젝트로 새 이슈 창을 연다(WP-1767) — 코멘트·담당자·보고자·이슈 챗 카드가 함께 쓴다.
    <PersonCardAssignHost projectKey={key}>
    <Page>
      <IssueBreadcrumbHeader
        projectKey={key}
        projectName={project.data?.name ?? ''}
        parent={summary.parent}
        number={summary.number}
        type={summary.type}
        onBack={returnToOrigin}
        // 모바일: 채팅은 ⋯ 밖 아이콘(M5), ⋯ 에는 구독·삭제만. 데스크톱은 actions 한 줄 그대로.
        mobilePrimaryAction={chatButton}
        // WP-1234 모바일 ⬆︎ — 채팅 앞. 링크 항목은 ⋯ 가 아니라 이 시트에 모은다.
        mobileShare={shareTarget && <ShareSheetButton target={shareTarget} />}
        mobileActions={secondaryActions}
        actions={
          <>
            {/* WP-1234 데스크톱 🔗(바로 복사) + ⋯(키 복사·브라우저에서 열기) — 다른 액션 앞. */}
            {shareTarget && (
              <>
                <CopyLinkButton target={shareTarget} />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label="이슈 메뉴" data-testid="issue-link-menu">
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <LinkMenuItems target={shareTarget} />
                    {canSaveAsTemplate && (
                      <DropdownMenuItem
                        data-testid="menu-save-as-template"
                        // 메뉴가 닫히며 초점을 돌려주는 동안 창이 열리면 초점이 충돌한다 — 다음 틱에 연다(LinkMenuItems 와 같은 이유).
                        onSelect={() => setTimeout(() => setSaveTemplateOpen(true), 0)}
                      >
                        <BookmarkPlus />
                        템플릿으로 저장
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
            {chatButton}
            {secondaryActions}
          </>
        }
      />
      {/* #354: @container 로 "행이 들어갈 실제 너비"를 기준 삼아 3분할↔세로스택을 전환한다(아래 @min-[1032px]).
          뷰포트 기준 lg 는 AI 사이드패널이 main 을 좁혀도 3분할을 유지해, 좁아진 영역에서 본문이 붕괴되고
          채팅·레일이 AI 패널 뒤로 밀려 가려졌다(오버레이 증상). */}
      {/* padded=false — @container 쿼리 기준이 이 스크롤 div 여야 하므로 스크롤·여백은 화면이 소유한다.
          데스크톱 여백은 헤더와 같은 pageGutterClass 축(← 버튼과 제목 시작선 일치), 모바일 p-4 는 그대로. */}
      <Page.Body padded={false}>
        <div className="@container min-w-0 flex-1 overflow-y-auto">
          {/* 3구역 flex: [메인 본문][채팅 패널][속성 레일] — 컨테이너 폭 1032px(본문360+채팅320+레일280+gap/padding) 이상에서 가로 배치 (#343 Task 4, #354). */}
          <div className={cn('w-full flex flex-col', isMobile ? 'gap-4 p-4' : cn('gap-6 py-4', pageGutterClass), '@min-[1032px]:flex-row')}>
            {/* 메인 본문 — #355: 가로 배치(@1032px↑)에서만 채팅/레일 고정폭에 밀려 360px 이하로 압축되지 않도록 min-w 적용.
                세로 스택(컨테이너 좁음)에서는 본문이 어차피 full-width 라 min-w 가 narrow 컨테이너에서 오버플로우를 유발하므로 미적용 (#354). */}
            {/* 메인 컬럼 — 섹션(설명·하위 태스크·코멘트)을 Separator 바로 명확히 구분. space-y-6 으로 바 주변 여백 확보. */}
            <div className="flex-1 space-y-6 @min-[1032px]:min-w-[360px]">
              {/* 제목 + 유형/차단 배지 — 헤더는 브레드크럼만 담당하므로 본문 상단으로 이동(Jira 패턴). */}
              <div className="space-y-2" data-testid="issue-title-heading">
                <InlineEditableTitle
                  heading={(content, { editing }) => (
                    <IssueTitleHeading ref={titleRef} title={summary.title} editing={editing}>
                      {content}
                    </IssueTitleHeading>
                  )}
                  title={summary.title}
                  onSave={(t) => patch({ title: t, version: versioned.baseVersion('title') })}
                  conflict={versioned.conflict('title')}
                  changedWhileEditing={staleOf('title', summary.title)}
                  onTakeLatest={() => versioned.takeLatest('title')}
                  onOverwrite={() => versioned.overwrite('title')}
                  onEditEnd={() => versioned.endEdit('title')}
                  onEditStart={() => {
                    versioned.beginEdit('title', summary.title);
                    setLastEditor('title');
                  }}
                  disabled={!canEditContent || update.isPending}
                  commitOnBlur={!isMobile}
                  wrap
                  onEditingChange={isMobile ? setTitleControls : undefined}
                />
                {isMobile ? (
                  <IssueMobilePropertyChips
                    projectKey={key}
                    issue={summary}
                    canEditWorkflow={canEditWorkflow}
                    updatePending={update.isPending}
                    onPatch={(c) => void patch(c)}
                    onOpenMore={() => setMoreOpen(true)}
                    time={{ detail: data, canLog: data.viewerCanLogTime ?? false }}
                    trailing={lockedNotice && <WorkflowLockedHint message={lockedNotice} variant="chip" />}
                  />
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    {summary.type && (
                      <IssueTypeSelectPopover
                        projectKey={key}
                        issueNumber={issueNumber}
                        current={summary.type}
                        disabled={!canEditWorkflow}
                        parentLink={parentLink}
                        childCount={summary.childCount}
                      />
                    )}
                    {/* Phase 4b — blockedBy 중 미완료 존재 시 차단됨 배지 노출. */}
                    {summary.blocked && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-destructive/15 text-destructive text-xs"
                        data-testid="issue-blocked-badge"
                      >
                        ⛔ 차단됨
                      </span>
                    )}
                    {lockedNotice && <WorkflowLockedHint message={lockedNotice} variant="inline" label={lockedLabel} />}
                  </div>
                )}
              </div>
              {/* 워크플로우 사람 차례 배너(WP-1989) — 내 차례일 때만 보인다. */}
              {user && (
                <IssueWorkflowBanner
                  issueId={summary.id}
                  projectKey={key}
                  meId={user.id}
                  issueNumber={issueNumber}
                  posted={lastPosted}
                  onPostedBodyUsed={() => setLastPosted(null)}
                  onLeave={focusTitle}
                />
              )}
              {/* 사용 한도 대기 배너(WP-2402) — 담당 AI 한도로 기다리는 동안만. 멈춤이 아니라 조치 배너와 상태가 배타다. */}
              <IssueWorkflowLimitWaitBanner issueId={summary.id} />
              {/* 워크플로우 조치 필요 배너(WP-2362) — 실행이 멈췄을 때만. 사람 차례 배너와 상태가 배타라 겹치지 않는다. 권한·닫힘 규칙은 AI 작업 단계 카드와 같다. */}
              {/* key=이슈 id(WP-2442) — 라우트에 key 가 없어 캐시된 다른 이슈로 옮겨도 이 배너가 다시 마운트되지 않는다. 그러면 조치 창 유지 상태(보낸 창)가 새 이슈로 넘어가므로 이슈마다 새로 시작한다. */}
              <IssueWorkflowSuspendedBanner
                key={summary.id}
                issueId={summary.id}
                projectKey={key}
                canEdit={canEditWorkflow}
                isManager={canManageWorkflow}
                closed={isClosedStatus(summary.status)}
              />
              {/* AI 진행(WP-1079) — 제목 아래·AI 현황 요약 위. 진행 중 작업이 없으면 스스로 숨고, 비서 가용성과 무관(작업은 구성원이 보고했다).
                  답변 필요 배지가 이슈 채팅을 연다(옛 질문 카드 대체). 모바일은 좁은 폭에 맞춰 작업자마다 여러 줄로 쌓는다. */}
              <AgentWorkCard
                list={summary.agentWork}
                onOpenChat={openChat}
                stacked={isMobile}
                projectKey={key}
                issueNumber={issueNumber}
                canCancel={data.viewerCanCancelAgentWork}
                meId={user?.id}
              />
              {/* AI 즉각 컨텍스트 카드 — 비서 있을 때만 렌더(#517). 자체 아우라 박스라 바 없이 분리. */}
              {aiAvailable && (
                <IssueInstantContextCard
                  aiContext={data.aiContext}
                  onGenerate={() => genSummary.mutate()}
                  isGenerating={genSummary.isPending}
                />
              )}
              {/* 본문 섹션 — 본문 + 첨부. 섹션 레이블 "본문" = 디자인 시스템 heading-group(H4) 토큰. */}
              <section aria-label="본문" className="space-y-2">
                <h2 className="text-base leading-6 font-medium">본문</h2>
                {/* 긴 본문은 첫 페인트 뒤에 마운트(WP-2803) — 짧은 본문은 바로 InlineEditableBody. */}
                <DeferredBody
                  body={body}
                  onSave={(b) => patch({ body: b, version: versioned.baseVersion('body') })}
                  conflict={versioned.conflict('body')}
                  changedWhileEditing={staleOf('body', body ?? '')}
                  onTakeLatest={() => versioned.takeLatest('body')}
                  onOverwrite={() => versioned.overwrite('body')}
                  onRestoreMine={(latest) => versioned.reopenConflict('body', latest)}
                  onEditEnd={() => versioned.endEdit('body')}
                  currentVersion={data?.summary.version}
                  draftBaseVersion={() => versioned.baseVersion('body')}
                  onEditStart={() => {
                    versioned.beginEdit('body', body ?? '');
                    setLastEditor('body');
                  }}
                  disabled={!canEditContent || update.isPending}
                  projectKey={key}
                  issueNumber={issueNumber}
                  hideActions={isMobile}
                  mobile={isMobile}
                  onEditingChange={isMobile ? setBodyControls : undefined}
                />
                {externalEditDialog}
                {/* 본문 설명 바로 아래 — 첨부 가로 칩 스트립 (#343 Task 2). */}
                <IssueAttachmentStrip
                  projectKey={key}
                  number={issueNumber}
                  attachmentCount={summary.attachmentCount}
                  currentUserId={user?.id ?? null}
                  isOwner={isOwner}
                  canEditContent={canEditContent}
                />
              </section>

              {/* 설명 ↔ 다음 섹션 구분 바 */}
              <Separator />

              {/* 하위 태스크 — 비SUBTASK 만(#343 Phase 4a). 뒤에 구분 바를 함께 묶어 subtask 일 때 dangling 바 방지. */}
              {isInitiative && (
                <>
                  <InitiativeEpicsSection
                    projectKey={key}
                    issueNumber={issueNumber}
                    // 에픽 담기·빼기는 에픽의 상위를 바꾸는 일이라 상위 칸과 같은 워크플로 편집 권한(WP-481)을 따른다(서버는 멤버 여부).
                    disabled={!canEditWorkflow}
                  />
                  <Separator />
                </>
              )}
              {!isInitiative && !isSubtask && (
                <>
                  <IssueChildrenSection
                    projectKey={key}
                    parentNumber={issueNumber}
                    parentTypeName={summary.type?.name ?? ''}
                    parentStatus={summary.status}
                    childCount={summary.childCount}
                    childDoneCount={summary.childDoneCount}
                    // 하위 만들기는 부모 지정이라 워크플로 편집 권한(멤버·ADMIN, 보기 전용·OPEN 비멤버 제외)을 따른다(WP-477·3200).
                    canAddChild={canEditWorkflow}
                  />
                  <Separator />
                </>
              )}

              {/* 코멘트 / 활동 */}
              <IssueBodyTabs
                projectKey={key}
                issueNumber={issueNumber}
                issueId={summary.id}
                comments={comments}
                history={history}
                scheduleSource={data.scheduleSource}
                createdAt={summary.createdAt}
                canReact={canComment}
                hideComposer={isMobile}
                commentLocked={!canComment}
                commentLockedMessage={commentLockedMessage}
                scrollToCommentId={postedCommentId}
                onScrolledToComment={() => setPostedCommentId(null)}
                linkedCommentId={linkedCommentId}
                onLinkedCommentHandled={onLinkedCommentHandled}
                onBodyPosted={notePosted}
              />
            </div>
            {/* 채팅은 헤더 버튼 → 드로워(IssueChatDrawer)로 분리(구 인라인 패널 제거). */}
            {/* 속성 레일 — data-testid 은 IssuePropertyRail 내부에 있음.
                #354: 뷰포트 lg → 컨테이너 1032px 기준.
                WP-1774: aside 에 랜드마크 이름(이슈 속성). */}
            {!isMobile && (
              <aside aria-label="이슈 속성" className="w-full shrink-0 @min-[1032px]:w-[280px]">
                {renderRail('rail')}
              </aside>
            )}
          </div>
        </div>
      </Page.Body>
      {/* 모바일 하단 줄(WP-196) — 스크롤 영역 아래 in-flow. MobileShell 이 --vvh 로 줄어 키보드 바로 위에 붙고(R1),
          bottom safe-area 는 셸 <main> 이 준다. 제목·본문 편집 중엔 코멘트 입력 대신 [취소·저장] 바. */}
      {isMobile && (
        <div className="shrink-0 border-t bg-background px-4 py-2" data-testid="mobile-bottom-bar">
          {editControls && <MobileEditBar controls={editControls} />}
          {/* 편집 바가 떠 있는 동안에도 작성창은 언마운트하지 않고 숨긴다 — 쓰던 코멘트 초안·이탈 경고 상태 보존. */}
          <div hidden={editControls != null}>
            {!canComment ? (
              <CommentLockedNotice message={commentLockedMessage} />
            ) : (
              <IssueCommentComposer
                projectKey={key}
                issueNumber={issueNumber}
                issueId={summary.id}
                // 정확히 4줄 — lh 단위는 에디터 자신의 줄 높이(터치 16px 글꼴 기준)라 4lh + py-2(1rem) + 테두리 2px = 4줄 + 여백.
                editorMaxHeightClass="max-h-[calc(4lh+1rem+2px)]"
                inlineSubmit
                onPosted={setPostedCommentId}
                onBodyPosted={notePosted}
              />
            )}
          </div>
        </div>
      )}
      {/* 모바일 「＋ 속성」 시트(WP-196) — 칩에 없는 유형·일정·분류·의존성·커스텀 필드. 데스크톱 레일과 같은 컴포넌트(variant=sheet). */}
      {isMobile && (
        <MobileSheetShell
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          title="속성"
          description="이슈의 나머지 속성을 편집합니다."
          testId="issue-more-props-sheet"
          className="min-h-[50dvh]"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
            {lockedNotice && <WorkflowLockedHint message={lockedNotice} variant="line" />}
            {renderRail('sheet', sheetBasics)}
          </div>
        </MobileSheetShell>
      )}
      {/* 이슈를 템플릿으로 저장(WP-2356) — 데스크톱·모바일 메뉴가 같은 창을 연다(한 번만 렌더). */}
      {canSaveAsTemplate && summary.type && (
        <SaveAsTemplateDialog
          open={saveTemplateOpen}
          onOpenChange={setSaveTemplateOpen}
          projectKey={key}
          issue={{
            title: summary.title,
            body: data.body,
            typeId: summary.type.id,
            typeName: summary.type.name,
            priority: summary.priority,
            labelIds: summary.labels.map((l) => l.id),
          }}
        />
      )}
      {/* 삭제 확인 AlertDialog — window.confirm() 대체. childCount > 0 시 자식 수 경고 포함. */}
      <AlertDialog open={deletePending} onOpenChange={setDeletePending}>
        <AlertDialogContent>
          <AlertDialogHeader>
            {/* 에픽은 「에픽 삭제」·「하위 이슈도 함께 삭제」로 알린다(WP-469). */}
            <AlertDialogTitle>{issueDeleteEntityName(summary.type?.name)} 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              {issueDeleteChildrenWarning(summary.type?.name, summary.childCount)
                ?? `이 ${issueDeleteEntityName(summary.type?.name)}${eulReul(issueDeleteEntityName(summary.type?.name))} 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onDeleteConfirm}>삭제</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 채팅 드로워 — 헤더 채팅 버튼으로 토글. */}
      <IssueChatDrawer
        projectKey={key}
        issueNumber={issueNumber}
        open={chatOpen}
        onClose={closeChat}
        onPosted={notePosted}
      />
    </Page>
    </PersonCardAssignHost>
  );
}
