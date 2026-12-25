package com.workplace.wiki.repository;

import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.WIKI_SPACE_MEMBER_GROUP;

import com.workplace.global.org.Departments;
import com.workplace.global.util.NameOrder;
import com.workplace.wiki.dto.WikiMemberGroupResponse;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record1;
import org.jooq.SelectForUpdateStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * wiki_space_member_group 접근(WP-1052) — 노트 스페이스 멤버로 둔 조직도 부서 행. 판정(실효 역할·멤버 여부)은 여기가 아니라 공용 {@code
 * WikiSpaceMembership} 이 한다. 여기는 부서 행 관리와 목록만 맡는다.
 */
@Repository
@RequiredArgsConstructor
public class WikiSpaceMemberGroupRepository {
  private final DSLContext dsl;

  /**
   * 스페이스 멤버 부서(이름순)와 부서마다 지금 들어오는 사람 수 — 그 부서와 하위 부서의 부서 구성원(공통 규칙 {@link
   * Departments#subtreeMembers}, 중복 제외). 접근 판정과 같은 기준이라 보이는 수와 실제로 들어오는 사람이 같다. 모든 부서를 한 번의 조회로 센다.
   */
  public List<WikiMemberGroupResponse> list(long spaceId) {
    return select(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId));
  }

  /** 스페이스 멤버 부서 한 줄(없으면 empty) — 추가·역할 변경 응답용. */
  public Optional<WikiMemberGroupResponse> find(long spaceId, long groupId) {
    return select(
            WIKI_SPACE_MEMBER_GROUP
                .SPACE_ID
                .eq(spaceId)
                .and(WIKI_SPACE_MEMBER_GROUP.GROUP_ID.eq(groupId)))
        .stream()
        .findFirst();
  }

  /** 목록 조회 본체 — 조건에 맞는 부서 행을 인원 수와 함께(이름순). */
  private List<WikiMemberGroupResponse> select(Condition where) {
    var members =
        Departments.subtreeMembers(
            "smg",
            DSL.select(WIKI_SPACE_MEMBER_GROUP.GROUP_ID)
                .from(WIKI_SPACE_MEMBER_GROUP)
                .where(where));
    // 부서별 인원을 한 번에 센다(출발 부서별로 이미 중복을 뺐다) — 부서마다 트리를 다시 돌지 않게 묶어 붙인다.
    var counts =
        DSL.select(members.rootId().as("root_id"), DSL.count().as("member_count"))
            .from(members.table())
            .groupBy(members.rootId())
            .asTable("smc");
    Field<Long> countRoot = counts.field("root_id", Long.class);
    Field<Integer> memberCount =
        DSL.coalesce(counts.field("member_count", Integer.class), DSL.inline(0));
    return dsl.select(USER_GROUP.ID, USER_GROUP.NAME, WIKI_SPACE_MEMBER_GROUP.ROLE, memberCount)
        .from(WIKI_SPACE_MEMBER_GROUP)
        .join(USER_GROUP)
        .on(USER_GROUP.ID.eq(WIKI_SPACE_MEMBER_GROUP.GROUP_ID))
        .leftJoin(counts)
        .on(countRoot.eq(USER_GROUP.ID))
        .where(where)
        .orderBy(NameOrder.key(USER_GROUP.NAME).asc(), USER_GROUP.ID.asc())
        .fetch(r -> new WikiMemberGroupResponse(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 부서 행 전체(부서 → 역할) — 프로젝트 공간 멤버 맞추기(WP-1480)가 한 번의 조회로 지금 상태를 읽는다. */
  public java.util.Map<Long, String> findRoles(long spaceId) {
    return dsl.select(WIKI_SPACE_MEMBER_GROUP.GROUP_ID, WIKI_SPACE_MEMBER_GROUP.ROLE)
        .from(WIKI_SPACE_MEMBER_GROUP)
        .where(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId))
        .fetchMap(WIKI_SPACE_MEMBER_GROUP.GROUP_ID, WIKI_SPACE_MEMBER_GROUP.ROLE);
  }

  /**
   * 조직도 트리의 공유 잠금({@link Departments#lockTreeShared}, WP-3497) — 부서를 떠나는 변경과 겹친 노트 쓰기가 그 커밋 뒤의 권한으로
   * 판정되게 한다. 트랜잭션 끝까지 남고, 용량 잠금 말고는 다른 어떤 잠금보다 먼저 잡는다(까닭은 {@code WikiShareAccess#lockForRole}).
   */
  public void lockDepartmentTreeShared(long tenantId) {
    Departments.lockTreeShared(dsl, tenantId);
  }

  /**
   * 스페이스의 부서 행 전부를 잠근다(FOR SHARE, WP-3489) — 진행 중인 부서 제거·역할 변경이 있으면 그 커밋을 기다리고, 잠근 뒤엔 이 트랜잭션이 끝날
   * 때까지 막는다. 내 부서만 고르지 않는 까닭은 어느 행이 내 역할을 주는지가 조직도에 달려 있어서다. 여러 행을 잠그는 쪽끼리 엇갈리지 않게 group_id 순.
   */
  public void lockForShare(long spaceId) {
    rowsInLockOrder(spaceId).forShare().execute();
  }

  /**
   * {@link #lockForShare} 를 기다리지 않고 시도한다(SKIP LOCKED, WP-3498) — 노트 행을 쥔 채 부르는 쪽이 쓴다.
   *
   * @return 부서 행을 모두 잠갔으면 true(부서 행이 없어도 true)
   */
  public boolean tryLockForShare(long spaceId) {
    int locked = rowsInLockOrder(spaceId).forShare().skipLocked().fetch().size();
    // 건너뛴 행은 결과에서 빠지므로, 잠금 없이 다시 센 수와 견준다.
    return locked
        == dsl.fetchCount(WIKI_SPACE_MEMBER_GROUP, WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId));
  }

  /**
   * {@link #lockForShare} 와 같은 행을 같은 순서(group_id)로 바꾸려고 잠근다(FOR UPDATE, WP-3489) — 여러 부서 행을 고치는
   * 프로젝트 멤버 맞추기가 쓴다. 부서 행을 고치지 않아도 직접 「보기」 멤버를 새로 넣을 때는 겹친 권한 판정을 기다리게 하려고 잠근다.
   */
  public void lockForUpdate(long spaceId) {
    rowsInLockOrder(spaceId).forUpdate().execute();
  }

  /** 잠글 부서 행 — 잠그는 쪽이 모두 같은 순서(group_id)를 쓰게 한 곳에 둔다. */
  private SelectForUpdateStep<Record1<Long>> rowsInLockOrder(long spaceId) {
    return dsl.select(WIKI_SPACE_MEMBER_GROUP.GROUP_ID)
        .from(WIKI_SPACE_MEMBER_GROUP)
        .where(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId))
        .orderBy(WIKI_SPACE_MEMBER_GROUP.GROUP_ID);
  }

  /** 부서 행의 역할(없으면 empty). */
  public Optional<String> findRole(long spaceId, long groupId) {
    return dsl.select(WIKI_SPACE_MEMBER_GROUP.ROLE)
        .from(WIKI_SPACE_MEMBER_GROUP)
        .where(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER_GROUP.GROUP_ID.eq(groupId))
        .fetchOptional(WIKI_SPACE_MEMBER_GROUP.ROLE);
  }

  /**
   * groupId 가 이 워크스페이스의 조직도 부서(visibility=SHARED)면 그 이름 — 스페이스 멤버로 받을 수 있는지 검증한다. 다른 테넌트 그룹은 RLS 로,
   * 개인 그룹은 조건으로 빠진다(노트 공유의 부서 검증 {@code WikiShareRepository#findDepartmentNames} 와 같은 규칙).
   */
  public Optional<String> findDepartmentName(long groupId) {
    return dsl.select(USER_GROUP.NAME)
        .from(USER_GROUP)
        .where(USER_GROUP.ID.eq(groupId))
        .and(USER_GROUP.VISIBILITY.eq(Departments.SHARED))
        .fetchOptional(USER_GROUP.NAME);
  }

  /**
   * 부서 행을 더한다 — 이미 있으면 역할을 덮어쓴다(사람 멤버 추가 {@code WikiSpaceMemberRepository#add} 와 같은 업서트). addedBy 는
   * 프로젝트 공간 맞추기(WP-1480)처럼 더한 사람이 없으면 null.
   */
  public void upsert(long spaceId, long groupId, String role, Long addedBy) {
    dsl.insertInto(WIKI_SPACE_MEMBER_GROUP)
        .set(WIKI_SPACE_MEMBER_GROUP.SPACE_ID, spaceId)
        .set(WIKI_SPACE_MEMBER_GROUP.GROUP_ID, groupId)
        .set(WIKI_SPACE_MEMBER_GROUP.ROLE, role)
        .set(WIKI_SPACE_MEMBER_GROUP.ADDED_BY, addedBy)
        .onConflict(WIKI_SPACE_MEMBER_GROUP.SPACE_ID, WIKI_SPACE_MEMBER_GROUP.GROUP_ID)
        .doUpdate()
        .set(WIKI_SPACE_MEMBER_GROUP.ROLE, role)
        .execute();
  }

  /** 부서 행의 역할을 바꾼다. */
  public void changeRole(long spaceId, long groupId, String role) {
    dsl.update(WIKI_SPACE_MEMBER_GROUP)
        .set(WIKI_SPACE_MEMBER_GROUP.ROLE, role)
        .where(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER_GROUP.GROUP_ID.eq(groupId))
        .execute();
  }

  /** 부서 행을 지운다. */
  public void remove(long spaceId, long groupId) {
    dsl.deleteFrom(WIKI_SPACE_MEMBER_GROUP)
        .where(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.eq(spaceId))
        .and(WIKI_SPACE_MEMBER_GROUP.GROUP_ID.eq(groupId))
        .execute();
  }

  /**
   * groupIds 중 하나를 멤버로 둔 스페이스 id(오름차순, 중복 없음) — 부서 구성원 감소({@code DepartmentMembersReduced})의 영향을 받는
   * 스페이스를 찾는다. 이벤트의 부서 목록에는 사람이 빠진 부서의 상위 부서도 들어 있어, 상위 부서를 멤버로 둔 스페이스도 함께 잡힌다.
   */
  public List<Long> findSpaceIdsByGroups(Collection<Long> groupIds) {
    if (groupIds.isEmpty()) {
      return List.of();
    }
    return dsl.selectDistinct(WIKI_SPACE_MEMBER_GROUP.SPACE_ID)
        .from(WIKI_SPACE_MEMBER_GROUP)
        .where(WIKI_SPACE_MEMBER_GROUP.GROUP_ID.in(groupIds))
        .orderBy(WIKI_SPACE_MEMBER_GROUP.SPACE_ID.asc())
        .fetch(WIKI_SPACE_MEMBER_GROUP.SPACE_ID);
  }
}
