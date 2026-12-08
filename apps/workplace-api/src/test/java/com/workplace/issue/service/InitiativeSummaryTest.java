package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.InitiativeOpenIssuesResponse;
import com.workplace.issue.dto.InitiativeSummaryResponse;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이니셔티브의 담긴 에픽 요약·미완료 이슈 조회(WP-2510) 통합 테스트.
 *
 * <p>픽스처: owner 가 팀 프로젝트 PLN(이니셔티브)·CLA·SYN 을 가진다. CLA 에픽 E1(하위 3: 완료·취소·진행), SYN 에픽 E2(하위 2: 할 일),
 * PLN 에픽 E3(하위 0). memberP 는 PLN 멤버일 뿐 CLA·SYN 은 읽을 수 없다.
 */
@Transactional
class InitiativeSummaryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueService issueService;
  @Autowired IssueTypeRepository typeRepository;
  @Autowired ProjectService projectService;
  @Autowired InitiativeSummaryService summaryService;
  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwtTokenProvider;

  private Long owner;
  private Long memberP;
  private ProjectResponse pln;
  private ProjectResponse cla;
  private ProjectResponse syn;
  private IssueResponse initiative;
  private IssueResponse e1;
  private IssueResponse e2;
  private IssueResponse e3;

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
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  private ProjectResponse newProject(String prefix) {
    return projectService.create(
        owner, new CreateProjectRequest(uniqueProjectKey(prefix), "P-" + prefix, "x", "TEAM"));
  }

  private long typeId(ProjectResponse p, String name) {
    return typeRepository.findByProjectAndName(p.id(), name).orElseThrow().id();
  }

  private IssueResponse create(
      ProjectResponse p, String title, Long typeId, Integer parentNumber, String parentKey) {
    return issueService.create(
        owner,
        p.key(),
        new CreateIssueRequest(
            title,
            null,
            null,
            null,
            null,
            typeId,
            parentNumber,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            parentKey));
  }

  /** 이니셔티브 아래 에픽 — 같은 프로젝트면 번호, 다른 프로젝트면 키로 이니셔티브를 가리킨다. */
  private IssueResponse epic(ProjectResponse p, String title) {
    return p.id().equals(pln.id())
        ? create(p, title, typeId(p, "EPIC"), initiative.number(), null)
        : create(p, title, typeId(p, "EPIC"), null, pln.key() + "-" + initiative.number());
  }

  /** 에픽 아래 같은 프로젝트 하위 이슈 — 유형은 기본. */
  private IssueResponse child(ProjectResponse p, IssueResponse parent, String title) {
    return create(p, title, null, parent.number(), null);
  }

  private void dates(IssueResponse epic, LocalDate start, LocalDate due) {
    dsl.update(ISSUE)
        .set(ISSUE.START_DATE, start)
        .set(ISSUE.DUE_DATE, due)
        .where(ISSUE.ID.eq(epic.id()))
        .execute();
  }

  private static String key(ProjectResponse p, IssueResponse i) {
    return p.key() + "-" + i.number();
  }

  @BeforeEach
  void seed() {
    owner = createUser("iso");
    memberP = createUser("isp");
    pln = newProject("PLN");
    cla = newProject("CLA");
    syn = newProject("SYN");
    projectService.addMember(owner, pln.key(), new AddMemberRequest(memberP, "MEMBER"));
    initiative = create(pln, "이니셔티브", typeId(pln, "INITIATIVE"), null, null);

    e1 = epic(cla, "E1");
    dates(e1, LocalDate.of(2026, 11, 3), LocalDate.of(2026, 12, 20));
    var c1 = child(cla, e1, "c1");
    var c2 = child(cla, e1, "c2");
    child(cla, e1, "c3");
    issueService.updateStatus(owner, cla.key(), c1.number(), "DONE");
    issueService.updateStatus(owner, cla.key(), c2.number(), "CANCELED");

    e2 = epic(syn, "E2");
    dates(e2, null, LocalDate.of(2027, 1, 29));
    child(syn, e2, "d1");
    child(syn, e2, "d2");

    e3 = epic(pln, "E3");
  }

  @Test
  void summaryCountsAllEpics() {
    var r = summaryService.summary(owner, pln.key(), initiative.number());

    assertThat(r.epicCount()).isEqualTo(3);
    assertThat(r.hiddenEpicCount()).isZero();
    assertThat(r.childTotal()).isEqualTo(5);
    assertThat(r.childDone()).isEqualTo(2);
    assertThat(r.openCount()).isEqualTo(3);
    assertThat(r.startDate()).isEqualTo(LocalDate.of(2026, 11, 3));
    assertThat(r.dueDate()).isEqualTo(LocalDate.of(2027, 1, 29));
    assertThat(r.epics())
        .extracting(InitiativeSummaryResponse.Epic::key)
        .containsExactly(key(cla, e1), key(syn, e2), key(pln, e3));
    var row1 = r.epics().get(0);
    assertThat(row1.childTotal()).isEqualTo(3);
    assertThat(row1.childDone()).isEqualTo(2);
    assertThat(row1.openCount()).isEqualTo(1);
    assertThat(row1.projectKey()).isEqualTo(cla.key());
    assertThat(row1.startDate()).isEqualTo(LocalDate.of(2026, 11, 3));
    var row2 = r.epics().get(1);
    assertThat(row2.childTotal()).isEqualTo(2);
    assertThat(row2.childDone()).isZero();
    assertThat(row2.openCount()).isEqualTo(2);
    assertThat(row2.startDate()).isNull();
    var row3 = r.epics().get(2);
    assertThat(row3.childTotal()).isZero();
    assertThat(row3.openCount()).isZero();
    assertThat(row3.startDate()).isNull();
    assertThat(row3.dueDate()).isNull();
  }

  @Test
  void hiddenEpicCountedNotListed() {
    var r = summaryService.summary(memberP, pln.key(), initiative.number());

    assertThat(r.epicCount()).isEqualTo(3);
    assertThat(r.hiddenEpicCount()).isEqualTo(2);
    assertThat(r.epics())
        .extracting(InitiativeSummaryResponse.Epic::key)
        .containsExactly(key(pln, e3));
    // 숫자는 숨긴 에픽도 센다.
    assertThat(r.childTotal()).isEqualTo(5);
    assertThat(r.childDone()).isEqualTo(2);
    assertThat(r.openCount()).isEqualTo(3);
    assertThat(r.dueDate()).isEqualTo(LocalDate.of(2027, 1, 29));
    // 숨긴 에픽 하위는 미완료 목록에 없다.
    assertThat(
            summaryService.openIssues(memberP, pln.key(), initiative.number(), null, null).items())
        .isEmpty();
  }

  @Test
  void emptyInitiative() {
    var empty = create(pln, "빈 이니셔티브", typeId(pln, "INITIATIVE"), null, null);
    var r = summaryService.summary(owner, pln.key(), empty.number());

    assertThat(r.epicCount()).isZero();
    assertThat(r.hiddenEpicCount()).isZero();
    assertThat(r.childTotal()).isZero();
    assertThat(r.childDone()).isZero();
    assertThat(r.openCount()).isZero();
    assertThat(r.startDate()).isNull();
    assertThat(r.dueDate()).isNull();
    assertThat(r.epics()).isEmpty();
    var o = summaryService.openIssues(owner, pln.key(), empty.number(), null, null);
    assertThat(o.items()).isEmpty();
    assertThat(o.nextCursor()).isNull();
  }

  @Test
  void openIssuesListed() {
    var r = summaryService.openIssues(owner, pln.key(), initiative.number(), null, null);

    assertThat(r.items()).hasSize(3);
    assertThat(r.nextCursor()).isNull();
    assertThat(r.items())
        .extracting(InitiativeOpenIssuesResponse.Item::epicKey)
        .containsExactly(key(cla, e1), key(syn, e2), key(syn, e2));
    assertThat(r.items())
        .extracting(InitiativeOpenIssuesResponse.Item::status)
        .containsOnly("TODO");
    assertThat(r.items().get(0).title()).isEqualTo("c3");
    assertThat(r.items().get(0).statusName()).isNotBlank();
  }

  @Test
  void openIssuesPaging() {
    var big = create(pln, "큰 이니셔티브", typeId(pln, "INITIATIVE"), null, null);
    var epic = create(pln, "큰 에픽", typeId(pln, "EPIC"), big.number(), null);
    for (int i = 0; i < 105; i++) child(pln, epic, "h" + i);

    var p1 = summaryService.openIssues(owner, pln.key(), big.number(), null, null);
    assertThat(p1.items()).hasSize(100);
    assertThat(p1.nextCursor()).isNotNull();
    var p2 = summaryService.openIssues(owner, pln.key(), big.number(), p1.nextCursor(), null);
    assertThat(p2.items()).hasSize(5);
    assertThat(p2.nextCursor()).isNull();
  }

  @Test
  void openIssuesPagingSkipsHiddenEpicChildren() {
    // 숨긴 에픽(CLA) 하위가 볼 수 있는 에픽(PLN) 하위 사이에 섞여도 페이지 합이 정확하다.
    var e4 = epic(pln, "E4");
    for (int i = 0; i < 4; i++) {
      child(pln, e4, "v" + i);
      child(cla, e1, "x" + i);
    }

    var p1 = summaryService.openIssues(memberP, pln.key(), initiative.number(), null, 3);
    assertThat(p1.items()).hasSize(3);
    assertThat(p1.nextCursor()).isNotNull();
    var p2 = summaryService.openIssues(memberP, pln.key(), initiative.number(), p1.nextCursor(), 3);
    assertThat(p2.items()).hasSize(1);
    assertThat(p2.nextCursor()).isNull();
    assertThat(p1.items())
        .extracting(InitiativeOpenIssuesResponse.Item::epicKey)
        .containsOnly(key(pln, e4));
  }

  @Test
  void openIssuesExcludeChildrenInUnreadableProjects() {
    // 볼 수 있는 에픽(PLN) 아래 하위가 못 읽는 프로젝트(CLA)에 있어도 키·제목이 새지 않고 페이징이 정확하다.
    var e4 = epic(pln, "E4");
    for (int i = 0; i < 3; i++) {
      child(pln, e4, "v" + i);
      create(cla, "secret" + i, null, null, key(pln, e4));
    }

    var p1 = summaryService.openIssues(memberP, pln.key(), initiative.number(), null, 2);
    assertThat(p1.items()).hasSize(2);
    assertThat(p1.nextCursor()).isNotNull();
    var p2 = summaryService.openIssues(memberP, pln.key(), initiative.number(), p1.nextCursor(), 2);
    assertThat(p2.items()).hasSize(1);
    assertThat(p2.nextCursor()).isNull();
    assertThat(p1.items())
        .extracting(InitiativeOpenIssuesResponse.Item::title)
        .noneMatch(t -> t.startsWith("secret"));
    assertThat(p2.items().get(0).title()).startsWith("v");
    // owner 는 모두 읽는다.
    assertThat(summaryService.openIssues(owner, pln.key(), initiative.number(), null, null).items())
        .extracting(InitiativeOpenIssuesResponse.Item::title)
        .contains("secret0", "secret1", "secret2");
  }

  @Test
  void notInitiative400() throws Exception {
    mvc.perform(get(path(cla, e1, "initiative-summary")).header("Authorization", bearer(owner)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("이니셔티브가 아닙니다"));
    mvc.perform(get(path(cla, e1, "initiative-open-issues")).header("Authorization", bearer(owner)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void unreadableProject404() throws Exception {
    mvc.perform(get(path(cla, e1, "initiative-summary")).header("Authorization", bearer(memberP)))
        .andExpect(status().isNotFound());
  }

  /** 리뷰 후속(PR #2354): 잘못된 커서보다 권한·유형 확인이 먼저다 — 커서 400 이 원래 거절을 가리지 않는다. */
  @Test
  void badCursorDoesNotMaskAccessOrTypeRejection() throws Exception {
    String bad = "?cursor=not-a-valid-cursor";
    mvc.perform(
            get(path(cla, e1, "initiative-open-issues") + bad)
                .header("Authorization", bearer(owner)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("이니셔티브가 아닙니다"));
    mvc.perform(
            get(path(cla, e1, "initiative-open-issues") + bad)
                .header("Authorization", bearer(memberP)))
        .andExpect(status().isNotFound());
  }

  @Test
  void jsonShape() throws Exception {
    mvc.perform(
            get(path(pln, initiative, "initiative-summary")).header("Authorization", bearer(owner)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.epicCount").value(3))
        .andExpect(jsonPath("$.hiddenEpicCount").value(0))
        .andExpect(jsonPath("$.childTotal").value(5))
        .andExpect(jsonPath("$.childDone").value(2))
        .andExpect(jsonPath("$.openCount").value(3))
        .andExpect(jsonPath("$.startDate").value("2026-11-03"))
        .andExpect(jsonPath("$.dueDate").value("2027-01-29"))
        .andExpect(jsonPath("$.epics[0].key").value(key(cla, e1)))
        .andExpect(jsonPath("$.epics[0].projectKey").value(cla.key()))
        .andExpect(jsonPath("$.epics[0].number").value(e1.number()))
        .andExpect(jsonPath("$.epics[0].title").value("E1"))
        .andExpect(jsonPath("$.epics[0].status").exists())
        .andExpect(jsonPath("$.epics[0].statusName").exists())
        .andExpect(jsonPath("$.epics[0].statusColor").exists())
        .andExpect(jsonPath("$.epics[0].startDate").value("2026-11-03"))
        .andExpect(jsonPath("$.epics[0].dueDate").value("2026-12-20"))
        .andExpect(jsonPath("$.epics[0].childTotal").value(3))
        .andExpect(jsonPath("$.epics[0].childDone").value(2))
        .andExpect(jsonPath("$.epics[0].openCount").value(1));
    mvc.perform(
            get(path(pln, initiative, "initiative-open-issues"))
                .header("Authorization", bearer(owner)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(3))
        .andExpect(jsonPath("$.nextCursor").doesNotExist())
        .andExpect(jsonPath("$.items[0].key").exists())
        .andExpect(jsonPath("$.items[0].projectKey").value(cla.key()))
        .andExpect(jsonPath("$.items[0].number").exists())
        .andExpect(jsonPath("$.items[0].title").value("c3"))
        .andExpect(jsonPath("$.items[0].status").value("TODO"))
        .andExpect(jsonPath("$.items[0].statusName").exists())
        .andExpect(jsonPath("$.items[0].statusColor").exists())
        .andExpect(jsonPath("$.items[0].epicKey").value(key(cla, e1)));
  }

  private String path(ProjectResponse p, IssueResponse i, String tail) {
    return "/api/v1/projects/" + p.key() + "/issues/" + i.number() + "/" + tail;
  }

  private String bearer(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }
}
