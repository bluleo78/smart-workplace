package com.workplace.wiki.recording.repository;

import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SEGMENT;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SPEAKER;
import static com.workplace.jooq.Tables.WIKI_RECORDING_UTTERANCE;

import com.workplace.jooq.tables.records.WikiRecordingRecord;
import com.workplace.jooq.tables.records.WikiRecordingUtteranceRecord;
import com.workplace.wiki.recording.dto.RecordingResponse;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.Utterance;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.UpdateSetMoreStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * wiki_recording 과 전문(wiki_recording_utterance) 접근. 테넌트 GUC 가 주입된 트랜잭션 안에서 불러야 한다(RLS). 선점 시각은 여러
 * 파드의 시계 차이를 피하려고 DB 시계로 쓰고 비교한다.
 */
@Repository
@RequiredArgsConstructor
public class WikiRecordingRepository {

  /** 전문을 한 번에 넣는 줄 수. */
  private static final int INSERT_BATCH = 500;

  private final DSLContext dsl;

  /** 녹음 한 건. */
  public Optional<RecordingRow> find(long recordingId) {
    return dsl.selectFrom(WIKI_RECORDING)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .fetchOptional()
        .map(WikiRecordingRepository::toRow);
  }

  /** 페이지의 녹음 — 녹음 시작 시각, id 순. */
  public List<RecordingRow> findByPage(long pageId) {
    return dsl.selectFrom(WIKI_RECORDING)
        .where(WIKI_RECORDING.PAGE_ID.eq(pageId))
        .orderBy(WIKI_RECORDING.STARTED_AT, WIKI_RECORDING.ID)
        .fetch(WikiRecordingRepository::toRow);
  }

  /**
   * 행을 잠그고(FOR UPDATE) 읽는다 — 트랜잭션이 끝날 때까지 다른 쓰기가 기다린다.
   *
   * <p>노트 행을 먼저 KEY SHARE 로 잠근다. 노트·스페이스 삭제가 노트 → 녹음 순으로 잠그는데, 녹음 행을 두 번째로 고칠 때(원본 file 삭제의 SET
   * NULL 등) FK 검사가 노트 행을 잠가 순서가 뒤집히면 서로 기다리는 교착이 된다. 노트 저장(키가 아닌 열 갱신)은 막지 않는다.
   */
  public Optional<RecordingRow> lock(long recordingId) {
    dsl.select(WIKI_PAGE.ID)
        .from(WIKI_PAGE)
        .where(
            WIKI_PAGE.ID.eq(
                dsl.select(WIKI_RECORDING.PAGE_ID)
                    .from(WIKI_RECORDING)
                    .where(WIKI_RECORDING.ID.eq(recordingId))))
        .forKeyShare()
        .fetch();
    return dsl.selectFrom(WIKI_RECORDING)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .forUpdate()
        .fetchOptional()
        .map(WikiRecordingRepository::toRow);
  }

  /**
   * from 상태이고 lease 가 비었거나 지났을 때만 잡는다. 시도 횟수는 바꾸지 않는다.
   *
   * @return 잡은 행 — leaseUntil 이 이 선점의 표식이라, 결과를 쓸 때 그대로인지 견준다. 못 잡았으면 빈 값
   */
  public Optional<RecordingRow> claim(long recordingId, RecordingStatus from, Duration lease) {
    return dsl.update(WIKI_RECORDING)
        .set(WIKI_RECORDING.LEASE_UNTIL, fromNow(lease))
        .set(WIKI_RECORDING.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .and(WIKI_RECORDING.STATUS.eq(from.name()))
        .and(unleased())
        .returning()
        .fetchOptional()
        .map(WikiRecordingRepository::toRow);
  }

  /** 스케줄러가 주울 녹음 id — 변환·전사 중이고 선점이 없거나 끝난 것(오래 기다린 것부터). */
  public List<Long> findClaimable(int limit) {
    return dsl.select(WIKI_RECORDING.ID)
        .from(WIKI_RECORDING)
        .where(
            WIKI_RECORDING.STATUS.in(
                RecordingStatus.CONVERTING.name(), RecordingStatus.TRANSCRIBING.name()))
        .and(unleased())
        .orderBy(WIKI_RECORDING.UPDATED_AT, WIKI_RECORDING.ID)
        .limit(limit)
        .fetch(WIKI_RECORDING.ID);
  }

  /** 전문에서 순번이 afterSeq 보다 큰 발화를 순번 순으로 limit 개까지. */
  public List<Utterance> findUtterances(long recordingId, int afterSeq, int limit) {
    return dsl.selectFrom(WIKI_RECORDING_UTTERANCE)
        .where(WIKI_RECORDING_UTTERANCE.RECORDING_ID.eq(recordingId))
        .and(WIKI_RECORDING_UTTERANCE.SEQ.gt(afterSeq))
        .orderBy(WIKI_RECORDING_UTTERANCE.SEQ)
        .limit(limit)
        .fetch(
            r ->
                new Utterance(
                    r.getSeq(), r.getStartMs(), r.getEndMs(), r.getSpeakerNo(), r.getText()));
  }

  /** 녹음별 발화 줄 수 — 한 번의 GROUP BY 로 센다(줄마다 묻지 않는다). 발화가 없는 녹음은 맵에 없다. */
  public Map<Long, Integer> countUtterances(Collection<Long> recordingIds) {
    if (recordingIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(WIKI_RECORDING_UTTERANCE.RECORDING_ID, DSL.count())
        .from(WIKI_RECORDING_UTTERANCE)
        .where(WIKI_RECORDING_UTTERANCE.RECORDING_ID.in(recordingIds))
        .groupBy(WIKI_RECORDING_UTTERANCE.RECORDING_ID)
        .fetchMap(r -> r.value1(), r -> r.value2());
  }

  /** 녹음 시작 시각을 사람이 고친 값으로 바꾸고 확인된 것으로 표시한다. */
  public void confirmStartedAt(long recordingId, OffsetDateTime startedAt) {
    dsl.update(WIKI_RECORDING)
        .set(WIKI_RECORDING.STARTED_AT, startedAt)
        .set(WIKI_RECORDING.STARTED_AT_CONFIRMED, true)
        .set(WIKI_RECORDING.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 전문에 그 화자 번호의 발화가 있는지. */
  public boolean hasSpeaker(long recordingId, int speakerNo) {
    return dsl.fetchExists(
        WIKI_RECORDING_UTTERANCE,
        WIKI_RECORDING_UTTERANCE
            .RECORDING_ID
            .eq(recordingId)
            .and(WIKI_RECORDING_UTTERANCE.SPEAKER_NO.eq(speakerNo)));
  }

  /** 화자 이름을 넣거나, 이미 있으면 이름·구성원을 덮어쓴다. */
  public void upsertSpeaker(long recordingId, int no, String name, Long userId) {
    // tenant_id 는 넣지 않는다 — GUC 기본값으로 채워진다.
    dsl.insertInto(WIKI_RECORDING_SPEAKER)
        .set(WIKI_RECORDING_SPEAKER.RECORDING_ID, recordingId)
        .set(WIKI_RECORDING_SPEAKER.SPEAKER_NO, no)
        .set(WIKI_RECORDING_SPEAKER.NAME, name)
        .set(WIKI_RECORDING_SPEAKER.USER_ID, userId)
        .onConflict(WIKI_RECORDING_SPEAKER.RECORDING_ID, WIKI_RECORDING_SPEAKER.SPEAKER_NO)
        .doUpdate()
        .set(WIKI_RECORDING_SPEAKER.NAME, name)
        .set(WIKI_RECORDING_SPEAKER.USER_ID, userId)
        .execute();
  }

  /** 주어진 녹음 중 발화가 하나라도 있는 것의 id — 녹음마다 따로 묻지 않고 한 번에 본다. */
  public Set<Long> withUtterances(Collection<Long> recordingIds) {
    if (recordingIds.isEmpty()) {
      return Set.of();
    }
    return new HashSet<>(
        dsl.selectDistinct(WIKI_RECORDING_UTTERANCE.RECORDING_ID)
            .from(WIKI_RECORDING_UTTERANCE)
            .where(WIKI_RECORDING_UTTERANCE.RECORDING_ID.in(recordingIds))
            .fetch(WIKI_RECORDING_UTTERANCE.RECORDING_ID));
  }

  /** 페이지의 녹음 수 — 상태와 상관없이 모두 센다. */
  public int countByPage(long pageId) {
    return dsl.fetchCount(WIKI_RECORDING, WIKI_RECORDING.PAGE_ID.eq(pageId));
  }

  /** 테넌트에서 올리는 중인 녹음의 선언 크기 합 — 아직 file 행이 없어 사용량에 잡히지 않는 몫. */
  public long sumUploadingBytes() {
    return dsl.select(DSL.coalesce(DSL.sum(WIKI_RECORDING.TOTAL_BYTES), BigDecimal.ZERO))
        .from(WIKI_RECORDING)
        .where(WIKI_RECORDING.STATUS.eq(RecordingStatus.UPLOADING.name()))
        .fetchSingle()
        .value1()
        .longValue();
  }

  /** 올리는 중인 녹음을 만든다 — 녹음 시작 시각은 지금으로 두고 확인 전으로 남긴다. */
  public long insertUploading(long pageId, long createdBy, String fileName, long totalBytes) {
    return dsl.insertInto(WIKI_RECORDING)
        .set(WIKI_RECORDING.PAGE_ID, pageId)
        .set(WIKI_RECORDING.CREATED_BY, createdBy)
        .set(WIKI_RECORDING.STARTED_AT, DSL.currentOffsetDateTime())
        .set(WIKI_RECORDING.STATUS, RecordingStatus.UPLOADING.name())
        .set(WIKI_RECORDING.FILE_NAME, fileName)
        .set(WIKI_RECORDING.TOTAL_BYTES, totalBytes)
        .returning(WIKI_RECORDING.ID)
        .fetchSingle()
        .getId();
  }

  /** 받은 바이트를 갱신한다(행을 잠근 채 부른다). */
  public void updateReceived(long recordingId, long receivedBytes) {
    dsl.update(WIKI_RECORDING)
        .set(WIKI_RECORDING.RECEIVED_BYTES, receivedBytes)
        .set(WIKI_RECORDING.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /**
   * 마지막으로 바뀐 지 {@code idle} 이 지난 올리는 중 행을 지운다(버려진 올리기 정리). 조각 받기·완료가 잠근 행은 건너뛴다 — 끝나면 상태나 시각이 바뀌어
   * 대상에서 빠지거나 다음 정리가 다시 본다.
   */
  public List<ExpiredUpload> deleteIdleUploads(Duration idle) {
    return dsl.deleteFrom(WIKI_RECORDING)
        .where(
            WIKI_RECORDING.ID.in(
                dsl.select(WIKI_RECORDING.ID)
                    .from(WIKI_RECORDING)
                    .where(WIKI_RECORDING.STATUS.eq(RecordingStatus.UPLOADING.name()))
                    .and(WIKI_RECORDING.UPDATED_AT.lt(fromNow(idle.negated())))
                    .forUpdate()
                    .skipLocked()
                    .fetch(WIKI_RECORDING.ID)))
        .returning(WIKI_RECORDING.ID, WIKI_RECORDING.PAGE_ID)
        .fetch(r -> new ExpiredUpload(r.getId(), r.getPageId()));
  }

  /** 정리로 지운 올리기 — 녹음 id 와 노트 id. */
  public record ExpiredUpload(long id, long pageId) {}

  /** 주어진 id 중 아직 올리는 중인 녹음. */
  public Set<Long> findUploading(Collection<Long> recordingIds) {
    return dsl.select(WIKI_RECORDING.ID)
        .from(WIKI_RECORDING)
        .where(WIKI_RECORDING.ID.in(recordingIds))
        .and(WIKI_RECORDING.STATUS.eq(RecordingStatus.UPLOADING.name()))
        .fetchSet(WIKI_RECORDING.ID);
  }

  /** 페이지들의 녹음 행을 잠그고 id 와 엔진 작업 번호를 돌려준다 — 진행 중인 완료·변환 저장이 커밋되기를 기다린 뒤 그 파일까지 보게 한다. */
  public List<LockedRecording> lockOfPages(Collection<Long> pageIds) {
    return dsl.select(WIKI_RECORDING.ID, WIKI_RECORDING.ENGINE_JOB_ID)
        .from(WIKI_RECORDING)
        .where(WIKI_RECORDING.PAGE_ID.in(pageIds))
        .orderBy(WIKI_RECORDING.ID)
        .forUpdate()
        .fetch(r -> new LockedRecording(r.value1(), r.value2()));
  }

  /** 잠근 녹음 — 녹음 id 와 엔진에 접수해 둔 작업 번호(없으면 null). */
  public record LockedRecording(long id, String engineJobId) {}

  /** 녹음들이 가리키는 소리 파일(올린 원본과 변환한 조각)의 file id. */
  public List<Long> findFileIds(Collection<Long> recordingIds) {
    return dsl.select(WIKI_RECORDING.SOURCE_FILE_ID)
        .from(WIKI_RECORDING)
        .where(WIKI_RECORDING.ID.in(recordingIds))
        .and(WIKI_RECORDING.SOURCE_FILE_ID.isNotNull())
        .union(
            dsl.select(WIKI_RECORDING_SEGMENT.FILE_ID)
                .from(WIKI_RECORDING_SEGMENT)
                .where(WIKI_RECORDING_SEGMENT.RECORDING_ID.in(recordingIds))
                .and(WIKI_RECORDING_SEGMENT.FILE_ID.isNotNull()))
        .fetch(WIKI_RECORDING.SOURCE_FILE_ID);
  }

  /** 다 받은 원본 파일을 묶고 변환 대기로 넘긴다. */
  public void markConverting(long recordingId, long sourceFileId) {
    dsl.update(WIKI_RECORDING)
        .set(WIKI_RECORDING.SOURCE_FILE_ID, sourceFileId)
        .set(WIKI_RECORDING.STATUS, RecordingStatus.CONVERTING.name())
        .set(WIKI_RECORDING.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 변환한 소리의 file id — 조각은 지금 하나(seq 0)다. 소리가 지워졌으면 빈 값. */
  public Optional<Long> findAudioFileId(long recordingId) {
    return dsl.select(WIKI_RECORDING_SEGMENT.FILE_ID)
        .from(WIKI_RECORDING_SEGMENT)
        .where(WIKI_RECORDING_SEGMENT.RECORDING_ID.eq(recordingId))
        .and(WIKI_RECORDING_SEGMENT.SEQ.eq(0))
        .and(WIKI_RECORDING_SEGMENT.FILE_ID.isNotNull())
        .fetchOptional(WIKI_RECORDING_SEGMENT.FILE_ID);
  }

  /** 변환한 소리를 녹음의 첫 조각으로 넣는다. */
  public void insertSegment(long recordingId, long fileId, long durationMs) {
    dsl.insertInto(WIKI_RECORDING_SEGMENT)
        .set(WIKI_RECORDING_SEGMENT.RECORDING_ID, recordingId)
        .set(WIKI_RECORDING_SEGMENT.SEQ, 0)
        .set(WIKI_RECORDING_SEGMENT.OFFSET_MS, 0L)
        .set(WIKI_RECORDING_SEGMENT.DURATION_MS, durationMs)
        .set(WIKI_RECORDING_SEGMENT.FILE_ID, fileId)
        .execute();
  }

  /** 소리 변환을 마치고 전사로 넘긴다 — 실패 횟수는 단계마다 새로 센다. */
  public void markTranscribing(long recordingId, long durationMs) {
    settle()
        .set(WIKI_RECORDING.STATUS, RecordingStatus.TRANSCRIBING.name())
        .set(WIKI_RECORDING.DURATION_MS, durationMs)
        .set(WIKI_RECORDING.ATTEMPTS, 0)
        .set(WIKI_RECORDING.INTERRUPTIONS, 0)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 엔진 접수 번호와 접수한 시각을 남긴다 — 시각은 이 작업이 끝날 때까지 바뀌지 않는다. */
  public void saveEngineJob(long recordingId, String jobId) {
    settle()
        .set(WIKI_RECORDING.ENGINE_JOB_ID, jobId)
        .set(WIKI_RECORDING.ENGINE_SUBMITTED_AT, DSL.currentOffsetDateTime())
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 서비스에 닿았고 아직 진행 중 — 기다린 시각과 선점을 비운다. */
  public void markReached(long recordingId) {
    settle().where(WIKI_RECORDING.ID.eq(recordingId)).execute();
  }

  /** 서비스에 닿지 못함 — 기다리기 시작한 시각을 (처음이면) 남기고 선점을 비운다. */
  public void markWaiting(long recordingId) {
    waiting().where(WIKI_RECORDING.ID.eq(recordingId)).execute();
  }

  /** 변환 중에 끊김 — {@link #markWaiting} 에 더해 끊긴 횟수를 세고, {@code retryAfter} 동안 아무도 다시 잡지 않게 한다. */
  public void markInterrupted(long recordingId, Duration retryAfter) {
    waiting()
        .set(WIKI_RECORDING.INTERRUPTIONS, WIKI_RECORDING.INTERRUPTIONS.plus(1))
        .set(WIKI_RECORDING.LEASE_UNTIL, fromNow(retryAfter))
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 기다림을 이어 가는 갱신 — 처음 기다린 시각을 지킨다. */
  private UpdateSetMoreStep<WikiRecordingRecord> waiting() {
    return settle()
        .set(
            WIKI_RECORDING.ENGINE_WAITING_SINCE,
            DSL.coalesce(WIKI_RECORDING.ENGINE_WAITING_SINCE, DSL.currentOffsetDateTime()));
  }

  /**
   * 다시 해 볼 실패를 남긴다. 선점을 비우지 않고 {@code backoff} 뒤로 미뤄, 그때까지 아무도 다시 잡지 않게 한다.
   *
   * @param dropJob 접수 번호를 비워 다시 접수하게 할지
   * @param newKey 다음 접수를 새 키로 할지(engine_submit_no 를 올린다)
   */
  public void markAttemptFailed(
      long recordingId, int attempts, Duration backoff, boolean dropJob, boolean newKey) {
    var update =
        settle()
            .set(WIKI_RECORDING.ATTEMPTS, attempts)
            .set(WIKI_RECORDING.LEASE_UNTIL, fromNow(backoff));
    if (dropJob) {
      update =
          update.setNull(WIKI_RECORDING.ENGINE_JOB_ID).setNull(WIKI_RECORDING.ENGINE_SUBMITTED_AT);
    }
    if (newKey) {
      update = update.set(WIKI_RECORDING.ENGINE_SUBMIT_NO, WIKI_RECORDING.ENGINE_SUBMIT_NO.plus(1));
    }
    update.where(WIKI_RECORDING.ID.eq(recordingId)).execute();
  }

  /** 실패로 끝낸다 — 전문이 있는 녹음은 status READY·failedStage null 로 부른다. */
  public void markFailed(
      long recordingId,
      RecordingStatus status,
      String failedStage,
      String errorCode,
      int attempts) {
    settle()
        .set(WIKI_RECORDING.STATUS, status.name())
        .set(WIKI_RECORDING.FAILED_STAGE, failedStage)
        .set(WIKI_RECORDING.ERROR_CODE, errorCode)
        .set(WIKI_RECORDING.ATTEMPTS, attempts)
        .setNull(WIKI_RECORDING.ENGINE_JOB_ID)
        .setNull(WIKI_RECORDING.ENGINE_SUBMITTED_AT)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 전문이 준비됨. ready_at 은 처음 값을 지킨다 — 소리 보관 기한의 기준이라 다시 변환할 때마다 늘면 안 된다. */
  public void markReady(long recordingId, String engine, boolean diarized) {
    settle()
        .set(WIKI_RECORDING.STATUS, RecordingStatus.READY.name())
        .set(WIKI_RECORDING.ENGINE, engine)
        .set(WIKI_RECORDING.DIARIZED, diarized)
        .set(
            WIKI_RECORDING.READY_AT,
            DSL.coalesce(WIKI_RECORDING.READY_AT, DSL.currentOffsetDateTime()))
        .setNull(WIKI_RECORDING.ENGINE_JOB_ID)
        .setNull(WIKI_RECORDING.ENGINE_SUBMITTED_AT)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 사람이 다시 시도 — 실패 기록과 접수 번호를 비우고 새 접수 키를 쓰게 한다. ready_at 은 남겨 다시 변환임을 알게 한다. */
  public void restart(long recordingId, RecordingStatus stage) {
    settle()
        .set(WIKI_RECORDING.STATUS, stage.name())
        .setNull(WIKI_RECORDING.FAILED_STAGE)
        .setNull(WIKI_RECORDING.ERROR_CODE)
        .set(WIKI_RECORDING.ATTEMPTS, 0)
        .set(WIKI_RECORDING.INTERRUPTIONS, 0)
        .setNull(WIKI_RECORDING.ENGINE_JOB_ID)
        .setNull(WIKI_RECORDING.ENGINE_SUBMITTED_AT)
        .set(WIKI_RECORDING.ENGINE_SUBMIT_NO, WIKI_RECORDING.ENGINE_SUBMIT_NO.plus(1))
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 선점만 놓는다(기다린 시각은 그대로). */
  public void releaseLease(long recordingId) {
    dsl.update(WIKI_RECORDING)
        .setNull(WIKI_RECORDING.LEASE_UNTIL)
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 전문을 통째로 바꾼다. 화자 번호의 뜻이 달라지므로 옛 화자 이름도 지운다. */
  public void replaceTranscript(long recordingId, List<Utterance> utterances) {
    dsl.deleteFrom(WIKI_RECORDING_UTTERANCE)
        .where(WIKI_RECORDING_UTTERANCE.RECORDING_ID.eq(recordingId))
        .execute();
    dsl.deleteFrom(WIKI_RECORDING_SPEAKER)
        .where(WIKI_RECORDING_SPEAKER.RECORDING_ID.eq(recordingId))
        .execute();
    // 긴 회의는 발화가 수천 줄이다 — 바인드 한도를 넘지 않게 나눠 넣는다.
    for (int from = 0; from < utterances.size(); from += INSERT_BATCH) {
      List<WikiRecordingUtteranceRecord> batch =
          utterances.subList(from, Math.min(from + INSERT_BATCH, utterances.size())).stream()
              .map(u -> toRecord(recordingId, u))
              .toList();
      dsl.batchInsert(batch).execute();
    }
  }

  private static WikiRecordingUtteranceRecord toRecord(long recordingId, Utterance u) {
    // tenant_id 는 넣지 않는다 — GUC 기본값으로 채워진다.
    var record = new WikiRecordingUtteranceRecord();
    record.setRecordingId(recordingId);
    record.setSeq(u.seq());
    record.setStartMs(u.startMs());
    record.setEndMs(u.endMs());
    record.setSpeakerNo(u.speakerNo());
    record.setText(u.text());
    return record;
  }

  /**
   * 한 번의 처리를 마치는 갱신의 공통 부분 — 선점과 기다린 시각을 비운다. 기다림을 이어 가는 갱신은 뒤에서 다시 정한다. 접수한 시각은 건드리지 않는다(조회마다 새로
   * 재면 끝나지 않는 작업을 끊을 수 없다).
   */
  private UpdateSetMoreStep<WikiRecordingRecord> settle() {
    return dsl.update(WIKI_RECORDING)
        .setNull(WIKI_RECORDING.LEASE_UNTIL)
        .setNull(WIKI_RECORDING.ENGINE_WAITING_SINCE)
        .set(WIKI_RECORDING.UPDATED_AT, DSL.currentOffsetDateTime());
  }

  /** 지금 선점이 살아 있는지(DB 시계) — 변환·전사 중인 녹음의 파일을 지우지 않으려고 본다. */
  public boolean isLeased(long recordingId) {
    return dsl.fetchExists(
        WIKI_RECORDING,
        WIKI_RECORDING
            .ID
            .eq(recordingId)
            .and(WIKI_RECORDING.LEASE_UNTIL.gt(DSL.currentOffsetDateTime())));
  }

  /** 소리를 지웠다고 표시한다 — 전문·화자는 그대로 남는다. */
  public void markAudioDeleted(long recordingId) {
    dsl.update(WIKI_RECORDING)
        .set(WIKI_RECORDING.AUDIO_DELETED_AT, DSL.currentOffsetDateTime())
        .set(WIKI_RECORDING.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(WIKI_RECORDING.ID.eq(recordingId))
        .execute();
  }

  /** 소리 보관 기간이 지난 녹음 id — 오래된 id 순으로 limit 개까지. 선점 중인 것도 들어 있다(지우는 쪽이 잠근 뒤 거른다). */
  public List<Long> findAudioExpired(int retentionDays, int limit) {
    return dsl.select(WIKI_RECORDING.ID)
        .from(WIKI_RECORDING)
        .where(audioExpired(retentionDays))
        .orderBy(WIKI_RECORDING.ID)
        .limit(limit)
        .fetch(WIKI_RECORDING.ID);
  }

  /** 이 녹음의 소리가 지금 보관 기간이 지났는지 — 고른 뒤 상태가 바뀌었는지 잠근 채 다시 볼 때 쓴다. */
  public boolean isAudioExpired(long recordingId, int retentionDays) {
    return dsl.fetchExists(
        WIKI_RECORDING, WIKI_RECORDING.ID.eq(recordingId).and(audioExpired(retentionDays)));
  }

  /** 보관 기간을 retentionDays 로 두면 지금 소리가 지워질 녹음 수 — 관리자 미리보기용. */
  public int countAudioExpired(int retentionDays) {
    return dsl.fetchCount(WIKI_RECORDING, audioExpired(retentionDays));
  }

  /**
   * 소리 보관 기간이 지났음 — 소리가 남아 있고, 끝난 상태(READY·FAILED)이며, 전문이 준비된 때(없으면 올린 때)부터 retentionDays 일이 지났다.
   * 진행 중인 상태는 모두 뺀다 — 다시 변환(restart)은 옛 ready_at 을 그대로 두고, 단계 사이에는 선점도 없어 소리를 지우면 안 된다. 실패한 녹음은
   * ready_at 이 없어 올린 날부터 센다.
   */
  private static Condition audioExpired(int retentionDays) {
    Field<OffsetDateTime> cutoff =
        DSL.field("now() - {0} * interval '1 day'", OffsetDateTime.class, DSL.val(retentionDays));
    return WIKI_RECORDING
        .AUDIO_DELETED_AT
        .isNull()
        .and(WIKI_RECORDING.STATUS.in(RecordingStatus.READY.name(), RecordingStatus.FAILED.name()))
        .and(DSL.coalesce(WIKI_RECORDING.READY_AT, WIKI_RECORDING.CREATED_AT).le(cutoff));
  }

  /** 녹음 행을 지운다(전문·화자·조각은 CASCADE). */
  public void delete(long recordingId) {
    dsl.deleteFrom(WIKI_RECORDING).where(WIKI_RECORDING.ID.eq(recordingId)).execute();
  }

  /** 녹음의 화자 이름 — 화자 번호 순. */
  public List<RecordingResponse.Speaker> findSpeakers(long recordingId) {
    return dsl.selectFrom(WIKI_RECORDING_SPEAKER)
        .where(WIKI_RECORDING_SPEAKER.RECORDING_ID.eq(recordingId))
        .orderBy(WIKI_RECORDING_SPEAKER.SPEAKER_NO)
        .fetch(r -> new RecordingResponse.Speaker(r.getSpeakerNo(), r.getName(), r.getUserId()));
  }

  /** 여러 녹음의 화자 이름 — 녹음 id 별로 묶어(화자 번호 순) 한 번의 조회로 돌려준다. 화자가 없는 녹음은 키가 없다. */
  public Map<Long, List<RecordingResponse.Speaker>> findSpeakers(Collection<Long> recordingIds) {
    if (recordingIds.isEmpty()) {
      return Map.of();
    }
    return dsl.selectFrom(WIKI_RECORDING_SPEAKER)
        .where(WIKI_RECORDING_SPEAKER.RECORDING_ID.in(recordingIds))
        .orderBy(WIKI_RECORDING_SPEAKER.SPEAKER_NO)
        .fetchGroups(
            WIKI_RECORDING_SPEAKER.RECORDING_ID,
            r -> new RecordingResponse.Speaker(r.getSpeakerNo(), r.getName(), r.getUserId()));
  }

  /** DB 시계로 지금부터 {@code duration} 뒤. */
  private static Field<OffsetDateTime> fromNow(Duration duration) {
    return DSL.field(
        "now() + {0} * interval '1 millisecond'",
        OffsetDateTime.class, DSL.val(duration.toMillis()));
  }

  /** 선점이 없거나 만료됨. */
  private static Condition unleased() {
    return WIKI_RECORDING
        .LEASE_UNTIL
        .isNull()
        .or(WIKI_RECORDING.LEASE_UNTIL.lt(DSL.currentOffsetDateTime()));
  }

  /** jOOQ 레코드를 RecordingRow 로 옮긴다(status 는 enum 으로). */
  private static RecordingRow toRow(WikiRecordingRecord r) {
    return new RecordingRow(
        r.getId(),
        r.getTenantId(),
        r.getPageId(),
        r.getCreatedBy(),
        r.getStartedAt(),
        r.getStartedAtConfirmed(),
        r.getDurationMs(),
        RecordingStatus.valueOf(r.getStatus()),
        r.getFailedStage(),
        r.getErrorCode(),
        r.getAttempts(),
        r.getInterruptions(),
        r.getLeaseUntil(),
        r.getEngine(),
        r.getEngineJobId(),
        r.getEngineSubmitNo(),
        r.getEngineWaitingSince(),
        r.getEngineSubmittedAt(),
        r.getDiarized(),
        r.getFileName(),
        r.getTotalBytes(),
        r.getReceivedBytes(),
        r.getSourceFileId(),
        r.getReadyAt(),
        r.getAudioDeletedAt(),
        r.getCreatedAt(),
        r.getUpdatedAt());
  }
}
