package com.workplace.user.service;

import static com.workplace.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.auth.exception.EmailAlreadyExistsException;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.dto.AgentResponse;
import com.workplace.user.dto.CreateMemberRequest;
import com.workplace.user.dto.MemberResponse;
import com.workplace.user.dto.UserDetailResponse;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.exception.UserNotFoundException;
import com.workplace.user.repository.UserRepository;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class UserServiceTest extends IntegrationTestBase {

  // V44 가 시드하는 기본 테넌트(id=1, ACTIVE). 사용자 목록은 active 테넌트로 스코프된다.
  private static final Long TENANT_ID = 1L;

  @Autowired private UserService userService;

  @Autowired private PasswordEncoder passwordEncoder;

  @Autowired private MembershipRepository membershipRepository;

  @Autowired private DSLContext dsl;

  @Autowired private UserRepository userRepository;

  private Long testUserId;

  @BeforeEach
  void setUp() {
    // 사용자 목록 조회는 인증된 ADMIN 요청이라 active 테넌트가 항상 존재한다 — 테스트에서도 시뮬레이트.
    TenantContext.set(TENANT_ID);
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "testuser@example.com")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "Test User")
            .set(USER.EMAIL, "test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // testUser 를 active 테넌트 멤버로 귀속 — 목록에 노출되려면 멤버십이 있어야 한다.
    membershipRepository.create(testUserId, TENANT_ID, "ACTIVE");
  }

  @AfterEach
  void clearTenant() {
    // ThreadLocal 누수 방지 — 공유 스레드에 테넌트가 남으면 후속 테스트 클래스에 오염된다.
    TenantContext.clear();
  }

  @Test
  void getUsers_trimsSurroundingWhitespaceInSearch() {
    // WP-930: 앞뒤 공백이 붙은 검색어도 같은 사람을 찾는다 — 전에는 「 x」·「x 」가 결과 없음이었다.
    for (String q :
        new String[] {
          " testuser@example.com", "testuser@example.com  ", "\ttestuser@example.com\n"
        }) {
      PageResponse<UserResponse> result = userService.getUsers(q, 0, 20);
      assertThat(
              result.content().stream().anyMatch(u -> u.username().equals("testuser@example.com")))
          .as("검색어 [%s]", q)
          .isTrue();
    }
    // 공백뿐이면 조건 없이 전체 목록(빈 검색과 같은 수)
    assertThat(userService.getUsers("   ", 0, 20).totalElements())
        .isEqualTo(userService.getUsers(null, 0, 20).totalElements());
  }

  @Test
  void getUsers_returnsPaginatedResults() {
    PageResponse<UserResponse> result = userService.getUsers("testuser@example.com", 0, 20);

    assertThat(result.content()).hasSizeGreaterThanOrEqualTo(1);
    assertThat(result.content().stream().anyMatch(u -> u.username().equals("testuser@example.com")))
        .isTrue();
    assertThat(result.page()).isEqualTo(0);
    assertThat(result.size()).isEqualTo(20);
  }

  @Test
  void getUsers_excludesOtherTenantMembers() {
    // 동일 검색어를 갖는 두 사용자를 서로 다른 테넌트에 배치 → active 테넌트(1) 멤버만 반환되어야 한다.
    // 전역(스코프 없는) 쿼리라면 둘 다 반환되어 이 테스트가 실패한다 — 테넌트 격리의 핵심 가드.
    String tag = "scopetag-" + System.nanoTime();
    Long inTenant1 = seedUser(tag + "-a@example.com", tag);
    membershipRepository.create(inTenant1, TENANT_ID, "ACTIVE");

    Long otherTenant =
        dsl.insertInto(TENANT)
            .set(TENANT.SLUG, "t2-" + System.nanoTime())
            .set(TENANT.NAME, "Tenant 2")
            .set(TENANT.STATUS, "ACTIVE")
            .returning(TENANT.ID)
            .fetchOne()
            .getId();
    Long inTenant2 = seedUser(tag + "-b@example.com", tag);
    membershipRepository.create(inTenant2, otherTenant, "ACTIVE");

    PageResponse<UserResponse> result = userService.getUsers(tag, 0, 20);
    List<Long> ids = result.content().stream().map(UserResponse::id).toList();

    assertThat(ids).contains(inTenant1);
    assertThat(ids).doesNotContain(inTenant2);
  }

  @Test
  void getUsers_excludesAgentUsers() {
    // 구성원 관리 목록(getUsers)은 HUMAN 전용 — 같은 테넌트에 속한 AGENT 사용자는 제외되어야 한다.
    String tag = "kindtag-" + System.nanoTime();
    Long humanUser = seedUser(tag + "-human@example.com", tag);
    membershipRepository.create(humanUser, TENANT_ID, "ACTIVE");

    Long agentUser = seedAgent(tag + "-agent");
    membershipRepository.create(agentUser, TENANT_ID, "ACTIVE");

    PageResponse<UserResponse> result = userService.getUsers(tag, 0, 20);
    List<Long> ids = result.content().stream().map(UserResponse::id).toList();

    assertThat(ids).contains(humanUser);
    assertThat(ids).doesNotContain(agentUser);
  }

  @Test
  void getUsers_withKindAll_includesAgentUsers() {
    // #691 — DM 수신자 검색 등 에이전트를 포함해야 하는 화면은 kind=ALL 로 명시 호출해 HUMAN+AGENT 모두 노출되어야 한다.
    String tag = "kindall-" + System.nanoTime();
    Long humanUser = seedUser(tag + "-human@example.com", tag);
    membershipRepository.create(humanUser, TENANT_ID, "ACTIVE");

    Long agentUser = seedAgent(tag + "-agent");
    membershipRepository.create(agentUser, TENANT_ID, "ACTIVE");

    PageResponse<UserResponse> result = userService.getUsers(tag, 0, 20, "ALL");
    List<Long> ids = result.content().stream().map(UserResponse::id).toList();

    assertThat(ids).contains(humanUser, agentUser);
  }

  @Test
  void getUsers_withKindAgent_returnsOnlyAgentUsers() {
    // kind=AGENT 단일 필터 — HUMAN 은 결과에서 제외되어야 한다(개인 프로젝트 AI 어시스턴트 picker 등).
    String tag = "kindagent-" + System.nanoTime();
    Long humanUser = seedUser(tag + "-human@example.com", tag);
    membershipRepository.create(humanUser, TENANT_ID, "ACTIVE");

    Long agentUser = seedAgent(tag + "-agent");
    membershipRepository.create(agentUser, TENANT_ID, "ACTIVE");

    PageResponse<UserResponse> result = userService.getUsers(tag, 0, 20, "AGENT");
    List<Long> ids = result.content().stream().map(UserResponse::id).toList();

    assertThat(ids).contains(agentUser);
    assertThat(ids).doesNotContain(humanUser);
  }

  @Test
  void listByKind_excludesOtherTenantAgents() {
    // AGENT 목록(AGENT 관리 화면)도 active 테넌트로 스코프된다 — 다른 테넌트 AGENT 누출 방지.
    Long agentT1 = seedAgent("agent-t1-" + System.nanoTime());
    membershipRepository.create(agentT1, TENANT_ID, "ACTIVE");

    Long otherTenant =
        dsl.insertInto(TENANT)
            .set(TENANT.SLUG, "t3-" + System.nanoTime())
            .set(TENANT.NAME, "Tenant 3")
            .set(TENANT.STATUS, "ACTIVE")
            .returning(TENANT.ID)
            .fetchOne()
            .getId();
    Long agentT2 = seedAgent("agent-t2-" + System.nanoTime());
    membershipRepository.create(agentT2, otherTenant, "ACTIVE");

    List<UserResponse> agents = userService.listByKind("AGENT");
    List<Long> ids = agents.stream().map(UserResponse::id).toList();

    assertThat(ids).contains(agentT1);
    assertThat(ids).doesNotContain(agentT2);
  }

  @Test
  void listAgents_excludesPersonalAssistantsByDefault_includesWhenRequested() {
    // 워크스페이스 에이전트(관리자 생성) 1개 + 개인 비서 형태(__assistant_u*) 1개를 같은 테넌트에 시드.
    long nano = System.nanoTime();
    Long workspaceAgent = seedAgent("ws-agent-" + nano);
    membershipRepository.create(workspaceAgent, TENANT_ID, "ACTIVE");
    Long personalAgent = seedAgent("__assistant_u" + nano);
    membershipRepository.create(personalAgent, TENANT_ID, "ACTIVE");
    // testUser 를 personalAgent 의 소유자로 연결 → ownerName 검증.
    dsl.update(USER)
        .set(USER.PERSONAL_ASSISTANT_AGENT_ID, personalAgent)
        .where(USER.ID.eq(testUserId))
        .execute();

    // 기본(includePersonal=false): 개인 비서는 제외, 워크스페이스 에이전트만.
    List<Long> defaultIds = userService.listAgents(false).stream().map(AgentResponse::id).toList();
    assertThat(defaultIds).contains(workspaceAgent);
    assertThat(defaultIds).doesNotContain(personalAgent);

    // includePersonal=true: 둘 다 포함 + 유형/소유자 분류.
    List<AgentResponse> all = userService.listAgents(true);
    assertThat(all.stream().map(AgentResponse::id).toList())
        .contains(workspaceAgent, personalAgent);

    AgentResponse personal =
        all.stream().filter(a -> a.id().equals(personalAgent)).findFirst().orElseThrow();
    assertThat(personal.type()).isEqualTo(AgentResponse.TYPE_PERSONAL);
    assertThat(personal.ownerName()).isEqualTo("Test User");

    AgentResponse workspace =
        all.stream().filter(a -> a.id().equals(workspaceAgent)).findFirst().orElseThrow();
    assertThat(workspace.type()).isEqualTo(AgentResponse.TYPE_REGULAR);
    assertThat(workspace.ownerName()).isNull();
  }

  /** 검색 가능한 이름(tag)을 가진 HUMAN 사용자 시드. */
  private Long seedUser(String email, String name) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, email)
        .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
        .set(USER.NAME, name)
        .set(USER.EMAIL, email)
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** kind='AGENT' 사용자 시드. */
  private Long seedAgent(String username) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, username)
        .set(USER.NAME, username)
        .set(USER.EMAIL, username + "@example.com")
        .set(USER.KIND, "AGENT")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void getUserById_returnsUserWithRoles() {
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    UserDetailResponse result = userService.getUserById(testUserId);

    assertThat(result.id()).isEqualTo(testUserId);
    assertThat(result.username()).isEqualTo("testuser@example.com");
    assertThat(result.roles()).hasSize(1);
    assertThat(result.roles().get(0).name()).isEqualTo("ADMIN");
  }

  @Test
  void getUserById_notFound_throwsException() {
    assertThatThrownBy(() -> userService.getUserById(Long.MAX_VALUE))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void getUserById_otherTenantUser_throwsNotFound() {
    // #811 — user 는 전역 테이블이라 id 만으로 다른 테넌트 사용자 상세를 열람할 수 있으면 안 된다.
    // 비멤버 대상은 존재 자체를 숨기기 위해 404(UserNotFoundException)로 응답해야 한다.
    Long otherTenant = seedTenant();
    Long otherTenantUser = seedUser("othertenant-" + System.nanoTime() + "@example.com", "Other");
    membershipRepository.create(otherTenantUser, otherTenant, "ACTIVE");

    assertThatThrownBy(() -> userService.getUserById(otherTenantUser))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void setUserRoles_otherTenantUser_throwsNotFound() {
    // #811 — 자기 테넌트 ADMIN이 다른 테넌트 사용자에게 전역 역할(ADMIN 포함)을 부여할 수 있으면 안 된다.
    Long otherTenant = seedTenant();
    Long otherTenantUser =
        seedUser("othertenant-role-" + System.nanoTime() + "@example.com", "Other");
    membershipRepository.create(otherTenantUser, otherTenant, "ACTIVE");

    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    assertThatThrownBy(
            () ->
                userService.setUserRoles(otherTenantUser, List.of(adminRoleId), testUserId + 1000))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void setUserActive_otherTenantUser_throwsNotFound() {
    // #811 — 자기 테넌트 ADMIN이 다른 테넌트 사용자를 비활성화(DoS)할 수 있으면 안 된다.
    Long otherTenant = seedTenant();
    Long otherTenantUser =
        seedUser("othertenant-active-" + System.nanoTime() + "@example.com", "Other");
    membershipRepository.create(otherTenantUser, otherTenant, "ACTIVE");

    assertThatThrownBy(() -> userService.setUserActive(otherTenantUser, false, null))
        .isInstanceOf(UserNotFoundException.class);
  }

  /** 격리된 테스트용 테넌트 시드. */
  private Long seedTenant() {
    return dsl.insertInto(TENANT)
        .set(TENANT.SLUG, "t811-" + System.nanoTime())
        .set(TENANT.NAME, "Other Tenant")
        .set(TENANT.STATUS, "ACTIVE")
        .returning(TENANT.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void updateProfile_success() {
    userService.updateProfile(testUserId, "New Name", "new@example.com");

    UserDetailResponse updated = userService.getUserById(testUserId);
    assertThat(updated.name()).isEqualTo("New Name");
    assertThat(updated.email()).isEqualTo("new@example.com");
  }

  @Test
  void updateProfile_trimsName() {
    // WP-572: 앞뒤 공백은 다듬어 저장한다.
    userService.updateProfile(testUserId, "  김지훈  ", "test@example.com");

    assertThat(userService.getUserById(testUserId).name()).isEqualTo("김지훈");
  }

  @Test
  void updateProfile_invisibleOnlyName_rejected() {
    // WP-572: 제로폭 공백만 있는 이름은 보이지 않는 이름이라 거절한다.
    assertThatThrownBy(() -> userService.updateProfile(testUserId, "\u200B\u200B", null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("이름을 입력해 주세요");
    assertThat(userService.getUserById(testUserId).name()).isEqualTo("Test User");
  }

  @Test
  void updateProfile_controlCharName_rejected() {
    // WP-572: 줄바꿈·탭은 목록·멘션 표시를 깨뜨리므로 거절한다.
    assertThatThrownBy(() -> userService.updateProfile(testUserId, "a\nb\tc", null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("이름에 줄바꿈·탭 같은 제어 문자는 쓸 수 없습니다");
  }

  @Test
  void createMember_trimsName() {
    // WP-572: 관리자 구성원 추가도 이름 앞뒤 공백을 다듬어 저장한다.
    // WP-2819: 구성원 생성은 역할 부여 가드를 거치므로 호출자를 실제 관리자(ADMIN 역할)로 둔다.
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(
            USER_ROLE.ROLE_ID,
            dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID))
        .execute();
    MemberResponse created =
        userService.createMember(
            new CreateMemberRequest(
                "padded-name@example.com", null, "  정하늘  ", "Password123", "USER"),
            testUserId);

    assertThat(created.name()).isEqualTo("정하늘");
    assertThat(userService.getUserById(created.userId()).name()).isEqualTo("정하늘");
  }

  @Test
  void updateProfile_blankEmail_clearsToNull_andDoesNotCollide() {
    // WP-1098: 빈 문자열 이메일은 「이메일 없음」(null)으로 정리된다 — '' 가 저장되면 두 번째로 지우는 사람이 '' 끼리 겹쳐 409 를 받았다.
    Long other =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "blank-other@example.com")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Other User")
            .set(USER.EMAIL, "blank-other@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    userService.updateProfile(testUserId, "Test User", "");
    userService.updateProfile(other, "Other User", "");

    assertThat(dsl.select(USER.EMAIL).from(USER).where(USER.ID.eq(testUserId)).fetchOne().value1())
        .isNull();
    assertThat(dsl.select(USER.EMAIL).from(USER).where(USER.ID.eq(other)).fetchOne().value1())
        .isNull();
  }

  @Test
  void updateProfile_emailCaseVariantOfOther_throwsException() {
    // WP-613: 대소문자만 바꾼 남의 이메일도 같은 이메일이다 — 이메일로 사람을 찾는 곳(캘린더 참석자·운영자 조회)이 대소문자를 무시한다.
    dsl.insertInto(USER)
        .set(USER.USERNAME, "case-other@example.com")
        .set(USER.PASSWORD, "password")
        .set(USER.NAME, "Other User")
        .set(USER.EMAIL, "case-taken@example.com")
        .execute();

    assertThatThrownBy(
            () -> userService.updateProfile(testUserId, "New Name", "Case-Taken@EXAMPLE.com"))
        .isInstanceOf(EmailAlreadyExistsException.class)
        .hasMessage("이미 사용 중인 이메일입니다");
  }

  @Test
  void updateProfile_ownEmailCaseChange_allowed() {
    // 내 이메일의 대소문자만 바꾸는 것은 충돌이 아니다.
    userService.updateProfile(testUserId, "Test User", "Test@Example.com");

    assertThat(userService.getUserById(testUserId).email()).isEqualTo("Test@Example.com");
  }

  @Test
  void createMember_emailCaseVariantOfOther_throwsException() {
    assertThatThrownBy(
            () ->
                userService.createMember(
                    new CreateMemberRequest(
                        "case-member@example.com",
                        "TEST@example.COM",
                        "새 구성원",
                        "Password123",
                        "USER"),
                    testUserId))
        .isInstanceOf(EmailAlreadyExistsException.class);
  }

  @Test
  void caseOnlyDuplicateEmail_isRejectedByDb() {
    // WP-613 은 대소문자만 다른 이메일 두 계정이 있으면 누구인지 정할 수 없어 없음으로 봤다. WP-1156(V242)부터는 DB 가 lower(email) 고유
    // 인덱스로 그런 두 번째 계정을 막으므로, 대소문자를 달리 적어도 한 사람만 찾는다.
    dsl.insertInto(USER)
        .set(USER.USERNAME, "dup-case-a@example.com")
        .set(USER.PASSWORD, "password")
        .set(USER.NAME, "A")
        .set(USER.EMAIL, "dup-case@example.com")
        .execute();
    assertThatThrownBy(
            () ->
                dsl.insertInto(USER)
                    .set(USER.USERNAME, "dup-case-b@example.com")
                    .set(USER.PASSWORD, "password")
                    .set(USER.NAME, "B")
                    .set(USER.EMAIL, "DUP-CASE@example.com")
                    .execute())
        .isInstanceOf(DuplicateKeyException.class);
  }

  @Test
  void findByEmailIgnoreCase_differentCase_findsTheUser() {
    assertThat(userRepository.findByEmailIgnoreCase("TEST@example.com"))
        .hasValueSatisfying(u -> assertThat(u.id()).isEqualTo(testUserId));
  }

  @Test
  void updateProfile_emailConflict_throwsException() {
    dsl.insertInto(USER)
        .set(USER.USERNAME, "otheruser@example.com")
        .set(USER.PASSWORD, "password")
        .set(USER.NAME, "Other User")
        .set(USER.EMAIL, "taken@example.com")
        .execute();

    // WP-571: 다른 사람이 쓰는 이메일을 문구에 되돌려 싣지 않는다.
    assertThatThrownBy(() -> userService.updateProfile(testUserId, "New Name", "taken@example.com"))
        .isInstanceOf(EmailAlreadyExistsException.class)
        .hasMessage("이미 사용 중인 이메일입니다");
  }

  @Test
  void changePassword_success() {
    userService.changePassword(testUserId, "Password123", "newpassword", null, null);

    String storedPassword =
        dsl.select(USER.PASSWORD).from(USER).where(USER.ID.eq(testUserId)).fetchOne(USER.PASSWORD);
    assertThat(passwordEncoder.matches("newpassword", storedPassword)).isTrue();
  }

  @Test
  void changePassword_wrongCurrentPassword_throwsException() {
    // 현재 비밀번호 불일치 → 400 Bad Request를 위한 IllegalArgumentException (#27)
    assertThatThrownBy(
            () -> userService.changePassword(testUserId, "wrongpass", "newpass", null, null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("현재 비밀번호가 올바르지 않습니다");
  }

  @Test
  void setUserRoles_unknownRole_isRejectedInKorean() {
    // WP-570: 없는(또는 이 워크스페이스에 없는) 역할 id 가 FK 위반 → 영어 409 로 새던 결함.
    assertThatThrownBy(() -> userService.setUserRoles(testUserId, List.of(999_999L), null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("없는 역할이 포함되어 있습니다");
  }

  @Test
  void setUserRoles_success() {
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    Long userRoleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);

    // callerId를 testUserId와 다르게 설정하여 자기 자신 역할 제거 보호 로직 비활성화.
    // WP-567: 역할 변경이 행위자를 감사 로그(user FK)에 남기므로 실제 사용자여야 한다.
    Long callerId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "role-caller@example.com")
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Role Caller")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // WP-599: 역할을 주고빼는 사람은 그만한 권한이 있어야 한다 — 호출자를 ADMIN 으로 둔다.
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, callerId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();
    userService.setUserRoles(testUserId, List.of(adminRoleId, userRoleId), callerId);

    UserDetailResponse detail = userService.getUserById(testUserId);
    assertThat(detail.roles()).hasSize(2);
  }

  @Test
  void setUserActive_self_isRejected() {
    // WP-568: 자기 ADMIN 제거처럼 자기 자신 정지도 서버가 막는다(화면만 막으면 API·AI 확인카드 경로로 잠길 수 있다).
    assertThatThrownBy(() -> userService.setUserActive(testUserId, false, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("자기 자신은 정지할 수 없습니다");
    assertThatThrownBy(() -> userService.validateSetActive(testUserId, false, testUserId))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(userService.getUserById(testUserId).isActive()).isTrue();
  }

  @Test
  void setUserActive_globallyInactiveAccount_rejectsActivation() {
    // WP-2921: 계정 자체가 꺼진(is_active=false) 구성원은 워크스페이스에서 켜도 아무것도 안 바뀐다 —
    // 성공(204·「활성」)으로 가장하지 말고 서버가 거절한다.
    Long offId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "wp2921-off")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "WP-2921 꺼진 계정")
            .set(USER.EMAIL, "wp2921-off@example.com")
            .set(USER.IS_ACTIVE, false)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    membershipRepository.create(offId, TENANT_ID, "ACTIVE");

    assertThatThrownBy(() -> userService.setUserActive(offId, true, null))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("계정 자체가 비활성이라 워크스페이스 활성 상태를 켜 수 없습니다");
    // 확인 카드 사전검증도 같은 술어라 같은 이유로 막힌다.
    assertThatThrownBy(() -> userService.validateSetActive(offId, true, null))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("계정 자체가 비활성이라 워크스페이스 활성 상태를 켜 수 없습니다");
    // 멤버십은 그대로 ACTIVE — 바뀐 것이 없다.
    assertThat(membershipRepository.findStatus(offId, TENANT_ID).orElse(null)).isEqualTo("ACTIVE");

    // 정지(active:false)는 그대로 허용한다 — 계정이 꺼진 대상도 멤버십 정지는 유효하다.
    userService.setUserActive(offId, false, null);
    assertThat(membershipRepository.findStatus(offId, TENANT_ID).orElse(null))
        .isEqualTo("SUSPENDED");
  }

  @Test
  void setUserActive_globallyInactiveNonMember_throwsNotFound() {
    // WP-2921·#811: 전역이 꺼진(is_active=false) 계정이면서 이 워크스페이스 비멤버는 활성화를 시도해도
    // 409(IllegalStateException) 가 아니라 404(UserNotFoundException) — 전역 활성 검사가
    // requireMember 뒤에 있음을 고정한다. 다른 테넌트 멤버십은 만들지 않는다
    // (현재 테넌트 멤버십이 없으면 비멤버 판정에 충분하다 — #811 시드 방식은 참고만 한다).
    Long offNonMemberId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "wp2921-off-nm-" + System.nanoTime())
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "WP-2921 꺼진 비멤버")
            .set(USER.EMAIL, "wp2921-off-nm-" + System.nanoTime() + "@example.com")
            .set(USER.IS_ACTIVE, false)
            .returning(USER.ID)
            .fetchOne()
            .getId();

    assertThatThrownBy(() -> userService.setUserActive(offNonMemberId, true, null))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void setUserActive_success() {
    // 일반 유저(ADMIN 아님) 비활성화는 정상 동작
    userService.setUserActive(testUserId, false, null);

    UserDetailResponse detail = userService.getUserById(testUserId);
    assertThat(detail.isActive()).isFalse();
  }

  @Test
  void setUserActive_lastAdmin_throwsException() {
    // 유일한 활성 ADMIN 계정을 비활성화하면 IllegalStateException (#146)
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    // testUserId에게 ADMIN 역할 부여
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 시스템에 활성 ADMIN이 testUserId 하나뿐인 상태에서 비활성화 시도
    // (setUp의 testUserId 외 다른 ADMIN이 없는 경우를 가정 — IntegrationTestBase 격리 환경)
    assertThatThrownBy(() -> userService.setUserActive(testUserId, false, null))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("마지막 활성 ADMIN");
  }

  @Test
  void setUserActive_lastAdmin_allowActivation() {
    // 비활성 ADMIN을 다시 활성화하는 것은 항상 허용
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 먼저 다른 ADMIN을 하나 더 만들어 비활성화 가능 상태로
    Long adminUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "admin2@example.com")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "Admin 2")
            .set(USER.EMAIL, "admin2@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // #811 — setUserActive 는 대상이 active 테넌트 멤버인지 검증한다. WP-417 — 「비활성」은 이제 전역 is_active 가 아니라 이
    // 워크스페이스 멤버십 정지(SUSPENDED)이므로 정지된 멤버십으로 시드한다(정지된 멤버도 멤버로 보아 재활성화 가능).
    membershipRepository.create(adminUserId, TENANT_ID, "SUSPENDED");

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, adminUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 비활성 ADMIN 계정 활성화 — 예외 없이 성공해야 함
    userService.setUserActive(adminUserId, true, null);

    UserDetailResponse detail = userService.getUserById(adminUserId);
    assertThat(detail.isActive()).isTrue();
  }

  @Test
  void setUserActive_multipleAdmins_allowDeactivation() {
    // 활성 ADMIN이 2명 이상이면 한 명 비활성화 허용 (#146)
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    Long secondAdminId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "admin3@example.com")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "Admin 3")
            .set(USER.EMAIL, "admin3@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // WP-417 — 활성 ADMIN 수는 이 워크스페이스 멤버십이 ACTIVE 인 ADMIN 만 센다.
    membershipRepository.create(secondAdminId, TENANT_ID, "ACTIVE");

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, secondAdminId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 2명의 활성 ADMIN 중 한 명 비활성화 — 예외 없이 성공해야 함
    userService.setUserActive(testUserId, false, null);

    UserDetailResponse detail = userService.getUserById(testUserId);
    assertThat(detail.isActive()).isFalse();
  }
}
