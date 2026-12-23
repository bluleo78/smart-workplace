package com.workplace.notify.dto;

/**
 * 알림 종류 — DB 의 notification.type(VARCHAR) 과 name() 으로 매핑. ISSUE 계열(이슈 챗
 * AI_QUESTION·ISSUE_CHAT_MENTION, 코멘트 멘션 ISSUE_COMMENT_MENTION 포함)은 issue_id, REMINDER 는 event_id,
 * 노트 공유 계열(WIKI_*)은 wiki_page_id 를 채운다. AI 작업 상태로 생긴 알림(AI_REVIEW_REQUESTED·AI_WORK_FAILED, 상태 경로의
 * AI_QUESTION)은 agent_work_state 에 원인 상태를 남긴다(WP-913). WORKFLOW_UNRESPONSIVE 는 까닭이 오프라인일 때 같은 칸에
 * OFFLINE 을, 담당 없음일 때 UNASSIGNED 를 남긴다(WP-3035·WP-3243). DB 에 CHECK 제약이 없어 새 값 추가에 마이그레이션이 필요 없다.
 */
public enum NotificationType {
  ASSIGNED,
  COMMENTED,
  STATUS_CHANGED,
  PRIORITY_CHANGED, // 우선순위 변경(상태 변경과 대칭, 임계치 조건 없음, #613)
  REMINDER,
  CALENDAR_INVITED, // 일정 초대 수신(피초대자)
  CALENDAR_RSVP_CHANGED, // 참석자 RSVP 변경(주최자 수신)
  AI_QUESTION, // 이슈 챗에 AI 가 답변 필요 질문을 올림(WP-452) — 담당자·보고자·워처(HUMAN)·멘션된 사람·AI
  ISSUE_CHAT_MENTION, // 이슈 챗 글에서 멘션됨(WP-452) — 멘션된 사람·AI(WP-720)
  ISSUE_COMMENT_MENTION, // 이슈 코멘트에서 멘션됨(WP-650) — 멘션된 사람·AI(WP-720), comment_id 를 채운다
  WIKI_SHARED, // 노트 공유 대상으로 지정됨(WP-579) — 새로 추가된 사람. wiki_page_id·message 를 채운다
  WIKI_SHARE_ACCESS_REQUESTED, // 노트 접근 요청(WP-579) — 공유를 만든 사람
  WIKI_SHARE_ACCESS_APPROVED, // 노트 접근 요청 승인(WP-579) — 요청자
  CALENDAR_EVENT_UPDATED, // 주최자가 일정 시간·장소를 바꿈(WP-712) — 참석자 수신, event_id + 그때의 제목·새 시각
  CALENDAR_EVENT_CANCELED, // 주최자가 일정을 지움(WP-712) — 참석자 수신, event_id 없이 제목·원래 시각만
  // AI 작업이 검토 대기(REVIEW)로 바뀜(WP-913) — 그 AI 를 담당자로 지정한 사람(없거나 못 보면 보고자) 1명. agent_work_state=REVIEW
  AI_REVIEW_REQUESTED,
  // AI 작업이 실패·거절로 끝남(WP-913) — 수신자는 AI_REVIEW_REQUESTED 와 같다. agent_work_state=FAILED|REJECTED
  AI_WORK_FAILED,
  // 이슈 보고자로 지정됨(WP-944) — 새 보고자 1명. 설정은 「나에게 할당」 줄을 함께 쓴다
  REPORTER_ASSIGNED,
  // 주인이 아닌 사람(관리자)이 내 개인 비서의 AI 연결을 회수함(WP-1170) — 주인 1명. 정리 마이그레이션이 넣은 행은 actor 가 없다.
  // 내 비서가 멈춘 것을 알리는 계정 알림이라 알림 설정과 무관하게 늘 보낸다(설정 줄 없음)
  PERSONAL_ASSISTANT_REVOKED,
  // OAuth 앱 새 연결(WP-1686) — 본인 1명, 계정 알림이라 설정 없이 늘 보냄, message=앱 이름. 행위자는 없다(null)
  OAUTH_APP_CONNECTED,
  // 보낼 대기열의 메일 발송 실패(WP-1786) — 보낸 본인 1명, 계정 알림이라 설정 없이 늘 보냄, message=메일 제목, mail_draft_id=그 임시보관.
  // 행위자는 없다(null). 발송 중 멈춰 결과를 모르면 mail_send_unknown=true 로 「보냈는지 확인하지 못함」 변형을 표시한다
  MAIL_SEND_FAILED,
  // AI 사용 한도 대기(WP-2108) — AI 가 사용 한도에 걸려 쉬기 시작함. 수신자는 scope 별(개인 비서=주인, 공통 비서=관리자, AI 계정=계정 관리자).
  // 계정 알림이라 설정 없이 늘 보냄. status_name=scope(PERSONAL_ASSISTANT|WORKSPACE_ASSISTANT|AGENT_ACCOUNT),
  // message=서버가 만든 본문
  AI_ASSISTANT_LIMIT_WAIT,
  // 워크플로우 실행이 한 노드에 되돌림이 아닌 방문으로 maxVisits 번 이상 들어감(WP-1985, 설계 §10) — 이동은 그대로 하고 프로젝트의 활성 사람
  // OWNER(행위자 제외)에게 알린다. 설정 줄·푸시 분류는 AI_WORK_FAILED 와 같다(「내가 맡긴 AI 작업이 막혔다」는 같은 성격)
  WORKFLOW_VISIT_LIMIT,
  // 워크플로우 노드가 한 방문에서 오래 기다림(WP-1987, 타이머) — 행위자 없는 시스템 알림. REMIND 는 그 노드 담당자에게 다시 알리고, ESCALATE 는
  // 프로젝트 관리자(활성 사람 OWNER)에게 알린다. 설정 줄은 REMIND 는 ISSUE_ASSIGNED, ESCALATE 는
  // ISSUE_AI_FAILED(WORKFLOW_VISIT_LIMIT 와 같은 「단계가 막혀 관리자가 안다」), 푸시 분류는 ISSUE. 노드·실행 상태는 바꾸지 않는다
  WORKFLOW_TURN_REMIND,
  // 워크플로우 실행이 사람 노드(human_task)에 들어와 그 노드 담당 사람의 차례가 됨(WP-2267) — 행위자 없는 시스템 알림(REMIND 와 같은 성격).
  // 설정 줄은 ISSUE_ASSIGNED, 푸시 분류는 ISSUE. 이번 담당 변경으로 이미 ASSIGNED 를 받은 사람·AI 는 받지 않고, 질문 글(의견)을 올린 ask
  // 이동으로 들어온 진입은 건너뛴다(AI_QUESTION 이 알린다). 행위자는 그 노드로 곧장 옮긴 때만 빠진다(자동 통과·onError 는 알린다)
  WORKFLOW_TURN,
  WORKFLOW_TURN_ESCALATE,
  // 워크플로우 담당 AI 반응 없음으로 실행이 멈춤(WP-2249, 감시) — 행위자 없는 시스템 알림. 이슈 담당 중 사람과 프로젝트 관리자(활성 사람 OWNER)가
  // 받는다. 설정 줄은 ISSUE_AI_FAILED(「AI 에게 넘긴 일이 막혔다」), 푸시 분류는 ISSUE. 푸시·인박스 문구 「조치 필요 — 담당 AI 반응 없음」
  WORKFLOW_UNRESPONSIVE,
  // 개인 비서 Gen:iA 로그인 만료 7일 전(WP-2175) — 자격증명 주인 1명, 만료 시각 7일 전 1회. 내 비서 로그인을 알리는 계정 알림이라
  // 알림 설정과 무관하게 늘 보낸다(설정 줄 없음). message 에 만료일(yyyy-MM-dd)이 들어간 문장을 싣는다. 행위자는 없다(null)
  PERSONAL_ASSISTANT_LOGIN_EXPIRING,
  // 개인 비서 Gen:iA 로그인 만료(WP-2175) — 자격증명 주인 1명, 만료 시점 1회. 같은 만료에는 발송 이력이 막아 다시 보내지 않는다.
  // 계정 알림이라 알림 설정과 무관하게 늘 보낸다(설정 줄 없음). 행위자는 없다(null)
  PERSONAL_ASSISTANT_LOGIN_EXPIRED,
  // AI 실행 환경(agent-runner 노드) 디스크 압박(WP-2361) — 워크스페이스 관리자 대상, 행위자 없는 시스템 알림. message=서버가 만든 본문.
  // 설정 줄은 관리자 전용 AGENT_NODE_DISK(「사람이」 칸), 푸시 분류는 AI_ASSISTANT_LIMIT_WAIT 와 같다
  AGENT_NODE_DISK,
  // 담은 회신 대기 할 일이 3영업일 답을 받지 못함(WP-2394) — 할 일 주인 1명, 제안당 한 번. 내가 담은 일의 놓침을 알리는 계정 알림이라 알림 설정과
  // 무관하게 늘 보낸다(설정 줄 없음). message=제안 제목(기다리는 다음 행동). 행위자·이슈 id 는 없다(null) — 웹은 할 일 화면 「담은 할 일」 탭으로
  // 연다
  MAIL_TODO_DELAYED,
  // 게시판 새 글(WP-3158) — 범위 안 사람과 게시판 관리자(쓴 사람·끈 사람·AI 제외). 가리키는 대상은 board_post_id
  BOARD_POST_CREATED,
  // 필독 글 다시 알림(WP-3167) — 아직 확인하지 않은 대상(보낸 사람 제외, 새 글 알림 끄기는 무시). 가리키는 대상은 board_post_id
  BOARD_POST_REMINDED,
  // 글 초안 확인 부탁(WP-3169) — 초안을 확인할 사람 한 명(만든 쪽과 다를 때만, 게시판 알림 끄기와 무관). 가리키는 대상은 board_post_draft_id
  BOARD_POST_DRAFT_REVIEW,
  // 결재 알림(WP-3196) — 가리키는 대상은 approval_document_id. 차례·참조는 결재선 사람, 완료·반려·보류·처리 불가는 기안자가 받는다
  APPROVAL_TURN,
  APPROVAL_REFERENCE,
  APPROVAL_APPROVED,
  APPROVAL_REJECTED,
  APPROVAL_HELD,
  // 결재자가 처리할 수 없는 상태(탈퇴·정지 등)라 흐름이 멈춤 — 행위자 없음(null)
  APPROVAL_APPROVER_UNAVAILABLE;

  /** 결재 알림(WP-3196) 여섯 종류인지 — 가리키는 대상이 결재 문서라 푸시가 따로 다룬다. */
  public boolean isApproval() {
    return name().startsWith("APPROVAL_");
  }

  /** 워크플로우 차례 알림(진입 WP-2267·타이머 WP-1987)인지 — 행위자 없는 시스템 알림이라 푸시 문구·생성 가드가 따로 다룬다. */
  public boolean isWorkflowTurn() {
    return this == WORKFLOW_TURN || this == WORKFLOW_TURN_REMIND || this == WORKFLOW_TURN_ESCALATE;
  }

  /** 행위자 없는 워크플로우 시스템 알림(차례 타이머 WP-1987 + 반응 없음 멈춤 WP-2249)인지 — 푸시 문구에 「시스템」 같은 이름 접두를 붙이지 않는다. */
  public boolean isActorlessWorkflow() {
    return isWorkflowTurn() || this == WORKFLOW_UNRESPONSIVE;
  }
}
