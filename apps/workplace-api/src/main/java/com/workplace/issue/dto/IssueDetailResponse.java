package com.workplace.issue.dto;

import com.workplace.global.dto.UserSummary;
import java.util.List;

/**
 * 이슈 상세 응답 DTO: 요약 + 본문 + 코멘트 + 히스토리 + 첨부 + AI 즉시 컨텍스트 + 관계·외부 링크.
 *
 * <p>aiContext 는 저장 요약이 없고 블로커도 없으면 null(프론트 카드 미렌더). 단순 목록 조회(IssueResponse) 경로에서는 사용하지 않는다.
 */
public record IssueDetailResponse(
    IssueResponse summary,
    String body,
    List<IssueCommentResponse> comments,
    List<IssueHistoryEntryResponse> history,
    List<IssueAttachmentResponse> attachments,
    /** AI 즉시 컨텍스트(요약+블로커). 없으면 null. */
    IssueAiContext aiContext,
    /** 조회자 권한 플래그 — 프론트 단일 소스. 내용(제목/본문) 편집 가능 여부(멤버/ADMIN 또는 OPEN reporter). */
    boolean viewerCanEditContent,
    /** 워크플로(상태/유형/우선순위 등) 편집 가능 여부(멤버/ADMIN). */
    boolean viewerCanEditWorkflow,
    /** 이슈 삭제 가능 여부(reporter 본인 또는 프로젝트 OWNER). */
    boolean viewerCanDelete,
    /** 댓글을 달 수 있는지(WP-1495) — 내용 편집 권한이 있거나, 접수함 프로젝트가 비멤버 댓글을 허용한 경우. */
    boolean viewerCanComment,
    /**
     * 보고자(이슈를 만든 사람) 요약 — 상세 속성 레일·모바일 속성 시트 표시용(WP-272). summary.reporterId 는 숫자뿐이라 이름·종류를 함께 싣는다.
     * 사용자 행을 찾지 못하면 null. 보고자가 없는(시스템이 만든) 이슈는 {@link UserSummary#system()}(WP-2185).
     */
    UserSummary reporter,
    /** 보고자를 바꿀 수 있는지(WP-944) — 프로젝트 OWNER·ADMIN 또는 지금 보고자 본인. */
    boolean viewerCanChangeReporter,
    /**
     * 이슈 사이 관계(WP-887, 차단 제외 — 차단은 summary.blockedBy/blocks). 조회자가 읽을 수 있는 상대만, 상대가 삭제된 관계는 뺀다. 유형
     * 정렬값 → 말 → (프로젝트 키, 번호) 순.
     */
    List<IssueRelationView> relations,
    /** 외부 링크(WP-887) — 다른 시스템 이슈를 관계 유형·키·제목·주소로 붙인 것. */
    List<IssueExternalLinkView> externalLinks,
    /** 유형 변경으로 상위가 바뀌었을 때의 옛 상위 키 — 아니면 null (WP-2097) */
    String releasedParentKey,
    /** 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 일정이 만들지 않았으면 null. 이때 reporter 는 시스템(kind SYSTEM) 요약이다. */
    IssueScheduleSource scheduleSource,
    /**
     * 시간 기록을 남길 수 있는지(WP-2306) — 이슈 워크플로 편집과 같은 구성원(멤버/ADMIN). OPEN 비구성원 보고자는 false(예상·기록 모두 막힌다).
     */
    boolean viewerCanLogTime,
    /**
     * 「하위 포함」 시간 합계(WP-2307) — 이 이슈 자신 + 조회자가 읽을 수 있는 하위 1단계. 읽을 수 있는 하위가 없으면 null(웹은 합계 줄을 그리지
     * 않는다).
     */
    IssueTimeRollup timeRollup,
    /**
     * 끊긴 AI 작업 기록(무소식·지난 예정)을 정리할 수 있는지(WP-2690) — 이슈 담당자·보고자·프로젝트 OWNER·회사 ADMIN. 작업자 본인은 행마다 달라
     * 서버가 정리 요청에서 따로 허용한다(플래그에 넣지 않는다). 정리할 행(무소식·지난 예정)이 없으면 판정하지 않고 false 다.
     */
    boolean viewerCanCancelAgentWork) {

  /** 정리 권한 플래그가 없던 18-인자 호환 생성자 — 기존 호출부(테스트 픽스처 등)용(viewerCanCancelAgentWork 는 false). */
  public IssueDetailResponse(
      IssueResponse summary,
      String body,
      List<IssueCommentResponse> comments,
      List<IssueHistoryEntryResponse> history,
      List<IssueAttachmentResponse> attachments,
      IssueAiContext aiContext,
      boolean viewerCanEditContent,
      boolean viewerCanEditWorkflow,
      boolean viewerCanDelete,
      boolean viewerCanComment,
      UserSummary reporter,
      boolean viewerCanChangeReporter,
      List<IssueRelationView> relations,
      List<IssueExternalLinkView> externalLinks,
      String releasedParentKey,
      IssueScheduleSource scheduleSource,
      boolean viewerCanLogTime,
      IssueTimeRollup timeRollup) {
    this(
        summary,
        body,
        comments,
        history,
        attachments,
        aiContext,
        viewerCanEditContent,
        viewerCanEditWorkflow,
        viewerCanDelete,
        viewerCanComment,
        reporter,
        viewerCanChangeReporter,
        relations,
        externalLinks,
        releasedParentKey,
        scheduleSource,
        viewerCanLogTime,
        timeRollup,
        false);
  }

  /** 하위 포함 합계가 없던 17-인자 호환 생성자 — 기존 호출부(테스트 픽스처 등)용(timeRollup 은 null). */
  public IssueDetailResponse(
      IssueResponse summary,
      String body,
      List<IssueCommentResponse> comments,
      List<IssueHistoryEntryResponse> history,
      List<IssueAttachmentResponse> attachments,
      IssueAiContext aiContext,
      boolean viewerCanEditContent,
      boolean viewerCanEditWorkflow,
      boolean viewerCanDelete,
      boolean viewerCanComment,
      UserSummary reporter,
      boolean viewerCanChangeReporter,
      List<IssueRelationView> relations,
      List<IssueExternalLinkView> externalLinks,
      String releasedParentKey,
      IssueScheduleSource scheduleSource,
      boolean viewerCanLogTime) {
    this(
        summary,
        body,
        comments,
        history,
        attachments,
        aiContext,
        viewerCanEditContent,
        viewerCanEditWorkflow,
        viewerCanDelete,
        viewerCanComment,
        reporter,
        viewerCanChangeReporter,
        relations,
        externalLinks,
        releasedParentKey,
        scheduleSource,
        viewerCanLogTime,
        null);
  }

  /** 시간 기록 플래그가 없던 16-인자 호환 생성자 — 기존 호출부(테스트 픽스처 등)용(viewerCanLogTime 은 워크플로 편집 권한과 같게). */
  public IssueDetailResponse(
      IssueResponse summary,
      String body,
      List<IssueCommentResponse> comments,
      List<IssueHistoryEntryResponse> history,
      List<IssueAttachmentResponse> attachments,
      IssueAiContext aiContext,
      boolean viewerCanEditContent,
      boolean viewerCanEditWorkflow,
      boolean viewerCanDelete,
      boolean viewerCanComment,
      UserSummary reporter,
      boolean viewerCanChangeReporter,
      List<IssueRelationView> relations,
      List<IssueExternalLinkView> externalLinks,
      String releasedParentKey,
      IssueScheduleSource scheduleSource) {
    this(
        summary,
        body,
        comments,
        history,
        attachments,
        aiContext,
        viewerCanEditContent,
        viewerCanEditWorkflow,
        viewerCanDelete,
        viewerCanComment,
        reporter,
        viewerCanChangeReporter,
        relations,
        externalLinks,
        releasedParentKey,
        scheduleSource,
        viewerCanEditWorkflow);
  }

  /** 응답에 옛 상위 키를 싣는 새 인스턴스(WP-2097) — setType 이 반환 직전에 부른다. */
  public IssueDetailResponse withReleasedParentKey(String key) {
    return new IssueDetailResponse(
        summary,
        body,
        comments,
        history,
        attachments,
        aiContext,
        viewerCanEditContent,
        viewerCanEditWorkflow,
        viewerCanDelete,
        viewerCanComment,
        reporter,
        viewerCanChangeReporter,
        relations,
        externalLinks,
        key,
        scheduleSource,
        viewerCanLogTime,
        timeRollup,
        viewerCanCancelAgentWork);
  }
}
