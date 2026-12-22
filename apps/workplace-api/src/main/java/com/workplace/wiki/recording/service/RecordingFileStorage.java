package com.workplace.wiki.recording.service;

import static com.workplace.jooq.Tables.FILE;

import com.workplace.file.storage.FilePathBuilder;
import com.workplace.file.storage.FileStore;
import com.workplace.file.storage.StorageDomain;
import com.workplace.global.util.AfterCommit;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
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

  /** 녹음 임시 파일 이름 — {@code rec-{id}.part}(모으는 파일), {@code rec-{id}.{임의}.chunk·m4a}(조각·변환 결과). */
  private static final String TEMP_PREFIX = "rec-";

  private static final String PART_SUFFIX = ".part";

  private static final Pattern TEMP_NAME = Pattern.compile("rec-(\\d{1,18})\\..+");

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

  /** 소리 파일의 절대 경로와 저장된 원래 이름 — 재생·내려받기 응답이 쓴다. */
  public record StoredAudio(Path path, String originalName) {}

  /** file 행이 가리키는 소리의 경로와 원래 이름. 행이 없으면 빈 값(트랜잭션 안에서 부른다). */
  public Optional<StoredAudio> findStored(long fileId) {
    return dsl.select(FILE.STORAGE_PATH, FILE.ORIGINAL_NAME)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOptional(r -> new StoredAudio(fileStore.resolve(r.value1()), r.value2()));
  }

  /** file 행들이 가리키는 저장 경로 — 묶음으로 지우기 전에 읽는다. */
  public List<String> findStoragePaths(Collection<Long> fileIds) {
    return dsl.select(FILE.STORAGE_PATH)
        .from(FILE)
        .where(FILE.ID.in(fileIds))
        .fetch(FILE.STORAGE_PATH);
  }

  /** file 행을 지우고, 커밋되면 소리 파일도 지운다 — 롤백되면 파일이 남아 있어야 한다. */
  public void delete(long fileId) {
    dsl.deleteFrom(FILE)
        .where(FILE.ID.eq(fileId))
        .returning(FILE.STORAGE_PATH)
        .fetchOptional(FILE.STORAGE_PATH)
        .ifPresent(path -> AfterCommit.run(() -> fileStore.deleteQuietly(path)));
  }

  /** 녹음 하나의 조각을 모으는 임시 파일. 올리기 임시 폴더는 테넌트 삭제 때 함께 지워진다. */
  public Path partPath(long tenantId, long recordingId) {
    return fileStore.uploadDir(tenantId).resolve(partName(recordingId));
  }

  /**
   * 녹음 하나의 일시 파일을 새로 만든다 — 저장소와 같은 디스크라 뒤이은 {@link #store} 가 이름만 바꾸고, 파드의 작은 임시 폴더를 쓰지 않는다. 남은 파일은
   * 부른 쪽이 지운다(파드가 갑자기 죽어 남으면 {@link #deleteStaleTemps} 가 지운다).
   */
  public Path createTemp(long tenantId, long recordingId, String suffix) throws IOException {
    Path dir = fileStore.uploadDir(tenantId);
    Files.createDirectories(dir);
    return Files.createTempFile(dir, TEMP_PREFIX + recordingId + ".", suffix);
  }

  /**
   * {@code cutoff} 전에 마지막으로 쓴 녹음 임시 파일을 지운다. 올리는 중인 녹음의 모으는 파일은 남긴다. 드라이브 올리기의 임시 파일이 같은 폴더에 있어 녹음
   * 이름만 본다.
   *
   * @param stillUploading 녹음 id 들 중 아직 올리는 중인 것 — 폴더를 읽은 뒤에 물어, 그 사이 시작한 올리기를 놓치지 않는다
   */
  public void deleteStaleTemps(
      long tenantId, Instant cutoff, Function<Set<Long>, Set<Long>> stillUploading) {
    Map<Path, Long> stale = new HashMap<>();
    try (DirectoryStream<Path> dir =
        Files.newDirectoryStream(fileStore.uploadDir(tenantId), TEMP_PREFIX + "*")) {
      for (Path file : dir) {
        Matcher name = TEMP_NAME.matcher(file.getFileName().toString());
        if (name.matches() && writtenBefore(file, cutoff)) {
          stale.put(file, Long.valueOf(name.group(1)));
        }
      }
    } catch (NoSuchFileException e) {
      return; // 이 테넌트는 아직 올린 적이 없다.
    } catch (DirectoryIteratorException e) {
      // 도는 중의 읽기 오류는 검사 예외가 아닌 이 예외로 온다.
      throw new UncheckedIOException("녹음 임시 폴더를 읽지 못했습니다", e.getCause());
    } catch (IOException e) {
      throw new UncheckedIOException("녹음 임시 폴더를 읽지 못했습니다", e);
    }
    if (stale.isEmpty()) {
      return;
    }
    Set<Long> uploading = stillUploading.apply(Set.copyOf(stale.values()));
    stale.forEach(
        (file, recordingId) -> {
          boolean part = file.getFileName().toString().equals(partName(recordingId));
          if (!part || !uploading.contains(recordingId)) {
            FileStore.deleteQuietly(file);
          }
        });
  }

  /** 마지막으로 쓴 시각이 cutoff 보다 앞인지. 그 사이 사라진 파일은 아니다. */
  private static boolean writtenBefore(Path file, Instant cutoff) throws IOException {
    try {
      return Files.getLastModifiedTime(file).toInstant().isBefore(cutoff);
    } catch (NoSuchFileException e) {
      return false;
    }
  }

  private static String partName(long recordingId) {
    return TEMP_PREFIX + recordingId + PART_SUFFIX;
  }
}
