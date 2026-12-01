package com.workplace.home.repository;

import static com.workplace.jooq.tables.UserPriorityState.USER_PRIORITY_STATE;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Optional;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * user_priority_state 테이블 jOOQ 접근(WP-2234) — 사용자별 마지막 성공 분류의 입력 지문과 시각. 홈 우선순위 스케줄러가 이번 회차 입력이 같으면
 * AI 를 다시 부르지 않도록 판단하는 근거다.
 *
 * <p>tenant_id 는 INSERT 시 GUC DEFAULT(app.tenant_id)가 채우고, RLS FORCE 라 GUC 가 주입된 트랜잭션 안에서만 읽고 쓴다
 * ({@link PriorityItemRepository} 와 같은 조건).
 */
@Repository
public class PriorityStateRepository {

  /** 마지막 성공 분류 — 입력 지문(SHA-256 hex)과 저장 시각. */
  public record State(String inputHash, Instant classifiedAt) {}

  private final DSLContext dsl;

  public PriorityStateRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  /**
   * 현재 테넌트(RLS)에서 사용자의 마지막 성공 분류를 읽는다.
   *
   * @return 한 번도 성공하지 않았거나 지워졌으면 empty
   */
  public Optional<State> find(long userId) {
    return dsl.select(USER_PRIORITY_STATE.INPUT_HASH, USER_PRIORITY_STATE.CLASSIFIED_AT)
        .from(USER_PRIORITY_STATE)
        .where(USER_PRIORITY_STATE.USER_ID.eq(userId))
        .fetchOptional(r -> new State(r.value1(), r.value2().toInstant()));
  }

  /** 분류를 저장한 직후 그 입력 지문과 시각을 남긴다 — 사용자당 한 행이라 있으면 덮는다. */
  public void upsert(long userId, String inputHash, Instant classifiedAt) {
    OffsetDateTime at = classifiedAt.atOffset(ZoneOffset.UTC);
    dsl.insertInto(USER_PRIORITY_STATE)
        .set(USER_PRIORITY_STATE.USER_ID, userId)
        .set(USER_PRIORITY_STATE.INPUT_HASH, inputHash)
        .set(USER_PRIORITY_STATE.CLASSIFIED_AT, at)
        .onConflict(USER_PRIORITY_STATE.TENANT_ID, USER_PRIORITY_STATE.USER_ID)
        .doUpdate()
        .set(USER_PRIORITY_STATE.INPUT_HASH, inputHash)
        .set(USER_PRIORITY_STATE.CLASSIFIED_AT, at)
        .execute();
  }

  /** 지문을 지운다 — 후보가 0건이 되면, 다음에 같은 후보가 다시 생겼을 때 반드시 분류되게. */
  public void delete(long userId) {
    dsl.deleteFrom(USER_PRIORITY_STATE).where(USER_PRIORITY_STATE.USER_ID.eq(userId)).execute();
  }
}
