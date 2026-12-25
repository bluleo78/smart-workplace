package com.workplace.messaging.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.messaging.exception.ChannelForbiddenException;
import com.workplace.messaging.exception.ChannelNotFoundException;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.function.LongFunction;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;

/** 시스템 ADMIN 우회가 DM 에는 통하지 않는지 검증하는 통합 테스트(WP-3526) — 남의 대화를 지우거나 바꾸지 못해야 한다. */
@Transactional
class DmAdminOverrideTest extends IntegrationTestBase {

  /** 어떤 채널도 쓰지 않는 id — 「없는 방」 응답과 견주는 기준. */
  private static final long MISSING_CHANNEL_ID = Long.MAX_VALUE - 7;

  @Autowired DSLContext dsl;
  @Autowired ChannelService channelService;
  @Autowired ChannelMemberService memberService;
  @Autowired DmService dmService;
  @Autowired ChannelRepository channelRepo;
  @Autowired ChannelMemberRepository memberRepo;
  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwt;

  @BeforeEach
  void setTenantContext() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenantContext() {
    TenantContext.clear();
  }

  /** tenant#1 ACTIVE 구성원 1명을 만든다. */
  private long seedUser() {
    return withMembership(TestFixtures.createHuman(dsl));
  }

  @Test
  void nonParticipantAdmin_getsSame404AsMissingChannel() {
    long a = seedUser();
    long b = seedUser();
    long admin = seedUser();
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    long dm = dmService.createOrGet(a, List.of(b)).dm().id();

    // 삭제는 없는 방과 메시지까지 같아야 존재가 드러나지 않는다.
    Throwable missing = catchThrowable(() -> channelService.hardDelete(admin, MISSING_CHANNEL_ID));
    assertThat(missing).isInstanceOf(ChannelNotFoundException.class);
    assertThatThrownBy(() -> channelService.hardDelete(admin, dm))
        .isInstanceOf(ChannelNotFoundException.class)
        .hasMessage(missing.getMessage());

    assertNotFound(() -> channelService.rename(admin, dm, "새 이름"));
    assertNotFound(() -> channelService.archive(admin, dm));
    assertNotFound(() -> channelService.unarchive(admin, dm));
    // 나가기가 멱등 성공(204)으로 끝나면 방 존재가 드러난다.
    assertNotFound(() -> memberService.leave(admin, dm));
    assertNotFound(() -> memberService.validateLeavable(admin, dm));

    assertThat(channelRepo.exists(dm)).isTrue();
    assertThat(channelRepo.isArchived(dm)).isFalse();
    assertThat(memberRepo.listMembers(dm)).hasSize(2);
  }

  @Test
  void nonParticipantAdmin_cannotUnarchiveArchivedDm() {
    long a = seedUser();
    long b = seedUser();
    long admin = seedUser();
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    long dm = dmService.createOrGet(a, List.of(b)).dm().id();
    // 과거에 관리자가 보관해 둔 DM 상황.
    channelRepo.setArchived(dm, true);

    assertNotFound(() -> channelService.unarchive(admin, dm));

    assertThat(channelRepo.isArchived(dm)).isTrue();
  }

  @Test
  void participantAdmin_getsForbiddenLikeOtherParticipants() {
    long a = seedUser();
    long b = seedUser();
    TestFixtures.grantRole(dsl, a, "ADMIN");
    long dm = dmService.createOrGet(a, List.of(b)).dm().id();

    assertThatThrownBy(() -> channelService.hardDelete(a, dm))
        .isInstanceOf(ChannelForbiddenException.class);
    assertThatThrownBy(() -> channelService.rename(a, dm, "새 이름"))
        .isInstanceOf(ChannelForbiddenException.class);
    assertThatThrownBy(() -> channelService.archive(a, dm))
        .isInstanceOf(ChannelForbiddenException.class);

    assertThat(channelRepo.exists(dm)).isTrue();
    assertThat(channelRepo.isArchived(dm)).isFalse();
    assertThat(memberRepo.listMembers(dm)).hasSize(2);

    // 보관 해제도 막혀야 한다 — 이미 보관된 DM 상황을 만들어 상태가 그대로인지 본다.
    channelRepo.setArchived(dm, true);
    assertThatThrownBy(() -> channelService.unarchive(a, dm))
        .isInstanceOf(ChannelForbiddenException.class);
    assertThat(channelRepo.isArchived(dm)).isTrue();
  }

  /** 참여자가 관리 역할을 갖게 된 경우 — 권한 검사를 통과해도 DM 멤버 추가는 DM 차단 검사가 막는다(#704). */
  @Test
  void dmParticipantWithOwnerRole_cannotAddMember() {
    long a = seedUser();
    long b = seedUser();
    long c = seedUser();
    long dm = dmService.createOrGet(a, List.of(b)).dm().id();
    // 정상 경로로는 만들 수 없는 상태라 저장소로 직접 올린다.
    memberRepo.updateRole(dm, a, "OWNER");

    // OWNER 는 관리 권한 검사를 통과하고 c 는 같은 테넌트의 활성 구성원이라, 여기서 403 을 낼 것은 DM 차단 검사뿐이다.
    assertThatThrownBy(() -> memberService.add(a, dm, c))
        .isInstanceOf(ChannelForbiddenException.class);

    assertThat(memberRepo.listMembers(dm)).hasSize(2);
  }

  /** HTTP 수준 — 삭제·이름 변경·보관 요청의 상태와 본문 message 가 없는 방과 같아야 한다. */
  @Test
  void endpoints_nonParticipantAdmin_are404LikeMissingChannel() throws Exception {
    long a = seedUser();
    long b = seedUser();
    // HTTP 인증에는 USER 역할도 필요하다(ACTIVE 멤버십은 seedUser 가 넣는다).
    long admin = seedUser();
    grantUserRole(admin);
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    long dm = dmService.createOrGet(a, List.of(b)).dm().id();
    String token = "Bearer " + jwt.generateAccessToken(admin, "u-" + admin, 1L);

    List<LongFunction<MockHttpServletRequestBuilder>> requests =
        List.of(
            id -> delete("/api/v1/messaging/channels/{id}", id),
            id ->
                patch("/api/v1/messaging/channels/{id}", id)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{\"name\":\"새 이름\"}"),
            id -> post("/api/v1/messaging/channels/{id}/archive", id));

    for (LongFunction<MockHttpServletRequestBuilder> request : requests) {
      // 없는 채널 id 의 404 본문 message 를 기준으로 삼는다.
      String missingMessage =
          JsonPath.read(
              mvc.perform(request.apply(MISSING_CHANNEL_ID).header("Authorization", token))
                  .andExpect(status().isNotFound())
                  .andReturn()
                  .getResponse()
                  .getContentAsString(StandardCharsets.UTF_8),
              "$.message");
      TenantContext.set(1L);
      mvc.perform(request.apply(dm).header("Authorization", token))
          .andExpect(status().isNotFound())
          .andExpect(jsonPath("$.message").value(missingMessage));
      TenantContext.set(1L);
    }

    assertThat(channelRepo.exists(dm)).isTrue();
    assertThat(channelRepo.isArchived(dm)).isFalse();
  }

  private void assertNotFound(ThrowingCallable call) {
    assertThatThrownBy(call).isInstanceOf(ChannelNotFoundException.class);
  }
}
