package com.workplace.wiki.recording.service;

import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AfterCommit;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository.LockedRecording;
import com.workplace.wiki.repository.WikiAttachmentRepository;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 노트를 완전히 지울 때 녹음의 소리 파일을 회수한다(WP-3231) — 녹음 행은 CASCADE 로 사라지지만 가리키던 file 행은 남아, 먼저 지우지 않으면 영영 용량을
 * 차지한다. 노트 첨부 회수({@code WikiAttachmentService.reclaimPageTree})와 같은 방식이다.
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
   * 하위 페이지까지 모두 넘겨 부른다. 권한은 부르는 쪽이 본다. 저장소의 파일은 커밋된 뒤에만 지운다.
   */
  public void reclaimPages(List<Long> pageIds) {
    // 먼저 잠근다 — 진행 중인 완료·변환 저장이 막 넣은 파일을 놓치면 그 파일이 주인 없이 남는다.
    List<LockedRecording> locked = recordings.lockOfPages(pageIds);
    if (locked.isEmpty()) {
      return;
    }
    List<Long> recordingIds = locked.stream().map(LockedRecording::id).toList();
    List<Long> fileIds = recordings.findFileIds(recordingIds);
    // 행을 지우면 경로를 알 수 없으니 먼저 읽고, 소리 파일은 커밋된 뒤에 지운다.
    List<String> paths = files.findStoragePaths(fileIds);
    attachments.deleteFileRows(fileIds);
    AfterCommit.run(() -> paths.forEach(fileStore::deleteQuietly));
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
}
