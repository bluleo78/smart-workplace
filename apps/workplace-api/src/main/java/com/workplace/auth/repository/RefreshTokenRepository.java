package com.workplace.auth.repository;

import static com.workplace.jooq.Tables.*;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.max;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.TreeSet;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record1;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Repository
@RequiredArgsConstructor
public class RefreshTokenRepository {

  private static final Field<UUID> FAMILY_ID = field("family_id", UUID.class);

  /** 로그인 세션(family) advisory lock 의 classId(WP-3461). */
  private static final int SESSION_LOCK_CLASS = 3461;

  /** 사용자별 세션 목록 advisory lock 의 classId(WP-3509). */
  private static final int USER_SESSIONS_LOCK_CLASS = 3509;

  private final DSLContext dsl;

  /** 토큰 재사용/grace 판단에 필요한 정보. familyId 는 이 토큰이 속한 family. */
  public record RevocationInfo(boolean revoked, LocalDateTime revokedAt, UUID familyId) {}

  /**
   * refresh 토큰 해시를 저장한다. jti(#686 수정)로 사실상 충돌이 없어졌지만, 방어적으로 token_hash 유니크 충돌 시에도 예외 대신
   * 무시(idempotent)하도록 처리한다 — 저장이 스킵돼도 동일 해시가 이미 존재한다는 뜻이므로 로그인 자체는 실패하지 않아야 한다.
   */
  public void save(Long userId, String tokenHash, LocalDateTime expiresAt, UUID familyId) {
    dsl.insertInto(REFRESH_TOKEN)
        .set(REFRESH_TOKEN.USER_ID, userId)
        .set(REFRESH_TOKEN.TOKEN_HASH, tokenHash)
        .set(REFRESH_TOKEN.EXPIRES_AT, expiresAt)
        .set(FAMILY_ID, familyId)
        .onConflictDoNothing()
        .execute();
  }

  public boolean existsValidToken(String tokenHash) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(REFRESH_TOKEN)
            .where(REFRESH_TOKEN.TOKEN_HASH.eq(tokenHash))
            .and(REFRESH_TOKEN.REVOKED.eq(false))
            .and(REFRESH_TOKEN.EXPIRES_AT.gt(LocalDateTime.now())));
  }

  public boolean isTokenRevoked(String tokenHash) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(REFRESH_TOKEN)
            .where(REFRESH_TOKEN.TOKEN_HASH.eq(tokenHash))
            .and(REFRESH_TOKEN.REVOKED.eq(true)));
  }

  public Optional<UUID> findFamilyIdByTokenHash(String tokenHash) {
    return dsl.select(FAMILY_ID)
        .from(REFRESH_TOKEN)
        .where(REFRESH_TOKEN.TOKEN_HASH.eq(tokenHash))
        .fetchOptional(FAMILY_ID);
  }

  /** 그 사용자의 토큰일 때만 family 를 돌려준다 — 로그아웃이 남의 세션을 끊지 않게(WP-627). */
  public Optional<UUID> findFamilyIdByTokenHashAndUser(String tokenHash, Long userId) {
    return dsl.select(FAMILY_ID)
        .from(REFRESH_TOKEN)
        .where(REFRESH_TOKEN.TOKEN_HASH.eq(tokenHash))
        .and(REFRESH_TOKEN.USER_ID.eq(userId))
        .fetchOptional(FAMILY_ID);
  }

  /**
   * 토큰 해시의 폐기 상태·시각·family를 한 번에 조회한다(#grace-period). 존재하지 않는 해시면 empty — 호출부는 "폐기되었거나 만료된 토큰" 으로
   * 처리한다.
   */
  private Optional<RevocationInfo> findRevocationInfo(String tokenHash) {
    return dsl.select(REFRESH_TOKEN.REVOKED, REFRESH_TOKEN.REVOKED_AT, FAMILY_ID)
        .from(REFRESH_TOKEN)
        .where(REFRESH_TOKEN.TOKEN_HASH.eq(tokenHash))
        .fetchOptional(
            r ->
                new RevocationInfo(
                    r.get(REFRESH_TOKEN.REVOKED),
                    r.get(REFRESH_TOKEN.REVOKED_AT),
                    r.get(FAMILY_ID)));
  }

  /**
   * 이 토큰의 세션을 잠근 뒤 폐기 상태를 읽는다 — 일반·운영자 갱신이 함께 쓴다(WP-3461·3484). 첫 조회는 family 를 알아내기 위한 것이고, 돌려주는 값은
   * 잠금을 얻은 뒤 새 문장(새 스냅샷)으로 다시 읽은 것이라 기다리는 동안 커밋된 폐기가 보인다. 없는 해시면 empty.
   */
  public Optional<RevocationInfo> lockSessionAndFindRevocationInfo(String tokenHash) {
    return findRevocationInfo(tokenHash)
        .flatMap(
            found -> {
              lockFamily(found.familyId());
              return findRevocationInfo(tokenHash);
            });
  }

  /**
   * 이 세션(family)을 트랜잭션 끝까지 잠근다(WP-3461). 푸시 등록·삭제·로그아웃·갱신·워크스페이스 선택, 운영자 갱신(WP-3484)·비밀번호 변경의 「모두
   * 폐기」, 앱 연결 승인·개인 API 토큰 발급(WP-3521)·최초 비밀번호 설정(WP-3542)이 잡아 차례로 돈다 — 등록이 끝난 세션을 산 것으로 보거나, 갱신이
   * 넣은 새 행이 폐기를 빠져나가지 않게. 행을 고치기 전에 잡는다. 행 잠금은 동시에 생긴 새 행을 막지 못해 쓰지 않는다.
   *
   * <p>잠금 순서는 늘 사용자({@link #openFamily}·{@link #revokeAllByUserId}) → family(UUID 오름차순)다. family 를
   * 쥔 채 사용자 잠금을 새로 잡지 않는다(WP-3509). 앱 연결 행·개인 API 토큰 발급 잠금은 family 다음이다(WP-3521). 본인 비밀번호 변경은 로그인
   * 실패 카운터 행 → 사용자 행 → 사용자 잠금 → family, 최초 비밀번호 설정은 사용자 행({@code FOR NO KEY UPDATE}) → family 로
   * 잡는다(WP-3542). 사용자 잠금이나 family 를 쥔 채 사용자 행을 고치면 교착할 수 있다.
   */
  public void lockFamily(UUID familyId) {
    dsl.execute(
        "SELECT pg_advisory_xact_lock(?, hashtext(?))", SESSION_LOCK_CLASS, familyId.toString());
  }

  /**
   * 이 사용자의 세션 목록을 트랜잭션 끝까지 잠근다(WP-3509). 새 family 를 여는 쪽과 「모두 폐기」가 잡아 차례로 돈다. 잠금 순서는 늘 사용자 →
   * family(UUID 오름차순)다 — family 를 쥔 채 이 잠금을 새로 잡으면 교착될 수 있다.
   */
  private void lockUserSessions(Long userId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", USER_SESSIONS_LOCK_CLASS, userId.intValue());
  }

  /**
   * 새 로그인 세션을 연다(WP-3509) — 사용자 잠금을 잡고 새 family id 를 돌려준다. 진행 중인 「모두 폐기」가 있으면 끝난 뒤에 열려, 폐기 대상 목록에
   * 없는 세션이 도중에 끼어들지 못한다. 잠금이 커밋까지 가야 하므로 새 토큰 행을 저장하는 트랜잭션 안에서 불러야 한다(밖에서 부르면 문장이 끝나며 풀리므로
   * MANDATORY 로 막는다).
   */
  @Transactional(propagation = Propagation.MANDATORY)
  public UUID openFamily(Long userId) {
    lockUserSessions(userId);
    return UUID.randomUUID();
  }

  /**
   * 이 사용자의 폐기되지 않은 세션(family)들(WP-3461). 만료된 행뿐인 세션도 넣는다(WP-3484) — 뒤의 폐기 문장과 대상이 같아야 한다. 갱신이 유효성을
   * 확인한 직후 토큰이 만료되면, 만료로 걸러서는 그 세션을 잠그지 않아 갱신이 넣는 새 행을 놓친다.
   */
  private List<UUID> findUnrevokedFamilyIds(Long userId) {
    return dsl.selectDistinct(FAMILY_ID)
        .from(REFRESH_TOKEN)
        .where(REFRESH_TOKEN.USER_ID.eq(userId))
        .and(REFRESH_TOKEN.REVOKED.eq(false))
        .fetch(FAMILY_ID);
  }

  /** family 안에 아직 살아있는(폐기되지 않고 만료되지 않은) 토큰이 있는지 — grace period 적용의 필수 조건(#grace-period). */
  public boolean existsLiveTokenInFamily(UUID familyId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(REFRESH_TOKEN)
            .where(FAMILY_ID.eq(familyId))
            .and(REFRESH_TOKEN.REVOKED.eq(false))
            .and(REFRESH_TOKEN.EXPIRES_AT.gt(LocalDateTime.now())));
  }

  /** 이 세션들의 마지막 폐기 시각 — 모두 끝난 세션이면 끝난 때다. 폐기된 적이 없으면(만료만 됨) empty(WP-3461). */
  public Optional<OffsetDateTime> findLastRevokedAt(Collection<UUID> familyIds) {
    // 열이 시간대 없는 timestamp 라, 적을 때와 같은 JVM 시간대로 되돌린다.
    return dsl.select(max(REFRESH_TOKEN.REVOKED_AT))
        .from(REFRESH_TOKEN)
        .where(FAMILY_ID.in(familyIds))
        .fetchOptional(Record1::value1)
        .map(at -> at.atZone(ZoneId.systemDefault()).toOffsetDateTime());
  }

  public void revokeByTokenHash(String tokenHash) {
    dsl.update(REFRESH_TOKEN)
        .set(REFRESH_TOKEN.REVOKED, true)
        .set(REFRESH_TOKEN.REVOKED_AT, LocalDateTime.now())
        .where(REFRESH_TOKEN.TOKEN_HASH.eq(tokenHash))
        .execute();
  }

  public void revokeByFamilyId(UUID familyId) {
    dsl.update(REFRESH_TOKEN)
        .set(REFRESH_TOKEN.REVOKED, true)
        .set(REFRESH_TOKEN.REVOKED_AT, LocalDateTime.now())
        .where(FAMILY_ID.eq(familyId))
        .and(REFRESH_TOKEN.REVOKED.eq(false))
        .execute();
  }

  /**
   * 이 사용자의 세션을 모두 끊는다. 로그아웃과 같은 순서(UUID 오름차순)로 세션을 잠근 뒤 끊는다(WP-3461) — 겹친 푸시 등록이 끊긴 때보다 늦은 시각으로 남으면
   * 그 기기의 로그아웃이 지우지 못한다. 겹친 갱신이 넣은 새 행도 놓치지 않는다(WP-3484).
   *
   * <p>잠금과 폐기는 반드시 따로 된 문장이어야 한다 — READ COMMITTED 에서 문장은 시작할 때의 스냅샷만 보므로, 잠금을 기다린 뒤에 시작하는 새 문장이라야
   * 상대가 커밋한 새 행이 보인다.
   *
   * <p>먼저 사용자 잠금을 잡는다(WP-3509). 그 동안 새 family 는 열리지 않고 갱신은 있던 family 에만 행을 더하므로, 목록은 한 번만 읽어도 된다.
   * 잠금이 커밋까지 가야 하므로 MANDATORY 다.
   */
  @Transactional(propagation = Propagation.MANDATORY)
  public void revokeAllByUserId(Long userId) {
    lockUserSessions(userId);
    new TreeSet<>(findUnrevokedFamilyIds(userId)).forEach(this::lockFamily);
    dsl.update(REFRESH_TOKEN)
        .set(REFRESH_TOKEN.REVOKED, true)
        .set(REFRESH_TOKEN.REVOKED_AT, LocalDateTime.now())
        .where(REFRESH_TOKEN.USER_ID.eq(userId))
        .and(REFRESH_TOKEN.REVOKED.eq(false))
        .execute();
  }

  public int deleteExpiredTokens() {
    return dsl.deleteFrom(REFRESH_TOKEN)
        .where(
            REFRESH_TOKEN
                .EXPIRES_AT
                .lt(LocalDateTime.now())
                .or(
                    REFRESH_TOKEN
                        .REVOKED
                        .eq(true)
                        .and(REFRESH_TOKEN.CREATED_AT.lt(LocalDateTime.now().minusDays(7)))))
        .execute();
  }
}
