package com.workplace.wiki.recording.service;

import static com.workplace.jooq.Tables.FILE;

import com.workplace.file.storage.FilePathBuilder;
import com.workplace.file.storage.FileStore;
import com.workplace.file.storage.StorageDomain;
import com.workplace.global.util.AfterCommit;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Component;

/** 녹음 소리 파일을 저장소와 file 표에 넣는다 — 노트 용량에 들어가고, 만료(expires_at)를 두지 않는다. */
@Component
@RequiredArgsConstructor
public class RecordingFileStorage {

  /** 판정한 MIME 별 저장 확장자. */
  private static final Map<String, String> EXTENSIONS =
      Map.of(
          "audio/mpeg", "mp3",
          "audio/mp4", "m4a",
          "audio/wav", "wav",
          "audio/webm", "webm",
          "audio/ogg", "ogg",
          "audio/flac", "flac",
          "audio/aac", "aac");

  private final DSLContext dsl;
  private final FilePathBuilder pathBuilder;
  private final FileStore fileStore;

  /**
   * 임시 파일을 저장 경로로 옮기고(복사 없음) file 행을 만든다. 쓰기 트랜잭션 안에서 부른다 — 롤백되면 옮긴 파일을 지운다.
   *
   * @return file.id
   */
  public long store(long uploaderId, String originalName, String mimeType, Path source) {
    // 저장 경로는 사용자 이름이 아니라 판정한 MIME 으로 만든다 — 경로는 오류·로그에 남고, 점 뒤의 긴 꼬리는 파일 이름 한도를 넘는다.
    String path =
        pathBuilder.build(StorageDomain.WIKI, "recording." + EXTENSIONS.getOrDefault(mimeType, ""));
    long size;
    try {
      size = Files.size(source);
    } catch (IOException e) {
      throw new UncheckedIOException("녹음 파일 크기를 읽지 못했습니다", e);
    }
    fileStore.deleteOnRollback(path);
    fileStore.moveFrom(path, source);
    return dsl.insertInto(FILE)
        .set(FILE.ORIGINAL_NAME, originalName)
        .set(FILE.STORED_NAME, path)
        .set(FILE.MIME_TYPE, mimeType)
        .set(FILE.SIZE_BYTES, size)
        .set(FILE.CATEGORY, "ATTACHMENT")
        .set(FILE.STORAGE_PATH, path)
        .set(FILE.UPLOADED_BY, uploaderId)
        .returning(FILE.ID)
        .fetchSingle()
        .getId();
  }

  /** file 행이 가리키는 소리의 절대 경로. 행이 없으면 빈 값(트랜잭션 안에서 부른다). */
  public Optional<Path> find(long fileId) {
    return dsl.select(FILE.STORAGE_PATH)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOptional(FILE.STORAGE_PATH)
        .map(fileStore::resolve);
  }

  /** file 행을 지우고, 커밋되면 소리 파일도 지운다 — 롤백되면 파일이 남아 있어야 한다. */
  public void delete(long fileId) {
    dsl.deleteFrom(FILE)
        .where(FILE.ID.eq(fileId))
        .returning(FILE.STORAGE_PATH)
        .fetchOptional(FILE.STORAGE_PATH)
        .ifPresent(path -> AfterCommit.run(() -> fileStore.deleteQuietly(path)));
  }

  /**
   * 다른 디스크의 임시 파일을 저장소 루트 아래로 복사한다 — 뒤이은 {@link #store} 가 이름만 바꾸게 해, 큰 복사를 트랜잭션 밖에서 끝낸다. 자리는 올리기 임시
   * 파일과 같다(테넌트 삭제 때 함께 지워진다). 남은 파일은 부른 쪽이 지운다.
   */
  public Path stage(long tenantId, long recordingId, Path source) {
    Path dir = fileStore.uploadDir(tenantId);
    Path target = null;
    try {
      Files.createDirectories(dir);
      target = Files.createTempFile(dir, "rec-" + recordingId + ".", ".m4a");
      Files.copy(source, target, StandardCopyOption.REPLACE_EXISTING);
      return target;
    } catch (IOException e) {
      if (target != null) {
        FileStore.deleteQuietly(target);
      }
      throw new UncheckedIOException("변환한 녹음을 저장소로 옮기지 못했습니다", e);
    }
  }
}
