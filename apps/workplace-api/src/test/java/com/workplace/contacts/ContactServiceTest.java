package com.workplace.contacts;

import static com.workplace.jooq.Tables.CONTACT_ENTRY;
import static com.workplace.jooq.Tables.CONTACT_FAVORITE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.contacts.dto.ContactFacets;
import com.workplace.contacts.dto.ContactPage;
import com.workplace.contacts.dto.ContactSummary;
import com.workplace.contacts.exception.ContactNotFoundException;
import com.workplace.contacts.repository.FavoriteRepository;
import com.workplace.contacts.service.ContactService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.user.outbound.AgentDeleted;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.annotation.Transactional;

/** 커서 페이지 조립 및 상세 격리. 메서드 롤백 격리. */
@Transactional
class ContactServiceTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired ContactService service;
  @Autowired FavoriteRepository favoriteRepo;
  @Autowired ApplicationEventPublisher publisher;

  private long seedExternal(String name, long owner) {
    return dsl.insertInto(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.NAME, name)
        .set(CONTACT_ENTRY.OWNER_ID, owner)
        .set(CONTACT_ENTRY.VISIBILITY, "PERSONAL")
        .returning(CONTACT_ENTRY.ID)
        .fetchOne()
        .getId();
  }

  private long caller() {
    String t = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, "c_" + t)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, "Caller " + t)
        .set(USER.EMAIL, t + "@example.com")
        .set(USER.KIND, "HUMAN")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** WP-554: 자모가 분리된(NFD) 한글 검색어도 완성형(NFC)으로 저장된 이름을 찾는다. */
  @Test
  void list_nfdSearch_findsNfcName() {
    long c = caller();
    String name = "김서연" + UUID.randomUUID().toString().substring(0, 4);
    long id = seedExternal(name, c);
    String nfd = java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFD);
    ContactPage p = service.list(c, nfd, "EXTERNAL", false, null, null, null, 20);
    assertThat(p.items()).extracting(ContactSummary::id).contains(id);
  }

  @Test
  void list_paginatesWithCursor_acrossPersonalScope() {
    long c = caller();
    // 격리된 PERSONAL 외부만 보이도록 caller 본인 소유로 3건(이름 정렬: zc0<zc1<zc2)
    String base = "zc" + UUID.randomUUID().toString().substring(0, 4);
    seedExternal(base + "_2", c);
    seedExternal(base + "_0", c);
    seedExternal(base + "_1", c);

    ContactPage p1 = service.list(c, base, "EXTERNAL", false, null, null, null, 2);
    assertThat(p1.items()).hasSize(2);
    assertThat(p1.hasMore()).isTrue();
    assertThat(p1.nextCursor()).isNotNull();
    assertThat(p1.items())
        .extracting(ContactSummary::name)
        .containsExactly(base + "_0", base + "_1");

    ContactPage p2 = service.list(c, base, "EXTERNAL", false, null, null, p1.nextCursor(), 2);
    assertThat(p2.items()).extracting(ContactSummary::name).containsExactly(base + "_2");
    assertThat(p2.hasMore()).isFalse();
    assertThat(p2.nextCursor()).isNull();
  }

  @Test
  void getMember_missing_throwsNotFound() {
    long c = caller();
    assertThatThrownBy(() -> service.getMember(c, 99_999_999L))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void getExternal_personalOther_throwsNotFound() {
    long owner = caller();
    long other = caller();
    long id = seedExternal("priv" + UUID.randomUUID().toString().substring(0, 4), owner);
    assertThatThrownBy(() -> service.getExternal(other, id))
        .isInstanceOf(ContactNotFoundException.class);
  }

  // organization·title 까지 지정하는 외부 시드 (고급 필터 테스트용)
  private long seedExternalFull(
      String name, long owner, String visibility, String org, String title) {
    return dsl.insertInto(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.NAME, name)
        .set(CONTACT_ENTRY.OWNER_ID, owner)
        .set(CONTACT_ENTRY.VISIBILITY, visibility)
        .set(CONTACT_ENTRY.ORGANIZATION, org)
        .set(CONTACT_ENTRY.TITLE, title)
        .returning(CONTACT_ENTRY.ID)
        .fetchOne()
        .getId();
  }

  // === Task A5 추가 ===

  // visibility 지정 외부 시드
  private long seedExternal(String name, long owner, String visibility) {
    return dsl.insertInto(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.NAME, name)
        .set(CONTACT_ENTRY.OWNER_ID, owner)
        .set(CONTACT_ENTRY.VISIBILITY, visibility)
        .returning(CONTACT_ENTRY.ID)
        .fetchOne()
        .getId();
  }

  // 사용자에 ADMIN 역할 부여
  private void makeAdmin(long userId) {
    Long roleId =
        dsl.select(com.workplace.jooq.Tables.ROLE.ID)
            .from(com.workplace.jooq.Tables.ROLE)
            .where(com.workplace.jooq.Tables.ROLE.NAME.eq("ADMIN"))
            .fetchOne(com.workplace.jooq.Tables.ROLE.ID);
    dsl.insertInto(com.workplace.jooq.Tables.USER_ROLE)
        .set(com.workplace.jooq.Tables.USER_ROLE.USER_ID, userId)
        .set(com.workplace.jooq.Tables.USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  @Test
  void create_setsOwnerToCaller_andNormalizesBlanks() {
    long c = caller();
    var detail =
        service.create(
            c,
            new com.workplace.contacts.dto.ExternalContactRequest(
                "신규", "", "010", "", "", "", "PERSONAL"),
            false);
    assertThat(detail.name()).isEqualTo("신규");
    assertThat(detail.email()).isNull(); // 빈문자열→null
    assertThat(detail.phone()).isEqualTo("010");
    assertThat(detail.editable()).isTrue();
  }

  /**
   * WP-791: 전화·소속·직함도 이름처럼 한 줄로 다듬는다 — 보이지 않는 글자만 있으면 비우고(null), 줄바꿈은 공백 하나로. 다듬지 않으면 조직 필터 목록에 빈
   * 항목·두 줄 항목이 생겼다.
   */
  @Test
  void create_optionalFields_invisibleOnlyBecomeNull_andLineBreaksBecomeSpaces() {
    long c = caller();
    var blank =
        service.create(
            c,
            new com.workplace.contacts.dto.ExternalContactRequest(
                "보이지않음", null, "​", "⠀", "​ ㅤ", null, "PERSONAL"),
            false);
    assertThat(blank.phone()).isNull();
    assertThat(blank.organization()).isNull();
    assertThat(blank.title()).isNull();

    var multi =
        service.create(
            c,
            new com.workplace.contacts.dto.ExternalContactRequest(
                "여러줄", null, "1\n2", "org\nline", "t\r\nt", null, "PERSONAL"),
            false);
    assertThat(multi.phone()).isEqualTo("1 2");
    assertThat(multi.organization()).isEqualTo("org line");
    assertThat(multi.title()).isEqualTo("t t");
  }

  /** WP-791: 부분 수정에서도 같은 다듬기 — 보이지 않는 글자만 보낸 칸은 비우고, 생략(null)한 칸은 유지한다. */
  @Test
  void update_optionalFields_invisibleOnlyClears_andOmittedKeeps() {
    long c = caller();
    var created =
        service.create(
            c,
            new com.workplace.contacts.dto.ExternalContactRequest(
                "다듬기", null, "010", "Acme", "대표", null, "PERSONAL"),
            false);
    var d =
        service.update(
            c,
            created.id(),
            new com.workplace.contacts.dto.UpdateExternalContactRequest(
                null, null, null, "​", " 팀장\n", null, null),
            false);
    assertThat(d.phone()).isEqualTo("010"); // 유지
    assertThat(d.organization()).isNull(); // 보이지 않는 글자만 → 비움
    assertThat(d.title()).isEqualTo("팀장");
  }

  @Test
  void create_duplicateNameAndEmail_throwsDuplicateWarning() {
    long c = caller();
    var req =
        new com.workplace.contacts.dto.ExternalContactRequest(
            "중복이름", "dup@x.com", null, null, null, null, "PERSONAL");
    service.create(c, req, false);
    assertThatThrownBy(() -> service.create(c, req, false))
        .isInstanceOf(com.workplace.contacts.exception.ContactDuplicateWarningException.class);
  }

  @Test
  void create_duplicateWithForceTrue_succeedsAnyway() {
    long c = caller();
    var req =
        new com.workplace.contacts.dto.ExternalContactRequest(
            "강행생성", "force@x.com", null, null, null, null, "PERSONAL");
    service.create(c, req, false);
    // force=true 면 동일 이름+이메일이어도 저장 허용(소프트 경고, 하드 차단 아님)
    var second = service.create(c, req, true);
    assertThat(second.name()).isEqualTo("강행생성");
  }

  @Test
  void update_byOwner_replacesFields() {
    long c = caller();
    long id = seedExternal("old", c, "PERSONAL");
    var d =
        service.update(
            c,
            id,
            new com.workplace.contacts.dto.UpdateExternalContactRequest(
                "new", null, null, null, null, null, "SHARED"),
            false);
    assertThat(d.name()).isEqualTo("new");
    assertThat(d.visibility()).isEqualTo("SHARED");
  }

  /** #839: 부분 수정 — 생략(null) 필드는 유지, 빈 문자열은 비운다. */
  @Test
  void update_partial_keepsOmittedFields_andBlankClears() {
    long c = caller();
    var created =
        service.create(
            c,
            new com.workplace.contacts.dto.ExternalContactRequest(
                "부분", "part@x.com", "010", "Acme", "대표", "메모", "PERSONAL"),
            false);
    var d =
        service.update(
            c,
            created.id(),
            new com.workplace.contacts.dto.UpdateExternalContactRequest(
                null, null, "011", null, "", null, null),
            false);
    assertThat(d.name()).isEqualTo("부분"); // 유지
    assertThat(d.email()).isEqualTo("part@x.com"); // 유지
    assertThat(d.phone()).isEqualTo("011"); // 변경
    assertThat(d.organization()).isEqualTo("Acme"); // 유지
    assertThat(d.title()).isNull(); // "" → 비움
    assertThat(d.notes()).isEqualTo("메모"); // 유지
    assertThat(d.visibility()).isEqualTo("PERSONAL"); // 유지
  }

  /** #839: 중복 경고는 병합 후 이름+이메일로 판정 — 이메일만 바꿔 기존 연락처와 겹쳐도 409, force 면 강행. */
  @Test
  void update_partial_duplicateJudgedOnMergedValues_forceBypasses() {
    long c = caller();
    String tag = "dupm" + UUID.randomUUID().toString().substring(0, 6);
    service.create(
        c,
        new com.workplace.contacts.dto.ExternalContactRequest(
            tag, tag + "@x.com", null, null, null, null, "PERSONAL"),
        false);
    var other =
        service.create(
            c,
            new com.workplace.contacts.dto.ExternalContactRequest(
                tag, "other@x.com", null, null, null, null, "PERSONAL"),
            false);
    var onlyEmail =
        new com.workplace.contacts.dto.UpdateExternalContactRequest(
            null, tag + "@x.com", null, null, null, null, null);
    assertThatThrownBy(() -> service.update(c, other.id(), onlyEmail, false))
        .isInstanceOf(com.workplace.contacts.exception.ContactDuplicateWarningException.class);
    assertThat(service.update(c, other.id(), onlyEmail, true).email()).isEqualTo(tag + "@x.com");
  }

  @Test
  void update_personalByNonOwner_throwsNotFound() {
    long owner = caller();
    long other = caller();
    long id = seedExternal("priv", owner, "PERSONAL");
    assertThatThrownBy(
            () ->
                service.update(
                    other,
                    id,
                    new com.workplace.contacts.dto.UpdateExternalContactRequest(
                        "x", null, null, null, null, null, "PERSONAL"),
                    false))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void update_sharedByNonOwner_throwsForbidden() {
    long owner = caller();
    long other = caller();
    long id = seedExternal("shared", owner, "SHARED");
    assertThatThrownBy(
            () ->
                service.update(
                    other,
                    id,
                    new com.workplace.contacts.dto.UpdateExternalContactRequest(
                        "x", null, null, null, null, null, "SHARED"),
                    false))
        .isInstanceOf(com.workplace.contacts.exception.ContactForbiddenException.class);
  }

  @Test
  void update_byAdmin_overridesOwnership() {
    long owner = caller();
    long admin = caller();
    makeAdmin(admin);
    long id = seedExternal("shared", owner, "SHARED");
    var d =
        service.update(
            admin,
            id,
            new com.workplace.contacts.dto.UpdateExternalContactRequest(
                "byadmin", null, null, null, null, null, "SHARED"),
            false);
    assertThat(d.name()).isEqualTo("byadmin");
  }

  @Test
  void delete_byOwner_removesAndSubsequentGetIs404() {
    long c = caller();
    long id = seedExternal("tmp", c, "PERSONAL");
    service.delete(c, id);
    assertThatThrownBy(() -> service.getExternal(c, id))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void delete_sharedByNonOwner_throwsForbidden() {
    long owner = caller();
    long other = caller();
    long id = seedExternal("shared", owner, "SHARED");
    assertThatThrownBy(() -> service.delete(other, id))
        .isInstanceOf(com.workplace.contacts.exception.ContactForbiddenException.class);
  }

  @Test
  void getExternal_sharedByNonOwner_editableFalse() {
    long owner = caller();
    long other = caller();
    long id = seedExternal("shared", owner, "SHARED");
    assertThat(service.getExternal(other, id).editable()).isFalse();
  }

  @Test
  void delete_personalByNonOwner_throwsNotFound() {
    long owner = caller();
    long other = caller();
    long id = seedExternal("priv", owner, "PERSONAL");
    assertThatThrownBy(() -> service.delete(other, id))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void delete_byAdmin_overridesOwnership() {
    long owner = caller();
    long admin = caller();
    makeAdmin(admin);
    long id = seedExternal("shared", owner, "SHARED");
    service.delete(admin, id);
    // admin 삭제 성공 → 행이 사라져 owner 조회도 404
    assertThatThrownBy(() -> service.getExternal(owner, id))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void update_nonexistentId_throwsNotFound() {
    long c = caller();
    assertThatThrownBy(
            () ->
                service.update(
                    c,
                    99_999_999L,
                    new com.workplace.contacts.dto.UpdateExternalContactRequest(
                        "x", null, null, null, null, null, "PERSONAL"),
                    false))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void delete_nonexistentId_throwsNotFound() {
    long c = caller();
    assertThatThrownBy(() -> service.delete(c, 99_999_999L))
        .isInstanceOf(ContactNotFoundException.class);
  }

  @Test
  void addFavorite_thenListFavorite_reflects_andIsIdempotent() {
    long c = caller();
    String base = "af" + UUID.randomUUID().toString().substring(0, 4);
    long e = seedExternal(base + "_z", c);

    service.addFavorite(c, new com.workplace.contacts.dto.FavoriteRequest("EXTERNAL", e));
    service.addFavorite(c, new com.workplace.contacts.dto.FavoriteRequest("EXTERNAL", e)); // 멱등

    ContactPage fav = service.list(c, base, "ALL", true, null, null, null, 30);
    assertThat(fav.items()).extracting(ContactSummary::name).containsExactly(base + "_z");

    service.removeFavorite(c, new com.workplace.contacts.dto.FavoriteRequest("EXTERNAL", e));
    assertThat(service.list(c, base, "ALL", true, null, null, null, 30).items()).isEmpty();
  }

  @Test
  void addFavorite_rejectsInvisibleExternalTarget() {
    long owner = caller();
    long other = caller();
    // owner 의 PERSONAL 연락처 — other 에게 비가시
    long e = seedExternal("inv" + UUID.randomUUID().toString().substring(0, 4), owner);

    org.assertj.core.api.Assertions.assertThatThrownBy(
            () ->
                service.addFavorite(
                    other, new com.workplace.contacts.dto.FavoriteRequest("EXTERNAL", e)))
        .isInstanceOf(com.workplace.contacts.exception.ContactNotFoundException.class);
  }

  @Test
  void addFavorite_rejectsNonexistentMemberTarget() {
    long c = caller();
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () ->
                service.addFavorite(
                    c, new com.workplace.contacts.dto.FavoriteRequest("MEMBER", 999_999L)))
        .isInstanceOf(com.workplace.contacts.exception.ContactNotFoundException.class);
  }

  @Test
  void getExternal_personalByAdmin_returnsRow_editableTrue() {
    long owner = caller();
    long admin = caller();
    makeAdmin(admin);
    long id = seedExternal("priv", owner, "PERSONAL");
    // ADMIN 은 타인 PERSONAL 도 조회 가능, editable=true
    var d = service.getExternal(admin, id);
    assertThat(d.name()).isEqualTo("priv");
    assertThat(d.editable()).isTrue();
  }

  @Test
  void update_personalByAdmin_succeeds() {
    long owner = caller();
    long admin = caller();
    makeAdmin(admin);
    long id = seedExternal("old", owner, "PERSONAL");
    var d =
        service.update(
            admin,
            id,
            new com.workplace.contacts.dto.UpdateExternalContactRequest(
                "byadmin", null, null, null, null, null, "PERSONAL"),
            false);
    assertThat(d.name()).isEqualTo("byadmin");
  }

  @Test
  void list_favoriteFilter_returnsOnlyFavorited_andFlagsIsFavorite() {
    long c = caller();
    String base = "fav" + UUID.randomUUID().toString().substring(0, 4);
    long e1 = seedExternal(base + "_a", c);
    seedExternal(base + "_b", c); // 즐겨찾기 안 함
    favoriteRepo.add(c, "EXTERNAL", e1);

    // 전체 목록: e1 만 isFavorite=true
    ContactPage all = service.list(c, base, "EXTERNAL", false, null, null, null, 30);
    assertThat(all.items()).hasSize(2);
    assertThat(all.items())
        .filteredOn(ContactSummary::isFavorite)
        .extracting(ContactSummary::name)
        .containsExactly(base + "_a");

    // favorite=true 필터: e1 만
    ContactPage fav = service.list(c, base, "ALL", true, null, null, null, 30);
    assertThat(fav.items()).extracting(ContactSummary::name).containsExactly(base + "_a");
    assertThat(fav.items()).allMatch(ContactSummary::isFavorite);
  }

  @Test
  void list_favoriteIsOwnerScoped() {
    long owner = caller();
    long other = caller();
    String base = "own" + UUID.randomUUID().toString().substring(0, 4);
    long e = seedExternal(base + "_x", owner);
    favoriteRepo.add(owner, "EXTERNAL", e); // owner 만 즐겨찾기

    // 타인(other)에게는 isFavorite=false, favorite 필터 시 미노출
    ContactPage allForOther = service.list(other, base, "EXTERNAL", false, null, null, null, 30);
    assertThat(allForOther.items()).allMatch(s -> !s.isFavorite());
    ContactPage favForOther = service.list(other, base, "ALL", true, null, null, null, 30);
    assertThat(favForOther.items()).isEmpty();
  }

  @Test
  void getExternal_reflectsIsFavorite() {
    long c = caller();
    long e = seedExternal("d" + UUID.randomUUID().toString().substring(0, 4), c);
    assertThat(service.getExternal(c, e).isFavorite()).isFalse();
    favoriteRepo.add(c, "EXTERNAL", e);
    assertThat(service.getExternal(c, e).isFavorite()).isTrue();
  }

  @Test
  void list_filtersByOrganization_exactMatch_externalOnly() {
    long c = caller();
    String tag = "of" + UUID.randomUUID().toString().substring(0, 4);
    long hit = seedExternalFull(tag + "_a", c, "PERSONAL", tag + "_Acme", "대표");
    seedExternalFull(tag + "_b", c, "PERSONAL", tag + "_Globex", "엔지니어");

    ContactPage p = service.list(c, tag, "EXTERNAL", false, tag + "_Acme", null, null, 30);

    assertThat(p.items()).extracting(ContactSummary::id).containsExactly(hit);
  }

  @Test
  void list_titleFilter_forcesExternal_excludesMembers() {
    long c = caller();
    String tag = "tf" + UUID.randomUUID().toString().substring(0, 4);
    // 같은 직책의 외부 1건 — 멤버는 직책이 일치해도 제외되어야 함(EXTERNAL 강제)
    long ext = seedExternalFull(tag + "_x", c, "PERSONAL", null, tag + "_매니저");

    // type=ALL 로 호출해도 title 필터가 있으면 EXTERNAL 로 강제됨
    ContactPage p = service.list(c, null, "ALL", false, null, tag + "_매니저", null, 30);

    assertThat(p.items()).extracting(ContactSummary::id).containsExactly(ext);
    assertThat(p.items()).extracting(ContactSummary::type).containsOnly("EXTERNAL");
  }

  @Test
  void list_organizationAndTitle_combineWithAnd() {
    long c = caller();
    String tag = "at" + UUID.randomUUID().toString().substring(0, 4);
    long both = seedExternalFull(tag + "_1", c, "PERSONAL", tag + "_Acme", tag + "_리드");
    seedExternalFull(tag + "_2", c, "PERSONAL", tag + "_Acme", tag + "_사원"); // org만 일치
    seedExternalFull(tag + "_3", c, "PERSONAL", tag + "_Other", tag + "_리드"); // title만 일치

    ContactPage p = service.list(c, null, "EXTERNAL", false, tag + "_Acme", tag + "_리드", null, 30);

    assertThat(p.items()).extracting(ContactSummary::id).containsExactly(both);
  }

  @Test
  void facets_returnsVisibleDistinct_excludesOthersPersonal() {
    long a = caller();
    long b = caller();
    String tag = "fc" + UUID.randomUUID().toString().substring(0, 4);
    // A 본인 PERSONAL — 보여야 함 (동일 org 중복 시드로 distinct 확인)
    seedExternalFull(tag + "1", a, "PERSONAL", tag + "_Acme", tag + "_대표");
    seedExternalFull(tag + "1b", a, "PERSONAL", tag + "_Acme", null);
    // 타인 소유 SHARED — 보여야 함
    seedExternalFull(tag + "2", b, "SHARED", tag + "_Globex", tag + "_엔지니어");
    // 타인(B) PERSONAL — A 에게 누출되면 안 됨
    seedExternalFull(tag + "3", b, "PERSONAL", tag + "_Secret", tag + "_비밀");

    var f = service.facets(a);

    assertThat(f.organizations()).contains(tag + "_Acme", tag + "_Globex");
    assertThat(f.organizations()).doesNotContain(tag + "_Secret"); // 누출 방지
    assertThat(f.organizations().stream().filter((o) -> o.equals(tag + "_Acme")).count())
        .isEqualTo(1L); // distinct
    assertThat(f.titles()).contains(tag + "_대표", tag + "_엔지니어");
    assertThat(f.titles()).doesNotContain(tag + "_비밀"); // 누출 방지
  }

  /** 그룹 하나를 만들고 외부 연락처를 멤버로 넣는다(그룹 id 반환). */
  private long seedGroupWithExternal(long owner, long contactId) {
    long groupId =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "g" + UUID.randomUUID().toString().substring(0, 6))
            .set(USER_GROUP.OWNER_ID, owner)
            .set(USER_GROUP.VISIBILITY, "PERSONAL")
            .returning(USER_GROUP.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "EXTERNAL")
        .set(USER_GROUP_MEMBER.TARGET_ID, contactId)
        .execute();
    return groupId;
  }

  private int favoriteRows(long contactId) {
    return dsl.fetchCount(
        CONTACT_FAVORITE,
        CONTACT_FAVORITE.TARGET_TYPE.eq("EXTERNAL").and(CONTACT_FAVORITE.TARGET_ID.eq(contactId)));
  }

  private int groupMemberRows(long contactId) {
    return dsl.fetchCount(
        USER_GROUP_MEMBER,
        USER_GROUP_MEMBER
            .TARGET_TYPE
            .eq("EXTERNAL")
            .and(USER_GROUP_MEMBER.TARGET_ID.eq(contactId)));
  }

  /** WP-820: 외부 연락처를 지우면 그 연락처를 가리키던 즐겨찾기(누구의 것이든)·그룹 멤버 행도 함께 지워진다. 다른 연락처의 행은 그대로다. */
  @Test
  void 외부_연락처를_지우면_즐겨찾기와_그룹_멤버_행도_함께_지워진다() {
    long owner = caller();
    long other = caller();
    long gone =
        seedExternalFull(
            "del" + UUID.randomUUID().toString().substring(0, 4), owner, "SHARED", null, null);
    long kept = seedExternal("keep" + UUID.randomUUID().toString().substring(0, 4), owner);
    favoriteRepo.add(owner, "EXTERNAL", gone);
    favoriteRepo.add(other, "EXTERNAL", gone);
    favoriteRepo.add(owner, "EXTERNAL", kept);
    seedGroupWithExternal(owner, gone);
    seedGroupWithExternal(owner, kept);

    service.delete(owner, gone);

    assertThat(favoriteRows(gone)).isZero();
    assertThat(groupMemberRows(gone)).isZero();
    assertThat(favoriteRows(kept)).isEqualTo(1);
    assertThat(groupMemberRows(kept)).isEqualTo(1);
  }

  /**
   * WP-820: 에이전트를 지우면 그 에이전트가 만든 외부 연락처는 owner_id CASCADE 로 사라진다 — 그 연락처를 가리키던 다른 사람의 즐겨찾기·그룹 멤버 행도
   * 같은 트랜잭션에서 지워진다.
   */
  @Test
  void 에이전트를_지우면_그가_만든_연락처의_즐겨찾기와_그룹_멤버_행도_지워진다() {
    long agent = caller();
    long other = caller();
    long contact =
        seedExternalFull(
            "ag" + UUID.randomUUID().toString().substring(0, 4), agent, "SHARED", null, null);
    long kept = seedExternal("keep" + UUID.randomUUID().toString().substring(0, 4), other);
    favoriteRepo.add(other, "EXTERNAL", contact);
    favoriteRepo.add(other, "EXTERNAL", kept);
    seedGroupWithExternal(other, contact);

    publisher.publishEvent(new AgentDeleted(1L, agent, other));

    assertThat(favoriteRows(contact)).isZero();
    assertThat(groupMemberRows(contact)).isZero();
    assertThat(favoriteRows(kept)).isEqualTo(1);
  }

  // === WP-3320 여러 소속·소속순·소속 검색·인원 수 ===

  private static String uniq() {
    return "w" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
  }

  /** 소속순 목록(EXTERNAL) 한 페이지. */
  private ContactPage byOrganization(long caller, String search, String cursor, int limit) {
    return service.list(caller, search, "ALL", false, List.of(), null, true, false, cursor, limit);
  }

  @Test
  void list_multipleOrganizations_areOred_andForceExternal() {
    long c = caller();
    String t = uniq();
    long a = seedExternalFull(t + "_1", c, "PERSONAL", t + "A", null);
    long b = seedExternalFull(t + "_2", c, "PERSONAL", t + "B", null);
    seedExternalFull(t + "_3", c, "PERSONAL", t + "C", null);

    ContactPage p =
        service.list(
            c, null, "ALL", false, List.of(t + "A", t + "B"), null, false, false, null, 20);

    assertThat(p.items()).extracting(ContactSummary::id).containsExactly(a, b);
    assertThat(p.items()).extracting(ContactSummary::type).containsOnly("EXTERNAL");
  }

  /** limit=2 로 끝까지 이어 받아도 한 번에 받은 것과 순서가 같고 빠지거나 겹치지 않는다. */
  @Test
  void list_sortByOrganization_pagesThroughWholeOrder() {
    long c = caller();
    String t = uniq();
    // 이름은 소속 순서와 반대로 두어 이름순과 구분한다. 접두어를 뗀 키가 같은 소속 셋, 같은 소속·같은 이름 둘, 소속 없음(null·공백) 끝.
    long g2 = seedExternalFull(t + "_b", c, "PERSONAL", "다상사" + t, null);
    long g1 = seedExternalFull(t + "_c", c, "PERSONAL", "다상사" + t, null);
    long g3 = seedExternalFull(t + "_b", c, "PERSONAL", "다상사" + t, null);
    long pre1 = seedExternalFull(t + "_d", c, "PERSONAL", "(주)나상사" + t, null);
    long pre2 = seedExternalFull(t + "_e", c, "PERSONAL", "㈜나상사" + t, null);
    long pre3 = seedExternalFull(t + "_f", c, "PERSONAL", "주식회사 나상사" + t, null);
    long plain = seedExternalFull(t + "_g", c, "PERSONAL", "나상사" + t, null);
    long first = seedExternalFull(t + "_h", c, "PERSONAL", "  (주) 가상사" + t, null);
    long none1 = seedExternalFull(t + "_a", c, "PERSONAL", null, null);
    long none2 = seedExternalFull(t + "_i", c, "PERSONAL", "   ", null);
    long none3 = seedExternalFull(t + "_j", c, "PERSONAL", "", null);

    List<ContactSummary> whole = byOrganization(c, t, null, 100).items();

    List<ContactSummary> paged = new ArrayList<>();
    String cursor = null;
    do {
      ContactPage page = byOrganization(c, t, cursor, 2);
      paged.addAll(page.items());
      cursor = page.nextCursor();
      assertThat(paged.size()).isLessThanOrEqualTo(11);
    } while (cursor != null);

    assertThat(paged).containsExactlyElementsOf(whole);
    List<Long> ids = paged.stream().map(ContactSummary::id).toList();
    assertThat(ids)
        .containsExactlyInAnyOrder(g1, g2, g3, pre1, pre2, pre3, plain, first, none1, none2, none3);
    // 접두어를 뗀 키 순: 가 < 나 < 다 < 소속 없음(이름순)
    assertThat(ids.get(0)).isEqualTo(first);
    assertThat(ids.subList(1, 5)).containsExactlyInAnyOrder(pre1, pre2, pre3, plain);
    assertThat(ids.subList(5, 8)).containsExactly(g2, g3, g1);
    assertThat(ids.subList(8, 11)).containsExactly(none1, none2, none3);
  }

  /** 접두어를 뗀 키가 같은 두 소속은 이름이 엇갈려도 섞이지 않고 소속 원문별로 이어진다. */
  @Test
  void list_sortByOrganization_keepsEachOrganizationContiguous() {
    long c = caller();
    String t = uniq();
    long a = seedExternalFull(t + "_a", c, "PERSONAL", "(주)나상사" + t, null);
    long d = seedExternalFull(t + "_d", c, "PERSONAL", "(주)나상사" + t, null);
    long b = seedExternalFull(t + "_b", c, "PERSONAL", "나상사" + t, null);
    long cc = seedExternalFull(t + "_c", c, "PERSONAL", "나상사" + t, null);

    List<Long> ids =
        byOrganization(c, t, null, 100).items().stream().map(ContactSummary::id).toList();

    // 어느 소속이 앞인지는 DB 정렬 규칙에 맡기고, 각 소속의 두 행이 붙어 있는지만 본다.
    assertThat(List.of(ids.subList(0, 2), ids.subList(2, 4)))
        .containsExactlyInAnyOrder(List.of(a, d), List.of(b, cc));
  }

  @Test
  void list_cursorOfOtherSort_startsFromFirstPage() {
    long c = caller();
    String t = uniq();
    long a = seedExternalFull(t + "_a", c, "PERSONAL", "나" + t, null);
    long b = seedExternalFull(t + "_b", c, "PERSONAL", "가" + t, null);

    String nameCursor = service.list(c, t, "EXTERNAL", false, null, null, null, 1).nextCursor();
    String orgCursor = byOrganization(c, t, null, 1).nextCursor();

    assertThat(byOrganization(c, t, nameCursor, 10).items())
        .extracting(ContactSummary::id)
        .containsExactly(b, a);
    assertThat(service.list(c, t, "EXTERNAL", false, null, null, orgCursor, 10).items())
        .extracting(ContactSummary::id)
        .containsExactly(a, b);
  }

  @Test
  void list_sortByOrganization_forcesExternal() {
    long c = caller();
    String t = uniq();
    long e = seedExternalFull(t + "_ext", c, "PERSONAL", "Acme", null);
    dsl.update(USER).set(USER.NAME, t + "_member").where(USER.ID.eq(c)).execute();

    ContactPage p = service.list(c, t, "MEMBER", false, List.of(), null, true, false, null, 20);

    assertThat(p.items()).extracting(ContactSummary::id).containsExactly(e);
    assertThat(p.items()).extracting(ContactSummary::type).containsOnly("EXTERNAL");
  }

  @Test
  void list_matchProfile_searchesExternalOrganizationAndTitleOnly() {
    long c = caller();
    String t = uniq();
    long byOrg = seedExternalFull("가" + uniq(), c, "PERSONAL", t + "_org", null);
    long byTitle = seedExternalFull("나" + uniq(), c, "PERSONAL", null, t + "_title");
    long member = caller();
    dsl.update(USER).set(USER.TITLE, t + "_title").where(USER.ID.eq(member)).execute();
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, member)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();

    assertThat(service.list(c, t, "ALL", false, List.of(), null, false, false, null, 20).items())
        .isEmpty();
    // 순서는 보지 않는다 — 임의 접미사를 붙인 한글 이름은 DB 정렬 순서가 실행마다 달라진다(정렬 규칙 영향으로 보임).
    assertThat(service.list(c, t, "ALL", false, List.of(), null, false, true, null, 20).items())
        .extracting(ContactSummary::id)
        .containsExactlyInAnyOrder(byOrg, byTitle);
    // 와일드카드는 글자 그대로
    assertThat(
            service.list(c, t + "%", "ALL", false, List.of(), null, false, true, null, 20).items())
        .isEmpty();
  }

  /** 남의 PERSONAL 연락처는 소속 필터·검색·소속순·인원 수 어디에도 드러나지 않는다. */
  @Test
  void organizationViews_neverExposeOthersPersonal() {
    long owner = caller();
    long other = caller();
    String t = uniq();
    int blankBefore = blankCount(service.facets(other));
    seedExternalFull(t + "_p1", owner, "PERSONAL", t + "비밀", null);
    seedExternalFull(t + "_p2", owner, "PERSONAL", t + "공용", null);
    seedExternalFull(t + "_p3", owner, "PERSONAL", null, null);
    long shared = seedExternalFull(t + "_s", owner, "SHARED", t + "공용", null);

    assertThat(
            service
                .list(other, null, "ALL", false, List.of(t + "비밀"), null, false, false, null, 20)
                .items())
        .isEmpty();
    assertThat(service.list(other, t, "ALL", false, List.of(), null, false, true, null, 20).items())
        .extracting(ContactSummary::id)
        .containsExactly(shared);
    assertThat(byOrganization(other, t, null, 20).items())
        .extracting(ContactSummary::id)
        .containsExactly(shared);
    ContactFacets facets = service.facets(other);
    assertThat(facets.organizationCounts())
        .filteredOn(o -> o.organization() != null && o.organization().startsWith(t))
        .containsExactly(new ContactFacets.OrganizationCount(t + "공용", 1));
    assertThat(facets.organizations()).contains(t + "공용").doesNotContain(t + "비밀");
    assertThat(blankCount(facets)).isEqualTo(blankBefore);
  }

  private static int blankCount(ContactFacets facets) {
    return facets.organizationCounts().stream()
        .filter(o -> o.organization() == null)
        .mapToInt(ContactFacets.OrganizationCount::count)
        .sum();
  }

  @Test
  void facets_organizationCounts_followListOrder_blankLast() {
    long c = caller();
    String t = uniq();
    int blankBefore = blankCount(service.facets(c));
    seedExternalFull(t + "_1", c, "PERSONAL", "다" + t, null);
    seedExternalFull(t + "_2", c, "PERSONAL", "다" + t, null);
    seedExternalFull(t + "_3", c, "PERSONAL", "(주)나" + t, null);
    seedExternalFull(t + "_4", c, "PERSONAL", "가" + t, null);
    seedExternalFull(t + "_5", c, "PERSONAL", null, null);
    seedExternalFull(t + "_6", c, "PERSONAL", "  ", null);
    seedExternalFull(t + "_7", c, "PERSONAL", "", null);

    ContactFacets f = service.facets(c);

    assertThat(f.organizationCounts())
        .filteredOn(o -> o.organization() != null && o.organization().endsWith(t))
        .containsExactly(
            new ContactFacets.OrganizationCount("가" + t, 1),
            new ContactFacets.OrganizationCount("(주)나" + t, 1),
            new ContactFacets.OrganizationCount("다" + t, 2));
    assertThat(f.organizations())
        .filteredOn(o -> o.endsWith(t))
        .containsExactly("가" + t, "(주)나" + t, "다" + t);
    assertThat(f.organizationCounts()).filteredOn(o -> o.organization() == null).hasSize(1);
    assertThat(f.organizationCounts().getLast().organization()).isNull();
    assertThat(blankCount(f)).isEqualTo(blankBefore + 3);
  }
}
