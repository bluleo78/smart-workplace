package com.workplace.file.service;

import static com.workplace.jooq.Tables.FILE;

import com.workplace.audit.service.AuditLogService;
import com.workplace.file.api.StagedFileClaimer;
import com.workplace.file.api.StorageQuotaGuard;
import com.workplace.file.dto.StagedFileResponse;
import com.workplace.file.dto.StagedTextResponse;
import com.workplace.file.dto.StagedUploadLinkResponse;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.file.exception.StagedFileUnusableException;
import com.workplace.file.exception.StagedUploadLinkForbiddenException;
import com.workplace.file.exception.StagedUploadLinkGoneException;
import com.workplace.file.exception.StagedUploadLinkNotFoundException;
import com.workplace.file.exception.StagedUploadRejectedException;
import com.workplace.file.repository.StagedUploadLinkRepository;
import com.workplace.file.repository.StagedUploadLinkRepository.StagedLinkRow;
import com.workplace.file.storage.FilePathBuilder;
import com.workplace.file.storage.FileStore;
import com.workplace.file.storage.StorageDomain;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantStatusChecker;
import com.workplace.global.util.BoundedBody;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.global.util.ClientIpExtractor;
import com.workplace.global.util.RawUploadContentTypes;
import com.workplace.global.util.RequestInfo;
import com.workplace.global.util.SafeFileNames;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import org.jooq.DSLContext;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

/**
 * 스테이징 업로드(WP-421) — MCP·AI 가 이슈·메시지·노트 등에 붙일 파일을 먼저 올려 두는 임시 첨부. 두 가지 길이 있다.
 *
 * <ul>
 *   <li><b>텍스트</b>({@link #createText}): AI 가 쓴 내용을 UTF-8 로 바로 저장(10MB 이하).
 *   <li><b>일회용 PUT 링크</b>({@link #issueLink} → 공개 PUT): 바이트가 MCP 를 거치지 않게 셸의 {@code curl -T} 가 공개
 *       경로로 직접 올린다(25MB 이하, 10분, 한 번).
 * </ul>
 *
 * <p>WP-574: 메일 작성창의 브라우저 멀티파트 업로드({@link #createFromMultipart})도 같은 행을 만든다. WP-1517: 메일 서명 이미지의
 * 발송용 사본({@link #createFromBytes})도 같다. WP-1705: 읽을 수 있는 다른 첨부의 복사본({@link #createFromCopy})도 같다.
 *
 * <p>어느 길이든 결과는 같은 모양의 FILE 행이다: 업로더 = 호출자(링크는 발급자), category ATTACHMENT, 경로 {@code
 * tenant-*&#47;staged/…}, 만료 = 지금 + {@code temp-expiry-hours}(24). 그래야 {@link
 * com.workplace.file.api.StagedFileClaimer} 가 클레임할 수 있고, 아무도 클레임하지 않으면 일반 만료 스윕({@link
 * FileCleanupService})이 지운다. 범주별 MIME 상한·추출 이벤트는 여기서 보지 않는다 — 목적지 상한과 추출은 클레임한 도메인이 다시 본다.
 *
 * <p>공개 PUT 순서는 드라이브 업로드 링크({@code DriveTransferLinkService})와 같다(컨트롤러가 조립): {@link
 * #consumeUpload}(토큰·만료·본문 형식·선언 크기 확인 → 원자적 소비, 트랜잭션 밖) → TenantContext 설정 → {@link
 * #requireIssuerActive}(발급자 멤버십 재확인) → {@link #receiveBody}(세는 상한으로 임시 파일에 받기, DB 연결 없음) → {@link
 * #completeUpload}(저장·FILE INSERT·사용 감사, 한 트랜잭션) → finally 에서 컨텍스트 정리.
 */
@Slf4j
@Service
public class StagedUploadService {
  /** 링크 토큰 접두사 — 드라이브 전송 링크(dl_·ul_)·공유 링크(sl_)와 겹치지 않는다. */
  static final String TOKEN_PREFIX = "su_";

  /** 공개 업로드 경로 — SecurityConfig permitAll 과 공개 컨트롤러 매핑이 같은 값을 쓴다. */
  public static final String PUBLIC_PATH = "/api/v1/public/staged-files/";

  /** 링크 수명(드라이브 전송 링크와 같은 10분). */
  public static final Duration TTL = Duration.ofMinutes(10);

  /** 텍스트 모드 상한 — TEXT 범주 상한(10MB, UTF-8 바이트). */
  static final long TEXT_MAX_BYTES = FileUploadService.sizeLimitOf("TEXT");

  /** 감사 action — 링크 사용 성공. 무인증 접근이라 요청 IP·User-Agent 를 함께 남긴다. */
  public static final String AUDIT_LINK_USE = "STAGED_LINK_USE";

  /** 스테이징 복사 감사 actionType(WP-1705) — 링크 사용({@link #AUDIT_LINK_USE})처럼 남의 바이트가 내 임시 파일이 된 기록. */
  public static final String AUDIT_COPY = "STAGED_FILE_COPY";

  private final StagedUploadLinkRepository links;
  private final DSLContext dsl;
  private final FilePathBuilder pathBuilder;
  private final FileStore fileStore;
  private final MembershipGuard membershipGuard;
  private final TenantStatusChecker tenantStatusChecker;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;

  /** 저장 공간 한도(WP-1391) — 스테이징 file 행도 사용량에 들어가므로 바이트를 쓰기 전에 본다. 구현은 drive 의 쿼터 서비스. */
  private final StorageQuotaGuard quotaGuard;

  /** 외부에서 닿는 웹 기준 주소(끝 슬래시 제거). 운영은 WEB_BASE_URL. */
  private final String publicBaseUrl;

  /** 링크 모드 상한 — 첨부 일률 25MB(범주 상한을 쓰지 않는다. 목적지 상한은 클레임에서 본다). */
  private final long linkMaxBytes;

  /** 임시 첨부 만료(시) — 이슈·메시지·노트 첨부의 임시 파일과 같은 값. */
  private final int tempExpiryHours;

  /** PUT 본문 임시 파일 디렉터리. 생성자에서 한 번 만들어 두고 요청마다 만들지 않는다. */
  private final Path tempDir;

  /** readText 의 행 조회 전용 읽기 트랜잭션 — RLS 용 테넌트 GUC 주입이 목적이고, 저장소 읽기는 이 밖에서 한다. */
  private final TransactionTemplate readTx;

  public StagedUploadService(
      StagedUploadLinkRepository links,
      DSLContext dsl,
      FilePathBuilder pathBuilder,
      FileStore fileStore,
      MembershipGuard membershipGuard,
      TenantStatusChecker tenantStatusChecker,
      AuditLogService auditLogService,
      UserRepository userRepository,
      StorageQuotaGuard quotaGuard,
      PlatformTransactionManager txManager,
      @Value("${workplace.public-base-url}") String publicBaseUrl,
      @Value("${workplace.storage.attachment.max-file-size-bytes:26214400}") long linkMaxBytes,
      @Value("${workplace.storage.attachment.temp-expiry-hours:24}") int tempExpiryHours,
      @Value(
              "${workplace.storage.staged.temp-dir:${workplace.drive.transfer-temp-dir:${java.io.tmpdir}}}")
          String tempDir) {
    this.links = links;
    this.dsl = dsl;
    this.pathBuilder = pathBuilder;
    this.fileStore = fileStore;
    this.membershipGuard = membershipGuard;
    this.tenantStatusChecker = tenantStatusChecker;
    this.auditLogService = auditLogService;
    this.userRepository = userRepository;
    this.quotaGuard = quotaGuard;
    this.readTx = new TransactionTemplate(txManager);
    this.readTx.setReadOnly(true);
    this.publicBaseUrl = CapabilityTokens.normalizeBaseUrl(publicBaseUrl);
    this.linkMaxBytes = linkMaxBytes;
    this.tempExpiryHours = tempExpiryHours;
    this.tempDir = BoundedBody.prepareTempDir(tempDir, "workplace.storage.staged.temp-dir");
  }

  /**
   * 텍스트로 스테이징 파일 만들기 — UTF-8 로 저장한다. MIME 은 이름 확장자로 정한다({@link MimeNormalizer#inertTextMimeOf}: 확장자
   * 표대로 정하되 html·svg·xml 은 text/plain — 첨부 원본 경로에는 CSP sandbox 가 없어 문서로 렌더링되지 않게).
   *
   * @throws FileSizeLimitExceededException UTF-8 로 10MB 초과(400)
   */
  @Transactional
  public StagedFileResponse createText(long callerId, String name, String content) {
    String safeName = SafeFileNames.sanitize(name, "file");
    // UTF-8 바이트 수는 문자(UTF-16 코드 단위) 수 이상이다 — 문자 수만으로 넘으면 인코딩하지 않고 바로 거절한다.
    if (content.length() > TEXT_MAX_BYTES) {
      throw new FileSizeLimitExceededException("TEXT", TEXT_MAX_BYTES, safeName);
    }
    byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
    if (bytes.length > TEXT_MAX_BYTES) {
      throw new FileSizeLimitExceededException("TEXT", TEXT_MAX_BYTES, safeName);
    }
    // 한도 검사는 바이트를 쓰기 전, 같은 트랜잭션 안에서 — 잠금이 file INSERT 커밋까지 유지된다.
    quotaGuard.assertWithinQuotaLocked(bytes.length);
    String relativePath = pathBuilder.build(StorageDomain.STAGED, safeName);
    fileStore.storeBytes(relativePath, bytes);
    fileStore.deleteOnRollback(relativePath);
    return insertStagedFile(
        callerId, safeName, MimeNormalizer.inertTextMimeOf(safeName), bytes.length, relativePath);
  }

  /**
   * 스테이징 텍스트 파일 읽기(WP-2228) — 호출자가 올려 둔 임시 텍스트(UTF-8)의 내용을 돌려준다. 135KB 넘는 워크플로우 YAML 처럼 한 번의 도구 인자로
   * 쓰기 어려운 텍스트를 `upload_file` 로 올린 뒤 fileId 로 넘기게 하려는 것이다. 읽기만 하므로 파일은 소비하지 않는다 — 같은 fileId 로 검사와
   * 저장을 이어 할 수 있고, 24시간 안에 아무도 클레임하지 않으면 일반 만료 스윕이 지운다.
   *
   * <p>쓸 수 있는 파일은 클레임 규칙({@link com.workplace.file.api.StagedFileClaimer})과 같다 — 내가 올렸고 ATTACHMENT
   * 이며 아직 살아 있는 임시 파일. 없는 파일·남의 파일·만료·영구가 된 파일은 같은 {@link StagedFileUnusableException}(400)으로 거절해
   * 남의 fileId 존재를 떠볼 수 없게 한다.
   *
   * <p>트랜잭션은 행 조회에만 건다(WP-2228 리뷰) — file 이 RLS 라 테넌트 GUC(트랜잭션-로컬)가 있어야 행이 보인다. 최대 10MB 를 읽는 저장소
   * 읽기·디코딩은 트랜잭션 밖이라 그동안 DB 커넥션을 잡지 않는다.
   *
   * @throws StagedFileUnusableException 쓸 수 없는 파일(400)
   * @throws FileSizeLimitExceededException 텍스트 상한(10MB) 초과(400)
   * @throws IllegalArgumentException UTF-8 텍스트가 아님(400)
   * @throws FileBlobMissingException 저장소에 파일 본문이 없거나(경합으로 읽기 중 사라진 경우 포함) 읽을 수 없음
   */
  public StagedTextResponse readText(long callerId, long fileId) {
    var row =
        readTx.execute(
            status ->
                dsl.select(
                        FILE.ORIGINAL_NAME,
                        FILE.SIZE_BYTES,
                        FILE.STORAGE_PATH,
                        FILE.UPLOADED_BY,
                        FILE.CATEGORY,
                        FILE.EXPIRES_AT)
                    .from(FILE)
                    .where(FILE.ID.eq(fileId))
                    .fetchOne());
    OffsetDateTime expiresAt = row == null ? null : row.get(FILE.EXPIRES_AT);
    // 업로더가 지워져 NULL 일 수 있다(Long 비교로 NPE 를 피한다). 만료가 없으면(영구 파일) 임시 첨부가 아니다.
    boolean usable =
        row != null
            && Objects.equals(row.get(FILE.UPLOADED_BY), callerId)
            && StagedFileClaimer.CATEGORY_ATTACHMENT.equals(row.get(FILE.CATEGORY))
            && expiresAt != null
            && expiresAt.isAfter(OffsetDateTime.now());
    if (!usable) {
      throw new StagedFileUnusableException(fileId);
    }
    String name = row.get(FILE.ORIGINAL_NAME);
    if (row.get(FILE.SIZE_BYTES) > TEXT_MAX_BYTES) {
      throw new FileSizeLimitExceededException("TEXT", TEXT_MAX_BYTES, name);
    }
    String path = row.get(FILE.STORAGE_PATH);
    if (!fileStore.exists(path)) {
      throw new FileBlobMissingException(fileId);
    }
    byte[] bytes;
    try {
      bytes = fileStore.readAllBytes(path);
    } catch (UncheckedIOException e) {
      // exists() 확인과 읽기 사이에 blob 이 사라지는 경합 등 — 500 이 아니라 유실로 응답한다.
      log.warn("스테이징 텍스트 읽기 실패 fileId={} path={}", fileId, path, e);
      throw new FileBlobMissingException(fileId);
    }
    return new StagedTextResponse(name, decodeUtf8(bytes, name));
  }

  /**
   * UTF-8 로 엄격히 읽는다 — 깨진 바이트를 `?` 로 바꿔 저장하면 YAML 이 조용히 달라지므로 오류로 거절한다. 앞의 BOM(U+FEFF)은 YAML 파서가 못
   * 읽어 뗀다.
   */
  private static String decodeUtf8(byte[] bytes, String name) {
    try {
      String text =
          StandardCharsets.UTF_8
              .newDecoder()
              .onMalformedInput(CodingErrorAction.REPORT)
              .onUnmappableCharacter(CodingErrorAction.REPORT)
              .decode(ByteBuffer.wrap(bytes))
              .toString();
      return text.startsWith("\uFEFF") ? text.substring(1) : text;
    } catch (CharacterCodingException e) {
      throw new IllegalArgumentException("UTF-8 텍스트 파일이 아닙니다: " + name);
    }
  }

  /**
   * 브라우저 멀티파트 파일로 스테이징 파일 만들기(WP-574 메일 작성 첨부) — 다른 길과 같은 모양의 임시 ATTACHMENT FILE 행을 만든다. 크기 상한은 호출
   * 도메인이 자기 문구로 먼저 본다(여기선 다시 보지 않는다 — 멀티파트 상한 25MB 가 이미 걸려 있다). MIME 은 이름·브라우저 값으로 정규화하고, 형식이 깨졌거나
   * 와일드카드면 octet-stream 으로 둔다(발송 MIME 파트 헤더로 쓰이므로).
   */
  @Transactional
  public StagedFileResponse createFromMultipart(long callerId, MultipartFile file) {
    String safeName = SafeFileNames.sanitize(file.getOriginalFilename(), "file");
    String mime =
        MimeNormalizer.concreteOrOctetStream(
            MimeNormalizer.normalize(safeName, file.getContentType()));
    quotaGuard.assertWithinQuotaLocked(file.getSize());
    String relativePath = pathBuilder.build(StorageDomain.STAGED, safeName);
    fileStore.store(relativePath, file);
    fileStore.deleteOnRollback(relativePath);
    return insertStagedFile(callerId, safeName, mime, file.getSize(), relativePath);
  }

  /**
   * 서버가 가진 바이트로 스테이징 파일 만들기(WP-1517 메일 서명 이미지의 발송용 사본) — 다른 길과 같은 모양의 임시 ATTACHMENT FILE 행을 만든다. 쿼터
   * 검사·저장·롤백 시 파일 삭제는 {@link #createText} 와 같다. MIME 은 받은 값을 그대로 쓴다(호출자가 바이트로 이미 판정했다).
   */
  @Transactional
  public StagedFileResponse createFromBytes(long callerId, String name, String mime, byte[] bytes) {
    String safeName = SafeFileNames.sanitize(name, "file");
    // 한도 검사는 바이트를 쓰기 전, 같은 트랜잭션 안에서 — 잠금이 file INSERT 커밋까지 유지된다.
    quotaGuard.assertWithinQuotaLocked(bytes.length);
    String relativePath = pathBuilder.build(StorageDomain.STAGED, safeName);
    fileStore.storeBytes(relativePath, bytes);
    fileStore.deleteOnRollback(relativePath);
    return insertStagedFile(callerId, safeName, mime, bytes.length, relativePath);
  }

  /**
   * 이미 저장된 FILE(다른 도메인의 첨부 등)의 바이트를 복사해 스테이징 파일로 만든다(WP-1705). 읽기 권한은 호출자(StagedFileCopyService 의
   * 출처 리졸버)가 이미 확인했다 — 여기서는 원본 행·크기·blob 만 본다. 원본은 건드리지 않는다.
   *
   * <p>크기 상한은 링크 모드와 같은 25MB({@code linkMaxBytes}) — 큰 드라이브 파일을 통째로 복사하지 않게 한다. 거절·유실은 모두 저장 전에
   * 던지므로 행·blob 이 남지 않는다.
   *
   * <p>MIME 은 원본 값을 쓰되 html·xml 계열(svg 포함)은 text/plain 으로 둔다 — 텍스트 스테이징({@link
   * MimeNormalizer#inertTextMimeOf})과 같은 규칙. 드라이브 원본은 CSP sandbox 로 서빙되지만 스테이징 파일이 붙는 이슈·챗·노트 첨부 원본
   * 경로에는 그게 없어, 그대로 옮기면 이 출처에서 문서로 렌더링될 수 있다. 깨진·와일드카드 값은 octet-stream(멀티파트 경로와 같은 규칙).
   *
   * <p>링크 PUT 완료({@link #completeUpload})처럼 감사 로그를 같은 트랜잭션에 남긴다 — 누가 어느 출처의 어느 원본 FILE 을 복사했는지.
   *
   * @param name 복사본 이름(null·공백이면 원본 이름)
   * @param source 출처 키(issue·issue_chat·drive — 감사 기록용)
   * @throws com.workplace.file.exception.FileNotFoundException 원본 행이 없음(404)
   * @throws FileSizeLimitExceededException 원본이 25MB 초과(400)
   * @throws com.workplace.file.exception.FileBlobMissingException 원본 blob 유실
   */
  @Transactional
  public StagedFileResponse createFromCopy(
      long callerId, long srcFileId, String name, String source) {
    var src =
        dsl.select(
                FILE.ORIGINAL_NAME,
                FILE.STORED_NAME,
                FILE.MIME_TYPE,
                FILE.SIZE_BYTES,
                FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(srcFileId))
            .fetchOne();
    if (src == null) {
      throw new FileNotFoundException(srcFileId);
    }
    String safeName =
        SafeFileNames.sanitize(
            name != null && !name.isBlank() ? name : src.get(FILE.ORIGINAL_NAME), "file");
    long size = src.get(FILE.SIZE_BYTES);
    if (size > linkMaxBytes) {
      throw new FileSizeLimitExceededException("ATTACHMENT", linkMaxBytes, safeName);
    }
    String srcPath = src.get(FILE.STORAGE_PATH);
    if (!fileStore.exists(srcPath)) {
      throw new FileBlobMissingException(srcFileId);
    }
    // 한도 검사는 바이트를 쓰기 전, 같은 트랜잭션 안에서 — 잠금이 file INSERT 커밋까지 유지된다.
    quotaGuard.assertWithinQuotaLocked(size);
    // 경로 확장자는 사용자가 준 이름이 아니라 원본 저장 이름 기준 — 이름을 바꿔도 blob 확장자는 원본을 따른다.
    String relativePath =
        pathBuilder.buildWithExtensionOf(StorageDomain.STAGED, src.get(FILE.STORED_NAME));
    // 정리는 복사보다 먼저 등록한다 — 복사 도중 실패(디스크 부족 등)로 반쯤 쓴 파일도 롤백 때 지워진다(없는 경로 삭제는 no-op).
    fileStore.deleteOnRollback(relativePath);
    fileStore.copy(srcPath, relativePath);
    StagedFileResponse saved =
        insertStagedFile(
            callerId,
            safeName,
            // 복사본 저장 MIME — 구체 타입만 남기고(깨진·와일드카드는 octet-stream) html·xml 계열은 text/plain
            MimeNormalizer.inertMimeOf(
                MimeNormalizer.concreteOrOctetStream(src.get(FILE.MIME_TYPE))),
            size,
            relativePath);
    // IP·User-Agent 는 지금 처리 중인 인증 요청에서(요청 밖이면 null)
    RequestInfo request = RequestInfo.current();
    auditStaged(
        callerId,
        AUDIT_COPY,
        saved,
        "스테이징 파일 복사: ",
        request.ip(),
        request.userAgent(),
        Map.of("source", source, "sourceFileId", srcFileId, "sizeBytes", saved.sizeBytes()));
    return saved;
  }

  /** 스테이징 파일 생성 감사 로그 한 줄(같은 트랜잭션) — actor 는 callerId, 대상은 새 FILE 행. 복사·링크 업로드 완료가 함께 쓴다. */
  private void auditStaged(
      long actorId,
      String action,
      StagedFileResponse saved,
      String descriptionPrefix,
      String ip,
      String userAgent,
      Map<String, Object> detail) {
    auditLogService.log(
        actorId,
        usernameOf(actorId),
        action,
        "file",
        String.valueOf(saved.fileId()),
        descriptionPrefix + saved.name(),
        ip,
        userAgent,
        "SUCCESS",
        null,
        detail);
  }

  /**
   * 일회용 PUT 링크 발급 — 이름을 {@link SafeFileNames#sanitize} 로 정리해 링크에 묶는다. 발급자의 만료 행을 함께 정리한다. 권한 검사는 하지
   * 않는다(인증만) — 파일을 묶는 쪽 도메인이 클레임 때 권한을 본다.
   */
  @Transactional
  public StagedUploadLinkResponse issueLink(long callerId, String name) {
    String safeName = SafeFileNames.sanitize(name, "file");
    links.deleteExpiredByUser(callerId);
    String token = CapabilityTokens.generate(TOKEN_PREFIX);
    OffsetDateTime expiresAt = OffsetDateTime.now(ZoneOffset.UTC).plus(TTL);
    links.insert(CapabilityTokens.sha256Hex(token), callerId, safeName, expiresAt);
    return new StagedUploadLinkResponse(
        publicBaseUrl + PUBLIC_PATH + token, "PUT", expiresAt, linkMaxBytes, safeName, true);
  }

  /**
   * 공개 업로드 1·2단계 — 본문을 읽기 전에 토큰·만료를 확인하고, 본문 형식(폼·멀티파트·깨진·와일드카드 Content-Type 거부)과 선언된
   * 크기(Content-Length)를 본 뒤 원자적으로 소비한다. 트랜잭션 밖에서 부른다(소비가 뒤이은 실패와 함께 롤백되지 않게). 소비 전
   * 거부(404·410·415·400)는 링크를 태우지 않는다.
   *
   * <p>폼(application/x-www-form-urlencoded)은 Spring 의 FormContentFilter 가 PUT 본문을 미리 읽어 버려 빈 파일이
   * 저장되므로 받지 않는다 — curl 의 {@code --data-binary} 기본값이다. 형식이 깨졌거나 와일드카드인 Content-Type 은
   * FILE.mime_type 으로 저장되면 다운로드 응답 헤더를 만들 때마다 500 이 나므로 막는다.
   *
   * @param contentLength 요청 Content-Length(없으면 -1 — chunked). 넘치면 본문을 받기 전에 거부한다
   * @return 소비된 행
   */
  public StagedLinkRow consumeUpload(String token, String contentType, long contentLength) {
    String tokenHash = tokenHashFor(token);
    requireUsable(tokenHash);
    // 폼·멀티파트·깨진·와일드카드 Content-Type 거부 — 드라이브 업로드 링크와 같은 규칙(RawUploadContentTypes)
    RawUploadContentTypes.rejectReason(contentType)
        .ifPresent(
            r -> {
              throw new StagedUploadRejectedException(
                  HttpStatus.UNSUPPORTED_MEDIA_TYPE, r.message());
            });
    if (contentLength > linkMaxBytes) {
      throw new StagedUploadRejectedException(
          HttpStatus.BAD_REQUEST, "파일이 너무 큽니다 (최대 " + BoundedBody.toMb(linkMaxBytes) + "MB)");
    }
    StagedLinkRow link = links.consume(tokenHash).orElse(null);
    if (link == null) {
      // 0행 — 본문 전 확인과 같은 판정으로 404·410 을 가른다. 판정이 "쓸 수 있음"이면 그 사이 다른 요청이 소비한 것이므로 410.
      requireUsable(tokenHash);
      throw new StagedUploadLinkGoneException();
    }
    if (!tenantStatusChecker.isActive(link.tenantId())) {
      // 확인과 소비 사이에 테넌트가 정지됐다 — 링크 존재를 드러내지 않는다(이미 소비됐다).
      throw new StagedUploadLinkNotFoundException();
    }
    return link;
  }

  /**
   * 공개 업로드 3단계 — 소비된 링크의 발급자가 지금도 워크스페이스 ACTIVE 멤버인지 다시 확인한다(WP-417 멤버십 정지 반영). 본문을 받기 전에 부른다. 호출부가
   * TenantContext 를 링크의 테넌트로 설정한다.
   *
   * @throws StagedUploadLinkForbiddenException 발급자가 정지·탈퇴됨(403)
   */
  @Transactional(readOnly = true)
  public void requireIssuerActive(StagedLinkRow link) {
    if (membershipGuard.isForeignUser(link.userId())) {
      throw new StagedUploadLinkForbiddenException();
    }
  }

  /**
   * 공개 업로드 4단계 — 본문을 세는 스트림으로 임시 파일에 받는다. 트랜잭션·DB 연결 없이 돈다. 원시 PUT 본문에는 멀티파트 상한이 걸리지 않고
   * Content-Length 가 없을 수도 있어(chunked) 이 세기가 유일한 제한이다. 넘으면 그 자리에서 끊는다.
   *
   * @return 받은 본문(닫으면 임시 파일을 지운다)
   * @throws StagedUploadRejectedException 크기 초과·본문 중단(400), 임시 파일 생성·쓰기 실패(500). 링크는 이미 소비됐다
   */
  public BoundedBody.Received receiveBody(
      StagedLinkRow link, InputStream body, String contentType) {
    Path temp;
    try {
      temp = Files.createTempFile(tempDir, "staged-upload-", ".part");
    } catch (IOException e) {
      throw storageFailed(link.id(), e);
    }
    try {
      long size =
          BoundedBody.copyWithCap(body, temp, linkMaxBytes, StagedUploadRejectedException::new);
      return new BoundedBody.Received(temp, size, RawUploadContentTypes.bare(contentType));
    } catch (IOException e) {
      BoundedBody.deleteQuietly(temp);
      throw storageFailed(link.id(), e);
    } catch (RuntimeException e) {
      // 어떤 실패든(상한 초과·중단·예상 못 한 런타임 예외) 임시 파일을 남기지 않는다 — 드라이브 업로드 링크와 같은 규칙.
      BoundedBody.deleteQuietly(temp);
      throw e;
    }
  }

  /**
   * 공개 업로드 5단계 — 받아 둔 본문을 저장소({@code staged} 도메인)로 옮기고 발급자의 임시 ATTACHMENT FILE 행을 만든 뒤 사용 감사(actor
   * = 발급자, 요청 IP·User-Agent)를 같은 트랜잭션에 남긴다. 저장 MIME 은 {@link MimeNormalizer#normalizeSniffing}(링크
   * 이름, Content-Type, 받은 본문).
   */
  @Transactional
  public StagedFileResponse completeUpload(
      StagedLinkRow link, BoundedBody.Received body, String clientIp, String userAgent) {
    // 받은 본문 크기로 한도를 본다 — 넘치면 409 이고 링크는 이미 소비됐다(크기 초과 400 과 같이 새 링크가 필요하다).
    quotaGuard.assertWithinQuotaLocked(body.size());
    String relativePath = pathBuilder.build(StorageDomain.STAGED, link.fileName());
    try {
      fileStore.storeFrom(relativePath, body.path());
    } catch (UncheckedIOException e) {
      throw storageFailed(link.id(), e);
    }
    fileStore.deleteOnRollback(relativePath);
    StagedFileResponse saved =
        insertStagedFile(
            link.userId(),
            link.fileName(),
            MimeNormalizer.normalizeSniffing(link.fileName(), body.mimeType(), body.path()),
            body.size(),
            relativePath);
    auditStaged(
        link.userId(),
        AUDIT_LINK_USE,
        saved,
        "스테이징 업로드 링크 사용: ",
        ClientIpExtractor.forAudit(clientIp),
        userAgent,
        Map.of("stagedLinkId", link.id(), "sizeBytes", saved.sizeBytes()));
    return saved;
  }

  /** 임시 ATTACHMENT FILE 행을 만든다 — 클레임({@code StagedFileClaimer})이 요구하는 모양(업로더·category·만료)으로. */
  private StagedFileResponse insertStagedFile(
      long uploaderId, String name, String mimeType, long sizeBytes, String relativePath) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    OffsetDateTime expiresAt = now.plusHours(tempExpiryHours);
    long fileId =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, name)
            // stored_name = 경로의 마지막 세그먼트(uuid.ext) — 코어 업로드와 같은 인바리언트
            .set(FILE.STORED_NAME, relativePath.substring(relativePath.lastIndexOf('/') + 1))
            .set(FILE.MIME_TYPE, mimeType)
            .set(FILE.SIZE_BYTES, sizeBytes)
            .set(FILE.CATEGORY, StagedFileClaimer.CATEGORY_ATTACHMENT)
            .set(FILE.STORAGE_PATH, relativePath)
            .set(FILE.UPLOADED_BY, uploaderId)
            .set(FILE.CREATED_AT, now)
            .set(FILE.EXPIRES_AT, expiresAt)
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    return new StagedFileResponse(fileId, name, sizeBytes, mimeType, expiresAt);
  }

  /** 토큰 접두사가 {@code su_} 인지 보고 해시를 돌려준다. 아니면 404(DB 를 건드리지 않는다). */
  private static String tokenHashFor(String token) {
    if (token == null || !token.startsWith(TOKEN_PREFIX)) {
      throw new StagedUploadLinkNotFoundException();
    }
    return CapabilityTokens.sha256Hex(token);
  }

  /**
   * 소비 없이 링크 상태를 판정한다 — 본문 전 확인과 소비 실패 분류가 같이 써서 판정이 갈라지지 않게 한다: 없음·비활성 테넌트는 404(존재 은닉), 사용·만료는
   * 410, 쓸 수 있으면 그 행.
   */
  private StagedLinkRow requireUsable(String tokenHash) {
    StagedLinkRow link =
        links.resolve(tokenHash).orElseThrow(StagedUploadLinkNotFoundException::new);
    if (!tenantStatusChecker.isActive(link.tenantId())) {
      throw new StagedUploadLinkNotFoundException();
    }
    if (link.usedAt() != null || !link.expiresAt().isAfter(OffsetDateTime.now())) {
      throw new StagedUploadLinkGoneException();
    }
    return link;
  }

  /**
   * 소비 뒤 서버 쪽 입출력 실패(임시 파일 생성·쓰기, 저장소 복사) — 500 은 그대로 두되 새 링크 발급을 안내한다. 원인은 서버 로그에만 남기고, 어떤 링크인지
   * 추적할 수 있게 링크 행 id 를 남긴다(토큰은 남기지 않는다).
   */
  private static StagedUploadRejectedException storageFailed(long linkId, Exception cause) {
    log.error("스테이징 업로드 링크 본문 저장 실패 stagedLinkId={}", linkId, cause);
    return new StagedUploadRejectedException(
        HttpStatus.INTERNAL_SERVER_ERROR, "업로드한 파일을 저장하지 못했습니다. 새 링크를 발급받으세요");
  }

  private String usernameOf(long userId) {
    return userRepository
        .findById(userId)
        .map(UserResponse::username)
        .orElse(String.valueOf(userId));
  }
}
