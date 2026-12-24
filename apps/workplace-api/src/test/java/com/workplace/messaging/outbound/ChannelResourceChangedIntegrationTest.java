package com.workplace.messaging.outbound;

import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.after;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.verify;

import com.workplace.drive.api.DriveChannelSpacePort;
import com.workplace.drive.api.DriveChannelSpacePort.ChannelMemberSnapshot;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.messaging.dto.ChannelResponse;
import com.workplace.messaging.service.ChannelMemberService;
import com.workplace.messaging.service.ChannelService;
import com.workplace.messaging.service.DmService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.ResourceChangedCapture;
import com.workplace.support.ResourceChangedCapture.Captured;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-62 통합 — 채널·멤버십·DM 변경 → AFTER_COMMIT resource.changed 수신자 검증. AFTER_COMMIT 발화를 위해
 * 클래스에 @Transactional 을 붙이지 않는다.
 */
@DisplayName("채널·DM 변경 → resource.changed fan-out 통합")
class ChannelResourceChangedIntegrationTest extends ExternalClientMockedTestBase {

  @Autowired SseRegistry registry;

  @Autowired DSLContext dsl;
  @Autowired ChannelService channelService;
  @Autowired ChannelMemberService channelMemberService;
  @Autowired DmService dmService;
  @Autowired DriveChannelSpacePort channelSpaces;

  private final List<Long> createdUserIds = new ArrayList<>();
  private Long owner;
  private Long member;
  private Long outsider;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = createHuman("owner");
    member = createHuman("member");
    outsider = createHuman("outsider");
  }

  @AfterEach
  void cleanup() {
    dsl.deleteFrom(CHANNEL).where(CHANNEL.CREATED_BY.in(createdUserIds)).execute();
    dsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(createdUserIds)).execute();
    dsl.deleteFrom(USER).where(USER.ID.in(createdUserIds)).execute();
    createdUserIds.clear();
    TenantContext.clear();
  }

  /** resource/op 조합의 resource.changed 를 캡처해 (수신자, payload) 를 돌려준다 — 공용 헬퍼 위임. */
  private Captured capture(String resource, String op) {
    return ResourceChangedCapture.capture(registry, resource, op);
  }

  private ChannelResponse newChannel(String visibility) {
    return channelService.create(owner, "rc-" + UUID.randomUUID(), visibility);
  }

  @Test
  @DisplayName("공개 채널 생성은 같은 테넌트 비멤버에게도")
  void publicCreate_reachesTenantNonMember() {
    clearInvocations(registry);
    newChannel("PUBLIC");
    assertThat(capture("channel", "created").recipients()).contains(owner, outsider);
  }

  @Test
  @DisplayName("비공개 채널 생성은 비멤버 제외")
  void privateCreate_doesNotReachNonMember() {
    clearInvocations(registry);
    newChannel("PRIVATE");
    var rec = capture("channel", "created").recipients();
    assertThat(rec).contains(owner).doesNotContain(outsider);
  }

  @Test
  @DisplayName("비공개 채널 이름 변경은 멤버에게만")
  void privateRename_reachesMembersOnly() {
    var ch = newChannel("PRIVATE");
    channelMemberService.add(owner, ch.id(), member);
    clearInvocations(registry);
    channelService.rename(owner, ch.id(), "rc-renamed-" + UUID.randomUUID());
    var rec = capture("channel", "updated").recipients();
    assertThat(rec).contains(owner, member).doesNotContain(outsider);
  }

  @Test
  @DisplayName("멤버 제거 알림은 제거된 사용자도 받는다")
  void memberRemove_reachesRemovedUser() {
    var ch = newChannel("PRIVATE");
    channelMemberService.add(owner, ch.id(), member);
    clearInvocations(registry);
    channelMemberService.remove(owner, ch.id(), member);
    assertThat(capture("channel", "updated").recipients()).contains(owner, member);
  }

  @Test
  @DisplayName("나가기 알림은 나간 사용자도 받는다")
  void leave_reachesLeaver() {
    var ch = newChannel("PRIVATE");
    channelMemberService.add(owner, ch.id(), member);
    clearInvocations(registry);
    channelMemberService.leave(member, ch.id());
    assertThat(capture("channel", "updated").recipients()).contains(owner, member);
  }

  @Test
  @DisplayName("비공개 채널 하드 삭제는 삭제 전 멤버에게")
  void privateHardDelete_reachesMembersCollectedBefore() {
    var ch = newChannel("PRIVATE");
    channelMemberService.add(owner, ch.id(), member);
    Long admin = createAdmin();
    clearInvocations(registry);
    channelService.hardDelete(admin, ch.id());
    var rec = capture("channel", "deleted").recipients();
    assertThat(rec).contains(owner, member).doesNotContain(outsider);
  }

  @Test
  @DisplayName("연동 드라이브 공간이 먼저 지워져도 채널 하드 삭제는 성공한다(WP-3403)")
  void hardDelete_succeedsWhenLinkedSpaceAlreadyGone() throws Exception {
    var ch = newChannel("PRIVATE");
    Long admin = createAdmin();
    long spaceId =
        channelSpaces
            .ensureChannelSpace(
                owner,
                ch.id(),
                "rc-" + UUID.randomUUID(),
                List.of(new ChannelMemberSnapshot(owner, "OWNER")))
            .id();
    assertThat(dsl.fetchCount(DRIVE_SPACE, DRIVE_SPACE.ID.eq(spaceId))).isOne();

    // 먼저 지우는 쪽이 커밋하기 전에 하드 삭제를 보낸다 — 공간을 찾은 뒤 잠금을 기다리다가 없어진 것을 본다.
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> channelSpaces.deleteChannelSpace(ch.id(), admin),
            () -> {
              channelService.hardDelete(admin, ch.id());
              return "done";
            });

    assertThat(result).isEqualTo("done");
    assertThat(dsl.fetchCount(CHANNEL, CHANNEL.ID.eq(ch.id()))).isZero();
    assertThat(dsl.fetchCount(DRIVE_SPACE, DRIVE_SPACE.ID.eq(spaceId))).isZero();
  }

  @Test
  @DisplayName("DM 생성은 DM 멤버 전원에게")
  void dmCreate_reachesAllDmMembers() {
    withMembership(owner);
    withMembership(member);
    clearInvocations(registry);
    dmService.createOrGet(owner, List.of(member));
    assertThat(capture("dm", "created").recipients()).contains(owner, member);
  }

  @Test
  @DisplayName("기존 DM 재조회는 발행하지 않는다")
  void dmGetExisting_publishesNothing() {
    withMembership(owner);
    withMembership(member);
    dmService.createOrGet(owner, List.of(member));
    clearInvocations(registry);
    var second = dmService.createOrGet(owner, List.of(member));
    assertThat(second.created()).isFalse();
    verify(registry, after(500).never()).fanOut(any(), eq("resource.changed"), any());
  }

  @Test
  @DisplayName("DM 숨기기는 숨긴 사람 한 명에게만 dm/updated")
  void dmHide_reachesOnlyCaller() {
    long dm = dmService.createOrGet(owner, List.of(member)).dm().id();
    clearInvocations(registry);
    dmService.hide(owner, dm);
    var rec = capture("dm", "updated").recipients();
    assertThat(rec).contains(owner).doesNotContain(member, outsider);
  }

  @Test
  @DisplayName("숨긴 DM 을 다시 열면 연 사람 한 명에게만 dm/updated")
  void dmReopenHidden_reachesOnlyCaller() {
    long dm = dmService.createOrGet(owner, List.of(member)).dm().id();
    dmService.hide(owner, dm);
    clearInvocations(registry);
    dmService.createOrGet(owner, List.of(member));
    var rec = capture("dm", "updated").recipients();
    assertThat(rec).contains(owner).doesNotContain(member, outsider);
  }

  @Test
  @DisplayName("그룹 DM 나가기는 남은 참여자와 나간 사람 모두에게 dm/updated (WP-1677)")
  void groupDmLeave_reachesRemainingAndLeaver() {
    // DM 목록(참여자·인원수)은 dm 리소스로 무효화된다 — channel/updated 만으로는 남은 사람의 DM 헤더와 나간 사람의 다른 탭 사이드바가 그대로다.
    Long third = createHuman("third");
    long dm = dmService.createOrGet(owner, List.of(member, third)).dm().id();
    clearInvocations(registry);
    channelMemberService.leave(member, dm);
    var rec = capture("dm", "updated").recipients();
    assertThat(rec).contains(owner, third, member).doesNotContain(outsider);
  }

  @Test
  @DisplayName("일반 채널 나가기는 dm/updated 를 보내지 않는다")
  void channelLeave_publishesNoDmEvent() {
    var ch = newChannel("PRIVATE");
    channelMemberService.add(owner, ch.id(), member);
    clearInvocations(registry);
    channelMemberService.leave(member, ch.id());
    capture("channel", "updated");
    verify(registry, after(500).never())
        .fanOut(
            any(), eq("resource.changed"), argThat(ChannelResourceChangedIntegrationTest::isDm));
  }

  /** resource 가 dm 인 resource.changed payload 인가. */
  private static boolean isDm(Object payload) {
    return payload instanceof Map<?, ?> m && "dm".equals(m.get("resource"));
  }

  @Test
  @DisplayName("payload 에 채널명을 싣지 않는다")
  void payloadHasNoChannelName() {
    clearInvocations(registry);
    newChannel("PRIVATE");
    assertThat(capture("channel", "created").payload().keySet())
        .doesNotContain("name", "channelName");
  }

  /** 채널 하드 삭제를 할 수 있는 시스템 ADMIN. */
  private Long createAdmin() {
    Long admin = createHuman("admin");
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    return admin;
  }

  private Long createHuman(String prefix) {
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
    createdUserIds.add(id);
    withMembership(id);
    return id;
  }
}
