package com.workplace.mail.controller;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.PROJECT;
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
import org.springframework.transaction.annotation.Transactional;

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
    mvc.perform(get(BASE).param("status", "DONE").header("Authorization", token(box.userId())))
        .andExpect(status().isBadRequest());
  }
}
