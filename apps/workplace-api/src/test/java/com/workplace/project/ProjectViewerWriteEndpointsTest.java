package com.workplace.project;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.ProjectDepartmentFixtures.addToDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.attachDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.department;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateCommentRequest;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.CreateIssueWorklogRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.service.IssueAttachmentService;
import com.workplace.issue.service.IssueCommentService;
import com.workplace.issue.service.IssueDriveLinkService;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.service.IssueWorklogService;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.MethodParameter;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * 보기 전용(VIEWER) 멤버로 프로젝트 데이터 쓰기 엔드포인트가 모두 막히는지 전수로 고정하는 테스트(WP-3065 Task 4).
 *
 * <p>무엇을·왜: 새 쓰기 엔드포인트가 가드 없이 추가돼 VIEWER 에게 열리는 회귀를 잡는다. 핸들러 매핑에서 프로젝트·이슈·이슈 챗· 워크플로우 경로의
 * POST·PUT·PATCH·DELETE 를 모두 모아 VIEWER 토큰으로 불러 403(또는 대상 없음 404)이 아니면 실패시킨다. 400 은 검증이 권한보다 먼저 돈
 * 것이라 권한을 봤는지 알 수 없으므로 실패로 본다 — 그런 곳은 {@link #BODIES} 에 유효 본문을 둔다.
 */
@Transactional
class ProjectViewerWriteEndpointsTest extends IntegrationTestBase {

  /** 프로젝트 데이터를 바꾸지 않아 VIEWER 에게도 열어 두는 엔드포인트("METHOD 경로패턴"). 항목마다 이유를 적는다. */
  private static final Set<String> ALLOWED =
      Set.of(
          // 이슈 구독·해제 — 내 알림 설정일 뿐 프로젝트 데이터를 바꾸지 않는다(읽을 수 있으면 누구나).
          "POST /api/v1/projects/{key}/issues/{number}/watch",
          "DELETE /api/v1/projects/{key}/issues/{number}/watch",
          // 채팅 읽음 표시 — 내 읽음 위치만 바꾼다(스레드 멤버 검사는 서비스가 한다).
          "POST /api/v1/chat/threads/{id}/read",
          // 담당 지정 미리보기 — 저장 없이 시작될 워크플로우만 알려 주는 읽기 전용 POST.
          "POST /api/v1/issues/{issueId}/workflow/assign-preview",
          // AI 분류 제안 — 폼을 채우는 용도로 저장하지 않는다.
          "POST /api/v1/projects/{key}/issues/ai-classify",
          // 워크플로우 YAML 검증 — 저장하지 않고 문제 목록만 돌려주는 읽기 전용 POST.
          "POST /api/v1/workflows/validate",
          // 첨부·드라이브 링크 보안 점검 요청 — 읽을 수 있는 사람이 점검 결과를 보려 누르는 파생 데이터(점검 행)일 뿐 이슈를 바꾸지 않는다.
          "POST /api/v1/projects/{key}/issues/{number}/attachments/{fileId}/security-check",
          "POST /api/v1/projects/{key}/issues/{number}/drive-links/{driveFileId}/security-check",
          // 내 드라이브 「내보낸 파일」 폴더에 저장 — 프로젝트가 아니라 호출자 자신의 드라이브에 쓴다.
          "POST /api/v1/projects/{key}/issues/export/drive",
          // AI 요약 만들기 — 읽을 수 있는 사람이 누르는 버튼으로 이슈 본문·상태는 그대로이고 파생 요약 캐시만 갱신한다(비멤버도 가능).
          "POST /api/v1/projects/{key}/issues/{number}/ai-summary",
          // 워크플로우 실행 옮기기 — 서비스가 OWNER/ADMIN(isManager)만 통과시키는데, 이 호출은 테스트 트랜잭션 안에서 중첩 트랜잭션이
          // 503 으로 끝나 권한 검사에 닿지 못한다(없는 워크플로우 id 라 어차피 대상 없음).
          "POST /api/v1/workflows/{id}/runs/migrate");

  /**
   * 대상이 없어 404 가 나도 통과로 보는 엔드포인트 — 프로젝트 데이터가 아니거나 픽스처로 만들 수 없는 대상(채팅 스레드 등). 그 밖의 엔드포인트는 실제 대상을 심어
   * VIEWER 요청이 가드까지 닿게 하고 403 만 통과로 본다(가드 없는 쓰기가 404 에 가려지지 않게).
   */
  private static final Set<String> NOT_FOUND_OK =
      Set.of(
          // 채팅 메시지 수정·삭제 — 글쓴이 본인만 가능한 채팅 글이라 프로젝트 데이터가 아니고, 대상은 채팅 스레드 픽스처가 있어야 만든다.
          "PATCH /api/v1/chat/messages/{id}", "DELETE /api/v1/chat/messages/{id}");

  /** 빈 본문 {} 가 400 을 내는 엔드포인트의 유효 본문("METHOD 경로패턴" → JSON). */
  private static final Map<String, String> BODIES =
      Map.of(
          "POST /api/v1/chat/threads/{id}/progress",
          "{\"streamId\":\"s\",\"phase\":\"started\",\"steps\":[]}",
          "PUT /api/v1/projects/{key}/issues/{number}/agent-work",
          "{\"note\":\"x\"}");

  /** 형식(정규식·열거 문자열)이 정해진 문자열 필드의 유효 값 — 견본 "x" 가 400 을 내지 않게 한다. */
  private static final Map<String, String> STRING_HINTS =
      Map.ofEntries(
          Map.entry("priority", "MID"),
          Map.entry("defaultPriority", "MID"),
          Map.entry("status", "TODO"),
          Map.entry("role", "MEMBER"),
          Map.entry("visibility", "PRIVATE"),
          Map.entry("category", "TODO"),
          Map.entry("statusSummaryInterval", "DAILY"),
          Map.entry("repositoryUrl", "https://example.com/a.git"),
          Map.entry("kind", "ROLE"),
          Map.entry("cadence", "WEEKLY"),
          Map.entry("weekday", "MONDAY"),
          Map.entry("timeOfDay", "09:00"));

  private static final Pattern VAR = Pattern.compile("\\{([^}/:]+)[^}/]*}");

  private final tools.jackson.databind.ObjectMapper json =
      new tools.jackson.databind.ObjectMapper();

  @Autowired MockMvc mockMvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired IssueService issueService;
  @Autowired IssueCommentService commentService;
  @Autowired IssueWorklogService worklogService;
  @Autowired IssueAttachmentService attachmentService;
  @Autowired IssueDriveLinkService driveLinkService;
  @Autowired WorkflowDefinitionService workflowService;

  @Autowired
  @Qualifier("requestMappingHandlerMapping")
  RequestMappingHandlerMapping handlerMapping;

  private long viewer;
  private ProjectResponse team;
  private IssueResponse issue;
  private long commentId;
  private long worklogId;
  private long attachmentFileId;
  private long driveFileId;
  private long workflowId;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    long owner = human();
    viewer = human();
    team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VW"), "팀", null, "TEAM"));
    memberRepository.insert(team.id(), viewer, "VIEWER");
    issue =
        issueService.create(
            owner,
            team.key(),
            new CreateIssueRequest("제목", null, "MID", null, null, null, null, null));
    seedTargets(owner);
  }

  /**
   * 경로 변수가 가리킬 실제 대상을 심는다 — 없는 id 로 부르면 서비스가 대상을 먼저 찾다 404 를 내 가드 유무를 가릴 수 있어서다.
   * 라벨·마일스톤·사이클·템플릿·저장된 뷰 등은 가드가 대상 조회보다 앞서(없는 id 로도 403) 따로 심지 않는다 — 가드가 뒤로 밀린 엔드포인트가 새로 생기면 404 가
   * 통과로 안 쳐져 이 테스트가 실패하고, 그때 여기에 대상을 심으면 된다.
   */
  private void seedTargets(long owner) {
    commentId = commentService.create(owner, issue.id(), new CreateCommentRequest("c")).id();
    worklogId =
        worklogService
            .add(
                owner,
                team.key(),
                issue.number(),
                new CreateIssueWorklogRequest(LocalDate.now(), 10, null, null))
            .id();
    attachmentFileId =
        attachmentService
            .upload(
                owner,
                team.key(),
                issue.number(),
                List.of(new MockMultipartFile("files", "a.txt", "text/plain", "x".getBytes())))
            .get(0)
            .fileId();
    driveFileId = driveFile(owner);
    driveLinkService.add(owner, team.key(), issue.number(), driveFileId);
    String username =
        dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(owner)).fetchSingle().value1();
    String yaml =
        """
        schema: genia/workflow@1
        name: 전수 시험
        roles:
          worker: { members: ["%s"] }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: work }
        """
            .formatted(username);
    workflowId =
        workflowService
            .create(team.id(), new CreateWorkflowRequest("전수 " + System.nanoTime(), yaml), owner)
            .id();
    workflowService.publish(workflowId, null, false, owner);
  }

  /** 드라이브 파일 한 건(공간·파일 행만 — 내용은 읽지 않는다). 링크를 걸 대상이다. */
  private long driveFile(long owner) {
    long space =
        dsl.insertInto(DRIVE_SPACE)
            .set(DRIVE_SPACE.TYPE, "TEAM")
            .set(DRIVE_SPACE.NAME, "S")
            .set(DRIVE_SPACE.OWNER_ID, owner)
            .returning(DRIVE_SPACE.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(DRIVE_SPACE_MEMBER)
        .set(DRIVE_SPACE_MEMBER.SPACE_ID, space)
        .set(DRIVE_SPACE_MEMBER.USER_ID, owner)
        .set(DRIVE_SPACE_MEMBER.ROLE, "OWNER")
        .execute();
    var f = com.workplace.jooq.tables.File.FILE;
    long file =
        dsl.insertInto(f)
            .set(f.ORIGINAL_NAME, "a.txt")
            .set(f.STORED_NAME, "x")
            .set(f.MIME_TYPE, "text/plain")
            .set(f.SIZE_BYTES, 1L)
            .set(f.STORAGE_PATH, "x")
            .set(f.UPLOADED_BY, owner)
            .set(f.CREATED_AT, java.time.OffsetDateTime.now())
            .returning(f.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, space)
        .set(DRIVE_FILE.FILE_ID, file)
        .set(DRIVE_FILE.NAME, "a.txt")
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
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

  /** 검사 대상 경로인지 — 프로젝트·이슈·이슈 챗(채팅 스레드)·워크플로우 실행 경로. */
  private static boolean inScope(String p) {
    return p.startsWith("/api/v1/projects/{")
        || p.startsWith("/api/v1/issues/")
        || p.startsWith("/api/v1/chat/")
        || p.startsWith("/api/v1/workflows/")
        || p.startsWith("/api/v1/workflow-runs/");
  }

  /**
   * 경로 변수를 픽스처 값으로 채운다(변수 이름 추정과 아래 고정 .param 값은 의도된 것 — 컨트롤러마다 다른 이름을 쓰므로 이름으로 맞추고, 이름이 없는 변수는
   * 존재하지 않는 999999 로 두되 그런 엔드포인트의 404 는 {@link #NOT_FOUND_OK} 에 없으면 실패다). 프로젝트 키·이슈 키·이슈 id 는 실제
   * 값이다.
   */
  private String fill(String pattern) {
    Matcher m = VAR.matcher(pattern);
    StringBuilder sb = new StringBuilder();
    while (m.find()) {
      String v =
          switch (m.group(1)) {
            case "key", "projectKey" -> team.key();
            case "number", "issueNumber", "issueNo" -> String.valueOf(issue.number());
            case "issueId" -> String.valueOf(issue.id());
            case "projectId" -> String.valueOf(team.id());
            case "commentId" -> String.valueOf(commentId);
            case "worklogId" -> String.valueOf(worklogId);
            case "fileId" -> String.valueOf(attachmentFileId);
            case "driveFileId" -> String.valueOf(driveFileId);
            // 워크플로우 정의 경로(/workflows/{id}…)의 id·버전 번호 — 게시한 정의와 그 첫 버전.
            case "id" ->
                pattern.startsWith("/api/v1/workflows/") ? String.valueOf(workflowId) : "999999";
            case "no" -> "1";
            default -> "999999";
          };
      m.appendReplacement(sb, Matcher.quoteReplacement(v));
    }
    m.appendTail(sb);
    return sb.toString();
  }

  /**
   * 핸들러의 @RequestBody 타입으로 검증을 통과할 만한 기본 본문을 만든다(문자열 "x"·숫자 1·열거 첫 값·목록 1건·중첩 레코드 재귀). 400(검증 실패)이
   * 권한 검사보다 먼저 나 권한을 못 보는 일을 줄이려는 것이다 — 그래도 400 이면 {@link #BODIES} 에 직접 둔다.
   */
  private String sampleBody(RequestMappingInfo info) throws Exception {
    HandlerMethod hm = handlerMapping.getHandlerMethods().get(info);
    for (MethodParameter mp : hm.getMethodParameters()) {
      if (mp.hasParameterAnnotation(org.springframework.web.bind.annotation.RequestBody.class)) {
        Object v = sample(mp.getGenericParameterType(), 0);
        return json.writeValueAsString(v);
      }
    }
    return "{}";
  }

  /** 타입별 견본 값 — 레코드는 컴포넌트마다 재귀로 채운다. */
  private Object sample(java.lang.reflect.Type t, int depth) throws Exception {
    Class<?> c =
        t instanceof Class<?> k
            ? k
            : (Class<?>) ((java.lang.reflect.ParameterizedType) t).getRawType();
    if (c == String.class) return "x";
    if (c == java.time.Instant.class || c == java.time.OffsetDateTime.class) {
      return "2026-01-01T00:00:00Z";
    }
    if (c == java.time.LocalDateTime.class) return "2026-01-01T00:00:00";
    if (c == Long.class || c == long.class) return 1L;
    if (c == Integer.class || c == int.class) return 1;
    if (c == Boolean.class || c == boolean.class) return false;
    if (Number.class.isAssignableFrom(c)) return 1;
    if (c.isEnum()) return c.getEnumConstants()[0].toString();
    if (java.time.LocalDate.class == c) return "2026-01-01";
    if (java.util.Collection.class.isAssignableFrom(c)) {
      if (depth > 3 || !(t instanceof java.lang.reflect.ParameterizedType pt)) return List.of();
      return List.of(sample(pt.getActualTypeArguments()[0], depth + 1));
    }
    if (Map.class.isAssignableFrom(c)) return Map.of();
    if (c.isRecord() && depth < 4) {
      Map<String, Object> m = new java.util.LinkedHashMap<>();
      for (var rc : c.getRecordComponents()) {
        Object hint = rc.getType() == String.class ? STRING_HINTS.get(rc.getName()) : null;
        // 선택지(options)는 "2~4개·중복 없음" 검증이 있어 견본 대신 비운다.
        if (rc.getName().equals("options")) continue;
        m.put(rc.getName(), hint != null ? hint : sample(rc.getGenericType(), depth + 1));
      }
      return m;
    }
    return null;
  }

  @Test
  @DisplayName("VIEWER 는 프로젝트·이슈·이슈 챗·워크플로우의 모든 쓰기 엔드포인트가 403 또는 404")
  void allWriteEndpointsRejectViewer() throws Exception {
    assertAllWritesRejected(viewer);
  }

  @Test
  @DisplayName("조직 보기 전용으로만 걸린 사람도 모든 쓰기 엔드포인트가 403 또는 404(WP-3225)")
  void allWriteEndpointsRejectDepartmentViewer() throws Exception {
    long deptViewer = human();
    long dept = department(dsl, "보기조직", null);
    addToDepartment(dsl, dept, deptViewer);
    attachDepartment(dsl, team.id(), dept, "VIEWER");
    assertAllWritesRejected(deptViewer);
  }

  /** 검사 대상 쓰기 엔드포인트를 모두 caller 토큰으로 불러 403(또는 허용된 404)이 아닌 것을 모아 실패시킨다. */
  private void assertAllWritesRejected(long caller) throws Exception {
    Set<HttpMethod> writes =
        Set.of(HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE);
    // 순서를 고정하고 중복을 없앤다("METHOD 패턴").
    Map<String, RequestMappingInfo> infos = new java.util.HashMap<>();
    Set<String> collected = new TreeSet<>();
    for (RequestMappingInfo info : handlerMapping.getHandlerMethods().keySet()) {
      if (info.getPathPatternsCondition() == null) continue;
      for (String p : info.getPathPatternsCondition().getPatternValues()) {
        if (!inScope(p)) continue;
        for (var rm : info.getMethodsCondition().getMethods()) {
          if (writes.contains(HttpMethod.valueOf(rm.name()))) {
            collected.add(rm.name() + " " + p);
            infos.put(rm.name() + " " + p, info);
          }
        }
      }
    }
    assertThat(collected).as("검사 대상 쓰기 엔드포인트 수집(필터 점검)").isNotEmpty();

    List<String> bad = new ArrayList<>();
    for (String ep : collected) {
      if (ALLOWED.contains(ep)) continue;
      String[] parts = ep.split(" ", 2);
      boolean multipart =
          java.util.Arrays.stream(
                  handlerMapping.getHandlerMethods().get(infos.get(ep)).getMethodParameters())
              .anyMatch(
                  mp ->
                      org.springframework.web.multipart.MultipartFile.class.isAssignableFrom(
                              mp.getParameterType())
                          || java.util.List.class.isAssignableFrom(mp.getParameterType())
                              && mp.getGenericParameterType()
                                  .getTypeName()
                                  .contains("MultipartFile"));
      var b =
          (multipart
                  ? MockMvcRequestBuilders.multipart(fill(parts[1]))
                      .file(new MockMultipartFile("file", "a.txt", "text/plain", "x".getBytes()))
                      .file(new MockMultipartFile("files", "a.txt", "text/plain", "x".getBytes()))
                  : MockMvcRequestBuilders.request(HttpMethod.valueOf(parts[0]), fill(parts[1]))
                      .param("emoji", "x")
                      .param("otherNumber", "1")
                      .param("direction", "blocks"))
              .header(
                  "Authorization",
                  "Bearer " + jwtTokenProvider.generateAccessToken(caller, "user-" + caller))
              .accept(MediaType.APPLICATION_JSON);
      // 멀티파트는 컨텐츠 타입·파트가 이미 정해져 있다 — JSON 본문은 그 밖의 요청에만 붙인다.
      if (!multipart) {
        b.contentType(MediaType.APPLICATION_JSON)
            .content(BODIES.getOrDefault(ep, sampleBody(infos.get(ep))));
      }
      var res = mockMvc.perform(b).andReturn().getResponse();
      int st = res.getStatus();
      if (st != 403 && !(st == 404 && NOT_FOUND_OK.contains(ep))) {
        String body = res.getContentAsString();
        bad.add(ep + " -> " + st + " " + body.substring(0, Math.min(50, body.length())));
      }
    }
    assertThat(bad).as("보기 전용(%d)에게 막히지 않은 쓰기 엔드포인트(%d개 중)", caller, collected.size()).isEmpty();
  }

  @Test
  @DisplayName("접수함(OPEN) 프로젝트의 VIEWER 는 비멤버처럼 자기가 건 드라이브 링크를 지울 수 있다")
  void openViewerCanDeleteOwnDriveLink() throws Exception {
    long owner = human();
    ProjectResponse open =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VO"), "접수함", null, "OPEN"));
    memberRepository.insert(open.id(), viewer, "VIEWER");
    // OPEN 에서는 VIEWER 도 이슈를 올릴 수 있고, 올린 사람(reporter)이라 링크를 걸 수 있다.
    IssueResponse mine =
        issueService.create(
            viewer,
            open.key(),
            new CreateIssueRequest("내 이슈", null, "MID", null, null, null, null, null));
    long df = driveFile(viewer);
    driveLinkService.add(viewer, open.key(), mine.number(), df);
    String base = "/api/v1/projects/" + open.key() + "/issues/" + mine.number() + "/drive-links";
    String auth = "Bearer " + jwtTokenProvider.generateAccessToken(viewer, "user-" + viewer);

    mockMvc
        .perform(get(base).header("Authorization", auth))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(1));
    mockMvc
        .perform(delete(base + "/" + df).header("Authorization", auth))
        .andExpect(status().isNoContent());
    mockMvc
        .perform(get(base).header("Authorization", auth))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(0));
  }

  @Test
  @DisplayName("MEMBER 때 올린 첨부도 VIEWER 가 된 뒤에는 지우지 못한다(첨부자여도 403)")
  void viewerCannotDeleteOwnAttachmentAfterDemotion() throws Exception {
    // MEMBER 로 첨부를 올린 뒤 VIEWER 로 바꾼다 — 첨부자 판정보다 VIEWER 막힘을 먼저 보는지 실제 첨부로 확인한다(WP-3065 리뷰).
    memberRepository.updateRole(team.id(), viewer, "MEMBER");
    long own =
        attachmentService
            .upload(
                viewer,
                team.key(),
                issue.number(),
                List.of(new MockMultipartFile("files", "b.txt", "text/plain", "y".getBytes())))
            .get(0)
            .fileId();
    memberRepository.updateRole(team.id(), viewer, "VIEWER");

    var res =
        mockMvc
            .perform(
                delete(
                        "/api/v1/projects/{key}/issues/{number}/attachments/{fileId}",
                        team.key(),
                        issue.number(),
                        own)
                    .header(
                        "Authorization",
                        "Bearer " + jwtTokenProvider.generateAccessToken(viewer, "user-" + viewer)))
            .andReturn()
            .getResponse();

    assertThat(res.getStatus()).as(res.getContentAsString()).isEqualTo(403);
    assertThat(
            dsl.fetchCount(
                com.workplace.jooq.Tables.ISSUE_ATTACHMENT,
                com.workplace.jooq.Tables.ISSUE_ATTACHMENT.FILE_ID.eq(own)))
        .isEqualTo(1);
  }
}
