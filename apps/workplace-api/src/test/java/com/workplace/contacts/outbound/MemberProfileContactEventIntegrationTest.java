package com.workplace.contacts.outbound;

import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.clearInvocations;

import com.workplace.auth.exception.EmailAlreadyExistsException;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.ResourceChangedCapture;
import com.workplace.user.service.UserService;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2898 통합 — 구성원이 「내 정보」에서 이름·이메일을 실제로 바꿨을 때만 contact/updated 이벤트가 테넌트 전원에게 나가는지 검증한다(커밋이
 * 필요해 @Transactional 없음).
 */
@DisplayName("멤버 프로필 변경 → contact 실시간 이벤트 통합")
class MemberProfileContactEventIntegrationTest extends ExternalClientMockedTestBase {

  @Autowired SseRegistry registry;
  @Autowired UserService userService;

  private final List<Long> userIds = new ArrayList<>();
  private Long a;
  private Long b;
  private String aEmail;
  private String bEmail;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().substring(0, 8);
    aEmail = "mp-a-" + s + "@example.com";
    bEmail = "mp-b-" + s + "@example.com";
    a = user("mp-a-" + s, "에이", aEmail);
    b = user("mp-b-" + s, "비", bEmail);
  }

  @AfterEach
  void cleanup() {
    baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
    userIds.clear();
    TenantContext.clear();
  }

  private Long user(String username, String name, String email) {
    Long id =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, username)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, name)
            .set(USER.EMAIL, email)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    userIds.add(id);
    withMembership(id);
    return id;
  }

  /** 멤버 프로필 변경이 낸 이벤트인지 — ids 가 비어 있는 contact/updated(즐겨찾기 이벤트 제외). */
  private static boolean isMemberEvent(Map<String, Object> p) {
    return "contact".equals(p.get("resource"))
        && "updated".equals(p.get("op"))
        && !Boolean.TRUE.equals(p.get("favorite"))
        && p.get("ids") instanceof List<?> ids
        && ids.isEmpty();
  }

  /** 지금까지 모인 멤버 프로필 변경 이벤트. */
  private List<ResourceChangedCapture.Captured> memberEvents() {
    return ResourceChangedCapture.all(
        registry, MemberProfileContactEventIntegrationTest::isMemberEvent);
  }

  /** 이벤트가 없음을 확인하기 위해 늦게 오는 발송까지 잠시 기다린 뒤 모은다. */
  private List<ResourceChangedCapture.Captured> memberEventsAfterWait() throws Exception {
    Thread.sleep(500);
    return memberEvents();
  }

  @Test
  @DisplayName("이름을 바꾸면 테넌트 전원에게 contact/updated 1건(ids 비움)")
  void nameChange_publishesOnce() {
    clearInvocations(registry);
    userService.updateProfile(a, "새이름", aEmail);
    var captured =
        ResourceChangedCapture.capture(
            registry,
            MemberProfileContactEventIntegrationTest::isMemberEvent,
            "contact member updated");
    assertThat(captured.recipients()).contains(a, b);
    assertThat(captured.payload()).containsEntry("ids", List.of());
    assertThat(memberEvents()).hasSize(1);
  }

  @Test
  @DisplayName("이메일만 바꿔도 1건")
  void emailOnlyChange_publishesOnce() throws Exception {
    clearInvocations(registry);
    userService.updateProfile(a, "에이", "mp-new-" + UUID.randomUUID() + "@example.com");
    assertThat(memberEventsAfterWait()).hasSize(1);
  }

  @Test
  @DisplayName("같은 이름·이메일로 저장하면 이벤트 없음")
  void sameValues_noEvent() throws Exception {
    clearInvocations(registry);
    userService.updateProfile(a, "에이", aEmail);
    assertThat(memberEventsAfterWait()).isEmpty();
  }

  @Test
  @DisplayName("이름 앞뒤 공백만 다르면 정규화 뒤 같아 이벤트 없음")
  void whitespaceOnlyNameDiff_noEvent() throws Exception {
    clearInvocations(registry);
    userService.updateProfile(a, " 에이 ", aEmail);
    assertThat(memberEventsAfterWait()).isEmpty();
  }

  @Test
  @DisplayName("원래 이메일이 없는데 빈 문자열로 저장하면 이벤트 없음")
  void blankEmailWhenNull_noEvent() throws Exception {
    baseDsl.update(USER).setNull(USER.EMAIL).where(USER.ID.eq(a)).execute();
    clearInvocations(registry);
    userService.updateProfile(a, "에이", "");
    assertThat(memberEventsAfterWait()).isEmpty();
  }

  @Test
  @DisplayName("다른 사용자가 쓰는 이메일이면 409 예외와 함께 이벤트 없음")
  void duplicateEmail_noEvent() throws Exception {
    clearInvocations(registry);
    assertThatThrownBy(() -> userService.updateProfile(a, "에이", bEmail))
        .isInstanceOf(EmailAlreadyExistsException.class);
    assertThat(memberEventsAfterWait()).isEmpty();
  }
}
