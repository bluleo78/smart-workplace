package com.workplace.agentaccount.probe;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_MODEL_PROBE;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.Record;
import org.jooq.SelectOnConditionStep;
import org.jooq.Sequence;
import org.jooq.impl.DSL;
import org.jooq.impl.SQLDataType;
import org.springframework.stereotype.Repository;

/**
 * Gemini 계정 모델 목록 받기 행(agent_account_model_probe) 리포지토리(WP-3014). 모델 목록 JSON 은 서비스가 만들고 읽는다 — 여기서는
 * 문자열로만 주고받는다. 테넌트 격리는 RLS + tenant_id GUC 기본값으로 보장된다(애플리케이션은 tenant_id 를 넣지 않는다).
 */
@Repository
@RequiredArgsConstructor
public class ModelProbeRepository {

  static final String PENDING = "PENDING";
  static final String READY = "READY";
  static final String FAILED = "FAILED";

  /** 받기 행 id 시퀀스(BIGSERIAL) — 다시 받기 때 id 를 새로 뽑는다({@link #resetUnlessPending}). */
  private static final Sequence<Long> ID_SEQ =
      DSL.sequence(DSL.name("agent_account_model_probe_id_seq"), SQLDataType.BIGINT);

  private final DSLContext dsl;

  /**
   * 받기 행을 넣는다 — 같은 secret_version 의 행이 이미 있으면 아무것도 하지 않는다(요청이 두 번 와도 한 행). 넣었으면 true.
   *
   * @param finishedAt 바로 끝난 행(위치 없음 FAILED)이면 그 시각, PENDING 이면 null
   */
  public boolean insertIfAbsent(
      long accountId,
      long secretVersion,
      Long locationId,
      String status,
      String failReason,
      OffsetDateTime finishedAt) {
    return dsl.insertInto(AGENT_ACCOUNT_MODEL_PROBE)
            .set(AGENT_ACCOUNT_MODEL_PROBE.ACCOUNT_ID, accountId)
            .set(AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION, secretVersion)
            .set(AGENT_ACCOUNT_MODEL_PROBE.LOCATION_ID, locationId)
            .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, status)
            .set(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON, failReason)
            .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, finishedAt)
            .onConflict(
                AGENT_ACCOUNT_MODEL_PROBE.TENANT_ID, AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION)
            .doNothing()
            .execute()
        == 1;
  }

  /**
   * 받기 행 + 그 계정 — 계정이 폐기되지 않았고 행이 계정의 <b>현재</b> secret_version 인 것만(원문이 바뀌기 전 버전의 행은 보이지 않는다). 조회 두
   * 곳이 같은 조건을 쓰도록 JOIN 을 한 곳에 둔다.
   */
  private SelectOnConditionStep<Record> selectCurrent() {
    return dsl.select(AGENT_ACCOUNT_MODEL_PROBE.fields())
        .from(AGENT_ACCOUNT_MODEL_PROBE)
        .join(AGENT_ACCOUNT)
        .on(
            AGENT_ACCOUNT
                .ID
                .eq(AGENT_ACCOUNT_MODEL_PROBE.ACCOUNT_ID)
                .and(AGENT_ACCOUNT.SECRET_VERSION.eq(AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION))
                .and(AGENT_ACCOUNT.REVOKED_AT.isNull()));
  }

  /** 계정의 현재 secret_version 의 받기 행 — 원문이 바뀌기 전 버전의 행은 보이지 않는다. 폐기된 계정은 없다. */
  public Optional<ModelProbeRow> findCurrent(long accountId) {
    return selectCurrent().where(AGENT_ACCOUNT.ID.eq(accountId)).fetchOptional(this::map);
  }

  /** id 로 받기 행 한 건 — 위치·상태 판단은 호출자가 한다(RLS 로 테넌트는 이미 갇힌다). */
  public Optional<ModelProbeRow> findById(long probeId) {
    return dsl.select(AGENT_ACCOUNT_MODEL_PROBE.fields())
        .from(AGENT_ACCOUNT_MODEL_PROBE)
        .where(AGENT_ACCOUNT_MODEL_PROBE.ID.eq(probeId))
        .fetchOptional(this::map);
  }

  /**
   * 그 위치에 맡겨진 유효 PENDING — {@code requestedAfter} 이후에 요청됐고(만료 전), 계정이 폐기되지 않았으며 아직 그 secret_version
   * 인 행만. runner 가 낡은 원문 버전의 받기를 돌리지 않게 한다. 오래된 요청부터.
   */
  public List<ModelProbeRow> findValidPendingAt(long locationId, OffsetDateTime requestedAfter) {
    return selectCurrent()
        .where(AGENT_ACCOUNT_MODEL_PROBE.LOCATION_ID.eq(locationId))
        .and(AGENT_ACCOUNT_MODEL_PROBE.STATUS.eq(PENDING))
        .and(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT.gt(requestedAfter))
        .orderBy(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, AGENT_ACCOUNT_MODEL_PROBE.ID)
        .fetch(this::map);
  }

  /**
   * PENDING 이고 {@code requestedAfter} 이후에 요청된(= 만료 전) 행만 끝낸다 — READY(목록)/FAILED(사유). 그 밖의 행(이미 끝났거나
   * 만료)이면 0행이라 늦게 온 결과가 끝난 행을 덮지 않는다. 쓴 행 수.
   */
  public int finishIfPending(
      long probeId,
      OffsetDateTime requestedAfter,
      String status,
      String modelsJson,
      String failReason,
      OffsetDateTime now) {
    return dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, status)
        .set(
            AGENT_ACCOUNT_MODEL_PROBE.MODELS, modelsJson == null ? null : JSONB.valueOf(modelsJson))
        .set(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON, failReason)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, now)
        .where(AGENT_ACCOUNT_MODEL_PROBE.ID.eq(probeId))
        .and(AGENT_ACCOUNT_MODEL_PROBE.STATUS.eq(PENDING))
        .and(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT.gt(requestedAfter))
        .execute();
  }

  /** PENDING 인 행만 FAILED 로 쓴다(시간 초과 반영) — 그 사이 결과가 먼저 왔으면 0행. 쓴 행 수. */
  public int failIfPending(long probeId, String failReason, OffsetDateTime now) {
    return dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, FAILED)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON, failReason)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, now)
        .where(AGENT_ACCOUNT_MODEL_PROBE.ID.eq(probeId))
        .and(AGENT_ACCOUNT_MODEL_PROBE.STATUS.eq(PENDING))
        .execute();
  }

  /**
   * (계정, secret_version) 의 행을 READY·목록으로 만든다 — 행이 없으면 넣고, 있으면(PENDING·FAILED·READY 무엇이든) 덮는다. Pod 가
   * 보고한 목록은 받기보다 실제 값에 가깝다(가장 최근 것이 이긴다).
   */
  public void upsertReady(
      long accountId, long secretVersion, String modelsJson, OffsetDateTime now) {
    JSONB models = JSONB.valueOf(modelsJson);
    dsl.insertInto(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.ACCOUNT_ID, accountId)
        .set(AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION, secretVersion)
        .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, READY)
        .set(AGENT_ACCOUNT_MODEL_PROBE.MODELS, models)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, now)
        .onConflict(AGENT_ACCOUNT_MODEL_PROBE.TENANT_ID, AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION)
        .doUpdate()
        .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, READY)
        .set(AGENT_ACCOUNT_MODEL_PROBE.MODELS, models)
        .setNull(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, now)
        // 이미 READY 이고 목록도 같으면 덮지 않는다 — Pod 가 같은 목록을 주기적으로 보고해도 매번 행을 쓰지 않게.
        .where(
            AGENT_ACCOUNT_MODEL_PROBE
                .STATUS
                .ne(READY)
                .or(AGENT_ACCOUNT_MODEL_PROBE.MODELS.isDistinctFrom(models)))
        .execute();
  }

  /**
   * (계정, secret_version) 의 행을 다시 받기 상태로 되돌린다 — 행이 없으면 넣고, 있으면
   * status·location·requested_at=now·목록/사유/끝난 시각 비움으로 덮는다. 단 <b>유효한 PENDING</b>({@code
   * requestedAfter} 이후에 요청된 PENDING)이면 덮지 않는다(0행) — 동시에 두 번 눌러도 한 번만 걸린다.
   *
   * <p>덮을 때 id 도 새로 뽑는다 — runner 는 받기 id 로 Pod·Secret 이름({@code model-probe-<id>})을 짓고 결과도 그 id 로
   * 올린다. 같은 id 를 다시 쓰면 다른 위치로 다시 고른 받기가 옛 위치의 리소스와 이름이 겹치고, 같은 위치에 남은 옛 Pod 의 결과가 새 요청의 결과로 올라간다. 새
   * id 면 옛 id 는 요청 목록에서 사라져 runner 가 그 리소스를 치우고, 늦게 온 옛 결과는 맞는 행이 없어 버려진다.
   *
   * @param status 위치를 골랐으면 PENDING, 못 골랐으면 FAILED(이때 failReason·finishedAt 을 함께 준다)
   * @return 쓴 행 수(막혔으면 0)
   */
  public int resetUnlessPending(
      long accountId,
      long secretVersion,
      Long locationId,
      String status,
      String failReason,
      OffsetDateTime finishedAt,
      OffsetDateTime requestedAfter) {
    OffsetDateTime now = OffsetDateTime.now();
    return dsl.insertInto(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.ACCOUNT_ID, accountId)
        .set(AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION, secretVersion)
        .set(AGENT_ACCOUNT_MODEL_PROBE.LOCATION_ID, locationId)
        .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, status)
        .set(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, now)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON, failReason)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, finishedAt)
        .onConflict(AGENT_ACCOUNT_MODEL_PROBE.TENANT_ID, AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION)
        .doUpdate()
        .set(AGENT_ACCOUNT_MODEL_PROBE.ID, ID_SEQ.nextval())
        .set(AGENT_ACCOUNT_MODEL_PROBE.LOCATION_ID, locationId)
        .set(AGENT_ACCOUNT_MODEL_PROBE.STATUS, status)
        .set(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, now)
        .setNull(AGENT_ACCOUNT_MODEL_PROBE.MODELS)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON, failReason)
        .set(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT, finishedAt)
        .where(
            AGENT_ACCOUNT_MODEL_PROBE
                .STATUS
                .ne(PENDING)
                .or(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT.le(requestedAfter)))
        .execute();
  }

  private ModelProbeRow map(Record r) {
    JSONB models = r.get(AGENT_ACCOUNT_MODEL_PROBE.MODELS);
    return new ModelProbeRow(
        r.get(AGENT_ACCOUNT_MODEL_PROBE.ID),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.ACCOUNT_ID),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.SECRET_VERSION),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.LOCATION_ID),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.STATUS),
        models == null ? null : models.data(),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.FAIL_REASON),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT),
        r.get(AGENT_ACCOUNT_MODEL_PROBE.FINISHED_AT));
  }
}
