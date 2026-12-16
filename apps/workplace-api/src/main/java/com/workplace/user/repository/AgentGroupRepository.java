package com.workplace.user.repository;

import static com.workplace.jooq.Tables.AGENT_GROUP;
import static com.workplace.jooq.Tables.AGENT_LIST_POSITION;

import com.workplace.user.dto.AgentGroupResponse;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** 에이전트 그룹 저장소(WP-2916) — 표는 RLS 로 워크스페이스마다 격리되고, 조건에도 tenant_id 를 명시한다. */
@Repository
@RequiredArgsConstructor
public class AgentGroupRepository {

  /** 그룹 변경 직렬화 잠금 classId — 2-인자 pg_advisory_xact_lock(classId, tenantId). */
  private static final int GROUP_LOCK_CLASS = 2916;

  private final DSLContext dsl;

  /** 순서대로 모든 그룹. */
  public List<AgentGroupResponse> list(long tenantId) {
    return dsl.select(AGENT_GROUP.ID, AGENT_GROUP.NAME, AGENT_GROUP.SORT_ORDER)
        .from(AGENT_GROUP)
        .where(AGENT_GROUP.TENANT_ID.eq(tenantId))
        .orderBy(AGENT_GROUP.SORT_ORDER, AGENT_GROUP.ID)
        .fetch(r -> new AgentGroupResponse(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 이 워크스페이스의 그룹 변경을 트랜잭션 끝까지 직렬화하고 그룹 id 를 id 순으로 돌려준다. 그룹이 하나도 없을 때의 동시 생성도 막으려고 행 잠금만이 아니라
   * 어드바이저리 잠금을 함께 건다(만들기가 맨 끝 순서를 계산하므로).
   */
  public List<Long> lockGroups(long tenantId) {
    dsl.execute("select pg_advisory_xact_lock(?, ?)", GROUP_LOCK_CLASS, (int) tenantId);
    return dsl.select(AGENT_GROUP.ID)
        .from(AGENT_GROUP)
        .where(AGENT_GROUP.TENANT_ID.eq(tenantId))
        .orderBy(AGENT_GROUP.ID)
        .forUpdate()
        .fetch(AGENT_GROUP.ID);
  }

  /** 그룹 한 건 — 이 워크스페이스에 없으면 비어 있다. */
  public Optional<AgentGroupResponse> find(long tenantId, long id) {
    return dsl.select(AGENT_GROUP.ID, AGENT_GROUP.NAME, AGENT_GROUP.SORT_ORDER)
        .from(AGENT_GROUP)
        .where(AGENT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_GROUP.ID.eq(id)))
        .fetchOptional(r -> new AgentGroupResponse(r.value1(), r.value2(), r.value3()));
  }

  /** 이 워크스페이스에 그 그룹이 있는가 — 다른 워크스페이스 그룹은 RLS 와 tenant 조건으로 없는 것과 같다. */
  public boolean exists(long tenantId, long id) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(AGENT_GROUP)
            .where(AGENT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_GROUP.ID.eq(id))));
  }

  /** 이름(대소문자 무시)이 이미 쓰이는가. excludeId 는 자기 자신(이름 바꾸기)을 뺄 때 쓴다. */
  public boolean nameExists(long tenantId, String name, Long excludeId) {
    // lower(name) = lower(?) — 유일 인덱스(tenant_id, lower(name))와 같은 비교. ILIKE 는 _ 와 % 를 와일드카드로 읽어 쓰지
    // 않는다.
    var cond =
        AGENT_GROUP.TENANT_ID.eq(tenantId).and(DSL.lower(AGENT_GROUP.NAME).eq(DSL.lower(name)));
    if (excludeId != null) cond = cond.and(AGENT_GROUP.ID.ne(excludeId));
    return dsl.fetchExists(dsl.selectOne().from(AGENT_GROUP).where(cond));
  }

  /** 맨 끝 순서로 그룹을 만든다(호출자가 lockGroups 를 잡은 상태). */
  public AgentGroupResponse insert(long tenantId, String name) {
    long next =
        dsl.select(DSL.coalesce(DSL.max(AGENT_GROUP.SORT_ORDER), -1L))
                .from(AGENT_GROUP)
                .where(AGENT_GROUP.TENANT_ID.eq(tenantId))
                .fetchOne(0, Long.class)
            + 1;
    long id =
        dsl.insertInto(AGENT_GROUP)
            .set(AGENT_GROUP.TENANT_ID, tenantId)
            .set(AGENT_GROUP.NAME, name)
            .set(AGENT_GROUP.SORT_ORDER, next)
            .returning(AGENT_GROUP.ID)
            .fetchOne()
            .getId();
    return new AgentGroupResponse(id, name, next);
  }

  /**
   * 그룹 소속 에이전트를 「그룹 없음」 맨 끝으로 옮기고 id 목록(옛 순서)을 돌려준다(WP-2916). 전역 sort_order 의 최댓값 뒤로 옛 상대 순서 그대로 다시
   * 매겨, 지운 뒤 그룹 없음 줄의 기존 에이전트 다음에 이어 붙고 다른 그룹의 순서는 건드리지 않는다. 호출자가 순서·그룹 잠금을 잡은 상태.
   */
  public List<Long> moveMembersToUngroupedEnd(long tenantId, long groupId) {
    List<Long> members =
        dsl.select(AGENT_LIST_POSITION.AGENT_USER_ID)
            .from(AGENT_LIST_POSITION)
            .where(
                AGENT_LIST_POSITION
                    .TENANT_ID
                    .eq(tenantId)
                    .and(AGENT_LIST_POSITION.GROUP_ID.eq(groupId)))
            .orderBy(AGENT_LIST_POSITION.SORT_ORDER, AGENT_LIST_POSITION.AGENT_USER_ID)
            .fetch(AGENT_LIST_POSITION.AGENT_USER_ID);
    if (members.isEmpty()) return members;
    // 한 문장: 옛 순서(sort_order, id)의 순번을 매겨 전역 최댓값 뒤로 다시 잇고 그룹을 뗀다
    dsl.execute(
        """
        update agent_list_position p
           set group_id = null,
               sort_order = (select coalesce(max(sort_order), -1) from agent_list_position where tenant_id = ?) + m.rn
          from (select agent_user_id,
                       row_number() over (order by sort_order, agent_user_id) as rn
                  from agent_list_position
                 where group_id = ? and tenant_id = ?) m
         where p.tenant_id = ? and p.agent_user_id = m.agent_user_id
        """,
        tenantId,
        groupId,
        tenantId,
        tenantId);
    return members;
  }

  /** 그룹 행을 지운다. */
  public void delete(long tenantId, long id) {
    dsl.deleteFrom(AGENT_GROUP)
        .where(AGENT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_GROUP.ID.eq(id)))
        .execute();
  }

  /** 이름을 바꾼다. */
  public void rename(long tenantId, long id, String name) {
    dsl.update(AGENT_GROUP)
        .set(AGENT_GROUP.NAME, name)
        .where(AGENT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_GROUP.ID.eq(id)))
        .execute();
  }

  /** 그룹 순서를 요청 순서(0 부터)로 저장한다. */
  public void applyOrder(long tenantId, List<Long> orderedIds) {
    if (orderedIds.isEmpty()) return;
    // 한 문장: unnest ... with ordinality 로 (id, 순번)을 만들어 한꺼번에 갱신한다
    dsl.execute(
        """
        update agent_group g
           set sort_order = v.ord - 1
          from unnest(?::bigint[]) with ordinality as v(id, ord)
         where g.tenant_id = ? and g.id = v.id
        """,
        orderedIds.toArray(new Long[0]),
        tenantId);
  }
}
