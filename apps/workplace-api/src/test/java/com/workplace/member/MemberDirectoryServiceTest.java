package com.workplace.member;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.member.dto.MemberSummary;
import com.workplace.member.service.MemberDirectoryService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import com.workplace.user.dto.AgentUsernames;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 구성원 디렉터리 서비스 통합 테스트 (#833).
 *
 * <p>user/membership 은 RLS 비대상 전역 테이블이라 테넌트 경계가 코드로만 지켜진다. 따라서 "우리 테넌트 사람이 보인다"(양성)뿐 아니라 "다른 테넌트
 * 사람은 안 보인다"(음성)를 반드시 함께 단언한다 — 양성 케이스만으로는 경계가 사라져도 테스트가 통과한다.
 */
@Transactional
class MemberDirectoryServiceTest extends IntegrationTestBase {

  @Autowired MemberDirectoryService service;
  @Autowired DSLContext dsl;

  private long insider;
  private long outsider;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    insider = seedUser("dir_insider", "HUMAN", true);
    linkMembership(insider, 1L, "ACTIVE");
    // 다른 테넌트(2) 소속 — 테넌트#1 디렉터리에 절대 나오면 안 된다.
    outsider = seedUser("dir_outsider", "HUMAN", true);
    linkMembership(outsider, seedTenant(), "ACTIVE");
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  private long seedUser(String prefix, String kind, boolean active) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    return seedNamed(prefix + "_" + suffix, prefix, kind, active);
  }

  /** username·이름을 그대로 지정해 만든다(정확일치 검증은 난수 접미사 없는 username 이 필요하다). */
  private long seedNamed(String username, String name, String kind, boolean active) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, username)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, name)
        .set(USER.EMAIL, username + "@example.com")
        .set(USER.KIND, kind)
        .set(USER.IS_ACTIVE, active)
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  private void linkMembership(long userId, long tenantId, String status) {
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, status)
        .execute();
  }

  /** 테스트용 보조 테넌트. 이름 충돌을 피하려 UUID 슬러그를 쓴다. */
  private long seedTenant() {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    return dsl.insertInto(com.workplace.jooq.Tables.TENANT)
        .set(com.workplace.jooq.Tables.TENANT.NAME, "dir_tenant_" + suffix)
        .set(com.workplace.jooq.Tables.TENANT.SLUG, "dir-tenant-" + suffix)
        .set(com.workplace.jooq.Tables.TENANT.STATUS, "ACTIVE")
        .returning(com.workplace.jooq.Tables.TENANT.ID)
        .fetchOne()
        .getId();
  }

  private List<Long> listedIds(String search) {
    return service.list(search, "ALL", false, 0, 200).content().stream()
        .map(MemberSummary::userId)
        .toList();
  }

  /** WP-930: 검색어 앞뒤 공백을 떼고 찾는다 — 관리자 구성원 화면(/settings/users)과 AI search_members 가 이 경로를 쓴다. */
  @Test
  void list_searchWithSurroundingWhitespace_findsMember() {
    String suffix = UUID.randomUUID().toString().substring(0, 6);
    long id = seedNamed("ws_" + suffix, "공백검색" + suffix, "HUMAN", true);
    linkMembership(id, 1L, "ACTIVE");
    assertThat(listedIds(" 공백검색" + suffix)).contains(id);
    assertThat(listedIds("공백검색" + suffix + "  ")).contains(id);
    assertThat(listedIds("\t공백검색" + suffix + "\n")).contains(id);
    // 공백뿐이면 조건 없이 전체 — 빈 검색과 같은 수(전체가 한 페이지를 넘을 수 있어 수로 비교).
    assertThat(service.list("   ", "ALL", false, 0, 1).totalElements())
        .isEqualTo(service.list(null, "ALL", false, 0, 1).totalElements());
  }

  /** 테넌트#1 그룹 시드 — visibility·정렬 순서를 지정하고 사람(MEMBER)을 직속으로 넣는다. */
  private long seedGroup(
      String name, String visibility, int sortOrder, Long ownerId, long... members) {
    long groupId =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, name)
            .set(USER_GROUP.VISIBILITY, visibility)
            .set(USER_GROUP.SORT_ORDER, sortOrder)
            .set(USER_GROUP.OWNER_ID, ownerId)
            .set(USER_GROUP.TENANT_ID, 1L)
            .returning(USER_GROUP.ID)
            .fetchOne()
            .getId();
    for (long m : members) {
      dsl.insertInto(USER_GROUP_MEMBER)
          .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
          .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
          .set(USER_GROUP_MEMBER.TARGET_ID, m)
          .set(USER_GROUP_MEMBER.TENANT_ID, 1L)
          .execute();
    }
    return groupId;
  }

  /**
   * WP-1048: 목록 행에 소속 부서를 싣는다 — 직접 속한 조직도 부서 중 정렬 순서가 앞인 것 하나. 개인 그룹(내 그룹)은 부서가 아니라 보지 않고, 부서가 없으면
   * null. 노트 공유 대상 고르기가 사람 이름 옆에 보인다.
   */
  @Test
  void list_carriesDepartment_firstSharedGroupBySortOrder() {
    String suffix = UUID.randomUUID().toString().substring(0, 6);
    long twoDepts = seedNamed("dept2_" + suffix, "부서둘" + suffix, "HUMAN", true);
    long personalOnly = seedNamed("dept0_" + suffix, "부서없음" + suffix, "HUMAN", true);
    linkMembership(twoDepts, 1L, "ACTIVE");
    linkMembership(personalOnly, 1L, "ACTIVE");
    seedGroup("백엔드팀" + suffix, "SHARED", 2, null, twoDepts);
    seedGroup("플랫폼팀" + suffix, "SHARED", 1, null, twoDepts);
    seedGroup("내스터디" + suffix, "PERSONAL", 0, insider, twoDepts, personalOnly);

    var rows = service.list(suffix, "ALL", false, 0, 50).content();
    assertThat(rows)
        .filteredOn(m -> m.userId() == twoDepts)
        .singleElement()
        .extracting(MemberSummary::department)
        .isEqualTo("플랫폼팀" + suffix);
    assertThat(rows)
        .filteredOn(m -> m.userId() == personalOnly)
        .singleElement()
        .extracting(MemberSummary::department)
        .isNull();
    // 단건 조회도 같은 컬럼을 쓴다(목록·단건 공용 FIELDS).
    assertThat(service.get(null, twoDepts))
        .get()
        .extracting(MemberSummary::department)
        .isEqualTo("플랫폼팀" + suffix);
  }

  /** WP-554: 자모가 분리된(NFD) 한글 검색어도 완성형(NFC) 이름의 구성원을 찾는다. */
  @Test
  void list_nfdSearch_findsNfcNamedMember() {
    String suffix = UUID.randomUUID().toString().substring(0, 6);
    long id = seedNamed("nfd_" + suffix, "김서연" + suffix, "HUMAN", true);
    linkMembership(id, 1L, "ACTIVE");
    String nfd = java.text.Normalizer.normalize("김서연" + suffix, java.text.Normalizer.Form.NFD);
    assertThat(listedIds(nfd)).contains(id);
  }

  @Test
  void list_includesTenantMember_excludesOtherTenant() {
    List<Long> ids = listedIds(null);
    assertThat(ids).contains(insider);
    assertThat(ids).doesNotContain(outsider);
  }

  @Test
  void list_search_doesNotLeakOtherTenantMember() {
    // 검색어로도 타 테넌트 사용자를 열거할 수 없어야 한다.
    assertThat(listedIds("dir_outsider")).isEmpty();
  }

  @Test
  void list_excludesInactiveAccountByDefault_butIncludesOnRequest() {
    long retired = seedUser("dir_retired", "HUMAN", false);
    linkMembership(retired, 1L, "ACTIVE");

    assertThat(listedIds(null)).doesNotContain(retired);
    List<Long> withInactive =
        service.list(null, "ALL", true, 0, 200).content().stream()
            .map(MemberSummary::userId)
            .toList();
    assertThat(withInactive).contains(retired);
  }

  @Test
  void list_excludesSuspendedMembership() {
    long suspended = seedUser("dir_suspended", "HUMAN", true);
    linkMembership(suspended, 1L, "SUSPENDED");
    assertThat(listedIds(null)).doesNotContain(suspended);
  }

  @Test
  void list_kindFilter_separatesHumanAndAgent() {
    long agent = seedUser("dir_agent", "AGENT", true);
    linkMembership(agent, 1L, "ACTIVE");

    List<Long> humans =
        service.list(null, "HUMAN", false, 0, 200).content().stream()
            .map(MemberSummary::userId)
            .toList();
    assertThat(humans).contains(insider).doesNotContain(agent);

    List<Long> agents =
        service.list(null, "AGENT", false, 0, 200).content().stream()
            .map(MemberSummary::userId)
            .toList();
    assertThat(agents).contains(agent).doesNotContain(insider);
  }

  @Test
  void list_hidesOtherMembersPersonalAssistant_butShowsMine() {
    // WP-638 — 개인 비서는 주인 전용. 남의 비서는 디렉터리·멘션 후보(kind=AGENT)에서 빠지고, 내 비서와 공용 에이전트는 남는다.
    long owner = seedUser("dir_owner", "HUMAN", true);
    linkMembership(owner, 1L, "ACTIVE");
    long othersAssistant =
        seedNamed(
            AgentUsernames.PERSONAL_ASSISTANT_PREFIX + owner, "Work Loop Admin", "AGENT", true);
    linkMembership(othersAssistant, 1L, "ACTIVE");
    long myAssistant =
        seedNamed(AgentUsernames.PERSONAL_ASSISTANT_PREFIX + insider, "내 비서", "AGENT", true);
    linkMembership(myAssistant, 1L, "ACTIVE");
    long workspaceAgent = seedUser("dir_agent", "AGENT", true);
    linkMembership(workspaceAgent, 1L, "ACTIVE");

    List<Long> agents =
        service.list(insider, null, "AGENT", false, 0, 200).content().stream()
            .map(MemberSummary::userId)
            .toList();
    assertThat(agents).contains(myAssistant, workspaceAgent).doesNotContain(othersAssistant);
    assertThat(service.list(insider, "Work Loop", "ALL", false, 0, 200).content()).isEmpty();
    // 단건 조회는 그대로 — 주인이 맡긴 이슈의 담당자 카드처럼 이미 보이는 자리에서는 열린다.
    assertThat(service.get(null, othersAssistant)).isPresent();
  }

  @Test
  void list_search_putsExactUsernameMatchOnFirstPage() {
    // #844: 부분일치 검색은 이름순이라, 같은 조각을 가진 사람이 많으면 정확히 그 아이디인 사람이 첫 페이지 밖으로 밀렸다.
    // 이름이 사전순으로 뒤인("zz…") 정확일치 대상 + 앞선 이름의 부분일치 5명 → 페이지 크기 3 에서도 첫 줄이어야 한다.
    String tag = "exact" + UUID.randomUUID().toString().substring(0, 6);
    for (int i = 0; i < 5; i++) {
      long noise = seedNamed(tag + "_noise" + i, "aa " + tag + i, "HUMAN", true);
      linkMembership(noise, 1L, "ACTIVE");
    }
    long target = seedNamed(tag, "zz 대상", "HUMAN", true);
    linkMembership(target, 1L, "ACTIVE");

    List<MemberSummary> page = service.list(tag, "ALL", false, 0, 3).content();
    assertThat(page).first().extracting(MemberSummary::userId).isEqualTo(target);
    // 대소문자 무시.
    assertThat(service.list(tag.toUpperCase(), "ALL", false, 0, 3).content())
        .first()
        .extracting(MemberSummary::userId)
        .isEqualTo(target);
  }

  /** WP-3449: 이름순은 「기호 → 숫자 → 한글 → 영문」이고, 똑같은 이름이 쪽 경계에 걸려도 빠지거나 겹치지 않는다. */
  @Test
  void list_ordersNamesHangulFirst_andPagingKeepsSameOrder() {
    String tag = "no" + UUID.randomUUID().toString().substring(0, 6);
    List<String> names = NameOrderSamples.INPUT_WITH_TWINS;
    for (int i = 0; i < names.size(); i++) {
      linkMembership(seedNamed(tag + "_" + i, names.get(i), "HUMAN", true), 1L, "ACTIVE");
    }

    List<MemberSummary> all = service.list(tag, "ALL", false, 0, 200).content();
    assertThat(all)
        .extracting(MemberSummary::name)
        .containsExactlyElementsOf(NameOrderSamples.SORTED_WITH_TWINS);

    for (int size : new int[] {1, 3}) {
      List<Long> paged = new ArrayList<>();
      for (int page = 0; page * size < names.size(); page++) {
        service.list(tag, "ALL", false, page, size).content().forEach(m -> paged.add(m.userId()));
      }
      assertThat(paged).containsExactlyElementsOf(all.stream().map(MemberSummary::userId).toList());
    }
  }

  @Test
  void get_returnsMember_butHidesOtherTenantUser() {
    assertThat(service.get(null, insider)).isPresent();
    // 존재 자체를 숨긴다 — 빈 값이어야 하며 예외로 "있긴 있다"를 알려주면 안 된다.
    assertThat(service.get(null, outsider)).isEmpty();
  }

  @Test
  void AI_는_설명과_실행_방식을_함께_돌려주고_사람은_실행_방식이_비어_있다() {
    // WP-455: 다른 AI 가 일을 맡길 상대를 고르려면 설명(역할)과, 맡겨도 시작하는지(실행 방식)를 알아야 한다.
    long reviewer = seedUser("dir_reviewer", "AGENT", true);
    linkMembership(reviewer, 1L, "ACTIVE");
    dsl.update(USER)
        .set(USER.DESCRIPTION, "코드 리뷰를 맡습니다")
        .set(USER.AGENT_RUNTIME, "EXTERNAL")
        .where(USER.ID.eq(reviewer))
        .execute();

    MemberSummary ai = service.get(null, reviewer).orElseThrow();
    assertThat(ai.description()).isEqualTo("코드 리뷰를 맡습니다");
    assertThat(ai.agentRuntime()).isEqualTo("EXTERNAL");
    // 목록도 같은 칸을 준다(MCP search_members 가 쓰는 경로).
    assertThat(service.list("dir_reviewer", "AGENT", false, 0, 50).content())
        .filteredOn(m -> m.userId() == reviewer)
        .singleElement()
        .satisfies(m -> assertThat(m.description()).isEqualTo("코드 리뷰를 맡습니다"));

    // 사람 행의 컬럼 기본값(INTERNAL)은 내보내지 않는다 — 실행 방식은 AI 에만 뜻이 있다.
    MemberSummary human = service.get(null, insider).orElseThrow();
    assertThat(human.agentRuntime()).isNull();
    assertThat(human.description()).isNull();
  }
}
