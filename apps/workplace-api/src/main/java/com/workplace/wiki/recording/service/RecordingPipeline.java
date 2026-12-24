package com.workplace.wiki.recording.service;

import com.workplace.file.storage.FileStore;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.SafeFileNames;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.AudioConverterClient;
import com.workplace.wiki.recording.engine.AudioOutcome;
import com.workplace.wiki.recording.engine.SpeechEngine;
import com.workplace.wiki.recording.engine.SpeechEngineException;
import com.workplace.wiki.recording.engine.SpeechRequest;
import com.workplace.wiki.recording.engine.SpeechResult;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.repository.WikiPageRepository;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.Function;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 녹음을 전문으로 바꾸는 단계 진행(WP-3231) — 소리 변환(CONVERTING) → 접수·결과 조회(TRANSCRIBING) → READY.
 *
 * <p>한 번의 {@link #advance} 는 ① 짧은 트랜잭션에서 행을 선점하고 ② 트랜잭션 없이 외부 서비스를 부른 뒤 ③ 짧은 트랜잭션에서 행을 잠가 <b>내가 잡은
 * 선점이 그대로일 때만</b> 결과를 쓴다. 외부 호출이 도는 사이 녹음이 지워지거나 선점이 끝나 다른 파드가 이어받았으면 결과를 버린다.
 *
 * <p>실패 세기: 서비스에 닿지 못하거나 변환기가 바쁘거나 결과 조회 호출이 실패하면 세지 않고 24시간까지 기다린다. 소리 변환·접수 실패와 엔진이 알린 작업 실패는 세고,
 * 1분·5분 간격으로 다시 하다 단계마다 3번이면 끝낸다. 횟수는 다음 단계로 넘어가거나 사람이 다시 시도할 때만 0 이 된다 — 접수 성공이나 진행 중 응답에 비우면 접수와
 * 실패를 끝없이 되풀이한다. 엔진이 계속 진행 중이라고만 답하는 작업은 접수한 지 24시간이 지나면 끝낸다.
 *
 * <p>변환 도중 변환기가 끊긴 것(재시작)은 실패와 따로 세어 5분 간격으로 6번째에 끝낸다.
 *
 * <p>회의 내용이 섞일 수 있는 예외 메시지·엔진 응답은 로그에 남기지 않는다(id 와 종류만).
 */
@Slf4j
@Service
public class RecordingPipeline {

  /** 단계별 선점 시간 — 그 단계의 외부 호출 시간 제한(22분·20분·30초)보다 길어야 한다. */
  private static final Duration CONVERT_LEASE = Duration.ofMinutes(25);

  private static final Duration SUBMIT_LEASE = Duration.ofMinutes(30);
  private static final Duration POLL_LEASE = Duration.ofMinutes(2);

  /** 실패를 센 뒤 다시 하기까지의 간격(첫 번째·두 번째 실패) — 서비스가 재기동하는 짧은 사이에 횟수를 다 쓰지 않게. */
  private static final List<Duration> BACKOFF =
      List.of(Duration.ofMinutes(1), Duration.ofMinutes(5));

  /** 한 단계에서 실패로 세는 최대 횟수 — 간격을 다 쓰고 한 번 더 실패하면 끝낸다. */
  private static final int MAX_ATTEMPTS = BACKOFF.size() + 1;

  /** 변환 중에 변환기가 끊긴 뒤 다시 하기까지의 간격 — 원본을 다 보낸 뒤의 실패라 바로 되풀이하지 않는다. */
  private static final Duration INTERRUPTION_RETRY = Duration.ofMinutes(5);

  /** 변환 중 끊김을 봐주는 횟수 — 이 번째에 끝낸다. 배포 몇 번은 넘기고, 변환기를 죽이는 원본은 오래 붙잡지 않는 값. */
  private static final int MAX_INTERRUPTIONS = 6;

  /** 닿지 않는 서비스와 끝나지 않는 엔진 작업을 기다리는 최대 시간. */
  private static final Duration MAX_WAIT = Duration.ofHours(24);

  private static final String LANGUAGE = "ko";

  /** 받는 소리 형식의 확장자. */
  private static final Pattern AUDIO_EXTENSION =
      Pattern.compile("\\.(mp3|m4a|wav|webm|ogg|flac|aac)$", Pattern.CASE_INSENSITIVE);

  private final WikiRecordingRepository recordings;
  private final WikiPageRepository pages;
  private final RecordingAccess access;
  private final RecordingFileStorage files;
  private final WikiChangeNotifier notifier;
  private final AudioConverterClient converter;
  private final SpeechEngine engine;
  private final ApplicationEventPublisher publisher;
  private final TransactionTemplate tx;
  private final long maxDurationMs;

  public RecordingPipeline(
      WikiRecordingRepository recordings,
      WikiPageRepository pages,
      RecordingAccess access,
      RecordingFileStorage files,
      WikiChangeNotifier notifier,
      AudioConverterClient converter,
      SpeechEngine engine,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager,
      @Value("${workplace.wiki.recording.max-duration-ms:14400000}") long maxDurationMs) {
    this.recordings = recordings;
    this.pages = pages;
    this.access = access;
    this.files = files;
    this.notifier = notifier;
    this.converter = converter;
    this.engine = engine;
    this.publisher = publisher;
    this.tx = new TransactionTemplate(txManager);
    this.maxDurationMs = maxDurationMs;
  }

  /**
   * 선점한 녹음.
   *
   * @param row 선점한 순간의 행 — leaseUntil 이 내 선점의 표식이다
   * @param audio 이 단계가 읽을 소리(변환은 원본, 접수는 m4a). 조회만 하거나 파일이 지워졌으면 null
   */
  private record Claimed(RecordingRow row, Path audio) {}

  /** 결과를 쓴 뒤 엔진 작업을 어떻게 볼지. */
  private enum Saved {
    /** 선점을 잃었거나 녹음이 지워져 쓰지 않았다. */
    NOT_MINE,
    /** 엔진 작업을 계속 쓴다. */
    KEEP_JOB,
    /** 엔진 작업이 더는 필요 없다 — 엔진에 남은 소리·결과를 지운다. */
    DROP_JOB
  }

  /** 실패한 뒤 엔진 접수를 어떻게 이어 갈지. */
  private enum NextSubmit {
    /** 지금 접수를 그대로 쓴다(없으면 같은 키로 보낸다). */
    KEEP,
    /** 접수 번호를 버리고 같은 키로 다시 보낸다. */
    SAME_KEY,
    /** 접수 번호를 버리고 새 키로 보낸다 — 같은 키면 실패한 작업을 다시 받는다. */
    NEW_KEY
  }

  // ── 진행 ────────────────────────────────────────────────────────────────

  /** 지금 상태의 일을 한 번 한다. 할 일이 없거나 다른 쪽이 처리 중이면 아무것도 하지 않는다. 트랜잭션 밖에서, 테넌트를 세우고 부른다. */
  public void advance(long recordingId) {
    Claimed claimed = tx.execute(st -> claim(recordingId));
    if (claimed == null) {
      return;
    }
    RecordingRow row = claimed.row();
    try {
      if (row.status() == RecordingStatus.CONVERTING) {
        convert(claimed);
      } else if (row.engineJobId() == null) {
        submit(claimed);
      } else {
        poll(row);
      }
    } catch (RuntimeException e) {
      // 디스크·DB 오류 등 — 세지 않으면 선점이 끝날 때마다 끝없이 되풀이한다.
      log.warn("녹음 진행 오류 id={} cause={}", recordingId, e.getClass().getSimpleName());
      if (!releasedByShutdown(row)) {
        countFailure(row, row.engineJobId(), "INTERNAL_ERROR", NextSubmit.KEEP);
      }
    }
  }

  /** 행을 잠그고 지금 할 일에 맞는 시간으로 선점한다 — 접수 번호 유무로 시간이 갈리므로 잠근 뒤에 본다. */
  private Claimed claim(long recordingId) {
    RecordingRow row = recordings.lock(recordingId).orElse(null);
    if (row == null) {
      return null;
    }
    Duration lease;
    if (row.status() == RecordingStatus.CONVERTING) {
      lease = CONVERT_LEASE;
    } else if (row.status() == RecordingStatus.TRANSCRIBING) {
      lease = row.engineJobId() == null ? SUBMIT_LEASE : POLL_LEASE;
    } else {
      return null;
    }
    return recordings
        .claim(recordingId, row.status(), lease)
        .map(claimed -> new Claimed(claimed, readsAudio(claimed) ? audioOf(claimed) : null))
        .orElse(null);
  }

  /** 변환과 접수만 소리를 읽는다 — 결과 조회는 접수 번호만 쓴다. */
  private static boolean readsAudio(RecordingRow row) {
    return row.status() == RecordingStatus.CONVERTING || row.engineJobId() == null;
  }

  private Path audioOf(RecordingRow row) {
    Long fileId =
        row.status() == RecordingStatus.CONVERTING
            ? row.sourceFileId()
            : recordings.findAudioFileId(row.id()).orElse(null);
    return fileId == null ? null : files.find(fileId).orElse(null);
  }

  /** 소리 변환 — 원본을 m4a 로 바꿔 저장하고 원본을 지운다. */
  private void convert(Claimed claimed) {
    RecordingRow row = claimed.row();
    if (claimed.audio() == null) {
      failNow(row, null, "AUDIO_MISSING");
      return;
    }
    // 저장소 안에 바로 받는다 — 파드의 임시 폴더는 작고(4시간 ≈ 115MB), 다른 디스크라 옮기기가 복사가 된다.
    Path m4a;
    try {
      m4a = files.createTemp(row.tenantId(), row.id(), ".m4a");
    } catch (IOException e) {
      throw new UncheckedIOException("변환 결과를 받을 파일을 만들지 못했습니다", e);
    }
    try {
      switch (converter.convert(claimed.audio(), m4a)) {
        case AudioOutcome.Success ok -> saveAudio(row, m4a, ok.durationMs());
        case AudioOutcome.Failure failure -> convertFailed(row, failure);
      }
    } finally {
      // 저장했으면 이미 옮겨져 없다.
      FileStore.deleteQuietly(m4a);
    }
  }

  /** 소리 변환 실패를 기다림·세기·바로 끝냄으로 나눈다. */
  private void convertFailed(RecordingRow row, AudioOutcome.Failure failure) {
    if (releasedByShutdown(row)) {
      return;
    }
    switch (failure.code()) {
      case "BUSY", "UNREACHABLE" -> keepWaiting(row, null, "CONVERTER_UNREACHABLE");
      case "OUTAGE" -> convertInterrupted(row);
      default -> {
        if (failure.retryable()) {
          countFailure(row, null, failure.code(), NextSubmit.KEEP);
        } else {
          failNow(row, null, failure.code());
        }
      }
    }
  }

  /**
   * 변환 중에 변환기가 끊겼다. 긴 변환이 배포 몇 번에 실패로 끝나지 않게 실패 횟수와 따로, 더 넉넉히 센다. 끝없이 봐주지는 않는다 — 변환기를 죽이는 원본일 수도
   * 있다. 기다리는 최대 시간도 함께 지킨다.
   */
  private void convertInterrupted(RecordingRow row) {
    saveIfMine(
        row,
        null,
        now -> {
          if (waitedTooLong(now.engineWaitingSince())) {
            return finishFailed(now, "CONVERTER_UNREACHABLE", now.attempts());
          }
          if (now.interruptions() + 1 >= MAX_INTERRUPTIONS) {
            return finishFailed(now, "UNAVAILABLE", now.attempts());
          }
          recordings.markInterrupted(now.id(), INTERRUPTION_RETRY);
          return Saved.KEEP_JOB;
        });
  }

  private void saveAudio(RecordingRow row, Path m4a, long durationMs) {
    if (durationMs > maxDurationMs) {
      failNow(row, null, "TOO_LONG");
      return;
    }
    saveIfMine(
        row,
        null,
        now -> {
          long fileId = files.store(now.createdBy(), m4aName(now.fileName()), "audio/mp4", m4a);
          recordings.insertSegment(now.id(), fileId, durationMs);
          recordings.markTranscribing(now.id(), durationMs);
          if (now.sourceFileId() != null) {
            files.delete(now.sourceFileId());
          }
          changed(now, null);
          return Saved.KEEP_JOB;
        });
  }

  /** 엔진에 소리를 접수한다. 키는 올리지 않는다 — 응답을 잃고 다시 보내도 같은 접수여야 한다. */
  private void submit(Claimed claimed) {
    RecordingRow row = claimed.row();
    if (claimed.audio() == null) {
      failNow(row, null, "AUDIO_MISSING");
      return;
    }
    String jobId;
    try {
      jobId =
          engine.submit(
              idempotencyKey(row), claimed.audio(), new SpeechRequest(LANGUAGE, null, List.of()));
    } catch (SpeechEngineException e) {
      engineFailed(row, e);
      return;
    }
    saveIfMine(
        row,
        jobId,
        now -> {
          recordings.saveEngineJob(now.id(), jobId);
          return Saved.KEEP_JOB;
        });
  }

  /**
   * 접수 키. 녹음 번호와 접수 순번만으로는 엔진을 같이 쓰는 다른 설치나 새로 만든 DB 의 녹음과 겹쳐 남의 전문을 받을 수 있어, 행을 만든 시각을 넣는다. 행에 저장된
   * 값만 쓰므로 같은 접수를 다시 보내도 키가 같다.
   */
  private static String idempotencyKey(RecordingRow row) {
    return row.id() + "-" + row.createdAt().toInstant().toEpochMilli() + "-" + row.engineSubmitNo();
  }

  /** 접수한 작업의 결과를 본다. 아직이면 선점을 놓아 다음 주기에 다시 본다. */
  private void poll(RecordingRow row) {
    SpeechResult result;
    try {
      result = engine.poll(row.engineJobId());
    } catch (SpeechEngineException e) {
      engineFailed(row, e);
      return;
    }
    switch (result) {
      case SpeechResult.Running running ->
          saveIfMine(
              row,
              row.engineJobId(),
              now -> {
                // 엔진이 작업을 잊거나 멈춘 채 진행 중이라고만 답하면 끝나지 않는다.
                if (waitedTooLong(now.engineSubmittedAt())) {
                  return finishFailed(now, "ENGINE_TIMEOUT", now.attempts());
                }
                recordings.markReached(now.id());
                return Saved.KEEP_JOB;
              });
      case SpeechResult.Done done -> saveTranscript(row, done);
      case SpeechResult.Failed failed -> {
        log.warn("음성 변환 실패 id={} retryable={}", row.id(), failed.retryable());
        // 엔진이 정한 코드는 길이·뜻을 알 수 없어 저장하지 않고 우리 코드로 바꾼다.
        if (failed.retryable()) {
          countFailure(row, row.engineJobId(), "ENGINE_FAILED", NextSubmit.NEW_KEY);
        } else {
          failNow(row, row.engineJobId(), "AUDIO_REJECTED");
        }
      }
    }
  }

  /** 새 전문을 한 번에 바꿔 넣는다 — 그 전까지 옛 전문·화자 이름이 그대로 보인다. */
  private void saveTranscript(RecordingRow row, SpeechResult.Done done) {
    List<Utterance> utterances = clean(done);
    saveIfMine(
        row,
        row.engineJobId(),
        now -> {
          recordings.replaceTranscript(now.id(), utterances);
          recordings.markReady(now.id(), engine.name(), done.diarized());
          changed(now, null);
          return Saved.DROP_JOB;
        });
  }

  /** 엔진 호출 실패를 종류에 따라 기다림·세기·바로 끝냄으로 나눈다. */
  private void engineFailed(RecordingRow row, SpeechEngineException e) {
    if (releasedByShutdown(row)) {
      return;
    }
    log.warn("음성 변환 엔진 호출 실패 id={} reason={} ({})", row.id(), e.reason(), e.getMessage());
    String jobId = row.engineJobId();
    switch (e.reason()) {
      case UNREACHABLE -> keepWaiting(row, jobId, "ENGINE_UNREACHABLE");
      // 접수를 계속 잃는 엔진에서 끝없이 돌지 않게 센다.
      case UNKNOWN_JOB -> countFailure(row, jobId, "ENGINE_JOB_LOST", NextSubmit.SAME_KEY);
      case REJECTED -> failNow(row, jobId, "ENGINE_REJECTED");
      // 조회가 실패해도 엔진의 작업은 멀쩡하거나 이미 끝났을 수 있다 — 세어서 끝내면 그 작업을 잃으니 기다린다.
      case ERROR -> {
        if (jobId == null) {
          countFailure(row, null, "ENGINE_ERROR", NextSubmit.KEEP);
        } else {
          keepWaiting(row, jobId, "ENGINE_ERROR");
        }
      }
    }
  }

  // ── 결과 쓰기(내 선점일 때만) ───────────────────────────────────────────

  /**
   * 행을 잠가 상태와 선점이 내가 잡은 그대로일 때만 {@code save} 를 하고, 커밋 뒤(트랜잭션 밖) 필요 없어진 엔진 작업을 지운다.
   *
   * @param jobId 지울 수 있는 엔진 작업. 없거나 건드리지 않을 때는 null
   */
  private void saveIfMine(RecordingRow claimed, String jobId, Function<RecordingRow, Saved> save) {
    Saved saved =
        tx.execute(
            st -> {
              RecordingRow now = recordings.lock(claimed.id()).orElse(null);
              boolean mine =
                  now != null
                      && now.status() == claimed.status()
                      && now.leaseUntil() != null
                      && now.leaseUntil().isEqual(claimed.leaseUntil());
              if (!mine) {
                log.info("녹음이 지워졌거나 선점이 바뀌어 결과를 버립니다 id={}", claimed.id());
                return Saved.NOT_MINE;
              }
              return save.apply(now);
            });
    dropJob(claimed, jobId, saved);
  }

  /** 닿지 못했거나 조회에 실패한 서비스를 기다린다 — 실패로 세지 않되, 기다리기 시작한 지 24시간이 지나면 끝낸다. */
  private void keepWaiting(RecordingRow row, String jobId, String code) {
    saveIfMine(
        row,
        jobId,
        now -> {
          if (waitedTooLong(now.engineWaitingSince())) {
            return finishFailed(now, code, now.attempts());
          }
          recordings.markWaiting(now.id());
          return Saved.KEEP_JOB;
        });
  }

  /** since 부터 최대 대기 시간이 지났는지. 재기 시작하지 않았으면(null) 아니다. */
  private static boolean waitedTooLong(OffsetDateTime since) {
    return since != null && since.isBefore(OffsetDateTime.now().minus(MAX_WAIT));
  }

  /** 다시 해 볼 만한 실패를 한 번 센다. 3번째면 끝낸다. */
  private void countFailure(RecordingRow row, String jobId, String code, NextSubmit next) {
    saveIfMine(
        row,
        jobId,
        now -> {
          int attempts = now.attempts() + 1;
          if (attempts >= MAX_ATTEMPTS) {
            return finishFailed(now, code, attempts);
          }
          recordings.markAttemptFailed(
              now.id(),
              attempts,
              BACKOFF.get(attempts - 1),
              next != NextSubmit.KEEP,
              next == NextSubmit.NEW_KEY);
          // 같은 키로 다시 접수할 때는 지우지 않는다 — 늦게 닿은 삭제가 새로 접수한 작업을 지울 수 있다.
          return next == NextSubmit.NEW_KEY ? Saved.DROP_JOB : Saved.KEEP_JOB;
        });
  }

  /** 다시 해도 같은 실패 — 바로 끝낸다. */
  private void failNow(RecordingRow row, String jobId, String code) {
    saveIfMine(row, jobId, now -> finishFailed(now, code, now.attempts() + 1));
  }

  /** 실패로 끝낸다. 이미 전문이 있는 녹음(다시 변환)은 READY 로 돌아가 옛 전문을 쓰고 사유만 남긴다. */
  private Saved finishFailed(RecordingRow now, String code, int attempts) {
    boolean hasTranscript = now.readyAt() != null;
    recordings.markFailed(
        now.id(),
        hasTranscript ? RecordingStatus.READY : RecordingStatus.FAILED,
        hasTranscript ? null : now.status().name(),
        code,
        attempts);
    changed(now, null);
    return Saved.DROP_JOB;
  }

  /**
   * 필요 없어진 엔진 작업을 지운다(트랜잭션 밖). 선점만 잃었으면 지우지 않는다 — 이어받은 쪽이 같은 키로 같은 작업을 쓴다. 녹음이 지워졌으면 이어받을 쪽이 없으니
   * 지운다.
   */
  private void dropJob(RecordingRow row, String jobId, Saved saved) {
    if (jobId == null || saved == Saved.KEEP_JOB) {
      return;
    }
    if (saved == Saved.DROP_JOB
        || Boolean.TRUE.equals(tx.execute(st -> recordings.find(row.id()).isEmpty()))) {
      engine.discard(jobId);
    }
  }

  /** 서버가 내려가며 끊긴 호출이면 실패로 세지 않고 선점만 놓는다 — 배포 때마다 횟수가 쌓이거나 선점이 끝날 때까지 기다리지 않게. */
  private boolean releasedByShutdown(RecordingRow row) {
    // 중단 표시가 있으면 DB 연결을 빌릴 수 없어 잠깐 걷었다가 되돌린다.
    if (!Thread.interrupted()) {
      return false;
    }
    try {
      saveIfMine(
          row,
          null,
          now -> {
            recordings.releaseLease(now.id());
            return Saved.KEEP_JOB;
          });
    } finally {
      Thread.currentThread().interrupt();
    }
    return true;
  }

  // ── 다시 시도 ───────────────────────────────────────────────────────────

  /**
   * 실패한 녹음의 「다시 시도」와 준비된 녹음의 「다시 변환」. 편집 권한이 필요하다. m4a 가 있으면 소리 변환은 다시 하지 않는다. 준비된 녹음은 새 전문이 올 때까지
   * 옛 전문을 그대로 둔다.
   */
  public void retry(long callerId, long recordingId) {
    tx.executeWithoutResult(
        st -> {
          // 없는 녹음은 볼 수 없는 노트와 같은 404 로 답한다.
          RecordingRow found =
              recordings
                  .find(recordingId)
                  .orElseThrow(() -> new WikiPageNotFoundException(recordingId));
          // 겹친 이동·삭제를 기다려 옮겨진 뒤의 권한으로 본다(WP-3458). 노트 행 → 녹음 행 순이라 녹음 행은 그 뒤에 잠근다.
          access.lockForEdit(callerId, found.pageId());
          RecordingRow row =
              recordings
                  .lock(recordingId)
                  .orElseThrow(() -> new WikiPageNotFoundException(recordingId));
          access.requireUsable();
          if (row.status() != RecordingStatus.READY && !row.canRetry()) {
            throw RecordingException.notRetryable();
          }
          recordings.restart(recordingId, restartStage(row));
          changed(row, callerId);
          publisher.publishEvent(new RecordingAdvanceRequested(TenantContext.get(), recordingId));
        });
  }

  /** 다시 시작할 단계 — 남아 있는 소리로 정한다. 하나도 없으면 409. */
  private RecordingStatus restartStage(RecordingRow row) {
    if (row.audioDeletedAt() == null) {
      if (recordings.findAudioFileId(row.id()).isPresent()) {
        return RecordingStatus.TRANSCRIBING;
      }
      if (row.sourceFileId() != null) {
        return RecordingStatus.CONVERTING;
      }
    }
    throw RecordingException.audioDeleted();
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────

  /** 상태가 바뀌었음을 알린다(쓰기 트랜잭션 안). actorId 가 null 이면 행위자 없음. */
  private void changed(RecordingRow row, Long actorId) {
    pages
        .findSpaceId(row.pageId())
        .ifPresent(
            spaceId ->
                notifier.recordingChanged(
                    ResourceChangedEvent.OP_UPDATED, spaceId, row.pageId(), actorId));
  }

  /**
   * 엔진이 준 발화를 저장할 수 있게 다듬는다 — NUL 문자(PostgreSQL 이 거절한다)와 빈 글을 빼고, 음수 시각은 0 으로, 끝이 시작보다 앞이면 시작에 맞춘 뒤
   * 시작 순으로 1번부터 번호를 매긴다. 화자를 구분하지 않은 결과의 화자 번호는 뜻이 없어 버린다.
   */
  private static List<Utterance> clean(SpeechResult.Done done) {
    List<Utterance> kept = new ArrayList<>();
    for (Utterance u : done.utterances()) {
      String text = u.text() == null ? "" : u.text().replace("\u0000", "").strip();
      if (text.isEmpty()) {
        continue;
      }
      long start = Math.max(0, u.startMs());
      Integer speaker = done.diarized() ? u.speakerNo() : null;
      kept.add(new Utterance(0, start, Math.max(start, u.endMs()), speaker, text));
    }
    kept.sort(Comparator.comparingLong(Utterance::startMs));
    for (int i = 0; i < kept.size(); i++) {
      Utterance u = kept.get(i);
      kept.set(i, new Utterance(i + 1, u.startMs(), u.endMs(), u.speakerNo(), u.text()));
    }
    return kept;
  }

  /** 원본 이름의 소리 확장자를 m4a 로 바꾼다. 다른 점 뒤는 이름의 일부(예: 「2026.12.22 회의」)라 그대로 두고, 늘어난 이름은 저장 칸 길이에 맞춘다. */
  private static String m4aName(String fileName) {
    return SafeFileNames.fitLength(AUDIO_EXTENSION.matcher(fileName).replaceFirst("") + ".m4a");
  }
}
