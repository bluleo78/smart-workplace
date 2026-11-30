package com.workplace.auth.repository;

import static com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL;
import static com.workplace.jooq.Tables.ASSISTANT_LOGIN_NOTICE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * AssistantLoginNoticeRepository 통합 테스트(WP-2175) — 발송 이력 PK(테넌트·자격증명·만료 시각·종류)가 「같은 회차는 한 번만 보낸다」를
 * 지키는지, 두 테넌트·두 kind·다시 로그인(만료 시각 변경)이 각각 새 행으로 남는지 본다. 직접 호출이라 @Transactional 롤백.
 */
@Transactional
class AssistantLoginNoticeRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AssistantLoginNoticeRepository repo;
  @Autowired AiAgentCredentialRepository credentialRepo;

  /** 키(login_expires_at) 재현용 고정 만료 시각. */
  private static final Instant EXPIRES = Instant.parse("2027-03-01T00:00:00Z");

  /** 자격증명 주인(HUMAN)과 그 사람의 비서 AGENT 자격 1건 — 이력이 참조할 수신자·자격 id. */
  private long[] seedCredential() {
    long owner = TestFixtures.createHuman(dsl);
    long agent = TestFixtures.createAgentNoToken(dsl);
    long credentialId = credentialRepo.insert(agent, "anthropic", "iv:ct", "assistant", owner);
    return new long[] {owner, credentialId};
  }

  /** 지금 테넌트 GUC 에서 세는 이력 행 수 — RLS 가 보여 주는 만큼만 센다(테넌트 격리 확인용). */
  private int rows() {
    return dsl.fetchCount(dsl.selectOne().from(ASSISTANT_LOGIN_NOTICE));
  }

  /** 같은 키(테넌트·자격·만료 시각·종류)는 두 번째 삽입이 PK 충돌로 삼켜져 한 행만 남는다. */
  @Test
  void 같은_키는_한_번만_남는다() {
    long[] c = seedCredential();

    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRING")).isTrue();
    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRING")).isFalse();

    assertThat(repo.exists(1L, c[1], EXPIRES, "EXPIRING")).isTrue();
    assertThat(rows()).isEqualTo(1);
  }

  /** 다시 로그인해 만료 시각이 바뀌면 다른 키 → 새 회차라 한 번 더 남는다(에픽 요구). */
  @Test
  void 만료_시각이_바뀌면_새_회차다() {
    long[] c = seedCredential();
    Instant relogin = EXPIRES.plus(30, ChronoUnit.DAYS);

    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRING")).isTrue();
    assertThat(repo.exists(1L, c[1], relogin, "EXPIRING")).isFalse();
    assertThat(repo.insertIfAbsent(1L, c[0], c[1], relogin, "EXPIRING")).isTrue();

    assertThat(repo.exists(1L, c[1], relogin, "EXPIRING")).isTrue();
    assertThat(rows()).isEqualTo(2);
  }

  /** 발송은 ACTIVE 소속 테넌트마다 한 건 — 키에 tenant_id 가 없으면 두 번째 발송이 PK 충돌로 삼켜진다(Review Focus 3). */
  @Test
  void 테넌트가_다르면_각자_남는다() {
    long[] c = seedCredential();
    long other = ensureFixtureTenant("assistant-login-notice-other");

    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRING")).isTrue();

    // 발송은 그 테넌트의 TenantContext.runAs 안에서 — 테스트도 GUC 를 함께 바꾼다(RLS WITH CHECK).
    useTenant(other);
    assertThat(repo.insertIfAbsent(other, c[0], c[1], EXPIRES, "EXPIRING")).isTrue();
    assertThat(rows()).isEqualTo(1);
    assertThat(repo.exists(other, c[1], EXPIRES, "EXPIRING")).isTrue();

    useTenant(1L);
    assertThat(rows()).isEqualTo(1);
    assertThat(repo.exists(1L, c[1], EXPIRES, "EXPIRING")).isTrue();
  }

  /** 7일 전(EXPIRING)과 만료(EXPIRED)는 같은 만료 시각이어도 다른 행으로 각각 남는다. */
  @Test
  void kind가_다르면_각자_남는다() {
    long[] c = seedCredential();

    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRING")).isTrue();
    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRED")).isTrue();

    assertThat(repo.exists(1L, c[1], EXPIRES, "EXPIRING")).isTrue();
    assertThat(repo.exists(1L, c[1], EXPIRES, "EXPIRED")).isTrue();
    assertThat(rows()).isEqualTo(2);
  }

  /** 자격을 지우면 이력도 함께 지워진다(V354 `ON DELETE CASCADE`) — 자격 소유자를 지울 때 이력이 FK 로 막히지 않게(WP-2175 리뷰). */
  @Test
  void 자격을_지우면_이력도_함께_지워진다() {
    long[] c = seedCredential();
    assertThat(repo.insertIfAbsent(1L, c[0], c[1], EXPIRES, "EXPIRED")).isTrue();
    assertThat(rows()).isEqualTo(1);

    dsl.deleteFrom(AI_AGENT_CREDENTIAL).where(AI_AGENT_CREDENTIAL.ID.eq(c[1])).execute();

    assertThat(rows()).isEqualTo(0);
  }
}
