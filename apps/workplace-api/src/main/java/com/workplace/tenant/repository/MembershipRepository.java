package com.workplace.tenant.repository;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.TENANT;

import com.workplace.tenant.dto.MembershipResponse;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/** 사용자-테넌트 소속 조회. tenant/membership 은 글로벌 테이블이라 RLS 비대상. */
@Repository
@RequiredArgsConstructor
public class MembershipRepository {

  /** WP-417: 워크스페이스 관리자가 정지한 멤버십 상태(V44 CHECK ACTIVE/SUSPENDED). */
  public static final String STATUS_ACTIVE = "ACTIVE";

  public static final String STATUS_SUSPENDED = "SUSPENDED";

  private final DSLContext dsl;

  /** WP-48: SSO 세션용 — ACTIVE 멤버십 중 테넌트가 ACTIVE 이고 SSO 가 켜진 것만. */
  @Transactional(readOnly = true)
  public List<MembershipResponse> findActiveSsoEnabledByUser(Long userId) {
    return dsl.select(TENANT.ID, TENANT.NAME, TENANT.SLUG)
        .from(MEMBERSHIP)
        .join(TENANT)
        .on(TENANT.ID.eq(MEMBERSHIP.TENANT_ID))
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.STATUS.eq(STATUS_ACTIVE))
        .and(TENANT.STATUS.eq("ACTIVE"))
        .and(TENANT.SSO_ENABLED.isTrue())
        .fetch(r -> new MembershipResponse(r.value1(), r.value2(), r.value3()));
  }

  /** 사용자의 ACTIVE 멤버십(테넌트도 ACTIVE)만. 테넌트 선택 목록용. */
  @Transactional(readOnly = true)
  public List<MembershipResponse> findActiveByUser(Long userId) {
    return dsl.select(TENANT.ID, TENANT.NAME, TENANT.SLUG)
        .from(MEMBERSHIP)
        .join(TENANT)
        .on(TENANT.ID.eq(MEMBERSHIP.TENANT_ID))
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.STATUS.eq(STATUS_ACTIVE))
        .and(TENANT.STATUS.eq("ACTIVE"))
        .fetch(r -> new MembershipResponse(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 사용자의 ACTIVE 멤버십이자 ACTIVE 테넌트 id 목록(id 순) — WP-2175 로그인 만료 알림의 발송 대상(설계 §5.3). {@link
   * #findActiveByUser} 와 같은 두 조건을 쓴다(리뷰 후속 ③) — 정지·삭제 중(PURGING 포함) 테넌트는 발송 대상에서 뺀다. 정지 워크스페이스는 알림을
   * 받을 이유도 없고, purge 전 정리와 발송 사이의 짧은 틈에 그 테넌트로 발송 이력·알림 행이 새로 생기면 테넌트 삭제(purge)를 방해할 수 있다.
   * tenant/membership 은 글로벌 테이블이라 RLS 비대상(메서드 상단 주석).
   */
  @Transactional(readOnly = true)
  public List<Long> findActiveTenantIdsByUser(long userId) {
    return findTenantIdsByUserAndStatus(userId, STATUS_ACTIVE);
  }

  /**
   * 사용자의 SUSPENDED 멤버십이자 ACTIVE 테넌트 id 목록(id 순) — WP-2695. 활성 소속이 하나도 없는 정지 구성원의 로그인 감사를 그 워크스페이스
   * 관리자 감사 로그에 남기기 위한 조회. {@link #findActiveTenantIdsByUser} 와 같은 쿼리에서 멤버십 상태만 정지로 바꿨고, 테넌트 자체가
   * 정지·삭제 중이면 뺀다.
   */
  @Transactional(readOnly = true)
  public List<Long> findSuspendedTenantIdsByUser(long userId) {
    return findTenantIdsByUserAndStatus(userId, STATUS_SUSPENDED);
  }

  /**
   * 멤버십 상태가 status 이고 테넌트가 ACTIVE 인 tenant id 목록(id 순) — 위 두 조회가 같은 조인·테넌트 조건을 한곳에서 쓰게 한다(WP-2695).
   */
  private List<Long> findTenantIdsByUserAndStatus(long userId, String status) {
    return dsl.select(MEMBERSHIP.TENANT_ID)
        .from(MEMBERSHIP)
        .join(TENANT)
        .on(TENANT.ID.eq(MEMBERSHIP.TENANT_ID))
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.STATUS.eq(status))
        .and(TENANT.STATUS.eq("ACTIVE"))
        .orderBy(MEMBERSHIP.TENANT_ID)
        .fetch(MEMBERSHIP.TENANT_ID);
  }

  /** 테넌트의 ACTIVE 멤버 userId 전원 — TENANT scope SSE 수신자(공개 채널·공유 연락처 변경) 조회용 (WP-36). */
  @Transactional(readOnly = true)
  public List<Long> findActiveUserIdsByTenant(long tenantId) {
    return dsl.select(MEMBERSHIP.USER_ID)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .and(MEMBERSHIP.STATUS.eq(STATUS_ACTIVE))
        .fetch(MEMBERSHIP.USER_ID);
  }

  /**
   * 사용자와 ACTIVE 워크스페이스(테넌트도 ACTIVE)를 하나라도 함께 쓰는 ACTIVE 멤버 userId 전원(본인 포함, 중복 없음) — 테넌트와 무관한 사용자
   * 속성(아바타) 변경을 그 사람이 보이는 모든 워크스페이스 화면에 알리는 SSE 수신자 조회용(WP-1226). membership 은 RLS 비대상이라 지금 테넌트 밖도
   * 본다.
   */
  @Transactional(readOnly = true)
  public Set<Long> findActivePeerUserIds(long userId) {
    var mine = MEMBERSHIP.as("mine");
    var peer = MEMBERSHIP.as("peer");
    return new HashSet<>(
        dsl.selectDistinct(peer.USER_ID)
            .from(mine)
            .join(TENANT)
            .on(TENANT.ID.eq(mine.TENANT_ID))
            .join(peer)
            .on(peer.TENANT_ID.eq(mine.TENANT_ID))
            .where(mine.USER_ID.eq(userId))
            .and(mine.STATUS.eq(STATUS_ACTIVE))
            .and(TENANT.STATUS.eq("ACTIVE"))
            .and(peer.STATUS.eq(STATUS_ACTIVE))
            .fetch(peer.USER_ID));
  }

  /**
   * 사용자-테넌트 멤버십을 생성한다. membership 은 전역 테넌트-경계 테이블(RLS 비대상)이므로 tenant#1 GUC 하에서도 삽입 가능. signup 에서 신규
   * 사용자에게 tenant#1 소속을 부여하는 데 사용한다(로그인 시 단일 멤버십 자동 선택).
   */
  public void create(Long userId, Long tenantId, String status) {
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, status)
        .execute();
  }

  /**
   * 지정한 역할(OWNER/ADMIN/MEMBER)로 멤버십을 생성한다. 운영자 콘솔의 테넌트 생성에서 초기 소유자에게 OWNER 를 부여하는 데 사용. membership
   * 은 전역 테이블이라 GUC 없이 삽입 가능. role 컬럼은 V69 에서 추가됐고 baseline jOOQ 코드젠에는 없으므로 name-based field 로 기록한다.
   */
  public void createWithRole(Long userId, Long tenantId, String status, String role) {
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, status)
        .set(org.jooq.impl.DSL.field(org.jooq.impl.DSL.name("role"), String.class), role)
        .execute();
  }

  /**
   * 해당 (user, tenant) 멤버십이 ACTIVE 인지. 멤버십 ACTIVE 만 본다(전역 is_active 미포함) — 워크스페이스 활성은 {@link
   * com.workplace.global.tenant.WorkspaceActive} 참고.
   */
  @Transactional(readOnly = true)
  public boolean hasActiveMembership(Long userId, Long tenantId) {
    return dsl.fetchExists(
        dsl.selectFrom(MEMBERSHIP)
            .where(MEMBERSHIP.USER_ID.eq(userId))
            .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
            .and(MEMBERSHIP.STATUS.eq(STATUS_ACTIVE)));
  }

  /** tenantId 가 아닌 다른 워크스페이스에도 멤버십(상태 무관)이 있는지(WP-705 — 전역 user 행을 지워도 되는지 판단). */
  public boolean hasMembershipElsewhere(long userId, long tenantId) {
    return dsl.fetchExists(
        MEMBERSHIP, MEMBERSHIP.USER_ID.eq(userId).and(MEMBERSHIP.TENANT_ID.ne(tenantId)));
  }

  /**
   * WP-417: (user, tenant) 멤버십 상태(ACTIVE/SUSPENDED). 멤버가 아니면 빈 값. {@link #hasActiveMembership} 와 달리
   * 정지된 멤버도 "멤버"로 본다 — 관리자가 정지한 구성원을 계속 조회·재활성화하고, 재추가를 명확히 거절하는 데 쓴다.
   */
  @Transactional(readOnly = true)
  public Optional<String> findStatus(Long userId, Long tenantId) {
    return dsl.select(MEMBERSHIP.STATUS)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .fetchOptional(MEMBERSHIP.STATUS);
  }

  /**
   * {@link #findStatus} 와 같되 멤버십 행을 FOR SHARE 로 잠가 읽는다(WP-3512) — 커밋 전인 정지가 있으면 그 커밋을 기다린 뒤의 상태를
   * 받고, 읽은 뒤에는 트랜잭션이 끝날 때까지 정지가 기다린다. 잠금이 남아야 하므로 쓰기 트랜잭션 안에서 부른다(readOnly 트랜잭션은 행 잠금 불가).
   */
  public Optional<String> findStatusForShare(long userId, long tenantId) {
    return dsl.select(MEMBERSHIP.STATUS)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .forShare()
        .fetchOptional(MEMBERSHIP.STATUS);
  }

  /**
   * 멤버십 행을 FOR UPDATE 로 잠근다(WP-3512) — 사용자 행을 지우는 쪽이 {@link #findStatusForShare} 로 이 행을 먼저 쥐는 쓰기와
   * 같은 순서에 서려고 맨 먼저 부른다.
   */
  public void lockForUpdate(long userId, long tenantId) {
    dsl.select(MEMBERSHIP.STATUS)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .forUpdate()
        .fetch();
  }

  /**
   * WP-417: (user, tenant) 멤버십 상태를 바꾼다(ACTIVE↔SUSPENDED). 워크스페이스 관리자의 「활성 상태」 토글이 전역
   * 계정(user.is_active) 대신 이 워크스페이스 소속만 정지·재개하게 하는 쓰기 경로. membership 은 전역 테이블(RLS 비대상)이라 tenantId 를
   * 반드시 명시한다.
   *
   * <p>WP-420: 이미 같은 상태인 행은 건드리지 않는다 — 반환값이 「실제로 상태가 바뀐 행 수」가 되어, 호출자가 진짜 전환(ACTIVE→SUSPENDED)일 때만
   * 후속 이벤트를 내게 한다.
   *
   * @return 상태가 실제로 바뀐 행 수(멤버가 아니거나 이미 그 상태면 0)
   */
  public int updateStatus(Long userId, Long tenantId, String status) {
    return dsl.update(MEMBERSHIP)
        .set(MEMBERSHIP.STATUS, status)
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .and(MEMBERSHIP.STATUS.ne(status))
        .execute();
  }

  /**
   * 주어진 사용자 중 해당 테넌트에 ACTIVE·SUSPENDED 멤버십이 있는 id 만 돌려준다(WP-1159). 정지된 구성원도 이 워크스페이스 사람이라, 지난 글의
   * 멘션처럼 「누구였는지 보이기」만 하는 경로는 다른 워크스페이스 사용자와 구분해 이름을 보여야 한다. 새로 끌어들이는 경로(초대·참석자)는 {@link
   * #findActiveUserIds} 를 쓴다. 상태는 명시해 거른다 — 나중에 다른 상태(초대 대기 등)가 생겨도 이 보이기 경로가 조용히 넓어지지 않게.
   */
  @Transactional(readOnly = true)
  public Set<Long> findActiveOrSuspendedUserIds(Collection<Long> userIds, Long tenantId) {
    if (userIds.isEmpty()) return Set.of();
    return dsl.select(MEMBERSHIP.USER_ID)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.in(userIds))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .and(MEMBERSHIP.STATUS.in(STATUS_ACTIVE, STATUS_SUSPENDED))
        .fetchSet(MEMBERSHIP.USER_ID);
  }

  /**
   * 주어진 사용자 중 해당 테넌트에 ACTIVE 멤버십이 있는 id 만 돌려준다(#852). user 는 전역 테이블이라 id 만으로는 테넌트 경계가 없으므로, 외부에서 받은
   * user id(초대 참석자 등)를 쓰기 전에 이 술어로 걸러야 다른 테넌트 사용자를 끌어들이지 않는다.
   */
  @Transactional(readOnly = true)
  public Set<Long> findActiveUserIds(Collection<Long> userIds, Long tenantId) {
    if (userIds.isEmpty()) return Set.of();
    return dsl.selectDistinct(MEMBERSHIP.USER_ID)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.in(userIds))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .and(MEMBERSHIP.STATUS.eq(STATUS_ACTIVE))
        .fetchSet(MEMBERSHIP.USER_ID);
  }
}
