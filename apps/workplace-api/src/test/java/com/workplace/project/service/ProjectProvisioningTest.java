package com.workplace.project.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.dto.PageResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectConflictException;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 기본 개인 프로젝트 지연 프로비저닝 + 목록 집계/RLS 통합 테스트.
 *
 * <p>클래스-레벨 @Transactional 로 각 테스트는 끝나면 롤백되어 격리된다(수동 정리 불필요). 핵심은 프로비저닝을 <b>커밋하는</b> REQUIRES_NEW
 * 진입점({@link PersonalProjectProvisioner#ensureDefaultPersonalInNewTx})이 아니라 호출자 트랜잭션에 합류하는 {@link
 * PersonalProjectProvisioner#ensureDefaultPersonal} 를 직접 호출하고, 목록 동작은 지연 프로비저닝과 분리된 {@link
 * ProjectService#queryProjects} 로 검증한다는 점이다 — 그래야 커밋이 남지 않아 테넌트 GUC·RLS 와 경합하는 잔여 데이터가 생기지 않는다.
 *
 * <p>테넌트 컨텍스트는 {@code WikiSpaceServiceTest} 등 다른 도메인 통합 테스트와 동일하게 @BeforeEach 에서 기본 테넌트(1)로
 * 고정한다(project.tenant_id 는 app.tenant_id GUC 기본값을 따른다).
 */
@Transactional
class ProjectProvisioningTest extends IntegrationTestBase {

  @Autowired private ProjectService projectService;
  @Autowired private PersonalProjectProvisioner provisioner;
  @Autowired private ProjectRepository projectRepository;
  @Autowired private ProjectIssueSequenceRepository sequenceRepository;
  @Autowired private DSLContext dsl;
  @Autowired private ProjectStatusRepository statusRepository;

  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 유니크 username 으로 HUMAN 사용자 시드. 테스트 트랜잭션에 합류하므로 롤백으로 회수된다. */
  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // 테넌트#1 ACTIVE 멤버십 — MembershipGuard(#713) 가 addMember 대상의 테넌트 소속을 검증하므로 필요.
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  /** role_name 의 역할을 user 에게 부여. */
  private void grantRole(Long userId, String roleName) {
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(roleName)).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  /** 유니크 key 생성 (대문자/숫자 2~10자). */
  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  @Test
  void ensureDefaultPersonal_provisionsForHuman() {
    Long human = createUser("solo");
    provisioner.ensureDefaultPersonal(human);
    var page = projectService.queryProjects(human, 0, 50);
    long defaults =
        page.content().stream().filter(p -> "PERSONAL".equals(p.type()) && p.isDefault()).count();
    assertThat(defaults).isEqualTo(1);
    // 두 번째 호출에서도 기본 개인 프로젝트는 정확히 1개 (멱등 — 이미 존재하면 추가 생성 안 함).
    provisioner.ensureDefaultPersonal(human);
    var page2 = projectService.queryProjects(human, 0, 50);
    long defaults2 =
        page2.content().stream().filter(p -> "PERSONAL".equals(p.type()) && p.isDefault()).count();
    assertThat(defaults2).isEqualTo(1);
  }

  @Test
  void list_callerIsAdmin_returnsAllActiveProjects() {
    Long ownerId = createUser("owner");
    Long otherUserId = createUser("other");
    // other 가 만든 프로젝트 — owner 는 멤버 아님
    String key = uniqueKey("ADM");
    projectService.create(otherUserId, new CreateProjectRequest(key, "By Other", null));

    // owner 에게 ADMIN 역할 부여
    grantRole(ownerId, "ADMIN");

    PageResponse<ProjectResponse> result = projectService.queryProjects(ownerId, 0, 50);
    assertThat(result.content().stream().anyMatch(p -> p.key().equals(key))).isTrue();
  }

  /**
   * WP-1011 — viewerIsMember 는 ADMIN 우회까지 true 지만 viewerRole 은 실제 멤버 역할만 준다(외부 AI 가 「내가 속한 프로젝트」를
   * 고를 때 쓴다). 목록·단건 모두.
   */
  @Test
  void viewerRole_isActualMembership_whenAdminSeesOthersProject() {
    Long admin = createUser("admin");
    Long creator = createUser("creator");
    String key = uniqueKey("VR");
    projectService.create(creator, new CreateProjectRequest(key, "By Creator", null));
    grantRole(admin, "ADMIN");

    ProjectResponse asAdmin =
        projectService.queryProjects(admin, 0, 50).content().stream()
            .filter(p -> p.key().equals(key))
            .findFirst()
            .orElseThrow();
    assertThat(asAdmin.viewerIsMember()).isTrue();
    assertThat(asAdmin.viewerRole()).isNull();
    assertThat(projectService.get(admin, key).viewerRole()).isNull();

    ProjectResponse asCreator =
        projectService.queryProjects(creator, 0, 50).content().stream()
            .filter(p -> p.key().equals(key))
            .findFirst()
            .orElseThrow();
    assertThat(asCreator.viewerRole()).isEqualTo("OWNER");
    assertThat(projectService.get(creator, key).viewerRole()).isEqualTo("OWNER");
  }

  @Test
  void list_callerIsNotMember_excludesProject() {
    Long ownerId = createUser("owner");
    Long otherUserId = createUser("other");
    // other 가 만든 프로젝트
    String key = uniqueKey("EX");
    projectService.create(otherUserId, new CreateProjectRequest(key, "By Other", null));

    // owner 는 비-멤버, 비-ADMIN
    PageResponse<ProjectResponse> result = projectService.queryProjects(ownerId, 0, 50);
    assertThat(result.content().stream().noneMatch(p -> p.key().equals(key))).isTrue();
  }

  /** ADMIN 은 모든 TEAM 을 보지만 남의 PERSONAL 은 보면 안 됨 (완전 비공개). */
  @Test
  void list_adminDoesNotSeeOthersPersonal() {
    Long other = createUser("other");
    projectService.create(other, new CreateProjectRequest(null, "남의 개인", null, "PERSONAL"));
    Long admin = createUser("admin");
    grantRole(admin, "ADMIN");
    // 본인 기본 개인 프로젝트 — ADMIN 도 본인 것은 보여야 함
    provisioner.ensureDefaultPersonal(admin);
    var page = projectService.queryProjects(admin, 0, 100);
    boolean seesOthersPersonal =
        page.content().stream()
            .anyMatch(p -> "PERSONAL".equals(p.type()) && p.ownerId().equals(other));
    assertThat(seesOthersPersonal).isFalse();
    // 단, 본인이 프로비저닝받은 기본 개인 프로젝트는 ADMIN 도 본인 것이므로 보여야 함
    boolean seesOwnPersonal =
        page.content().stream()
            .anyMatch(p -> "PERSONAL".equals(p.type()) && p.ownerId().equals(admin));
    assertThat(seesOwnPersonal).isTrue();
  }

  /** 기본 개인 프로젝트(is_default)는 삭제 차단 — OWNER 라도 불가. */
  @Test
  void softDelete_blocksDefaultPersonal() {
    Long human = createUser("solo2");
    provisioner.ensureDefaultPersonal(human); // 기본 개인 프로젝트 프로비저닝
    ProjectRow def = projectRepository.findDefaultPersonal(human).orElseThrow();
    assertThatThrownBy(() -> projectService.softDelete(human, def.key()))
        .isInstanceOf(ProjectConflictException.class);
  }

  /** 기본이 아닌 개인 프로젝트는 소유자가 삭제 가능 (positive path). */
  @Test
  void softDelete_allowsNonDefaultPersonal() {
    Long human = createUser("solo3");
    var personal =
        projectService.create(human, new CreateProjectRequest(null, "삭제가능", null, "PERSONAL"));
    assertThatCode(() -> projectService.softDelete(human, personal.key()))
        .doesNotThrowAnyException();
  }

  /**
   * queryProjects() 가 이슈 진행률·멤버를 올바르게 집계한다. DONE 2 / CANCELED 1 / TODO 2 → issueTotal=4(CANCELED
   * 제외), issueDone=2, memberCount=2. 다른 프로젝트(누수 가드) 이슈는 집계에 포함되지 않아야 한다.
   */
  @Test
  void list_이슈진행률과_멤버를_집계한다() {
    Long ownerId = createUser("owner");
    Long otherId = createUser("other");

    // 팀 프로젝트 생성(OWNER 멤버 자동 등록) + MEMBER 추가 → memberCount=2
    String aggKey = uniqueKey("AGG");
    ProjectResponse aggProj =
        projectService.create(
            ownerId, new CreateProjectRequest(aggKey, aggKey + " 프로젝트", null, "TEAM"));
    projectService.addMember(ownerId, aggKey, new AddMemberRequest(otherId, "MEMBER"));

    insertIssue(aggProj.id(), "DONE", ownerId);
    insertIssue(aggProj.id(), "DONE", ownerId);
    insertIssue(aggProj.id(), "CANCELED", ownerId);
    insertIssue(aggProj.id(), "TODO", ownerId);
    insertIssue(aggProj.id(), "TODO", ownerId);

    // 누수 가드: 다른 프로젝트(같은 테넌트) 이슈는 집계에 포함되면 안 됨
    String othKey = uniqueKey("OTH");
    ProjectResponse othProj =
        projectService.create(
            otherId, new CreateProjectRequest(othKey, othKey + " 프로젝트", null, "TEAM"));
    insertIssue(othProj.id(), "DONE", otherId);

    var page = projectService.queryProjects(ownerId, 0, 20);
    var agg = page.content().stream().filter(p -> p.key().equals(aggKey)).findFirst().orElseThrow();

    assertThat(agg.issueTotal()).isEqualTo(4);
    assertThat(agg.issueDone()).isEqualTo(2);
    assertThat(agg.memberCount()).isEqualTo(2);
    assertThat(agg.memberNames()).containsExactly("owner", "other"); // id 와 같은 순서
    // WP-3643: 이름과 같은 순서(가입순)의 user id 를 함께 낸다 — 화면이 사람 색을 id 로 정한다.
    assertThat(agg.memberIds()).containsExactly(ownerId, otherId);
  }

  /**
   * 개인 프로젝트는 OWNER 멤버 행이 있으므로 memberNames 에 소유자 이름이 포함된다. (project_member 에 OWNER 행이 있어 멤버 경로로 정상
   * 반환됨을 검증)
   */
  @Test
  void list_개인프로젝트는_소유자가_멤버로_노출된다() {
    Long human = createUser("soloowner");
    provisioner.ensureDefaultPersonal(human);
    var page = projectService.queryProjects(human, 0, 20);
    var personal =
        page.content().stream().filter(p -> p.type().equals("PERSONAL")).findFirst().orElseThrow();
    assertThat(personal.memberCount()).isEqualTo(1);
    assertThat(personal.memberNames()).containsExactly("soloowner");
    assertThat(personal.memberIds()).containsExactly(human); // WP-3643
  }

  /** 멤버 행이 하나도 없는 프로젝트는 소유자 한 사람으로 폴백한다 — id 와 이름이 같은 짝으로 나간다(WP-3643). */
  @Test
  void list_멤버행이_없으면_소유자로_폴백한다() {
    Long ownerId = createUser("fallbackowner");
    Long admin = createUser("admin");
    grantRole(admin, "ADMIN"); // 멤버 행이 없어도 목록에 보이는 요청자
    String key = uniqueKey("FB");
    ProjectResponse proj =
        projectService.create(ownerId, new CreateProjectRequest(key, "No Members", null, "TEAM"));
    int deleted =
        dsl.deleteFrom(PROJECT_MEMBER).where(PROJECT_MEMBER.PROJECT_ID.eq(proj.id())).execute();
    assertThat(deleted).isEqualTo(1); // OWNER 행을 실제로 지워야 폴백 분기를 지난다

    var row =
        projectService.queryProjects(admin, 0, 100).content().stream()
            .filter(p -> p.key().equals(key))
            .findFirst()
            .orElseThrow();
    assertThat(row.memberCount()).isEqualTo(1);
    assertThat(row.memberIds()).containsExactly(ownerId);
    assertThat(row.memberNames()).containsExactly("fallbackowner");
  }

  /** 이슈가 없는 프로젝트는 issueTotal=0, issueDone=0 */
  @Test
  void list_이슈없으면_total0() {
    Long human = createUser("emptyowner");
    String empKey = uniqueKey("EMP");
    projectService.create(human, new CreateProjectRequest(empKey, empKey + " 프로젝트", null, "TEAM"));
    var page = projectService.queryProjects(human, 0, 20);
    var emp = page.content().stream().filter(p -> p.key().equals(empKey)).findFirst().orElseThrow();
    assertThat(emp.issueTotal()).isZero();
    assertThat(emp.issueDone()).isZero();
  }

  /** WP-807: 진행률은 개별 상태가 아니라 범주로 센다 — 「배포됨」(완료 범주)은 완료, 「검토 중」(진행 중 범주)은 미완료, 「취소」는 분모에서 제외. */
  @Test
  void list_진행률은_사용자정의_상태도_범주로_센다() {
    Long ownerId = createUser("csowner");
    String key = uniqueKey("CST");
    ProjectResponse proj =
        projectService.create(ownerId, new CreateProjectRequest(key, key + " 프로젝트", null, "TEAM"));
    long deployed = statusRepository.insert(proj.id(), "배포됨", "DONE", 10, "GREEN").id();
    long review = statusRepository.insert(proj.id(), "검토 중", "IN_PROGRESS", 11, "BLUE").id();
    long canceled =
        statusRepository.findDefault(proj.id(), IssueStatuses.CANCELED).orElseThrow().id();

    insertIssue(proj.id(), "DONE", deployed, ownerId);
    insertIssue(proj.id(), "IN_PROGRESS", review, ownerId);
    insertIssue(proj.id(), "CANCELED", canceled, ownerId);

    var page = projectService.queryProjects(ownerId, 0, 20);
    var row = page.content().stream().filter(p -> p.key().equals(key)).findFirst().orElseThrow();
    assertThat(row.issueTotal()).isEqualTo(2);
    assertThat(row.issueDone()).isEqualTo(1);
  }

  /** 이슈 직접 삽입 헬퍼. type_id 는 프로젝트 시스템 유형 중 하나를, 상태는 범주 기본 상태를 자동 조회. */
  private void insertIssue(Long pid, String status, Long reporterId) {
    insertIssue(
        pid, status, statusRepository.findDefault(pid, status).orElseThrow().id(), reporterId);
  }

  /** 상태 id 까지 지정하는 삽입 헬퍼(WP-807) — 호환 트리거가 없어 status_id 는 반드시 넘긴다(WP-868). */
  private void insertIssue(Long pid, String status, Long statusId, Long reporterId) {
    Long typeId =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(pid))
            .limit(1)
            .fetchOne(ISSUE_TYPE_DEF.ID);
    int num = sequenceRepository.allocateNext(pid);
    dsl.insertInto(ISSUE)
        .set(ISSUE.PROJECT_ID, pid)
        .set(ISSUE.NUMBER, num)
        .set(ISSUE.TITLE, "t")
        .set(ISSUE.STATUS, status)
        .set(ISSUE.STATUS_ID, statusId)
        .set(ISSUE.REPORTER_ID, reporterId)
        .set(ISSUE.TYPE_ID, typeId)
        .execute();
  }
}
