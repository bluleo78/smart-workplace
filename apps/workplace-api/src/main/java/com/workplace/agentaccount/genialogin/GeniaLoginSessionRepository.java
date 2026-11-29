package com.workplace.agentaccount.genialogin;

import static com.workplace.jooq.Tables.GENIA_LOGIN_SESSION;

import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * Gen:iA 로그인 진행 저장소(WP-1976·WP-2174) — genia_login_session.
 *
 * <p>진행 상태를 DB 에 두어 시작·조회·취소가 서로 다른 파드로 가도 이어지게 한다. 폴링 임대(poll_lease_*)로 여러 파드 중 한 곳만 Gen:iA 를
 * 폴링하며, 폴링 결과는 임대 토큰이 일치할 때만 반영한다. 시각 비교는 모두 호출자가 준 값으로 하고 SQL 의 now() 를 쓰지 않는다(서비스 시계와 일치). RLS 를
 * 쓰므로 호출자의 트랜잭션(GUC) 안에서 불러야 한다. code_verifier·state·개인 비서 성공 토큰은 암호화된 채로만 다루고, 끝나면(성공 토큰은 응답에 실을
 * 때) NULL 로 지운다. 진행은 (사용자, save_target) 당 하나라 같은 사람의 관리자·개인 비서 진행이 공존한다.
 */
@Repository
@RequiredArgsConstructor
public class GeniaLoginSessionRepository {

  private final DSLContext dsl;

  /**
   * 진행 한 건의 스냅샷. verifierEnc·stateEnc·resultTokenEnc 는 암호문이며 toString 에서 뺀다.
   *
   * @param verifierEnc 암호화한 code_verifier(끝나면 null)
   * @param stateEnc 암호화한 state(끝나면 null)
   * @param saveTarget 로그인 대상 — AGENT_ACCOUNT(관리자 계정)·MY_ASSISTANT(개인 비서)· 같은 사람도 대상마다 진행이 따로
   *     산다(WP-2174)
   * @param resultTokenEnc 개인 비서 성공 accessToken 을 암호화한 값 — 응답에 실면 회수한다. 관리자 진행은 null
   */
  public record Row(
      String loginId,
      long tenantId,
      long userId,
      Long accountId,
      String expectedEmail,
      String label,
      String verifierEnc,
      String stateEnc,
      String authorizeUrl,
      Instant expiresAt,
      int intervalSeconds,
      Instant nextPollAt,
      String status,
      Long resultAccountId,
      String resultEmail,
      String errorMessage,
      String saveTarget,
      String resultTokenEnc) {

    /** 비밀(암호문 포함)과 진행 id 를 뺀 메타만. */
    @Override
    public String toString() {
      return "GeniaLoginSessionRow[userId="
          + userId
          + ", accountId="
          + accountId
          + ", saveTarget="
          + saveTarget
          + ", status="
          + status
          + ", expiresAt="
          + expiresAt
          + "]";
    }
  }

  private static OffsetDateTime ts(Instant t) {
    return OffsetDateTime.ofInstant(t, ZoneOffset.UTC);
  }

  /**
   * 같은 (테넌트, 사용자, 대상)의 이전 진행을 지운다 — 호출자가 삽입과 한 트랜잭션으로 묶는다. 대상까지 조건에 넣어 개인 비서(MY_ASSISTANT) 시작이
   * 관리자(AGENT_ACCOUNT) 진행을 지우지 않게 한다(WP-2174).
   */
  public void deleteByUserAndTarget(long tenantId, long userId, String saveTarget) {
    dsl.deleteFrom(GENIA_LOGIN_SESSION)
        .where(GENIA_LOGIN_SESSION.TENANT_ID.eq(tenantId))
        .and(GENIA_LOGIN_SESSION.USER_ID.eq(userId))
        .and(GENIA_LOGIN_SESSION.SAVE_TARGET.eq(saveTarget))
        .execute();
  }

  /**
   * 새 진행을 넣는다. 동시에 같은 사람이 시작해 유일 제약과 부딪치면 오류 없이 false(트랜잭션이 깨지지 않게 ON CONFLICT DO NOTHING) — 호출자가 한
   * 번 다시 시도한다.
   */
  public boolean insert(Row r) {
    return dsl.insertInto(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.TENANT_ID, r.tenantId())
            .set(GENIA_LOGIN_SESSION.LOGIN_ID, r.loginId())
            .set(GENIA_LOGIN_SESSION.USER_ID, r.userId())
            .set(GENIA_LOGIN_SESSION.ACCOUNT_ID, r.accountId())
            .set(GENIA_LOGIN_SESSION.EXPECTED_EMAIL, r.expectedEmail())
            .set(GENIA_LOGIN_SESSION.LABEL, r.label())
            .set(GENIA_LOGIN_SESSION.VERIFIER_ENC, r.verifierEnc())
            .set(GENIA_LOGIN_SESSION.STATE_ENC, r.stateEnc())
            .set(GENIA_LOGIN_SESSION.AUTHORIZE_URL, r.authorizeUrl())
            .set(GENIA_LOGIN_SESSION.EXPIRES_AT, ts(r.expiresAt()))
            .set(GENIA_LOGIN_SESSION.INTERVAL_SECONDS, r.intervalSeconds())
            .set(GENIA_LOGIN_SESSION.NEXT_POLL_AT, ts(r.nextPollAt()))
            .set(GENIA_LOGIN_SESSION.STATUS, r.status())
            // 대상(save_target)은 유일 제약의 일부라 반드시 명시한다 — 기본값(AGENT_ACCOUNT)에 맡기면 개인 비서 진행이 갈린다.
            .set(GENIA_LOGIN_SESSION.SAVE_TARGET, r.saveTarget())
            .set(GENIA_LOGIN_SESSION.RESULT_TOKEN_ENC, r.resultTokenEnc())
            .onConflictDoNothing()
            .execute()
        == 1;
  }

  /** 이 사용자의 진행 id 로 읽는다 — RLS 로 다른 테넌트 행은 보이지 않고, 남의 진행은 사용자 조건으로 거른다. */
  public Optional<Row> find(String loginId, long userId) {
    return dsl.selectFrom(GENIA_LOGIN_SESSION)
        .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
        .and(GENIA_LOGIN_SESSION.USER_ID.eq(userId))
        .fetchOptional(
            r ->
                new Row(
                    r.getLoginId(),
                    r.getTenantId(),
                    r.getUserId(),
                    r.getAccountId(),
                    r.getExpectedEmail(),
                    r.getLabel(),
                    r.getVerifierEnc(),
                    r.getStateEnc(),
                    r.getAuthorizeUrl(),
                    r.getExpiresAt().toInstant(),
                    r.getIntervalSeconds(),
                    r.getNextPollAt().toInstant(),
                    r.getStatus(),
                    r.getResultAccountId(),
                    r.getResultEmail(),
                    r.getErrorMessage(),
                    r.getSaveTarget(),
                    r.getResultTokenEnc()));
  }

  /** 만료 시각 + retain 이 지난 현재 테넌트(RLS)의 진행을 쓸어 낸다. */
  public int sweep(Instant now, Duration retain) {
    return dsl.deleteFrom(GENIA_LOGIN_SESSION)
        .where(GENIA_LOGIN_SESSION.EXPIRES_AT.lt(ts(now.minus(retain))))
        .execute();
  }

  /** 비밀 지우기 여유 — 파드 사이 시계가 조금 어긋나도 아직 만료 전으로 보는 파드가 폴링할 진행의 비밀을 지우지 않게. */
  static final Duration CLEAR_SECRETS_GRACE = Duration.ofMinutes(1);

  /**
   * 만료 시각이 여유({@link #CLEAR_SECRETS_GRACE})만큼 지났고 폴링 임대가 없거나 끝난 현재 테넌트(RLS) 진행의
   * 비밀(verifier·state·개인 비서 성공 토큰)을 지운다 — 창을 닫아 버려진 진행의 비밀과, 노출하지 못한 채 남은 성공 토큰이 쓸기 전까지 남지 않게
   * 한다(WP-2174).
   */
  public int clearExpiredSecrets(Instant now) {
    return dsl.update(GENIA_LOGIN_SESSION)
        .setNull(GENIA_LOGIN_SESSION.VERIFIER_ENC)
        .setNull(GENIA_LOGIN_SESSION.STATE_ENC)
        .setNull(GENIA_LOGIN_SESSION.RESULT_TOKEN_ENC)
        .where(GENIA_LOGIN_SESSION.EXPIRES_AT.lt(ts(now.minus(CLEAR_SECRETS_GRACE))))
        .and(
            GENIA_LOGIN_SESSION
                .POLL_LEASE_UNTIL
                .isNull()
                .or(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL.lt(ts(now))))
        .and(
            GENIA_LOGIN_SESSION
                .VERIFIER_ENC
                .isNotNull()
                .or(GENIA_LOGIN_SESSION.STATE_ENC.isNotNull())
                // 개인 비서 성공 행은 verifier·state 가 이미 지워져 있어도 성공 토큰만 남아 있으므로 조건에 넣는다.
                .or(GENIA_LOGIN_SESSION.RESULT_TOKEN_ENC.isNotNull()))
        .execute();
  }

  /**
   * 대기 중인 진행을 EXPIRED 로 끝낸다(조건부 — 이미 끝났으면 0건). 비밀을 지우고 임대를 푼다. 폴링 임대가 아직 살아 있으면(임대 없음 또는 만료 시각 경과만
   * 허용) 끝내지 않는다 — 폴링 중인 쪽이 성공해 계정을 저장하는데 EXPIRED 로 보이는 불일치를 막고, 폴링이 먼저 끝나게 한다.
   */
  public boolean expireIfPending(String loginId, Instant now) {
    return dsl.update(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.STATUS, "EXPIRED")
            .setNull(GENIA_LOGIN_SESSION.VERIFIER_ENC)
            .setNull(GENIA_LOGIN_SESSION.STATE_ENC)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL)
            .set(GENIA_LOGIN_SESSION.UPDATED_AT, ts(now))
            .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
            .and(GENIA_LOGIN_SESSION.STATUS.eq("PENDING"))
            .and(
                GENIA_LOGIN_SESSION
                    .POLL_LEASE_UNTIL
                    .isNull()
                    .or(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL.lt(ts(now))))
            .execute()
        == 1;
  }

  /** 폴링 임대를 잡는다 — 단일 조건부 UPDATE 라 동시에 불러도 한 쪽만 true. 조건: 대기 중·폴링 간격 지남·(임대 없음 또는 만료). */
  public boolean tryAcquireLease(String loginId, UUID token, Instant now, Instant leaseUntil) {
    return dsl.update(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN, token)
            .set(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL, ts(leaseUntil))
            .set(GENIA_LOGIN_SESSION.UPDATED_AT, ts(now))
            .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
            .and(GENIA_LOGIN_SESSION.STATUS.eq("PENDING"))
            .and(GENIA_LOGIN_SESSION.NEXT_POLL_AT.le(ts(now)))
            .and(
                GENIA_LOGIN_SESSION
                    .POLL_LEASE_UNTIL
                    .isNull()
                    .or(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL.lt(ts(now))))
            .execute()
        == 1;
  }

  /**
   * 저장 직전 임대 확인·연장 — 임대 토큰이 이 호출의 것이고 대기 중일 때만 임대 만료를 늘린다(조건부 UPDATE 한 번). 0건이면 임대가 끊겨 다른 파드가
   * 이어받았거나 취소·만료로 끝난 것이라 호출자는 계정을 저장하지 않는다. 시각은 호출자가 준 값만 쓴다.
   */
  public boolean claimForSave(
      String loginId, long userId, UUID token, Instant now, Instant leaseUntil) {
    return dsl.update(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL, ts(leaseUntil))
            .set(GENIA_LOGIN_SESSION.UPDATED_AT, ts(now))
            .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
            .and(GENIA_LOGIN_SESSION.USER_ID.eq(userId))
            .and(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN.eq(token))
            .and(GENIA_LOGIN_SESSION.STATUS.eq("PENDING"))
            .execute()
        == 1;
  }

  /** 계속 대기 — 임대 토큰이 일치할 때만 다음 폴링 시각·간격을 반영하고 임대를 푼다. */
  public boolean continuePending(
      String loginId, UUID token, Instant now, Instant nextPollAt, int intervalSeconds) {
    return dsl.update(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.NEXT_POLL_AT, ts(nextPollAt))
            .set(GENIA_LOGIN_SESSION.INTERVAL_SECONDS, intervalSeconds)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL)
            .set(GENIA_LOGIN_SESSION.UPDATED_AT, ts(now))
            .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
            .and(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN.eq(token))
            .execute()
        == 1;
  }

  /**
   * 진행 끝 반영 — 임대 토큰이 일치할 때만(비밀 NULL·임대 해제 포함). 반영했으면 true.
   *
   * @param resultTokenEnc 개인 비서 성공 accessToken 암호문(관리자 진행은 null — 기존 값도 NULL 로 함께 쓴다)
   * @param tokenExpiresAt 토큰 만료 시각 — 개인 비서 성공에서만 준다. 이때 진행 만료 시각을 토큰 만료로 바꿔 성공 응답의 expiresAt 이 토큰
   *     만료 시각이 되게 한다(시작·대기의 expiresAt 은 진행 만료). null 이면 만료 시각은 그대로다(관리자 흐름 무변경)
   */
  public boolean finish(
      String loginId,
      UUID token,
      Instant now,
      String status,
      String errorMessage,
      Long resultAccountId,
      String resultEmail,
      String resultTokenEnc,
      Instant tokenExpiresAt) {
    var update =
        dsl.update(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.STATUS, status)
            .set(GENIA_LOGIN_SESSION.ERROR_MESSAGE, errorMessage)
            .set(GENIA_LOGIN_SESSION.RESULT_ACCOUNT_ID, resultAccountId)
            .set(GENIA_LOGIN_SESSION.RESULT_EMAIL, resultEmail)
            .set(GENIA_LOGIN_SESSION.RESULT_TOKEN_ENC, resultTokenEnc)
            .setNull(GENIA_LOGIN_SESSION.VERIFIER_ENC)
            .setNull(GENIA_LOGIN_SESSION.STATE_ENC)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL)
            .set(GENIA_LOGIN_SESSION.UPDATED_AT, ts(now));
    if (tokenExpiresAt != null) update.set(GENIA_LOGIN_SESSION.EXPIRES_AT, ts(tokenExpiresAt));
    return update
            .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
            .and(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN.eq(token))
            .execute()
        == 1;
  }

  /**
   * 임대 토큰 없이 대기 중인 진행을 성공으로 끝낸다 — 계정 저장(또는 성공 토큰 기록)한 뒤 임대가 끊겨 토큰 조건 {@link #finish} 가 0건일 때만 쓴다.
   * 대기 중일 때만(이미 끝났으면 0건) 반영하고 비밀을 지우며 임대를 푼다. 파라미터 의미는 {@link #finish} 와 같다.
   */
  public boolean finishPendingWithoutLease(
      String loginId,
      long userId,
      Instant now,
      Long resultAccountId,
      String resultEmail,
      String resultTokenEnc,
      Instant tokenExpiresAt) {
    var update =
        dsl.update(GENIA_LOGIN_SESSION)
            .set(GENIA_LOGIN_SESSION.STATUS, "SUCCEEDED")
            .setNull(GENIA_LOGIN_SESSION.ERROR_MESSAGE)
            .set(GENIA_LOGIN_SESSION.RESULT_ACCOUNT_ID, resultAccountId)
            .set(GENIA_LOGIN_SESSION.RESULT_EMAIL, resultEmail)
            .set(GENIA_LOGIN_SESSION.RESULT_TOKEN_ENC, resultTokenEnc)
            .setNull(GENIA_LOGIN_SESSION.VERIFIER_ENC)
            .setNull(GENIA_LOGIN_SESSION.STATE_ENC)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_TOKEN)
            .setNull(GENIA_LOGIN_SESSION.POLL_LEASE_UNTIL)
            .set(GENIA_LOGIN_SESSION.UPDATED_AT, ts(now));
    if (tokenExpiresAt != null) update.set(GENIA_LOGIN_SESSION.EXPIRES_AT, ts(tokenExpiresAt));
    return update
            .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
            // 남의 진행은 사용자 조건으로 거른다(find·claimForSave·deleteByLoginId 와 같은 가드).
            .and(GENIA_LOGIN_SESSION.USER_ID.eq(userId))
            .and(GENIA_LOGIN_SESSION.STATUS.eq("PENDING"))
            .execute()
        == 1;
  }

  /** 개인 비서 성공 토큰 회수 — 응답에 한 번 실었으면 암호문을 지운다(호출자는 이미 본인 진행임을 확인했다). */
  public void clearResultToken(String loginId) {
    dsl.update(GENIA_LOGIN_SESSION)
        .setNull(GENIA_LOGIN_SESSION.RESULT_TOKEN_ENC)
        .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
        .execute();
  }

  /**
   * 진행 id 로 진행 행을 지운다(취소 — 남의 진행은 사용자 조건으로 거른다). 대상 단위 삭제 {@link #deleteByUserAndTarget} 와 구분한다.
   */
  public void deleteByLoginId(String loginId, long userId) {
    dsl.deleteFrom(GENIA_LOGIN_SESSION)
        .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(loginId))
        .and(GENIA_LOGIN_SESSION.USER_ID.eq(userId))
        .execute();
  }
}
