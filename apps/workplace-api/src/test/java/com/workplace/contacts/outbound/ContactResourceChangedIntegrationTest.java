package com.workplace.contacts.outbound;

import static com.workplace.jooq.Tables.CONTACT_ENTRY;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.clearInvocations;

import com.workplace.contacts.dto.ExternalContactRequest;
import com.workplace.contacts.dto.FavoriteRequest;
import com.workplace.contacts.dto.UpdateExternalContactRequest;
import com.workplace.contacts.service.ContactService;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.ResourceChangedCapture;
import com.workplace.support.TestFixtures;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** WP-64 통합 — 연락처·즐겨찾기 변경 → AFTER_COMMIT resource.changed 수신자 검증(커밋 필요, @Transactional 없음). */
@DisplayName("연락처 변경 → resource.changed fan-out 통합")
class ContactResourceChangedIntegrationTest extends ExternalClientMockedTestBase {

  @Autowired SseRegistry registry;

  @Autowired DSLContext dsl;
  @Autowired ContactService service;

  private final List<Long> userIds = new ArrayList<>();
  private Long owner;
  private Long colleague;
  private Long admin;
  private Long otherTenantUser;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user("owner", true);
    colleague = user("colleague", true);
    // 워크스페이스 활성 ADMIN — PERSONAL 연락처 변경도 받아야 하는 관리자(WP-2683)
    admin = user("admin", true);
    TestFixtures.grantRole(baseDsl, admin, "ADMIN");
    otherTenantUser = user("other", false);
    long t2 =
        baseDsl
            .insertInto(TENANT)
            .set(TENANT.NAME, "rc-t2")
            .set(TENANT.SLUG, "rc-t2-" + UUID.randomUUID().toString().substring(0, 8))
            .set(TENANT.STATUS, "ACTIVE")
            .returning(TENANT.ID)
            .fetchOne()
            .getId();
    baseDsl
        .insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, otherTenantUser)
        .set(MEMBERSHIP.TENANT_ID, t2)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
  }

  @AfterEach
  void cleanup() {
    dsl.deleteFrom(CONTACT_ENTRY).where(CONTACT_ENTRY.OWNER_ID.in(userIds)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
    // tenant 는 앱 롤에 DELETE 권한이 없다 — 격리 DB 라 남겨 두고, membership 은 user FK CASCADE 로 정리된다.
    userIds.clear();
    TenantContext.clear();
  }

  private Long user(String prefix, boolean tenant1) {
    String s = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    userIds.add(id);
    if (tenant1) withMembership(id);
    return id;
  }

  private ExternalContactRequest req(String visibility) {
    return new ExternalContactRequest(
        "rc-" + UUID.randomUUID(), null, null, null, null, null, visibility);
  }

  private Collection<Long> capture(String op) {
    return ResourceChangedCapture.capture(registry, "contact", op).recipients();
  }

  /**
   * 이 연락처의 contact/op 이벤트 수신자를 모두 합친다 — PERSONAL 변경은 소유자(USER)·관리자(TENANT_ADMIN) 이벤트가 따로 나가므로 둘 다 올
   * 때까지 최대 2초 기다린다. 첫 확인을 300ms 미뤄(pollDelay) 늦게 오는 잘못된 이벤트(예: TENANT 로 샌 것)까지 모아야 doesNotContain
   * 단언이 헛통과하지 않는다. 공유 mock 의 다른 시험 이벤트는 연락처 id 로 거른다.
   */
  private Set<Long> recipientsFor(String op, long contactId) {
    Predicate<Map<String, Object>> match =
        p ->
            "contact".equals(p.get("resource"))
                && op.equals(p.get("op"))
                && p.get("ids") instanceof List<?> ids
                && ids.contains(contactId);
    return await()
        .pollDelay(Duration.ofMillis(300))
        .atMost(Duration.ofSeconds(2))
        .until(
            () -> ResourceChangedCapture.allRecipients(registry, match),
            all -> all.contains(owner) && all.contains(admin));
  }

  @Test
  @DisplayName("SHARED 연락처 생성은 같은 테넌트 구성원에게, 다른 테넌트는 제외")
  void sharedContactCreate_reachesTenantMember() {
    clearInvocations(registry);
    service.create(owner, req("SHARED"), true);
    assertThat(capture("created")).contains(owner, colleague).doesNotContain(otherTenantUser);
  }

  @Test
  @DisplayName("PERSONAL 연락처 생성은 소유자와 관리자에게만")
  void personalContactCreate_reachesOwnerAndAdminOnly() {
    clearInvocations(registry);
    long id = service.create(owner, req("PERSONAL"), true).id();
    assertThat(recipientsFor("created", id))
        .contains(owner, admin)
        .doesNotContain(colleague, otherTenantUser);
  }

  @Test
  @DisplayName("PERSONAL 연락처 수정은 관리자에게도 간다")
  void personalContactUpdate_reachesAdmin() {
    long id = service.create(owner, req("PERSONAL"), true).id();
    clearInvocations(registry);
    service.update(
        owner,
        id,
        new UpdateExternalContactRequest("새이름", null, null, null, null, null, null),
        true);
    assertThat(recipientsFor("updated", id)).contains(owner, admin).doesNotContain(colleague);
  }

  @Test
  @DisplayName("PERSONAL 연락처 삭제는 관리자에게도 간다")
  void personalContactDelete_reachesAdmin() {
    long id = service.create(owner, req("PERSONAL"), true).id();
    clearInvocations(registry);
    service.delete(owner, id);
    assertThat(recipientsFor("deleted", id)).contains(owner, admin).doesNotContain(colleague);
  }

  @Test
  @DisplayName("SHARED→PERSONAL 수정은 이전에 보이던 테넌트 전체에게")
  void sharedToPersonalUpdate_reachesTenant() {
    long id = service.create(owner, req("SHARED"), true).id();
    clearInvocations(registry);
    service.update(
        owner,
        id,
        new UpdateExternalContactRequest(null, null, null, null, null, null, "PERSONAL"),
        true);
    assertThat(capture("updated")).contains(owner, colleague);
  }

  @Test
  @DisplayName("즐겨찾기 추가는 호출자에게만")
  void favoriteAdd_callerOnly() {
    long id = service.create(owner, req("SHARED"), true).id();
    clearInvocations(registry);
    service.addFavorite(colleague, new FavoriteRequest("EXTERNAL", id, "tab-123"));
    var event =
        ResourceChangedCapture.capture(
            registry,
            payload ->
                "contact".equals(payload.get("resource"))
                    && "updated".equals(payload.get("op"))
                    && Boolean.TRUE.equals(payload.get("favorite")),
            "contact favorite updated");
    assertThat(event.recipients()).containsExactly(colleague);
    assertThat(event.payload())
        .containsEntry("favoriteTargetType", "EXTERNAL")
        .containsEntry("favoriteTargetId", id)
        .containsEntry("favoriteOriginId", "tab-123")
        .containsEntry("ids", List.of(id));
  }

  @Test
  @DisplayName("멤버 즐겨찾기 이벤트는 사용자 ID를 연락처 ID 목록에 섞지 않는다")
  void memberFavorite_doesNotPublishUserIdAsContactId() {
    clearInvocations(registry);
    service.addFavorite(colleague, new FavoriteRequest("MEMBER", owner, "tab-456"));
    var event =
        ResourceChangedCapture.capture(
            registry,
            payload ->
                "contact".equals(payload.get("resource"))
                    && "updated".equals(payload.get("op"))
                    && Boolean.TRUE.equals(payload.get("favorite")),
            "member favorite updated");
    assertThat(event.recipients()).containsExactly(colleague);
    assertThat(event.payload())
        .containsEntry("favoriteTargetType", "MEMBER")
        .containsEntry("favoriteTargetId", owner)
        .containsEntry("favoriteOriginId", "tab-456")
        .containsEntry("ids", List.of());
  }
}
