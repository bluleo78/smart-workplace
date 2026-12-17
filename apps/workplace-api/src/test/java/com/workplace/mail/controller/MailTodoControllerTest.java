package com.workplace.mail.controller;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.service.MailAnalysisFixtures;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.UnexpectedRollbackException;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/** WP-2391 메일 할 일 제안 API — 목록·담기·할 일 아님. 제안은 저장소로 직접 넣고 이슈 생성은 실제 포트로 돈다. */
@Transactional
class MailTodoControllerTest extends ExternalClientMockedTestBase {

  private static final String BASE = "/api/v1/mail/todo-suggestions";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired EmailContentRepository contentRepo;
  @Autowired MailTodoSuggestionRepository repo;
  @Autowired ProjectService projectService;
  @Autowired AssistantResolver assistantResolver;
  @Autowired IssueIntegrationStatusPort issueStatusPort;
  @Autowired PlatformTransactionManager txManager;

  @BeforeEach
  void noAssistant() {
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
  }

  private String token(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }

  /** 메일 1통을 넣고 그 메일에서 뽑힌 제안 건수만큼 만든다. 반환: 메일 id. */
  private long mail(Box box, MailTodoExtracted... todos) {
    long content = MailAnalysisFixtures.content(dsl, contentRepo, "본문", "스니펫");
    long msg = MailAnalysisFixtures.envelope(dsl, box, content, "a@x.com", box.address(), null);
    repo.insertExtracted(box.userId(), msg, "t-" + msg, List.of(todos));
    return msg;
  }

  private static MailTodoExtracted todo(String title, LocalDate due) {
    return new MailTodoExtracted("MY_TASK", title, due, "이번 주까지 부탁드립니다.");
  }

  private long firstSuggestionId(long userId) {
    return repo.list(userId, "SUGGESTED").get(0).id();
  }

  private String projectOf(long userId) {
    TenantContext.set(1L);
    // 담당자(나)가 활성 멤버여야 이슈를 만들 수 있다.
    TestFixtures.ensureActiveMember(dsl, userId, 1L);
    String key = uniqueProjectKey("MT");
    projectService.create(userId, new CreateProjectRequest(key, "메일 할 일", "x"));
    return key;
  }

  /** 담기가 멤버 아닌 프로젝트 안내(400)로 거절되는지 본다 — 비멤버 TEAM·비멤버 OPEN·없는 키가 같은 응답이어야 한다. */
  private void expectNotMemberProject(Box box, long id, String key) throws Exception {
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(containsString("내가 멤버인 프로젝트에만")));
  }

  private static String acceptBody(String key, String title, String due) {
    return "{\"projectKey\":\""
        + key
        + "\""
        + (title == null ? "" : ",\"title\":\"" + title + "\"")
        + (due == null ? "" : ",\"dueDate\":\"" + due + "\"")
        + "}";
  }

  @Test
  void 목록은_남은_제안과_숫자를_준다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long msg = mail(box, todo("견적서 보내기", null), todo("계약서 검토", LocalDate.of(2026, 12, 20)));

    mvc.perform(get(BASE).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items", hasSize(2)))
        .andExpect(jsonPath("$.suggestedCount").value(2))
        .andExpect(jsonPath("$.defaultProjectKey").value(nullValue()))
        .andExpect(jsonPath("$.items[0].title").value("계약서 검토"))
        .andExpect(
            jsonPath("$.items[0].mailUrl")
                .value(containsString("/mail/" + box.accountId() + "?messageId=" + msg)));
  }

  @Test
  void 담으면_담당_나_마감_근거_메일링크가_든_이슈가_생기고_담음으로_바뀐다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long msg = mail(box, todo("견적서 보내기", LocalDate.of(2026, 12, 20)));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());

    String res =
        mvc.perform(
                post(BASE + "/{id}/accept", id)
                    .header("Authorization", token(box.userId()))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(acceptBody(key, null, null)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.issueKey").value(containsString(key + "-")))
            .andReturn()
            .getResponse()
            .getContentAsString();
    String issueKey = com.jayway.jsonpath.JsonPath.read(res, "$.issueKey");

    var issue =
        dsl.select(ISSUE.ID, ISSUE.TITLE, ISSUE.DUE_DATE, ISSUE.BODY)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(PROJECT.KEY.eq(key))
            .fetchOne();
    assertThat(issue.get(ISSUE.TITLE)).isEqualTo("견적서 보내기");
    assertThat(issue.get(ISSUE.DUE_DATE)).isEqualTo(LocalDate.of(2026, 12, 20));
    assertThat(issue.get(ISSUE.BODY))
        .contains("> 이번 주까지 부탁드립니다.")
        .contains("messageId=" + msg)
        .contains("메일 할 일 제안에서 담음");
    assertThat(
            dsl.select(ISSUE_ASSIGNEE.USER_ID)
                .from(ISSUE_ASSIGNEE)
                .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue.get(ISSUE.ID)))
                .fetch(ISSUE_ASSIGNEE.USER_ID))
        .containsExactly(box.userId());

    mvc.perform(get(BASE).header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)))
        .andExpect(jsonPath("$.suggestedCount").value(0))
        .andExpect(jsonPath("$.defaultProjectKey").value(key));
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].issueKey").value(issueKey));
  }

  @Test
  void 제목과_마감을_고쳐_담을_수_있다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", LocalDate.of(2026, 12, 20)));
    String key = projectOf(box.userId());

    mvc.perform(
            post(BASE + "/{id}/accept", firstSuggestionId(box.userId()))
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, "견적서 수정본 보내기", "2026-12-24")))
        .andExpect(status().isOk());

    var issue =
        dsl.select(ISSUE.TITLE, ISSUE.DUE_DATE)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(PROJECT.KEY.eq(key))
            .fetchOne();
    assertThat(issue.get(ISSUE.TITLE)).isEqualTo("견적서 수정본 보내기");
    assertThat(issue.get(ISSUE.DUE_DATE)).isEqualTo(LocalDate.of(2026, 12, 24));
  }

  @Test
  void clearDueDate_true_로_담으면_마감_없는_이슈가_생긴다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", LocalDate.of(2026, 12, 20)));
    String key = projectOf(box.userId());

    mvc.perform(
            post(BASE + "/{id}/accept", firstSuggestionId(box.userId()))
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"projectKey\":\""
                        + key
                        + "\",\"dueDate\":\"2026-12-24\",\"clearDueDate\":true}"))
        .andExpect(status().isOk());

    var due =
        dsl.select(ISSUE.DUE_DATE)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(PROJECT.KEY.eq(key))
            .fetchOne(ISSUE.DUE_DATE);
    assertThat(due).isNull();
  }

  @Test
  void 근거의_마크다운_제어문자는_이스케이프되어_본문에_들어간다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, new MailTodoExtracted("MY_TASK", "견적서 보내기", null, "![x](http://a/b.png)"));
    String key = projectOf(box.userId());

    mvc.perform(
            post(BASE + "/{id}/accept", firstSuggestionId(box.userId()))
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isOk());

    String desc =
        dsl.select(ISSUE.BODY)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(PROJECT.KEY.eq(key))
            .fetchOne(ISSUE.BODY);
    assertThat(desc).contains("\\!\\[x\\]");
  }

  @Test
  void 이미_담은_제안을_다시_담으면_409() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isOk());

    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("TODO_ALREADY_DECIDED"));
  }

  @Test
  void 버린_제안을_담으면_409() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());
    repo.markDismissed(id);

    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isConflict());
  }

  @Test
  void 할일아님은_DISMISSED_로_바꾼다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    long id = firstSuggestionId(box.userId());

    mvc.perform(post(BASE + "/{id}/dismiss", id).header("Authorization", token(box.userId())))
        .andExpect(status().isNoContent());

    assertThat(repo.countSuggested(box.userId())).isZero();
    mvc.perform(get(BASE).param("status", "DISMISSED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)));
    // 다시 버리면 409
    mvc.perform(post(BASE + "/{id}/dismiss", id).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict());
  }

  @Test
  void 남의_제안은_404() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    long id = firstSuggestionId(box.userId());
    Box other = MailAnalysisFixtures.mailbox(dsl, true);
    String key = projectOf(other.userId());

    mvc.perform(get(BASE).header("Authorization", token(other.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(other.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isNotFound());
    mvc.perform(post(BASE + "/{id}/dismiss", id).header("Authorization", token(other.userId())))
        .andExpect(status().isNotFound());
  }

  @Test
  void 멤버가_아닌_프로젝트로_담으면_실패하고_제안은_남는다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    Box other = MailAnalysisFixtures.mailbox(dsl, true);
    String foreignKey = projectOf(other.userId());
    long id = firstSuggestionId(box.userId());

    expectNotMemberProject(box, id, foreignKey);

    assertThat(repo.countSuggested(box.userId())).isEqualTo(1);
  }

  /** 리뷰 후속(WP-2391): OPEN 프로젝트는 비멤버도 이슈를 만들 수 있지만 담당 = 나·마감은 못 실으므로 담기 전에 400 과 안내 문구로 거른다. */
  @Test
  void 멤버가_아닌_OPEN_프로젝트로_담으면_400_안내와_함께_제안은_남는다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", LocalDate.of(2026, 12, 11)));
    Box other = MailAnalysisFixtures.mailbox(dsl, true);
    TenantContext.set(1L);
    TestFixtures.ensureActiveMember(dsl, other.userId(), 1L);
    TestFixtures.ensureActiveMember(dsl, box.userId(), 1L);
    String openKey = uniqueProjectKey("MO");
    projectService.create(other.userId(), new CreateProjectRequest(openKey, "공개 접수함", "x", "OPEN"));
    long id = firstSuggestionId(box.userId());

    expectNotMemberProject(box, id, openKey);

    assertThat(repo.countSuggested(box.userId())).isEqualTo(1);
  }

  @Test
  void 없는_프로젝트로_담으면_같은_400_안내() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));

    expectNotMemberProject(
        box, firstSuggestionId(box.userId()), "NOPE" + System.nanoTime() % 100000);
  }

  @Test
  void 담은_이슈가_삭제되면_issueKey가_null() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", firstSuggestionId(box.userId()))
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isOk());
    // soft 삭제
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, java.time.OffsetDateTime.now())
        .where(ISSUE.PROJECT_ID.eq(dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key))))
        .execute();

    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].issueKey").value(nullValue()));
  }

  @Test
  void 잘못된_status는_400() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mvc.perform(get(BASE).param("status", "BOGUS").header("Authorization", token(box.userId())))
        .andExpect(status().isBadRequest());
  }

  /** 회신 대기 제안을 담아 이슈를 만들고 자동 완료(닫기+기록)까지 해 둔다. 반환: [제안 id, 이슈 id]. */
  private long[] autoCompleted(Box box) throws Exception {
    long sourceMsg = mail(box, new MailTodoExtracted("AWAITING_REPLY", "답장 기다리기", null, "회신 부탁"));
    long id = firstSuggestionId(box.userId());
    String key = projectOf(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isOk());
    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    long issueId =
        dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).fetchOne(ISSUE.ID);
    java.time.Instant closedAt = java.time.Instant.now().minusSeconds(60);
    var closed = issueStatusPort.closeIfOpen(projectId, issueId, "메일 답장", closedAt).orElseThrow();
    repo.markAutoCompleted(
        id,
        sourceMsg,
        "확인했습니다",
        java.time.OffsetDateTime.ofInstant(closedAt, java.time.ZoneOffset.UTC),
        closed.prevStatusId(),
        closed.doneStatusId());
    return new long[] {id, issueId};
  }

  @Test
  void list_DONE_returns_auto_completed_with_reply_fields() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = autoCompleted(box);

    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(ids[0]))
        .andExpect(jsonPath("$.items[0].replyExcerpt").value("확인했습니다"))
        .andExpect(jsonPath("$.items[0].replyMailUrl").value(containsString("/mail/")))
        .andExpect(jsonPath("$.items[0].autoCompletedAt").isNotEmpty())
        .andExpect(jsonPath("$.items[0].undoable").value(true))
        .andExpect(jsonPath("$.items[0].delayed").value(false));
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
  }

  /**
   * 지연 표시는 이슈가 열려 있는 동안만 — 사람이 직접 닫으면 지연 카드가 사라진다. 리뷰 후속(WP-2395)부터는 닫힌 담은 일이 담은 할 일 목록에서 아예 빠진다.
   */
  @Test
  void delayed_flag_is_hidden_once_issue_is_closed() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, new MailTodoExtracted("AWAITING_REPLY", "답장 기다리기", null, "회신 부탁"));
    long id = firstSuggestionId(box.userId());
    String key = projectOf(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isOk());
    repo.markDelayed(id, java.time.OffsetDateTime.now());
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items[0].delayed").value(true));

    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    long issueId =
        dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).fetchOne(ISSUE.ID);
    issueStatusPort.closeIfOpen(projectId, issueId, "사람", java.time.Instant.now()).orElseThrow();

    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)))
        .andExpect(jsonPath("$.acceptedCount").value(0));
  }

  @Test
  void list_rejects_unknown_status_400() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mvc.perform(get(BASE).param("status", "NOPE").header("Authorization", token(box.userId())))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(containsString("DONE")));
  }

  @Test
  void undo_reopens_issue_and_moves_back_to_ACCEPTED() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = autoCompleted(box);

    mvc.perform(
            post(BASE + "/{id}/undo-complete", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNoContent());

    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].autoCompletedAt").value(nullValue()));
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
    assertThat(
            dsl.select(ISSUE.CLOSED_AT)
                .from(ISSUE)
                .where(ISSUE.ID.eq(ids[1]))
                .fetchOne(ISSUE.CLOSED_AT))
        .isNull();
  }

  @Test
  void undo_409_when_status_changed() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = autoCompleted(box);
    // 사람이 닫은 뒤 상태를 바꾼 이력이 있으면 되돌릴 수 없다.
    dsl.insertInto(com.workplace.jooq.Tables.ISSUE_HISTORY)
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.ISSUE_ID, ids[1])
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.ACTOR_ID, box.userId())
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.FROM_VALUE, "a")
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.TO_VALUE, "b")
        .set(
            com.workplace.jooq.Tables.ISSUE_HISTORY.CREATED_AT,
            java.time.OffsetDateTime.now().plusSeconds(5))
        .execute();

    mvc.perform(
            post(BASE + "/{id}/undo-complete", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이미 상태가 바뀌어 되돌릴 수 없습니다"));
  }

  @Test
  void undo_404_for_other_users() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    Box other = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = autoCompleted(box);

    mvc.perform(
            post(BASE + "/{id}/undo-complete", ids[0])
                .header("Authorization", token(other.userId())))
        .andExpect(status().isNotFound());
  }

  /** 이슈의 프로젝트에서 멤버가 빠졌으면 되돌릴 수 없다 — 다른 없음 경로처럼 404, 이슈는 닫힌 채로 둔다. */
  @Test
  void undo_404_when_no_longer_project_member() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = autoCompleted(box);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(ids[1]))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.deleteFrom(PROJECT_MEMBER)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
        .and(PROJECT_MEMBER.USER_ID.eq(box.userId()))
        .execute();

    mvc.perform(
            post(BASE + "/{id}/undo-complete", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
    assertThat(
            dsl.select(ISSUE.CLOSED_AT)
                .from(ISSUE)
                .where(ISSUE.ID.eq(ids[1]))
                .fetchOne(ISSUE.CLOSED_AT))
        .isNotNull();
    assertThat(repo.list(box.userId(), "DONE")).extracting(r -> r.id()).containsExactly(ids[0]);
  }

  /** 내가 할 일 제안을 담아 이슈를 만들고 「완료된 듯」 표시까지 해 둔다. 반환: [제안 id, 이슈 id]. */
  private long[] likelyDone(Box box) throws Exception {
    return likelyDone(box, "DONE");
  }

  /** {@link #likelyDone(Box)} 와 같되 판정 종류(DONE·CANCELED·DONE_BY_OTHER)를 고른다. */
  private long[] likelyDone(Box box, String kind) throws Exception {
    long msg = mail(box, todo("보고서 제출", null));
    long id = firstSuggestionId(box.userId());
    String key = projectOf(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isOk());
    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    long issueId =
        dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).fetchOne(ISSUE.ID);
    repo.markLikelyDone(id, kind, msg, "제출했습니다", false);
    return new long[] {id, issueId};
  }

  @Test
  void list_done_includesLikelyDoneFields() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);

    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(ids[0]))
        .andExpect(jsonPath("$.items[0].likelyDoneKind").value("DONE"))
        .andExpect(jsonPath("$.items[0].likelyDoneExcerpt").value("제출했습니다"))
        .andExpect(jsonPath("$.items[0].likelyDoneAt").isNotEmpty())
        .andExpect(jsonPath("$.items[0].likelyDoneMailUrl").value(containsString("/mail/")));
  }

  @Test
  void confirmDone_closesIssueAndClearsMark() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.closed").value(true));

    assertThat(
            dsl.select(ISSUE.CLOSED_AT)
                .from(ISSUE)
                .where(ISSUE.ID.eq(ids[1]))
                .fetchOne(ISSUE.CLOSED_AT))
        .isNotNull();
    assertThat(
            dsl.select(com.workplace.jooq.Tables.ISSUE_HISTORY.ACTOR_ID)
                .from(com.workplace.jooq.Tables.ISSUE_HISTORY)
                .where(com.workplace.jooq.Tables.ISSUE_HISTORY.ISSUE_ID.eq(ids[1]))
                .and(com.workplace.jooq.Tables.ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
                .fetch(com.workplace.jooq.Tables.ISSUE_HISTORY.ACTOR_ID))
        .contains(box.userId());
    assertThat(repo.list(box.userId(), "DONE")).isEmpty();
    // 확정한 항목은 닫힌 이슈로 담은 할 일에 돌아오지 않는다 — 되돌린 것처럼 보이지 않게(리뷰 후속)
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)))
        .andExpect(jsonPath("$.acceptedCount").value(0))
        .andExpect(jsonPath("$.doneCount").value(0));
  }

  /** 「취소된 듯」 확정은 이슈를 완료가 아니라 프로젝트 기본 취소 상태로 닫는다 — 취소된 일이 완료로 집계되지 않게(리뷰 후속). */
  @Test
  void confirmDone_canceledKind_closesAsCanceled() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box, "CANCELED");

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.closed").value(true));

    var issue =
        dsl.select(ISSUE.STATUS, ISSUE.STATUS_ID, ISSUE.CLOSED_AT, ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(ids[1]))
            .fetchOne();
    assertThat(issue.get(ISSUE.STATUS)).isEqualTo("CANCELED");
    assertThat(issue.get(ISSUE.STATUS_ID))
        .isEqualTo(
            dsl.select(TestFixtures.defaultStatusId(issue.get(ISSUE.PROJECT_ID), "CANCELED"))
                .fetchOne(0, Long.class));
    assertThat(issue.get(ISSUE.CLOSED_AT)).isNotNull();
  }

  /** 동료 처리(DONE_BY_OTHER) 확정은 완료로 닫는다. */
  @Test
  void confirmDone_doneByOtherKind_closesAsDone() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box, "DONE_BY_OTHER");

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.closed").value(true));

    assertThat(
            dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(ids[1])).fetchOne(ISSUE.STATUS))
        .isEqualTo("DONE");
  }

  /** 「취소된 듯」인데 프로젝트에 취소 범주 상태가 없으면 닫지 못한 것과 같게 409, 이슈·표시는 그대로다(완료로 대신 닫지 않는다). */
  @Test
  void confirmDone_canceledKindWithoutCanceledStatus_409() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box, "CANCELED");
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(ids[1]))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.deleteFrom(com.workplace.jooq.Tables.PROJECT_STATUS)
        .where(com.workplace.jooq.Tables.PROJECT_STATUS.PROJECT_ID.eq(projectId))
        .and(com.workplace.jooq.Tables.PROJECT_STATUS.CATEGORY.eq("CANCELED"))
        .execute();

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이 프로젝트에 취소 상태가 없어 닫지 못했습니다 — 프로젝트 상태 설정을 확인해 주세요"))
        .andExpect(jsonPath("$.errors.code").value("TODO_CONFIRM_NOT_ALLOWED"));

    assertThat(
            dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(ids[1])).fetchOne(ISSUE.STATUS))
        .isEqualTo("TODO");
    assertThat(repo.list(box.userId(), "DONE")).extracting(r -> r.id()).containsExactly(ids[0]);
  }

  @Test
  void confirmDone_issueAlreadyClosed_clearsMarkAnd200ClosedFalse() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(ids[1]))
            .fetchOne(ISSUE.PROJECT_ID);
    issueStatusPort.closeIfOpen(projectId, ids[1], "사람", java.time.Instant.now());

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.closed").value(false));
    // 표시가 지워졌으니 다시 확정하면 404.
    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
  }

  /** 열린 이슈를 닫지 못하면(여기서는 완료 범주 상태가 없음) 409 이고 표시는 남는다 — 「닫았다」고 잘못 알리지 않게. */
  @Test
  void confirmDone_closeFails_409AndKeepsMark() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(ids[1]))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.deleteFrom(com.workplace.jooq.Tables.PROJECT_STATUS)
        .where(com.workplace.jooq.Tables.PROJECT_STATUS.PROJECT_ID.eq(projectId))
        .and(com.workplace.jooq.Tables.PROJECT_STATUS.CATEGORY.eq("DONE"))
        .execute();

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이 프로젝트에 완료 상태가 없어 닫지 못했습니다 — 프로젝트 상태 설정을 확인해 주세요"))
        .andExpect(jsonPath("$.errors.code").value("TODO_CONFIRM_NOT_ALLOWED"));

    assertThat(
            dsl.select(ISSUE.CLOSED_AT)
                .from(ISSUE)
                .where(ISSUE.ID.eq(ids[1]))
                .fetchOne(ISSUE.CLOSED_AT))
        .isNull();
    assertThat(repo.list(box.userId(), "DONE")).extracting(r -> r.id()).containsExactly(ids[0]);
  }

  @Test
  void confirmDone_othersOrUnmarked_404() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    Box other = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0])
                .header("Authorization", token(other.userId())))
        .andExpect(status().isNotFound());
    repo.clearLikelyDone(ids[0]);
    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
  }

  @Test
  void keepOpen_clearsMark_backToAccepted() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);

    mvc.perform(post(BASE + "/{id}/keep-open", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNoContent());

    assertThat(repo.list(box.userId(), "DONE")).isEmpty();
    assertThat(
            dsl.select(ISSUE.CLOSED_AT)
                .from(ISSUE)
                .where(ISSUE.ID.eq(ids[1]))
                .fetchOne(ISSUE.CLOSED_AT))
        .isNull();
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].likelyDoneKind").value(nullValue()));
  }

  /** 표시 뒤 이슈 상태가 바뀌었다 다시 열렸으면 표시는 낡은 것 — 「이슈 상태 변경 이력」을 표시 뒤 시각으로 남긴다. */
  private long[] likelyDoneThenReopened(Box box) throws Exception {
    long[] ids = likelyDone(box);
    dsl.insertInto(com.workplace.jooq.Tables.ISSUE_HISTORY)
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.ISSUE_ID, ids[1])
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.ACTOR_ID, box.userId())
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(com.workplace.jooq.Tables.ISSUE_HISTORY.TO_VALUE, "DONE") // 닫힌 범주로 갔다 다시 열림
        .set(
            com.workplace.jooq.Tables.ISSUE_HISTORY.CREATED_AT,
            java.time.OffsetDateTime.now().plusMinutes(5))
        .execute();
    return ids;
  }

  @Test
  void confirmDone_staleMark_404() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDoneThenReopened(box);

    mvc.perform(
            post(BASE + "/{id}/confirm-done", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
    assertThat(
            dsl.select(ISSUE.CLOSED_AT)
                .from(ISSUE)
                .where(ISSUE.ID.eq(ids[1]))
                .fetchOne(ISSUE.CLOSED_AT))
        .isNull();
  }

  @Test
  void keepOpen_staleMark_404() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDoneThenReopened(box);

    mvc.perform(post(BASE + "/{id}/keep-open", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
  }

  /** 프로젝트에서 빠진 사용자는 「완료된 듯」을 그대로 두기(keep-open)도 404 — confirm-done 과 같다. */
  @Test
  void keepOpen_removedFromProject_404() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(ids[1]))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.deleteFrom(PROJECT_MEMBER)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
        .and(PROJECT_MEMBER.USER_ID.eq(box.userId()))
        .execute();

    mvc.perform(post(BASE + "/{id}/keep-open", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
  }

  @Test
  void keepOpen_unmarked_404() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long[] ids = likelyDone(box);
    repo.clearLikelyDone(ids[0]);

    mvc.perform(post(BASE + "/{id}/keep-open", ids[0]).header("Authorization", token(box.userId())))
        .andExpect(status().isNotFound());
  }

  // ───────── WP-2973 이미 완료 · 완료로 담기 · 되돌리기 ─────────

  private String suggestionStatus(long id) {
    return dsl.select(MAIL_TODO_SUGGESTION.STATUS)
        .from(MAIL_TODO_SUGGESTION)
        .where(MAIL_TODO_SUGGESTION.ID.eq(id))
        .fetchOne(MAIL_TODO_SUGGESTION.STATUS);
  }

  private void complete(Box box, long id) throws Exception {
    mvc.perform(post(BASE + "/{id}/complete", id).header("Authorization", token(box.userId())))
        .andExpect(status().isNoContent());
  }

  /** 완료로 담기(done=true) 요청 본문. */
  private static String acceptDoneBody(String key) {
    return "{\"projectKey\":\"" + key + "\",\"done\":true}";
  }

  /** 프로젝트에 만들어진 유일한 이슈의 키(예: MT123-1). */
  private String issueKeyOf(String key) {
    return key
        + "-"
        + dsl.select(ISSUE.NUMBER)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(PROJECT.KEY.eq(key))
            .fetchOne(ISSUE.NUMBER);
  }

  private long issueCount(String key) {
    return dsl.fetchCount(
        ISSUE,
        ISSUE.PROJECT_ID.eq(
            dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID)));
  }

  @Test
  void 이미_완료하면_COMPLETED_제안수_감소_완료수_증가() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null), todo("계약서 검토", null));
    long id = firstSuggestionId(box.userId());

    complete(box, id);

    var row =
        dsl.select(
                MAIL_TODO_SUGGESTION.STATUS,
                MAIL_TODO_SUGGESTION.ISSUE_ID,
                MAIL_TODO_SUGGESTION.DECIDED_AT)
            .from(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(id))
            .fetchOne();
    assertThat(row.get(MAIL_TODO_SUGGESTION.STATUS)).isEqualTo("COMPLETED");
    assertThat(row.get(MAIL_TODO_SUGGESTION.ISSUE_ID)).isNull();
    assertThat(row.get(MAIL_TODO_SUGGESTION.DECIDED_AT)).isNotNull();

    mvc.perform(get(BASE).header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.suggestedCount").value(1))
        .andExpect(jsonPath("$.doneCount").value(1));
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(id))
        .andExpect(jsonPath("$.items[0].status").value("COMPLETED"))
        .andExpect(jsonPath("$.items[0].decidedAt").isNotEmpty())
        .andExpect(jsonPath("$.items[0].issueKey").value(nullValue()))
        .andExpect(jsonPath("$.doneCount").value(1));
  }

  @Test
  void 이미_완료_되돌리면_SUGGESTED() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    long id = firstSuggestionId(box.userId());
    complete(box, id);

    mvc.perform(post(BASE + "/{id}/reopen", id).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("SUGGESTED"));

    var row =
        dsl.select(MAIL_TODO_SUGGESTION.STATUS, MAIL_TODO_SUGGESTION.DECIDED_AT)
            .from(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(id))
            .fetchOne();
    assertThat(row.get(MAIL_TODO_SUGGESTION.STATUS)).isEqualTo("SUGGESTED");
    assertThat(row.get(MAIL_TODO_SUGGESTION.DECIDED_AT)).isNull();
    mvc.perform(get(BASE).header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(id))
        .andExpect(jsonPath("$.doneCount").value(0));
  }

  @Test
  void 완료로_담기_이슈_완료분류_COMPLETED() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());

    String res =
        mvc.perform(
                post(BASE + "/{id}/accept", id)
                    .header("Authorization", token(box.userId()))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(acceptDoneBody(key)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    String issueKey = com.jayway.jsonpath.JsonPath.read(res, "$.issueKey");

    var issue =
        dsl.select(ISSUE.ID, ISSUE.STATUS)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(PROJECT.KEY.eq(key))
            .fetchOne();
    assertThat(issue.get(ISSUE.STATUS)).isEqualTo("DONE");
    var row =
        dsl.select(MAIL_TODO_SUGGESTION.STATUS, MAIL_TODO_SUGGESTION.ISSUE_ID)
            .from(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(id))
            .fetchOne();
    assertThat(row.get(MAIL_TODO_SUGGESTION.STATUS)).isEqualTo("COMPLETED");
    assertThat(row.get(MAIL_TODO_SUGGESTION.ISSUE_ID)).isEqualTo(issue.get(ISSUE.ID));

    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].status").value("COMPLETED"))
        .andExpect(jsonPath("$.items[0].issueKey").value(issueKey))
        .andExpect(jsonPath("$.defaultProjectKey").value(key));
  }

  @Test
  void 완료로_담기_되돌리면_ACCEPTED_감시후보_아님() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptDoneBody(key)))
        .andExpect(status().isOk());
    long issuesBefore = issueCount(key);

    mvc.perform(post(BASE + "/{id}/reopen", id).header("Authorization", token(box.userId())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("ACCEPTED"));

    var row =
        dsl.select(
                MAIL_TODO_SUGGESTION.STATUS,
                MAIL_TODO_SUGGESTION.ISSUE_ID,
                MAIL_TODO_SUGGESTION.DECIDED_AT)
            .from(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(id))
            .fetchOne();
    assertThat(row.get(MAIL_TODO_SUGGESTION.STATUS)).isEqualTo("ACCEPTED");
    assertThat(row.get(MAIL_TODO_SUGGESTION.ISSUE_ID)).isNotNull(); // 이슈 연결 유지
    assertThat(row.get(MAIL_TODO_SUGGESTION.DECIDED_AT)).isNotNull();
    // 이슈는 건드리지 않는다 — 여전히 완료 분류, 수 불변
    assertThat(
            dsl.select(ISSUE.STATUS)
                .from(ISSUE)
                .where(ISSUE.ID.eq(row.get(MAIL_TODO_SUGGESTION.ISSUE_ID)))
                .fetchOne(ISSUE.STATUS))
        .isEqualTo("DONE");
    assertThat(issueCount(key)).isEqualTo(issuesBefore);
    // 닫힌 이슈라 어느 감시 후보도 아니고 제안 탭에도 없다
    assertThat(repo.listTaskCandidates(0L, Integer.MAX_VALUE))
        .extracting(c -> c.suggestionId())
        .doesNotContain(id);
    assertThat(repo.listWatchCandidates(0L, Integer.MAX_VALUE))
        .extracting(c -> c.suggestionId())
        .doesNotContain(id);
    assertThat(repo.list(box.userId(), "SUGGESTED")).extracting(r -> r.id()).doesNotContain(id);

    // 담은 할 일 탭에는 같은 이슈 키로 보이고 제안·완료 탭에는 없다(이슈가 닫혀 있어도 — 되돌림 표시)
    String issueKey = issueKeyOf(key);
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(id))
        .andExpect(jsonPath("$.items[0].issueKey").value(issueKey))
        .andExpect(jsonPath("$.acceptedCount").value(1))
        .andExpect(jsonPath("$.suggestedCount").value(0))
        .andExpect(jsonPath("$.doneCount").value(0));
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
    mvc.perform(get(BASE).param("status", "SUGGESTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
  }

  /**
   * 되돌린 「완료로 담기」 카드의 닫힌 이슈 예외는 이슈 상태가 바뀌기 전까지만이다(WP-2973 리뷰 후속) — 사람이 이슈를 다시 열었다가 닫으면 일반 규칙(닫은 담은
   * 일은 끝난 일)으로 돌아가 담은 할 일에서 빠진다.
   */
  @Test
  void 완료로_담기_되돌린_뒤_이슈_열었다_닫으면_담은할일에서_빠진다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptDoneBody(key)))
        .andExpect(status().isOk());
    mvc.perform(post(BASE + "/{id}/reopen", id).header("Authorization", token(box.userId())))
        .andExpect(status().isOk());
    // 되돌린 직후에는 닫힌 이슈여도 담은 할 일에 보인다
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.acceptedCount").value(1));

    // 사람이 이슈를 다시 연다(이슈 화면의 상태 변경 — 열림 상태로 되돌린다)
    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    long issueId =
        dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).fetchOne(ISSUE.ID);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "TODO")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "TODO"))
        .setNull(ISSUE.CLOSED_AT)
        .where(ISSUE.ID.eq(issueId))
        .execute();
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)));

    // 다시 닫으면(상태 변경 이력이 되돌린 시각 뒤에 남는다) 일반 규칙으로 돌아가 빠진다
    issueStatusPort.closeIfOpen(projectId, issueId, "사람", java.time.Instant.now()).orElseThrow();
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)))
        .andExpect(jsonPath("$.acceptedCount").value(0))
        .andExpect(jsonPath("$.suggestedCount").value(0));
    mvc.perform(get(BASE).param("status", "SUGGESTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
  }

  /**
   * 「완료로 담기」 행의 이슈를 다른 곳에서 다시 열면(WP-2973 리뷰 후속) 그동안은 「담은 할 일」에 보이고(건수 포함) 완료 탭에서는 빠진다 — 열린 이슈가 메일 할
   * 일 화면 어디에도 없는 구멍을 막는다. 이슈를 다시 닫으면 저장된 상태(COMPLETED)가 그대로라 「직접 완료」로 자동 복귀한다.
   */
  @Test
  void 완료로_담기_이슈를_다시_열면_담은할일에_보이고_닫으면_완료로_돌아간다() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());
    mvc.perform(
            post(BASE + "/{id}/accept", id)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptDoneBody(key)))
        .andExpect(status().isOk());
    String issueKey = issueKeyOf(key);
    // 닫혀 있는 동안은 완료 탭의 직접 완료다
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.doneCount").value(1))
        .andExpect(jsonPath("$.acceptedCount").value(0));

    // 다른 곳(이슈 화면)에서 이슈를 다시 연다
    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    long issueId =
        dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).fetchOne(ISSUE.ID);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "IN_PROGRESS")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "IN_PROGRESS"))
        .setNull(ISSUE.CLOSED_AT)
        .where(ISSUE.ID.eq(issueId))
        .execute();

    // 열린 동안: 담은 할 일에 이슈 키와 함께 보이고(건수 포함) 완료 탭·건수에서는 빠진다. 저장된 상태는 COMPLETED 그대로다.
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(id))
        .andExpect(jsonPath("$.items[0].issueKey").value(issueKey))
        .andExpect(jsonPath("$.acceptedCount").value(1))
        .andExpect(jsonPath("$.doneCount").value(0));
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)))
        .andExpect(jsonPath("$.doneCount").value(0));
    assertThat(suggestionStatus(id)).isEqualTo("COMPLETED");

    // 다시 닫으면 완료 탭의 직접 완료로 돌아간다
    issueStatusPort.closeIfOpen(projectId, issueId, "사람", java.time.Instant.now()).orElseThrow();
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(id))
        .andExpect(jsonPath("$.doneCount").value(1))
        .andExpect(jsonPath("$.acceptedCount").value(0));
    mvc.perform(get(BASE).param("status", "ACCEPTED").header("Authorization", token(box.userId())))
        .andExpect(jsonPath("$.items", hasSize(0)));
  }

  @Test
  void 완료로_담기_완료상태없으면_409_이슈없음() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    String key = projectOf(box.userId());
    long id = firstSuggestionId(box.userId());
    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    dsl.deleteFrom(PROJECT_STATUS)
        .where(PROJECT_STATUS.PROJECT_ID.eq(projectId))
        .and(PROJECT_STATUS.CATEGORY.eq("DONE"))
        .execute();
    long issuesBefore = issueCount(key);

    // 테스트 트랜잭션 안에서는 서비스의 롤백이 곧바로 보이지 않는다 — 세이브포인트(NESTED)로 감싸 서비스 롤백이 그 지점까지만 되돌게 한다.
    var nested = new TransactionTemplate(txManager);
    nested.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    try {
      nested.executeWithoutResult(
          s -> {
            try {
              mvc.perform(
                      post(BASE + "/{id}/accept", id)
                          .header("Authorization", token(box.userId()))
                          .contentType(MediaType.APPLICATION_JSON)
                          .content(acceptDoneBody(key)))
                  .andExpect(status().isConflict())
                  .andExpect(jsonPath("$.errors.code").value("TODO_CONFIRM_NOT_ALLOWED"))
                  .andExpect(jsonPath("$.message").value(containsString("완료 상태가 없어 완료로 담지 못했습니다")))
                  .andExpect(jsonPath("$.message").value(containsString("완료로 담기를 끄세요")));
            } catch (Exception e) {
              throw new IllegalStateException(e);
            }
          });
    } catch (UnexpectedRollbackException expected) {
      // 서비스가 롤백 표시를 남겼다 — 세이브포인트로 되돌려졌다
    }

    // 이슈 생성까지 롤백돼 이슈가 남지 않고 제안은 그대로다
    assertThat(issueCount(key)).isEqualTo(issuesBefore);
    assertThat(suggestionStatus(id)).isEqualTo("SUGGESTED");
  }

  @Test
  void SUGGESTED_아닌_제안_complete_accept_409() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null), todo("계약서 검토", null));
    String key = projectOf(box.userId());
    long completed = firstSuggestionId(box.userId());
    complete(box, completed);

    mvc.perform(
            post(BASE + "/{id}/complete", completed).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("TODO_ALREADY_DECIDED"));
    mvc.perform(
            post(BASE + "/{id}/accept", completed)
                .header("Authorization", token(box.userId()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(acceptBody(key, null, null)))
        .andExpect(status().isConflict());

    long dismissed = firstSuggestionId(box.userId());
    mvc.perform(
            post(BASE + "/{id}/dismiss", dismissed).header("Authorization", token(box.userId())))
        .andExpect(status().isNoContent());
    mvc.perform(
            post(BASE + "/{id}/complete", dismissed).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict());
  }

  @Test
  void COMPLETED_아닌_제안_reopen_409() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    long id = firstSuggestionId(box.userId());

    mvc.perform(post(BASE + "/{id}/reopen", id).header("Authorization", token(box.userId())))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("TODO_ALREADY_DECIDED"));
  }

  @Test
  void 남의_제안_complete_reopen_404() throws Exception {
    Box mine = MailAnalysisFixtures.mailbox(dsl, true);
    Box other = MailAnalysisFixtures.mailbox(dsl, true);
    mail(mine, todo("견적서 보내기", null));
    long id = firstSuggestionId(mine.userId());

    mvc.perform(post(BASE + "/{id}/complete", id).header("Authorization", token(other.userId())))
        .andExpect(status().isNotFound());
    complete(mine, id);
    mvc.perform(post(BASE + "/{id}/reopen", id).header("Authorization", token(other.userId())))
        .andExpect(status().isNotFound());
    assertThat(suggestionStatus(id)).isEqualTo("COMPLETED");
  }

  @Test
  void DISMISSED_와_COMPLETED_는_다른값() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    mail(box, todo("견적서 보내기", null));
    long id = firstSuggestionId(box.userId());
    mvc.perform(post(BASE + "/{id}/dismiss", id).header("Authorization", token(box.userId())))
        .andExpect(status().isNoContent());

    assertThat(suggestionStatus(id)).isEqualTo("DISMISSED");
    for (String tab : List.of("DONE", "SUGGESTED", "ACCEPTED")) {
      mvc.perform(get(BASE).param("status", tab).header("Authorization", token(box.userId())))
          .andExpect(jsonPath("$.items", hasSize(0)));
    }
  }

  @Test
  void COMPLETED_제안은_같은_스레드_재분석해도_다시_제안안됨() throws Exception {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long msg = mail(box, todo("견적서 보내기", null));
    complete(box, firstSuggestionId(box.userId()));

    // 같은 메일 재분석 — 행이 이미 있어(상태 무관) 0
    assertThat(repo.insertExtracted(box.userId(), msg, "t-" + msg, List.of(todo("견적서 보내기", null))))
        .isZero();
    // 같은 스레드의 다른 메일에서 같은 제목 — 정규화 제목이 같아 0
    long content = MailAnalysisFixtures.content(dsl, contentRepo, "본문2", "스니펫2");
    long reply = MailAnalysisFixtures.envelope(dsl, box, content, "a@x.com", box.address(), null);
    assertThat(
            repo.insertExtracted(box.userId(), reply, "t-" + msg, List.of(todo(" 견적서  보내기", null))))
        .isZero();
    assertThat(repo.list(box.userId(), "SUGGESTED")).isEmpty();
  }
}
