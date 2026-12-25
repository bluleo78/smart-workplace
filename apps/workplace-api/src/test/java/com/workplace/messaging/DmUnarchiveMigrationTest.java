package com.workplace.messaging;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.exception.ChannelArchivedException;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.service.DmService;
import com.workplace.messaging.service.MessageService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;

/**
 * V440(WP-3526): 관리자가 API 로 보관해 아무도 풀 수 없게 된 DM 의 보관을 푸는 마이그레이션 검증. Flyway 는 빈 DB 에서 이미 돌았으므로,
 * 클래스패스의 SQL 을 읽어 시드한 뒤 다시 실행한다.
 *
 * <p>시드·읽기·정리는 해당 테넌트 트랜잭션 안에서 커밋하고, 마이그레이션 SQL 은 Flyway 처럼 소유자(app) 연결로 돌린다.
 */
class DmUnarchiveMigrationTest extends IntegrationTestBase {

  @Autowired ChannelRepository channelRepo;
  @Autowired DriveSpaceRepository spaceRepo;
  @Autowired DmService dmService;
  @Autowired MessageService messageService;

  private long userA;
  private long userB;

  /** 시드한 채널 id → 테넌트 — 정리에 쓴다. */
  private final Map<Long, Long> channels = new HashMap<>();

  /** DM 의 두 참여자를 만든다 — 메시지를 보내려면 활성 구성원이어야 한다. */
  @BeforeEach
  void seed() {
    userA = callInTenant(1L, () -> withMembership(TestFixtures.createHuman(baseDsl)));
    userB = callInTenant(1L, () -> withMembership(TestFixtures.createHuman(baseDsl)));
  }

  /** 커밋한 시드를 지운다 — 채널을 지우면 공간의 연결이 끊겨 찾을 수 없으므로 공간을 먼저 지운다. */
  @AfterEach
  void cleanup() {
    channels.forEach(
        (channelId, tenantId) ->
            cleanupInTenant(
                tenantId,
                () -> {
                  baseDsl
                      .deleteFrom(DRIVE_SPACE)
                      .where(DRIVE_SPACE.LINKED_CHANNEL_ID.eq(channelId))
                      .execute();
                  baseDsl.deleteFrom(CHANNEL).where(CHANNEL.ID.eq(channelId)).execute();
                }));
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userA, userB)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userA, userB)).execute();
        });
  }

  /** 보관된 DM 은 다시 열어도 메시지를 보낼 수 없다가, 마이그레이션 뒤에는 같은 방에 보낼 수 있다. */
  @Test
  void archivedDm_canReceiveMessagesAgain() throws Exception {
    long dm = callInTenant(1L, () -> dmService.createOrGet(userA, List.of(userB)).dm().id());
    channels.put(dm, 1L);
    archive(1L, dm);
    inRollbackTx(
        soft ->
            assertThatThrownBy(
                    () -> messageService.create(userA, dm, new CreateMessageRequest("안녕하세요")))
                .isInstanceOf(ChannelArchivedException.class));

    runMigration();

    assertThat(isArchived(1L, dm)).isFalse();
    inRollbackTx(
        soft -> {
          soft.assertThat(dmService.createOrGet(userA, List.of(userB)).dm().id()).isEqualTo(dm);
          soft.assertThat(
                  messageService.create(userA, dm, new CreateMessageRequest("안녕하세요")).body())
              .isEqualTo("안녕하세요");
        });
  }

  /** 보관된 일반 채널과 그 드라이브 공간은 사용자가 보관한 것이라 그대로 둔다. */
  @Test
  void archivedChannel_staysArchived() throws Exception {
    long channel = seedChannel(1L, "CHANNEL");
    long space = seedSpace(1L, channel);
    archive(1L, channel);
    OffsetDateTime archivedAt = archivedAt(1L, channel);

    runMigration();

    assertThat(archivedAt(1L, channel)).isNotNull().isEqualTo(archivedAt);
    assertThat(isSpaceArchived(1L, space)).isTrue();
  }

  /** 다른 워크스페이스의 DM 과 연결된 드라이브 공간도 풀리고, 다시 돌려도 결과가 같다. */
  @Test
  void otherTenantDmAndDriveSpace_areUnarchived_andRerunChangesNothing() throws Exception {
    long otherTenant = ensureFixtureTenant("wp3526-unarchive-other");
    long dm = seedChannel(otherTenant, "DM");
    long space = seedSpace(otherTenant, dm);
    archive(otherTenant, dm);

    runMigration();
    runMigration();

    assertThat(isArchived(otherTenant, dm)).isFalse();
    assertThat(isSpaceArchived(otherTenant, space)).isFalse();
  }

  /** 채널 행만 만든다(멤버 없음) — DM 은 멤버 키, 일반 채널은 이름을 겹치지 않게 준다. */
  private long seedChannel(long tenantId, String kind) {
    long id =
        callInTenant(
            tenantId,
            () ->
                "DM".equals(kind)
                    ? channelRepo.insertDm(userA + "," + userB, userA)
                    : channelRepo.insert("보관 " + userA, "PRIVATE", userA));
    channels.put(id, tenantId);
    return id;
  }

  /** 채널에 연결된 드라이브 공간을 만든다 — 채널을 보관하면 함께 읽기 전용이 되는 공간이다. */
  private long seedSpace(long tenantId, long channelId) {
    return callInTenant(
        tenantId,
        () -> spaceRepo.insertChannelSpace("공간 " + channelId, userA, channelId).orElseThrow());
  }

  /** 옛 결함이 남긴 상태 — 채널과 (있으면) 연결된 드라이브 공간을 함께 보관한다. */
  private void archive(long tenantId, long channelId) {
    cleanupInTenant(
        tenantId,
        () -> {
          channelRepo.setArchived(channelId, true);
          spaceRepo
              .findIdByLinkedChannel(channelId)
              .ifPresent(spaceId -> spaceRepo.setArchived(spaceId, true));
        });
  }

  /** 해당 테넌트에서 읽은 채널 보관 여부. */
  private boolean isArchived(long tenantId, long channelId) {
    return callInTenant(tenantId, () -> channelRepo.isArchived(channelId));
  }

  /** 해당 테넌트에서 읽은 드라이브 공간 보관 여부. */
  private boolean isSpaceArchived(long tenantId, long spaceId) {
    return callInTenant(tenantId, () -> spaceRepo.isArchived(spaceId));
  }

  /** 채널 보관 시각 — 보관이 풀렸다 다시 걸린 것이 아니라 그대로임을 확인한다. */
  private OffsetDateTime archivedAt(long tenantId, long channelId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(CHANNEL.ARCHIVED_AT)
                .from(CHANNEL)
                .where(CHANNEL.ID.eq(channelId))
                .fetchOne(CHANNEL.ARCHIVED_AT));
  }

  /** V440 SQL 을 Flyway 처럼 소유자(app) 연결로 다시 실행한다. 세션 테넌트를 없는 값(999)으로 두어 전 테넌트에 적용됨을 함께 확인한다. */
  private void runMigration() throws Exception {
    String sql =
        new String(
            new ClassPathResource("db/migration/V440__unarchive_dm_channels.sql")
                .getInputStream()
                .readAllBytes(),
            StandardCharsets.UTF_8);
    var db = PostgresTestContainer.INSTANCE;
    try (Connection c =
            DriverManager.getConnection(db.getJdbcUrl(), db.getUsername(), db.getPassword());
        Statement st = c.createStatement()) {
      st.execute("SELECT set_config('app.tenant_id', '999', false)");
      st.execute(sql);
    }
  }
}
