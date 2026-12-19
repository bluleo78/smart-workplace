package com.workplace.issue.service;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.service.AgentOfflineLookup.AgentOffline;
import com.workplace.support.IntegrationTestBase;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 작업 행의 담당 AI 오프라인 판정(WP-3006) — 외부 AI 만, 연결 유예(3분) 밖이면 오프라인이고 끊긴 시각은 하루 안일 때만 안다. 테스트 트랜잭션 안에서
 * 시드하고 롤백한다.
 */
@Transactional
class AgentOfflineLookupTest extends IntegrationTestBase {

  @Autowired AgentOfflineLookup lookup;
  @Autowired DSLContext dsl;

  /** 외부 AI 가 10분 전에 끊겼으면 오프라인이고 끊긴 시각은 그 시각이다. */
  @Test
  void 외부_AI_10분_전_끊김은_오프라인이고_시각을_안다() {
    long agent = externalAgent("off-10m");
    seedLastSeenMinutesAgo(agent, 10);

    Map<Long, AgentOffline> result = lookup.of(List.of(agent));

    assertThat(result).containsOnlyKeys(agent);
    assertThat(result.get(agent).offline()).isTrue();
    assertThat(result.get(agent).since())
        .isBetween(
            Instant.now().minus(Duration.ofMinutes(10)).minusSeconds(5),
            Instant.now().minus(Duration.ofMinutes(10)).plusSeconds(5));
  }

  /** 1분 전 연결은 재연결 유예 안이라 온라인 — 결과에 없다. */
  @Test
  void 외부_AI_1분_전_연결은_결과에_없다() {
    long agent = externalAgent("on-1m");
    seedLastSeenMinutesAgo(agent, 1);

    assertThat(lookup.of(List.of(agent))).isEmpty();
  }

  /** 25시간 전에 끊겼거나 한 번도 연결이 없으면 오프라인이되 끊긴 시각은 모른다. */
  @Test
  void 오래_끊겼거나_연결_이력이_없으면_오프라인_시각_모름() {
    long old = externalAgent("off-25h");
    seedLastSeenMinutesAgo(old, 25 * 60);
    long never = externalAgent("never");

    Map<Long, AgentOffline> result = lookup.of(List.of(old, never));

    assertThat(result).containsOnlyKeys(old, never);
    assertThat(result.get(old)).isEqualTo(new AgentOffline(true, null));
    assertThat(result.get(never)).isEqualTo(new AgentOffline(true, null));
  }

  /** 서버 안 AI(INTERNAL)·사람은 연결 개념이 없어 연결 행이 없어도 결과에 없다. */
  @Test
  void 내부_AI와_사람은_결과에_없다() {
    long internal = createAgentUserWithMembership("internal");
    long human =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "off-human-" + System.nanoTime())
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "human")
            .set(USER.EMAIL, "off-human-" + System.nanoTime() + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    assertThat(lookup.of(List.of(internal, human))).isEmpty();
    assertThat(lookup.of(List.of())).isEmpty();
  }

  private long externalAgent(String prefix) {
    long id = createAgentUserWithMembership(prefix);
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    return id;
  }

  /** DB now() 기준 n분 전 시각으로 연결 행만 만든다. */
  private void seedLastSeenMinutesAgo(long agent, int minutes) {
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, agent)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutes))
        .execute();
  }
}
