package com.workplace.wiki.recording.service;

import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AfterCommit;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository.LockedRecording;
import com.workplace.wiki.repository.WikiAttachmentRepository;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 녹음의 소리 파일을 회수한다(WP-3231·WP-3232) — 녹음 행이 사라져도 가리키던 file 행은 남아, 먼저 지우지 않으면 영영 용량을 차지한다. 노트 첨부
 * 회수({@code WikiAttachmentService.reclaimPageTree})와 같은 방식이다.
 *
 * <p>세 경우가 있다 — 노트를 지울 때({@link #reclaimPages}), 녹음 하나를 지울 때({@link #reclaimRecording}), 보관 기간이 지나
 * 소리만 지울 때({@link #removeAudio}). 모두 부르는 쪽 트랜잭션 안에서 행을 먼저 잠그고, 저장소의 파일은 커밋된 뒤에만 지운다(롤백되면 파일이 남아야
 * 한다).
 */
@Component
@RequiredArgsConstructor
public class RecordingReclaimer {

  private final WikiRecordingRepository recordings;
  private final RecordingFileStorage files;
  private final WikiAttachmentRepository attachments;
  private final FileStore fileStore;
  private final ApplicationEventPublisher publisher;

  /**
   * 페이지들의 녹음 파일(원본·변환한 소리·올리던 임시 파일)과 엔진에 남은 작업을 지운다. 페이지를 지우는 트랜잭션 안에서, 페이지 행을 잠근 뒤 지우기 <b>전에</b>
   * 하위 페이지까지 모두 넘겨 부른다. 녹음 행은 페이지 삭제의 CASCADE 로 사라진다. 권한은 부르는 쪽이 본다.
   */
  public void reclaimPages(List<Long> pageIds) {
    // 먼저 잠근다 — 진행 중인 완료·변환 저장이 막 넣은 파일을 놓치면 그 파일이 주인 없이 남는다.
    reclaimLocked(recordings.lockOfPages(pageIds));
  }

  /**
   * 녹음 하나를 지운다 — 행을 잠그고, 소리 파일(file 행)·녹음 행을 지우고, 커밋 뒤 디스크 파일·올리던 임시 파일·엔진 작업을 지운다. 쓰기 트랜잭션 안에서 부르고
   * 권한은 부르는 쪽이 본다. 그 사이 이미 지워졌으면 아무것도 하지 않는다.
   *
   * @return 행을 지웠으면 true, 이미 없었으면 false(부르는 쪽이 감사·이벤트를 건너뛴다)
   */
  public boolean reclaimRecording(long recordingId) {
    // lock 은 노트 행을 먼저 KEY SHARE 로 잡아 노트·공간 삭제와 잠금 순서를 맞춘다.
    Optional<RecordingRow> row = recordings.lock(recordingId);
    if (row.isEmpty()) {
      return false;
    }
    reclaimLocked(List.of(new LockedRecording(recordingId, row.get().engineJobId())));
    recordings.delete(recordingId);
    return true;
  }

  /**
   * 보관 기간이 지난 녹음의 소리만 지운다 — 원본·변환한 소리의 file 행을 지우고(FK 가 원본·조각의 file id 를 NULL 로 바꾼다) 소리를 지웠다고 표시한다.
   * 전문·화자는 남긴다. 쓰기 트랜잭션 안에서 부른다.
   *
   * @return 지웠으면 잠근 녹음 행(부르는 쪽이 알림에 쓴다). 이미 지워졌거나, 올리는 중이거나, 변환·전사가 선점 중이면(읽던 파일이 사라지면 실패로 끝난다) 빈 값
   *     — 다음 회차에 다시 본다
   */
  public Optional<RecordingRow> removeAudio(long recordingId) {
    Optional<RecordingRow> locked = recordings.lock(recordingId);
    if (locked.isEmpty()) {
      return Optional.empty();
    }
    RecordingRow row = locked.get();
    if (row.audioDeletedAt() != null
        || row.status() == RecordingStatus.UPLOADING
        || recordings.isLeased(recordingId)) {
      return Optional.empty();
    }
    deleteAudioFiles(List.of(recordingId));
    recordings.markAudioDeleted(recordingId);
    return locked;
  }

  /** 잠근 녹음들의 소리 파일·엔진 작업·올리던 임시 파일을 지운다(file 행은 지금, 디스크는 커밋 뒤). */
  private void reclaimLocked(List<LockedRecording> locked) {
    if (locked.isEmpty()) {
      return;
    }
    List<Long> recordingIds = locked.stream().map(LockedRecording::id).toList();
    deleteAudioFiles(recordingIds);
    List<String> jobIds =
        locked.stream().map(LockedRecording::engineJobId).filter(Objects::nonNull).toList();
    if (!jobIds.isEmpty()) {
      // 진행 중이던 엔진에도 회의 소리·결과가 남아 있다 — 커밋된 뒤에 지우게 한다.
      publisher.publishEvent(new RecordingJobsAbandoned(jobIds));
    }
    long tenantId = TenantContext.require();
    List<Path> parts = recordingIds.stream().map(id -> files.partPath(tenantId, id)).toList();
    AfterCommit.run(() -> parts.forEach(FileStore::deleteQuietly));
  }

  /** 녹음들이 가리키는 소리 파일(원본·변환한 조각)의 file 행을 지우고, 커밋되면 디스크에서도 지운다. */
  private void deleteAudioFiles(List<Long> recordingIds) {
    List<Long> fileIds = recordings.findFileIds(recordingIds);
    if (fileIds.isEmpty()) {
      return;
    }
    // 행을 지우면 경로를 알 수 없으니 먼저 읽고, 소리 파일은 커밋된 뒤에 지운다.
    List<String> paths = files.findStoragePaths(fileIds);
    attachments.deleteFileRows(fileIds);
    AfterCommit.run(() -> paths.forEach(fileStore::deleteQuietly));
  }
}
