package com.workplace.agentaccount.repository;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_GROUP;

import com.workplace.agentaccount.dto.AgentAccountGroupResponse;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** AI 계정 그룹 저장소(WP-2905) — 표는 RLS 로 워크스페이스마다 격리되고, 조건에도 tenant_id 를 명시한다. */
@Repository
@RequiredArgsConstructor
public class AgentAccountGroupRepository {

  /** 그룹 변경 직렬화 잠금 classId — 2-인자 pg_advisory_xact_lock(classId, tenantId). 에이전트 그룹(2916)과 다른 값. */
  private static final int GROUP_LOCK_CLASS = 2905;

  private final DSLContext dsl;

  /** 순서대로 모든 그룹. */
  public List<AgentAccountGroupResponse> list(long tenantId) {
    return dsl.select(
            AGENT_ACCOUNT_GROUP.ID, AGENT_ACCOUNT_GROUP.NAME, AGENT_ACCOUNT_GROUP.SORT_ORDER)
        .from(AGENT_ACCOUNT_GROUP)
        .where(AGENT_ACCOUNT_GROUP.TENANT_ID.eq(tenantId))
        .orderBy(AGENT_ACCOUNT_GROUP.SORT_ORDER, AGENT_ACCOUNT_GROUP.ID)
        .fetch(r -> new AgentAccountGroupResponse(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 이 워크스페이스의 그룹 변경을 트랜잭션 끝까지 직렬화하고 그룹 id 를 id 순으로 돌려준다. 그룹이 하나도 없을 때의 동시 생성도 막으려고 행 잠금만이 아니라
   * 어드바이저리 잠금을 함께 건다(만들기가 맨 끝 순서를 계산하므로). 잠금 순서는 늘 계정 행(AgentAccountRepository.lockActiveIds) →
   * 그룹이다.
   */
  public List<Long> lockGroups(long tenantId) {
    dsl.execute("select pg_advisory_xact_lock(?, ?)", GROUP_LOCK_CLASS, (int) tenantId);
    return dsl.select(AGENT_ACCOUNT_GROUP.ID)
        .from(AGENT_ACCOUNT_GROUP)
        .where(AGENT_ACCOUNT_GROUP.TENANT_ID.eq(tenantId))
        .orderBy(AGENT_ACCOUNT_GROUP.ID)
        .forUpdate()
        .fetch(AGENT_ACCOUNT_GROUP.ID);
  }

  /** 그룹 한 건 — 이 워크스페이스에 없으면 비어 있다. */
  public Optional<AgentAccountGroupResponse> find(long tenantId, long id) {
    return dsl.select(
            AGENT_ACCOUNT_GROUP.ID, AGENT_ACCOUNT_GROUP.NAME, AGENT_ACCOUNT_GROUP.SORT_ORDER)
        .from(AGENT_ACCOUNT_GROUP)
        .where(AGENT_ACCOUNT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_ACCOUNT_GROUP.ID.eq(id)))
        .fetchOptional(r -> new AgentAccountGroupResponse(r.value1(), r.value2(), r.value3()));
  }

  /** 이름(대소문자 무시)이 이미 쓰이는가. excludeId 는 자기 자신(이름 바꾸기)을 뺄 때 쓴다. */
  public boolean nameExists(long tenantId, String name, Long excludeId) {
    // lower(name) = lower(?) — 유일 인덱스(tenant_id, lower(name))와 같은 비교. ILIKE 는 _ 와 % 를 와일드카드로 읽어 쓰지
    // 않는다.
    var cond =
        AGENT_ACCOUNT_GROUP
            .TENANT_ID
            .eq(tenantId)
            .and(DSL.lower(AGENT_ACCOUNT_GROUP.NAME).eq(DSL.lower(name)));
    if (excludeId != null) cond = cond.and(AGENT_ACCOUNT_GROUP.ID.ne(excludeId));
    return dsl.fetchExists(dsl.selectOne().from(AGENT_ACCOUNT_GROUP).where(cond));
  }

  /** 맨 끝 순서로 그룹을 만든다(호출자가 lockGroups 를 잡은 상태). */
  public AgentAccountGroupResponse insert(long tenantId, String name) {
    long next =
        dsl.select(DSL.coalesce(DSL.max(AGENT_ACCOUNT_GROUP.SORT_ORDER), -1L))
                .from(AGENT_ACCOUNT_GROUP)
                .where(AGENT_ACCOUNT_GROUP.TENANT_ID.eq(tenantId))
                .fetchOne(0, Long.class)
            + 1;
    long id =
        dsl.insertInto(AGENT_ACCOUNT_GROUP)
            .set(AGENT_ACCOUNT_GROUP.TENANT_ID, tenantId)
            .set(AGENT_ACCOUNT_GROUP.NAME, name)
            .set(AGENT_ACCOUNT_GROUP.SORT_ORDER, next)
            .returning(AGENT_ACCOUNT_GROUP.ID)
            .fetchOne()
            .getId();
    return new AgentAccountGroupResponse(id, name, next);
  }

  /**
   * 그룹 소속 계정을 「그룹 없음」 맨 끝으로 옮기고 id 목록(옛 순서)을 돌려준다. 계정 전체의 sort_order 최댓값 뒤로 옛 상대 순서 그대로 다시 매겨, 지운 뒤
   * 그룹 없음 줄의 기존 계정 다음에 이어 붙고 다른 그룹의 순서는 건드리지 않는다. 순서가 아직 없는(NULL) 계정은 호출자가 먼저 {@code
   * AgentAccountRepository.materializeMissingSortOrders()} 로 채워 둔다. 폐기된 계정은 옮기지 않는다(그룹 삭제의 SET NULL
   * 이 소속만 뗀다). 호출자가 계정·그룹 잠금을 잡은 상태.
   */
  public List<Long> moveMembersToUngroupedEnd(long tenantId, long groupId) {
    List<Long> members =
        dsl.select(AGENT_ACCOUNT.ID)
            .from(AGENT_ACCOUNT)
            .where(
                AGENT_ACCOUNT
                    .TENANT_ID
                    .eq(tenantId)
                    .and(AGENT_ACCOUNT.GROUP_ID.eq(groupId))
                    .and(AGENT_ACCOUNT.REVOKED_AT.isNull()))
            .orderBy(AGENT_ACCOUNT.SORT_ORDER.asc().nullsLast(), AGENT_ACCOUNT.ID)
            .fetch(AGENT_ACCOUNT.ID);
    if (members.isEmpty()) return members;
    // 한 문장: 옛 순서(sort_order, id)의 순번을 매겨 전체 최댓값 뒤로 다시 잇고 그룹을 뗀다. updated_at 은 건드리지 않는다(순서 저장과 같다).
    dsl.execute(
        """
        update agent_account a
           set group_id = null,
               sort_order = (select coalesce(max(sort_order), 0) from agent_account
                              where tenant_id = ? and revoked_at is null) + m.rn
          from (select id, row_number() over (order by sort_order, id) as rn
                  from agent_account
                 where tenant_id = ? and group_id = ? and revoked_at is null) m
         where a.id = m.id
        """,
        tenantId,
        tenantId,
        groupId);
    return members;
  }

  /** 그룹 행을 지운다(남은 계정 소속은 FK 의 SET NULL 이 뗀다). */
  public void delete(long tenantId, long id) {
    dsl.deleteFrom(AGENT_ACCOUNT_GROUP)
        .where(AGENT_ACCOUNT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_ACCOUNT_GROUP.ID.eq(id)))
        .execute();
  }

  /** 이름을 바꾼다. */
  public void rename(long tenantId, long id, String name) {
    dsl.update(AGENT_ACCOUNT_GROUP)
        .set(AGENT_ACCOUNT_GROUP.NAME, name)
        .where(AGENT_ACCOUNT_GROUP.TENANT_ID.eq(tenantId).and(AGENT_ACCOUNT_GROUP.ID.eq(id)))
        .execute();
  }

  /** 그룹 순서를 요청 순서(0 부터)로 저장한다. */
  public void applyOrder(long tenantId, List<Long> orderedIds) {
    if (orderedIds.isEmpty()) return;
    // 한 문장: unnest ... with ordinality 로 (id, 순번)을 만들어 한꺼번에 갱신한다
    dsl.execute(
        """
        update agent_account_group g
           set sort_order = v.ord - 1
          from unnest(?::bigint[]) with ordinality as v(id, ord)
         where g.tenant_id = ? and g.id = v.id
        """,
        orderedIds.toArray(new Long[0]),
        tenantId);
  }
}
