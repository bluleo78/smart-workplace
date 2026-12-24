package com.workplace.view.service;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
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

/** SavedViewService 통합 테스트 — 가시성 격리, 소유/공유 권한, CRUD, 중복. */
@Transactional
class SavedViewServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired SavedViewService service;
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

  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private ProjectResponse newProject(Long ownerId, String prefix) {
    return projectService.create(
        ownerId, new CreateProjectRequest(uniqueKey(prefix), "P-" + prefix, "x"));
  }

  private SaveViewRequest req(String name, String query, String visibility) {
    return new SaveViewRequest(name, query, visibility);
  }

  @Test
  void member_creates_private_view_and_marks_mine() {
    Long owner = createUser("v");
    ProjectResponse p = newProject(owner, "VA");
    var resp = service.create(owner, p.key(), req("내 HIGH", "priority=HIGH", "PRIVATE"));
    assertThat(resp.name()).isEqualTo("내 HIGH");
    assertThat(resp.query()).isEqualTo("priority=HIGH");
    assertThat(resp.visibility()).isEqualTo("PRIVATE");
    assertThat(resp.mine()).isTrue();
  }

  @Test
  void private_view_hidden_from_others_shared_visible() {
    Long owner = createUser("vo");
    Long member = createUser("vm");
    ProjectResponse p = newProject(owner, "VB");
    memberRepository.insert(p.id(), member, "MEMBER");
    service.create(owner, p.key(), req("owner-private", "q=x", "PRIVATE"));
    service.create(owner, p.key(), req("owner-shared", "q=y", "SHARED"));

    var memberSees = service.list(member, p.key());
    assertThat(memberSees).extracting(SavedViewResponse::name).containsExactly("owner-shared");
    var ownerSees = service.list(owner, p.key());
    assertThat(ownerSees)
        .extracting(SavedViewResponse::name)
        .containsExactlyInAnyOrder("owner-private", "owner-shared");
  }

  @Test
  void mine_flag_false_for_others_shared_view() {
    Long owner = createUser("vo2");
    Long member = createUser("vm2");
    ProjectResponse p = newProject(owner, "VC");
    memberRepository.insert(p.id(), member, "MEMBER");
    service.create(owner, p.key(), req("shared", "q=z", "SHARED"));
    var seen = service.list(member, p.key());
    assertThat(seen).hasSize(1);
    assertThat(seen.get(0).mine()).isFalse();
  }

  @Test
  void non_owner_member_cannot_update_others_shared_view_403() {
    Long owner = createUser("vo3");
    Long member = createUser("vm3");
    ProjectResponse p = newProject(owner, "VD");
    memberRepository.insert(p.id(), member, "MEMBER");
    var v = service.create(owner, p.key(), req("shared", "q=a", "SHARED"));
    assertThatThrownBy(() -> service.update(member, p.key(), v.id(), req("hack", "q=b", "SHARED")))
        .isInstanceOf(SavedViewAccessDeniedException.class);
  }

  @Test
  void update_others_private_view_hidden_as_404() {
    // 타인의 PRIVATE 뷰는 목록에 보이지 않으므로 수정 시도 시 존재 은닉(404) — 권한 거부(403)가 아님.
    Long owner = createUser("vo3p");
    Long member = createUser("vm3p");
    ProjectResponse p = newProject(owner, "VDP");
    memberRepository.insert(p.id(), member, "MEMBER");
    var v = service.create(owner, p.key(), req("owner-private", "q=a", "PRIVATE"));
    assertThatThrownBy(() -> service.update(member, p.key(), v.id(), req("hack", "q=b", "PRIVATE")))
        .isInstanceOf(SavedViewNotFoundException.class);
  }

  @Test
  void project_owner_can_delete_shared_view_of_other() {
    Long owner = createUser("vo4");
    Long member = createUser("vm4");
    ProjectResponse p = newProject(owner, "VE");
    memberRepository.insert(p.id(), member, "MEMBER");
    var v = service.create(member, p.key(), req("m-shared", "q=c", "SHARED"));
    service.delete(owner, p.key(), v.id());
    assertThat(service.list(owner, p.key())).isEmpty();
  }

  @Test
  void duplicate_name_same_owner_throws_409() {
    Long owner = createUser("vo5");
    ProjectResponse p = newProject(owner, "VF");
    service.create(owner, p.key(), req("dup", "q=1", "PRIVATE"));
    assertThatThrownBy(() -> service.create(owner, p.key(), req("dup", "q=2", "PRIVATE")))
        .isInstanceOf(SavedViewNameDuplicatedException.class);
  }

  /** WP-911 — 같은 사람의 뷰는 대소문자만 다른 이름도 409. */
  @Test
  void case_only_different_name_same_owner_throws_409() {
    Long owner = createUser("vo5c");
    ProjectResponse p = newProject(owner, "VFC");
    service.create(owner, p.key(), req("CaseSV", "q=1", "PRIVATE"));
    assertThatThrownBy(() -> service.create(owner, p.key(), req("caseSV", "q=2", "PRIVATE")))
        .isInstanceOf(SavedViewNameDuplicatedException.class);
  }

  @Test
  void list_requires_membership() {
    Long owner = createUser("vo6");
    Long outsider = createUser("out6");
    ProjectResponse p = newProject(owner, "VG");
    assertThatThrownBy(() -> service.list(outsider, p.key()))
        .isInstanceOf(ProjectNotFoundException.class);
  }

  @Test
  void owner_can_delete_own_private_view() {
    Long owner = createUser("vo-del");
    ProjectResponse p = newProject(owner, "VH");
    var v = service.create(owner, p.key(), req("mine", "q=1", "PRIVATE"));
    service.delete(owner, p.key(), v.id());
    assertThat(service.list(owner, p.key())).isEmpty();
  }

  @Test
  void delete_others_private_view_hidden_as_404_even_for_project_owner() {
    // 프로젝트 OWNER 모더레이션은 SHARED 뷰에 한정 — 타인의 PRIVATE 뷰는 존재 은닉(404).
    Long owner = createUser("vo-priv");
    Long member = createUser("vm-priv");
    ProjectResponse p = newProject(owner, "VI");
    memberRepository.insert(p.id(), member, "MEMBER");
    var v = service.create(member, p.key(), req("m-private", "q=d", "PRIVATE"));
    assertThatThrownBy(() -> service.delete(owner, p.key(), v.id()))
        .isInstanceOf(SavedViewNotFoundException.class);
  }

  @Test
  void non_owner_member_cannot_delete_others_shared_view_403() {
    Long owner = createUser("vo-nd");
    Long member = createUser("vm-nd");
    ProjectResponse p = newProject(owner, "VJ");
    memberRepository.insert(p.id(), member, "MEMBER");
    var v = service.create(owner, p.key(), req("shared", "q=e", "SHARED"));
    assertThatThrownBy(() -> service.delete(member, p.key(), v.id()))
        .isInstanceOf(SavedViewAccessDeniedException.class);
  }

  @Test
  void togglePin_setsPinned_andReflectedInList() {
    // owner 의 PRIVATE 뷰를 고정/해제하고 목록 응답의 pinned 플래그가 반영되는지 검증.
    Long ownerId = createUser("vo-pin");
    ProjectResponse p = newProject(ownerId, "VK");
    String projectKey = p.key();
    Long viewId = service.create(ownerId, projectKey, req("mine", "q=p", "PRIVATE")).id();

    service.togglePin(ownerId, projectKey, viewId, true);
    var pinned =
        service.list(ownerId, projectKey).stream()
            .filter(v -> v.id().equals(viewId))
            .findFirst()
            .orElseThrow();
    assertThat(pinned.pinned()).isTrue();

    service.togglePin(ownerId, projectKey, viewId, false);
    var unpinned =
        service.list(ownerId, projectKey).stream()
            .filter(v -> v.id().equals(viewId))
            .findFirst()
            .orElseThrow();
    assertThat(unpinned.pinned()).isFalse();
  }

  @Test
  void togglePin_othersPrivateView_throwsNotFound() {
    // 타인의 PRIVATE 뷰는 존재 은닉(404) — 고정 시도 시 SavedViewNotFoundException.
    Long ownerId = createUser("vo-pin2");
    Long otherMemberId = createUser("vm-pin2");
    ProjectResponse p = newProject(ownerId, "VL");
    String projectKey = p.key();
    memberRepository.insert(p.id(), otherMemberId, "MEMBER");
    Long viewId = service.create(ownerId, projectKey, req("owner-private", "q=p", "PRIVATE")).id();

    assertThatThrownBy(() -> service.togglePin(otherMemberId, projectKey, viewId, true))
        .isInstanceOf(SavedViewNotFoundException.class);
  }

  /** WP-3449: 저장된 보기는 한글 먼저인 이름순이다. 이름은 대소문자만 달라도 겹쳐 Bob 은 뺀다. */
  @Test
  void list_orders_korean_first() {
    Long owner = createUser("vo-order");
    ProjectResponse p = newProject(owner, "VN");
    NameOrderSamples.INPUT_CASE_UNIQUE.forEach(
        n -> service.create(owner, p.key(), req(n, "q=x", "PRIVATE")));

    assertThat(service.list(owner, p.key()))
        .extracting(SavedViewResponse::name)
        .containsExactlyElementsOf(NameOrderSamples.SORTED_CASE_UNIQUE);
  }
}
