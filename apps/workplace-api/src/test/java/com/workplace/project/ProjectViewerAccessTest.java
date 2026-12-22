package com.workplace.project;

import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.support.ProjectDepartmentFixtures.addToDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.attachDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.department;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.service.SharedMemorySpaces;
import com.workplace.home.service.SharedSpace.SpaceKey;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.CreateIssueWorklogRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.SaveIssueTemplateRequest;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.service.IssueTemplateService;
import com.workplace.issue.service.IssueWorklogService;
import com.workplace.label.dto.CreateLabelRequest;
import com.workplace.label.service.LabelService;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * 보기 전용(VIEWER) 멤버의 가드를 거치지 않는 쓰기·읽기 진입점 통합 테스트(WP-3065 Task 2).
 *
 * <p>무엇을·왜: 멤버 검사({@code assertMember})가 VIEWER 를 막는 것과 별개로, 역할 문자열을 직접 보는 곳(라벨·템플릿·작업 기록의 만든 사람
 * 판정, 이슈 가져가기, 공유 메모리 추가 등)과 읽기여야 하는 진입점(저장된 뷰·사이클 진행률·개발 연동 설정)이 VIEWER 에게 올바르게 닫히고 열리는지를 HTTP
 * 경계까지 통과시켜 고정한다.
 */
@Transactional
class ProjectViewerAccessTest extends IntegrationTestBase {

  @Autowired MockMvc mockMvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired IssueService issueService;
  @Autowired LabelService labelService;
  @Autowired IssueTemplateService templateService;
  @Autowired IssueWorklogService worklogService;
  @Autowired SharedMemorySpaces sharedSpaces;

  private long owner;
  private long viewer;
  private ProjectResponse team;
  private int issueNo;
  private long issueId;
  private int issueVersion;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    owner = human();
    viewer = human();
    team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VA"), "팀", null, "TEAM"));
    memberRepository.insert(team.id(), viewer, "VIEWER");
    IssueResponse issue = newIssue(owner, team.key());
    issueNo = issue.number();
    issueId = issue.id();
    issueVersion = issue.version();
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  /** 기본 권한(USER 역할·테넌트 멤버십)을 가진 사람 — 컨트롤러의 @RequirePermission 을 지난다. */
  private long human() {
    long id = TestFixtures.createHuman(dsl);
    grantUserRole(id);
    return withMembership(id);
  }

  private IssueResponse newIssue(long caller, String key) {
    return issueService.create(
        caller, key, new CreateIssueRequest("제목", null, "MID", null, null, null, null, null));
  }

  private String bearer(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }

  private ResultActions call(
      org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder b,
      long as,
      String json)
      throws Exception {
    b.header("Authorization", bearer(as));
    if (json != null) b.contentType(MediaType.APPLICATION_JSON).content(json);
    return mockMvc.perform(b);
  }

  private String issuePath() {
    return "/api/v1/projects/" + team.key() + "/issues/" + issueNo;
  }

  /** 프로젝트 기본 유형(TASK) id — 템플릿은 유형이 필수다. */
  private long taskTypeId() {
    return dsl.select(ISSUE_TYPE_DEF.ID)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(team.id()).and(ISSUE_TYPE_DEF.NAME.eq("TASK")))
        .fetchSingle(ISSUE_TYPE_DEF.ID);
  }

  private void setRole(long projectId, long userId, String role) {
    dsl.update(PROJECT_MEMBER)
        .set(PROJECT_MEMBER.ROLE, role)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
        .and(PROJECT_MEMBER.USER_ID.eq(userId))
        .execute();
  }

  @Test
  @DisplayName("VIEWER 는 이슈 생성·제목 수정·상태 변경·담당자 변경·삭제가 403")
  void issueWritesForbidden() throws Exception {
    call(post("/api/v1/projects/" + team.key() + "/issues"), viewer, "{\"title\":\"x\"}")
        .andExpect(status().isForbidden());
    call(patch(issuePath()), viewer, "{\"title\":\"y\"}").andExpect(status().isForbidden());
    call(patch(issuePath() + "/status"), viewer, "{\"status\":\"DONE\"}")
        .andExpect(status().isForbidden());
    call(put(issuePath() + "/assignees"), viewer, "{\"userIds\":[" + viewer + "]}")
        .andExpect(status().isForbidden());
    call(delete(issuePath()), viewer, null).andExpect(status().isForbidden());
  }

  @Test
  @DisplayName("VIEWER 는 라벨 생성·워크플로우 시작·가져가기·댓글·이슈 챗 글쓰기가 403")
  void otherWritesForbidden() throws Exception {
    call(
            post("/api/v1/projects/" + team.key() + "/labels"),
            viewer,
            "{\"name\":\"l\",\"colorToken\":\"RED\"}")
        .andExpect(status().isForbidden());
    call(post("/api/v1/issues/" + issueId + "/workflow/start"), viewer, "{\"workflowId\":1}")
        .andExpect(status().isForbidden());
    call(post(issuePath() + "/claim"), viewer, "{\"queueLabel\":\"q\"}")
        .andExpect(status().isForbidden());
    call(post("/api/v1/issues/" + issueId + "/comments"), viewer, "{\"body\":\"hi\"}")
        .andExpect(status().isForbidden());

    // 이슈 챗: 스레드는 읽을 수 있지만(canPost=false) 글쓰기는 막힌다.
    String thread =
        call(get(issuePath() + "/chat/thread"), viewer, null)
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.canPost").value(false))
            .andReturn()
            .getResponse()
            .getContentAsString();
    long threadId = ((Number) JsonPath.read(thread, "$.threadId")).longValue();
    call(post("/api/v1/chat/threads/" + threadId + "/messages"), viewer, "{\"body\":\"hi\"}")
        .andExpect(status().isForbidden());
  }

  @Test
  @DisplayName("MEMBER 때 만든 라벨·템플릿·작업 기록은 VIEWER 로 강등되면 수정할 수 없다")
  void demotedCreatorCannotEditOwn() throws Exception {
    setRole(team.id(), viewer, "MEMBER");
    long labelId =
        labelService.create(viewer, team.key(), new CreateLabelRequest("내라벨", "RED")).id();
    long templateId =
        templateService
            .create(
                viewer,
                team.key(),
                new SaveIssueTemplateRequest(taskTypeId(), "내템플릿", "b", null, null, null))
            .id();
    long worklogId =
        worklogService
            .add(
                viewer,
                team.key(),
                issueNo,
                new CreateIssueWorklogRequest(LocalDate.now(), 10, null, null))
            .id();
    setRole(team.id(), viewer, "VIEWER");

    call(
            patch("/api/v1/projects/" + team.key() + "/labels/" + labelId),
            viewer,
            "{\"name\":\"n\",\"colorToken\":\"RED\"}")
        .andExpect(status().isForbidden());
    call(
            patch("/api/v1/projects/" + team.key() + "/issue-templates/" + templateId),
            viewer,
            "{\"name\":\"n\"}")
        .andExpect(status().isForbidden());
    call(patch(issuePath() + "/worklogs/" + worklogId), viewer, "{\"note\":\"n\"}")
        .andExpect(status().isForbidden());
    // 목록 플래그도 같은 규칙 — 수정·삭제 가능 표시가 거짓이어야 한다.
    call(get("/api/v1/projects/" + team.key() + "/labels"), viewer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].viewerCanManage").value(false));
    call(get("/api/v1/projects/" + team.key() + "/issue-templates"), viewer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].viewerCanManage").value(false));
    call(get(issuePath() + "/worklogs"), viewer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].canEdit").value(false))
        .andExpect(jsonPath("$[0].canDelete").value(false));
  }

  @Test
  @DisplayName("VIEWER 는 저장된 뷰·사이클 진행률·개발 연동 설정·이슈 상세·알림을 읽는다")
  void readsAllowed() throws Exception {
    call(get("/api/v1/projects/" + team.key() + "/saved-views"), viewer, null)
        .andExpect(status().isOk());
    call(get("/api/v1/projects/" + team.key() + "/cycles/progress"), viewer, null)
        .andExpect(status().isOk());
    call(get("/api/v1/projects/" + team.key() + "/dev-sync"), viewer, null)
        .andExpect(status().isOk());
    call(get(issuePath()), viewer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.viewerCanEditContent").value(false))
        .andExpect(jsonPath("$.viewerCanEditWorkflow").value(false))
        .andExpect(jsonPath("$.viewerCanDelete").value(false))
        .andExpect(jsonPath("$.viewerCanComment").value(false));
    call(get("/api/v1/notifications"), viewer, null).andExpect(status().isOk());
  }

  @Test
  @DisplayName("프로젝트 응답은 viewerRole=VIEWER, viewerIsMember=false")
  void projectResponseFlags() throws Exception {
    call(get("/api/v1/projects/" + team.key()), viewer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.viewerRole").value("VIEWER"))
        .andExpect(jsonPath("$.viewerIsMember").value(false));
  }

  @Test
  @DisplayName("접수함(OPEN) VIEWER 는 이슈 접수·자기 이슈 제목 수정이 되고 남의 이슈는 403")
  void openProjectViewerIsNoNarrowerThanNonMember() throws Exception {
    ProjectResponse open =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VO"), "접수함", null, "OPEN"));
    memberRepository.insert(open.id(), viewer, "VIEWER");
    IssueResponse others = newIssue(owner, open.key());

    call(post("/api/v1/projects/" + open.key() + "/issues"), viewer, "{\"title\":\"접수\"}")
        .andExpect(status().is2xxSuccessful());
    IssueResponse mine = newIssue(viewer, open.key());
    call(
            patch("/api/v1/projects/" + open.key() + "/issues/" + mine.number()),
            viewer,
            "{\"title\":\"수정\",\"version\":" + mine.version() + "}")
        .andExpect(status().isOk());
    call(
            patch("/api/v1/projects/" + open.key() + "/issues/" + others.number()),
            viewer,
            "{\"title\":\"수정\"}")
        .andExpect(status().isForbidden());
  }

  @Test
  @DisplayName("멤버 때 올린 손대지 않은 이슈도 VIEWER 로 강등되면 삭제 403·viewerCanDelete=false")
  void demotedReporterCannotDeleteOwnUntouched() throws Exception {
    long reporter = human();
    memberRepository.insert(team.id(), reporter, "MEMBER");
    IssueResponse mine = newIssue(reporter, team.key());
    String path = "/api/v1/projects/" + team.key() + "/issues/" + mine.number();
    setRole(team.id(), reporter, "VIEWER");

    call(get(path), reporter, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.viewerCanDelete").value(false));
    call(delete(path), reporter, null).andExpect(status().isForbidden());
  }

  @Test
  @DisplayName("접수함(OPEN) 은 강등된 VIEWER 제보자도 비멤버처럼 손대지 않은 자기 이슈를 지운다")
  void openDemotedReporterKeepsNonMemberDelete() throws Exception {
    ProjectResponse open =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VD"), "접수함", null, "OPEN"));
    memberRepository.insert(open.id(), viewer, "VIEWER");
    IssueResponse mine = newIssue(viewer, open.key());
    String path = "/api/v1/projects/" + open.key() + "/issues/" + mine.number();

    call(get(path), viewer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.viewerCanDelete").value(true));
    call(delete(path), viewer, null).andExpect(status().is2xxSuccessful());
  }

  @Test
  @DisplayName("ADMIN 을 VIEWER 로 넣어도 이슈 생성·수정이 된다(우회가 먼저)")
  void adminViewerStillWrites() throws Exception {
    long admin = human();
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    memberRepository.insert(team.id(), admin, "VIEWER");
    call(post("/api/v1/projects/" + team.key() + "/issues"), admin, "{\"title\":\"a\"}")
        .andExpect(status().is2xxSuccessful());
    call(patch(issuePath()), admin, "{\"title\":\"b\",\"version\":" + issueVersion + "}")
        .andExpect(status().isOk());
  }

  @Test
  @DisplayName("ADMIN 을 VIEWER 로 넣으면 가져가기는 403 이고 문구는 「보기 전용 멤버는 담당자가 될 수 없습니다」(WP-3065 리뷰 후속)")
  void adminViewerClaimSaysViewer() throws Exception {
    long admin = human();
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    memberRepository.insert(team.id(), admin, "VIEWER");
    call(post(issuePath() + "/claim"), admin, "{\"queueLabel\":\"q\"}")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value("보기 전용 멤버는 담당자가 될 수 없습니다"));
  }

  @Test
  @DisplayName("공유 메모리 프로젝트 공간: VIEWER 는 읽기만 되고 추가는 안 된다")
  void sharedMemoryViewerReadsButCannotAdd() {
    var a = sharedSpaces.access(viewer, SpaceKey.of("PROJECT", team.id())).orElseThrow();
    assertThat(a.canRead()).isTrue();
    assertThat(a.canAdd()).isFalse();
    assertThat(a.canManage()).isFalse();
  }

  /** 조직(부서) 경유 역할의 이슈 쓰기 가부 — 이슈 생성 상태 코드로 본다(VIEWER 403, MEMBER 200). */
  private ResultActions createIssueAs(long user) throws Exception {
    return call(post("/api/v1/projects/" + team.key() + "/issues"), user, "{\"title\":\"x\"}");
  }

  @Test
  @DisplayName("조직 보기 전용으로만 걸린 사람은 읽기만 되고 이슈 생성·수정은 403(WP-3225)")
  void departmentViewerOnly_canReadButNotWrite() throws Exception {
    long person = human();
    long dept = department(dsl, "보기조직", null);
    addToDepartment(dsl, dept, person);
    attachDepartment(dsl, team.id(), dept, "VIEWER");

    call(get("/api/v1/projects/" + team.key() + "/issues"), person, null)
        .andExpect(status().isOk());
    call(get("/api/v1/projects/" + team.key()), person, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.viewerRole").value("VIEWER"))
        .andExpect(jsonPath("$.viewerIsMember").value(false));
    createIssueAs(person).andExpect(status().isForbidden());
    call(patch(issuePath()), person, "{\"title\":\"y\",\"version\":" + issueVersion + "}")
        .andExpect(status().isForbidden());
    // 프로젝트 목록의 내 역할(findRolesByProjects)도 같은 판정이다.
    assertThat(projectService.queryProjects(person, 0, 200).content())
        .filteredOn(p -> p.id().equals(team.id()))
        .singleElement()
        .satisfies(p -> assertThat(p.viewerRole()).isEqualTo("VIEWER"));
    // 공유 메모리 프로젝트 공간(readableProjects)도 읽기만 된다.
    var a = sharedSpaces.access(person, SpaceKey.of("PROJECT", team.id())).orElseThrow();
    assertThat(a.canRead()).isTrue();
    assertThat(a.canAdd()).isFalse();
  }

  @Test
  @DisplayName("보기 전용 상위 조직 + 멤버 하위 조직에 함께 걸리면 MEMBER — 이슈 생성 200(WP-3225)")
  void viewerAndMemberDepartments_isMember() throws Exception {
    long person = human();
    long parent = department(dsl, "상위조직", null);
    long child = department(dsl, "하위조직", parent);
    addToDepartment(dsl, child, person);
    attachDepartment(dsl, team.id(), parent, "VIEWER");
    attachDepartment(dsl, team.id(), child, "MEMBER");

    createIssueAs(person).andExpect(status().isOk());
    call(get("/api/v1/projects/" + team.key()), person, null)
        .andExpect(jsonPath("$.viewerRole").value("MEMBER"));
    assertThat(projectService.queryProjects(person, 0, 200).content())
        .filteredOn(p -> p.id().equals(team.id()))
        .singleElement()
        .satisfies(p -> assertThat(p.viewerRole()).isEqualTo("MEMBER"));
    assertThat(
            sharedSpaces.access(person, SpaceKey.of("PROJECT", team.id())).orElseThrow().canAdd())
        .isTrue();
  }

  @Test
  @DisplayName("직접 VIEWER 는 멤버 조직에 걸려도 VIEWER — 직접 행이 이긴다(WP-3225 완료 기준 7)")
  void directViewerWithMemberDepartment_isViewer() throws Exception {
    long dept = department(dsl, "멤버조직", null);
    addToDepartment(dsl, dept, viewer);
    attachDepartment(dsl, team.id(), dept, "MEMBER");

    createIssueAs(viewer).andExpect(status().isForbidden());
    call(get("/api/v1/projects/" + team.key()), viewer, null)
        .andExpect(jsonPath("$.viewerRole").value("VIEWER"));
  }

  @Test
  @DisplayName("직접 MEMBER 는 보기 전용 조직에 걸려도 MEMBER — 직접 행이 이긴다(WP-3225 완료 기준 7)")
  void directMemberWithViewerDepartment_isMember() throws Exception {
    long person = human();
    memberRepository.insert(team.id(), person, "MEMBER");
    long dept = department(dsl, "보기조직", null);
    addToDepartment(dsl, dept, person);
    attachDepartment(dsl, team.id(), dept, "VIEWER");

    createIssueAs(person).andExpect(status().isOk());
    call(get("/api/v1/projects/" + team.key()), person, null)
        .andExpect(jsonPath("$.viewerRole").value("MEMBER"));
  }

  @Test
  @DisplayName("보기 전용 조직에 나중에 들어온 사람도 VIEWER — 소속은 판정 때마다 다시 본다(WP-3225 완료 기준 8)")
  void laterJoinedDepartmentMember_isViewer() throws Exception {
    long dept = department(dsl, "보기조직", null);
    attachDepartment(dsl, team.id(), dept, "VIEWER");
    long newcomer = human();
    addToDepartment(dsl, dept, newcomer);

    call(get("/api/v1/projects/" + team.key()), newcomer, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.viewerRole").value("VIEWER"));
    createIssueAs(newcomer).andExpect(status().isForbidden());
  }
}
