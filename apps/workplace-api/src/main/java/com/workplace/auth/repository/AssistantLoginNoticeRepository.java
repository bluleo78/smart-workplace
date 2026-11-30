package com.workplace.auth.repository;

import static com.workplace.jooq.Tables.ASSISTANT_LOGIN_NOTICE;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * 개인 비서 Gen:iA 로그인 만료 알림 발송 이력(assistant_login_notice) 리포지토리(WP-2175). 스케줄러가 같은 회차를 두 번 보내지 않게
 * PK(테넌트·자격증명·만료 시각·종류)로 막는다. 발송은 그 테넌트의 {@code TenantContext.runAs} 안에서 불러야 한다 — RLS 강제라 GUC 와
 * tenant_id 가 어긋나면 쓰기가 거부된다.
 */
@Repository
@RequiredArgsConstructor
public class AssistantLoginNoticeRepository {

  private final DSLContext dsl;

  /**
   * 그 회차의 발송 이력이 없으면 한 건 넣고 true, 이미 있으면 넣지 않고 false — 트랜잭션을 깨지 않는다. PK 충돌을 예외가 아니라 {@code INSERT …
   * ON CONFLICT DO NOTHING} + rowcount 로 판단해, 파드가 동시에 돌아도 한 건만 남는다(설계 §5.2).
   *
   * <p>{@code kind} 는 {@code "EXPIRING"}(만료 7일 전) · {@code "EXPIRED"}(만료) 두 값뿐이다. {@code
   * loginExpiresAt} 은 알림 기준이 된 만료 시각 — 다시 로그인해 만료가 바뀌면 다른 키라 새 회차로 다시 한 번 넣을 수 있다.
   */
  public boolean insertIfAbsent(
      long tenantId, long userId, long credentialId, Instant loginExpiresAt, String kind) {
    return dsl.insertInto(ASSISTANT_LOGIN_NOTICE)
            .set(ASSISTANT_LOGIN_NOTICE.TENANT_ID, tenantId)
            .set(ASSISTANT_LOGIN_NOTICE.USER_ID, userId)
            .set(ASSISTANT_LOGIN_NOTICE.CREDENTIAL_ID, credentialId)
            .set(ASSISTANT_LOGIN_NOTICE.LOGIN_EXPIRES_AT, loginExpiresAt.atOffset(ZoneOffset.UTC))
            .set(ASSISTANT_LOGIN_NOTICE.KIND, kind)
            .onConflictDoNothing()
            .execute()
        > 0;
  }

  /** 그 회차(자격증명·만료 시각·종류)의 발송 이력이 있는지 — 발송 전 사전 조회용(있으면 이미 보낸 회차라 건너뛴다). */
  public boolean exists(long tenantId, long credentialId, Instant loginExpiresAt, String kind) {
    OffsetDateTime expiresAt = loginExpiresAt.atOffset(ZoneOffset.UTC);
    return dsl.fetchExists(
        dsl.selectOne()
            .from(ASSISTANT_LOGIN_NOTICE)
            .where(ASSISTANT_LOGIN_NOTICE.TENANT_ID.eq(tenantId))
            .and(ASSISTANT_LOGIN_NOTICE.CREDENTIAL_ID.eq(credentialId))
            .and(ASSISTANT_LOGIN_NOTICE.LOGIN_EXPIRES_AT.eq(expiresAt))
            .and(ASSISTANT_LOGIN_NOTICE.KIND.eq(kind)));
  }
}
