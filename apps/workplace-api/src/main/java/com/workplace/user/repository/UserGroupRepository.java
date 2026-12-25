package com.workplace.user.repository;

import static com.workplace.jooq.Tables.CONTACT_ENTRY;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;

import com.workplace.global.org.Departments;
import com.workplace.global.util.NameOrder;
import com.workplace.user.dto.CreateUserGroupRequest;
import com.workplace.user.dto.UpdateUserGroupRequest;
import com.workplace.user.dto.UserGroupMemberSummary;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 사용자 그룹 저장소. 공유(owner_id NULL)와 호출자 개인(owner_id=caller) 그룹을 평면 조회하고, 멤버는 user/contact_entry 를 직접
 * JOIN 해 enrich 한다. 폴리모픽 target 은 DB FK 가 없어 앱에서 검증.
 */
@Repository
@RequiredArgsConstructor
public class UserGroupRepository {
  private final DSLContext dsl;

  /** 개인 그룹 트리 잠금 classId — 2-인자 pg_advisory_xact_lock(classId, tenantId)(WP-3497). */
  private static final int PERSONAL_TREE_LOCK_CLASS = 3497;

  /**
   * 이 테넌트의 그룹 트리를 바꾸는 작업 — 하위 생성·이동(최상위로 옮기기 포함)·삭제·부서 구성원 빼기 — 를 트랜잭션 끝까지 직렬화한다(자동 해제). 순환 검사(자손
   * 집합)와 부모 변경 사이에 다른 이동이 끼면, 두 요청이 서로 커밋 전의 트리를 보고 둘 다 통과해 X→Y·Y→X 순환이 저장됐다(WP-790). 삭제의 하위 견줌과 실제
   * 삭제 사이에 생성·이동이 끼면 모르는 하위가 함께 지워진다(WP-3360). 이름 등만 바꾸는 수정은 잠그지 않는다.
   *
   * <p>조직도(SHARED)와 개인 그룹은 서로 이어지지 않으므로 잠금을 나눈다. 구성원 빼기와 최상위로 옮기기는 부서로 받은 권한을 잃는 변경이라, 조직도 잠금은 겹친
   * 노트 쓰기와 프로젝트에서 사람·부서를 빼는 변경(WP-3564)도 기다리게 한다({@link Departments#lockTree}). 개인 그룹은 권한을 주지 않으니
   * 이들을 세우지 않는다(WP-3497).
   */
  public void lockTree(long tenantId, String visibility) {
    if (Departments.SHARED.equals(visibility)) {
      Departments.lockTree(dsl, tenantId);
    } else {
      dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", PERSONAL_TREE_LOCK_CLASS, (int) tenantId);
    }
  }

  /** 평면 그룹 레코드(트리 조립 전). */
  public record FlatGroup(
      long id,
      String code,
      String name,
      Long parentId,
      Long ownerId,
      String visibility,
      int sortOrder) {}

  /** 호출자가 볼 수 있는 모든 그룹(공유 전체 + 본인 개인) 평면 조회 — 이름순(WP-3449, 트리 조립은 이 차례 위에서 sort_order 만 본다). */
  public List<FlatGroup> findAccessible(long callerId) {
    return dsl.select(
            USER_GROUP.ID,
            USER_GROUP.CODE,
            USER_GROUP.NAME,
            USER_GROUP.PARENT_ID,
            USER_GROUP.OWNER_ID,
            USER_GROUP.VISIBILITY,
            USER_GROUP.SORT_ORDER)
        .from(USER_GROUP)
        .where(USER_GROUP.OWNER_ID.isNull().or(USER_GROUP.OWNER_ID.eq(callerId)))
        .orderBy(NameOrder.key(USER_GROUP.NAME).asc(), USER_GROUP.ID.asc())
        .fetch(
            r ->
                new FlatGroup(
                    r.get(USER_GROUP.ID),
                    r.get(USER_GROUP.CODE),
                    r.get(USER_GROUP.NAME),
                    r.get(USER_GROUP.PARENT_ID),
                    r.get(USER_GROUP.OWNER_ID),
                    r.get(USER_GROUP.VISIBILITY),
                    r.get(USER_GROUP.SORT_ORDER)));
  }

  /** 단건 평면 조회(권한·존재 판정용). */
  public Optional<FlatGroup> findById(long id) {
    return dsl.select(
            USER_GROUP.ID,
            USER_GROUP.CODE,
            USER_GROUP.NAME,
            USER_GROUP.PARENT_ID,
            USER_GROUP.OWNER_ID,
            USER_GROUP.VISIBILITY,
            USER_GROUP.SORT_ORDER)
        .from(USER_GROUP)
        .where(USER_GROUP.ID.eq(id))
        .fetchOptional(
            r ->
                new FlatGroup(
                    r.get(USER_GROUP.ID),
                    r.get(USER_GROUP.CODE),
                    r.get(USER_GROUP.NAME),
                    r.get(USER_GROUP.PARENT_ID),
                    r.get(USER_GROUP.OWNER_ID),
                    r.get(USER_GROUP.VISIBILITY),
                    r.get(USER_GROUP.SORT_ORDER)));
  }

  /**
   * 그룹 직속 멤버 enrich(MEMBER→user, EXTERNAL→contact_entry). 차례는 {@link #findMembersIn} 과 같다.
   *
   * <p>MEMBER 는 편입 시점 이후 비활성화·멤버십 해지될 수 있으므로 읽기 시점에도 연락처 목록과 동일한 술어(현재 테넌트 ACTIVE 멤버십 + 활성 HUMAN)로
   * 거른다(#832). 걸러진 행은 삭제하지 않고 숨기기만 한다 — 멤버십이 복구되면 그대로 되살아난다.
   *
   * <p>EXTERNAL 은 호출자가 읽을 수 있는 연락처(SHARED·본인 소유·관리자)만 — 관리자가 남의 PERSONAL 연락처를 공유 그룹에 넣었거나 넣은 뒤 소유자가
   * PERSONAL 로 바꾸면, 상세는 404 인데 그룹 목록으로 이름·이메일이 새던 문제(WP-547). 편입 검증({@link #externalReadable})과 같은
   * 술어다.
   */
  public List<UserGroupMemberSummary> findMembers(
      long tenantId, long callerId, boolean admin, long groupId) {
    return findMembersIn(tenantId, callerId, admin, List.of(groupId), null).stream()
        .map(GroupMemberRow::member)
        .toList();
  }

  /** 그룹 멤버 한 행 — 속한 그룹 id 와 멤버 요약(WP-1000 하위 조직 포함 검색이 소속 경로를 그릴 때 그룹 id 를 쓴다). */
  public record GroupMemberRow(long groupId, UserGroupMemberSummary member) {}

  /**
   * 여러 그룹의 직속 멤버를 한 번에, 속한 그룹 id 와 함께(WP-1000). 거르는 술어는 {@link #findMembers} 와 같다(MEMBER 는 현재 테넌트
   * ACTIVE 멤버십 + 활성 HUMAN, EXTERNAL 은 호출자가 읽을 수 있는 것만). needle 이 있으면 대소문자 무시 부분 일치하는 사람만 DB 에서
   * 거른다(와일드카드 문자는 글자 그대로) — MEMBER 는 이름·이메일·직책, EXTERNAL 은 거기에 조직까지(구성원에는 조직 열이 없다). 리더 먼저, 그다음 이름
   * 오름차순. 두 종류가 한 차례로 섞이도록 한 조회로 묶어 DB 에서 정렬한다(WP-3449) — 이름이 같으면 구성원 먼저, 그다음 id.
   */
  public List<GroupMemberRow> findMembersIn(
      long tenantId, long callerId, boolean admin, Collection<Long> groupIds, String needle) {
    boolean filter = needle != null && !needle.isBlank();
    var members =
        dsl.select(
                USER_GROUP_MEMBER.GROUP_ID,
                USER_GROUP_MEMBER.TARGET_TYPE,
                USER.ID.as("id"),
                USER.NAME.as("name"),
                USER.EMAIL.as("email"),
                USER.TITLE.as("title"),
                DSL.castNull(CONTACT_ENTRY.ORGANIZATION.getDataType()).as("organization"),
                USER.USERNAME.as("username"),
                USER_GROUP_MEMBER.IS_LEADER.as("leader"))
            .from(USER_GROUP_MEMBER)
            .join(USER)
            .on(USER.ID.eq(USER_GROUP_MEMBER.TARGET_ID))
            .where(USER_GROUP_MEMBER.GROUP_ID.in(groupIds))
            .and(USER_GROUP_MEMBER.TARGET_TYPE.eq("MEMBER"))
            // 부서 구성원으로 셀 사람은 공통 규칙 하나다(WP-1055) — 부서 공유의 인원 수·접근과 갈라지지 않게.
            .and(Departments.activeHumanMember(USER.ID, DSL.val(tenantId)))
            .and(
                filter
                    ? USER.NAME
                        .containsIgnoreCase(needle)
                        .or(USER.EMAIL.containsIgnoreCase(needle))
                        .or(USER.TITLE.containsIgnoreCase(needle))
                    : DSL.noCondition());
    var externals =
        dsl.select(
                USER_GROUP_MEMBER.GROUP_ID,
                USER_GROUP_MEMBER.TARGET_TYPE,
                CONTACT_ENTRY.ID,
                CONTACT_ENTRY.NAME,
                CONTACT_ENTRY.EMAIL,
                CONTACT_ENTRY.TITLE,
                CONTACT_ENTRY.ORGANIZATION,
                DSL.castNull(USER.USERNAME.getDataType()),
                DSL.inline(false))
            .from(USER_GROUP_MEMBER)
            .join(CONTACT_ENTRY)
            .on(CONTACT_ENTRY.ID.eq(USER_GROUP_MEMBER.TARGET_ID))
            .where(USER_GROUP_MEMBER.GROUP_ID.in(groupIds))
            .and(USER_GROUP_MEMBER.TARGET_TYPE.eq("EXTERNAL"))
            .and(externalReadableBy(callerId, admin))
            .and(
                filter
                    ? CONTACT_ENTRY
                        .NAME
                        .containsIgnoreCase(needle)
                        .or(CONTACT_ENTRY.EMAIL.containsIgnoreCase(needle))
                        .or(CONTACT_ENTRY.TITLE.containsIgnoreCase(needle))
                        .or(CONTACT_ENTRY.ORGANIZATION.containsIgnoreCase(needle))
                    : DSL.noCondition());
    // UNION 결과에는 정렬식을 바로 붙일 수 없어 파생 테이블 바깥에서 정렬한다.
    var rows = members.unionAll(externals).asTable("group_member_row");
    var type = rows.field(USER_GROUP_MEMBER.TARGET_TYPE);
    var id = rows.field("id", Long.class);
    var name = rows.field("name", String.class);
    var leader = rows.field("leader", Boolean.class);
    return dsl.selectFrom(rows)
        // 리더가 먼저(WP-1327 — 조직을 열면 리더가 맨 위에 보이게), 그 안에서는 이름 오름차순.
        .orderBy(leader.desc(), NameOrder.key(name).asc(), type.eq("MEMBER").desc(), id.asc())
        .fetch(
            r ->
                new GroupMemberRow(
                    r.get(rows.field(USER_GROUP_MEMBER.GROUP_ID)),
                    new UserGroupMemberSummary(
                        r.get(type),
                        r.get(id),
                        r.get(name),
                        r.get(rows.field("email", String.class)),
                        r.get(rows.field("title", String.class)),
                        r.get(rows.field("organization", String.class)),
                        r.get(rows.field("username", String.class)),
                        r.get(leader))));
  }

  /**
   * 그룹과 모든 하위 그룹 id — 가까운 순(너비 우선 — 깊이, 같은 깊이는 화면 트리의 정렬 순서)(WP-1055). 트리 탐색은 공통 규칙 {@link
   * Departments#subtree} 다. 하위 그룹은 부모와 공개 범위·주인이 같아(validateParent) 개인 그룹이면 그 주인의 개인 그룹만 나온다. 없는
   * 그룹이면 빈 목록.
   */
  public List<Long> findSubtreeIds(long id) {
    var st =
        Departments.subtree(
            "st", DSL.select(USER_GROUP.ID).from(USER_GROUP).where(USER_GROUP.ID.eq(id)));
    return dsl.select(st.groupId())
        .from(st.table())
        .orderBy(st.depth().asc(), st.sortPath().asc(), st.groupId().asc())
        .fetch(st.groupId());
  }

  /** 그룹 이름 — 준 id 순서대로(WP-3360 삭제 거절 안내). 없는 id 는 빠진다. */
  public List<String> findNames(List<Long> ids) {
    var names =
        dsl.select(USER_GROUP.ID, USER_GROUP.NAME)
            .from(USER_GROUP)
            .where(USER_GROUP.ID.in(ids))
            .fetchMap(USER_GROUP.ID, USER_GROUP.NAME);
    return ids.stream().map(names::get).filter(Objects::nonNull).toList();
  }

  /**
   * 그룹(id)부터 위로 올라가는 그룹 id — 자기 포함, 가까운 순(WP-1055). 트리 탐색은 공통 규칙 {@link Departments#ancestors} 다.
   * 없는 그룹이면 빈 목록.
   */
  public List<Long> findAncestorIds(long id) {
    var a =
        Departments.ancestors(
            "anc", DSL.select(USER_GROUP.ID).from(USER_GROUP).where(USER_GROUP.ID.eq(id)));
    return dsl.select(a.groupId()).from(a.table()).orderBy(a.depth().asc()).fetch(a.groupId());
  }

  /**
   * 사람이 직접 속한 조직도 부서와 그 모든 상위 부서 id(중복 없음) — 활성 여부는 보지 않는다({@link
   * Departments#withAncestorsOfIncludingInactive}). 구성원 정지를 풀 때 그 사람만큼 구성원이 늘어난 부서를 알리는 데
   * 쓴다(WP-1058).
   */
  public List<Long> findDepartmentIdsWithAncestorsOf(long userId) {
    var ids = Departments.withAncestorsOfIncludingInactive(DSL.val(userId)).asTable("dwa", "id");
    Field<Long> id = ids.field("id", Long.class);
    return dsl.selectDistinct(id).from(ids).orderBy(id.asc()).fetch(id);
  }

  /** 그룹 생성. ownerId 는 PERSONAL 만 non-null. 생성 id 반환. */
  public long insert(CreateUserGroupRequest req, Long ownerId) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.CODE, nullIfBlank(req.code()))
        .set(USER_GROUP.NAME, req.name().strip())
        .set(USER_GROUP.PARENT_ID, req.parentId())
        .set(USER_GROUP.OWNER_ID, ownerId)
        .set(USER_GROUP.VISIBILITY, req.visibility())
        .set(USER_GROUP.SORT_ORDER, req.sortOrder() == null ? 0 : req.sortOrder())
        .returning(USER_GROUP.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 그룹 수정 — 요청이 준 열만 UPDATE 하나로 쓴다. 주지 않은 열은 겹친 다른 수정이 바꿨을 수 있어, 읽어 둔 값을 다시 쓰면 그 수정을 되돌린다(WP-3497).
   * 이름과 부모는 한 문장에서 함께 바꿔야 한다 — 나눠 쓰면 새 이름이 옛 부모 밑에 잠깐 놓여 옛 형제와 유일 인덱스(V129)에 걸린다. visibility 는
   * 불변이다.
   *
   * @param move 부모를 바꾸는가 — true 면 트리 잠금({@link #lockTree})을 쥔 채 부른다
   * @param parentId 새 부모(null 이면 최상위). move 가 false 면 쓰지 않는다
   */
  public void update(long id, UpdateUserGroupRequest req, boolean move, Long parentId) {
    Map<Field<?>, Object> changes = new LinkedHashMap<>();
    if (req.name() != null) {
      changes.put(USER_GROUP.NAME, req.name().strip());
    }
    if (req.code() != null || Boolean.TRUE.equals(req.clearCode())) {
      changes.put(USER_GROUP.CODE, nullIfBlank(req.code()));
    }
    if (req.sortOrder() != null) {
      changes.put(USER_GROUP.SORT_ORDER, req.sortOrder());
    }
    if (move) {
      changes.put(USER_GROUP.PARENT_ID, parentId);
    }
    if (changes.isEmpty()) {
      return;
    }
    dsl.update(USER_GROUP).set(changes).where(USER_GROUP.ID.eq(id)).execute();
  }

  /** 그룹 삭제. parent_id·group_id ON DELETE CASCADE 로 서브트리·멤버십 함께 삭제. */
  public void delete(long id) {
    dsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.eq(id)).execute();
  }

  /** 멤버 편입 — 이미 있으면 아무것도 하지 않는다. 새로 넣었으면 true(WP-1102 — 그때만 구성원 증가를 알린다). */
  public boolean addMember(long groupId, String targetType, long targetId) {
    return dsl.insertInto(USER_GROUP_MEMBER)
            .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
            .set(USER_GROUP_MEMBER.TARGET_TYPE, targetType)
            .set(USER_GROUP_MEMBER.TARGET_ID, targetId)
            .onConflictDoNothing()
            .execute()
        > 0;
  }

  /**
   * 구성원(MEMBER) 행의 리더 여부를 바꾼다(WP-1327). 그 그룹의 구성원이 아니면 바뀐 행이 없어 false — 리더 지정은 소속을 만들지 않는다(구성원 추가는
   * {@link #addMember} 의 몫).
   */
  public boolean setLeader(long groupId, long userId, boolean leader) {
    return dsl.update(USER_GROUP_MEMBER)
            .set(USER_GROUP_MEMBER.IS_LEADER, leader)
            .where(USER_GROUP_MEMBER.GROUP_ID.eq(groupId))
            .and(USER_GROUP_MEMBER.TARGET_TYPE.eq("MEMBER"))
            .and(USER_GROUP_MEMBER.TARGET_ID.eq(userId))
            .execute()
        > 0;
  }

  /** 멤버 제외. */
  public void removeMember(long groupId, String targetType, long targetId) {
    dsl.deleteFrom(USER_GROUP_MEMBER)
        .where(USER_GROUP_MEMBER.GROUP_ID.eq(groupId))
        .and(USER_GROUP_MEMBER.TARGET_TYPE.eq(targetType))
        .and(USER_GROUP_MEMBER.TARGET_ID.eq(targetId))
        .execute();
  }

  /**
   * 동일 범위(형제) 내 이름 중복 존재 여부 — 대소문자·앞뒤 공백 무시(WP-550, 저장도 다듬는다). 범위는 visibility 별로 다르다: SHARED 는
   * (parentId), PERSONAL 은 (parentId, ownerId) — 서로 다른 소유자의 개인 그룹은 parentId 가 같아도(최상위=NULL) 형제가
   * 아니다. excludeId 는 본인 수정 시 자기 자신을 제외하기 위함(null 이면 생성 시 전체 비교).
   */
  public boolean existsSiblingName(
      Long parentId, String visibility, Long ownerId, String name, Long excludeId) {
    var parentCond =
        parentId == null ? USER_GROUP.PARENT_ID.isNull() : USER_GROUP.PARENT_ID.eq(parentId);
    var cond =
        USER_GROUP
            .VISIBILITY
            .eq(visibility)
            .and(parentCond)
            .and(DSL.lower(DSL.trim(USER_GROUP.NAME)).eq(name.strip().toLowerCase()));
    if ("PERSONAL".equals(visibility)) {
      cond =
          cond.and(
              ownerId == null ? USER_GROUP.OWNER_ID.isNull() : USER_GROUP.OWNER_ID.eq(ownerId));
    }
    if (excludeId != null) {
      cond = cond.and(USER_GROUP.ID.ne(excludeId));
    }
    return dsl.fetchExists(dsl.selectOne().from(USER_GROUP).where(cond));
  }

  /**
   * 같은 코드를 쓰는 공유 그룹 존재 여부(WP-549) — 인덱스 {@code idx_user_group_code_shared} 와 같은 범위(SHARED, 테넌트는
   * RLS)로 정확 일치 비교한다. excludeId 는 본인 수정 시 자기 자신을 제외하기 위함.
   */
  public boolean existsSharedCode(String code, Long excludeId) {
    var cond = USER_GROUP.VISIBILITY.eq("SHARED").and(USER_GROUP.CODE.eq(code));
    if (excludeId != null) {
      cond = cond.and(USER_GROUP.ID.ne(excludeId));
    }
    return dsl.fetchExists(dsl.selectOne().from(USER_GROUP).where(cond));
  }

  /** MEMBER 편입 대상의 상태(WP-553) — 거절 이유를 사람이 알아볼 수 있게 갈라 돌려준다. */
  public enum MemberTarget {
    /** 이 워크스페이스의 활성 사람 구성원 — 편입 가능. */
    OK,
    /** 이 워크스페이스 구성원이지만 정지(멤버십 SUSPENDED) 또는 계정 비활성. */
    SUSPENDED,
    /** 이 워크스페이스 구성원이지만 사람이 아님(AI). */
    NOT_HUMAN,
    /** 없는 사용자이거나 이 워크스페이스 구성원이 아님(타 테넌트 포함 — 존재를 드러내지 않는다). */
    NOT_MEMBER
  }

  /**
   * MEMBER 대상 검증 — 현재 테넌트의 ACTIVE 멤버십을 가진 활성 HUMAN 인지(#832). user 는 tenant_id/RLS 가 없는 전역 테이블이라
   * membership 조인 없이는 타 테넌트 사용자를 그룹에 편입시킬 수 있다. 정지·AI 는 이유를 갈라 돌려준다(WP-553).
   */
  public MemberTarget memberTarget(long tenantId, long userId) {
    var row =
        dsl.select(USER.KIND, USER.IS_ACTIVE, MEMBERSHIP.STATUS)
            .from(USER)
            .join(MEMBERSHIP)
            .on(USER.ID.eq(MEMBERSHIP.USER_ID))
            .where(USER.ID.eq(userId))
            .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
            .and(MEMBERSHIP.STATUS.in("ACTIVE", "SUSPENDED"))
            .fetchOne();
    if (row == null) return MemberTarget.NOT_MEMBER;
    if (!"HUMAN".equals(row.get(USER.KIND))) return MemberTarget.NOT_HUMAN;
    if (!"ACTIVE".equals(row.get(MEMBERSHIP.STATUS))
        || !Boolean.TRUE.equals(row.get(USER.IS_ACTIVE))) {
      return MemberTarget.SUSPENDED;
    }
    return MemberTarget.OK;
  }

  /** EXTERNAL 대상 검증 — 호출자가 읽을 수 있는 contact_entry 존재 여부(SHARED|owner|admin). */
  public boolean externalReadable(long callerId, boolean admin, long contactId) {
    // 공유 잠금(FOR SHARE) — 편입하는 동안 그 연락처가 지워지면 멤버 행이 가리킬 데 없이 남는다(WP-820). 삭제가 먼저면 커밋을 기다린 뒤 행이 없어
    // false, 편입이 먼저면 삭제가 이 트랜잭션의 커밋을 기다렸다가 편입한 행까지 정리한다.
    return dsl.selectOne()
        .from(CONTACT_ENTRY)
        .where(CONTACT_ENTRY.ID.eq(contactId))
        .and(externalReadableBy(callerId, admin))
        .forShare()
        .fetchOptional()
        .isPresent();
  }

  /** 호출자가 읽을 수 있는 contact_entry 술어(SHARED|owner|admin) — 편입 검증과 멤버 목록이 같이 쓴다. */
  private static Condition externalReadableBy(long callerId, boolean admin) {
    return CONTACT_ENTRY
        .VISIBILITY
        .eq("SHARED")
        .or(CONTACT_ENTRY.OWNER_ID.eq(callerId))
        .or(DSL.condition(admin));
  }

  private static String nullIfBlank(String s) {
    return (s == null || s.isBlank()) ? null : s;
  }
}
