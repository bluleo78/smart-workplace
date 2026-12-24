package com.workplace.file.service;

import static com.workplace.jooq.Tables.FILE;

import com.workplace.file.api.InternalFileCategories;
import com.workplace.file.api.StorageQuotaGuard;
import com.workplace.file.dto.FileUploadResponse;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.file.storage.FilePathBuilder;
import com.workplace.file.storage.FileStore;
import com.workplace.file.storage.StorageDomain;
import com.workplace.global.util.SafeFileNames;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.extern.slf4j.Slf4j;
import org.jooq.DSLContext;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

@Service
@Slf4j
public class FileUploadService {

  // PDF·DOCUMENT 범주 mime 은 워커 extract._DOC_MIMES(문서 추출 상한)와 1:1 미러다(WP-803) — 바꾸면 양쪽을 함께 고친다.
  private static final Map<String, String> MIME_TO_CATEGORY =
      Map.ofEntries(
          Map.entry("image/png", "IMAGE"),
          Map.entry("image/jpeg", "IMAGE"),
          Map.entry("image/gif", "IMAGE"),
          Map.entry("image/webp", "IMAGE"),
          Map.entry("image/svg+xml", "IMAGE"),
          Map.entry("application/pdf", "PDF"),
          Map.entry("text/plain", "TEXT"),
          Map.entry("text/markdown", "TEXT"),
          Map.entry("application/json", "TEXT"),
          Map.entry("text/xml", "TEXT"),
          Map.entry("application/xml", "TEXT"),
          Map.entry("text/yaml", "TEXT"),
          Map.entry("application/x-yaml", "TEXT"),
          Map.entry("text/csv", "DATA"),
          Map.entry("application/csv", "DATA"),
          Map.entry(
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "DOCUMENT"),
          Map.entry("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "DATA"),
          // #735 추출 범위 확장에 따른 추가 — ExtractableTypes/MimeNormalizer 지원 목록과 동기화.
          Map.entry("text/html", "TEXT"),
          Map.entry("application/yaml", "TEXT"),
          Map.entry("application/javascript", "TEXT"),
          // WP-1323: 드라이브 텍스트 만들기 표(MimeNormalizer)의 형식 — 범주가 OTHER 로 빠지지 않게.
          Map.entry("text/javascript", "TEXT"),
          Map.entry("text/css", "TEXT"),
          Map.entry("text/tab-separated-values", "DATA"),
          Map.entry("application/x-sh", "TEXT"),
          Map.entry(
              "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              "DOCUMENT"),
          Map.entry("application/msword", "DOCUMENT"),
          Map.entry("application/vnd.ms-powerpoint", "DOCUMENT"),
          Map.entry("application/vnd.ms-excel", "DATA"),
          Map.entry("application/x-hwp", "DOCUMENT"),
          Map.entry("application/hwp+zip", "DOCUMENT"));

  /** 동영상 범주(WP-1519) — 표가 아니라 기본형 접두어(video/)로 정한다. 하위 형식(mp4·quicktime·webm·x-matroska 등)이 많아서. */
  static final String VIDEO = "VIDEO";

  // 카테고리별 첨부 사이즈 제한 (바이트).
  // PDF/DOCUMENT 는 스캔본·hwp·pptx 가 10MB 를 자주 넘어 크게 둔다(WP-803) — 변환기·워커 문서 상한과 같은 값.
  // VIDEO 는 촬영 영상(600~900MB)을 받으려고 1GB(WP-1519) — 파일당 multipart 상한(application.yml
  // max-file-size 1GB)과 같다. 드라이브는 WP-2600 부터 이 표를 쓰지 않고 파일당 상한 하나만 본다(이 표는 그 밖의 경로용).
  // DATA 는 예전 256MB 였지만 multipart 100MB 에 묶여 실효 100MB 였다. multipart 를 동영상 때문에 1GB 로 올리면서 동영상 외 형식이
  // 함께 커지지 않게 실효값 100MB 를 그대로 적는다(WP-1519).
  private static final Map<String, Long> CATEGORY_SIZE_LIMITS =
      Map.ofEntries(
          Map.entry("IMAGE", 10L * 1024 * 1024),
          Map.entry("PDF", 100L * 1024 * 1024),
          Map.entry("TEXT", 10L * 1024 * 1024),
          Map.entry("DATA", 100L * 1024 * 1024),
          Map.entry("DOCUMENT", 100L * 1024 * 1024),
          Map.entry(VIDEO, 1024L * 1024 * 1024),
          Map.entry("OTHER", 25L * 1024 * 1024));

  /**
   * 코어 임시 업로드(/api/v1/files) 파일당 상한(WP-1519) — 동영상 1GB 는 드라이브 경로 전용이다. 이 엔드포인트는 24시간 보관하는 임시 업로드이므로
   * 멀티파트 상한을 1GB 로 올리기 전의 실효 상한(100MB)을 범주와 무관하게 그대로 건다.
   */
  static final long CORE_UPLOAD_MAX_BYTES = 100L * 1024 * 1024;

  /**
   * 썸네일을 만드는 원본 이미지의 최대 크기(10MB). 썸네일 생성기는 전체 비트맵을 디코드하는데, 드라이브 이미지는 파일당 1GB 까지 올라온다(WP-2600) — 이보다
   * 큰 이미지는 썸네일 없이 원본만 저장해 API 메모리 부족을 막는다. 예전 IMAGE 범주 상한과 같은 값이다. 파일 크기만으로는 디코드 메모리가 제한되지 않으므로 픽셀
   * 수 상한({@link ThumbnailGenerator#MAX_SOURCE_PIXELS})과 디코드 예상 바이트 상한({@link
   * ThumbnailGenerator#MAX_DECODED_BYTES})을 생성기가 따로 검사한다.
   */
  static final long THUMBNAIL_MAX_SOURCE_BYTES = 10L * 1024 * 1024;

  /**
   * 드라이브 HTML 파일의 최대 크기(20MB, WP-2600 리뷰 후속). 드라이브 HTML 미리 보기는 AI 스크립트 보안 검사를 거쳐야 스크립트를 켤 수 있는데, 그
   * 검사 (fileai FileSecurityCheckPipeline.MAX_BYTES)가 20MB 까지만 읽는다 — 파일당 1GB 를 그대로 받으면 검사가 too-large
   * 로 실패한 HTML 이 남는다. 그래서 HTML 만 검사 상한과 같은 값으로 묶는다 — 보안 검사가 이 상수를 그대로 쓴다.
   */
  public static final long DRIVE_HTML_MAX_BYTES = 20L * 1024 * 1024;

  private final DSLContext dsl;
  private final ThumbnailGenerator thumbnailGenerator;
  private final FilePathBuilder pathBuilder;
  private final FileStore fileStore;
  private final StorageQuotaGuard quotaGuard;
  private final int maxFilesPerRequest;
  private final int expiryHours;

  /** 코어 업로드의 짧은 저장 트랜잭션(WP-3241) — blob 을 미리 쓴 뒤 한도 잠금·FILE INSERT 만 이 안에서 한다. */
  private final TransactionTemplate writeTx;

  public FileUploadService(
      DSLContext dsl,
      ThumbnailGenerator thumbnailGenerator,
      FilePathBuilder pathBuilder,
      FileStore fileStore,
      StorageQuotaGuard quotaGuard,
      PlatformTransactionManager txManager,
      @Value("${workplace.storage.max-files-per-request:3}") int maxFilesPerRequest,
      @Value("${workplace.storage.expiry-hours:24}") int expiryHours) {
    this.dsl = dsl;
    this.thumbnailGenerator = thumbnailGenerator;
    this.pathBuilder = pathBuilder;
    this.fileStore = fileStore;
    this.quotaGuard = quotaGuard;
    this.maxFilesPerRequest = maxFilesPerRequest;
    this.expiryHours = expiryHours;
    this.writeTx = new TransactionTemplate(txManager);
  }

  /**
   * 코어 임시 업로드(/api/v1/files) — 멀티파트 파일들을 24시간 만료 FILE 행으로 저장한다.
   *
   * <p>WP-3241: 권한 게이트(카탈로그에 없던 ai:write)를 풀어 모든 구성원이 올릴 수 있게 됐으므로 스테이징 업로드처럼 테넌트 저장 한도를 잠근 채 본다.
   * 다만 잠금을 쥔 채 최대 3 x 100MB 를 저장소에 쓰면 같은 테넌트의 다른 업로드가 모두 줄 서므로(WP-1519 와 같은 문제), 드라이브
   * 업로드(DriveStagedUpload)처럼 <b>먼저</b> 파일당 상한을 보고 blob·썸네일을 써 둔 뒤, 짧은 트랜잭션에서 한도 잠금·FILE INSERT 만
   * 한다(썸네일은 전체 비트맵을 디코드해 느리므로 잠금 밖에서 만든다 — WP-3241 리뷰 후속).
   *
   * <p>써 둔 blob·썸네일은 FILE 행이 없으면 만료 스윕이 찾지 못하는 고아가 되므로 실패 때 지우되, <b>FILE 행이 남지 않은 것이 확실할 때만</b>
   * 지운다(WP-3241 리뷰 후속). 저장 트랜잭션에 들어가기 전의 실패는 행이 있을 수 없어 바로 지우고, 들어간 뒤는 트랜잭션 종료 콜백이 롤백으로 끝났을
   * 때({@code STATUS_ROLLED_BACK})만 지운다 — 커밋 중 연결이 끊긴 것처럼 커밋됐는지 모르는 실패({@code STATUS_UNKNOWN})에 지우면
   * 이미 커밋된 FILE 행이 없는 blob 을 가리키게 되므로, 그때는 고아 blob 을 남기는 쪽을 고른다.
   *
   * <p>이미 트랜잭션 안에서 불리면(테스트 등) 바깥 트랜잭션이 잠금 범위를 정하므로 미리 쓰지 않고 그 안에서 바로 저장한다. 이때 썸네일은 만들지 않고 이미지면 재시도
   * 표시만 남긴다(WP-3262 — 디코드는 트랜잭션 안에서 돌지 않는다). RLS 적용 후 FILE INSERT 는 트랜잭션-로컬 GUC(app.tenant_id)가 채워진
   * 트랜잭션 안에서 일어나야 하므로 저장은 늘 {@link #writeTx} 또는 바깥 트랜잭션 안이다(자기-호출은 @Transactional 프록시를 우회하므로
   * TransactionTemplate 을 쓴다).
   */
  public List<FileUploadResponse> uploadFiles(List<MultipartFile> files, Long userId)
      throws IOException {
    if (files.size() > maxFilesPerRequest) {
      throw new IllegalArgumentException(
          "한 번에 올릴 수 있는 파일 수를 초과했습니다 (최대 " + maxFilesPerRequest + "개)");
    }
    List<UploadSource> sources = files.stream().map(UploadSource::of).toList();
    // 파일당 상한을 한도 검사보다 먼저 본다 — 이 경로로는 올릴 수 없는 큰 파일에 「저장 용량 초과」 대신 크기 상한 오류를 알리게.
    for (UploadSource source : sources) {
      requireWithinSizeLimit(source, CORE_UPLOAD_MAX_BYTES);
    }
    long totalBytes = sources.stream().mapToLong(UploadSource::size).sum();

    if (TransactionSynchronizationManager.isActualTransactionActive()) {
      // 미리 쓰지 않았으므로 blob 은 저장 중에 쓰고 deleteOnRollback 을 건다.
      return saveWithinQuota(sources, totalBytes, userId);
    }
    // 빠른 거절 — 한도를 넘는 요청이 최대 300MB 를 쓰고 다시 지우지 않게, 짧은 트랜잭션에서 한 번 먼저 본다. 판정은 아래 저장
    // 트랜잭션이 잠근 채 다시 한다(그사이 다른 업로드가 들어올 수 있으므로).
    writeTx.executeWithoutResult(status -> quotaGuard.assertWithinQuotaLocked(totalBytes));
    List<UploadSource> prepared = new ArrayList<>();
    // 저장 트랜잭션 콜백에 들어갔는지 — 들어간 뒤의 정리는 deleteOnRollback(롤백 확정 때만)에 맡기고 여기서 지우지 않는다.
    AtomicBoolean txEntered = new AtomicBoolean(false);
    try {
      for (UploadSource source : sources) {
        prepared.add(writeStagedWithThumbnail(source));
      }
      return writeTx.execute(
          status -> {
            txEntered.set(true);
            // 이 트랜잭션이 롤백으로 끝났을 때만 미리 쓴 blob·썸네일을 지운다(커밋 여부를 모르면 남긴다).
            prepared.forEach(upload -> writtenPaths(upload).forEach(fileStore::deleteOnRollback));
            try {
              return saveWithinQuota(prepared, totalBytes, userId);
            } catch (IOException e) {
              throw new UncheckedIOException(e);
            }
          });
    } catch (RuntimeException | Error e) {
      if (!txEntered.get()) {
        prepared.forEach(upload -> writtenPaths(upload).forEach(fileStore::deleteQuietly));
      }
      if (e instanceof UncheckedIOException io) {
        throw io.getCause();
      }
      throw e;
    }
  }

  /** 테넌트 저장 한도를 잠근 채 보고(넘으면 409) FILE 행을 넣는다 — 잠금은 호출 트랜잭션이 끝날 때까지 유지된다. */
  private List<FileUploadResponse> saveWithinQuota(
      List<UploadSource> sources, long totalBytes, Long userId) throws IOException {
    quotaGuard.assertWithinQuotaLocked(totalBytes);
    List<FileUploadResponse> results = new ArrayList<>();
    for (UploadSource source : sources) {
      results.add(uploadSingleFile(source, userId, CORE_UPLOAD_MAX_BYTES, false));
    }
    return results;
  }

  /** 썸네일 대상 판정 — IMAGE 범주이고 원본이 {@link #THUMBNAIL_MAX_SOURCE_BYTES} 이하. */
  private static boolean isThumbnailTarget(String category, long size) {
    return "IMAGE".equals(category) && size <= THUMBNAIL_MAX_SOURCE_BYTES;
  }

  /**
   * 미리 써 둔 출처의 썸네일을 지금(잠금·트랜잭션 밖에서) 만들어 {@link UploadSource.Staged} 에 싣는다(WP-3262). 대상이 아니면 그대로
   * 돌려준다(시도 안 함).
   */
  private UploadSource withThumbnail(UploadSource staged) {
    String relativePath = ((UploadSource.Staged) staged.writer()).relativePath();
    String category =
        categoryOf(MimeNormalizer.normalize(staged.originalName(), staged.contentType()));
    if (!isThumbnailTarget(category, staged.size())) {
      return staged;
    }
    return new UploadSource(
        staged.originalName(),
        staged.contentType(),
        staged.size(),
        new UploadSource.Staged(relativePath, makeThumbnail(relativePath)));
  }

  /** 원본 옆에 썸네일을 만든다. 생성기는 절대경로를 돌려주므로 상대경로로 바꾸고, 다시 하면 될 실패는 재시도로 표시한다. */
  private StagedThumbnail makeThumbnail(String relativePath) {
    Path source = fileStore.resolve(relativePath);
    ThumbnailResult result = thumbnailGenerator.generate(source, source.getParent());
    String path =
        result.status() == ThumbnailResult.Status.CREATED
            ? fileStore.toRelative(Path.of(result.path()))
            : null;
    return new StagedThumbnail(path, result.retryable());
  }

  /**
   * 미리 써 둔 blob·썸네일의 상대경로 — 실패 정리 대상이다. 트랜잭션 전 실패면 바로 지우고(FILE 행이 있을 수 없다), 들어간 뒤면 롤백이 확정될 때만
   * 지운다({@link FileStore#deleteOnRollback}).
   */
  private static List<String> writtenPaths(UploadSource source) {
    List<String> paths = new ArrayList<>(2);
    if (source.writer() instanceof UploadSource.Staged staged) {
      paths.add(staged.relativePath());
      if (staged.thumbnail() != null && staged.thumbnail().path() != null) {
        paths.add(staged.thumbnail().path());
      }
    }
    return paths;
  }

  /**
   * 바이트 출처와 무관한 단건 업로드(WP-369) — 텍스트로 파일 만들기(바이트 배열)·업로드 링크(임시 파일)가 멀티파트와 같은 규칙(이름 정리·MIME 정규화·카테고리
   * 크기 상한·24시간 만료 FILE 행)으로 저장한다. 트랜잭션·테넌트 컨텍스트 요건은 {@link #uploadFiles} 와 같다.
   */
  @Transactional
  public FileUploadResponse upload(UploadSource source, Long userId) throws IOException {
    return uploadSingleFile(source, userId, Long.MAX_VALUE, false);
  }

  /**
   * 드라이브 전용 단건 저장(WP-2600) — {@link #upload} 와 같되 범주 상한 대신 파일당 상한({@code perFileMaxBytes}) 하나로만
   * 검사한다. 공유 범주 표 (CATEGORY_SIZE_LIMITS)는 이슈·채널·노트 첨부도 함께 쓰므로 고치지 않고, 드라이브만 형식과 무관한 파일당 상한을 따로 받는
   * 진입점을 둔다. 넘으면 {@link FileSizeLimitExceededException#perFile}. 트랜잭션 요건은 {@link #upload} 와 같다.
   */
  @Transactional
  public FileUploadResponse uploadForDrive(UploadSource source, Long userId, long perFileMaxBytes)
      throws IOException {
    return uploadSingleFile(source, userId, perFileMaxBytes, true);
  }

  /**
   * blob 먼저 쓰기(WP-1519) — 드라이브 업로드가 테넌트 할당량 잠금·DB 트랜잭션을 잡기 <b>전에</b> 바이트를 저장소에 써 두고, 그 경로를 가리키는
   * 출처({@link UploadSource.Staged})를 돌려준다. 이 출처로 {@link #upload} 를 부르면 FILE 행만 넣는다. 1GB 동영상을 NFS 로
   * 복사하는 동안 잠금·커넥션을 쥐면 같은 테넌트의 모든 드라이브 업로드가 줄 서고 커넥션 풀이 마르기 때문이다.
   *
   * <p>범주 크기 상한을 쓰기 전에 본다(넘으면 아무것도 쓰지 않는다). 트랜잭션을 열지 않는다 — 경로 조립에 테넌트 컨텍스트만 필요하다. 썸네일 대상이면 썸네일도 여기서
   * 만들어 출처에 싣는다(WP-3262). 이후 저장이 실패하면 호출부가 {@link #discardStaged} 로 지운다.
   */
  public UploadSource stage(UploadSource source) {
    requireWithinSizeLimit(source, Long.MAX_VALUE);
    return writeStagedWithThumbnail(source);
  }

  /**
   * 드라이브 전용 blob 먼저 쓰기(WP-2600) — {@link #stage} 와 같되 범주 상한 대신 파일당 상한({@code perFileMaxBytes}) 하나로
   * 쓰기 전에 거른다. 넘으면 아무것도 쓰지 않고 {@link FileSizeLimitExceededException#perFile}. 이어지는 {@link
   * #uploadForDrive} 도 같은 상한을 써, stage 를 통과한 파일이 저장에서 범주 검사로 다시 막히지 않는다.
   */
  public UploadSource stageForDrive(UploadSource source, long perFileMaxBytes) {
    requireWithinPerFileLimit(source, perFileMaxBytes);
    return writeStagedWithThumbnail(source);
  }

  /** blob 을 쓴 뒤 썸네일까지 만든다. 만들다 예외가 새면 호출부는 출처를 받지 못하므로 여기서 blob 을 지운다. */
  private UploadSource writeStagedWithThumbnail(UploadSource source) {
    UploadSource staged = writeStaged(source);
    try {
      return withThumbnail(staged);
    } catch (RuntimeException | Error e) {
      discardStaged(staged);
      throw e;
    }
  }

  /** 검사를 마친 출처의 바이트를 저장소에 써 두고 Staged 출처로 바꾼다. */
  private UploadSource writeStaged(UploadSource source) {
    String originalName = SafeFileNames.sanitize(source.originalName(), "file");
    String relativePath = pathBuilder.build(StorageDomain.FILES, originalName);
    try {
      source.writer().writeTo(fileStore, relativePath);
    } catch (RuntimeException | Error e) {
      // 쓰다 끊기면(클라이언트 연결 끊김 등) 반쯤 쓴 파일이 FILE 행 없이 남으므로 지우고 다시 던진다(WP-3241 리뷰 후속).
      fileStore.deleteQuietly(relativePath);
      throw e;
    }
    return new UploadSource(
        source.originalName(),
        source.contentType(),
        source.size(),
        new UploadSource.Staged(relativePath, null));
  }

  /** {@link #stage} 로 써 둔 blob·썸네일을 지운다(저장 실패 보상). 미리 쓴 출처가 아니면 아무것도 하지 않는다. 삭제 실패는 경고만 남긴다. */
  public void discardStaged(UploadSource source) {
    writtenPaths(source).forEach(fileStore::deleteQuietly);
  }

  /**
   * MIME → 카테고리. 미분류 유형은 OTHER(저장 게이트 없음, #725). video/* 는 하위 형식·대소문자·매개변수와 무관하게 VIDEO 다(WP-1519) —
   * 브라우저가 보낸 값({@code video/x-matroska}, {@code Video/MP4; codecs=…})이 그대로 오기 때문에 기본형으로 본다.
   */
  public static String categoryOf(String mimeType) {
    if (MimeNormalizer.baseMime(mimeType).startsWith("video/")) {
      return VIDEO;
    }
    return MIME_TO_CATEGORY.getOrDefault(mimeType, "OTHER");
  }

  /** 카테고리별 크기 상한(바이트). 업로드 링크가 본문을 받기 전에 같은 상한을 세려고 쓴다(WP-369). */
  public static long sizeLimitOf(String category) {
    return CATEGORY_SIZE_LIMITS.get(category);
  }

  /**
   * 범주 크기 상한 검사 — 이름·형식으로 정한 범주 상한과 엔드포인트 상한({@code maxBytesCap}) 중 작은 값을 넘으면 거절한다. 저장 핵심과 blob 먼저
   * 쓰기({@link #stage})가 같은 규칙을 쓴다(WP-1519).
   *
   * <p>저장 게이트 없음(allow-all): 유형은 저장을 막지 않는다. 미분류 유형은 OTHER 카테고리로 폴백해 크기 한도 조회/저장이 NPE·null 없이 동작하게
   * 한다. 유형별 정책 제어는 별도 이슈(#725)에서 도입.
   *
   * @return 정한 범주
   */
  private static String requireWithinSizeLimit(UploadSource file, long maxBytesCap) {
    String category = categoryOf(MimeNormalizer.normalize(file.originalName(), file.contentType()));
    long sizeLimit = Math.min(sizeLimitOf(category), maxBytesCap);
    if (file.size() > sizeLimit) {
      throw new FileSizeLimitExceededException(
          category, sizeLimit, SafeFileNames.sanitize(file.originalName(), "file"));
    }
    return category;
  }

  /**
   * 파일당 상한 검사(WP-2600) — 형식과 무관하게 {@code perFileMaxBytes} 하나만 본다(HTML 만 보안 검사 상한 {@link
   * #DRIVE_HTML_MAX_BYTES} 를 더 본다). 범주는 썸네일 생성 등 저장 후속 처리가 쓰므로 정해서 돌려준다.
   *
   * @return 정한 범주
   */
  private static String requireWithinPerFileLimit(UploadSource file, long perFileMaxBytes) {
    long cap = driveMaxBytesFor(file.originalName(), file.contentType(), perFileMaxBytes);
    if (file.size() > cap) {
      String safeName = SafeFileNames.sanitize(file.originalName(), "file");
      throw cap < perFileMaxBytes
          ? FileSizeLimitExceededException.html(cap, safeName)
          : FileSizeLimitExceededException.perFile(cap, safeName);
    }
    return categoryOf(MimeNormalizer.normalize(file.originalName(), file.contentType()));
  }

  /**
   * 드라이브에서 이 파일에 거는 상한(바이트) — HTML 이면 보안 검사 상한({@link #DRIVE_HTML_MAX_BYTES})과 파일당 상한 중 작은 값, 그 밖은
   * 파일당 상한. 저장(여기)과 업로드 링크의 소비 전 검사·발급 maxBytes(DriveUploadLimits)가 이 한 규칙을 쓴다(WP-2600 리뷰 후속).
   */
  public static long driveMaxBytesFor(String fileName, String mime, long perFileMaxBytes) {
    return MimeNormalizer.isHtml(mime, fileName)
        ? Math.min(perFileMaxBytes, DRIVE_HTML_MAX_BYTES)
        : perFileMaxBytes;
  }

  /**
   * 단건 저장 핵심. {@code maxBytesCap} 은 범주 상한 위에 거는 엔드포인트 상한(코어 임시 업로드 100MB). 드라이브 경로는 범주 상한 없이 파일당
   * 상한(WP-2600). 미리 써 둔 출처({@link UploadSource.Staged})면 그 경로를 그대로 FILE 행에 묶는다.
   *
   * <p>트랜잭션 안에서 돌므로 썸네일을 만들지 않는다(WP-3262). 미리 만든 결과가 있으면 묶고, 없거나 일시적 실패였으면 재시도 표시를 남긴다.
   */
  private FileUploadResponse uploadSingleFile(
      UploadSource file, Long userId, long maxBytesCap, boolean perFile) throws IOException {
    // #735: mime 정규화를 MimeNormalizer 단일 지점으로 통일한다(추출 판정·프리뷰가 같은 값을 보게 함).
    String mimeType = MimeNormalizer.normalize(file.originalName(), file.contentType());
    // 드라이브 경로(perFile, WP-2600)는 범주 상한 없이 파일당 상한만, 그 밖은 범주 상한과 엔드포인트 상한 중 작은 값.
    String category =
        perFile
            ? requireWithinPerFileLimit(file, maxBytesCap)
            : requireWithinSizeLimit(file, maxBytesCap);

    // 파일명은 NFC 로 정규화해 저장한다. macOS 업로드는 NFD(분해형)로 들어와, NFC 검색어와 ILIKE 미스를 유발하기 때문(UnicodeNames 참조).
    // 이 값은 FileUploadResponse → drive_file.name 으로 흐른다(채팅·이슈 등 첨부 저장소는 별도 경로 — 드라이브로 가져올 때
    // DriveLinkService 에서 정리).
    // 경로 구분자·제어·양방향 문자는 "_" 로 바꿔 받는다(WP-339) — API·MCP 로 온 "../x.txt" 가 경로처럼 쓰이거나, 잘라 낸 이름이 다른 드라이브
    // 파일과 겹쳐 새 버전으로 합쳐지거나, 확장자를 뒤집어 보이게 하는 이름이 저장되지 않게.
    String originalName = SafeFileNames.sanitize(file.originalName(), "file");

    // FilePathBuilder 가 테넌트 prefix + 도메인 세그먼트(files) + 날짜 + UUID 를 조립한다(테넌트 컨텍스트 필수).
    // 경로 예: tenant-1/files/2024-01-15/{uuid}.png
    // 미리 써 둔 blob(WP-1519)은 그 경로를 쓰고 다시 쓰지 않는다 — 이름이 바뀌었어도(새 버전은 잠근 행의 지금 이름) 경로는 uuid 라 그대로 둔다.
    String relativePath;
    if (file.writer() instanceof UploadSource.Staged staged) {
      relativePath = staged.relativePath();
    } else {
      relativePath = pathBuilder.build(StorageDomain.FILES, originalName);
      // FileStore 에 위임하여 루트-기준 상대경로로 저장(디스크 직접 접근 제거).
      file.writer().writeTo(fileStore, relativePath);
      // WP-3241: 롤백되면 이 트랜잭션에서 쓴 blob 을 지운다. 미리 쓴 Staged 출처는 호출부가 정리한다 — 코어 업로드는 트랜잭션 전 실패면
      // 바로 지우고, 들어간 뒤면 deleteOnRollback(롤백 확정 때만), 드라이브는 discardStaged.
      fileStore.deleteOnRollback(relativePath);
    }

    // stored_name = 경로의 마지막 세그먼트(uuid.ext) — DB 인바리언트 유지.
    String storedName = relativePath.substring(relativePath.lastIndexOf('/') + 1);

    // 썸네일은 최종 범주로 판정한다 — 새 버전은 잠근 행의 이름을 써서 미리 만들 때와 범주가 달라질 수 있다.
    StagedThumbnail thumbnail =
        file.writer() instanceof UploadSource.Staged staged ? staged.thumbnail() : null;
    String thumbnailPath = null;
    boolean retryThumbnail = false;
    int thumbnailAttempts = 0;
    if (isThumbnailTarget(category, file.size())) {
      // 미리 만들지 않았으면(트랜잭션 안 저장·이름이 바뀌어 이미지가 됨) 스케줄러가 만든다.
      thumbnailPath = thumbnail == null ? null : thumbnail.path();
      retryThumbnail = thumbnail == null || thumbnail.retry();
      // 만들 수 없는 이미지는 횟수를 상한으로 적는다 — 복사본이 물려받아 다시 디코드하지 않게(WP-3277).
      if (thumbnail != null && thumbnail.unsupported()) {
        thumbnailAttempts = ThumbnailRetryScheduler.MAX_ATTEMPTS;
      }
    } else if (thumbnail != null && thumbnail.path() != null) {
      // 이미지가 아니게 됐으면 묶지 않고 지운다. 저장이 롤백돼 discardStaged 가 또 지워도 무해하다.
      fileStore.deleteQuietly(thumbnail.path());
    }

    Instant now = Instant.now();
    Instant expiresAt = now.plusSeconds((long) expiryHours * 3600);

    Long fileId =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, originalName)
            .set(FILE.STORED_NAME, storedName)
            .set(FILE.MIME_TYPE, mimeType)
            .set(FILE.SIZE_BYTES, file.size())
            .set(FILE.CATEGORY, category)
            .set(FILE.STORAGE_PATH, relativePath) // 상대경로 저장
            .set(FILE.UPLOADED_BY, userId)
            .set(FILE.CREATED_AT, OffsetDateTime.ofInstant(now, ZoneOffset.UTC))
            .set(FILE.EXPIRES_AT, OffsetDateTime.ofInstant(expiresAt, ZoneOffset.UTC))
            .set(FILE.THUMBNAIL_PATH, thumbnailPath) // 상대경로(or null)
            .set(
                FILE.THUMBNAIL_RETRY_AT,
                retryThumbnail ? OffsetDateTime.ofInstant(now, ZoneOffset.UTC) : null)
            .set(FILE.THUMBNAIL_ATTEMPTS, thumbnailAttempts)
            .returning(FILE.ID)
            .fetchOne()
            .getId();

    log.info(
        "File uploaded: id={}, name={}, category={}, size={}",
        fileId,
        originalName,
        category,
        file.size());

    return new FileUploadResponse(fileId, originalName, mimeType, file.size(), category, now);
  }

  // RLS GUC 주입 위해 @Transactional 필요 — 없으면 app_tenant 런타임에서 SELECT 가 빈 결과 → 거짓 404(local/prod
  // fail-closed).
  @Transactional(readOnly = true)
  public FileUploadResponse getFileInfo(Long fileId, Long userId) {
    var record =
        dsl.selectFrom(FILE)
            .where(FILE.ID.eq(fileId))
            .and(FILE.UPLOADED_BY.eq(userId))
            // 내부 처리용 사본(메일 추출 평문 등)은 업로더 키만으로 열 수 없다(WP-358) — 원본 권한을 우회하게 된다.
            .and(InternalFileCategories.notInternal())
            .fetchOne();

    if (record == null) {
      throw new FileNotFoundException(fileId);
    }

    return new FileUploadResponse(
        record.getId(),
        record.getOriginalName(),
        record.getMimeType(),
        record.getSizeBytes(),
        record.getCategory(),
        record.getCreatedAt().toInstant());
  }

  /** 파일 다운로드 결과 레코드. byte[] 대신 Resource를 사용하여 대용량 파일(동영상 최대 1GB)을 스트리밍으로 전송하고 힙 메모리 과소비를 방지한다. */
  public record FileContentResult(
      Resource resource, String mimeType, String originalName, long size) {
    /**
     * 내려받을 파일명만 바꾼 사본. 드라이브는 이름을 바꿀 수 있어(WP-335) file.original_name(업로드 당시 이름) 대신 drive_file.name
     * 으로 내려보낸다.
     */
    public FileContentResult withName(String name) {
      return new FileContentResult(resource, mimeType, name, size);
    }
  }

  // RLS GUC 주입 위해 @Transactional 필요 — 없으면 SELECT 가 빈 결과 → 거짓 404(local/prod fail-closed).
  @Transactional(readOnly = true)
  public FileContentResult getFileContent(Long fileId, Long userId) throws IOException {
    var record =
        dsl.selectFrom(FILE)
            .where(FILE.ID.eq(fileId))
            .and(FILE.UPLOADED_BY.eq(userId))
            // 내부 처리용 사본(메일 추출 평문 등)은 업로더 키만으로 열 수 없다(WP-358) — 원본 권한을 우회하게 된다.
            .and(InternalFileCategories.notInternal())
            .fetchOne();

    if (record == null) {
      throw new FileNotFoundException(fileId);
    }

    // fileStore.resolve() 가 상대경로 → 절대경로 복원(레거시 절대경로도 호환).
    // 존재 확인은 FileStore API를 경유하여 추상화 경계를 유지한다.
    // 행은 있으나 blob 이 없으면 유실(#739) — 행 자체가 없는 FileNotFoundException 과 구분한다.
    if (!fileStore.exists(record.getStoragePath())) {
      throw new FileBlobMissingException(fileId);
    }
    Path storagePath = fileStore.resolve(record.getStoragePath());

    // Files.readAllBytes() 대신 FileSystemResource로 스트리밍 반환.
    // 동영상은 최대 1GB 이므로 전체 로드 시 OOM 위험 → 스트리밍 방식 필수.
    long fileSize = fileStore.size(record.getStoragePath());
    Resource resource = new FileSystemResource(storagePath);
    return new FileContentResult(
        resource, record.getMimeType(), record.getOriginalName(), fileSize);
  }

  /** 업로더 검증 없이 파일 콘텐츠를 반환한다. drive 처럼 자체 권한 모델을 가진 호출자가 공간 권한을 검증한 뒤 사용한다. 절대 인증 없이 노출하지 말 것. */
  public FileContentResult getFileContentTrusted(Long fileId) throws IOException {
    var record = dsl.selectFrom(FILE).where(FILE.ID.eq(fileId)).fetchOne();
    if (record == null) {
      throw new FileNotFoundException(fileId);
    }
    // fileStore.resolve() 로 상대/레거시 절대경로 모두 복원.
    // 존재 확인은 FileStore API를 경유하여 추상화 경계를 유지한다.
    // 행은 있으나 blob 이 없으면 유실(#739) — 행 자체가 없는 FileNotFoundException 과 구분한다.
    if (!fileStore.exists(record.getStoragePath())) {
      throw new FileBlobMissingException(fileId);
    }
    Path storagePath = fileStore.resolve(record.getStoragePath());
    long fileSize = fileStore.size(record.getStoragePath());
    Resource resource = new FileSystemResource(storagePath);
    return new FileContentResult(
        resource, record.getMimeType(), record.getOriginalName(), fileSize);
  }

  /**
   * 썸네일 조회 결과. content 가 비었을 때 pending 이면 「아직 없음」(재시도 스케줄러가 곧 만든다, WP-3262), 아니면 「없음」이다 — 화면이 둘을 갈라
   * 앞의 것만 다시 묻는다.
   */
  public record ThumbnailLookup(Optional<FileContentResult> content, boolean pending) {}

  /**
   * 썸네일 콘텐츠를 업로더 검증 없이 반환한다(drive 처럼 자체 권한 모델 호출자용). thumbnail_path 가 없거나(비이미지/생성실패) 디스크에 파일이 없으면 빈
   * content → 호출자는 404 로 매핑한다.
   */
  public ThumbnailLookup getThumbnailContentTrusted(Long fileId) throws IOException {
    var record = dsl.selectFrom(FILE).where(FILE.ID.eq(fileId)).fetchOne();
    if (record == null) {
      throw new FileNotFoundException(fileId);
    }
    // 중간 변수로 보존 — 인라인 시 게이트 패턴에 걸릴 수 있어 변수로 분리.
    String tp = record.getThumbnailPath();
    if (tp == null) {
      return new ThumbnailLookup(Optional.empty(), record.getThumbnailRetryAt() != null);
    }
    // fileStore.resolve() 로 상대/레거시 절대경로 모두 복원.
    // 존재 확인은 FileStore API를 경유하여 추상화 경계를 유지한다.
    if (!fileStore.exists(tp)) {
      return new ThumbnailLookup(Optional.empty(), false);
    }
    Path thumbPath = fileStore.resolve(tp);
    long size = fileStore.size(tp);
    Resource resource = new FileSystemResource(thumbPath);
    return new ThumbnailLookup(
        Optional.of(new FileContentResult(resource, "image/png", "thumbnail.png", size)), false);
  }

  /**
   * 기존 FILE 의 디스크 blob 을 새 파일로 물리 복제하고 새 FILE row(영구, expires_at=null)를 만든다. drive 복사용.
   *
   * <p>별도 @Transactional 을 두지 않으므로 호출자(drive copy 서비스)의 트랜잭션에 합류한다(propagation REQUIRED). 따라서 복사
   * 작업이 실패해 롤백되면 새 FILE row·drive_file row 가 함께 사라진다(부분 커밋 없음). 디스크에 쓴 복사본·썸네일은 롤백이 확정되면 지우고, 커밋
   * 여부를 모르면 남긴다({@link FileStore#deleteOnRollback}). 커밋되면 원본과 완전히 독립된 영구 파일이 된다.
   *
   * <p>WP-3277: 원본 썸네일이 있으면 파일째 복사해 새 행에 묶는다. 없거나 복사에 실패하면 복사는 그대로 성공시키고, 썸네일 대상이고 시도가 남았으면 재시도 표시를
   * 남겨 {@link ThumbnailRetryScheduler} 가 만든다 — 복사 트랜잭션 안에서는 이미지를 디코드하지 않는다.
   *
   * @return 새로 만든 FILE.id
   */
  public long copyFile(long srcFileId, Long callerId) throws IOException {
    var record = dsl.selectFrom(FILE).where(FILE.ID.eq(srcFileId)).fetchOne();
    if (record == null) {
      throw new FileNotFoundException(srcFileId);
    }
    // fileStore.resolve() 로 원본 절대경로 복원 후 존재 확인.
    // 존재 확인은 FileStore API를 경유하여 추상화 경계를 유지한다.
    // 행은 있으나 blob 이 없으면 유실(#739) — 복사할 바이트가 없으므로 유실 안내로 매핑한다.
    if (!fileStore.exists(record.getStoragePath())) {
      throw new FileBlobMissingException(srcFileId);
    }
    Path srcPath = fileStore.resolve(record.getStoragePath());

    // 복사본도 같은 도메인(FILES)·현재 테넌트·오늘 날짜 경로에 저장.
    String destRel = pathBuilder.buildWithExtensionOf(StorageDomain.FILES, record.getStoredName());
    // 쓰기 전에 롤백 정리를 걸어, 복사 뒤 어디서 실패해도 FILE 행 없는 blob 이 남지 않게 한다.
    fileStore.deleteOnRollback(destRel);
    fileStore.copy(record.getStoragePath(), destRel);
    String thumbnail = copyThumbnail(record.getThumbnailPath(), destRel);
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    // 만들다 실패한 횟수는 물려받는다 — 상한까지 실패한(또는 서버를 죽인), 만들 수 없다고 판정된 이미지를 복사로 다시 디코드하지 않게. 만들어진 적이 있으면 0 부터
    // 센다.
    int attempts = record.getThumbnailPath() == null ? record.getThumbnailAttempts() : 0;
    // 썸네일 대상인데 못 가져왔고 시도가 남았으면 바로 재시도 대상이 되게 표시한다.
    boolean retry =
        thumbnail == null
            && isThumbnailTarget(record.getCategory(), record.getSizeBytes())
            && attempts < ThumbnailRetryScheduler.MAX_ATTEMPTS;

    // stored_name = 경로의 마지막 세그먼트(uuid.ext).
    String storedName = destRel.substring(destRel.lastIndexOf('/') + 1);
    // 새 행의 이름은 업로드처럼 정리해 저장한다 — 저장된 옛 이름은 V437 이 정리했지만, 그 배포 중 옛 서버가 남긴 이름까지 복사본으로 옮기지 않게(WP-3465).
    String originalName = SafeFileNames.sanitize(record.getOriginalName(), "file");

    // expires_at 미설정(null = 영구). drive 복사는 단일 트랜잭션이라 임시-expiry→promote 단계가 불필요.
    Long newId =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, originalName)
            .set(FILE.STORED_NAME, storedName)
            .set(FILE.MIME_TYPE, record.getMimeType())
            .set(FILE.SIZE_BYTES, record.getSizeBytes())
            .set(FILE.CATEGORY, record.getCategory())
            .set(FILE.STORAGE_PATH, destRel) // 상대경로 저장
            .set(FILE.UPLOADED_BY, callerId)
            .set(FILE.THUMBNAIL_PATH, thumbnail)
            .set(FILE.THUMBNAIL_RETRY_AT, retry ? now : null)
            .set(FILE.THUMBNAIL_ATTEMPTS, attempts)
            .set(FILE.CREATED_AT, now)
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    log.info("File copied: src={}, new={}, name={}", srcFileId, newId, originalName);
    return newId;
  }

  /**
   * 원본 썸네일을 복사본(`destRel`)과 같은 폴더에 새 이름으로 복사한다(WP-3277). 원본을 지워도 남도록 파일을 따로 둔다.
   *
   * @return 복사한 썸네일의 상대경로. 원본 썸네일이 없거나 복사에 실패하면 null(원본 복사는 막지 않는다)
   */
  private String copyThumbnail(String srcThumbnail, String destRel) {
    if (srcThumbnail == null) {
      return null;
    }
    String dest =
        destRel.substring(0, destRel.lastIndexOf('/') + 1) + ThumbnailGenerator.newFileName();
    fileStore.deleteOnRollback(dest);
    try {
      if (!fileStore.exists(srcThumbnail)) {
        return null;
      }
      fileStore.copy(srcThumbnail, dest);
      return dest;
    } catch (RuntimeException e) {
      // 쓰다 만 파일은 행에 묶이지 않아 고아가 되므로 지운다.
      fileStore.deleteQuietly(dest);
      log.warn("썸네일 복사 실패(재시도로 넘김): {}", srcThumbnail, e);
      return null;
    }
  }
}
