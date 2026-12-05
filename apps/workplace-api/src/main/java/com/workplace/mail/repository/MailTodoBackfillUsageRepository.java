package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.MAIL_TODO_BACKFILL_USAGE;

import java.time.LocalDate;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * 메일 할 일 백필 하루 사용량(WP-2393) 저장소 — 사용자별·날짜별 LLM 호출 수. 하루 상한 판정에 쓴다. 테넌트는 RLS GUC 와 tenant_id 기본값이
 * 정하므로 여기서는 user_id·day 로만 거른다.
 */
@Repository
@RequiredArgsConstructor
public class MailTodoBackfillUsageRepository {

  private final DSLContext dsl;

  /** 그 날 이 사용자가 쓴 백필 호출 수. 기록이 없으면 0. */
  public int callsOn(long userId, LocalDate day) {
    Integer calls =
        dsl.select(MAIL_TODO_BACKFILL_USAGE.CALLS)
            .from(MAIL_TODO_BACKFILL_USAGE)
            .where(MAIL_TODO_BACKFILL_USAGE.USER_ID.eq(userId))
            .and(MAIL_TODO_BACKFILL_USAGE.DAY.eq(day))
            .fetchOne(MAIL_TODO_BACKFILL_USAGE.CALLS);
    return calls == null ? 0 : calls;
  }

  /** 그 날 호출 수를 1 올린다(없으면 1 로 만든다). 동시 호출에도 한 건씩 정확히 더하도록 UPSERT 로 처리한다. */
  public void increment(long userId, LocalDate day) {
    dsl.insertInto(MAIL_TODO_BACKFILL_USAGE)
        .set(MAIL_TODO_BACKFILL_USAGE.USER_ID, userId)
        .set(MAIL_TODO_BACKFILL_USAGE.DAY, day)
        .set(MAIL_TODO_BACKFILL_USAGE.CALLS, 1)
        .onConflict(MAIL_TODO_BACKFILL_USAGE.USER_ID, MAIL_TODO_BACKFILL_USAGE.DAY)
        .doUpdate()
        .set(MAIL_TODO_BACKFILL_USAGE.CALLS, MAIL_TODO_BACKFILL_USAGE.CALLS.plus(1))
        .execute();
  }
}
