package com.workplace.mail.service;

import com.workplace.global.share.IssueCreationPort;
import com.workplace.global.share.IssueCreationPort.CreatedIssue;
import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.mail.dto.MailTodoAcceptRequest;
import com.workplace.mail.dto.MailTodoAccepted;
import com.workplace.mail.dto.MailTodoListResponse;
import com.workplace.mail.dto.MailTodoSuggestionResponse;
import com.workplace.mail.exception.MailTodoAlreadyDecidedException;
import com.workplace.mail.exception.MailTodoNotFoundException;
import com.workplace.mail.exception.MailTodoUndoNotAllowedException;
import com.workplace.mail.exception.MailValidationException;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository.SuggestionRow;
import com.workplace.mail.repository.MailUserSettingRepository;
import com.workplace.mail.util.MailDeepLinks;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 메일 할 일 제안(WP-2391) 목록·담기·「할 일 아님」. 모든 동작은 본인 제안만 다룬다(남의 것·없는 id 는 404). 담기는 issue 모듈을 직접 부르지 않고
 * global 포트로 이슈를 만든다 — 같은 트랜잭션이라 이슈 생성이 실패하면 제안은 SUGGESTED 로 남는다. 담는 곳은 내가 멤버인 프로젝트로만 한정한다(비멤버 OPEN
 * 프로젝트는 담당 = 나·마감 지정이 막혀 실패하므로 먼저 400 과 안내 문구로 거른다).
 */
@Service
public class MailTodoService {

  private static final Set<String> STATUSES = Set.of("SUGGESTED", "ACCEPTED", "DISMISSED", "DONE");

  /** 연속 공백 매칭 — 근거 인용을 한 줄로 접을 때 쓴다. */
  private static final Pattern WHITESPACE = Pattern.compile("\\s+");

  /** 마크다운 제어 문자 매칭 — escapeMarkdown 이 매번 컴파일하지 않게 상수로 둔다. */
  private static final Pattern MARKDOWN_SPECIAL = Pattern.compile("([\\\\`*_\\[\\]()!#<>|])");

  private final MailTodoSuggestionRepository repo;
  private final MailUserSettingRepository settingRepo;
  private final IssueCreationPort issueCreation;
  private final IssueIntegrationStatusPort issueStatus;

  /** 끝 슬래시를 지운 공개 웹 주소(비었으면 ""). 담은 이슈 본문의 메일 링크를 절대 주소로 만드는 데 쓴다. */
  private final String publicBase;

  public MailTodoService(
      MailTodoSuggestionRepository repo,
      MailUserSettingRepository settingRepo,
      IssueCreationPort issueCreation,
      IssueIntegrationStatusPort issueStatus,
      @Value("${workplace.public-base-url:}") String publicBaseUrl) {
    this.repo = repo;
    this.settingRepo = settingRepo;
    this.issueCreation = issueCreation;
    this.issueStatus = issueStatus;
    this.publicBase = CapabilityTokens.normalizeBaseUrl(publicBaseUrl);
  }

  /** 내 제안 목록(상태별) + 대기 건수 + 마지막으로 담은 프로젝트 키. status 가 네 값(DONE=답장으로 자동 완료됨)이 아니면 400. */
  @Transactional(readOnly = true)
  public MailTodoListResponse list(long userId, String status) {
    if (status == null || !STATUSES.contains(status)) {
      throw new MailValidationException("status 는 SUGGESTED·ACCEPTED·DISMISSED·DONE 중 하나여야 합니다.");
    }
    List<MailTodoSuggestionResponse> items =
        repo.list(userId, status).stream().map(MailTodoService::toResponse).toList();
    // 보는 중인 상태의 항목 수가 곧 그 탭의 건수라 다시 세지 않고, 나머지는 가벼운 COUNT 로 센다(탭 숫자용).
    int suggested = "SUGGESTED".equals(status) ? items.size() : repo.countSuggested(userId);
    int accepted = "ACCEPTED".equals(status) ? items.size() : repo.countAccepted(userId);
    int done = "DONE".equals(status) ? items.size() : repo.countDone(userId);
    return new MailTodoListResponse(
        items, suggested, accepted, done, settingRepo.findTodoProjectKey(userId).orElse(null));
  }

  /**
   * 제안을 이슈로 담는다 — 담당은 나, 제목·마감은 요청이 있으면 그것을, 없으면 제안 값을 쓴다. 본문에 근거와 원본 메일 링크를 싣고, 성공하면 담음으로 바꾸고 이
   * 프로젝트를 다음 기본값으로 기억한다.
   */
  @Transactional
  public MailTodoAccepted accept(long userId, long id, MailTodoAcceptRequest req) {
    SuggestionRow row = lockSuggested(userId, id);
    String projectKey = req.projectKey().trim();
    // 담당 = 나·마감을 늘 실으므로 내가 멤버인 프로젝트여야 한다 — 없는 키·비멤버(OPEN 포함)를 같은 문구로 거른다(프로젝트 존재 여부를 흘리지 않게).
    if (!settingRepo.isMemberProject(userId, projectKey)) {
      throw new MailValidationException(
          "내가 멤버인 프로젝트에만 할 일을 담을 수 있습니다. 다른 프로젝트를 골라 주세요: " + projectKey);
    }
    String title = req.title() == null || req.title().isBlank() ? row.title() : req.title().trim();
    // clearDueDate=true 면 마감을 비운다. 아니면 요청 마감, 없으면 제안 마감.
    LocalDate dueDate =
        Boolean.TRUE.equals(req.clearDueDate())
            ? null
            : (req.dueDate() != null ? req.dueDate() : row.dueDate());
    CreatedIssue created =
        issueCreation.create(userId, projectKey, title, body(row), dueDate, List.of(userId));
    repo.markAccepted(id, created.id());
    settingRepo.upsertTodoProjectId(userId, created.projectId());
    return new MailTodoAccepted(created.issueKey());
  }

  /** 「할 일 아님」 — 버린 제안으로 바꾼다(같은 메일에서는 다시 뽑지 않는다). */
  @Transactional
  public void dismiss(long userId, long id) {
    lockSuggested(userId, id);
    repo.markDismissed(id);
  }

  /**
   * 답장으로 자동 완료된 이슈를 되돌린다(WP-2394) — 이슈를 이전 상태로 열고 완료 기록을 비운다. 자동 완료 기록이 없거나 남의 것이거나 이슈의 프로젝트에서 내가
   * 멤버가 아니게 됐으면 404(다른 없음 경로와 같게 — 프로젝트 존재를 드러내지 않는다), 닫은 뒤 사람이 상태를 바꿔 되돌릴 수 없으면 409(제안은 그대로 둔다).
   */
  @Transactional
  public void undoComplete(long userId, long id) {
    var ac =
        repo.lockAutoCompleted(userId, id).orElseThrow(() -> new MailTodoNotFoundException(id));
    if (!settingRepo.isMemberProjectId(userId, ac.projectId())) {
      throw new MailTodoNotFoundException(id); // 프로젝트에서 빠졌다 — 그 이슈 상태를 바꿀 수 없다
    }
    boolean reopened =
        issueStatus.reopenIfUnchanged(
            ac.projectId(),
            ac.issueId(),
            ac.prevStatusId(),
            ac.doneStatusId(),
            ac.autoCompletedAt().toInstant(),
            userId,
            Instant.now());
    if (!reopened) {
      throw new MailTodoUndoNotAllowedException(id);
    }
    repo.clearAutoCompleted(id);
  }

  /** 내 제안을 잠그고 읽는다 — 없거나 남의 것이면 404, 이미 결정됐으면(SUGGESTED 아님) 409. */
  private SuggestionRow lockSuggested(long userId, long id) {
    SuggestionRow row =
        repo.lockOwned(userId, id).orElseThrow(() -> new MailTodoNotFoundException(id));
    if (!"SUGGESTED".equals(row.status())) {
      throw new MailTodoAlreadyDecidedException(id, row.status());
    }
    return row;
  }

  /** 담은 이슈 본문(마크다운) — 근거 인용, 원본 메일 링크, 출처 문구. */
  private String body(SuggestionRow row) {
    StringBuilder sb = new StringBuilder();
    if (row.evidence() != null && !row.evidence().isBlank()) {
      // 인용 블록이 줄바꿈에서 끊기지 않게 한 줄로 합친다.
      sb.append("> ")
          .append(escapeMarkdown(WHITESPACE.matcher(row.evidence().strip()).replaceAll(" ")))
          .append("\n\n");
    }
    String subject =
        row.subject() == null || row.subject().isBlank() ? "(제목 없음)" : row.subject().strip();
    // 링크 텍스트가 깨지지 않게 마크다운 제어 문자를 이스케이프한다.
    String label = escapeMarkdown(subject);
    String link = publicBase + MailDeepLinks.message(row.accountId(), row.messageId());
    sb.append("원본 메일: [").append(label).append("](").append(link).append(")\n\n");
    sb.append("메일 할 일 제안에서 담음");
    return sb.toString();
  }

  /** 마크다운 제어 문자(\\ ` * _ [ ] ( ) ! # < > |) 앞에 백슬래시를 붙여 메일 원문이 서식·링크·이미지로 해석되지 않게 한다. */
  private static String escapeMarkdown(String s) {
    return MARKDOWN_SPECIAL.matcher(s).replaceAll("\\\\$1");
  }

  private static MailTodoSuggestionResponse toResponse(SuggestionRow r) {
    return new MailTodoSuggestionResponse(
        r.id(),
        r.kind(),
        r.status(),
        r.title(),
        r.dueDate(),
        r.evidence(),
        r.messageId(),
        r.accountId(),
        r.subject(),
        r.fromName(),
        r.fromAddress(),
        r.receivedAt(),
        MailDeepLinks.message(r.accountId(), r.messageId()),
        r.issueKey(),
        r.createdAt(),
        r.delayedAt() != null,
        r.autoCompletedAt(),
        r.autoCompleteExcerpt(),
        r.autoCompleteMessageId() == null || r.autoCompleteAccountId() == null
            ? null
            : MailDeepLinks.message(r.autoCompleteAccountId(), r.autoCompleteMessageId()),
        r.undoable());
  }
}
