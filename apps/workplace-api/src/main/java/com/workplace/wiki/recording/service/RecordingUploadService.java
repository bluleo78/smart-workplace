package com.workplace.wiki.recording.service;

import com.workplace.file.api.StorageQuotaGuard;
import com.workplace.file.storage.ChunkPartFiles;
import com.workplace.file.storage.FileStore;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AfterCommit;
import com.workplace.global.util.SafeFileNames;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.RecordingResponse;
import com.workplace.wiki.recording.dto.RecordingStartResponse;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.dto.RecordingUploadResponse;
import com.workplace.wiki.recording.dto.StartRecordingRequest;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository.ExpiredUpload;
import com.workplace.wiki.repository.WikiPageRepository;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.unit.DataSize;

/**
 * 노트 녹음 나눠 올리기(WP-3231) — 시작(바이트 전 검사·UPLOADING 행) → 조각 PUT(offset = 받은 바이트일 때만) → 완료(내용 검사·file 행·
 * CONVERTING). 진행 상태는 wiki_recording 행이 기준이고, 쓰기는 행 잠금으로 줄 세운다.
 *
 * <p>임시 파일: {@code {저장소 루트}/tenant-{t}/upload-sessions/rec-{id}.part} — 테넌트 삭제 때 함께 지워지는 자리다. 파일
 * 이름은 로그에 남기지 않는다(id 만).
 */
@Slf4j
@Service
public class RecordingUploadService {

  /** {@link #appendLocked} 가 임시 파일 유실로 행을 지웠음을 알리는 값 — 받은 바이트와 겹치지 않는 음수. */
  private static final long PART_LOST = -1L;

  /** 버려진 올리기 만료의 하한. */
  private static final Duration MIN_UPLOAD_EXPIRY = Duration.ofHours(1);

  private final WikiRecordingRepository recordings;
  private final RecordingPolicyRepository policies;
  private final RecordingAccess access;
  private final RecordingFileStorage files;
  private final StorageQuotaGuard quota;
  private final WikiChangeNotifier notifier;
  private final WikiPageRepository pages;
  private final ApplicationEventPublisher publisher;
  private final TransactionTemplate tx;

  private final long maxBytes;
  private final int maxPerPage;
  private final long chunkSize;

  /** 조각 하나로 받을 최대 바이트 — 조각 크기의 두 배까지 여유를 둔다. */
  private final long maxChunkBytes;

  /** 마지막으로 바뀐 뒤 이만큼 지난 올리기는 버려진 것으로 보고 지운다. */
  private final Duration uploadExpiry;

  public RecordingUploadService(
      WikiRecordingRepository recordings,
      RecordingPolicyRepository policies,
      RecordingAccess access,
      RecordingFileStorage files,
      StorageQuotaGuard quota,
      WikiChangeNotifier notifier,
      WikiPageRepository pages,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager,
      @Value("${workplace.wiki.recording.max-bytes:1073741824}") long maxBytes,
      @Value("${workplace.wiki.recording.max-per-page:20}") int maxPerPage,
      @Value("${workplace.wiki.recording.upload.chunk-size:8MB}") String chunkSize,
      @Value("${workplace.wiki.recording.upload.expiry:24h}") Duration uploadExpiry) {
    // 변환 결과를 받는 임시 파일(최대 22분)도 이 시간으로 정리한다 — 짧으면 쓰는 중인 파일을 지운다.
    if (uploadExpiry.compareTo(MIN_UPLOAD_EXPIRY) < 0) {
      throw new IllegalArgumentException(
          "workplace.wiki.recording.upload.expiry 는 1시간 이상이어야 합니다: " + uploadExpiry);
    }
    this.recordings = recordings;
    this.policies = policies;
    this.access = access;
    this.files = files;
    this.quota = quota;
    this.notifier = notifier;
    this.pages = pages;
    this.publisher = publisher;
    this.tx = new TransactionTemplate(txManager);
    this.maxBytes = maxBytes;
    this.maxPerPage = maxPerPage;
    this.chunkSize = DataSize.parse(chunkSize).toBytes();
    this.maxChunkBytes = this.chunkSize * 2;
    this.uploadExpiry = uploadExpiry;
  }

  /** 올리기 시작 — 바이트를 받기 전에 권한·사용 가능 여부·파일 상한·회사 용량·노트당 개수를 본다. */
  @Transactional
  public RecordingStartResponse start(long callerId, long pageId, StartRecordingRequest req) {
    long spaceId = access.requireEditor(callerId, pageId);
    access.requireUsable();
    long size = req.size();
    if (size > maxBytes) {
      throw RecordingException.tooLarge(maxBytes);
    }
    // 먼저 테넌트 잠금을 잡는다 — 그 뒤의 열린 올리기 합과 개수 세기가 동시 시작끼리 어긋나지 않는다.
    quota.lockTenant();
    // 올리는 중인 녹음은 아직 file 행이 없어 사용량에 안 잡힌다 — 선언 크기를 더해 본다.
    quota.assertWithinQuotaLocked(size + recordings.sumUploadingBytes());
    if (recordings.countByPage(pageId) >= maxPerPage) {
      throw RecordingException.limit(maxPerPage);
    }
    long id =
        recordings.insertUploading(
            pageId, callerId, SafeFileNames.sanitize(req.fileName(), "recording"), size);
    notifier.recordingChanged(ResourceChangedEvent.OP_CREATED, spaceId, pageId, callerId);
    return new RecordingStartResponse(id, chunkSize, 0);
  }

  /** 이어 올리기용 상태 — 올린 사람만. */
  @Transactional(readOnly = true)
  public RecordingUploadResponse status(long callerId, long recordingId) {
    RecordingRow row = recordings.find(recordingId).orElseThrow(() -> notFound(recordingId));
    requireUploader(callerId, row);
    return new RecordingUploadResponse(row.id(), chunkSize, row.receivedBytes(), row.totalBytes());
  }

  /**
   * 조각 받기. 본문을 받는 동안에는 트랜잭션(DB 연결·행 잠금)을 쥐지 않는다 — 짧은 트랜잭션으로 미리 본 뒤 조각 임시 파일에 받고, 다시 짧은 트랜잭션에서 행을 잠가
   * 확인하고 붙인다.
   *
   * @param contentLength 요청의 Content-Length(모르면 -1)
   * @return 이 조각까지 받은 바이트
   */
  public long receiveChunk(
      long callerId, long recordingId, long offset, long contentLength, InputStream body) {
    RecordingRow pre =
        tx.execute(
            st -> {
              RecordingRow row =
                  recordings.find(recordingId).orElseThrow(() -> notFound(recordingId));
              requireUploader(callerId, row);
              access.requireUsable();
              requireAt(row, offset);
              return row;
            });
    long remaining = pre.totalBytes() - offset;
    if (contentLength > maxChunkBytes) {
      throw RecordingException.chunkTooLarge(maxChunkBytes);
    }
    if (contentLength > remaining) {
      throw beyondSize();
    }

    Path part = files.partPath(pre.tenantId(), recordingId);
    Path staged = null;
    try {
      staged = files.createTemp(pre.tenantId(), recordingId, ".chunk");
      long n = receiveBody(body, staged, remaining);
      if (n == 0) {
        throw RecordingException.invalidChunk("빈 조각입니다");
      }
      Path chunk = staged;
      long received = tx.execute(st -> appendLocked(callerId, recordingId, offset, part, chunk, n));
      if (received == PART_LOST) {
        // 행을 지운 트랜잭션은 커밋됐다 — 404 로 알려 화면이 처음부터 다시 올리게 한다.
        throw notFound(recordingId);
      }
      return received;
    } catch (IOException e) {
      // 서버 디스크 쓰기 실패 — 받은 바이트(행)는 그대로라 같은 조각을 다시 보내면 된다.
      throw new UncheckedIOException("업로드 조각을 저장하지 못했습니다", e);
    } finally {
      if (staged != null) {
        FileStore.deleteQuietly(staged);
      }
    }
  }

  /**
   * 올리기 완료 — 내용을 검사해 원본을 file 로 저장하고 CONVERTING 으로 넘긴다. 이미 완료한 녹음이면 아무것도 바꾸지 않고 지금 상태를 돌려준다.
   *
   * <p>내용 검사 실패·임시 파일 유실은 행을 지우는 것이 커밋돼야 해서(개수·용량 자리가 남지 않게), 트랜잭션 안에서는 던지지 않고 값으로 받아 밖에서 던진다.
   */
  public RecordingResponse complete(long callerId, long recordingId) {
    Completion result = tx.execute(st -> completeLocked(callerId, recordingId));
    if (result.rejected() != null) {
      throw result.rejected();
    }
    return result.response();
  }

  /**
   * 지금 테넌트의 버려진 올리기를 지운다(정리 작업 전용, 트랜잭션 밖에서 부른다) — 화면을 닫았거나 완료가 용량 초과·오류로 되돌려진 뒤 다시 오지 않은 행이 용량 합계와
   * 노트당 개수를 계속 차지하지 않게. 이어 주인 없이 남은 옛 임시 파일도 지운다.
   *
   * @return 지운 올리기 수
   */
  public int purgeExpired() {
    long tenantId = TenantContext.require();
    List<ExpiredUpload> expired =
        tx.execute(
            st -> {
              List<ExpiredUpload> deleted = recordings.deleteIdleUploads(uploadExpiry);
              // 한 노트에서 여러 건을 지워도 알림은 노트당 한 번이다.
              deleted.stream()
                  .map(ExpiredUpload::pageId)
                  .distinct()
                  .forEach(
                      pageId ->
                          pages
                              .findSpaceId(pageId)
                              .ifPresent(
                                  spaceId ->
                                      notifier.recordingChanged(
                                          ResourceChangedEvent.OP_DELETED, spaceId, pageId, null)));
              return deleted;
            });
    // 행을 지운 것이 커밋된 뒤다 — 늦게 온 조각은 행이 없어 이 파일을 다시 만들지 못한다.
    expired.forEach(upload -> FileStore.deleteQuietly(files.partPath(tenantId, upload.id())));
    files.deleteStaleTemps(
        tenantId,
        Instant.now().minus(uploadExpiry),
        ids -> tx.execute(st -> recordings.findUploading(ids)));
    return expired.size();
  }

  /** 완료 트랜잭션의 결과 — 응답 또는 커밋 뒤 던질 거절 중 하나. */
  private record Completion(RecordingResponse response, RuntimeException rejected) {}

  private Completion completeLocked(long callerId, long recordingId) {
    RecordingRow row = recordings.lock(recordingId).orElseThrow(() -> notFound(recordingId));
    long spaceId = requireUploader(callerId, row);
    if (row.status() != RecordingStatus.UPLOADING) {
      return new Completion(toResponse(row), null);
    }
    access.requireUsable();
    if (row.receivedBytes() != row.totalBytes()) {
      throw RecordingException.incomplete(row.receivedBytes());
    }
    Path part = files.partPath(row.tenantId(), recordingId);
    if (partSize(part) != row.totalBytes()) {
      discard(callerId, spaceId, row, part);
      return new Completion(null, notFound(recordingId));
    }
    String mime;
    try {
      mime = AudioSniffer.detect(part).orElse(null);
    } catch (IOException e) {
      throw new UncheckedIOException("녹음 파일을 읽지 못했습니다", e);
    }
    if (mime == null) {
      discard(callerId, spaceId, row, part);
      return new Completion(null, RecordingException.notAudio());
    }
    // 시작 뒤 다른 올리기가 용량을 채웠을 수 있다 — 저장 직전에 잠그고 다시 본다.
    quota.assertWithinQuotaLocked(row.totalBytes());
    long fileId = files.store(callerId, row.fileName(), mime, part);
    recordings.markConverting(recordingId, fileId);
    notifier.recordingChanged(ResourceChangedEvent.OP_UPDATED, spaceId, row.pageId(), callerId);
    // 커밋되면 다음 주기를 기다리지 않고 바로 변환을 시작한다.
    publisher.publishEvent(new RecordingAdvanceRequested(row.tenantId(), recordingId));
    return new Completion(toResponse(recordings.find(recordingId).orElseThrow()), null);
  }

  /** 잠근 행 아래에서 다시 확인하고 임시 파일의 받은 위치에 조각을 붙인다. */
  private long appendLocked(
      long callerId, long recordingId, long offset, Path part, Path chunk, long n) {
    RecordingRow row = recordings.lock(recordingId).orElseThrow(() -> notFound(recordingId));
    long spaceId = requireUploader(callerId, row);
    // 본문을 받는 사이에 완료됐거나 다른 요청이 같은 위치를 채웠을 수 있다.
    requireAt(row, offset);
    if (offset + n > row.totalBytes()) {
      throw beyondSize();
    }
    // 받은 바이트보다 짧은 임시 파일에 이어 쓰면 0 으로 찬 구멍이 생긴다 — 이어 갈 수 없으니 지우고 처음부터 받는다.
    if (offset > 0 && partSize(part) < offset) {
      discard(callerId, spaceId, row, part);
      return PART_LOST;
    }
    try {
      ChunkPartFiles.append(part, offset, chunk, n);
    } catch (IOException e) {
      throw new UncheckedIOException("업로드 조각을 저장하지 못했습니다", e);
    }
    recordings.updateReceived(recordingId, offset + n);
    return offset + n;
  }

  /** 이어 갈 수 없는 올리기를 지운다 — 행은 현재 트랜잭션에서, 임시 파일은 커밋 뒤에. */
  private void discard(long callerId, long spaceId, RecordingRow row, Path part) {
    log.warn("녹음 올리기를 버립니다 id={}", row.id());
    recordings.delete(row.id());
    notifier.recordingChanged(ResourceChangedEvent.OP_DELETED, spaceId, row.pageId(), callerId);
    AfterCommit.run(() -> FileStore.deleteQuietly(part));
  }

  private long receiveBody(InputStream body, Path staged, long remaining) throws IOException {
    try {
      return ChunkPartFiles.receive(body, staged, Math.min(maxChunkBytes, remaining));
    } catch (ChunkPartFiles.TooLargeException e) {
      throw e.readBytes() > remaining
          ? beyondSize()
          : RecordingException.chunkTooLarge(maxChunkBytes);
    } catch (ChunkPartFiles.AbortedException e) {
      throw RecordingException.invalidChunk("조각을 끝까지 받지 못했습니다. 다시 보내 주세요");
    }
  }

  /** 편집 권한이 있고 그 녹음을 올리기 시작한 사람이어야 한다. 남의 올리기는 없는 것처럼 404. 페이지의 공간 id 를 돌려준다. */
  private long requireUploader(long callerId, RecordingRow row) {
    long spaceId = access.requireEditor(callerId, row.pageId());
    if (row.createdBy() != callerId) {
      throw notFound(row.id());
    }
    return spaceId;
  }

  /** 올리는 중이고 offset 이 받은 바이트와 같아야 한다. */
  private static void requireAt(RecordingRow row, long offset) {
    if (row.status() != RecordingStatus.UPLOADING) {
      throw RecordingException.notUploading();
    }
    if (offset != row.receivedBytes()) {
      throw RecordingException.offsetMismatch(row.receivedBytes());
    }
  }

  private RecordingResponse toResponse(RecordingRow row) {
    Integer retentionDays = policies.find(TenantContext.get()).retentionDays();
    OffsetDateTime from = row.readyAt() != null ? row.readyAt() : row.createdAt();
    return new RecordingResponse(
        row.id(),
        row.startedAt(),
        row.startedAtConfirmed(),
        row.durationMs(),
        row.status(),
        row.failedStage(),
        row.errorCode(),
        row.diarized(),
        recordings.findSpeakers(row.id()),
        row.audioDeletedAt(),
        retentionDays == null ? null : from.plusDays(retentionDays),
        row.canRetry());
  }

  /** 없는 녹음은 볼 수 없는 노트와 같은 404 로 답한다 — 문구 차이로 존재 여부가 드러나지 않게. */
  private static WikiPageNotFoundException notFound(long recordingId) {
    return new WikiPageNotFoundException(recordingId);
  }

  private static RecordingException beyondSize() {
    return RecordingException.invalidChunk("조각이 파일 크기를 넘습니다");
  }

  private static long partSize(Path part) {
    try {
      return ChunkPartFiles.size(part);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
