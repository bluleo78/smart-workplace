package com.workplace.devlink.controller;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2343 프로젝트 개발 연동 설정 API(GET·PATCH /projects/{key}/dev-sync) 테스트 — 행이 없을 때의 기본값, 저장소 연결 여부, 소유자의
 * 부분 변경(다른 값 유지·빈 본문 멱등), 일반 구성원의 변경 거절, 비구성원 거절, 마지막 오류 노출과 토큰 비노출.
 *
 * <p>비공개(TEAM) 프로젝트 하나에 소유자 alice·구성원 bob·비구성원 carol. {@code @Transactional} 이라 끝나면 롤백된다.
 */
@Transactional
class ProjectDevSyncApiTest extends IntegrationTestBase {

  private static final String TOKEN = "glpat-" + "E".repeat(30);

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired DevLinkRepository devLinkRepository;

  private long alice;
  private long bob;
  private long carol;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    alice = user();
    bob = user();
    carol = user();
    key = uniqueProjectKey("DS");
    projectService.create(alice, new CreateProjectRequest(key, "설정", "x"));
    projectService.addMember(alice, key, new AddMemberRequest(bob, "MEMBER"));
    projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
  }

  /** ① 행이 없는 프로젝트는 연결 켬·상태 자동 변경 끔·동기화한 적 없음이고, 저장소가 없으면 connected=false 다. */
  @Test
  void defaults_when_no_row() throws Exception {
    JsonNode body = read(bob);

    assertThat(body.get("connected").asBoolean()).isFalse();
    assertThat(body.get("autoLink").asBoolean()).isTrue();
    assertThat(body.get("autoStatus").asBoolean()).isFalse();
    assertThat(body.get("lastSyncedAt").isNull()).isTrue();
    assertThat(body.get("lastAttemptAt").isNull()).isTrue();
    assertThat(body.get("lastError").isNull()).isTrue();
  }

  /** ② 저장소 주소가 GitLab 으로 읽히면 connected=true, GitHub 이면 false — 자동 연결을 꺼 두어도 영역이 보이게 true 를 유지한다. */
  @Test
  void connected_follows_repository_regardless_of_auto_link() throws Exception {
    setRepository("https://gitlab.example.com/team/repo.git");
    assertThat(read(alice).get("connected").asBoolean()).isTrue();

    patchReq(alice, "{\"autoLink\":false}").andExpect(status().isOk());
    JsonNode off = read(alice);
    assertThat(off.get("autoLink").asBoolean()).isFalse();
    assertThat(off.get("connected").asBoolean()).isTrue();

    setRepository("https://github.com/team/repo.git");
    assertThat(read(alice).get("connected").asBoolean()).isFalse();
  }

  /** ③ 소유자가 autoLink 를 끄면 응답과 다시 읽은 값이 false 이고, autoStatus 만 켜면 autoLink 는 그대로다. */
  @Test
  void owner_updates_partially() throws Exception {
    JsonNode first =
        om.readTree(
            patchReq(alice, "{\"autoLink\":false}")
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
    assertThat(first.get("autoLink").asBoolean()).isFalse();
    assertThat(first.get("autoStatus").asBoolean()).isFalse();
    assertThat(read(bob).get("autoLink").asBoolean()).isFalse();

    patchReq(alice, "{\"autoStatus\":true}").andExpect(status().isOk());

    JsonNode after = read(bob);
    assertThat(after.get("autoLink").asBoolean()).isFalse();
    assertThat(after.get("autoStatus").asBoolean()).isTrue();
  }

  /** ④ 본문의 두 값이 모두 없으면 400 이 아니라 변경 없이 현재 값을 돌려준다. */
  @Test
  void empty_body_returns_current_values() throws Exception {
    patchReq(alice, "{\"autoStatus\":true}").andExpect(status().isOk());

    JsonNode body =
        om.readTree(
            patchReq(alice, "{}")
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());

    assertThat(body.get("autoLink").asBoolean()).isTrue();
    assertThat(body.get("autoStatus").asBoolean()).isTrue();
  }

  /** ⑤ 일반 구성원은 읽을 수만 있고 변경은 403 이다 — 값도 바뀌지 않는다. */
  @Test
  void plain_member_cannot_update() throws Exception {
    patchReq(bob, "{\"autoLink\":false}").andExpect(status().isForbidden());

    assertThat(read(bob).get("autoLink").asBoolean()).isTrue();
  }

  /** ⑥ 비공개 프로젝트의 비구성원은 읽기·변경 모두 없는 프로젝트와 같은 404 다. */
  @Test
  void non_member_is_rejected() throws Exception {
    getReq(carol).andExpect(status().isNotFound());
    patchReq(carol, "{\"autoLink\":false}").andExpect(status().isNotFound());
  }

  /** ⑦ 마지막 오류와 시각은 그대로 실리고, 응답 어디에도 토큰은 없다(저장되는 오류 문구에 토큰이 없다는 전제 — 값 자체를 그대로 싣는다). */
  @Test
  void last_error_is_carried_without_token() throws Exception {
    Instant synced = Instant.parse("2026-12-04T03:00:00Z");
    Instant attempt = Instant.parse("2026-12-04T03:02:00Z");
    devLinkRepository.upsertSync(projectId, synced, attempt, "GitLab 401 인증 실패", null);

    String raw =
        getReq(bob).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    JsonNode body = om.readTree(raw);

    assertThat(body.get("lastError").asString()).isEqualTo("GitLab 401 인증 실패");
    assertThat(Instant.parse(body.get("lastSyncedAt").asString())).isEqualTo(synced);
    assertThat(Instant.parse(body.get("lastAttemptAt").asString())).isEqualTo(attempt);
    assertThat(raw).doesNotContain(TOKEN);
  }

  // ---- 시드·요청 도우미 ----

  private long user() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private void setRepository(String url) {
    dsl.update(PROJECT).set(PROJECT.REPOSITORY_URL, url).where(PROJECT.ID.eq(projectId)).execute();
  }

  private JsonNode read(long caller) throws Exception {
    return om.readTree(
        getReq(caller).andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
  }

  private ResultActions getReq(long caller) throws Exception {
    ResultActions r =
        mvc.perform(
            get("/api/v1/projects/" + key + "/dev-sync")
                .header("Authorization", bearer(caller))
                .contentType(MediaType.APPLICATION_JSON));
    TenantContext.set(1L);
    return r;
  }

  private ResultActions patchReq(long caller, String json) throws Exception {
    ResultActions r =
        mvc.perform(
            patch("/api/v1/projects/" + key + "/dev-sync")
                .header("Authorization", bearer(caller))
                .contentType(MediaType.APPLICATION_JSON)
                .content(json));
    TenantContext.set(1L);
    return r;
  }

  private String bearer(long caller) {
    return "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L);
  }
}
