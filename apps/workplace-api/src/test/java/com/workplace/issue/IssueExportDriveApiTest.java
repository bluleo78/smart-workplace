package com.workplace.issue;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.endsWith;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.export.IssueExportDriveService;
import com.workplace.issue.export.IssueExportService;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** WP-2315: 이슈 내보내기를 내 드라이브 「내보낸 파일」 폴더에 저장하는 API(POST .../export/drive) 통합 테스트. */
@Transactional
class IssueExportDriveApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueExportService exportService;
  @Autowired ObjectMapper objectMapper;

  /** 프로젝트 저장: 파일이 「내보낸 파일」 폴더에 하나 생기고 응답 필드가 계약대로다. */
  @Test
  void saveProject_createsFileInExportFolder() throws Exception {
    long me = createUser("xd-a");
    String key = uniqueProjectKey("XD");
    var proj = projectService.create(me, new CreateProjectRequest(key, "XD", "x"));
    for (int i = 1; i <= 3; i++) seed(proj.id(), i, "이슈" + i, me);

    String body =
        mvc.perform(
                post("/api/v1/projects/" + key + "/issues/export/drive?format=csv")
                    .header("Authorization", auth(me)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.name", startsWith(key + "-이슈-")))
            .andExpect(jsonPath("$.name", endsWith(".csv")))
            .andExpect(jsonPath("$.count").value(3))
            .andExpect(jsonPath("$.truncated").value(false))
            .andReturn()
            .getResponse()
            .getContentAsString();
    JsonNode j = objectMapper.readTree(body);
    long spaceId = j.get("spaceId").asLong();
    long folderId = j.get("folderId").asLong();
    long fileId = j.get("driveFileId").asLong();
    assertThat(j.get("path").asString())
        .isEqualTo("/drive/spaces/" + spaceId + "?folderId=" + folderId + "&preview=" + fileId);
    assertThat(j.get("url").asString()).endsWith(j.get("path").asString());
    assertThat(
            dsl.select(DRIVE_FOLDER.NAME)
                .from(DRIVE_FOLDER)
                .where(DRIVE_FOLDER.ID.eq(folderId))
                .fetchOne(DRIVE_FOLDER.NAME))
        .isEqualTo(IssueExportDriveService.EXPORT_FOLDER);
    assertThat(dsl.fetchCount(DRIVE_FILE, DRIVE_FILE.FOLDER_ID.eq(folderId))).isEqualTo(1);
  }

  /** 두 번 저장해도 같은 폴더를 재사용한다. */
  @Test
  void saveTwice_sameFolderReused() throws Exception {
    long me = createUser("xd-b");
    String key = uniqueProjectKey("XD");
    projectService.create(me, new CreateProjectRequest(key, "XD", "x"));
    // 요청 필터가 끝나면 테넌트 컨텍스트를 비우므로(테스트 스레드 공유) 두 번째 요청 전에 되돌린다.
    Long tenant = TenantContext.get();
    var first = saveJson("/api/v1/projects/" + key + "/issues/export/drive?format=csv", me);
    TenantContext.set(tenant);
    var second = saveJson("/api/v1/projects/" + key + "/issues/export/drive?format=csv", me);
    assertThat(second.get("folderId").asLong()).isEqualTo(first.get("folderId").asLong());
    // 같은 분에 저장해 이름이 겹쳐도 앞 파일의 새 버전이 아니라 새 파일이어야 한다(열기 링크가 각자의 내용을 가리킴).
    assertThat(second.get("driveFileId").asLong()).isNotEqualTo(first.get("driveFileId").asLong());
    assertThat(second.get("name").asString()).isNotEqualTo(first.get("name").asString());
  }

  /** 번호 붙인 이름 — 확장자 앞에 「 (n)」, 1 이면 그대로. */
  @Test
  void numbered_insertsCounterBeforeExtension() {
    assertThat(IssueExportDriveService.numbered("WP-이슈-20261203-1530.csv", 1))
        .isEqualTo("WP-이슈-20261203-1530.csv");
    assertThat(IssueExportDriveService.numbered("WP-이슈-20261203-1530.csv", 2))
        .isEqualTo("WP-이슈-20261203-1530 (2).csv");
    assertThat(IssueExportDriveService.numbered("noext", 3)).isEqualTo("noext (3)");
  }

  /** 내 작업 저장: 이름 접두와 xlsx 확장자. */
  @Test
  void saveMine_createsFile() throws Exception {
    long me = createUser("xd-c");
    String key = uniqueProjectKey("XD");
    var proj = projectService.create(me, new CreateProjectRequest(key, "XD", "x"));
    seed(proj.id(), 1, "내것", me);
    mvc.perform(
            post("/api/v1/me/issues/export/drive?format=xlsx&assignee=me")
                .header("Authorization", auth(me)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name", startsWith("내-작업-")))
        .andExpect(jsonPath("$.name", endsWith(".xlsx")));
  }

  /** 비구성원은 GET 내보내기와 같은 상태 코드이고 드라이브에 폴더가 생기지 않는다. */
  @Test
  void save_forbiddenProject_noDriveFile() throws Exception {
    long owner = createUser("xd-d");
    long stranger = createUser("xd-e");
    String key = uniqueProjectKey("XD");
    projectService.create(owner, new CreateProjectRequest(key, "XD", "x", "TEAM"));
    int getStatus =
        mvc.perform(
                get("/api/v1/projects/" + key + "/issues/export?format=csv")
                    .header("Authorization", auth(stranger)))
            .andReturn()
            .getResponse()
            .getStatus();
    assertThat(getStatus).isGreaterThanOrEqualTo(400);
    mvc.perform(
            post("/api/v1/projects/" + key + "/issues/export/drive?format=csv")
                .header("Authorization", auth(stranger)))
        .andExpect(status().is(getStatus));
    assertThat(
            dsl.fetchCount(
                DRIVE_FOLDER.join(DRIVE_SPACE).on(DRIVE_SPACE.ID.eq(DRIVE_FOLDER.SPACE_ID)),
                DRIVE_FOLDER
                    .NAME
                    .eq(IssueExportDriveService.EXPORT_FOLDER)
                    .and(DRIVE_SPACE.OWNER_ID.eq(stranger))))
        .isZero();
  }

  /** 상한을 넘으면 count 는 상한, truncated 는 true. */
  @Test
  void save_truncatedFlag() throws Exception {
    long me = createUser("xd-f");
    String key = uniqueProjectKey("XD");
    var proj = projectService.create(me, new CreateProjectRequest(key, "XD", "x"));
    for (int i = 1; i <= 3; i++) seed(proj.id(), i, "이슈" + i, me);
    ReflectionTestUtils.setField(exportService, "limit", 2);
    try {
      mvc.perform(
              post("/api/v1/projects/" + key + "/issues/export/drive?format=csv")
                  .header("Authorization", auth(me)))
          .andExpect(status().isOk())
          .andExpect(jsonPath("$.count").value(2))
          .andExpect(jsonPath("$.truncated").value(true));
    } finally {
      ReflectionTestUtils.setField(exportService, "limit", IssueExportService.LIMIT);
    }
  }

  // ── 헬퍼 ──

  /** 저장 POST 를 보내 응답의 folderId 를 돌려준다. */
  private JsonNode saveJson(String url, long userId) throws Exception {
    String body =
        mvc.perform(post(url).header("Authorization", auth(userId)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return objectMapper.readTree(body);
  }

  private void seed(long projectId, int number, String title, long user) {
    var row =
        IssueSeeds.insert(issueRepository, dsl, projectId, number, title, null, "MID", null, user);
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, row.id())
        .set(ISSUE_ASSIGNEE.USER_ID, user)
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, user)
        .execute();
  }

  private long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .set(USER.KIND, "HUMAN")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    return id;
  }

  private String auth(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }
}
