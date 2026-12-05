package com.workplace.view.service;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.view.dto.SaveViewRequest;
import com.workplace.view.dto.SavedViewResponse;
import com.workplace.view.exception.SavedViewAccessDeniedException;
import com.workplace.view.exception.SavedViewNameDuplicatedException;
import com.workplace.view.exception.SavedViewNotFoundException;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** AllIssuesSavedViewService 통합 테스트(WP-2318) — 모든 이슈 뷰의 공유 범위·소유 권한·이름 중복·프로젝트 경로와의 분리. */
@Transactional
class AllIssuesSavedViewServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AllIssuesSavedViewService service;
  @Autowired SavedViewService projectViewService;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository memberRepository;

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
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  private ProjectResponse newProject(Long ownerId, String prefix) {
    return projectService.create(
        ownerId,
        new CreateProjectRequest(uniqueProjectKey(prefix.toUpperCase()), "P-" + prefix, "x"));
  }

  private SaveViewRequest req(String name, String query, String visibility) {
    return new SaveViewRequest(name, query, visibility);
  }

  @Test
  void create_andListMine() {
    Long owner = createUser("ai1");
    var v = service.create(owner, req("내 뷰", "group=status", "PRIVATE"));
    assertThat(service.list(owner))
        .filteredOn(r -> r.id().equals(v.id()))
        .singleElement()
        .satisfies(r -> assertThat(r.mine()).isTrue());
  }

  @Test
  void duplicateNameIgnoringCase_conflicts() {
    Long owner = createUser("ai2");
    service.create(owner, req("Bug", "group=status", "PRIVATE"));
    // 위반 한 번이면 테스트 트랜잭션이 중단 상태가 되므로 대소문자 변형은 한 가지만 확인한다.
    assertThatThrownBy(() -> service.create(owner, req("bUG", "group=none", "PRIVATE")))
        .isInstanceOf(SavedViewNameDuplicatedException.class);
  }

  @Test
  void sameNameAsProjectView_allowed() {
    Long owner = createUser("ai3");
    var p = newProject(owner, "aia");
    projectViewService.create(owner, p.key(), req("내 뷰", "priority=HIGH", "PRIVATE"));
    var v = service.create(owner, req("내 뷰", "group=status", "PRIVATE"));
    assertThat(v.name()).isEqualTo("내 뷰");
  }

  @Test
  void sharedVisibleToTenantMember_whenNoProjectKeys() {
    Long owner = createUser("ai4o");
    Long other = createUser("ai4m");
    var v = service.create(owner, req("공유", "group=status", "SHARED"));
    assertThat(service.list(other))
        .filteredOn(r -> r.id().equals(v.id()))
        .singleElement()
        .satisfies(r -> assertThat(r.mine()).isFalse());
  }

  @Test
  void sharedHidden_whenCannotSeeAnyConditionProject() {
    Long owner = createUser("ai5o");
    Long other = createUser("ai5b");
    var secret = newProject(owner, "sec");
    var open1 = newProject(owner, "opn");
    memberRepository.insert(open1.id(), other, "MEMBER");
    var onlySecret = service.create(owner, req("비밀", "project=" + secret.key(), "SHARED"));
    var mixed =
        service.create(owner, req("섞임", "project=" + secret.key() + "%2C" + open1.key(), "SHARED"));
    var ids = service.list(other).stream().map(SavedViewResponse::id).toList();
    assertThat(ids).doesNotContain(onlySecret.id()).contains(mixed.id());
  }

  @Test
  void sharedHiddenToCaller_mutations404_evenForAdmin() {
    Long owner = createUser("ai9o");
    Long other = createUser("ai9b");
    Long admin = withMembership(createUser("ai9a"));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    var secret = newProject(owner, "hid");
    var v = service.create(owner, req("숨김", "project=" + secret.key(), "SHARED"));
    for (Long caller : new Long[] {other, admin}) {
      assertThatThrownBy(() -> service.update(caller, v.id(), req("x", "q=1", "SHARED")))
          .isInstanceOf(SavedViewNotFoundException.class);
      assertThatThrownBy(() -> service.pin(caller, v.id(), true))
          .isInstanceOf(SavedViewNotFoundException.class);
      assertThatThrownBy(() -> service.delete(caller, v.id()))
          .isInstanceOf(SavedViewNotFoundException.class);
    }
    // 소유자의 뷰는 그대로 남아 있다.
    assertThat(service.list(owner)).extracting(SavedViewResponse::id).contains(v.id());
  }

  @Test
  void privateOfOthers_hidden_and404() {
    Long owner = createUser("ai6o");
    Long other = createUser("ai6b");
    var v = service.create(owner, req("몰래", "group=status", "PRIVATE"));
    assertThat(service.list(other)).extracting(SavedViewResponse::id).doesNotContain(v.id());
    assertThatThrownBy(() -> service.update(other, v.id(), req("x", "q=1", "PRIVATE")))
        .isInstanceOf(SavedViewNotFoundException.class);
    assertThatThrownBy(() -> service.pin(other, v.id(), true))
        .isInstanceOf(SavedViewNotFoundException.class);
    assertThatThrownBy(() -> service.delete(other, v.id()))
        .isInstanceOf(SavedViewNotFoundException.class);
  }

  @Test
  void updateAndPin_ownerOnly() {
    Long owner = createUser("ai7o");
    Long other = createUser("ai7b");
    var v = service.create(owner, req("공유", "group=status", "SHARED"));
    assertThatThrownBy(() -> service.update(other, v.id(), req("x", "q=1", "SHARED")))
        .isInstanceOf(SavedViewAccessDeniedException.class);
    assertThatThrownBy(() -> service.pin(other, v.id(), true))
        .isInstanceOf(SavedViewAccessDeniedException.class);
    assertThat(service.pin(owner, v.id(), true).pinned()).isTrue();
    assertThat(service.update(owner, v.id(), req("새이름", "q=2", "SHARED")).name()).isEqualTo("새이름");
  }

  @Test
  void deleteShared_byTenantAdmin_ok_byMember_forbidden() {
    Long owner = createUser("ai8o");
    Long member = createUser("ai8m");
    Long admin = withMembership(createUser("ai8a"));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    var v = service.create(owner, req("공유", "group=status", "SHARED"));
    assertThatThrownBy(() -> service.delete(member, v.id()))
        .isInstanceOf(SavedViewAccessDeniedException.class);
    service.delete(admin, v.id());
    assertThat(service.list(owner)).extracting(SavedViewResponse::id).doesNotContain(v.id());
  }

  @Test
  void projectViewId_onMePath_404() {
    Long owner = createUser("ai9");
    var p = newProject(owner, "aib");
    var pv = projectViewService.create(owner, p.key(), req("프로젝트뷰", "priority=HIGH", "PRIVATE"));
    assertThatThrownBy(() -> service.update(owner, pv.id(), req("x", "q=1", "PRIVATE")))
        .isInstanceOf(SavedViewNotFoundException.class);
    assertThatThrownBy(() -> service.pin(owner, pv.id(), true))
        .isInstanceOf(SavedViewNotFoundException.class);
    assertThatThrownBy(() -> service.delete(owner, pv.id()))
        .isInstanceOf(SavedViewNotFoundException.class);
  }

  @Test
  void allIssuesViewId_onProjectPath_404() {
    Long owner = createUser("ai10");
    var p = newProject(owner, "aic");
    var av = service.create(owner, req("모든이슈뷰", "group=status", "PRIVATE"));
    assertThatThrownBy(
            () -> projectViewService.update(owner, p.key(), av.id(), req("x", "q=1", "PRIVATE")))
        .isInstanceOf(SavedViewNotFoundException.class);
    assertThatThrownBy(() -> projectViewService.togglePin(owner, p.key(), av.id(), true))
        .isInstanceOf(SavedViewNotFoundException.class);
    assertThatThrownBy(() -> projectViewService.delete(owner, p.key(), av.id()))
        .isInstanceOf(SavedViewNotFoundException.class);
  }
}
