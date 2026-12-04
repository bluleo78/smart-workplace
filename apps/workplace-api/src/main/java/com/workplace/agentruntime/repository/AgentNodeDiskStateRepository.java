package com.workplace.agentruntime.repository;

import static com.workplace.jooq.Tables.AGENT_NODE_DISK_STATE;

import java.time.OffsetDateTime;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * 실행 위치·노드별 디스크 상태(agent_node_disk_state, WP-2361) 저장소 — 마지막 측정과 관리자 알림을 마지막으로 보낸 시각을 둔다. 테넌트 테이블이라
 * RLS 가 요청 테넌트의 행만 보인다.
 */
@Repository
@RequiredArgsConstructor
public class AgentNodeDiskStateRepository {

  private final DSLContext dsl;

  /**
   * 한 노드의 상태 행.
   *
   * @param lastState 마지막 측정 상태(OK·OVER) — 압박 항목만 온 노드는 null
   * @param overNotifiedAt 넘음 알림을 마지막으로 보낸 때(해소되면 null)
   * @param pressureNotifiedAt 압박 알림을 마지막으로 보낸 때
   */
  public record State(
      long tenantId,
      long locationId,
      String nodeName,
      String lastState,
      Integer lastUsedPercent,
      Long lastAvailableBytes,
      OffsetDateTime lastReportedAt,
      OffsetDateTime overNotifiedAt,
      OffsetDateTime pressureNotifiedAt) {

    /** 측정 항목(OK·OVER)으로 마지막 측정 칸을 바꾼 사본 — 압박 알림 시각은 그대로 둔다. */
    public State withMeasurement(
        String state,
        Integer usedPercent,
        Long availableBytes,
        OffsetDateTime reportedAt,
        OffsetDateTime newOverNotifiedAt) {
      return new State(
          tenantId,
          locationId,
          nodeName,
          state,
          usedPercent,
          availableBytes,
          reportedAt,
          newOverNotifiedAt,
          pressureNotifiedAt);
    }

    /** 압박 알림 시각만 바꾼 사본 — 측정 칸·넘음 알림 시각은 그대로 둔다. */
    public State withPressureNotifiedAt(OffsetDateTime newPressureNotifiedAt) {
      return new State(
          tenantId,
          locationId,
          nodeName,
          lastState,
          lastUsedPercent,
          lastAvailableBytes,
          lastReportedAt,
          overNotifiedAt,
          newPressureNotifiedAt);
    }
  }

  /**
   * 위치·노드의 상태 행을 잠그고 읽는다 — 없으면 빈 행을 먼저 넣고(ON CONFLICT DO NOTHING) {@code SELECT … FOR UPDATE} 로
   * 잠근다. 같은 노드의 관찰 보고가 겹쳐 와도 뒤 요청은 앞 요청의 트랜잭션이 끝날 때까지 기다렸다가 앞이 적은 알림 시각을 읽어, 둘 다 「알릴 때」로 판정해 두 번
   * 알리는 일이 없다. 처음 보는 노드도 빈 행을 넣어 잠글 대상을 만든다(그냥 읽기만 하면 둘 다 「없음」을 보고 둘 다 알린다). 부르는 쪽 트랜잭션 안에서만 쓴다.
   */
  public State lockOrCreate(long tenantId, long locationId, String nodeName) {
    dsl.insertInto(AGENT_NODE_DISK_STATE)
        .set(AGENT_NODE_DISK_STATE.TENANT_ID, tenantId)
        .set(AGENT_NODE_DISK_STATE.LOCATION_ID, locationId)
        .set(AGENT_NODE_DISK_STATE.NODE_NAME, nodeName)
        .onConflictDoNothing()
        .execute();
    return dsl.selectFrom(AGENT_NODE_DISK_STATE)
        .where(AGENT_NODE_DISK_STATE.LOCATION_ID.eq(locationId))
        .and(AGENT_NODE_DISK_STATE.NODE_NAME.eq(nodeName))
        .forUpdate()
        .fetchSingle(
            r ->
                new State(
                    r.getTenantId(),
                    r.getLocationId(),
                    r.getNodeName(),
                    r.getLastState(),
                    r.getLastUsedPercent(),
                    r.getLastAvailableBytes(),
                    r.getLastReportedAt(),
                    r.getOverNotifiedAt(),
                    r.getPressureNotifiedAt()));
  }

  /** 상태 행 전체를 쓴다(없으면 넣고, 있으면 모든 칸을 덮어쓴다) — 같은 노드 보고가 겹쳐 와도 기본 키 충돌 없이 마지막 쓰기가 남는다. */
  public void save(State s) {
    dsl.insertInto(AGENT_NODE_DISK_STATE)
        .set(AGENT_NODE_DISK_STATE.TENANT_ID, s.tenantId())
        .set(AGENT_NODE_DISK_STATE.LOCATION_ID, s.locationId())
        .set(AGENT_NODE_DISK_STATE.NODE_NAME, s.nodeName())
        .set(AGENT_NODE_DISK_STATE.LAST_STATE, s.lastState())
        .set(AGENT_NODE_DISK_STATE.LAST_USED_PERCENT, s.lastUsedPercent())
        .set(AGENT_NODE_DISK_STATE.LAST_AVAILABLE_BYTES, s.lastAvailableBytes())
        .set(AGENT_NODE_DISK_STATE.LAST_REPORTED_AT, s.lastReportedAt())
        .set(AGENT_NODE_DISK_STATE.OVER_NOTIFIED_AT, s.overNotifiedAt())
        .set(AGENT_NODE_DISK_STATE.PRESSURE_NOTIFIED_AT, s.pressureNotifiedAt())
        .onConflict(AGENT_NODE_DISK_STATE.LOCATION_ID, AGENT_NODE_DISK_STATE.NODE_NAME)
        .doUpdate()
        .set(AGENT_NODE_DISK_STATE.LAST_STATE, s.lastState())
        .set(AGENT_NODE_DISK_STATE.LAST_USED_PERCENT, s.lastUsedPercent())
        .set(AGENT_NODE_DISK_STATE.LAST_AVAILABLE_BYTES, s.lastAvailableBytes())
        .set(AGENT_NODE_DISK_STATE.LAST_REPORTED_AT, s.lastReportedAt())
        .set(AGENT_NODE_DISK_STATE.OVER_NOTIFIED_AT, s.overNotifiedAt())
        .set(AGENT_NODE_DISK_STATE.PRESSURE_NOTIFIED_AT, s.pressureNotifiedAt())
        .execute();
  }
}
