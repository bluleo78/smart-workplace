package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.jooq.tables.records.AuditLogRecord;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareAccess;
import com.workplace.wiki.service.WikiSpaceService;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 노트 팀 스페이스 이름 바꾸기(WP-2271) — {@code PATCH /api/v1/wiki/spaces/{id}}.
 *
 * <ul>
 *   <li>OWNER 만(편집자 403, 비멤버 404), TEAM·프로젝트 공간 아님만(개인·프로젝트 공간 400)
 *   <li>이름 규칙은 만들기와 같다 — 앞뒤 공백 다듬기, 빈 이름·255자 초과 400, 내가 볼 수 있는 팀 스페이스와 겹치면 409
 *   <li>같은 이름이면 쓰기·감사 없이 그대로(멱등). 바꾸면 감사 {@code WIKI_SPACE_RENAMED}(old/new) 한 줄
 *   <li>페이지 id·공유 링크 토큰은 그대로라 바꾼 뒤에도 같은 주소로 열린다
 * </ul>
 *
 * <p>@Transactional: MockMvc 요청이 테스트 트랜잭션에 합류해 시드를 보고 끝나면 롤백된다. 액션·리소스 값은 문자열로 적어 구현 상수와 독립적으로 본다.
 */
@Transactional
class WikiSpaceRenameTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ObjectMapper om;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired ProjectService projectService;

  private long ownerId;
  private long spaceId;
  private String oldName;

  /** 매 테스트마다 OWNER 한 명과 그 사람의 팀 스페이스 하나 — 이름은 다른 테스트와 겹치지 않게 UUID 를 붙인다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = human();
    oldName = "이름변경-" + UUID.randomUUID();
    spaceId = spaceService.createTeamSpace(ownerId, oldName).id();
  }

  // ── 성공·감사 ──

  /** OWNER 가 바꾸면 200 + 새 이름 응답, DB 이름이 바뀌고 감사 로그에 old/new 가 한 줄 남는다. */
  @Test
  void rename_byOwner_updatesNameAndAudits() throws Exception {
    String newName = "새 이름-" + UUID.randomUUID();
    rename(spaceId, newName, ownerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(spaceId))
        .andExpect(jsonPath("$.name").value(newName))
        .andExpect(jsonPath("$.type").value("TEAM"))
        .andExpect(jsonPath("$.role").value("OWNER"));

    assertThat(dbName(spaceId)).isEqualTo(newName);
    List<AuditLogRecord> rows = audits(spaceId);
    assertThat(rows).hasSize(1);
    AuditLogRecord row = rows.get(0);
    assertThat(row.getUserId()).isEqualTo(ownerId);
    var meta = om.readTree(row.getMetadata().data());
    assertThat(meta.get("oldName").asString()).isEqualTo(oldName);
    assertThat(meta.get("newName").asString()).isEqualTo(newName);
  }

  // ── 권한 ──

  /** 편집자는 403 — 이름은 OWNER 만 바꾼다. */
  @Test
  void rename_byEditor_is403() throws Exception {
    long editorId = human();
    spaceService.addMember(ownerId, spaceId, editorId, "EDITOR");
    rename(spaceId, "편집자가 바꿈", editorId).andExpect(status().isForbidden());
    assertThat(dbName(spaceId)).isEqualTo(oldName);
  }

  /** 비멤버는 404 — 볼 수 없는 스페이스는 존재도 드러내지 않는다. */
  @Test
  void rename_byNonMember_is404() throws Exception {
    long strangerId = human();
    rename(spaceId, "남이 바꿈", strangerId).andExpect(status().isNotFound());
    assertThat(dbName(spaceId)).isEqualTo(oldName);
  }

  // ── 종류 ──

  /** 개인 스페이스는 400 「개인 스페이스는 이름을 바꿀 수 없습니다」. */
  @Test
  void rename_personalSpace_is400() throws Exception {
    long personalId = spaceService.ensurePersonalSpace(ownerId).id();
    rename(personalId, "내 노트 2", ownerId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("개인 스페이스는 이름을 바꿀 수 없습니다"));
    assertThat(dbName(personalId)).isEqualTo("내 노트");
  }

  /** 프로젝트 노트 공간은 OWNER 라도 400 — 이름은 프로젝트 이름을 따라간다. */
  @Test
  void rename_projectNoteSpace_is400() throws Exception {
    String projectName = "이름변경P-" + UUID.randomUUID().toString().substring(0, 8);
    ProjectResponse p =
        projectService.create(
            ownerId, new CreateProjectRequest(uniqueProjectKey("RN"), projectName, null, "TEAM"));
    TenantContext.set(1L);
    long projectSpaceId =
        dsl.select(WIKI_SPACE.ID)
            .from(WIKI_SPACE)
            .where(WIKI_SPACE.LINKED_PROJECT_ID.eq(p.id()))
            .fetchOne(WIKI_SPACE.ID);
    rename(projectSpaceId, "다른 이름", ownerId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(containsString("프로젝트 이름을 따라갑니다")));
    assertThat(dbName(projectSpaceId)).isEqualTo(projectName);
  }

  // ── 이름 규칙 ──

  /** 내가 볼 수 있는 다른 팀 스페이스와 같은 이름(대소문자 무시)이면 409. */
  @Test
  void rename_duplicateVisibleTeamSpace_is409() throws Exception {
    String taken = "Taken-" + UUID.randomUUID();
    spaceService.createTeamSpace(ownerId, taken);
    rename(spaceId, taken.toLowerCase(), ownerId)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value(containsString("이미 존재하는 스페이스 이름입니다")));
    assertThat(dbName(spaceId)).isEqualTo(oldName);
  }

  /** 내가 멤버가 아닌(볼 수 없는) 스페이스의 이름은 써도 된다 — 거절하면 남의 비공개 스페이스가 드러난다. */
  @Test
  void rename_nameOfInvisibleSpace_isAllowed() throws Exception {
    long otherId = human();
    String hidden = "숨은-" + UUID.randomUUID();
    spaceService.createTeamSpace(otherId, hidden);
    rename(spaceId, hidden, ownerId).andExpect(status().isOk());
    assertThat(dbName(spaceId)).isEqualTo(hidden);
  }

  /** 공백만이면 400(만들기와 같은 문구). */
  @Test
  void rename_blank_is400() throws Exception {
    rename(spaceId, "   ", ownerId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("스페이스 이름을 입력해 주세요"));
    assertThat(dbName(spaceId)).isEqualTo(oldName);
  }

  /** 256자는 400. */
  @Test
  void rename_256chars_is400() throws Exception {
    rename(spaceId, "가".repeat(256), ownerId).andExpect(status().isBadRequest());
    assertThat(dbName(spaceId)).isEqualTo(oldName);
  }

  /** 255자는 받는다. */
  @Test
  void rename_255chars_ok() throws Exception {
    String name = "나".repeat(254) + UUID.randomUUID().toString().charAt(0);
    rename(spaceId, name, ownerId).andExpect(status().isOk());
    assertThat(dbName(spaceId)).isEqualTo(name);
  }

  /** 앞뒤 공백을 다듬어 저장한다. */
  @Test
  void rename_trimsName() throws Exception {
    String name = "새 이름-" + UUID.randomUUID();
    rename(spaceId, "  " + name + "  ", ownerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value(name));
    assertThat(dbName(spaceId)).isEqualTo(name);
  }

  /** 다듬은 이름이 지금 이름과 같으면 200 이지만 쓰기·감사가 없다(멱등). */
  @Test
  void rename_sameNormalizedName_isNoop() throws Exception {
    rename(spaceId, "  " + oldName + "  ", ownerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value(oldName));
    assertThat(dbName(spaceId)).isEqualTo(oldName);
    assertThat(audits(spaceId)).isEmpty();
  }

  // ── 바뀌지 않는 것 ──

  /** 이름을 바꿔도 페이지 id 와 공유 링크 토큰은 그대로 — 바꾼 뒤 같은 id·토큰으로 열린다. */
  @Test
  void rename_keepsPagesAndShareLinks() throws Exception {
    long pageId = pageService.create(ownerId, spaceId, new CreatePageRequest(null, "문서")).id();
    TenantContext.set(1L);
    String token = share(pageId);
    long strangerId = human();

    rename(spaceId, "바뀐 이름-" + UUID.randomUUID(), ownerId).andExpect(status().isOk());

    call(get("/api/v1/wiki/spaces/" + spaceId + "/pages"), ownerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(pageId));
    MockHttpServletRequestBuilder viaShare =
        get("/api/v1/wiki/pages/" + pageId).header(WikiShareAccess.HEADER, token);
    call(viaShare, strangerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.title").value("문서"));
  }

  // ── 도우미 ──

  private ResultActions rename(long id, String name, long userId) throws Exception {
    return call(
        patch("/api/v1/wiki/spaces/" + id)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", name))),
        userId);
  }

  /** 사용자 JWT(테넌트 1)로 요청하고 테넌트 컨텍스트를 1 로 되돌린다(요청 처리가 비우므로 이어지는 DB 단언이 RLS 에 가리지 않게). */
  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L));
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    grantUserRole(id);
    return id;
  }

  private String dbName(long id) {
    return dsl.select(WIKI_SPACE.NAME)
        .from(WIKI_SPACE)
        .where(WIKI_SPACE.ID.eq(id))
        .fetchOne(WIKI_SPACE.NAME);
  }

  /** 이 스페이스의 이름 변경 감사 로그. */
  private List<AuditLogRecord> audits(long id) {
    return dsl.selectFrom(AUDIT_LOG)
        .where(AUDIT_LOG.ACTION_TYPE.eq("WIKI_SPACE_RENAMED"))
        .and(AUDIT_LOG.RESOURCE.eq("wiki_space"))
        .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(id)))
        .fetch();
  }

  /** 워크스페이스 공유(보기) 한 건을 직접 넣고 토큰을 돌려준다 — WikiShareAccessTest 와 같은 방식(공유 API 의 기록·감사는 여기 관심 밖). */
  private String share(long pageId) {
    String token = "wsh_test" + UUID.randomUUID().toString().replace("-", "");
    long pageSpace =
        dsl.select(WIKI_PAGE.SPACE_ID)
            .from(WIKI_PAGE)
            .where(WIKI_PAGE.ID.eq(pageId))
            .fetchOne(0, Long.class);
    dsl.insertInto(WIKI_PAGE_SHARE)
        .set(WIKI_PAGE_SHARE.PAGE_ID, pageId)
        .set(WIKI_PAGE_SHARE.SPACE_ID, pageSpace)
        .set(WIKI_PAGE_SHARE.TOKEN, token)
        .set(WIKI_PAGE_SHARE.AUDIENCE, "WORKSPACE")
        .set(WIKI_PAGE_SHARE.PERMISSION, "VIEW")
        .set(WIKI_PAGE_SHARE.INCLUDE_CHILDREN, false)
        .set(WIKI_PAGE_SHARE.CREATED_BY, ownerId)
        .execute();
    return token;
  }
}
