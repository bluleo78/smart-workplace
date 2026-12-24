package com.workplace.contacts;

import static com.workplace.jooq.Tables.CONTACT_ENTRY;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.contacts.dto.ContactSummary;
import com.workplace.contacts.dto.ExternalContactRequest;
import com.workplace.contacts.dto.MemberDetail;
import com.workplace.contacts.repository.ContactCursorCodec;
import com.workplace.contacts.repository.ContactRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 통합 목록 머지/검색/타입/커서/격리 + 상세. 공유 test DB 오염 방지 위해 메서드 트랜잭션 롤백 격리. */
@Transactional
class ContactRepositoryTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired ContactRepository repo;

  /** 테스트 기본 테넌트 — IntegrationTestBase 가 GUC/TenantContext 로 주입하는 값과 동일. */
  private static final long TENANT_ID = 1L;

  private String tag() {
    return UUID.randomUUID().toString().replace("-", "").substring(0, 8);
  }

  /** 테넌트#1 ACTIVE 멤버십을 함께 부여한 활성 사용자. 멤버 브랜치는 membership 기준이므로 시드도 실제 프로비저닝과 동일하게 맞춘다(#832). */
  private long seedUser(String name, String kind) {
    return seedUser(name, kind, TENANT_ID, "ACTIVE", true);
  }

  /** 테넌트/멤버십 상태/활성 여부를 지정하는 시드 — 테넌트 격리·비활성 제외 검증용(#832). */
  private long seedUser(
      String name, String kind, long tenantId, String membershipStatus, boolean active) {
    String t = tag();
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "u_" + t)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, name)
            .set(USER.EMAIL, t + "@example.com")
            .set(USER.KIND, kind)
            .set(USER.IS_ACTIVE, active)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, membershipStatus)
        .execute();
    return id;
  }

  /** 격리 검증용 보조 테넌트 생성. membership 은 글로벌 테이블이라 tenant 행이 실제로 있어야 FK 를 만족한다. */
  private long seedTenant() {
    String t = tag();
    return dsl.insertInto(TENANT)
        .set(TENANT.SLUG, "t_" + t)
        .set(TENANT.NAME, "tenant " + t)
        .set(TENANT.STATUS, "ACTIVE")
        .returning(TENANT.ID)
        .fetchOne()
        .getId();
  }

  private long seedExternal(String name, String visibility, long ownerId) {
    return dsl.insertInto(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.NAME, name)
        .set(CONTACT_ENTRY.EMAIL, "ext_" + tag() + "@corp.com")
        .set(CONTACT_ENTRY.ORGANIZATION, "Corp")
        .set(CONTACT_ENTRY.OWNER_ID, ownerId)
        .set(CONTACT_ENTRY.VISIBILITY, visibility)
        .returning(CONTACT_ENTRY.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void list_mergesMembersAndExternals_sortedByName() {
    // 공유 test DB 에 데이터가 많아 search=null + limit 100 으로는 시드 행이 범위 밖일 수 있다.
    // 고유 prefix 로 검색해 시드한 3건만 결정적으로 매칭(이름 순서: _AA < _BB < _ZZ).
    String p = "zmrg" + tag();
    long caller = seedUser(p + "_ZZ_caller", "HUMAN");
    long m = seedUser(p + "_AA_member", "HUMAN");
    long e = seedExternal(p + "_BB_external", "SHARED", caller);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, p, "ALL", false, null, null, null, 100);

    assertThat(rows).extracting(ContactSummary::id).contains(m, e, caller);
    assertThat(rows).extracting(ContactSummary::type).contains("MEMBER", "EXTERNAL");
    // 멤버+외부가 단일 목록에 (name, type, id) 오름차순으로 머지됨
    assertThat(rows)
        .extracting(ContactSummary::name)
        .containsExactly(p + "_AA_member", p + "_BB_external", p + "_ZZ_caller");
  }

  /**
   * MEMBER 항목은 로그인 아이디(username)를 싣고 EXTERNAL 은 null 이다(WP-353). MCP 도구가 숫자 사용자 id 대신 username 으로
   * 사람을 가리키려면 목록 행이 이 값을 줘야 한다(웹은 같은 응답을 쓰며 필드가 늘어도 영향 없다).
   */
  @Test
  void list_memberRowCarriesUsername_externalDoesNot() {
    String p = "zusr" + tag();
    long caller = seedUser(p + "_caller", "HUMAN");
    long m = seedUser(p + "_member", "HUMAN");
    long e = seedExternal(p + "_ext", "SHARED", caller);
    String memberUsername =
        dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(m)).fetchOne(USER.USERNAME);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, p, "ALL", false, null, null, null, 100);

    assertThat(rows)
        .filteredOn(r -> r.id() == m && "MEMBER".equals(r.type()))
        .singleElement()
        .satisfies(r -> assertThat(r.username()).isEqualTo(memberUsername).startsWith("u_"));
    assertThat(rows)
        .filteredOn(r -> r.id() == e && "EXTERNAL".equals(r.type()))
        .singleElement()
        .satisfies(r -> assertThat(r.username()).isNull());
  }

  /**
   * 타 테넌트 HUMAN 은 멤버 목록·상세 어느 쪽에서도 보이지 않는다(#832). user 는 tenant_id/RLS 가 없는 전역 테이블이라 membership 조인이
   * 유일한 격리 수단이다.
   */
  @Test
  void list_excludesMembersOfOtherTenant() {
    String p = "ztnt" + tag();
    long caller = seedUser(p + "_caller", "HUMAN");
    long otherTenant = seedTenant();
    long foreign = seedUser(p + "_foreign", "HUMAN", otherTenant, "ACTIVE", true);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, p, "ALL", false, null, null, null, 100);

    assertThat(rows).extracting(ContactSummary::id).contains(caller).doesNotContain(foreign);
    // 목록만 막으면 id 를 아는 호출자가 상세로 우회할 수 있으므로 상세도 함께 막혔는지 확인
    assertThat(repo.findMember(TENANT_ID, caller, foreign)).isEmpty();
  }

  /** 멤버십이 SUSPENDED 면 테넌트 소속 행은 있어도 연락처에 노출되지 않는다(#832). */
  @Test
  void list_excludesSuspendedMembership() {
    String p = "zsus" + tag();
    long caller = seedUser(p + "_caller", "HUMAN");
    long suspended = seedUser(p + "_suspended", "HUMAN", TENANT_ID, "SUSPENDED", true);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, p, "ALL", false, null, null, null, 100);

    assertThat(rows).extracting(ContactSummary::id).contains(caller).doesNotContain(suspended);
    assertThat(repo.findMember(TENANT_ID, caller, suspended)).isEmpty();
  }

  /** 비활성(is_active=false) 사용자는 멤버십이 살아 있어도 연락처에 노출되지 않는다(#832). */
  @Test
  void list_excludesInactiveMembers() {
    String p = "zina" + tag();
    long caller = seedUser(p + "_caller", "HUMAN");
    long inactive = seedUser(p + "_inactive", "HUMAN", TENANT_ID, "ACTIVE", false);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, p, "ALL", false, null, null, null, 100);

    assertThat(rows).extracting(ContactSummary::id).contains(caller).doesNotContain(inactive);
    assertThat(repo.findMember(TENANT_ID, caller, inactive)).isEmpty();
  }

  @Test
  void list_excludesAgentMembers() {
    long caller = seedUser("caller_" + tag(), "HUMAN");
    long agent = seedUser("agent_" + tag(), "AGENT");

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, null, "ALL", false, null, null, null, 100);

    assertThat(rows).extracting(ContactSummary::id).doesNotContain(agent);
  }

  @Test
  void list_typeFilter_externalOnly() {
    long caller = seedUser("c_" + tag(), "HUMAN");
    // 고유 prefix 로 검색해 시드 외부 1건만 결정적으로 매칭(공유 DB 의 다른 외부 배제).
    String p = "tfx" + tag();
    long e = seedExternal(p + "_ext", "SHARED", caller);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, p, "EXTERNAL", false, null, null, null, 100);

    assertThat(rows).isNotEmpty();
    assertThat(rows).allMatch(r -> r.type().equals("EXTERNAL"));
    assertThat(rows).extracting(ContactSummary::id).contains(e);
  }

  @Test
  void list_searchMatchesNameCaseInsensitive() {
    long caller = seedUser("c_" + tag(), "HUMAN");
    String uniq = "Zenith" + tag();
    long e = seedExternal(uniq, "SHARED", caller);

    List<ContactSummary> rows =
        repo.findPage(TENANT_ID, caller, uniq.toLowerCase(), "ALL", false, null, null, null, 100);

    assertThat(rows).extracting(ContactSummary::id).containsExactly(e);
  }

  @Test
  void list_personalExternal_hiddenFromNonOwner() {
    long owner = seedUser("owner_" + tag(), "HUMAN");
    long other = seedUser("other_" + tag(), "HUMAN");
    String uniq = "Secret" + tag();
    seedExternal(uniq, "PERSONAL", owner);

    List<ContactSummary> ownerView =
        repo.findPage(TENANT_ID, owner, uniq, "ALL", false, null, null, null, 100);
    List<ContactSummary> otherView =
        repo.findPage(TENANT_ID, other, uniq, "ALL", false, null, null, null, 100);

    assertThat(ownerView).hasSize(1);
    assertThat(otherView).isEmpty();
  }

  @Test
  void getMember_returnsProfileAndGroups() {
    long u = seedUser("Mem" + tag(), "HUMAN");
    dsl.update(USER).set(USER.TITLE, "팀장").where(USER.ID.eq(u)).execute();
    long g =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "개발팀_" + tag())
            .set(USER_GROUP.VISIBILITY, "SHARED")
            .returning(USER_GROUP.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, g)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, u)
        .execute();

    Optional<MemberDetail> d = repo.findMember(TENANT_ID, u, u);

    assertThat(d).isPresent();
    assertThat(d.get().title()).isEqualTo("팀장");
    assertThat(d.get().groups()).anyMatch(n -> n.startsWith("개발팀_"));
  }

  /** WP-545: 남의 PERSONAL 그룹 이름은 소속 그룹에 실리지 않는다 — 공유 그룹·호출자 본인의 개인 그룹만. */
  @Test
  void getMember_groups_excludeOthersPersonalGroups() {
    long target = seedUser("Tgt" + tag(), "HUMAN");
    long other = seedUser("Oth" + tag(), "HUMAN");
    long caller = seedUser("Clr" + tag(), "HUMAN");
    String t = tag();
    long shared = seedGroup("공유팀_" + t, "SHARED", null);
    long othersPersonal = seedGroup("남의비공개_" + t, "PERSONAL", other);
    long callersPersonal = seedGroup("내그룹_" + t, "PERSONAL", caller);
    for (long g : new long[] {shared, othersPersonal, callersPersonal}) {
      dsl.insertInto(USER_GROUP_MEMBER)
          .set(USER_GROUP_MEMBER.GROUP_ID, g)
          .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
          .set(USER_GROUP_MEMBER.TARGET_ID, target)
          .execute();
    }

    List<String> groups = repo.findMember(TENANT_ID, caller, target).orElseThrow().groups();

    assertThat(groups).containsExactlyInAnyOrder("공유팀_" + t, "내그룹_" + t);
  }

  /** 그룹 시드 — ownerId null 이면 공유(SHARED) 그룹. */
  private long seedGroup(String name, String visibility, Long ownerId) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name)
        .set(USER_GROUP.VISIBILITY, visibility)
        .set(USER_GROUP.OWNER_ID, ownerId)
        .returning(USER_GROUP.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void getMember_agentOrMissing_empty() {
    long agent = seedUser("ag_" + tag(), "AGENT");
    assertThat(repo.findMember(TENANT_ID, agent, agent)).isEmpty();
    assertThat(repo.findMember(TENANT_ID, agent, 99_999_999L)).isEmpty();
  }

  @Test
  void getExternal_sharedVisibleToAnyone_personalOwnerOnly() {
    long owner = seedUser("o_" + tag(), "HUMAN");
    long other = seedUser("ot_" + tag(), "HUMAN");
    long shared = seedExternal("Sh" + tag(), "SHARED", owner);
    long personal = seedExternal("Pe" + tag(), "PERSONAL", owner);

    assertThat(repo.findExternal(other, false, shared)).isPresent();
    assertThat(repo.findExternal(other, false, personal)).isEmpty();
    assertThat(repo.findExternal(owner, false, personal)).isPresent();
  }

  // === Task A4 추가: 쓰기 + editable ===

  @Test
  void insert_thenFindExternal_returnsRow_editableForOwner() {
    long owner = seedUser("R_" + tag(), "HUMAN");
    long id =
        repo.insert(
            owner,
            new ExternalContactRequest("박외부", "park@corp.com", "", "Corp", "", "  ", "PERSONAL"));
    var found = repo.findExternal(owner, false, id);
    org.assertj.core.api.Assertions.assertThat(found).isPresent();
    org.assertj.core.api.Assertions.assertThat(found.get().name()).isEqualTo("박외부");
    // 빈/공백 optional 은 null 정규화
    org.assertj.core.api.Assertions.assertThat(found.get().phone()).isNull();
    org.assertj.core.api.Assertions.assertThat(found.get().notes()).isNull();
    org.assertj.core.api.Assertions.assertThat(found.get().editable()).isTrue();
  }

  @Test
  void findExternal_sharedByNonOwner_editableFalse_unlessAdmin() {
    long owner = seedUser("R_" + tag(), "HUMAN");
    long other = seedUser("R_" + tag(), "HUMAN");
    long id =
        repo.insert(
            owner, new ExternalContactRequest("공유연락처", null, null, null, null, null, "SHARED"));
    org.assertj.core.api.Assertions.assertThat(repo.findExternal(other, false, id).get().editable())
        .isFalse();
    org.assertj.core.api.Assertions.assertThat(repo.findExternal(other, true, id).get().editable())
        .isTrue();
  }

  @Test
  void update_replacesFields() {
    long owner = seedUser("R_" + tag(), "HUMAN");
    long id =
        repo.insert(
            owner, new ExternalContactRequest("old", null, null, null, null, null, "PERSONAL"));
    repo.update(
        id, new ExternalContactRequest("new", "new@x.com", null, null, null, null, "SHARED"));
    var f = repo.findExternal(owner, false, id).get();
    org.assertj.core.api.Assertions.assertThat(f.name()).isEqualTo("new");
    org.assertj.core.api.Assertions.assertThat(f.visibility()).isEqualTo("SHARED");
  }

  @Test
  void delete_removesRow() {
    long owner = seedUser("R_" + tag(), "HUMAN");
    long id =
        repo.insert(
            owner, new ExternalContactRequest("tmp", null, null, null, null, null, "PERSONAL"));
    repo.delete(id);
    org.assertj.core.api.Assertions.assertThat(repo.findOwnerVisibility(id)).isEmpty();
  }

  @Test
  void list_keysetCursor_continuesStrictlyAfter() {
    long caller = seedUser("kc_caller_" + tag(), "HUMAN");
    // 고유 prefix 로 검색 → 시드한 3건만 매칭(공유 test DB 의 다른 데이터 배제). 이름 정렬: _a < _b < _c
    String p = "kcur" + tag();
    long a = seedExternal(p + "_a", "SHARED", caller);
    long b = seedExternal(p + "_b", "SHARED", caller);
    long c = seedExternal(p + "_c", "SHARED", caller);

    // 1페이지: limit 2 → [a, b]
    List<ContactSummary> page1 =
        repo.findPage(TENANT_ID, caller, p, "EXTERNAL", false, null, null, null, 2);
    assertThat(page1).extracting(ContactSummary::id).containsExactly(a, b);

    // 마지막 표시행으로 커서 구성 → 2페이지는 그 다음(c)부터, 겹침 없이
    ContactSummary last = page1.get(page1.size() - 1);
    ContactCursorCodec.Decoded cursor =
        new ContactCursorCodec.Decoded(last.name(), last.type(), last.id());
    List<ContactSummary> page2 =
        repo.findPage(TENANT_ID, caller, p, "EXTERNAL", false, null, null, cursor, 2);
    assertThat(page2).extracting(ContactSummary::id).containsExactly(c);
    assertThat(page2).extracting(ContactSummary::id).doesNotContain(a, b);
  }

  /** WP-3320: DB 기본 정렬 규칙(en_US)은 한글을 글자 수 순으로 세운다 — 소속순은 가나다여야 하고, 쪽을 넘겨도 같아야 한다. */
  @Test
  void organizationSort_ordersHangulAlphabetically_acrossPages() {
    long caller = seedUser("hs_" + tag(), "HUMAN");
    String t = tag();
    List<String> organizations = List.of("하늘전자" + t, "바다소프트" + t);
    for (String[] row :
        new String[][] {{"하준", "하늘전자"}, {"남궁민수", "바다소프트"}, {"이지", "바다소프트"}, {"강민서", "바다소프트"}}) {
      repo.insert(
          caller,
          new ExternalContactRequest(row[0], null, null, row[1] + t, null, null, "PERSONAL"));
    }
    List<String> names = new ArrayList<>();
    ContactCursorCodec.Decoded cursor = null;
    for (int page = 0; page < 4; page++) {
      ContactSummary row =
          repo.findPage(
                  TENANT_ID,
                  caller,
                  null,
                  "EXTERNAL",
                  false,
                  organizations,
                  null,
                  true,
                  false,
                  cursor,
                  1)
              .get(0);
      names.add(row.name());
      cursor = new ContactCursorCodec.Decoded(row.organization(), row.name(), row.type(), row.id());
    }
    assertThat(names).containsExactly("강민서", "남궁민수", "이지", "하준");
  }

  /** WP-3404·3449: 이름순은 한글이 가나다로 먼저, 영문이 뒤 — 쪽을 어떤 크기로 이어 받아도 빠지거나 겹치지 않아야 한다. */
  @Test
  void nameSort_ordersHangulFirst_acrossPages() {
    long caller = seedUser("ns_" + tag(), "HUMAN");
    // 공유 DB 라 이름은 그대로 두고 이메일의 tag 로 검색해 시드한 행만 고른다.
    String t = tag();
    int n = 0;
    for (String name : List.of("하준", "남궁민수", "이지", "강민서", "강민", "bob", "Bob", "O'Neil")) {
      repo.insert(
          caller,
          new ExternalContactRequest(
              name, n++ + "_" + t + "@corp.com", null, null, null, null, "PERSONAL"));
    }
    for (String name : List.of("가나다라", "이지")) {
      long member = seedUser(name, "HUMAN");
      dsl.update(USER)
          .set(USER.EMAIL, n++ + "_" + t + "@example.com")
          .where(USER.ID.eq(member))
          .execute();
    }

    for (int size : new int[] {1, 3, 100}) {
      assertThat(readAll(caller, t, "ALL", false, size))
          .as("쪽 크기 %d", size)
          .extracting(r -> r.type() + ":" + r.name())
          .containsExactly(
              "MEMBER:가나다라",
              "EXTERNAL:강민",
              "EXTERNAL:강민서",
              "EXTERNAL:남궁민수",
              "EXTERNAL:이지",
              "MEMBER:이지",
              "EXTERNAL:하준",
              "EXTERNAL:bob",
              "EXTERNAL:Bob",
              "EXTERNAL:O'Neil");
    }
  }

  /** WP-3449: 표본 차례 — 똑같은 이름·대소문자만 다른 이름이 쪽 경계에 걸려도 이름순·소속별 모두 한 번에 받은 차례 그대로다. */
  @Test
  void nameAndOrganizationSort_followSamples_andPagesMatchFullList() {
    long caller = seedUser("sm_" + tag(), "HUMAN");
    String t = tag();
    List<String> names = NameOrderSamples.INPUT_WITH_TWINS;
    // 소속 없음(null)과 접두어만 다른 소속(「(주)바다」·「바다」)을 섞는다. 똑같은 이름 둘은 같은 소속에 넣어 소속별에서도 id 차례가 쪽 경계에 걸리게 한다.
    String[] organizations = {"바다", "(주)바다", null, "Acme"};
    for (int i = 0; i < names.size(); i++) {
      repo.insert(
          caller,
          new ExternalContactRequest(
              names.get(i),
              i + "_" + t + "@corp.com",
              null,
              organizations[names.indexOf(names.get(i)) % organizations.length],
              null,
              null,
              "PERSONAL"));
    }

    List<ContactSummary> byName = readAll(caller, t, "ALL", false, 100);
    assertThat(byName).hasSize(names.size());
    assertThat(byName.stream().map(ContactSummary::name).distinct().toList())
        .isEqualTo(NameOrderSamples.SORTED);

    List<ContactSummary> byOrganization = readAll(caller, t, "EXTERNAL", true, 100);
    assertThat(byOrganization).hasSize(names.size());
    // 접두어를 뗀 소속이 같으면 원문 차례(기호 먼저)로 묶이고, 한글 소속이 영문보다 먼저, 소속 없음은 맨 끝이다.
    List<String> groups = new ArrayList<>();
    for (ContactSummary row : byOrganization) {
      String organization = String.valueOf(row.organization());
      if (groups.isEmpty() || !groups.getLast().equals(organization)) {
        groups.add(organization);
      }
    }
    assertThat(groups).containsExactly("(주)바다", "바다", "Acme", "null");

    for (int size : new int[] {1, 3}) {
      assertThat(readAll(caller, t, "ALL", false, size)).as("이름순 %d", size).isEqualTo(byName);
      assertThat(readAll(caller, t, "EXTERNAL", true, size))
          .as("소속별 %d", size)
          .isEqualTo(byOrganization);
    }
  }

  /** 커서를 이어 가며 끝까지 받는다 — 커서가 전진하지 않아도 반복이 끝나도록 횟수에 상한을 둔다. */
  private List<ContactSummary> readAll(
      long caller, String search, String type, boolean sortByOrganization, int size) {
    List<ContactSummary> rows = new ArrayList<>();
    ContactCursorCodec.Decoded cursor = null;
    for (int page = 0; page < 20; page++) {
      List<ContactSummary> found =
          repo.findPage(
              TENANT_ID,
              caller,
              search,
              type,
              false,
              List.of(),
              null,
              sortByOrganization,
              false,
              cursor,
              size);
      if (found.isEmpty()) {
        break;
      }
      rows.addAll(found);
      ContactSummary last = found.getLast();
      cursor =
          new ContactCursorCodec.Decoded(last.organization(), last.name(), last.type(), last.id());
    }
    return rows;
  }

  /** WP-3449: 소속 후보도 접두어를 떼고 한글이 먼저, 영문이 뒤다. */
  @Test
  void externalFacets_ordersOrganizationsHangulFirst() {
    long caller = seedUser("fo_" + tag(), "HUMAN");
    String t = tag();
    for (String organization : List.of("Acme", "바다", "(주)바다", "가람", "1번지")) {
      repo.insert(
          caller,
          new ExternalContactRequest("소속", null, null, organization + t, null, null, "PERSONAL"));
    }

    assertThat(repo.distinctExternalFacets(caller).organizations())
        .filteredOn(organization -> organization.endsWith(t))
        .containsExactly("1번지" + t, "가람" + t, "(주)바다" + t, "바다" + t, "Acme" + t);
  }

  /** WP-3404·3449: 직책 필터 후보는 한글이 가나다로 먼저, 영문은 대소문자를 가리지 않고 뒤에 선다. 같은 직책은 한 번만, 빈 직책은 빠진다. */
  @Test
  void externalFacets_ordersTitlesAlphabetically() {
    long caller = seedUser("ft_" + tag(), "HUMAN");
    String t = tag();
    for (String title : List.of("팀장", "대표이사", "과장", "수석연구원", "과장", "CTO", "cfo")) {
      repo.insert(
          caller, new ExternalContactRequest("직책", null, null, null, title + t, null, "PERSONAL"));
    }

    // 직책이 null 인 행과, 저장 전 정리를 거치지 않은 옛 행처럼 공백뿐인 직책의 행을 함께 둔다.
    seedExternal("직책없음" + t, "PERSONAL", caller);
    long blank = seedExternal("빈직책" + t, "PERSONAL", caller);
    dsl.update(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.TITLE, "  ")
        .where(CONTACT_ENTRY.ID.eq(blank))
        .execute();

    List<String> titles = repo.distinctExternalFacets(caller).titles();

    assertThat(titles).doesNotContainNull().noneMatch(String::isBlank);
    // 공유 DB 라 시드한 직책만 골라 차례를 본다.
    assertThat(titles)
        .filteredOn(title -> title.endsWith(t))
        .containsExactly("과장" + t, "대표이사" + t, "수석연구원" + t, "팀장" + t, "cfo" + t, "CTO" + t);
  }

  /** WP-3404: 구성원 상세의 소속 그룹도 글자 수와 상관없이 가나다로 선다. */
  @Test
  void getMember_groups_orderedAlphabetically() {
    long target = seedUser("Tgt" + tag(), "HUMAN");
    String t = tag();
    for (String name : List.of("품질", "경영지원본부", "인사", "디자인실", "QA", "infra")) {
      dsl.insertInto(USER_GROUP_MEMBER)
          .set(USER_GROUP_MEMBER.GROUP_ID, seedGroup(name + t, "SHARED", null))
          .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
          .set(USER_GROUP_MEMBER.TARGET_ID, target)
          .execute();
    }

    assertThat(repo.findMember(TENANT_ID, target, target).orElseThrow().groups())
        .containsExactly("경영지원본부" + t, "디자인실" + t, "인사" + t, "품질" + t, "infra" + t, "QA" + t);
  }

  // --- existsDuplicate(#790 소프트 중복 경고) ---

  @Test
  void existsDuplicate_sameNameAndEmail_sameOwner_returnsTrue() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    String name = "중복" + tag();
    repo.insert(
        owner, new ExternalContactRequest(name, "dup@x.com", null, null, null, null, "PERSONAL"));
    assertThat(repo.existsDuplicate(owner, name, "dup@x.com", null)).isTrue();
  }

  @Test
  void existsDuplicate_differentEmail_returnsFalse() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    String name = "구분" + tag();
    repo.insert(
        owner, new ExternalContactRequest(name, "a@x.com", null, null, null, null, "PERSONAL"));
    assertThat(repo.existsDuplicate(owner, name, "b@x.com", null)).isFalse();
  }

  @Test
  void existsDuplicate_otherUserPersonal_isInvisible_returnsFalse() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    long other = seedUser("D_" + tag(), "HUMAN");
    String name = "타인전용" + tag();
    repo.insert(
        owner, new ExternalContactRequest(name, "priv@x.com", null, null, null, null, "PERSONAL"));
    // other 에게는 owner 의 PERSONAL 이 비가시 → 중복 아님
    assertThat(repo.existsDuplicate(other, name, "priv@x.com", null)).isFalse();
  }

  @Test
  void existsDuplicate_sharedVisibleToAnyone_returnsTrue() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    long other = seedUser("D_" + tag(), "HUMAN");
    String name = "공유가시" + tag();
    repo.insert(
        owner, new ExternalContactRequest(name, "shared@x.com", null, null, null, null, "SHARED"));
    assertThat(repo.existsDuplicate(other, name, "shared@x.com", null)).isTrue();
  }

  @Test
  void existsDuplicate_excludeId_skipsSelf() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    String name = "자기자신" + tag();
    long id =
        repo.insert(
            owner,
            new ExternalContactRequest(name, "self@x.com", null, null, null, null, "PERSONAL"));
    // 수정 시 자기 자신은 제외해야 함(동일값 그대로 저장해도 중복 아님)
    assertThat(repo.existsDuplicate(owner, name, "self@x.com", id)).isFalse();
  }

  @Test
  void existsDuplicate_nullEmailBothSides_matchesByNameOnly() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    String name = "이메일없음" + tag();
    repo.insert(owner, new ExternalContactRequest(name, "", null, null, null, null, "PERSONAL"));
    assertThat(repo.existsDuplicate(owner, name, "", null)).isTrue();
  }

  @Test
  void existsDuplicate_emailCaseAndNameSpaces_ignored_returnsTrue() {
    // WP-550: 이메일 대소문자·이름 앞뒤 공백만 바꾼 연락처도 중복으로 본다.
    long owner = seedUser("D_" + tag(), "HUMAN");
    String name = "이준혁" + tag();
    repo.insert(
        owner,
        new ExternalContactRequest(
            name, "junhyuk.lee@hanbit.co.kr", null, null, null, null, "PERSONAL"));
    assertThat(repo.existsDuplicate(owner, name, "JunHyuk.Lee@Hanbit.co.kr", null)).isTrue();
    assertThat(repo.existsDuplicate(owner, " " + name + " ", "junhyuk.lee@hanbit.co.kr ", null))
        .isTrue();
  }

  @Test
  void insert_stripsNameAndEmail() {
    long owner = seedUser("D_" + tag(), "HUMAN");
    String name = "공백" + tag();
    long id =
        repo.insert(
            owner,
            new ExternalContactRequest(
                "  " + name + " ", " a@x.com ", null, null, null, null, "PERSONAL"));
    var saved = repo.findExternal(owner, false, id).orElseThrow();
    assertThat(saved.name()).isEqualTo(name);
    assertThat(saved.email()).isEqualTo("a@x.com");
  }
}
