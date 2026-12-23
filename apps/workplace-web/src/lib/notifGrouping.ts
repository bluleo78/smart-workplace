// 홈 알림 위젯 "캐치업" 로직 — 최근 알림을 객체별로 묶고 '내 차례/업데이트'로 분류한다.
// 전부 순수 함수(클라이언트 파생) — 백엔드 변경 없음. (내 작업 위젯 myTasks.ts 선례)
import {
  AGENT_NODE_DISK_LABEL,
  AI_LIMIT_WAIT_LABEL,
  approvalLabel,
  assistantLoginExpiryLabel,
  boardDraftLabel,
  boardPostLabel,
  isAgentNodeDiskType,
  isAiLimitWaitType,
  isApprovalType,
  isAssistantLoginExpiryType,
  isBoardDraftType,
  isBoardPostType,
  isCalendarType,
  isMailSendFailedType,
  isMailTodoDelayedType,
  isMentionLike,
  isOAuthAppConnectedType,
  isPersonalAssistantRevokedType,
  issueTitleOrFallback,
  isWikiShareType,
  isWorkflowTurnType,
  MAIL_TODO_DELAYED_LABEL,
  mailSendFailedLabel,
  type NotifIssueTarget,
  notifIssueTarget,
  notifLabel,
  notifTarget,
  OAUTH_APP_LABEL,
  PERSONAL_ASSISTANT_LABEL,
} from "@/components/home/notifTarget";
import { formatIssueKey } from "@/lib/issueKey";
import { isUnassignedCause, UNASSIGNED_LABEL } from "@/lib/suspendReason";
import type { NotificationResponse } from "@/types/notification";

// 알림 섹션 — 행동 필요(mine) vs 참고(updates).
export type NotifSection = "mine" | "updates";

// 객체 단위로 묶인 알림 그룹 — 위젯 한 행이 이 그룹 하나에 대응한다.
export interface NotifGroup {
  key: string; // 'issue:WP-7' | 'event:5' | 'id:1'
  section: NotifSection;
  repType: NotificationResponse["type"]; // 대표(최신) 알림 종류 — 아이콘 선택용
  title: string; // 표시용 'WP-7 · 리뷰 요청 이슈'
  label: string; // 딥링크/aria 라벨 '리뷰 요청 이슈'
  target: string; // notifTarget 딥링크
  issueTarget: NotifIssueTarget | null; // 열면 이슈 화면으로 가는 그룹의 이슈 식별자 — 행에 손이 닿을 때 미리 받는 근거(WP-2816)
  deltaSummary: string; // '코멘트 2건 · 상태 변경'
  actorName: string | null; // 대표 행위자명(REMINDER/시스템이면 null)
  hasAgent: boolean; // 그룹에 AI(AGENT) 행위자 포함 여부
  latestAt: string; // 그룹 내 최신 createdAt
  read: boolean; // 그룹 내 모든 알림 읽음 여부
  unreadIds: number[]; // 미읽음 알림 id (제자리 확인 대상)
  count: number; // 그룹 내 알림 수
}

export interface GroupedNotifs {
  mine: NotifGroup[];
  updates: NotifGroup[];
}

// 알림 단건 섹션 분류. ASSIGNED(나에게 직접 배정)·이슈 챗 AI 질문·이슈 챗 멘션(WP-452) = 행동 필요.
// AI 작업 검토 요청·실패(WP-913)도 내가 검토하거나 다시 맡겨야 하는 알림이라 행동 필요.
// 개인 비서 연결 해제(WP-1170)는 내가 다시 연결해야 비서가 동작하므로 행동 필요.
// 개인 비서 로그인 만료 예정·만료(WP-2175)는 다시 로그인해야 비서를 쓸 수 있으므로 행동 필요.
// 새 앱 연결(WP-1686)은 내가 한 일이 아니면 바로 끊어야 하므로 행동 필요.
// 워크플로우 되돌림 한도(WP-1985)는 같은 노드를 계속 오가는 AI 작업을 사람이 확인해야 하므로 행동 필요.
// 메일 보내기 실패(WP-1786)는 내 메일이 나가지 않았으니 고쳐 다시 보내거나 보낸편지함을 확인해야 하므로 행동 필요.
// 필독 다시 알림(WP-3167)은 글을 읽고 확인을 눌러야 하므로 행동 필요.
// COMMENTED 는 담당자∪워처 공통 수신이라 "나를 멘션"인지 구분 불가 → 보수적으로 updates.
export function notifSection(n: NotificationResponse): NotifSection {
  // 나를 호출한 알림(코멘트 멘션 WP-650·이슈 챗 멘션·AI 질문 WP-452)은 홈 「멘션」과 같은 판정(isMentionLike)을 쓴다 — 두 곳이 갈리지 않게(WP-1092).
  // 노트 접근 요청(WP-579)은 승인·거절이 필요한 알림, 보고자로 지정됨(WP-944)은 나에게 맡겨진 이슈라 배정과 같이 행동 필요.
  return n.type === "ASSIGNED" ||
    n.type === "REPORTER_ASSIGNED" ||
    n.type === "WIKI_SHARE_ACCESS_REQUESTED" ||
    n.type === "AI_REVIEW_REQUESTED" ||
    n.type === "AI_WORK_FAILED" ||
    n.type === "WORKFLOW_VISIT_LIMIT" || // WP-1985
    isWorkflowTurnType(n) || // WP-2267·1987 내 차례 시작·오래 기다림·관리자 확인 — 행동 필요
    n.type === "WORKFLOW_UNRESPONSIVE" || // WP-2249 담당 AI 반응 없음 — 조치 필요
    isPersonalAssistantRevokedType(n) ||
    isAssistantLoginExpiryType(n) || // WP-2175 다시 로그인해야 비서를 쓸 수 있음
    isAiLimitWaitType(n) || // WP-2108 한도에 걸린 내 비서·관리 대상 — 풀리거나 모델을 바꿀 사람이 확인해야 함
    isAgentNodeDiskType(n) || // WP-2361 디스크가 찬 AI 실행 환경 — 관리자가 정리해야 함
    isOAuthAppConnectedType(n) || // WP-1686
    isMailSendFailedType(n) || // WP-1786
    isMailTodoDelayedType(n) || // WP-2394 답이 늦은 일 — 다시 연락해야 함
    n.type === "BOARD_POST_REMINDED" || // WP-3167
    isBoardDraftType(n) || // WP-3169 확인하고 게시할 사람은 나뿐
    (n.type === "APPROVAL_TURN" && !!n.approvalTurnKind) || // WP-3196 지금도 내 결재 차례일 때만 행동 필요 — 처리하면 서버가 종류를 비운다
    (n.type === "APPROVAL_APPROVER_UNAVAILABLE" && !!n.approverUnavailable) || // WP-3196 문서가 아직 그 차례에 멈춰 있을 때만 — 끝나거나 결재자가 복귀하면 서버가 끈다
    isMentionLike(n)
    ? "mine"
    : "updates";
}

// 그룹 키 — 같은 대상 객체를 한 줄로 묶는다.
// 캘린더 알림(REMINDER/CALENDAR_INVITED/CALENDAR_RSVP_CHANGED)은 issueId 대신 eventId 로 묶는다(#489).
function groupKey(n: NotificationResponse): string {
  // 개인 비서 연결 해제(WP-1170)는 대상이 내 비서 하나뿐이라 한 줄로 묶는다(이슈 키가 없어 이슈 분기로 새지 않게 먼저 본다).
  if (isPersonalAssistantRevokedType(n)) return "assistant";
  // 개인 비서 로그인 만료(WP-2175)는 예정(7일 전)과 만료가 다시 로그인해야 하는 시점이 달라 각각 다른 줄 — 한 행에 섞이지 않는다.
  if (isAssistantLoginExpiryType(n)) return `assistant-login:${n.type}`;
  // AI 사용 한도(WP-2108)는 범위(개인·공통·계정)와 비서마다 한 줄 — 같은 비서가 다시 걸리면 그 줄에 쌓인다.
  if (isAiLimitWaitType(n)) return `ai-limit:${n.statusName ?? ""}:${n.actorId ?? ""}`;
  // AI 실행 환경 디스크(WP-2361)는 노드가 여럿이어도 한 줄 — 「AI 실행 환경 디스크 N건」. 노드별 문장은 대표(최신) 알림이 보인다.
  if (isAgentNodeDiskType(n)) return "agent-node-disk";
  // 새 앱 연결(WP-1686)도 이슈 키가 없어 한 줄로 묶는다 — 앱이 여러 번 연결돼도 「앱 연결 N건」 한 행.
  if (isOAuthAppConnectedType(n)) return "oauth-app";
  // 메일 보내기 실패(WP-1786)는 임시보관마다 한 줄 — 같은 메일이 다시 실패하면 그 줄에 쌓이고, 다른 메일은 따로 보인다(푸시 태그와 같은 단위).
  if (isMailSendFailedType(n))
    return n.mailDraftId != null ? `mail-draft:${n.mailDraftId}` : `id:${n.id}`;
  // 회신 대기 지연(WP-2394)은 이슈 키가 없어 한 줄로 묶는다 — 여러 할 일이 지연돼도 「회신 대기 지연 N건」 한 행(누르면 담은 할 일 목록).
  if (isMailTodoDelayedType(n)) return "mail-todo-delayed";
  // 초안 확인 부탁(WP-3169)은 초안마다 한 줄.
  if (isBoardDraftType(n))
    return n.boardPostDraftId != null ? `board-draft:${n.boardPostDraftId}` : `id:${n.id}`;
  // 게시판 알림(새 글 WP-3158·확인 요청 WP-3167)은 글마다 한 줄.
  if (isBoardPostType(n))
    return n.boardPostId != null ? `board-post:${n.boardPostId}` : `id:${n.id}`;
  // 결재 알림(WP-3196)은 문서마다 한 줄 — 같은 문서의 차례·완료 알림이 그 줄에 쌓인다.
  if (isApprovalType(n))
    return n.approvalDocumentId != null ? `approval:${n.approvalDocumentId}` : `id:${n.id}`;
  // 노트 공유 알림(WP-579)은 같은 노트라도 유형별로 따로 둔다 — 접근 요청(행동 필요·공유 창을 여는 딥링크)이 공유받음과 한 줄로 섞이지 않게.
  if (isWikiShareType(n))
    return n.wikiPageId != null
      ? `wiki:${n.wikiPageId}:${n.type}`
      : `id:${n.id}`;
  if (isCalendarType(n))
    return n.eventId != null ? `event:${n.eventId}` : `id:${n.id}`;
  if (n.projectKey && n.issueNumber != null)
    return `issue:${n.projectKey}-${n.issueNumber}`;
  return `id:${n.id}`;
}

// 표시 제목 — 캘린더 알림은 일정 제목, 이슈는 'KEY-번호 · 제목'.
function repTitle(n: NotificationResponse): string {
  if (isPersonalAssistantRevokedType(n)) return PERSONAL_ASSISTANT_LABEL; // WP-1170
  if (isAssistantLoginExpiryType(n)) return assistantLoginExpiryLabel(n); // WP-2175 — 예정·만료로 나뉜다
  if (isAiLimitWaitType(n)) return AI_LIMIT_WAIT_LABEL; // WP-2108
  if (isAgentNodeDiskType(n)) return AGENT_NODE_DISK_LABEL; // WP-2361
  if (isOAuthAppConnectedType(n)) return OAUTH_APP_LABEL; // WP-1686
  if (isMailSendFailedType(n)) return mailSendFailedLabel(n); // WP-1786
  if (isMailTodoDelayedType(n)) return MAIL_TODO_DELAYED_LABEL; // WP-2394
  if (isBoardDraftType(n)) return boardDraftLabel(n); // WP-3169
  if (isBoardPostType(n)) return boardPostLabel(n); // WP-3158
  if (isApprovalType(n)) return approvalLabel(n); // WP-3196
  // 빈 문자열도 폴백한다(WP-2782 코드 리뷰) — 빈 제목이면 행 제목과 접근 이름이 비어 무슨 알림인지 알 수 없다.
  if (isWikiShareType(n)) return n.wikiPageTitle || "노트";
  if (isCalendarType(n)) return n.eventTitle || "일정 알림";
  // WP-2782: 이슈 키가 비어 오면 제목만, 제목이 비어 오면 「알림」 — 「null-null · null」이 새지 않게 한다.
  const keyPrefix = n.projectKey && n.issueNumber != null ? `${formatIssueKey(n.projectKey, n.issueNumber)} · ` : "";
  return keyPrefix + issueTitleOrFallback(n);
}

// 델타 요약 문자열 — 종류별 건수를 고정 순서로 합친다.
const TYPE_ORDER: NotificationResponse["type"][] = [
  "AI_QUESTION",
  "AI_REVIEW_REQUESTED", // WP-913
  "AI_WORK_FAILED", // WP-913
  "WORKFLOW_VISIT_LIMIT", // WP-1985
  "WORKFLOW_TURN", // WP-2267
  "WORKFLOW_TURN_REMIND", // WP-1987
  "WORKFLOW_TURN_ESCALATE", // WP-1987
  "WORKFLOW_UNRESPONSIVE", // WP-2249
  "ISSUE_CHAT_MENTION",
  "ISSUE_COMMENT_MENTION",
  "ASSIGNED",
  "REPORTER_ASSIGNED", // WP-944
  "COMMENTED",
  "STATUS_CHANGED",
  "PRIORITY_CHANGED",
  "REMINDER",
  "CALENDAR_INVITED",
  "CALENDAR_RSVP_CHANGED",
  "CALENDAR_EVENT_UPDATED",
  "CALENDAR_EVENT_CANCELED",
  "WIKI_SHARE_ACCESS_REQUESTED",
  "WIKI_SHARED",
  "WIKI_SHARE_ACCESS_APPROVED",
  "BOARD_POST_CREATED", // WP-3158
  "BOARD_POST_REMINDED", // WP-3167
  "BOARD_POST_DRAFT_REVIEW", // WP-3169
  "APPROVAL_TURN", // WP-3196
  "APPROVAL_APPROVER_UNAVAILABLE",
  "APPROVAL_REJECTED",
  "APPROVAL_HELD",
  "APPROVAL_APPROVED",
  "APPROVAL_REFERENCE",
  "PERSONAL_ASSISTANT_REVOKED", // WP-1170
  "AI_ASSISTANT_LIMIT_WAIT", // WP-2108
  "AGENT_NODE_DISK", // WP-2361
  "OAUTH_APP_CONNECTED", // WP-1686
  "MAIL_SEND_FAILED", // WP-1786
  "MAIL_TODO_DELAYED", // WP-2394
  "PERSONAL_ASSISTANT_LOGIN_EXPIRING", // WP-2175
  "PERSONAL_ASSISTANT_LOGIN_EXPIRED", // WP-2175
];
function deltaSummary(group: NotificationResponse[]): string {
  const counts = new Map<NotificationResponse["type"], number>();
  for (const n of group) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
  // 메일 보내기 실패(WP-1786)는 변형별로 센다 — 「보내지 못함」과 「보냈는지 확인 필요」는 할 일이 달라 한 이름으로 합치지 않는다.
  const mailUnknown = group.filter(
    (n) => isMailSendFailedType(n) && n.mailSendUnknown,
  ).length;
  // 멈춤 알림(WP-3243)도 까닭별로 센다 — 담당이 없어 멈춘 것을 「AI 반응 없음」으로 적지 않는다.
  const unassigned = group.filter(
    (n) =>
      n.type === "WORKFLOW_UNRESPONSIVE" && isUnassignedCause(n.agentWorkState),
  ).length;
  const parts: string[] = [];
  for (const t of TYPE_ORDER) {
    const c = counts.get(t);
    if (!c) continue;
    if (t === "AI_QUESTION") parts.push(c > 1 ? `AI 질문 ${c}건` : "AI 질문");
    else if (t === "AI_REVIEW_REQUESTED")
      parts.push(c > 1 ? `검토 요청 ${c}건` : "검토 요청");
    else if (t === "AI_WORK_FAILED")
      parts.push(c > 1 ? `AI 실패 ${c}건` : "AI 실패");
    else if (t === "WORKFLOW_VISIT_LIMIT")
      parts.push(c > 1 ? `되돌림 한도 ${c}건` : "되돌림 한도"); // WP-1985
    else if (t === "WORKFLOW_TURN")
      parts.push(c > 1 ? `워크플로우 차례 ${c}건` : "워크플로우 차례"); // WP-2267
    else if (t === "WORKFLOW_TURN_REMIND")
      parts.push(c > 1 ? `오래 기다림 ${c}건` : "오래 기다림"); // WP-1987
    else if (t === "WORKFLOW_TURN_ESCALATE")
      parts.push(c > 1 ? `관리자 확인 ${c}건` : "관리자 확인"); // WP-1987
    else if (t === "WORKFLOW_UNRESPONSIVE") {
      // WP-2249 · WP-3243 — 담당 없음 n건 · AI 반응 없음 m건(0건인 쪽은 뺀다)
      const silent = c - unassigned;
      if (unassigned > 0)
        parts.push(unassigned > 1 ? `${UNASSIGNED_LABEL} ${unassigned}건` : UNASSIGNED_LABEL);
      if (silent > 0)
        parts.push(silent > 1 ? `AI 반응 없음 ${silent}건` : "AI 반응 없음");
    }
    else if (t === "ISSUE_CHAT_MENTION")
      parts.push(c > 1 ? `멘션 ${c}건` : "멘션");
    else if (t === "ISSUE_COMMENT_MENTION")
      parts.push(c > 1 ? `코멘트 멘션 ${c}건` : "코멘트 멘션");
    else if (t === "ASSIGNED") parts.push(c > 1 ? `배정 ${c}건` : "배정");
    else if (t === "REPORTER_ASSIGNED")
      parts.push(c > 1 ? `보고자 지정 ${c}건` : "보고자 지정");
    else if (t === "COMMENTED") parts.push(`코멘트 ${c}건`);
    else if (t === "STATUS_CHANGED")
      parts.push(c > 1 ? `상태 변경 ${c}건` : "상태 변경");
    else if (t === "PRIORITY_CHANGED")
      parts.push(c > 1 ? `우선순위 변경 ${c}건` : "우선순위 변경");
    else if (t === "CALENDAR_INVITED") parts.push("일정 초대");
    else if (t === "CALENDAR_RSVP_CHANGED") parts.push("참석 응답 변경");
    else if (t === "CALENDAR_EVENT_UPDATED") parts.push("일정 변경");
    else if (t === "CALENDAR_EVENT_CANCELED") parts.push("일정 취소");
    else if (t === "REMINDER") parts.push("일정 알림");
    else if (t === "WIKI_SHARE_ACCESS_REQUESTED")
      parts.push(c > 1 ? `접근 요청 ${c}건` : "접근 요청");
    else if (t === "WIKI_SHARED") parts.push("노트 공유");
    else if (t === "WIKI_SHARE_ACCESS_APPROVED") parts.push("접근 승인");
    else if (t === "BOARD_POST_CREATED") parts.push("새 글"); // WP-3158 — 글마다 한 줄이라 건수를 붙이지 않는다
    else if (t === "BOARD_POST_REMINDED") parts.push("확인 요청"); // WP-3167
    else if (t === "BOARD_POST_DRAFT_REVIEW") parts.push("초안 확인"); // WP-3169
    else if (t === "APPROVAL_TURN") parts.push("결재 차례"); // WP-3196 — 문서마다 한 줄이라 건수를 붙이지 않는다
    else if (t === "APPROVAL_REFERENCE") parts.push("참조");
    else if (t === "APPROVAL_APPROVED") parts.push("결재 완료");
    else if (t === "APPROVAL_REJECTED") parts.push("반려");
    else if (t === "APPROVAL_HELD") parts.push("보류");
    else if (t === "APPROVAL_APPROVER_UNAVAILABLE") parts.push("결재자 처리 불가");
    else if (t === "PERSONAL_ASSISTANT_REVOKED")
      parts.push(c > 1 ? `개인 비서 연결 해제 ${c}건` : "개인 비서 연결 해제"); // WP-1170
    else if (t === "AI_ASSISTANT_LIMIT_WAIT")
      parts.push(c > 1 ? `AI 사용 한도 ${c}건` : "AI 사용 한도"); // WP-2108
    else if (t === "AGENT_NODE_DISK")
      parts.push(c > 1 ? `AI 실행 환경 디스크 ${c}건` : "AI 실행 환경 디스크"); // WP-2361
    else if (t === "OAUTH_APP_CONNECTED")
      parts.push(c > 1 ? `앱 연결 ${c}건` : "앱 연결"); // WP-1686
    else if (t === "MAIL_SEND_FAILED") {
      // WP-1786 — 보내지 못함 n건 · 보냈는지 확인 필요 m건(0건인 쪽은 뺀다)
      const failed = c - mailUnknown;
      if (failed > 0)
        parts.push(failed > 1 ? `보내지 못함 ${failed}건` : "보내지 못함");
      if (mailUnknown > 0)
        parts.push(
          mailUnknown > 1
            ? `보냈는지 확인 필요 ${mailUnknown}건`
            : "보냈는지 확인 필요",
        );
    } else if (t === "MAIL_TODO_DELAYED")
      parts.push(c > 1 ? `회신 대기 지연 ${c}건` : "회신 대기 지연"); // WP-2394
    else if (t === "PERSONAL_ASSISTANT_LOGIN_EXPIRING")
      // WP-2175 — 같은 종류가 쌓이면 「 n건」(예정과 만료는 groupKey 가 이미 다른 줄이라 섞이지 않는다).
      parts.push(
        c > 1 ? `개인 비서 로그인 만료 예정 ${c}건` : "개인 비서 로그인 만료 예정",
      );
    else if (t === "PERSONAL_ASSISTANT_LOGIN_EXPIRED")
      parts.push(
        c > 1 ? `개인 비서 로그인 만료 ${c}건` : "개인 비서 로그인 만료",
      ); // WP-2175
  }
  // 프런트가 모르는 새 종류만 있으면 빈 문자열 — 행이 구분점을 빼고 시간만 보인다(WP-2782 코드 리뷰).
  return parts.join(" · ");
}

// 최근 알림 목록을 객체별로 묶고 섹션별로 최신순 정렬해 반환한다.
export function groupNotifications(
  list: NotificationResponse[],
): GroupedNotifs {
  const buckets = new Map<string, NotificationResponse[]>();
  for (const n of list) {
    const k = groupKey(n);
    const arr = buckets.get(k);
    if (arr) arr.push(n);
    else buckets.set(k, [n]);
  }

  const groups: NotifGroup[] = [];
  for (const [key, arr] of buckets) {
    // 최신순 정렬 후 대표(최신) 알림 결정.
    const sorted = [...arr].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    const rep = sorted[0];
    // 그룹에 행동 필요 알림(배정·이슈 챗 질문/멘션)이 하나라도 있으면 '내 차례'.
    const section: NotifSection = arr.some((n) => notifSection(n) === "mine")
      ? "mine"
      : "updates";
    // 이동 주소는 한 번만 구해 issueTarget 판정에도 넘긴다(WP-2816).
    const target = notifTarget(rep);
    groups.push({
      key,
      section,
      repType: rep.type,
      title: repTitle(rep),
      label: notifLabel(rep), // 딥링크/aria 라벨 — 제목만(인박스 행 제목과 같은 notifLabel)
      target,
      issueTarget: notifIssueTarget(rep, target),
      deltaSummary: deltaSummary(arr),
      actorName: rep.actorName,
      hasAgent: arr.some((n) => n.actorKind === "AGENT"),
      latestAt: rep.createdAt,
      read: arr.every((n) => n.read),
      unreadIds: arr.filter((n) => !n.read).map((n) => n.id),
      count: arr.length,
    });
  }

  groups.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  return {
    mine: groups.filter((g) => g.section === "mine"),
    updates: groups.filter((g) => g.section === "updates"),
  };
}
