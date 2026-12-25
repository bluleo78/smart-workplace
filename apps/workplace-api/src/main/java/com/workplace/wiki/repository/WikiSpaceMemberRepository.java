package com.workplace.wiki.repository;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.jooq.Tables.WIKI_SPACE_MEMBER;

import com.workplace.global.share.SpaceRoles;
import com.workplace.global.share.WikiSpaceMembership;
import com.workplace.global.util.NameOrder;
import com.workplace.wiki.dto.WikiMemberResponse;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record1;
import org.jooq.SelectConditionStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** wiki_space_member 접근 + 스페이스 실효 멤버십(직접 + 조직도 부서, WP-1052) 조회. */
@Repository
@RequiredArgsConstructor
public class WikiSpaceMemberRepository {
  private final DSLContext dsl;

  public void add(long spaceId, long userId, String role) {
    dsl.insertInto(WIKI_SPACE_MEMBER)
        .set(WIKI_SPACE_MEMBER.SPACE_ID, spaceId)
        .set(WIKI_SPACE_MEMBER.USER_ID, userId)
        .set(WIKI_SPACE_MEMBER.ROLE, role)
        .onConflict(WIKI_SPACE_MEMBER.SPACE_ID, WIKI_SPACE_MEMBER.USER_ID)
        .doUpdate()
        .set(WIKI_SPACE_MEMBER.ROLE, role)
        .execute();
  }

  /**
   * 사람의 스페이스 실효 역할(WP-1052) — 직접 멤버 역할과 멤버로 둔 조직도 부서(내 부서·상위 부서) 역할 중 가장 높은 것. 멤버가 아니면 empty. 권한
   * 판정·공유 판정·입구가 모두 이 값을 쓴다.
   */
  public Optional<String> findRole(long spaceId, long userId) {
    return Optional.ofNullable(
        dsl.select(WikiSpaceMembership.effectiveRole(DSL.val(spaceId), DSL.val(userId)))
            .fetchOne(0, String.class));
  }

  /** 직접 멤버 행의 역할만 — 멤버 관리(역할 변경 대상 확인)용. 부서로만 들어온 사람은 empty. */
  public Optional<String> findDirectRole(long spaceId, long userId) {
    return dsl.select(WIKI_SPACE_MEMBER.ROLE)
        .from(WIKI_SPACE_MEMBER)
        .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER.USER_ID.eq(userId))
        .fetchOptional(WIKI_SPACE_MEMBER.ROLE);
  }

  /** 직접 멤버 행 전체(사용자 → 역할) — 프로젝트 공간 멤버 맞추기(WP-1480)가 한 번의 조회로 지금 상태를 읽는다. */
  public Map<Long, String> findDirectRoles(long spaceId) {
    return dsl.select(WIKI_SPACE_MEMBER.USER_ID, WIKI_SPACE_MEMBER.ROLE)
        .from(WIKI_SPACE_MEMBER)
        .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
        .fetchMap(WIKI_SPACE_MEMBER.USER_ID, WIKI_SPACE_MEMBER.ROLE);
  }

  /**
   * 여러 사람의 그 스페이스 실효 역할을 한 번에 읽는다 — 멤버가 아닌 사람은 빠진다(WP-988 스페이스 이동의 공유 유지 판정). 부서로 들어온 사람도 실효 역할로
   * 판정한다(WP-1052).
   */
  public Map<Long, String> findRoles(long spaceId, Collection<Long> userIds) {
    if (userIds.isEmpty()) {
      return Map.of();
    }
    Field<String> role = WikiSpaceMembership.effectiveRole(DSL.val(spaceId), USER.ID);
    return dsl.select(USER.ID, role)
        .from(USER)
        .where(USER.ID.in(userIds))
        .and(role.isNotNull())
        .fetchMap(USER.ID, role);
  }

  /**
   * 역할을 잠가 읽는다(FOR SHARE, WP-579) — 진행 중인 강등·제거(이 행의 UPDATE·DELETE)가 있으면 그 커밋을 기다려 바뀐 값을 보고, 읽은 뒤엔
   * 이 트랜잭션이 끝날 때까지 강등·제거를 막는다. 공유 변경이 「강등된 사람 이름으로」 만들어지지 않게 하고, 노트 저장이 옛 역할로 통과하지 않게(WP-3498) 하는 데
   * 쓴다. <b>직접 멤버 행만</b> 잠그고 읽는다 — 부서 행(WP-1052)은 {@code
   * WikiSpaceMemberGroupRepository#lockForShare} 가 이보다 먼저 잠근다({@code
   * WikiPermissions#lockMembership}, WP-3489).
   */
  public Optional<String> findRoleForShare(long spaceId, long userId) {
    return roleRow(spaceId, userId).forShare().fetchOptional(WIKI_SPACE_MEMBER.ROLE);
  }

  /**
   * {@link #findRoleForShare} 의 잠금을 기다리지 않고 시도한다(SKIP LOCKED, WP-3498) — 노트 행을 쥔 채 부르는 쪽이 쓴다.
   *
   * @return 직접 멤버 행을 잠갔거나 행이 없으면 true
   */
  public boolean tryLockForShare(long spaceId, long userId) {
    boolean locked = roleRow(spaceId, userId).forShare().skipLocked().fetchOptional().isPresent();
    // 못 읽었으면 행이 없는 것인지 남이 쥔 것인지 잠금 없이 다시 본다.
    return locked || findDirectRole(spaceId, userId).isEmpty();
  }

  /** 직접 멤버 행 하나의 역할 — 기다리는 잠금과 시도만 하는 잠금이 같은 행을 보게 한다. */
  private SelectConditionStep<Record1<String>> roleRow(long spaceId, long userId) {
    return dsl.select(WIKI_SPACE_MEMBER.ROLE)
        .from(WIKI_SPACE_MEMBER)
        .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER.USER_ID.eq(userId));
  }

  /**
   * 공간의 OWNER 멤버 행을 잠그고 그 사용자 id 를 돌려준다(WP-788). 「마지막 소유자」 판정을 이 잠근 집합으로 해야, 두 소유자가 서로를 동시에 강등·제거할
   * 때 나중 요청이 앞 요청의 커밋을 기다렸다가 줄어든 소유자로 판정한다 — 단순 COUNT 는 둘 다 커밋 전의 소유자 2명을 보고 통과해 소유자 0명이 됐다. 같은 행을
   * 잡는 순서가 엇갈려 교착하지 않게 user_id 순으로 잠근다.
   */
  public List<Long> lockOwnerIds(long spaceId) {
    return dsl.select(WIKI_SPACE_MEMBER.USER_ID)
        .from(WIKI_SPACE_MEMBER)
        .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER.ROLE.eq("OWNER"))
        .orderBy(WIKI_SPACE_MEMBER.USER_ID)
        .forUpdate()
        .fetch(WIKI_SPACE_MEMBER.USER_ID);
  }

  public void changeRole(long spaceId, long userId, String role) {
    dsl.update(WIKI_SPACE_MEMBER)
        .set(WIKI_SPACE_MEMBER.ROLE, role)
        .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER.USER_ID.eq(userId))
        .execute();
  }

  public void remove(long spaceId, long userId) {
    dsl.deleteFrom(WIKI_SPACE_MEMBER)
        .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER.USER_ID.eq(userId))
        .execute();
  }

  /**
   * 이 사람이 멤버인 팀 스페이스 id 를 그 멤버 행을 잠그고(FOR UPDATE) 읽는다(WP-579, AGENT 삭제). 멤버 제거 경로와 같은 순서(멤버 행 → 공유
   * 행)로 잠그려고 공유 해제보다 먼저 부른다 — 동시에 그 멤버를 내보내는 요청과 서로 기다리는 교착이 생기지 않는다. 개인 스페이스는 멤버 변경 대상이 아니라 뺀다. 잠금
   * 순서가 요청마다 같도록 스페이스 id 순.
   */
  public List<Long> lockTeamSpaceIdsOf(long userId) {
    return dsl.select(WIKI_SPACE_MEMBER.SPACE_ID)
        .from(WIKI_SPACE_MEMBER)
        .join(WIKI_SPACE)
        .on(WIKI_SPACE.ID.eq(WIKI_SPACE_MEMBER.SPACE_ID))
        .where(WIKI_SPACE_MEMBER.USER_ID.eq(userId))
        .and(WIKI_SPACE.TYPE.eq("TEAM"))
        .orderBy(WIKI_SPACE_MEMBER.SPACE_ID)
        .forUpdate()
        .of(WIKI_SPACE_MEMBER)
        .fetch(WIKI_SPACE_MEMBER.SPACE_ID);
  }

  /**
   * 스페이스 실효 멤버 user id 목록(중복 없음) — 직접 멤버와 멤버로 둔 부서·하위 부서의 활성 사람 구성원(WP-1052). SSE fan-out(#724)·변경
   * 알림 수신자·스페이스 삭제 알림 대상.
   */
  public List<Long> memberUserIds(long spaceId) {
    return dsl.fetch(WikiSpaceMembership.memberUserIds(DSL.val(spaceId))).getValues(0, Long.class);
  }

  /**
   * 원본 스페이스 (실효) 멤버 중 대상 스페이스 멤버가 아닌 사람 수(WP-988) — 페이지를 옮기면 그 사람들은 멤버 자격으로는 더 볼 수 없다. 공유 링크로 보는 것은
   * 따로 판정된다. 인자를 뒤집으면(대상 기준) 옮긴 뒤 새로 보게 되는 사람 수가 된다.
   */
  public int countMissingFrom(long sourceSpaceId, long targetSpaceId) {
    // 실효 멤버(직접 + 부서) 기준(WP-1052) — 원본에 들어 있는 사람에서 대상에 들어 있는 사람을 뺀다.
    return dsl.fetchCount(
        WikiSpaceMembership.memberUserIds(DSL.val(sourceSpaceId))
            .except(WikiSpaceMembership.memberUserIds(DSL.val(targetSpaceId))));
  }

  /**
   * 직접 멤버 목록(이름순) — 부서로 받는 역할이 직접 역할보다 높은 사람은 그 역할도 싣는다(WP-1102, 아니면 null). 부서 역할은 멤버 부서 트리를 한 번 펼친
   * 질의 하나로 모두 구한다(WP-1166 — 예전에는 멤버 행마다 재귀 질의가 돌았다). 높은지는 서버가 판정해 화면이 역할 서열을 따로 갖지 않게 한다.
   *
   * <p>프로젝트 노트 공간(linked_project_id 있음)은 직접 행이 실효 역할로 최종이라({@link WikiSpaceMembership}, WP-3065) 부서
   * 역할을 싣지 않는다 — 직접 보기 전용(VIEWER)인 사람에게 실제로는 없는 「조직으로 편집자」가 보이지 않게(WP-3065 리뷰 후속).
   */
  public List<WikiMemberResponse> listMembers(long spaceId) {
    var rows =
        dsl.select(WIKI_SPACE_MEMBER.USER_ID, USER.NAME, WIKI_SPACE_MEMBER.ROLE)
            .from(WIKI_SPACE_MEMBER)
            .join(USER)
            .on(USER.ID.eq(WIKI_SPACE_MEMBER.USER_ID))
            .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
            .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
            .fetch();
    if (rows.isEmpty()) return List.of();
    Map<Long, String> deptRole = new HashMap<>();
    boolean projectSpace =
        dsl.fetchExists(
            DSL.selectOne()
                .from(WIKI_SPACE)
                .where(WIKI_SPACE.ID.eq(spaceId))
                .and(WIKI_SPACE.LINKED_PROJECT_ID.isNotNull()));
    if (!projectSpace) {
      dsl.fetch(
              WikiSpaceMembership.departmentRoles(
                  DSL.val(spaceId), rows.getValues(WIKI_SPACE_MEMBER.USER_ID)))
          .forEach(r -> deptRole.merge(r.value1(), r.value2(), SpaceRoles::higher));
    }
    return rows.map(
        r ->
            new WikiMemberResponse(
                r.get(WIKI_SPACE_MEMBER.USER_ID),
                r.get(USER.NAME),
                r.get(WIKI_SPACE_MEMBER.ROLE),
                SpaceRoles.departmentRoleAbove(
                    r.get(WIKI_SPACE_MEMBER.ROLE),
                    deptRole.get(r.get(WIKI_SPACE_MEMBER.USER_ID)))));
  }
}
