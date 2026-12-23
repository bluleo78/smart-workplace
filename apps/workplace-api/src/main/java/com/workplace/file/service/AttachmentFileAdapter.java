package com.workplace.file.service;

import static com.workplace.jooq.Tables.FILE;

import com.workplace.file.api.StagedFileClaimer;
import com.workplace.file.dto.StagedFileResponse;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.storage.FileStore;
import com.workplace.global.share.AttachmentFilePort;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import org.jooq.DSLContext;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/** {@link AttachmentFilePort} 구현(WP-3193) — 다른 첨부와 같은 스테이징 파일·클레임 규칙을 그대로 쓴다. */
@Service
public class AttachmentFileAdapter implements AttachmentFilePort {

  /** 감사 기록에 남기는 복사 출처 키. */
  private static final String COPY_SOURCE = "attachment";

  private final DSLContext dsl;
  private final StagedUploadService stagedUploadService;
  private final StagedFileClaimer stagedFileClaimer;
  private final FileStore fileStore;

  /** 파일 하나 상한 — 다른 첨부와 같은 값(25MB). */
  private final long maxFileBytes;

  public AttachmentFileAdapter(
      DSLContext dsl,
      StagedUploadService stagedUploadService,
      StagedFileClaimer stagedFileClaimer,
      FileStore fileStore,
      @Value("${workplace.storage.attachment.max-file-size-bytes:26214400}") long maxFileBytes) {
    this.dsl = dsl;
    this.stagedUploadService = stagedUploadService;
    this.stagedFileClaimer = stagedFileClaimer;
    this.fileStore = fileStore;
    this.maxFileBytes = maxFileBytes;
  }

  @Override
  public Attachment stage(long userId, MultipartFile file) {
    if (file == null) {
      throw new IllegalArgumentException("첨부할 파일을 골라 주세요");
    }
    if (file.getSize() > maxFileBytes) {
      throw new IllegalArgumentException(
          "파일은 하나에 " + (maxFileBytes / (1024 * 1024)) + "MB까지 첨부할 수 있습니다");
    }
    StagedFileResponse staged = stagedUploadService.createFromMultipart(userId, file);
    return new Attachment(staged.fileId(), staged.name(), staged.mimeType(), staged.sizeBytes());
  }

  // MANDATORY — 여기서 트랜잭션을 새로 열면 클레임과 정션 저장이 갈라져 StagedFileClaimer 의 MANDATORY 보호가 가려진다.
  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public void claim(long userId, List<Long> fileIds) {
    stagedFileClaimer.claim(userId, fileIds, StagedFileClaimer.Retention.PERMANENT);
  }

  @Override
  @Transactional
  public void expire(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) {
      return;
    }
    dsl.update(FILE)
        .set(FILE.EXPIRES_AT, OffsetDateTime.now())
        .where(FILE.ID.in(fileIds))
        .execute();
  }

  @Override
  public long copyOwned(long userId, long sourceFileId) {
    return stagedUploadService.createFromCopy(userId, sourceFileId, null, COPY_SOURCE).fileId();
  }

  @Override
  @Transactional(readOnly = true)
  public Content load(long fileId) {
    var row =
        dsl.select(FILE.ORIGINAL_NAME, FILE.MIME_TYPE, FILE.SIZE_BYTES, FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(fileId))
            .fetchOne();
    if (row == null) {
      throw new FileNotFoundException(fileId);
    }
    // 행은 있는데 저장소 객체가 없으면 스트리밍 도중의 500 대신 404.
    if (!fileStore.exists(row.value4())) {
      throw new FileBlobMissingException(fileId);
    }
    return new Content(fileStore.resolve(row.value4()), row.value1(), row.value2(), row.value3());
  }
}
