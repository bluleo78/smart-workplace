package com.workplace.issue.workflow.repository;

import static com.workplace.jooq.Tables.WORKFLOW_ASSIGNMENT;

import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * 워크플로우 담당 지정(workflow_assignment) 저장소(WP-2230). 역할 키(ROLE)·노드 키(NODE)별로 맡는 사용자를 읽고 바꾼다. 테넌트 격리는
 * RLS 와 tenant_id GUC 기본값이 맡으므로 tenant_id 를 넣지 않는다. 트랜잭션·권한 확인은 부르는 쪽(서비스) 몫이다.
 */
@Repository
@RequiredArgsConstructor
public class WorkflowAssignmentRepository {

  /** 지정 한 건(종류·키·사용자). */
  public record Row(String kind, String key, long userId) {}

  /** keepOld 이름 바꾸기가 남긴 옛 키 행 표시(V360). */
  private static final org.jooq.Field<Boolean> RETIRED_BY_RENAME =
      org.jooq.impl.DSL.field(
          org.jooq.impl.DSL.name("workflow_assignment", "retired_by_rename"), Boolean.class);

  private final DSLContext dsl;

  /** 정의의 역할별 담당 사용자 id(키 → 집합). 지정이 없는 역할은 담기지 않는다. */
  public Map<String, Set<Long>> roleUserIds(long workflowId) {
    return byKind(workflowId, "ROLE");
  }

  /**
   * 모델이 쓰지 않는 키의 지정 행을 지운다 — 게시 때 keepOld 로 남긴 옛 키 행의 정리(WP-2230). 지운 행 수를 돌려준다.
   *
   * @param roleKeys 게시 모델의 역할 키(이 밖의 ROLE 행을 지운다)
   * @param nodeKeys 게시 모델의 노드 키(이 밖의 NODE 행을 지운다)
   */
  public int deleteUnusedKeys(long workflowId, Set<String> roleKeys, Set<String> nodeKeys) {
    // keepOld 가 표시한 옛 키 행만 지운다 — YAML 에서 키를 그냥 지운 매핑은 남겨 UNUSED 로 조회되게 한다.
    var base = WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId).and(RETIRED_BY_RENAME.isTrue());
    var unusedRole = WORKFLOW_ASSIGNMENT.KIND.eq("ROLE");
    var unusedNode = WORKFLOW_ASSIGNMENT.KIND.eq("NODE");
    if (!roleKeys.isEmpty()) {
      unusedRole = unusedRole.and(WORKFLOW_ASSIGNMENT.KEY.notIn(roleKeys));
    }
    if (!nodeKeys.isEmpty()) {
      unusedNode = unusedNode.and(WORKFLOW_ASSIGNMENT.KEY.notIn(nodeKeys));
    }
    return dsl.deleteFrom(WORKFLOW_ASSIGNMENT).where(base.and(unusedRole.or(unusedNode))).execute();
  }

  /** 정의의 노드별 담당 사용자 id(키 → 집합). */
  public Map<String, Set<Long>> nodeUserIds(long workflowId) {
    return byKind(workflowId, "NODE");
  }

  /** 여러 정의의 역할별 담당(정의 id → 키 → 집합)을 한 번에 읽는다. 지정이 없는 정의는 담기지 않는다. */
  public Map<Long, Map<String, Set<Long>>> roleUserIds(Collection<Long> workflowIds) {
    return byKind(workflowIds, "ROLE");
  }

  /** 여러 정의의 노드별 담당(정의 id → 키 → 집합)을 한 번에 읽는다. */
  public Map<Long, Map<String, Set<Long>>> nodeUserIds(Collection<Long> workflowIds) {
    return byKind(workflowIds, "NODE");
  }

  /** 정의 목록의 한 종류 지정을 쿼리 한 번으로 읽는다(정의마다 읽는 N+1 을 피한다). */
  private Map<Long, Map<String, Set<Long>>> byKind(Collection<Long> workflowIds, String kind) {
    Map<Long, Map<String, Set<Long>>> out = new HashMap<>();
    if (workflowIds == null || workflowIds.isEmpty()) {
      return out;
    }
    dsl.select(
            WORKFLOW_ASSIGNMENT.WORKFLOW_ID, WORKFLOW_ASSIGNMENT.KEY, WORKFLOW_ASSIGNMENT.USER_ID)
        .from(WORKFLOW_ASSIGNMENT)
        .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.in(workflowIds))
        .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
        .forEach(
            r ->
                out.computeIfAbsent(r.value1(), k -> new HashMap<>())
                    .computeIfAbsent(r.value2(), k -> new HashSet<>())
                    .add(r.value3()));
    return out;
  }

  /** 한 정의의 한 종류 지정 — 여러 정의 읽기와 같은 구현을 쓴다. */
  private Map<String, Set<Long>> byKind(long workflowId, String kind) {
    return byKind(List.of(workflowId), kind).getOrDefault(workflowId, new HashMap<>());
  }

  /** 정의의 모든 지정(종류·키·사용자 순). */
  public List<Row> listAll(long workflowId) {
    return dsl.select(
            WORKFLOW_ASSIGNMENT.KIND, WORKFLOW_ASSIGNMENT.KEY, WORKFLOW_ASSIGNMENT.USER_ID)
        .from(WORKFLOW_ASSIGNMENT)
        .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId))
        .orderBy(WORKFLOW_ASSIGNMENT.KIND, WORKFLOW_ASSIGNMENT.KEY, WORKFLOW_ASSIGNMENT.USER_ID)
        .fetch(r -> new Row(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 한 키의 담당을 주어진 사용자들로 통째로 바꾼다. 중복 id 는 한 번만 담고, 같은 값으로 다시 불러도 결과가 같다(멱등). 빈 목록이면 그 키의 지정이 모두 사라진다.
   * 부르는 쪽이 정의를 잠그고(lockById) 부르는 것을 전제로 한다.
   */
  public void replace(long workflowId, String kind, String key, Collection<Long> userIds) {
    Set<Long> wanted = new LinkedHashSet<>(userIds);
    dsl.deleteFrom(WORKFLOW_ASSIGNMENT)
        .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId))
        .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
        .and(WORKFLOW_ASSIGNMENT.KEY.eq(key))
        .execute();
    for (Long uid : wanted) {
      dsl.insertInto(WORKFLOW_ASSIGNMENT)
          .set(WORKFLOW_ASSIGNMENT.WORKFLOW_ID, workflowId)
          .set(WORKFLOW_ASSIGNMENT.KIND, kind)
          .set(WORKFLOW_ASSIGNMENT.KEY, key)
          .set(WORKFLOW_ASSIGNMENT.USER_ID, uid)
          .onConflictDoNothing()
          .execute();
    }
  }

  /**
   * 키 이름을 바꿔 지정을 옮긴다(YAML 에서 역할·노드 키를 바꿀 때). 옮긴(복사한) 행 수를 돌려준다. 새 키에 이미 지정이 있으면 섞이지 않도록
   * IllegalStateException 을 던진다.
   *
   * @param keepOld true 면 옛 키 행을 남기고 새 키로 복사한다 — 활성 게시본이 옛 키를 아직 읽는 동안(게시 전)의 초안 저장에 쓴다
   */
  public int renameKey(
      long workflowId, String kind, String oldKey, String newKey, boolean keepOld) {
    // 옮길 행이 없으면 할 일이 없다 — 새 키에 지정이 있어도 아무것도 섞이지 않으므로 거절하지 않는다.
    boolean hasSource =
        dsl.fetchExists(
            WORKFLOW_ASSIGNMENT,
            WORKFLOW_ASSIGNMENT
                .WORKFLOW_ID
                .eq(workflowId)
                .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
                .and(WORKFLOW_ASSIGNMENT.KEY.eq(oldKey)));
    if (!hasSource) {
      return 0;
    }
    boolean taken =
        dsl.fetchExists(
            WORKFLOW_ASSIGNMENT,
            WORKFLOW_ASSIGNMENT
                .WORKFLOW_ID
                .eq(workflowId)
                .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
                .and(WORKFLOW_ASSIGNMENT.KEY.eq(newKey)));
    if (taken) {
      throw new IllegalStateException("이미 지정이 있는 키로는 바꿀 수 없다: " + kind + "/" + newKey);
    }
    if (keepOld) {
      // 옛 키 행은 게시 전까지 활성 게시본이 읽으므로 남기되, 게시 뒤 정리 대상으로 표시한다.
      dsl.update(WORKFLOW_ASSIGNMENT)
          .set(RETIRED_BY_RENAME, true)
          .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId))
          .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
          .and(WORKFLOW_ASSIGNMENT.KEY.eq(oldKey))
          .execute();
      return dsl.insertInto(
              WORKFLOW_ASSIGNMENT,
              WORKFLOW_ASSIGNMENT.WORKFLOW_ID,
              WORKFLOW_ASSIGNMENT.KIND,
              WORKFLOW_ASSIGNMENT.KEY,
              WORKFLOW_ASSIGNMENT.USER_ID)
          .select(
              dsl.select(
                      WORKFLOW_ASSIGNMENT.WORKFLOW_ID,
                      WORKFLOW_ASSIGNMENT.KIND,
                      org.jooq.impl.DSL.inline(newKey),
                      WORKFLOW_ASSIGNMENT.USER_ID)
                  .from(WORKFLOW_ASSIGNMENT)
                  .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId))
                  .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
                  .and(WORKFLOW_ASSIGNMENT.KEY.eq(oldKey)))
          .onConflictDoNothing()
          .execute();
    }
    return dsl.update(WORKFLOW_ASSIGNMENT)
        .set(WORKFLOW_ASSIGNMENT.KEY, newKey)
        .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId))
        .and(WORKFLOW_ASSIGNMENT.KIND.eq(kind))
        .and(WORKFLOW_ASSIGNMENT.KEY.eq(oldKey))
        .execute();
  }
}
