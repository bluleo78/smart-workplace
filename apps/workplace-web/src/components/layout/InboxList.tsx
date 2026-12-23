// src/components/layout/InboxList.tsx
// 인박스 목록 — 데스크톱 Popover(InboxPanel)와 모바일 /notifications 화면이 공유한다(WP-126).
// 헤더(모두 읽음·읽은 알림 보관) + 푸시 유도 배너 + 무한스크롤 목록. 기존 testid 를 그대로 유지한다.
import { Archive, Bell, CheckCheck } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  createContext,
  type KeyboardEvent,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";

import { ApprovalQuickActions } from "@/components/approval-app/ApprovalQuickActions";
import {
  approvalLabel,
  isAgentNodeDiskType,
  isAiLimitWaitType,
  isApprovalType,
  isAssistantLoginExpiryType,
  isBoardDraftType,
  isBoardPostType,
  isCalendarType,
  isMailSendFailedType,
  isMailTodoDelayedType,
  isOAuthAppConnectedType,
  isPersonalAssistantRevokedType,
  isWikiShareType,
  isWorkflowTurnType,
  mailSendFailedLabel,
  notifIssueTarget,
  notifLabel,
  notifTarget,
} from "@/components/home/notifTarget";
import { EmptyState } from "@/components/layout/EmptyState";
import {
  focusInboxArea,
  focusInboxList,
  INBOX_SCROLL_FOCUS_RING_CLASS,
  INBOX_SCROLL_TESTID,
} from "@/components/layout/inboxFocus";
import { PushPromptBanner } from "@/components/layout/PushPromptBanner";
import { LoadErrorState } from "@/components/LoadErrorState";
import { narrowHeaderActionClass } from "@/components/mobile/headerClass";
import { MobileEmptyState } from "@/components/mobile/MobileEmptyState";
import { Button } from "@/components/ui/button";
import { LoadMoreFooter } from "@/components/ui/load-more-footer";
import { AgentActorBadge } from "@/components/users/AgentBadge";
import { useArchiveReadNotifications } from "@/hooks/queries/useArchiveReadNotifications";
import { useIssueIntentPrefetch } from "@/hooks/queries/useIssueIntentPrefetch";
import { useMarkAllNotificationsRead } from "@/hooks/queries/useMarkAllNotificationsRead";
import { useMarkNotificationRead } from "@/hooks/queries/useMarkNotificationRead";
import {
  flattenNotificationPages,
  useArchivedNotifications,
  useNotifications,
} from "@/hooks/queries/useNotifications";
import {
  useUnarchiveNotification,
  useUnarchivingIds,
} from "@/hooks/queries/useUnarchiveNotification";
import { useUnreadCount } from "@/hooks/queries/useUnreadCount";
import { useLatestLayout } from "@/hooks/useLatest";
import { useListFocusRescue } from "@/hooks/useListFocusRescue";
import { useMinuteNow } from "@/hooks/useMinuteNow";
import { useResetOnChange } from "@/hooks/useResetOnChange";
import { focusLost, isKeyboardClick } from "@/hooks/useRestoreFocusOnExit";
import { formatDateTimeMinute, formatRelativeTime } from "@/lib/formatters";
import {
  AI_LIMIT_WAIT_FALLBACK,
  notificationAction,
  PERSONAL_ASSISTANT_REVOKED_NO_ACTOR,
} from "@/lib/notifText";
import { showsLoadError } from "@/lib/queryFailure";
import { cn, objectParticle } from "@/lib/utils";
import type { NotificationResponse } from "@/types/notification";

/**
 * 인박스 행 버튼 — 행에 손이 닿는 시점(호버로 잠깐 머묾·포커스·누름)에 이슈 상세·워크플로우를 먼저 받는다(WP-2816).
 * 왜 따로 뺐나: 훅(useIssueIntentPrefetch)은 행마다 타이머를 가져야 해서 목록 map 안에서 부를 수 없다.
 * 열면 이슈 화면으로 가는 알림만 받는다(notifIssueTarget 이 null 이면 핸들러가 아무 일도 안 한다).
 */
function InboxItemButton({ n, ...props }: { n: NotificationResponse } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const intent = useIssueIntentPrefetch(notifIssueTarget(n));
  return <button type="button" {...props} {...intent} />;
}

/**
 * 인박스 행의 한 줄 말줄임 보조 줄(WP-2468) — 좁은 폭에서 truncate 로 잘린 제목·문구를 호버(title)로 전부 읽게 한다.
 * title 은 안쪽 span 에만 둬서 행 버튼의 접근 이름은 바뀌지 않는다.
 */
function InboxMetaLine({ text, testId }: { text: string; testId?: string }) {
  return (
    <span
      data-testid={testId}
      title={text}
      className="mt-0.5 block truncate text-xs text-muted-foreground"
    >
      {text}
    </span>
  );
}

/**
 * 이슈 줄 글자 「키-번호 제목」(WP-2468) — 화면과 title 툴팁이 같은 글자를 쓴다.
 * 타입은 non-null 이지만 서버는 이슈가 없는 알림(모르는 새 종류 등)에서 LEFT JOIN 결과로 null 을 보낼 수 있다.
 * 예전 JSX 는 null 을 빈칸으로 그렸으므로 템플릿 문자열에서도 「null」 글자가 나오지 않게 빈 글자로 바꾼다.
 */
function issueLineText(n: NotificationResponse): string {
  return `${n.projectKey ?? ""}-${n.issueNumber ?? ""} ${n.issueTitle ?? ""}`;
}

/**
 * 일정 줄 글자 「일정 제목 · 시작 시각」(WP-2468) — 리마인더·일정 초대 갈래가 같은 글자를 화면과 title 툴팁에 쓴다.
 * eventTitle 은 null 일 수 있다 — 템플릿에 그대로 넣으면 「null」이 찍히므로 빈 글자로(예전 JSX 화면과 같게).
 */
function eventLineText(n: NotificationResponse): string {
  return `${n.eventTitle ?? ""} · ${formatDateTimeMinute(n.eventStartsAt)}`;
}

/**
 * 노트 공유 알림 문구(WP-579) — 행위자 이름 뒤에 붙는 부분. 접근 승인은 행위자 없이 노트 기준 문구만 쓴다.
 * 공유받음 "{actor}님이 노트 「{title}」을(를) 공유했습니다", 접근 요청 "{actor}님이 「{title}」 접근을 요청했습니다",
 * 접근 승인 "「{title}」 접근이 승인됐습니다".
 * 조사(WP-2487) — 「」 안 제목의 받침에 맞춰 「을/를」을 고른다(고정 「을」은 「회의록 메모」처럼 받침 없는 제목에서 틀린다), 한글로 끝나지 않으면 「을(를)」. 제목이 없으면 「노트」.
 */
function wikiShareText(n: NotificationResponse): string {
  const title = n.wikiPageTitle ?? "노트";
  if (n.type === "WIKI_SHARED") return `님이 노트 「${title}」${objectParticle(title)} 공유했습니다`;
  if (n.type === "WIKI_SHARE_ACCESS_REQUESTED")
    return `님이 「${title}」 접근을 요청했습니다`;
  return `「${title}」 접근이 승인됐습니다`;
}

/**
 * 「읽은 알림 보관」 활성 판정(WP-1689) — 지금 받아 둔 목록(불러온 페이지들)에 읽은 알림이 하나라도 있는가.
 * 안 읽은 수와는 무관하다(모두 읽음과 반대 조건). 목록 밖 페이지까지 세지 않는 것은 의도 — 맨 앞 페이지가 모두 안 읽음이면
 * 그 뒤의 읽은 알림은 화면에 보이지 않으므로 치울 것이 눈에 띄지 않는다.
 */
function hasReadNotification(items: NotificationResponse[]): boolean {
  return items.some((n) => n.read);
}

/**
 * 알림 창이 열린 동안 1분마다 바뀌는 「지금」(WP-2886) — 상대 시각(「3분 전」)만 이 값을 구독한다.
 * 왜 컨텍스트인가: 행(InboxRow)은 memo 라 부모가 다시 그려져도 다시 그려지지 않는다. 시각을 행 props 로 넘기면
 * 1분마다 400행이 모두 다시 그려지므로, 작은 시각 칸만 컨텍스트로 다시 그린다.
 */
const InboxNowContext = createContext<Date | undefined>(undefined);

/** 행의 상대 시각 칸 — InboxNowContext 의 지금으로 계산해, 창을 열어 둔 채 시간이 흘러도 따라간다(WP-2886). */
function InboxRelativeTime({ createdAt }: { createdAt: string }) {
  const now = useContext(InboxNowContext);
  return <>{formatRelativeTime(createdAt, now)}</>;
}

/**
 * 인박스 한 행(li) — 행 본문 분기·되돌리기 단추를 모은 memo 컴포넌트(WP-2886).
 * 왜 따로 뺐나: 부모가 다시 그려질 때(다음 페이지 붙음·보기 전환 뒤 나머지 행 붙음) 이미 그린 400행을 전부 다시 만들지 않게 한다.
 * props 가 모두 값이거나 안정 콜백이라 해당 알림·보기·되돌리기 진행 상태가 바뀐 행만 다시 그려진다.
 * @param unarchiving 이 행을 되돌리는 요청이 진행 중인가(aria-disabled 표시)
 * @param onOpen 행 클릭 — 읽음 처리 + 이동(부모가 최신 보기·이동 함수를 쥔 안정 콜백)
 * @param onHandled 행에서 결재를 바로 처리함 — 이동 없이 읽음 처리만(안정 콜백)
 * @param onUnarchive 되돌리기 클릭(안정 콜백)
 */
const InboxRow = memo(function InboxRow({
  n,
  isArchive,
  unarchiving,
  onOpen,
  onHandled,
  onUnarchive,
}: {
  n: NotificationResponse;
  isArchive: boolean;
  unarchiving: boolean;
  onOpen: (n: NotificationResponse) => void;
  onHandled: (n: NotificationResponse) => void;
  onUnarchive: (e: React.MouseEvent<HTMLButtonElement>, id: number) => void;
}) {
  // 결재 차례 바로 처리(WP-3196) — 서버가 지금 내 차례일 때만 approvalTurnKind 를 싣는다. 보관함에는 두지 않는다.
  // 반려 의견을 쓰는 중이면 그사이 차례가 지나가도 쓰던 글이 사라지지 않게 단추 묶음을 그대로 둔다.
  const [writingKind, setWritingKind] = useState<NotificationResponse["approvalTurnKind"]>(null);
  const turnKind = writingKind ?? n.approvalTurnKind;
  const turnDocId = !isArchive && n.type === "APPROVAL_TURN" && turnKind ? n.approvalDocumentId : null;
  const rowRef = useRef<HTMLLIElement>(null);
  // 단추 묶음이 사라지기 전에 초점을 행 버튼으로 옮긴다 — 사용자가 이미 행 밖으로 옮겼으면 빼앗지 않는다.
  const focusRowButton = () => {
    const row = rowRef.current;
    const active = document.activeElement;
    if (row && (focusLost() || row.contains(active) || active?.contains(row)))
      row.querySelector("button")?.focus({ preventScroll: true });
  };
  // 처리했거나 이미 처리된 차례 — 쓰던 의견을 더 붙잡지 않는다(다시 읽은 알림에 차례가 없으면 단추 묶음이 빠진다).
  const leaveTurn = () => {
    setWritingKind(null);
    focusRowButton();
  };
  return (
    <li
      ref={rowRef}
      // data-inbox-row-id: 포커스 복구 훅(useListFocusRescue)의 행 표식 — 행이 빠지면 같은 자리 행으로 포커스를 옮긴다(WP-1845).
      // data-message-id 를 쓰지 않는다 — 메시지 링크 이동(useMessageLinkJump)이 문서 전체에서 그 표식을 찾아, 알림 창이 열려
      // 있으면 같은 id 의 알림 행이 실제 메시지 대신 강조된다.
      data-inbox-row-id={n.id}
      // WP-2886: content-visibility:auto — 화면 밖 행의 배치·그리기를 브라우저가 건너뛴다(400행 목록 전환 시 비용 절감).
      // contain-intrinsic-size 는 건너뛴 행이 차지할 대략 높이(auto 라 한 번 그린 뒤엔 실제 높이를 기억한다).
      // overflow-clip-margin 4px: content-visibility 의 그리기 가둠이 행 밖으로 나간 초점 윤곽을 자르지 않게(Chromium). WebKit 은 이 값을 무시해 단추 윤곽을 안쪽(outline-offset -2px)으로 그린다(ProjectListRow 와 같은 방식).
      className={cn("[content-visibility:auto] [contain-intrinsic-size:auto_60px] [overflow-clip-margin:4px]", isArchive && "flex items-stretch")}
    >
      <InboxItemButton
        n={n}
        data-testid="inbox-item"
        onClick={() => onOpen(n)}
        // WP-1844: relative — 안의 sr-only(absolute)가 스크롤 영역 밖 기준으로 잡혀 페이지 넘침을 만들지 않게 한다.
        className={cn(
          "relative flex w-full min-w-0 items-start gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50 focus-visible:outline-offset-[-2px]",
          // 바로 처리 단추가 붙는 행은 선을 단추 아래에만 긋는다 — 글과 단추 사이에 선이 있으면 어느 문서의 단추인지 헷갈린다.
          turnDocId == null && "row-divider",
          !n.read && "bg-accent/20",
        )}
      >
        {/* WP-1844: 안 읽음을 파란 점(색)으로만 알리면 스크린 리더가 구분하지 못한다 —
            행 이름 맨 앞에 보이지 않는 「읽지 않음, 」을 넣는다(읽은 행은 넣지 않는다). */}
        {!n.read && <span className="sr-only">읽지 않음, </span>}
        {/* WP-2585: 긴 무공백 앱 이름·URL·행위자 이름이 행 폭을 넘어 목록이 가로로 넘치고 상대 시각과 겹치던 것을, 모든 갈래의 첫 줄에 한 번에 break-words 로 줄바꿈한다(각 span.font-medium 에는 더하지 않는다). */}
        <span className="min-w-0 flex-1 break-words">
          {n.type === "REMINDER" ? (
            // 일정 리마인더 — 액터 없이 일정 제목 + 시작 시각 표시.
            <>
              <span className="font-medium">일정 알림</span>
              <InboxMetaLine text={eventLineText(n)} />
            </>
          ) : isPersonalAssistantRevokedType(n) ? (
            // 개인 비서 연결 해제(WP-1170) — 이슈 줄 없이 문구만. 행위자(관리자)가 있으면 이름 + 동작 문구,
            // 없으면(일회성 정리) 「시스템님이」로 읽히지 않게 행위자 없는 문구.
            n.actorName ? (
              <>
                <span className="font-medium">{n.actorName}</span>
                <AgentActorBadge
                  kind={n.actorKind}
                  className="ml-1 align-middle"
                />
                <span className="text-muted-foreground">
                  {notificationAction(n)}
                </span>
              </>
            ) : (
              <span className="font-medium">
                {PERSONAL_ASSISTANT_REVOKED_NO_ACTOR}
              </span>
            )
          ) : isAiLimitWaitType(n) ? (
            // AI 사용 한도(WP-2108) — 서버가 만든 완성 문장(message)을 행위자 이름 접두 없이 그대로. 대상이 비서·AI 계정이라 이슈 줄도 없다.
            <span className="font-medium">
              {n.message ?? AI_LIMIT_WAIT_FALLBACK}
            </span>
          ) : isAgentNodeDiskType(n) ? (
            // AI 실행 환경 디스크(WP-2361) — 행위자 없음·이슈 줄 없이 서버가 만든 완성 문장(message)만. 없으면 종류 라벨.
            <span className="font-medium">
              {n.message ?? notificationAction(n)}
            </span>
          ) : isAssistantLoginExpiryType(n) ? (
            // 개인 비서 로그인 만료 예정·만료(WP-2175) — 행위자 없음·이슈 줄 없이 서버가 만든 완성 문장(message)만.
            // 누르면 다시 로그인할 내 비서 설정으로 간다(notifTarget). message 가 없으면 종류 라벨로 폴백한다.
            <span className="font-medium">
              {n.message ?? notificationAction(n)}
            </span>
          ) : isOAuthAppConnectedType(n) ? (
            // 새 앱 연결(WP-1686) — 행위자·이슈 줄 없이 앱 이름(message)과 끊기 안내만. 내가 한 일이 아니면 바로 끊게 한다.
            <>
              <span className="font-medium">
                {n.message
                  ? `${notificationAction(n)} — ${n.message}`
                  : notificationAction(n)}
              </span>
              {/* 끊는 곳을 알려 주는 안내라 좁은 화면에서도 끝까지 보이게 한 줄 말줄임 대신 두 줄까지 감싼다(line-clamp 가 블록 상자를 만든다). */}
              <span className="mt-0.5 line-clamp-2 break-words text-xs text-muted-foreground">
                내가 연결하지 않았다면 설정 › API 토큰에서 끊어
                주세요
              </span>
            </>
          ) : isMailSendFailedType(n) ? (
            // 메일 보내기 실패(WP-1786) — 행위자·이슈 줄 없이 상태 문구(보내지 못함 / 보냈는지 확인하지 못함)와 메일 제목만.
            // 누르면 그 임시보관을 쓰기 창으로 연다(notifTarget).
            <>
              <span
                data-testid="inbox-mail-send-failed"
                className="font-medium"
              >
                {notificationAction(n)}
              </span>
              <InboxMetaLine text={mailSendFailedLabel(n)} />
            </>
          ) : isMailTodoDelayedType(n) ? (
            // 회신 대기 지연(WP-2394) — 행위자·이슈 줄 없이 「회신 대기 지연」과 기다리는 할 일 제목(message)만.
            // 누르면 할 일 화면의 「담은 할 일」 탭으로 간다(notifTarget).
            <>
              <span
                data-testid="inbox-mail-todo-delayed"
                className="font-medium"
              >
                {notificationAction(n)}
              </span>
              {n.message && (
                <InboxMetaLine text={n.message} />
              )}
            </>
          ) : isApprovalType(n) ? (
            // 결재 알림(WP-3196) — 행위자 없는 독립 문구 + 「[번호] 제목」 줄. 이슈 줄은 없다.
            <>
              <span className="font-medium">{notificationAction(n)}</span>
              <InboxMetaLine text={approvalLabel(n)} />
            </>
          ) : isBoardPostType(n) || isBoardDraftType(n) ? (
            // 게시판 새 글(WP-3158)·초안 확인 부탁(WP-3169) — 「○○님이 「게시판」에 …」 + 글(초안) 제목. 이슈 줄은 없다.
            <>
              <span className="font-medium">
                {n.actorName ?? "시스템"}
              </span>
              <AgentActorBadge
                kind={n.actorKind}
                className="ml-1 align-middle"
              />
              <span className="text-muted-foreground">
                {notificationAction(n)}
              </span>
              <InboxMetaLine text={notifLabel(n)} />
            </>
          ) : isWikiShareType(n) ? (
            // 노트 공유 알림(WP-579) — 문구에 노트 제목이 들어간다. 공유받음은 보낸 사람의 메시지를 한 줄 더 보인다.
            <>
              {n.type === "WIKI_SHARE_ACCESS_APPROVED" ? (
                <span className="font-medium">
                  {wikiShareText(n)}
                </span>
              ) : (
                <>
                  <span className="font-medium">
                    {n.actorName ?? "시스템"}
                  </span>
                  <AgentActorBadge
                    kind={n.actorKind}
                    className="ml-1 align-middle"
                  />
                  <span className="text-muted-foreground">
                    {wikiShareText(n)}
                  </span>
                </>
              )}
              {n.type === "WIKI_SHARED" && n.message && (
                <InboxMetaLine text={n.message} testId="inbox-wiki-message" />
              )}
            </>
          ) : isCalendarType(n) ? (
            // 일정 초대/RSVP 변경 — 액터 + 동작 문구 + 일정 제목·시작 시각 표시(#489, #585).
            <>
              <span className="font-medium">
                {n.actorName ?? "시스템"}
              </span>
              <AgentActorBadge
                kind={n.actorKind}
                className="ml-1 align-middle"
              />
              <span className="text-muted-foreground">
                {notificationAction(n)}
              </span>
              <InboxMetaLine text={eventLineText(n)} />
            </>
          ) : isWorkflowTurnType(n) || n.type === "WORKFLOW_UNRESPONSIVE" ? (
            // 워크플로우 차례 시작(WP-2267)·타이머(WP-1987)·반응 없음 멈춤(WP-2249) — 행위자 없는 시스템 알림. 「시스템님이」로 읽히지 않게 문구만 + 이슈 줄.
            <>
              <span className="font-medium">
                {notificationAction(n)}
              </span>
              <InboxMetaLine text={issueLineText(n)} />
            </>
          ) : (
            <>
              <span className="font-medium">
                {n.actorName ?? "시스템"}
              </span>
              <AgentActorBadge
                kind={n.actorKind}
                className="ml-1 align-middle"
              />
              <span className="text-muted-foreground">
                {notificationAction(n)}
              </span>
              <InboxMetaLine text={issueLineText(n)} />
            </>
          )}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          <InboxRelativeTime createdAt={n.createdAt} />
        </span>
        {!n.read && (
          // WP-1844: 장식용 점 — 의미는 위 sr-only 문구가 전달하므로 보조기기에서 숨긴다.
          <span
            aria-hidden="true"
            data-testid="inbox-unread-dot"
            className="mt-1 h-2 w-2 shrink-0 rounded-full bg-primary"
          />
        )}
      </InboxItemButton>
      {isArchive && (
        // 보관함 줄 단추 — 줄 버튼 안에 넣을 수 없어 형제로 둔다(버튼 안 버튼 금지). 이동 없이 그 id 만 되돌린다.
        <button
          type="button"
          data-testid="inbox-unarchive"
          onClick={(e) => onUnarchive(e, n.id)}
          // 처리 중인 그 줄만 막는다 — 전체를 막으면 한 줄 되돌리는 동안 다른 줄 클릭이 소리 없이 무시된다.
          // native disabled 대신 aria-disabled 로 잠근다 — 실패해 줄이 남으면 포커스가 이 버튼에 그대로 있게(WP-1845).
          aria-disabled={unarchiving || undefined}
          className="shrink-0 row-divider px-3 text-xs text-primary hover:bg-accent/50 focus-visible:outline-offset-[-2px] aria-disabled:opacity-50"
        >
          되돌리기
        </button>
      )}
      {/* 행 버튼의 형제(버튼 안 버튼 금지)로 제목 아래 줄에 두고, 바탕색을 행과 맞춰 한 덩어리로 보이게 한다. */}
      {turnDocId != null && turnKind && (
        <div className={cn("row-divider px-3 pb-2", !n.read && "bg-accent/20")} data-testid="inbox-approval-actions">
          <ApprovalQuickActions
            documentId={turnDocId}
            title={n.approvalTitle}
            kind={turnKind}
            compact
            onDone={() => {
              leaveTurn();
              onHandled(n);
            }}
            onStale={leaveTurn}
            onOpenChange={(open) => {
              setWritingKind(open ? turnKind : null);
              if (!open && !n.approvalTurnKind) focusRowButton();
            }}
          />
        </div>
      )}
    </li>
  );
});

/** 알림 창 보기 — 받은 알림(inbox) 또는 보관함(archive)(WP-1690). */
export type InboxView = "inbox" | "archive";

/**
 * 보기를 바꾼 직후 먼저 그리는 행 수(WP-2886) — 400행을 한 번에 마운트하면 탭 클릭 뒤 긴 작업이 300ms 를 넘는다(라이브 실측,
 * CPU 2배 감속: 알림 400건 기준 352ms). 앞 8행만 먼저 그려 먼저 응답하고, 나머지는 전환 렌더로 붙인다(160ms).
 * 8 은 팝오버 스크롤 영역(max-h-96)에 보이는 약 6행을 채우는 값이다 — 창을 열 때도 이 값이 첫 커밋 행 수라
 * 마운트 비용을 줄여 열고 닫는 클릭 INP 를 낮춘다(WP-3221, 30행일 때 CPU 4배에서 Poor).
 */
const INBOX_INITIAL_ROWS = 8;

/** 보기 탭이 가리키는 패널(목록 영역)의 id — 탭의 aria-controls 와 패널의 id 가 같은 값을 쓴다(WP-1843). */
// 이 파일 안(탭·목록)에서만 쓴다 — 컴포넌트 파일에서 컴포넌트가 아닌 것을 내보내면 Fast Refresh 가 전체 새로고침이 된다.
const INBOX_VIEW_PANEL_ID = "inbox-view-panel";

/** 알림 행 표식 — 포커스 복구 훅의 행 선택자. 채팅 메시지 표식(data-message-id)과 겹치지 않게 따로 둔다(WP-1845). */
const INBOX_ROW_SELECTOR = "[data-inbox-row-id]";

/**
 * 알림 창 머리의 「모두 읽음」·「읽은 알림 보관」 공통 모양 — text-xs 글자 높이(약 16px)만으로는 누르기 좁아,
 * 보이지 않는 ::after 로 히트 영역을 위아래 8px·좌우 6px 넓혀 32px 높이로 만든다(WP-2855, PushPromptBanner ACTION_CLASS 와 같은 패턴).
 * absolute 라 머리 높이는 그대로이고, 좌우 6px 씩이라 두 단추 사이 gap-3(12px) 안에서 맞닿기만 하고 겹치지 않는다.
 * 처리 중 표시(aria-disabled)는 모바일 머리(ArchiveReadButton)와 다르다 — 이쪽은 이미 흐린 글자라 opacity-50 만 쓴다(WP-2784).
 */
const PANEL_HEADER_ACTION_CLASS =
  "relative text-xs text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 after:absolute after:-inset-x-1.5 after:-inset-y-2 after:content-['']";

/** 보기 탭 단추의 id — 패널의 aria-labelledby 가 가리킨다(WP-1843). */
function inboxViewTabId(v: InboxView): string {
  return `inbox-view-tab-${v}`;
}

/** 보기 탭 목록(순서 = 방향키 이동 순서). 렌더마다 새로 만들 필요가 없어 모듈에 둔다. */
const VIEW_TABS: { id: InboxView; label: string }[] = [
  { id: "inbox", label: "알림" },
  { id: "archive", label: "보관함" },
];

/**
 * 「알림 | 보관함」 전환 탭(WP-1690) — 데스크톱 제목 줄과 모바일 /notifications 가 함께 쓴다.
 * 선택 탭은 굵게·밑줄로 구분하고 aria-selected 로 알린다.
 * WP-1843: APG Tabs 패턴 — roving tabindex(선택 탭만 Tab 정지점), ←/→(감김)·Home·End 로 초점 이동과 동시에 선택(자동 활성화).
 */
export function InboxViewTabs({
  view,
  onChange,
}: {
  view: InboxView;
  onChange: (v: InboxView) => void;
}) {
  // 탭 단추 ref — 방향키로 정해진 탭에 초점을 옮기는 데 쓴다.
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 보관함 빈 상태 CTA(「받은 알림 보기」)로 받은 알림에 돌아오면 눌린 버튼이 사라져 포커스가 body 로 떨어진다(WP-1848).
  // 탭을 그리는 이 컴포넌트가 직접 처리한다 — 보기가 보관함에서 받은 알림으로 바뀐 뒤 포커스가 body 에 있으면(= 포커스를 가졌던
  // 요소가 사라졌으면) 이 탭(받은 탭 = 첫 탭)으로 옮긴다. 탭을 직접 눌러 바꾼 경우엔 포커스가 이미 탭에 있어 건드리지 않는다.
  // 탭이 InboxList 안(팝오버)이든 밖(모바일 헤더)이든 호출부가 할 일이 없고, id 로 찾지 않고 이 컴포넌트의 ref 만 쓰므로 두 모양이 함께 떠도 각자 자기 탭만 옮긴다.
  const prevView = useRef(view);
  useEffect(() => {
    const cameBackFromArchive = prevView.current === "archive" && view === "inbox";
    prevView.current = view;
    if (!cameBackFromArchive) return;
    const active = document.activeElement;
    if (!active || active === document.body) tabRefs.current[0]?.focus();
  }, [view]);
  /** 방향키·Home·End 처리. 수식키(Shift 포함)가 눌렸거나 대상 키가 아니면 건드리지 않는다. */
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    const n = VIEW_TABS.length;
    // 기준은 초점이 있는 탭 — 보조기기·스크립트가 선택되지 않은 탭에 초점을 두었어도 그 자리에서 움직인다.
    // 초점 탭을 못 찾으면(tablist 자체 등) 선택 탭을 기준으로 한다.
    const focused = tabRefs.current.findIndex((el) => el === e.target);
    const current =
      focused >= 0 ? focused : VIEW_TABS.findIndex((t) => t.id === view);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? n - 1
          : (current + (e.key === "ArrowRight" ? 1 : n - 1)) % n; // ←/→ 는 끝에서 감긴다
    e.preventDefault();
    tabRefs.current[next]?.focus();
    // 같은 탭이면 전환 알림을 보내지 않는다.
    if (VIEW_TABS[next].id !== view) onChange(VIEW_TABS[next].id);
  };

  return (
    <div
      role="tablist"
      aria-label="알림 보기"
      className="flex items-center gap-3"
      onKeyDown={handleKeyDown}
    >
      {VIEW_TABS.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            tabRefs.current[i] = el;
          }}
          // id: 패널의 aria-labelledby 용(WP-1843). 포커스 이동(WP-1848)은 id 가 아니라 ref 를 쓴다.
          id={inboxViewTabId(t.id)}
          type="button"
          role="tab"
          aria-selected={view === t.id}
          aria-controls={INBOX_VIEW_PANEL_ID}
          tabIndex={view === t.id ? 0 : -1}
          data-testid={`inbox-tab-${t.id}`}
          onClick={() => onChange(t.id)}
          className={cn(
            "shrink-0 whitespace-nowrap border-b-2 pb-0.5 text-sm",
            view === t.id
              ? "border-foreground font-semibold text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * 인박스 목록 본체.
 * @param enabled 조회 활성 여부(Popover 는 열렸을 때만 조회)
 * @param onNavigate 행 클릭 후 이동 직전에 호출(Popover 닫기 등). 닫을 것이 없는 화면(모바일 /notifications)은 생략
 * @param scrollClassName 스크롤 영역 클래스(모바일 페이지는 'min-h-0 flex-1 overflow-y-auto')
 * @param hideHeader 자체 제목 행('알림' + 모두 읽음 + 읽은 알림 보관) 숨김 — 모바일 /notifications 는 화면 헤더가 제목을 갖고
 *   '모두 읽음'·'읽은 알림 보관' 은 헤더 액션 자리(MarkAllReadButton·ArchiveReadButton)로 옮겨 별도 한 줄을 쓰지 않는다(U1-7).
 * @param screenEmpty 빈 상태를 전체 화면 규격으로(모바일 /notifications, U3-R11)
 * @param initialRows 창을 열거나 보기를 바꾼 직후 첫 커밋에 그릴 행 수 — 기본은 팝오버에 맞춘 INBOX_INITIAL_ROWS(8).
 *   화면을 다 채우는 모바일 /notifications 는 더 크게 넘겨 첫 프레임 아래가 비지 않게 한다(WP-3221)
 * @param view 보기(알림|보관함) — 항상 바깥이 들고 내려준다(WP-1690)
 * @param onViewChange 보기 전환 알림
 */
export function InboxList({
  enabled,
  onNavigate,
  scrollClassName = "max-h-96 overflow-y-auto",
  hideHeader = false,
  screenEmpty = false,
  initialRows = INBOX_INITIAL_ROWS,
  view,
  onViewChange,
}: {
  enabled: boolean;
  onNavigate?: () => void;
  scrollClassName?: string;
  hideHeader?: boolean;
  /** 빈 상태를 전체 화면 규격(MobileEmptyState)으로 — 모바일 /notifications 전용. 데스크톱 Popover 는 기존 작은 빈 상태. */
  screenEmpty?: boolean;
  /** 첫 커밋 행 수 — 기본은 팝오버에 맞춘 INBOX_INITIAL_ROWS(8). 모바일 /notifications 는 더 크게. */
  initialRows?: number;
  view: InboxView;
  onViewChange: (v: InboxView) => void;
}) {
  const isArchive = view === "archive";
  // 빈 상태 문구 — 보기에 따라 한 번만 정한다(전체 화면·팝오버 두 모양이 함께 쓴다).
  const emptyTitle = isArchive ? "보관한 알림이 없습니다" : "새 알림이 없습니다";
  const emptyDesc = isArchive
    ? "보관한 알림이 여기에 표시됩니다."
    : "이슈 배정, 코멘트, 상태 변경 알림이 여기에 표시됩니다.";
  const navigate = useNavigate();
  // 닫고 이동하는 순서를 한 곳에 — 팝오버면 먼저 닫고(onNavigate) 대상으로 간다. 행 클릭·빈 상태 CTA 가 함께 쓴다.
  const goTo = (path: string) => {
    onNavigate?.();
    navigate(path);
  };
  // 빈 상태 CTA — 막다른 길을 없애려고 보기별 다음 행동을 하나 둔다(WP-1848).
  // 보관함: 받은 알림으로 돌아가기 / 받은 탭: 알림이 안 오는 이유를 찾을 수 있는 알림 설정으로 이동.
  const emptyActionLabel = isArchive ? "받은 알림 보기" : "알림 설정";
  const onEmptyAction = () => {
    if (isArchive) {
      onViewChange("inbox");
    } else {
      goTo("/settings/notifications");
    }
  };
  const { data: unread = 0 } = useUnreadCount();
  // 두 목록 모두 훅은 늘 부르되 보고 있는 쪽만 조회한다(enabled).
  const inboxQuery = useNotifications(enabled && !isArchive);
  const archiveQuery = useArchivedNotifications(enabled && isArchive);
  const query = isArchive ? archiveQuery : inboxQuery;
  const { data, isLoading } = query;
  // 보기별 실패 문구 — 보관함에서 실패하면 받은 알림이 아니라 보관한 알림을 못 불러온 것이다(WP-1847).
  const loadErrorTitle = isArchive
    ? "보관한 알림을 불러오지 못했습니다"
    : "알림을 불러오지 못했습니다";
  // 페이지가 바뀔 때만 새 배열 — 포커스 복구 훅의 효과가 렌더마다 돌지 않게 한다(WP-1845).
  const items = useMemo(
    () => flattenNotificationPages(data?.pages),
    [data?.pages],
  );
  // WP-2886: 보기가 바뀌면 앞 INBOX_INITIAL_ROWS 행만 먼저 그리고, 나머지는 다음 커밋 뒤 전환(startTransition)으로 한 번에 붙인다.
  // 전환 렌더는 양보 가능해 그 사이 입력(탭 클릭 등)이 끼어들 수 있다(라이브 400행·CPU 2배 감속: 복귀 클릭 352ms → 48ms).
  const [limit, setLimit] = useResetOnChange(view, initialRows);
  useEffect(() => {
    if (limit < items.length) startTransition(() => setLimit(Infinity));
  }, [limit, items.length, setLimit]);
  // 그릴 행 — 포커스 복구·모두 읽음 판정 등은 DOM 행·전체 items 를 기준으로 하므로 items 는 그대로 둔다.
  const visibleItems = items.slice(0, limit);
  const unarchive = useUnarchiveNotification();
  // 요청이 진행 중인 줄 id 들 — 뮤테이션 캐시에서 모든 진행 중 호출을 읽는다(마지막 호출만 보면 앞 줄 잠금이 일찍 풀린다, WP-1845).
  // 성공한 줄은 훅이 끝나기 전에 캐시에서 빼므로 잠금이 풀릴 때 이미 목록에 없다(까닭은 useUnarchiveNotification 주석).
  const pendingIds = useUnarchivingIds();
  /**
   * 한 줄을 되돌린다. 여러 줄을 함께 누를 수 있어 호출마다 따로 끝나는 mutateAsync 를 쓴다.
   * 실패 안내는 훅의 onError 토스트가 맡으니 여기서는 거부를 삼키기만 한다.
   */
  const startUnarchive = (id: number) => {
    unarchive.mutateAsync(id).catch(() => {
      // 실패하면 행이 남아 복구가 돌지 않는다 — 그 id 만 잊어 나중에 다른 까닭으로 목록이 빌 때 링을 그리지 않게(WP-2878).
      unarchiveByKeyboard.current.delete(id);
    });
  };
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const archiveRead = useArchiveReadNotifications();

  // 스크롤 컨테이너 — 공용 LoadMoreFooter 의 sentinel 이 이 칸을 root 로 바닥 근처를 본다(WP-1848).
  // 객체 ref 가 아니라 state 인 이유: 마운트 뒤 값이 정해져야 footer 가 root 를 받아 observer 를 만든다(ReactorsPanel 과 같은 방식).
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

  // 직전 커밋의 보기 — 아래 복구 fallback 이 「보기가 방금 바뀌었는가」를 판단하는 데 쓴다. 복구 훅의 효과 뒤(선언 순서)에 갱신한다.
  const committedView = useRef(view);
  /**
   * 행이 모두 빠졌을 때(하나뿐인 행을 되돌림) 복구 훅이 포커스를 둘 곳 — 이 인스턴스의 목록 영역(tabpanel)(WP-1845).
   * 패널은 늘 tabIndex 가 있어(불러오는 중이면 0, 그 밖에는 -1 — WP-1843) -1 이어도 프로그램 포커스는 받으므로 훅이 그대로 focus() 하면 된다.
   * 보기가 방금 바뀐 커밋에서는 null — 보관함 빈 상태 CTA(「받은 알림 보기」)로 사라진 버튼의 포커스는 InboxViewTabs 가 받은 탭으로
   * 옮긴다(WP-1848). 여기서 패널로 먼저 옮기면, 탭이 InboxList 밖(모바일 머리)에 있어 그 효과가 나중에 돌 때 body 가 아니라서
   * 탭으로 가지 못한다. 보기 전환으로 생긴 포커스 잃음은 탭이, 같은 보기 안에서 행이 빠진 것은 이 훅이 맡는다.
   */
  // 받아들인 「되돌리기」 클릭의 알림 id → 키보드였는가(WP-2878, 리뷰 후속 #2832) — 복구 도착지(목록 영역)에 초점 링을 그릴지 정한다.
  // 클릭 순서대로 두고(다시 누르면 맨 뒤로), 이번에 빠진 행 가운데 마지막으로 누른 것이 키보드였을 때만 링을 단다 —
  // 여러 행을 잇달아 되돌려 그사이 목록이 바뀌어도 맞고, 키보드 뒤 마우스로 누른 행이 함께 빠지면 마우스를 따른다.
  // 앞 행이 빠져 행으로 복구된 뒤·실패한 뒤 다른 까닭(다시 받기·다른 탭)으로 목록이 빌 때는 그 id 가 이미 빠져 링을 그리지 않는다.
  // id 는 실패하면 빼고, 그 행이 목록에서 사라진 커밋이 끝나면(아래 효과) 빼며, 보기가 바뀌면 모두 잊는다.
  const unarchiveByKeyboard = useRef(new Map<number, boolean>());
  // 직전 커밋의 목록 — 아래 효과가 복구 훅의 효과 뒤(선언 순서)에 갱신하므로 복구 때는 행이 빠지기 전 목록이다.
  const committedItems = useRef(items);
  const rescueFallback = useCallback(() => {
    if (committedView.current !== view || !scrollEl) return null;
    // 키보드로 되돌린 행이 방금 빠졌으면 영역에 초점과 링 표지를 먼저 둔다(WP-2878). 훅의 focus() 는 이미 초점이라 아무 일 없다.
    // 마우스는 링 없이 훅이 그대로 초점만 옮긴다. Firefox·WebKit 은 프로그램 focus() 를 :focus-visible 로 치지 않을 수 있어 표지로 확실히 그린다.
    const kept = new Set(items.map((n) => n.id));
    const removed = new Set(committedItems.current.filter((n) => !kept.has(n.id)).map((n) => n.id));
    const lastClick = [...unarchiveByKeyboard.current].filter(([id]) => removed.has(id)).at(-1);
    if (lastClick?.[1]) focusInboxArea(scrollEl, { ring: true });
    return scrollEl;
  }, [view, scrollEl, items]);
  // 되돌리기로 행이 빠지면 포커스를 같은 자리 행(마지막이었으면 앞 행), 남은 행이 없으면 목록 영역으로 옮긴다(WP-1845).
  // 채팅·코멘트 목록과 같은 공용 훅(WP-832)을 쓴다. 목록 요소는 <ul> 이 아니라 스크롤 영역이다 — 마지막 행이 빠지면 <ul> 자체가
  // 빈 상태로 바뀌어 사라지므로, 거기 달면 훅이 목록을 잃어 fallback 까지 가지 못한다.
  const setRescueList = useListFocusRescue(items, rescueFallback, INBOX_ROW_SELECTOR);
  // 복구 훅의 효과가 이번 커밋의 보기 비교를 마친 뒤 갱신한다(같은 컴포넌트의 효과는 선언 순서대로 돈다).
  useEffect(() => {
    committedView.current = view;
    // 다른 보기의 목록에는 되돌린 알림이 다시 나타날 수 있다 — 그 보기에서 빠질 때 링을 그리지 않게 기록을 잊는다(WP-2878).
    unarchiveByKeyboard.current.clear();
  }, [view]);
  useEffect(() => {
    committedItems.current = items;
    // 목록에서 사라진 행의 키보드 기록을 지운다 — 복구 훅의 효과(위 선언) 뒤라 이번 복구는 그 기록을 읽었다.
    const kept = new Set(items.map((n) => n.id));
    for (const id of unarchiveByKeyboard.current.keys()) if (!kept.has(id)) unarchiveByKeyboard.current.delete(id);
  }, [items]);
  // 스크롤 영역 하나에 두 ref 를 단다 — footer root(state)와 복구 훅의 목록. 참조가 안정적이어야 렌더마다 null→요소로 다시 불리지 않는다.
  const scrollAreaRef = useCallback(
    (el: HTMLDivElement | null) => {
      setScrollEl(el);
      setRescueList(el);
    },
    [setRescueList],
  );

  // 행 콜백(WP-2886) — memo 행(InboxRow)에 넘기므로 참조가 안정적이어야 한다. 렌더마다 바뀌는 값(보기·이동 함수·뮤테이션·진행 중 id)은
  // 최신 ref 로 읽어 안정 콜백이 옛 값을 잡지 않게 한다(ref 는 layout effect 에서 맞춰져 다시 그린 직후 클릭도 최신 값을 본다).
  const latest = useLatestLayout({ isArchive, goTo, markRead, pendingIds, startUnarchive });
  // 상대 시각의 「지금」 — 창이 열려(조회 중) 있는 동안만 1분마다 갱신한다(WP-2886, InboxNowContext).
  const { now } = useMinuteNow(enabled ? "minute" : null);
  // 읽음 처리만 — 보관함이 아니고 안 읽은 행일 때.
  const onRowHandled = useCallback((n: NotificationResponse) => {
    const cur = latest.current;
    if (!cur.isArchive && !n.read) cur.markRead.mutate(n.id);
  }, [latest]);
  // 행 클릭: (보관함이 아니고) 안읽음이면 읽음 처리 → onNavigate(패널 닫기 등) → 대상으로 이동.
  // 딥링크 규칙은 notifTarget() 공용 유틸과 동일(캘린더 알림→캘린더, 식별정보 없으면 인박스 대용 폴백).
  const onRowClick = useCallback((n: NotificationResponse) => {
    onRowHandled(n);
    latest.current.goTo(notifTarget(n));
  }, [latest, onRowHandled]);
  // 보관함 줄 되돌리기 클릭 — 처리 중인 줄은 무시하고, 받아들인 클릭의 키보드 여부를 기억한 뒤 되돌린다.
  const onUnarchiveClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, id: number) => {
      e.stopPropagation();
      const cur = latest.current;
      // 처리 중인 그 줄은 클릭을 무시한다(aria-disabled). 행이 빠진 뒤 포커스는 목록의 포커스 복구 훅이 옮긴다.
      if (cur.pendingIds.includes(id)) return;
      // 받아들인 클릭이 키보드였는지 그 id 로 기억한다(WP-2878) — 그 행이 빠져 영역으로 초점이 갈 때 링 여부를 정한다.
      unarchiveByKeyboard.current.delete(id);
      unarchiveByKeyboard.current.set(id, isKeyboardClick(e));
      cur.startUnarchive(id);
    },
    [latest],
  );

  // 빈 상태 CTA 버튼 — 전체 화면(터치 규격)·팝오버(작은 윤곽선)가 크기·모양만 달리 같은 요소를 쓴다.
  // key={view}: 두 보기의 빈 상태가 같은 자리에 같은 버튼을 그려 React 가 DOM 버튼을 재사용하면, 눌린 버튼이 언마운트되지 않아
  // 포커스가 body 로 떨어지지 않고 이름만 「알림 설정」으로 바뀐 그 버튼에 남는다(WP-1848 라이브 검증 회귀).
  // 보기별 key 로 다시 마운트시켜 포커스를 잃게 하고, 그러면 InboxViewTabs 가 받은 탭으로 옮긴다.
  const emptyActionButton = (
    <Button
      key={view}
      size={screenEmpty ? "default" : "sm"}
      variant={screenEmpty ? "default" : "outline"}
      className={screenEmpty ? "h-11 px-5" : undefined}
      data-testid="inbox-empty-action"
      onClick={onEmptyAction}
    >
      {emptyActionLabel}
    </Button>
  );

  // 조회 실패 안내를 그릴지 — 일부 페이지를 이미 받아 행이 있으면 목록을 유지한다(WP-1848). 패널 Tab 정지점도 이것으로 가른다.
  const loadFailed = showsLoadError(query) && items.length === 0;

  return (
    <>
      {!hideHeader && (
        <div className="flex items-center border-b px-3 py-2 justify-between">
          {/* 제목 자리는 「알림 | 보관함」 전환(WP-1690) — 선택 탭이 제목 역할을 한다. */}
          <InboxViewTabs
            view={view}
            onChange={onViewChange}
          />
          {/* 오른쪽 묶음: 모두 읽음 · 읽은 알림 보관(WP-1689). 보관함에서는 대상이 없어 숨긴다. 줄마다 보관 단추는 두지 않는다. */}
          {!isArchive && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                data-testid="inbox-mark-all"
                // 알림 없거나 모두 읽음 상태면 비활성화, 처리 중이면 aria-disabled(lockedActionProps).
                {...lockedActionProps(markAll, items.length === 0 || unread === 0)}
                className={PANEL_HEADER_ACTION_CLASS}
              >
                모두 읽음
              </button>
              <button
                type="button"
                data-testid="inbox-archive-read"
                // 받은 목록에 읽은 알림이 하나도 없으면 비활성화(서버는 목록 밖의 읽은 알림까지 모두 보관한다), 처리 중이면 aria-disabled(lockedActionProps).
                {...lockedActionProps(archiveRead, !hasReadNotification(items))}
                className={PANEL_HEADER_ACTION_CLASS}
              >
                읽은 알림 보관
              </button>
            </div>
          )}
        </div>
      )}
      {/* 푸시 유도 배너는 받은 알림 보기에서만 */}
      <PushPromptBanner hidden={isArchive} onNavigate={onNavigate} />
      {/*
        WP-1843: 목록 영역은 선택 탭(inboxViewTabId)에 이어진 tabpanel 이다(APG Tabs).
        모바일은 탭이 화면 머리에 따로 있고 목록은 별도 컴포넌트라, 같은 파일의 고정 id 로 탭과 패널을 잇는다.
        Tab 정지점은 불러오는 중일 때만 패널이 된다(tabIndex 0, APG: 안에 초점 받을 것이 없을 때만).
        조회 실패(다시 시도)·빈 상태(CTA)·행 목록에는 안에 초점 받을 단추가 있어 -1 로 둔다 — 정지점이 하나 더 생기지 않게(WP-1843 리뷰 후속).
        속성을 아예 빼지 않고 -1 로 두는 까닭: 로딩 중 패널에 둔 초점이 행 도착 때 body 로 떨어지지 않게 프로그램 초점은 유지한다(WP-1843).
      */}
      <div
        role="tabpanel"
        id={INBOX_VIEW_PANEL_ID}
        aria-labelledby={inboxViewTabId(view)}
        // 불러오는 중일 때만 Tab 정지점(WP-1843) — 빈 목록·조회 실패는 안의 CTA·다시 시도 단추가 정지점이다.
        // -1 이어도 프로그램 포커스는 받으므로, 행이 모두 빠지거나 모두 읽음 뒤 포커스 복구의 도착지로 쓴다(WP-1845).
        tabIndex={isLoading && !loadFailed ? 0 : -1}
        // footer root + 포커스 복구 훅의 목록(WP-1845)
        ref={scrollAreaRef}
        data-testid={INBOX_SCROLL_TESTID}
        className={cn(scrollClassName, INBOX_SCROLL_FOCUS_RING_CLASS)}
      >
        {loadFailed ? (
          // 조회 실패 — 빈 상태로 보이면 「알림 설정」 문제로 오해하므로 공용 실패 안내(다시 시도)를 보인다(WP-1848).
          // 불러오는 중보다 먼저 본다 — 다시 부르는 동안에도 안내를 두어야 초점이 body 로 사라지지 않는다(lib/queryFailure).
          <LoadErrorState
            variant="inline"
            title={loadErrorTitle}
            queries={[query]}
            testId="inbox-error"
          />
        ) : isLoading ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            불러오는 중…
          </p>
        ) : items.length === 0 && screenEmpty ? (
          // 모바일 전체 화면: 메일 계정 없음과 같은 공용 빈 상태 규격(U3-R11).
          <MobileEmptyState
            data-testid="inbox-empty"
            className="h-full"
            icon={Bell}
            title={emptyTitle}
            description={emptyDesc}
            action={emptyActionButton}
          />
        ) : items.length === 0 ? (
          // 빈 상태: 아이콘 + 제목 + 설명 + CTA (디자인 시스템 §2.5 Empty State 4요소, WP-1848)
          // 아이콘·제목·본문은 디자인 시스템 06 §B 규격 상수 — 흐린 opacity-30 아이콘을 없애고 모바일 분기와 같은 색으로 맞춘다(WP-1939).
          <EmptyState
            testId="inbox-empty"
            className="gap-2 px-3 py-8"
            icon={Bell}
            title={emptyTitle}
            description={emptyDesc}
            action={<div className="mt-2">{emptyActionButton}</div>}
          />
        ) : (
          // 닫혀도 now 를 그대로 넘긴다 — 팝오버(InboxPanel)는 닫히면 본문을 언마운트해 낡을 틈이 퇴장 애니메이션뿐이고,
          // enabled 로 값을 바꾸면 열고 닫을 때마다 모든 행의 시각 칸이 다시 그려진다(WP-2886).
          <InboxNowContext.Provider value={now}>
            <ul>
              {visibleItems.map((n) => (
                <InboxRow
                  key={n.id}
                  n={n}
                  isArchive={isArchive}
                  unarchiving={pendingIds.includes(n.id)}
                  onOpen={onRowClick}
                  onHandled={onRowHandled}
                  onUnarchive={onUnarchiveClick}
                />
              ))}
            </ul>
            {/* 다음 페이지 — 공용 푸터가 바닥 근처에서 자동 로드·「불러오는 중…」·실패 시 다시 시도를 맡는다(WP-1848).
              실패하면 안내 없이 목록이 끝나 「끝」으로 오인되지 않고, 실패 중에는 자동 로드가 멈춘다. <ul> 밖에 둔다(div 라서). */}
            <LoadMoreFooter
              query={query}
              root={scrollEl}
              // 보기 전환 직후 앞 행만 그린 동안은 자동 로드를 끈다 — 짧아진 목록에서 푸터가 보여 필요 없는 다음 페이지를 부르지 않게(WP-2886).
              enabled={limit >= items.length}
              errorLabel="더 불러오지 못했습니다 — 다시 시도"
              data-testid="inbox-next-page"
            />
          </InboxNowContext.Provider>
        )}
      </div>
    </>
  );
}

/**
 * 모두 읽음·읽은 알림 보관(WP-2784 부터 공용)을 실행하고, 성공하면 포커스를 알림 목록 영역으로 옮긴다(WP-1845).
 * 성공 뒤 대상(안 읽음·읽은 알림)이 0 이 되어 버튼이 native disabled 가 되면 포커스가 BODY 로 떨어져 키보드·스크린리더 사용자가 위치를 잃기 때문이다.
 * 처리 중 호출은 훅의 mutate 가 버린다 — isPending 이 아직 반영되기 전인 같은 틱 연타까지(WP-1961). 그래서 연속 호출이 없어
 * 호출별 onSuccess 가 덮이지 않고, 실패 땐 포커스가 버튼에 그대로 남는다.
 * 옮기는 조건: 포커스가 갈 곳을 잃었거나(focusLost), 아직 누른 버튼에 있는데 그 버튼이 실제로 native disabled 가 됐을 때
 * (비활성 요소에서 포커스를 빼지 않는 브라우저·jsdom). 그 사이 대상이 새로 생겨 버튼이 여전히 눌리면 포커스를 버튼에 둔다 —
 * 멀쩡한 컨트롤에서 포커스를 빼앗지 않는다. aria-disabled 는 이 버튼에서 「처리 중」만 뜻하고 성공 뒤엔 풀리므로 판정에 넣지 않는다.
 * 처리 중 사용자가 다른 곳으로 옮겼으면 빼앗지 않는다.
 */
function mutateAndRefocus(
  mutation: { mutate: (v: undefined, o: { onSuccess: () => void }) => void },
  trigger: HTMLButtonElement,
  ring: boolean,
) {
  mutation.mutate(undefined, {
    // rAF 한 번 + 매크로태스크 한 번 뒤 — React 가 대상 0 으로 다시 그려 버튼이 비활성이 된 DOM 을 보고 판단한다.
    // rAF 만으로는 재조회 결과의 커밋보다 먼저 돌 수 있어(jsdom 에서 확인) 버튼이 아직 활성으로 보인다 — 그러면 비활성 여부를
    // 잘못 읽어 포커스를 옮기지 못한다. 그 뒤 태스크로 한 번 더 미뤄 커밋된 DOM 을 본다.
    onSuccess: () =>
      requestAnimationFrame(() =>
        setTimeout(() => {
          const disabledTrigger = document.activeElement === trigger && trigger.disabled;
          if (focusLost() || disabledTrigger) focusInboxList({ ring });
        }, 0),
      ),
  });
}

/**
 * 「모두 읽음」·「읽은 알림 보관」 버튼(각각 제목 행·모바일 머리)이 함께 쓰는 잠금·클릭 속성 — 규칙을 한 곳에 둔다(WP-1845, WP-2784).
 * 대상 없음(안 읽음 0·읽은 알림 없음)은 native disabled, 처리 중은 aria-disabled(native disabled 는 브라우저가 포커스를 빼서
 * 실패 뒤 포커스가 BODY 에 남는다 — useRestoreFocusOnExit 와 같은 규칙). 성공해 대상이 0 이 되면 mutateAndRefocus 가 목록 영역으로 잇는다.
 */
function lockedActionProps(
  mutation: Parameters<typeof mutateAndRefocus>[0] & { isPending: boolean },
  nothingToDo: boolean,
) {
  return {
    // 링 표시 여부는 클릭 직후(mutate 전)에 정한다 — 키보드로 누른 단추면 링을 단다, 마우스면 달지 않는다(WP-2876).
    onClick: (e: React.MouseEvent<HTMLButtonElement>) =>
      mutateAndRefocus(mutation, e.currentTarget, isKeyboardClick(e)),
    disabled: nothingToDo,
    "aria-disabled": mutation.isPending || undefined,
  };
}

/**
 * 모바일 알림 화면 헤더용 '모두 읽음' — InboxList 제목 행의 버튼과 같은 규칙(알림 없음·모두 읽음이면 비활성, 처리 중이면 aria-disabled)·testid.
 * 목록과 같은 쿼리 키를 쓰므로 추가 요청 없이 캐시를 공유한다.
 */
export function MarkAllReadButton() {
  const { data: unread = 0 } = useUnreadCount();
  const { data } = useNotifications(true);
  const items = flattenNotificationPages(data?.pages);
  const markAll = useMarkAllNotificationsRead();
  return (
    <button
      type="button"
      data-testid="inbox-mark-all"
      {...lockedActionProps(markAll, items.length === 0 || unread === 0)}
      title="모두 읽음"
      className={cn(
        narrowHeaderActionClass,
        "aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground aria-disabled:opacity-60",
      )}
    >
      {/* WP-1731: 360px 미만은 아이콘만 보이고 글자는 sr-only 로 남겨 접근 이름을 지킨다(aria-label 로 바꾸지 않음). */}
      <CheckCheck aria-hidden className="hidden h-5 w-5 max-[360px]:block" />
      <span className="max-[360px]:sr-only">모두 읽음</span>
    </button>
  );
}

/**
 * 모바일 알림 화면 헤더용 '읽은 알림 보관'(WP-1689) — InboxList 제목 행의 버튼과 같은 규칙(lockedActionProps — 읽은 알림 없음은 비활성, 처리 중은 aria-disabled, WP-2784)·testid.
 * 누르면 확인 없이 보관하고 「보관했습니다 · 되돌리기」 토스트(훅이 띄운다). 목록과 같은 쿼리 키로 캐시를 공유한다.
 */
export function ArchiveReadButton() {
  const { data } = useNotifications(true);
  const items = flattenNotificationPages(data?.pages);
  const archiveRead = useArchiveReadNotifications();
  return (
    <button
      type="button"
      data-testid="inbox-archive-read"
      {...lockedActionProps(archiveRead, !hasReadNotification(items))}
      title="읽은 알림 보관"
      // 처리 중 표시는 같은 머리의 MarkAllReadButton 과 같은 클래스 — 머리 단추는 기본 글자색이 진해 흐린 색·opacity-60 으로 바꾼다.
      // 데스크톱 제목 행 단추는 이미 흐린 글자라 opacity-50 만 쓴다(WP-2784 리뷰 후속 — 다르게 둔 까닭).
      className={cn(
        narrowHeaderActionClass,
        "aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground aria-disabled:opacity-60",
      )}
    >
      {/* WP-1731: 위 '모두 읽음' 과 같은 규칙 — 좁은 폭에서만 아이콘. */}
      <Archive aria-hidden className="hidden h-5 w-5 max-[360px]:block" />
      <span className="max-[360px]:sr-only">읽은 알림 보관</span>
    </button>
  );
}
