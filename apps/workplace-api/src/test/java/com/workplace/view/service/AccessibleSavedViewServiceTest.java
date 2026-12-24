package com.workplace.view.service;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.view.dto.AccessibleSavedViewResponse;
import com.workplace.view.dto.SaveViewRequest;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** AccessibleSavedViewService 통합 테스트(WP-2319) — 볼 수 있는 프로젝트·모든 이슈 뷰의 범위와 정렬. */
@Transactional
class AccessibleSavedViewServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AccessibleSavedViewService service;
  @Autowired AllIssuesSavedViewService allIssuesService;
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

  private ProjectResponse newProject(Long ownerId, String prefix, String name) {
    return projectService.create(
        ownerId, new CreateProjectRequest(uniqueProjectKey(prefix.toUpperCase()), name, "x"));
  }

  private SaveViewRequest req(String name, String query, String visibility) {
    return new SaveViewRequest(name, query, visibility);
  }

  private static List<Long> ids(List<AccessibleSavedViewResponse> list) {
    return list.stream().map(AccessibleSavedViewResponse::id).toList();
  }

  @Test
  void includesOwnAndSharedProjectViews_inMemberProjects() {
    Long me = createUser("ac1m");
    Long other = createUser("ac1o");
    var p = newProject(me, "acp", "접근 프로젝트");
    memberRepository.insert(p.id(), other, "MEMBER");
    var mine = projectViewService.create(me, p.key(), req("내 비공개", "a=1", "PRIVATE"));
    var shared = projectViewService.create(other, p.key(), req("남의 공유", "a=2", "SHARED"));
    var hidden = projectViewService.create(other, p.key(), req("남의 비공개", "a=3", "PRIVATE"));

    var list = service.list(me);

    assertThat(ids(list)).contains(mine.id(), shared.id()).doesNotContain(hidden.id());
    assertThat(list)
        .filteredOn(r -> r.id().equals(shared.id()))
        .singleElement()
        .satisfies(
            r -> {
              assertThat(r.mine()).isFalse();
              assertThat(r.visibility()).isEqualTo("SHARED");
              assertThat(r.projectId()).isEqualTo(p.id());
              assertThat(r.projectKey()).isEqualTo(p.key());
              assertThat(r.projectName()).isEqualTo("접근 프로젝트");
            });
    assertThat(list)
        .filteredOn(r -> r.id().equals(mine.id()))
        .singleElement()
        .satisfies(r -> assertThat(r.mine()).isTrue());
  }

  @Test
  void excludesViews_ofNonMemberOrDeletedProjects() {
    Long me = createUser("ac2m");
    Long other = createUser("ac2o");
    var foreign = newProject(other, "acf", "남의 프로젝트");
    var foreignView = projectViewService.create(other, foreign.key(), req("공유", "a=1", "SHARED"));
    var deleted = newProject(me, "acd", "지워질 프로젝트");
    var deletedView = projectViewService.create(me, deleted.key(), req("내 뷰", "a=1", "PRIVATE"));
    dsl.update(PROJECT)
        .set(PROJECT.DELETED_AT, OffsetDateTime.now())
        .where(PROJECT.ID.eq(deleted.id()))
        .execute();

    assertThat(ids(service.list(me))).doesNotContain(foreignView.id(), deletedView.id());
  }

  @Test
  void includesAllIssuesViews_withNullProject() {
    Long me = createUser("ac3m");
    Long other = createUser("ac3o");
    var secret = newProject(other, "acs", "비밀 프로젝트");
    var mine = allIssuesService.create(me, req("내 모든이슈", "group=status", "PRIVATE"));
    var shared = allIssuesService.create(other, req("남의 공유", "group=status", "SHARED"));
    var unseen =
        allIssuesService.create(other, req("못 보는 공유", "project=" + secret.key(), "SHARED"));

    var list = service.list(me);

    assertThat(ids(list)).contains(mine.id(), shared.id()).doesNotContain(unseen.id());
    assertThat(list)
        .filteredOn(r -> r.id().equals(mine.id()) || r.id().equals(shared.id()))
        .hasSize(2)
        .allSatisfy(
            r -> {
              assertThat(r.projectId()).isNull();
              assertThat(r.projectKey()).isNull();
              assertThat(r.projectName()).isNull();
            });
    assertThat(list)
        .filteredOn(r -> r.id().equals(mine.id()))
        .singleElement()
        .satisfies(r -> assertThat(r.mine()).isTrue());
  }

  @Test
  void ordersAllIssuesFirst_thenProjectName_thenViewName() {
    Long me = createUser("ac4m");
    var pb = newProject(me, "acb", "bravo 프로젝트");
    var pa = newProject(me, "aca", "Alpha 프로젝트");
    var b1 = projectViewService.create(me, pb.key(), req("a뷰", "a=1", "PRIVATE"));
    var a2 = projectViewService.create(me, pa.key(), req("b뷰", "a=1", "PRIVATE"));
    var a1 = projectViewService.create(me, pa.key(), req("A뷰", "a=1", "PRIVATE"));
    var all2 = allIssuesService.create(me, req("z모두", "group=status", "PRIVATE"));
    var all1 = allIssuesService.create(me, req("B모두", "group=status", "PRIVATE"));

    var mineIds = List.of(all1.id(), all2.id(), a1.id(), a2.id(), b1.id());
    var ordered = ids(service.list(me)).stream().filter(mineIds::contains).toList();

    // 모든 이슈(이름 대소문자 무시) → Alpha 프로젝트(뷰 이름) → bravo 프로젝트.
    assertThat(ordered).containsExactly(all1.id(), all2.id(), a1.id(), a2.id(), b1.id());
  }

  @Test
  void keepsViewsContiguous_whenTwoProjectsShareTheSameName() {
    Long me = createUser("ac5m");
    // 이름이 같은 두 프로젝트 — 뷰 이름이 알파벳으로 번갈아 놓여도(a,c / b,d) 프로젝트별로 묶여야 한다.
    var p1 = newProject(me, "acs", "같은 이름");
    var p2 = newProject(me, "act", "같은 이름");
    var v1a = projectViewService.create(me, p1.key(), req("a", "a=1", "PRIVATE"));
    var v1c = projectViewService.create(me, p1.key(), req("c", "a=1", "PRIVATE"));
    var v2b = projectViewService.create(me, p2.key(), req("b", "a=1", "PRIVATE"));
    var v2d = projectViewService.create(me, p2.key(), req("d", "a=1", "PRIVATE"));

    var mineIds = List.of(v1a.id(), v1c.id(), v2b.id(), v2d.id());
    var ordered = ids(service.list(me)).stream().filter(mineIds::contains).toList();

    // 프로젝트 id 순(p1 먼저)으로 각 프로젝트의 뷰가 이어져야 한다 — 이름만 보면 a,b,c,d 로 섞인다.
    assertThat(ordered).containsExactly(v1a.id(), v1c.id(), v2b.id(), v2d.id());
  }

  /** WP-3449: 「모든 이슈」 뷰가 먼저이고, 그 안의 뷰 이름·프로젝트 이름·프로젝트 뷰 이름이 모두 한글 먼저. */
  @Test
  void ordersKoreanFirst_forAllIssuesProjectAndViewNames() {
    Long me = createUser("ac6m");
    var zed = newProject(me, "acz", "Zed");
    var ha = newProject(me, "ach", "하준");
    var kang = newProject(me, "ack", "강민서");
    var zedView = projectViewService.create(me, zed.key(), req("v", "a=1", "PRIVATE"));
    var haView = projectViewService.create(me, ha.key(), req("v", "a=1", "PRIVATE"));
    var kangZ = projectViewService.create(me, kang.key(), req("Zed", "a=1", "PRIVATE"));
    var kangH = projectViewService.create(me, kang.key(), req("하준", "a=1", "PRIVATE"));
    var kangK = projectViewService.create(me, kang.key(), req("강민서", "a=1", "PRIVATE"));
    var allZ = allIssuesService.create(me, req("Zed", "group=status", "PRIVATE"));
    var allH = allIssuesService.create(me, req("하준", "group=status", "PRIVATE"));
    var allK = allIssuesService.create(me, req("강민서", "group=status", "PRIVATE"));

    var expected =
        List.of(
            allK.id(),
            allH.id(),
            allZ.id(),
            kangK.id(),
            kangH.id(),
            kangZ.id(),
            haView.id(),
            zedView.id());

    assertThat(ids(service.list(me)).stream().filter(expected::contains).toList())
        .containsExactlyElementsOf(expected);
  }
}
