package com.workplace.wiki.recording.minutes;

import static com.workplace.jooq.Tables.WIKI_MINUTES_JOB;
import static com.workplace.jooq.Tables.WIKI_PAGE;

import com.workplace.jooq.tables.records.WikiMinutesJobRecord;
import com.workplace.wiki.recording.dto.MinutesStatus;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.JSONB;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * wiki_minutes_job 접근(WP-3233). 테넌트 GUC 가 주입된 트랜잭션 안에서 불러야 한다(RLS). 선점 시각은 여러 파드의 시계 차이를 피하려고 DB
 * 시계로 쓰고 비교한다(WikiRecordingRepository 와 같다). items·fact_lines 는 JSON 문자열 그대로 주고받는다 — 모양은 서비스가 안다.
 */
@Repository
@RequiredArgsConstructor
class MinutesJobRepository {

  private static final List<String> ACTIVE =
      List.of(MinutesStatus.RUNNING.name(), MinutesStatus.GENERATED.name());

  /** 본문에 영향을 준(줄) 작업 상태 — 넣었거나 아직 도는 것. */
  private static final List<String> IN_EFFECT =
      List.of(
          MinutesStatus.APPLIED.name(),
          MinutesStatus.RUNNING.name(),
          MinutesStatus.GENERATED.name());

  /**
   * 결과를 모르고 끝난 넣기의 실패 코드 — 동기화 서버가 병합한 뒤 응답만 잃었을 수 있다. 두 본문이 남아 있으면(넣기까지 갔으면) 본문을 바꿨을 수 있는 작업으로
   * 센다({@link #UNKNOWN_OUTCOME_FAILURE}·{@link #inEffect}).
   *
   * <p>넣기 단계에 새 실패 코드를 더할 때는 여기를 본다 — 그 실패가 「동기화 서버가 병합만 하고 응답을 잃었을 수 있는」 것이면 이 목록에 넣어야 앞 작업의 되돌리기가
   * 그 회의록 아래에서 거꾸로 병합하지 않는다.
   */
  private static final List<String> UNKNOWN_OUTCOME =
      List.of(MinutesService.APPLY_FAILED, MinutesService.COLLAB_UNAVAILABLE);

  /**
   * 결과를 모르고 끝난 실패 — FAILED 이고 실패 코드가 {@link #UNKNOWN_OUTCOME} 이고 넣을 본문이 남아 있다. SQL 쪽 판정은 이것 하나, 자바
   * 쪽은 {@link #inEffect} 하나 — 둘은 같은 규칙이다.
   */
  private static final Condition UNKNOWN_OUTCOME_FAILURE =
      WIKI_MINUTES_JOB
          .STATUS
          .eq(MinutesStatus.FAILED.name())
          .and(WIKI_MINUTES_JOB.ERROR_CODE.in(UNKNOWN_OUTCOME))
          .and(WIKI_MINUTES_JOB.NEW_BODY.isNotNull());

  /** 본문에 영향을 줬거나(넣음·도는 중) 줬을 수 있는(결과를 모르는 실패) 작업 — {@link #findLatestInEffect} 의 조건. */
  private static final Condition IN_EFFECT_OR_UNKNOWN =
      WIKI_MINUTES_JOB.STATUS.in(IN_EFFECT).or(UNKNOWN_OUTCOME_FAILURE);

  private final DSLContext dsl;

  /**
   * 작업이 본문에 영향을 줬거나 줬을 수 있는지 — {@link #findLatestInEffect} 의 조건({@link #IN_EFFECT_OR_UNKNOWN})을 이미
   * 읽은 행에 그대로 적용한다. 최근 작업이 이것이면 되돌리기 비교 대상을 다시 조회하지 않아도 된다.
   */
  static boolean inEffect(Job job) {
    if (IN_EFFECT.contains(job.status().name())) {
      return true;
    }
    return job.status() == MinutesStatus.FAILED
        && UNKNOWN_OUTCOME.contains(job.errorCode())
        && job.newBody() != null;
  }

  /**
   * 되돌리기 판정에 쓰는 작업 요약 — 본문·항목 JSON 을 싣지 않는다(상태 조회마다 큰 본문을 읽지 않게).
   *
   * @param bodiesKept 기준본·새 본문이 둘 다 남아 있는지(비웠으면 되돌릴 수 없다)
   */
  record JobSummary(long id, MinutesStatus status, long requestedBy, boolean bodiesKept) {

    /** 이미 읽은 행의 요약. */
    static JobSummary of(Job job) {
      return new JobSummary(
          job.id(),
          job.status(),
          job.requestedBy(),
          job.baseBody() != null && job.newBody() != null);
    }
  }

  /** wiki_minutes_job 한 행. */
  record Job(
      long id,
      long pageId,
      long requestedBy,
      MinutesBody.Mode mode,
      MinutesStatus status,
      List<Long> recordingIds,
      String itemsJson,
      String baseBody,
      String newBody,
      String errorCode,
      int attempts,
      OffsetDateTime leaseUntil) {}

  /**
   * 진행 중(RUNNING) 작업을 만든다. 노트에 진행 중 작업이 이미 있으면(부분 유일 인덱스 ux_wiki_minutes_job_active) 만들지 않고 빈 값 —
   * 동시에 눌러도 작업은 하나다. 다른 트랜잭션이 막 넣은 행과 부딪히면 그 커밋을 기다린 뒤 빈 값이 된다.
   */
  Optional<Long> insertRunning(
      long pageId, long requestedBy, MinutesBody.Mode mode, List<Long> recordingIds) {
    return dsl.insertInto(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.PAGE_ID, pageId)
        .set(WIKI_MINUTES_JOB.REQUESTED_BY, requestedBy)
        .set(WIKI_MINUTES_JOB.MODE, mode.name())
        .set(WIKI_MINUTES_JOB.STATUS, MinutesStatus.RUNNING.name())
        .set(WIKI_MINUTES_JOB.RECORDING_IDS, recordingIds.toArray(Long[]::new))
        .onConflictDoNothing()
        .returningResult(WIKI_MINUTES_JOB.ID)
        .fetchOptional()
        .map(r -> r.value1());
  }

  /**
   * 노트 행을 잠근다(SELECT … FOR NO KEY UPDATE) — 「새로 추가」 시작과 되돌리기를 노트 단위로 줄 세운다. 둘 다 검사 전에 이것을 부르므로, 뒤에
   * 온 쪽은 앞 트랜잭션이 커밋할 때까지 기다렸다가 그 결과(새 RUNNING 작업·되돌리기 선점)를 보고 판단한다. 잠금은 트랜잭션 끝에 풀린다.
   *
   * <p>FOR UPDATE 가 아니라 NO KEY UPDATE 인 까닭 — 서로 줄 세우는 데는 같지만, 그 노트를 참조하는 자식 행 insert(작업 행 등이 FK 검사로
   * 거는 KEY SHARE)와는 부딪히지 않는다. 시작·되돌리기 동안 그 노트에 딸린 다른 쓰기를 막을 까닭이 없다.
   */
  void lockPage(long pageId) {
    dsl.select(WIKI_PAGE.ID)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .forNoKeyUpdate()
        .fetch();
  }

  /** 행을 잠그고(FOR UPDATE) 읽는다. */
  Optional<Job> lock(long jobId) {
    return dsl.selectFrom(WIKI_MINUTES_JOB)
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .forUpdate()
        .fetchOptional()
        .map(MinutesJobRepository::toJob);
  }

  /** 노트의 진행 중 작업. */
  Optional<Job> findActive(long pageId) {
    return dsl.selectFrom(WIKI_MINUTES_JOB)
        .where(WIKI_MINUTES_JOB.PAGE_ID.eq(pageId))
        .and(WIKI_MINUTES_JOB.STATUS.in(ACTIVE))
        .fetchOptional()
        .map(MinutesJobRepository::toJob);
  }

  /** 노트의 가장 최근 작업. */
  Optional<Job> findLatest(long pageId) {
    return dsl.selectFrom(WIKI_MINUTES_JOB)
        .where(WIKI_MINUTES_JOB.PAGE_ID.eq(pageId))
        .orderBy(WIKI_MINUTES_JOB.ID.desc())
        .limit(1)
        .fetchOptional()
        .map(MinutesJobRepository::toJob);
  }

  /**
   * 되돌리기 비교 대상 — 본문에 넣었거나(APPLIED) 아직 도는(RUNNING·GENERATED) 가장 최근 작업. 본문을 바꾸지 않고 끝난 FAILED 와 이미 거꾸로
   * 뺀 UNDONE 은 건너뛴다 — 넣은 뒤 「새로 추가」 가 실패했다고 넣은 회의록을 영영 되돌리지 못하게 되면 안 된다. 되돌리기 판정에 필요한 열만 읽는다.
   *
   * <p>다만 결과를 모르고 끝난 넣기(두 본문이 남은 APPLY_FAILED·COLLAB_UNAVAILABLE)는 센다 — 동기화 서버가 병합만 하고 응답을 잃었으면 그
   * 회의록이 본문에 있는데, 건너뛰면 앞 작업을 그 아래에서 거꾸로 병합하게 된다. 그런 작업 자체는 APPLIED 가 아니라 되돌릴 수 없다. 끝난 지 7일이 지나 두
   * 본문을 비우면({@link #clearExpired}) 더는 세지 않는다 — 그때는 앞 작업의 두 본문도 비워져 어차피 되돌릴 수 없다.
   */
  Optional<JobSummary> findLatestInEffect(long pageId) {
    return dsl.select(
            WIKI_MINUTES_JOB.ID,
            WIKI_MINUTES_JOB.STATUS,
            WIKI_MINUTES_JOB.REQUESTED_BY,
            DSL.field(
                WIKI_MINUTES_JOB.BASE_BODY.isNotNull().and(WIKI_MINUTES_JOB.NEW_BODY.isNotNull())))
        .from(WIKI_MINUTES_JOB)
        .where(WIKI_MINUTES_JOB.PAGE_ID.eq(pageId))
        .and(IN_EFFECT_OR_UNKNOWN)
        .orderBy(WIKI_MINUTES_JOB.ID.desc())
        .limit(1)
        .fetchOptional(
            r ->
                new JobSummary(
                    r.value1(),
                    MinutesStatus.valueOf(r.value2()),
                    r.value3(),
                    Boolean.TRUE.equals(r.value4())));
  }

  /** 노트에서 가장 최근에 본문에 넣은(APPLIED) 작업의 사실 줄 JSON — 바꾸기가 사람이 고친 줄인지 가리는 기준. 없으면 빈 값. */
  Optional<String> findLastAppliedFactLines(long pageId, long exceptJobId) {
    return dsl.select(WIKI_MINUTES_JOB.FACT_LINES)
        .from(WIKI_MINUTES_JOB)
        .where(WIKI_MINUTES_JOB.PAGE_ID.eq(pageId))
        .and(WIKI_MINUTES_JOB.ID.ne(exceptJobId))
        .and(WIKI_MINUTES_JOB.STATUS.eq(MinutesStatus.APPLIED.name()))
        .and(WIKI_MINUTES_JOB.FACT_LINES.isNotNull())
        .orderBy(WIKI_MINUTES_JOB.ID.desc())
        .limit(1)
        .fetchOptional(WIKI_MINUTES_JOB.FACT_LINES)
        .map(JSONB::data);
  }

  /**
   * 노트에서 되돌리기가 돌고 있는지 — 본문에 넣은(APPLIED) 작업에 살아 있는 선점이 있으면 거꾸로 넣기 중이다(DB 시계). UNDONE 도 본다 — 먼저 끝난
   * 되돌리기가 상태를 적었어도 겹쳐 돌던 되돌리기가 아직 병합 중일 수 있다.
   */
  boolean undoInProgress(long pageId) {
    return dsl.fetchExists(
        WIKI_MINUTES_JOB,
        WIKI_MINUTES_JOB
            .PAGE_ID
            .eq(pageId)
            .and(
                WIKI_MINUTES_JOB.STATUS.in(
                    MinutesStatus.APPLIED.name(), MinutesStatus.UNDONE.name()))
            .and(WIKI_MINUTES_JOB.LEASE_UNTIL.ge(DSL.currentOffsetDateTime())));
  }

  /** 스케줄러가 주울 작업 id — 진행 중이고 선점이 없거나 끝난 것(오래된 것부터). */
  List<Long> findClaimable(int limit) {
    return dsl.select(WIKI_MINUTES_JOB.ID)
        .from(WIKI_MINUTES_JOB)
        .where(WIKI_MINUTES_JOB.STATUS.in(ACTIVE))
        .and(unleased())
        .orderBy(WIKI_MINUTES_JOB.CREATED_AT, WIKI_MINUTES_JOB.ID)
        .limit(limit)
        .fetch(WIKI_MINUTES_JOB.ID);
  }

  /**
   * 진행 중이고 선점이 없거나 끝났을 때만 잡고 시도 횟수를 하나 올린다.
   *
   * @return 잡은 행 — leaseUntil 이 이 선점의 표식이다. 못 잡았으면 빈 값
   */
  Optional<Job> claim(long jobId, Duration lease) {
    return dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.LEASE_UNTIL, fromNow(lease))
        .set(WIKI_MINUTES_JOB.ATTEMPTS, WIKI_MINUTES_JOB.ATTEMPTS.plus(1))
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .and(WIKI_MINUTES_JOB.STATUS.in(ACTIVE))
        .and(unleased())
        .returning()
        .fetchOptional()
        .map(MinutesJobRepository::toJob);
  }

  /**
   * 내 선점(상태·선점 시각이 그대로)일 때만 선점을 지금부터 lease 만큼 늘린다 — 오래 걸리는 AI·동기화 서버 호출 앞에서 부른다.
   *
   * @return 새 선점 시각. 선점을 잃었거나 작업이 지워졌으면 빈 값
   */
  Optional<OffsetDateTime> renew(
      long jobId, MinutesStatus status, OffsetDateTime mine, Duration lease) {
    return dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.LEASE_UNTIL, fromNow(lease))
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .and(WIKI_MINUTES_JOB.STATUS.eq(status.name()))
        .and(WIKI_MINUTES_JOB.LEASE_UNTIL.eq(mine))
        .returningResult(WIKI_MINUTES_JOB.LEASE_UNTIL)
        .fetchOptional()
        .map(r -> r.value1());
  }

  /** 뽑은 항목을 남기고 본문 넣기 단계로 넘긴다 — 선점은 그대로 두고, 시도 횟수는 넣기 단계에서 새로 센다. */
  void markGenerated(long jobId, String itemsJson) {
    dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.STATUS, MinutesStatus.GENERATED.name())
        .set(WIKI_MINUTES_JOB.ITEMS, JSONB.valueOf(itemsJson))
        .set(WIKI_MINUTES_JOB.ATTEMPTS, 0)
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .execute();
  }

  /** 조립한 본문을 남긴다 — 넣기를 다시 할 때(동기화 서버가 멈췄다 뜬 뒤) 같은 기준본·새 본문을 쓰고, 되돌리기가 이 둘을 거꾸로 쓴다. */
  void saveComposed(
      long jobId, String baseBody, String newBody, String factLinesJson, String itemsJson) {
    dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.BASE_BODY, baseBody)
        .set(WIKI_MINUTES_JOB.NEW_BODY, newBody)
        .set(WIKI_MINUTES_JOB.FACT_LINES, JSONB.valueOf(factLinesJson))
        .set(WIKI_MINUTES_JOB.ITEMS, JSONB.valueOf(itemsJson))
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .execute();
  }

  /** 조립한 본문을 버린다 — 동기화 서버가 꺼져 있어 기준본이 지금 본문과 달라졌을 때 다시 조립하게. */
  void clearComposed(long jobId) {
    dsl.update(WIKI_MINUTES_JOB)
        .setNull(WIKI_MINUTES_JOB.BASE_BODY)
        .setNull(WIKI_MINUTES_JOB.NEW_BODY)
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .execute();
  }

  /** 넣기를 backoff 뒤로 미룬다 — 그때까지 아무도 다시 잡지 않는다. */
  void postpone(long jobId, Duration backoff) {
    dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.LEASE_UNTIL, fromNow(backoff))
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .execute();
  }

  /** 본문에 넣었다. */
  void markApplied(long jobId) {
    finish(jobId, MinutesStatus.APPLIED, null);
  }

  /** 실패로 끝낸다. */
  void markFailed(long jobId, String errorCode) {
    finish(jobId, MinutesStatus.FAILED, errorCode);
  }

  private void finish(long jobId, MinutesStatus status, String errorCode) {
    dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.STATUS, status.name())
        .set(WIKI_MINUTES_JOB.ERROR_CODE, errorCode)
        .set(WIKI_MINUTES_JOB.FINISHED_AT, DSL.currentOffsetDateTime())
        .setNull(WIKI_MINUTES_JOB.LEASE_UNTIL)
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .execute();
  }

  /**
   * 되돌리기를 시작한다 — 본문에 넣은(APPLIED) 작업이고 다른 되돌리기가 돌고 있지 않을 때만 선점을 건다. 두 번 눌러도 거꾸로 넣기는 한 번만 돈다.
   *
   * @return 잡은 선점 시각(내 선점만 놓을 때 쓴다). 못 잡았으면 빈 값
   */
  Optional<OffsetDateTime> claimUndo(long jobId, Duration lease) {
    return dsl.update(WIKI_MINUTES_JOB)
        .set(WIKI_MINUTES_JOB.LEASE_UNTIL, fromNow(lease))
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .and(WIKI_MINUTES_JOB.STATUS.eq(MinutesStatus.APPLIED.name()))
        .and(unleased())
        .returningResult(WIKI_MINUTES_JOB.LEASE_UNTIL)
        .fetchOptional()
        .map(r -> r.value1());
  }

  /**
   * 되돌렸다 — 본문에서 뺀 것이 확인된 뒤에만 부른다. 선점은 보지 않는다: 거꾸로 넣기가 선점보다 오래 걸려 다른 되돌리기가 잡았어도 본문은 이미 되돌려졌다. 그
   * 되돌리기의 선점은 남겨, 끝날 때까지 새 작업이 시작되지 않게 한다({@link #undoInProgress}).
   *
   * @return 적었으면 true
   */
  boolean markUndone(long jobId, OffsetDateTime mine) {
    return dsl.update(WIKI_MINUTES_JOB)
            .set(WIKI_MINUTES_JOB.STATUS, MinutesStatus.UNDONE.name())
            // 내 선점이면 비우고, 다른 되돌리기의 선점이면 그대로 둔다(nullif).
            .set(
                WIKI_MINUTES_JOB.LEASE_UNTIL,
                DSL.nullif(WIKI_MINUTES_JOB.LEASE_UNTIL, DSL.val(mine)))
            .where(WIKI_MINUTES_JOB.ID.eq(jobId))
            .and(WIKI_MINUTES_JOB.STATUS.eq(MinutesStatus.APPLIED.name()))
            .execute()
        == 1;
  }

  /** 되돌리기가 실패했을 때 내 되돌리기 선점만 놓는다. */
  void releaseUndo(long jobId, OffsetDateTime mine) {
    dsl.update(WIKI_MINUTES_JOB)
        .setNull(WIKI_MINUTES_JOB.LEASE_UNTIL)
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .and(WIKI_MINUTES_JOB.LEASE_UNTIL.eq(mine))
        .execute();
  }

  /** 선점만 놓는다 — 서버 종료로 끊겼거나, 본문에 넣은 뒤 기록에 실패해 재개가 이어 가게 할 때(호출부가 내 선점인지 본다). */
  void releaseLease(long jobId) {
    dsl.update(WIKI_MINUTES_JOB)
        .setNull(WIKI_MINUTES_JOB.LEASE_UNTIL)
        .where(WIKI_MINUTES_JOB.ID.eq(jobId))
        .execute();
  }

  /**
   * 끝난 지 age 가 지난 작업의 본문·항목을 비운다 — 회의 내용을 오래 두지 않는다. 사실 줄은 다음 바꾸기의 비교 기준이라 남긴다. 비우면 되돌릴 수 없다.
   *
   * @return 비운 행 수
   */
  int clearExpired(Duration age) {
    return dsl.update(WIKI_MINUTES_JOB)
        .setNull(WIKI_MINUTES_JOB.BASE_BODY)
        .setNull(WIKI_MINUTES_JOB.NEW_BODY)
        .setNull(WIKI_MINUTES_JOB.ITEMS)
        .where(WIKI_MINUTES_JOB.FINISHED_AT.lt(fromNow(age.negated())))
        .and(WIKI_MINUTES_JOB.STATUS.notIn(ACTIVE))
        .and(unleased())
        .and(
            WIKI_MINUTES_JOB
                .BASE_BODY
                .isNotNull()
                .or(WIKI_MINUTES_JOB.NEW_BODY.isNotNull())
                .or(WIKI_MINUTES_JOB.ITEMS.isNotNull()))
        .execute();
  }

  /** DB 시계로 지금부터 duration 뒤(음수면 앞). */
  private static Field<OffsetDateTime> fromNow(Duration duration) {
    return DSL.field(
        "now() + {0} * interval '1 millisecond'",
        OffsetDateTime.class, DSL.val(duration.toMillis()));
  }

  /** 선점이 없거나 끝남. */
  private static Condition unleased() {
    return WIKI_MINUTES_JOB
        .LEASE_UNTIL
        .isNull()
        .or(WIKI_MINUTES_JOB.LEASE_UNTIL.lt(DSL.currentOffsetDateTime()));
  }

  private static Job toJob(WikiMinutesJobRecord r) {
    return new Job(
        r.getId(),
        r.getPageId(),
        r.getRequestedBy(),
        MinutesBody.Mode.valueOf(r.getMode()),
        MinutesStatus.valueOf(r.getStatus()),
        r.getRecordingIds() == null ? List.of() : Arrays.asList(r.getRecordingIds()),
        r.getItems() == null ? null : r.getItems().data(),
        r.getBaseBody(),
        r.getNewBody(),
        r.getErrorCode(),
        r.getAttempts(),
        r.getLeaseUntil());
  }
}
