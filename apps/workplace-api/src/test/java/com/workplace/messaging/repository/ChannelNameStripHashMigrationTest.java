package com.workplace.messaging.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2583 V385 — 기존 채널 이름의 앞쪽 「#」을 떼는 이전. Flyway 는 이미 돌았으므로 마이그레이션 파일의 마커 사이 문장을 시드 위에 다시 돌려 본다(같은
 * 문장을 테스트한다).
 */
@Transactional
class ChannelNameStripHashMigrationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;

  /** 시드·확인에 쓰는 DSL — 기본은 런타임 롤(app_tenant, RLS) 트랜잭션, 소유자 롤 테스트만 바꾼다. */
  private DSLContext db;

  @BeforeEach
  void useRuntimeRole() {
    db = dsl;
  }

  /** V385 의 이전 문장 — `-- @wp2583-strip-begin` 과 `-- @wp2583-strip-end` 사이. */
  private static String stripSql() throws IOException {
    String all =
        new ClassPathResource("db/migration/V385__channel_name_strip_leading_hash.sql")
            .getContentAsString(StandardCharsets.UTF_8);
    int begin = all.indexOf("-- @wp2583-strip-begin");
    int end = all.indexOf("-- @wp2583-strip-end");
    return all.substring(all.indexOf('\n', begin) + 1, end).strip();
  }

  /** 트랜잭션-로컬 GUC 직접 설정(RLS 통과용). */
  private void setGuc(long tenantId) {
    dsl.execute("SELECT set_config('app.tenant_id', '" + tenantId + "', true)");
  }

  /** 채널 시드 — 이름·가시성·보관 여부 지정. */
  private long channel(
      long tenantId, long userId, String name, String visibility, boolean archived) {
    return ((Number)
            db.fetchValue(
                "INSERT INTO channel (kind, name, visibility, created_by, tenant_id, archived_at)"
                    + " VALUES ('CHANNEL', ?, ?, ?, ?, CASE WHEN ? THEN now() END) RETURNING id",
                name,
                visibility,
                userId,
                tenantId,
                archived))
        .longValue();
  }

  private long publicChannel(long tenantId, long userId, String name) {
    return channel(tenantId, userId, name, "PUBLIC", false);
  }

  /** 채널에 연결된 드라이브 공간 시드. */
  private void space(long tenantId, long userId, long channelId, String name) {
    db.execute(
        "INSERT INTO drive_space (type, name, owner_id, linked_channel_id, tenant_id)"
            + " VALUES ('CHANNEL', ?, ?, ?, ?)",
        name,
        userId,
        channelId,
        tenantId);
  }

  private String nameOf(long channelId) {
    return db.fetchValue("SELECT name FROM channel WHERE id = ?", channelId).toString();
  }

  private String spaceNameOf(long channelId) {
    return db.fetchValue("SELECT name FROM drive_space WHERE linked_channel_id = ?", channelId)
        .toString();
  }

  @Test
  void 샵으로_시작하는_채널과_드라이브_공간_이름을_뗀다() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    long ch = publicChannel(1L, uid, "#팀");
    space(1L, uid, ch, "#팀");

    dsl.execute(stripSql());

    assertThat(nameOf(ch)).isEqualTo("팀");
    assertThat(spaceNameOf(ch)).isEqualTo("팀");
  }

  @Test
  void 같은_이름_채널이_있으면_건너뛴다() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    publicChannel(1L, uid, "공지");
    long ch = publicChannel(1L, uid, "#공지");
    space(1L, uid, ch, "#공지");

    dsl.execute(stripSql());

    assertThat(nameOf(ch)).isEqualTo("#공지");
    assertThat(spaceNameOf(ch)).isEqualTo("#공지");
  }

  /** 앱 중복 검사는 저장된 이름도 다듬어 비교하므로, 뒤 공백만 다른 기존 이름과도 충돌로 본다. */
  @Test
  void 뒤_공백만_다른_기존_이름과도_충돌로_건너뛴다() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    publicChannel(1L, uid, "공지 ");
    long ch = publicChannel(1L, uid, "#공지");

    dsl.execute(stripSql());

    assertThat(nameOf(ch)).isEqualTo("#공지");
  }

  /** 뒤 공백도 함께 뗀다 — 「#팀 」 은 「팀」 이 되고, 이미 「팀」 이 있으면 충돌로 건너뛴다(앱 중복 검사와 같게). */
  @Test
  void 뒤_공백과_유니코드_공백도_떼고_그_이름으로_충돌을_본다() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    long solo = publicChannel(1L, uid, "#\u3000회의\u00A0 ");
    publicChannel(1L, uid, "팀");
    long dup = publicChannel(1L, uid, "#팀 ");

    dsl.execute(stripSql());

    assertThat(nameOf(solo)).isEqualTo("회의");
    assertThat(nameOf(dup)).isEqualTo("#팀 ");
  }

  @Test
  void 보관_비공개_채널과_겹쳐도_건너뛴다() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    channel(1L, uid, "휴지", "PUBLIC", true);
    long ch = publicChannel(1L, uid, "#휴지");
    channel(1L, uid, "비밀", "PRIVATE", false);
    long ch2 = publicChannel(1L, uid, "#비밀");

    dsl.execute(stripSql());

    assertThat(nameOf(ch)).isEqualTo("#휴지");
    assertThat(nameOf(ch2)).isEqualTo("#비밀");
  }

  @Test
  void 떼어_같아지는_행끼리는_모두_건너뛴다() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    long a = publicChannel(1L, uid, "#중복");
    long b = publicChannel(1L, uid, "##중복");

    dsl.execute(stripSql());

    assertThat(nameOf(a)).isEqualTo("#중복");
    assertThat(nameOf(b)).isEqualTo("##중복");
  }

  @Test
  void 가운데_샵과_빈_이름은_그대로() throws IOException {
    setGuc(1L);
    long uid = TestFixtures.createHuman(dsl);
    long a = publicChannel(1L, uid, "C#스터디");
    long b = publicChannel(1L, uid, "#");

    dsl.execute(stripSql());

    assertThat(nameOf(a)).isEqualTo("C#스터디");
    assertThat(nameOf(b)).isEqualTo("#");
  }

  /**
   * 운영의 Flyway 유저는 BYPASSRLS 소유자라 이전 문장이 모든 테넌트의 행을 한 번에 본다. 런타임 롤(RLS)로 돌리면 다른 테넌트 행이 처음부터 보이지 않아
   * tenant 조건이 빠져도 통과하므로, 소유자(app) 커넥션으로 두 테넌트를 시드하고 돌린 뒤 롤백한다(리뷰 후속 #2471).
   */
  @Test
  void 소유자_롤로_돌려도_다른_테넌트의_같은_이름은_충돌이_아니다() throws Exception {
    var c = PostgresTestContainer.INSTANCE;
    try (Connection conn =
        DriverManager.getConnection(c.getJdbcUrl(), c.getUsername(), c.getPassword())) {
      conn.setAutoCommit(false);
      try {
        db = DSL.using(conn, SQLDialect.POSTGRES);
        long uid = TestFixtures.createHuman(db);
        long tidA = TestFixtures.createTenant(db, "ACTIVE");
        long tidB = TestFixtures.createTenant(db, "ACTIVE");
        // 소유자 커넥션이 두 테넌트를 모두 보는지 먼저 확인 — 아니면 아래 단언이 거짓으로 통과한다.
        publicChannel(tidA, uid, "알림");
        long other = publicChannel(tidB, uid, "#알림");
        publicChannel(tidB, uid, "회의");
        long same = publicChannel(tidB, uid, "#회의");
        assertThat(
                db.fetchValue("SELECT count(*) FROM channel WHERE tenant_id IN (?, ?)", tidA, tidB))
            .isEqualTo(4L);

        db.execute(stripSql());

        // B 의 「#알림」은 같은 이름 「알림」이 다른 테넌트(A)에만 있어 충돌이 아니므로 떼고,
        // B 의 「#회의」는 같은 테넌트(B)의 「회의」와 충돌이라 그대로 둔다.
        assertThat(nameOf(other)).isEqualTo("알림");
        assertThat(nameOf(same)).isEqualTo("#회의");
      } finally {
        conn.rollback();
      }
    }
  }
}
