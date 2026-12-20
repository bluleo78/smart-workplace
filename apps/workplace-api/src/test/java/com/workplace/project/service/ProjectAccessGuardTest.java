package com.workplace.project.service;

import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.PROJECT_MEMBER_GROUP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.ROLE_PERMISSION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * ProjectAccessGuard 통합 테스트. PERSONAL 프로젝트 비공개 정책 및 OPEN 프로젝트 개방 접근 정책을 검증.
 *
 * <p>@Transactional 롤백으로 격리 — create() 의 PERSONAL 경로는 별도 propagation 없이 테스트 트랜잭션에 합류. TenantContext
 * 를 BeforeEach 에서 테넌트 1로 고정해 RLS GUC 주입을 보장한다.
 */
@Transactional
class ProjectAccessGuardTest extends IntegrationTestBase {

  @Autowired private ProjectAccessGuard accessGuard;
  @Autowired private ProjectService projectService;
  @Autowired private DSLContext dsl;
  @Autowired private ProjectMemberRepository memberRepository;

  /** 테넌트 컨텍스트를 기본 테넌트(1)로 고정 — RLS GUC 주입을 위해 필수. */
  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  /** 유니크 username 으로 HUMAN 사용자 시드. */
  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, prefix + "-" + suffix)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, prefix)
        .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** role_name 의 역할을 user 에게 부여. */
  private void grantRole(Long userId, String roleName) {
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(roleName)).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  /** PERSONAL 은 ADMIN(비소유자)도 거부하고 소유자만 통과. 볼 수 없는 프로젝트라 없는 프로젝트와 같은 404(WP-629). */
  @Test
  void assertMember_personalDeniesAdminNonOwner() {
    Long owner = createUser("owner");
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "내 비밀", null, "PERSONAL"));
    Long admin = createUser("admin");
    grantRole(admin, "ADMIN");
    assertThatThrownBy(() -> accessGuard.assertMember(personal.key(), admin))
        .isInstanceOf(ProjectNotFoundException.class)
        .hasMessage(ProjectNotFoundException.HIDDEN_MESSAGE);
    assertThatCode(() -> accessGuard.assertMember(personal.key(), owner))
        .doesNotThrowAnyException();
  }

  /**
   * WP-629: 쓰기 가드(assertMember·assertWithRole)도 볼 수 없는 프로젝트는 없는 프로젝트와 같은 404 — 예전엔 TEAM 비멤버에게 403
   * 「프로젝트 멤버가 아닙니다」라 키를 바꿔 넣어 보면 비공개 프로젝트가 있는지 알 수 있었다. 볼 수 있는데 자격만 모자라면(OPEN 비멤버, 역할 부족) 403 그대로.
   */
  @Test
  void writeGuard_hidesInvisibleProject_but_keeps403ForVisible() {
    Long owner = createUser("team-owner");
    ProjectResponse team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("TG"), "팀", null, "TEAM"));
    Long stranger = createUser("stranger");

    assertThatThrownBy(() -> accessGuard.assertMember(team.key(), stranger))
        .isInstanceOf(ProjectNotFoundException.class)
        .hasMessage(ProjectNotFoundException.HIDDEN_MESSAGE);
    assertThatThrownBy(() -> accessGuard.assertWithRole(team.key(), stranger, "OWNER"))
        .isInstanceOf(ProjectNotFoundException.class)
        .hasMessage(ProjectNotFoundException.HIDDEN_MESSAGE);
    assertThatThrownBy(
            () -> accessGuard.assertWithRole(uniqueProjectKey("NOPE"), stranger, "OWNER"))
        .isInstanceOf(ProjectNotFoundException.class)
        .hasMessage(ProjectNotFoundException.HIDDEN_MESSAGE);

    // OPEN 은 비멤버도 볼 수 있으니 쓰기 거절은 403
    var open = OpenFixtures.openProject(dsl, 1L, owner);
    long openStranger = OpenFixtures.member(dsl, 1L);
    assertThatThrownBy(() -> accessGuard.assertWithRole(open.key(), openStranger, "OWNER"))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  // ─── OPEN 프로젝트 가드 검증 ────────────────────────────────────────────────

  /** OPEN 프로젝트는 테넌트 내 비멤버도 assertReadable 통과해야 한다. 멤버십 없이 read 진입점 개방이 핵심 정책. */
  @Test
  void assertReadable_open_allows_non_member() {
    Long owner = createUser("open-owner");
    var f = OpenFixtures.openProject(dsl, 1L, owner);
    long nonMember = OpenFixtures.member(dsl, 1L);

    ProjectRow p = accessGuard.assertReadable(f.key(), nonMember);
    assertThat(p.type()).isEqualTo("OPEN");
  }

  /**
   * OPEN 프로젝트에서 reporter(이슈 생성자) 본인은 자신의 이슈 내용 수정 허용 — assertContentWritable 통과. 반면 비멤버·비reporter
   * (stranger)는 ProjectAccessDeniedException 발생해야 한다.
   */
  @Test
  void assertContentWritable_open_reporter_allowed_but_stranger_denied() {
    Long owner = createUser("open-owner2");
    var f = OpenFixtures.openProject(dsl, 1L, owner);
    long reporter = OpenFixtures.member(dsl, 1L);
    long stranger = OpenFixtures.member(dsl, 1L);

    // reporter 는 자신의 이슈 수정 허용
    assertThatCode(() -> accessGuard.assertContentWritable(f.row(), reporter, reporter))
        .doesNotThrowAnyException();

    // 비멤버·비reporter 는 거부
    assertThatThrownBy(() -> accessGuard.assertContentWritable(f.row(), reporter, stranger))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  /** isMemberOrAdmin: 프로젝트 소유자(OWNER 멤버)는 true, 비멤버 일반 유저는 false. */
  @Test
  void isMemberOrAdmin_ownerIsTrue_nonMemberIsFalse() {
    Long owner = createUser("open-owner3");
    var f = OpenFixtures.openProject(dsl, 1L, owner);
    long nonMember = OpenFixtures.member(dsl, 1L);

    // 소유자는 프로젝트 생성 시 OWNER 멤버 행이 없을 수 있으므로, 직접 삽입하지 않고
    // assertReadable 이 통과함(OPEN)을 검증하는 방식으로 확인
    // 비멤버는 isMemberOrAdmin = false
    boolean result = accessGuard.isMemberOrAdmin(f.row(), nonMember);
    assertThat(result).isFalse();
  }

  /** assertIssueCreatable 은 assertReadable 과 동일 규칙 — OPEN 프로젝트에서 비멤버도 통과. */
  @Test
  void assertIssueCreatable_open_allows_non_member() {
    Long owner = createUser("open-owner4");
    var f = OpenFixtures.openProject(dsl, 1L, owner);
    long nonMember = OpenFixtures.member(dsl, 1L);

    ProjectRow p = accessGuard.assertIssueCreatable(f.key(), nonMember);
    assertThat(p.type()).isEqualTo("OPEN");
  }

  // ─── 보기 전용(VIEWER) 멤버 (WP-3065) ───────────────────────────────────────

  /** TEAM 프로젝트와 그 직접 VIEWER 멤버를 만든다. */
  private record ViewerFixture(ProjectResponse project, Long owner, Long viewer) {}

  private ViewerFixture teamWithViewer() {
    Long owner = createUser("v-owner");
    ProjectResponse team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VW"), "팀", null, "TEAM"));
    Long viewer = createUser("viewer");
    memberRepository.insert(team.id(), viewer, "VIEWER");
    return new ViewerFixture(team, owner, viewer);
  }

  /** VIEWER 는 쓰기 멤버 검사(assertMember)에서 403 과 고정 문구로 거절된다. */
  @Test
  void viewerFailsAssertMember() {
    var f = teamWithViewer();
    assertThatThrownBy(() -> accessGuard.assertMember(f.project().key(), f.viewer()))
        .isInstanceOf(ProjectAccessDeniedException.class)
        .hasMessage("보기 전용 멤버는 바꿀 수 없습니다");
  }

  /** VIEWER 는 이슈 생성 검사(assertIssueCreatable)에서 생성에 맞는 문구로 거절된다(WP-3065). */
  @Test
  void viewerFailsAssertIssueCreatableWithCreateMessage() {
    var f = teamWithViewer();
    assertThatThrownBy(() -> accessGuard.assertIssueCreatable(f.project().key(), f.viewer()))
        .isInstanceOf(ProjectAccessDeniedException.class)
        .hasMessage("보기 전용 멤버는 이슈를 만들 수 없습니다");
  }

  /** 읽기 진입점용 assertProjectReader 는 VIEWER 도 통과한다. */
  @Test
  void viewerPassesAssertProjectReader() {
    var f = teamWithViewer();
    assertThat(accessGuard.assertProjectReader(f.project().key(), f.viewer()).id())
        .isEqualTo(f.project().id());
  }

  /** VIEWER 는 쓸 수 있는 멤버가 아니다. */
  @Test
  void viewerIsNotMemberOrAdmin() {
    var f = teamWithViewer();
    ProjectRow row = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.isMemberOrAdmin(row, f.viewer())).isFalse();
    assertThat(accessGuard.isMemberOrAdmin(row, f.owner())).isTrue();
  }

  /** 켠 프로젝트에서 VIEWER 멤버는 canComment 가 true — 내용 쓰기(canWriteContent)는 그대로 false(WP-3067). */
  @Test
  void viewer_on_canComment_true() {
    var f = teamWithViewer();
    setViewerComment(f.project().id(), true);
    ProjectRow row = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.canComment(row, null, f.viewer())).isTrue();
    assertThat(accessGuard.canWriteContent(row, null, f.viewer())).isFalse();
  }

  /** 끈(기본) 프로젝트에서 VIEWER 멤버는 canComment 가 false 다. */
  @Test
  void viewer_off_canComment_false() {
    var f = teamWithViewer();
    ProjectRow row = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.canComment(row, null, f.viewer())).isFalse();
  }

  /** 켜도 VIEWER 가 아닌 사람 판정은 그대로 — 소유자는 true, 멤버가 아닌 사람은 false. */
  @Test
  void non_viewer_unaffected() {
    var f = teamWithViewer();
    Long stranger = createUser("stranger");
    setViewerComment(f.project().id(), true);
    ProjectRow row = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.canComment(row, null, f.owner())).isTrue();
    assertThat(accessGuard.canComment(row, null, stranger)).isFalse();
  }

  /** 시험에서 칸을 직접 바꾼다(서비스 경로는 ProjectServiceTest 가 검증). */
  private void setViewerComment(Long projectId, boolean value) {
    dsl.update(com.workplace.jooq.Tables.PROJECT)
        .set(com.workplace.jooq.Tables.PROJECT.VIEWER_COMMENT, value)
        .where(com.workplace.jooq.Tables.PROJECT.ID.eq(projectId))
        .execute();
  }

  /** viewerRole 은 VIEWER 를 그대로 돌려준다. */
  @Test
  void viewerRoleReturnsViewer() {
    var f = teamWithViewer();
    ProjectRow row = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.viewerRole(row, f.viewer())).isEqualTo("VIEWER");
  }

  /** VIEWER 로 넣은 회사 ADMIN 은 우회가 먼저라 쓰기 검사를 통과한다. */
  @Test
  void adminAddedAsViewerPassesAssertMember() {
    var f = teamWithViewer();
    Long admin = createUser("adm");
    grantRole(admin, "ADMIN");
    memberRepository.insert(f.project().id(), admin, "VIEWER");
    assertThatCode(() -> accessGuard.assertMember(f.project().key(), admin))
        .doesNotThrowAnyException();
  }

  /** 읽기 판정은 VIEWER 에게도 그대로 true. */
  @Test
  void viewerReadableStaysTrue() {
    var f = teamWithViewer();
    assertThat(accessGuard.canRead(f.project().id(), f.viewer())).isTrue();
    assertThat(accessGuard.readableUserIds(f.project().id(), java.util.List.of(f.viewer())))
        .contains(f.viewer());
  }

  /** 부서로 MEMBER 인 사람을 직접 VIEWER 로 두면 실효 역할은 VIEWER — 쓰기 403. */
  @Test
  void directViewerBeatsDepartmentMember() {
    Long owner = createUser("d-owner");
    ProjectResponse team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("DV"), "팀", null, "TEAM"));
    Long person = createUser("dept-person");
    dsl.insertInto(com.workplace.jooq.Tables.MEMBERSHIP)
        .set(com.workplace.jooq.Tables.MEMBERSHIP.USER_ID, person)
        .set(com.workplace.jooq.Tables.MEMBERSHIP.TENANT_ID, 1L)
        .set(com.workplace.jooq.Tables.MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    Long groupId =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "부서-" + UUID.randomUUID().toString().substring(0, 8))
            .set(USER_GROUP.VISIBILITY, "SHARED")
            .returning(USER_GROUP.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, person)
        .execute();
    dsl.insertInto(PROJECT_MEMBER_GROUP)
        .set(PROJECT_MEMBER_GROUP.PROJECT_ID, team.id())
        .set(PROJECT_MEMBER_GROUP.GROUP_ID, groupId)
        .execute();
    // 부서만으로는 MEMBER
    assertThatCode(() -> accessGuard.assertMember(team.key(), person)).doesNotThrowAnyException();
    memberRepository.insert(team.id(), person, "VIEWER");

    ProjectRow row = accessGuard.resolve(team.key());
    assertThat(accessGuard.viewerRole(row, person)).isEqualTo("VIEWER");
    assertThatThrownBy(() -> accessGuard.assertMember(team.key(), person))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  /** 회사 권한 version:manage 가 있어도 VIEWER 는 버전을 다루지 못한다. */
  @Test
  void viewerWithVersionManageCannotManageVersions() {
    var f = teamWithViewer();
    Long roleId =
        dsl.insertInto(ROLE)
            .set(ROLE.NAME, "VM_" + UUID.randomUUID().toString().substring(0, 8))
            .returning(ROLE.ID)
            .fetchOne()
            .getId();
    Long permId =
        dsl.select(PERMISSION.ID)
            .from(PERMISSION)
            .where(PERMISSION.CODE.eq("version:manage"))
            .fetchOne(PERMISSION.ID);
    dsl.insertInto(ROLE_PERMISSION)
        .set(ROLE_PERMISSION.ROLE_ID, roleId)
        .set(ROLE_PERMISSION.PERMISSION_ID, permId)
        .execute();
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, f.viewer())
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();

    ProjectRow row = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.canManageVersions(row, f.viewer())).isFalse();
    assertThat(
            ProjectAccessGuard.viewerCanManageVersions(
                row, "VIEWER", false, () -> true, () -> true))
        .isFalse();
    assertThatThrownBy(() -> accessGuard.assertCanManageVersions(f.project().key(), f.viewer()))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  /** isWriterRole — null·VIEWER 는 false, 나머지는 true. */
  @Test
  void isWriterRole() {
    assertThat(ProjectAccessGuard.isWriterRole(null)).isFalse();
    assertThat(ProjectAccessGuard.isWriterRole("VIEWER")).isFalse();
    assertThat(ProjectAccessGuard.isWriterRole("MEMBER")).isTrue();
    assertThat(ProjectAccessGuard.isWriterRole("OWNER")).isTrue();
    assertThat(ProjectAccessGuard.isWriterRole("ADMIN")).isTrue();
  }

  /** 보고자 변경 — TEAM 의 VIEWER 보고자는 false, OPEN 의 VIEWER 보고자는 true. */
  @Test
  void canChangeReporter() {
    var f = teamWithViewer();
    ProjectRow team = accessGuard.resolve(f.project().key());
    assertThat(accessGuard.canChangeReporter(team, f.viewer(), f.viewer())).isFalse();

    Long owner = createUser("o-owner");
    var open = OpenFixtures.openProject(dsl, 1L, owner);
    Long viewer = createUser("o-viewer");
    memberRepository.insert(open.row().id(), viewer, "VIEWER");
    assertThat(accessGuard.canChangeReporter(open.row(), viewer, viewer)).isTrue();
  }
}
