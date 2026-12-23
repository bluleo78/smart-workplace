package com.workplace.drive.m365;

import com.workplace.audit.service.AuditLogService;
import com.workplace.drive.exception.DriveUploadOffsetMismatchException;
import com.workplace.drive.exception.DriveUploadSessionException;
import com.workplace.drive.m365.dto.SharePointEmptyFileRequest;
import com.workplace.drive.m365.dto.SharePointItem;
import com.workplace.drive.m365.dto.SharePointUploadCheckRequest;
import com.workplace.drive.m365.dto.SharePointUploadCheckResponse;
import com.workplace.drive.m365.dto.SharePointUploadCheckResponse.Conflict;
import com.workplace.drive.m365.dto.SharePointUploadChunkResponse;
import com.workplace.drive.m365.dto.SharePointUploadSessionResponse;
import com.workplace.drive.m365.dto.SharePointUploadStartRequest;
import com.workplace.drive.m365.dto.UploadConflict;
import com.workplace.drive.m365.exception.SharePointUploadException;
import com.workplace.drive.service.DriveUploadLimits;
import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.global.util.UnicodeNames;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.SharePointWriteConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.service.SharePointTokenService;
import com.workplace.user.repository.UserRepository;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * SharePoint 라이브러리 업로드(WP-3310). 호출자의 위임 쓰기 토큰으로 Graph 업로드 세션을 열고, 이후 조각·완료·취소는 암호화 토큰에 담긴 업로드 주소로
 * 한다(Graph 토큰 불필요 — 계정이 아직 호출자 것인지만 본다). Graph 호출은 DB 트랜잭션 밖에서 하고 감사 기록만 짧은 트랜잭션으로 남긴다.
 */
@Service
class SharePointUploadService {

  private static final Logger log = LoggerFactory.getLogger(SharePointUploadService.class);

  /** 화면이 나눠 보낼 조각 크기(10MiB). 서버가 받는 상한이기도 하다. */
  static final int CHUNK_SIZE = 10_485_760;

  /** 마지막이 아닌 조각은 이 값(320KiB)의 배수여야 한다(Graph 규칙). */
  private static final int CHUNK_UNIT = 327_680;

  /**
   * 업로드 토큰 수명 — Graph 세션의 처음 만료 시각에 묶지 않는다. 조각을 받을 때마다 Graph 가 그 시각을 늘려, 묶으면 살아 있는 세션을 먼저 끊는다. 세션이
   * 정말 끝났으면 Graph 응답(400·401·404·410)이 만료로 알린다.
   */
  private static final Duration TOKEN_TTL = Duration.ofHours(24);

  /** 감사 행위·자원 이름. */
  private static final String AUDIT_ACTION = "SHAREPOINT_FILE_UPLOAD";

  private final SharePointTokenService tokens;
  private final SharePointTokenCall tokenCall;
  private final SharePointUploadTokens uploadTokens;
  private final GraphApiClient graph;
  private final DriveUploadLimits limits;
  private final AuditLogService auditLog;
  private final UserRepository users;
  private final TransactionTemplate tx;

  SharePointUploadService(
      SharePointTokenService tokens,
      SharePointTokenCall tokenCall,
      SharePointUploadTokens uploadTokens,
      GraphApiClient graph,
      DriveUploadLimits limits,
      AuditLogService auditLog,
      UserRepository users,
      PlatformTransactionManager txManager) {
    this.tokens = tokens;
    this.tokenCall = tokenCall;
    this.uploadTokens = uploadTokens;
    this.graph = graph;
    this.limits = limits;
    this.auditLog = auditLog;
    this.users = users;
    this.tx = new TransactionTemplate(txManager);
  }

  /** 감사 기록에 남길 업로드 대상. */
  private record Target(
      long userId,
      long accountId,
      String driveId,
      String folderId,
      String fileName,
      long sizeBytes,
      UploadConflict conflict) {

    static Target of(SharePointUploadTokens.Upload u) {
      return new Target(
          u.userId(),
          u.accountId(),
          u.driveId(),
          u.parentItemId(),
          u.fileName(),
          u.size(),
          u.conflict());
    }
  }

  // ───── 이름 확인 ─────

  /** 올리려는 이름 가운데 이미 있는 것. 하나라도 확인하지 못하면 전체가 실패한다(확인 못 한 이름을 「없음」으로 답하지 않는다). */
  SharePointUploadCheckResponse check(
      long userId, String driveId, SharePointUploadCheckRequest req) {
    // 쓸 수 없는 이름은 건너뛴다 — 시작에서 실패 행이 된다
    List<String> names = new ArrayList<>();
    List<String> paths = new ArrayList<>();
    for (String name : req.names()) {
      String nfc = UnicodeNames.toNfc(name);
      if (SharePointFileNames.isValid(nfc)) {
        names.add(name);
        paths.add(childPath(driveId, req.itemId(), nfc));
      }
    }
    try {
      return new SharePointUploadCheckResponse(
          tokenCall.callWrite(
              userId, req.accountId(), token -> findConflicts(token, names, paths)));
    } catch (GraphHttpException e) {
      if (e.status() == 401 || e.status() == 403) {
        throw SharePointUploadException.forbidden();
      }
      throw e;
    }
  }

  /** 한꺼번에 조회해 있는 항목만 모은다. 404 는 겹치지 않음, 그 밖의 항목 오류는 그 상태로 올린다(401 은 호출기가 다시 시도). */
  private List<Conflict> findConflicts(String token, List<String> names, List<String> paths) {
    List<Conflict> conflicts = new ArrayList<>();
    List<GraphApiClient.GetResult> results = graph.getAll(token, paths);
    for (int i = 0; i < results.size(); i++) {
      GraphApiClient.GetResult r = results.get(i);
      if (r.status() >= 200 && r.status() < 300 && r.body() != null) {
        conflicts.add(new Conflict(names.get(i), SharePointItemService.toItem(r.body())));
      } else if (r.status() != 404) {
        // 0(응답에 빠짐)·본문 없는 2xx 도 「모름」이라 502 로 나간다
        throw new GraphHttpException(r.status());
      }
    }
    return conflicts;
  }

  // ───── 시작·빈 파일 ─────

  /** 업로드 세션을 열고 토큰을 돌려준다. */
  SharePointUploadSessionResponse start(
      long userId, String driveId, SharePointUploadStartRequest req) {
    String name = UnicodeNames.toNfc(req.fileName());
    Target target =
        new Target(
            userId, req.accountId(), driveId, req.itemId(), name, req.size(), req.conflict());
    return audited(
        target,
        () -> {
          requireValidName(name);
          requireWithinLimit(req.size(), name);
          String path = childPath(driveId, req.itemId(), name) + ":/createUploadSession";
          GraphApiClient.UploadSession session =
              write(
                  userId,
                  req.accountId(),
                  token -> graph.createUploadSession(token, path, req.conflict().behavior()));
          String token =
              uploadTokens.encode(
                  new SharePointUploadTokens.Upload(
                      userId,
                      req.accountId(),
                      driveId,
                      req.itemId(),
                      name,
                      req.size(),
                      req.conflict(),
                      session.uploadUrl(),
                      OffsetDateTime.now().plus(TOKEN_TTL)));
          return new SharePointUploadSessionResponse(token, CHUNK_SIZE, 0, req.size());
        });
  }

  /** 빈 파일은 업로드 세션을 쓸 수 없어 한 번에 올린다. */
  SharePointItem createEmpty(long userId, String driveId, SharePointEmptyFileRequest req) {
    String name = UnicodeNames.toNfc(req.fileName());
    Target target =
        new Target(userId, req.accountId(), driveId, req.itemId(), name, 0, req.conflict());
    SharePointItem item =
        audited(
            target,
            () -> {
              requireValidName(name);
              String path =
                  childPath(driveId, req.itemId(), name)
                      + ":/content?@microsoft.graph.conflictBehavior="
                      + req.conflict().behavior();
              return SharePointItemService.toItem(
                  write(
                      userId,
                      req.accountId(),
                      token -> graph.putContent(token, path, new byte[0])));
            });
    audit(target, item);
    return item;
  }

  // ───── 열린 세션 ─────

  /** 지금까지 받은 위치(이어 올리기). */
  SharePointUploadSessionResponse status(long userId, String token) {
    SharePointUploadTokens.Upload upload = open(userId, token);
    long received = session(() -> receivedBytes(upload, graph.uploadStatus(upload.uploadUrl())));
    return new SharePointUploadSessionResponse(token, CHUNK_SIZE, received, upload.size());
  }

  /** 조각 하나를 이어 보낸다. Graph 가 이미 받은 범위라고 하면(416) 받은 위치를 409 로 알려 준다. */
  SharePointUploadChunkResponse putChunk(long userId, String token, long offset, InputStream body) {
    SharePointUploadTokens.Upload upload = open(userId, token);
    byte[] chunk = readChunk(body);
    requireValidChunk(offset, chunk.length, upload.size());
    Target target = Target.of(upload);
    SharePointUploadChunkResponse response =
        audited(
            target,
            () ->
                session(
                    () -> {
                      GraphApiClient.UploadProgress progress = send(upload, chunk, offset);
                      return new SharePointUploadChunkResponse(
                          receivedBytes(upload, progress),
                          progress.item() == null
                              ? null
                              : SharePointItemService.toItem(progress.item()));
                    }));
    if (response.item() != null) {
      // deferCommit 이 무시돼 마지막 조각으로 업로드가 끝난 길
      audit(target, response.item());
    }
    return response;
  }

  /** 다 올린 세션을 확정해 파일을 만든다. */
  SharePointItem complete(long userId, String token) {
    SharePointUploadTokens.Upload upload = open(userId, token);
    Target target = Target.of(upload);
    SharePointItem item =
        audited(
            target,
            () ->
                session(
                    () -> SharePointItemService.toItem(graph.completeUpload(upload.uploadUrl()))));
    audit(target, item);
    return item;
  }

  /** 세션을 버린다. */
  void cancel(long userId, String token) {
    SharePointUploadTokens.Upload upload = open(userId, token);
    session(
        () -> {
          graph.cancelUpload(upload.uploadUrl());
          return null;
        });
  }

  // ───── 공통 ─────

  /** 토큰을 풀고 그 계정이 아직 호출자 것인지 확인한다(연결을 해제했으면 만료). */
  private SharePointUploadTokens.Upload open(long userId, String token) {
    SharePointUploadTokens.Upload upload = uploadTokens.decode(token, userId);
    if (tokens.listAccounts(userId).stream().noneMatch(a -> a.accountId() == upload.accountId())) {
      throw SharePointUploadException.expired();
    }
    return upload;
  }

  /** 쓰기 토큰으로 Graph 를 부르고(401 한 번 재시도) 시작 단계의 오류로 바꾼다. */
  private <T> T write(long userId, long accountId, Function<String, T> action) {
    try {
      return tokenCall.callWrite(userId, accountId, action);
    } catch (GraphHttpException e) {
      throw SharePointUploadException.fromGraph(e, false);
    }
  }

  /** 업로드 주소 호출을 하고 세션 단계의 오류로 바꾼다. */
  private static <T> T session(Supplier<T> action) {
    try {
      return action.get();
    } catch (GraphHttpException e) {
      throw SharePointUploadException.fromGraph(e, true);
    }
  }

  /** 조각을 보낸다 — 416 이면 받은 위치를 물어 위치 불일치(409)로 알린다. */
  private GraphApiClient.UploadProgress send(
      SharePointUploadTokens.Upload upload, byte[] chunk, long offset) {
    try {
      return graph.putUploadChunk(upload.uploadUrl(), chunk, offset, upload.size());
    } catch (GraphHttpException e) {
      if (e.status() != 416) {
        throw e;
      }
      throw new DriveUploadOffsetMismatchException(
          receivedBytes(upload, graph.uploadStatus(upload.uploadUrl())));
    }
  }

  /** 다음 위치가 없으면 다 받은 것. */
  private static long receivedBytes(
      SharePointUploadTokens.Upload upload, GraphApiClient.UploadProgress progress) {
    return progress.nextOffset() == null ? upload.size() : progress.nextOffset();
  }

  /** 본문을 상한+1 바이트까지만 읽는다 — 상한을 넘으면 더 읽지 않고 413. */
  private static byte[] readChunk(InputStream body) {
    byte[] chunk;
    try {
      chunk = body.readNBytes(CHUNK_SIZE + 1);
    } catch (IOException e) {
      throw new UncheckedIOException("업로드 조각을 읽지 못했습니다", e);
    }
    if (chunk.length > CHUNK_SIZE) {
      throw new DriveUploadSessionException(
          HttpStatus.PAYLOAD_TOO_LARGE,
          DriveUploadSessionException.CODE_CHUNK_TOO_LARGE,
          "조각이 너무 큽니다");
    }
    return chunk;
  }

  /** 빈 조각·파일 범위 밖·마지막이 아닌데 320KiB 배수가 아닌 조각은 400. */
  private static void requireValidChunk(long offset, int length, long size) {
    boolean inRange = length > 0 && offset >= 0 && offset <= size - length;
    if (!inRange || (offset + length < size && length % CHUNK_UNIT != 0)) {
      throw new DriveUploadSessionException(
          HttpStatus.BAD_REQUEST,
          DriveUploadSessionException.CODE_INVALID_CHUNK,
          "조각의 크기나 위치가 올바르지 않습니다");
    }
  }

  private static void requireValidName(String name) {
    if (!SharePointFileNames.isValid(name)) {
      throw SharePointUploadException.invalidName();
    }
  }

  /** 파일당 상한(드라이브와 같은 1GB) — 바이트를 받기 전에 413. */
  private void requireWithinLimit(long size, String name) {
    long limit = limits.perFileMaxBytes();
    if (size > limit) {
      throw new DriveUploadSessionException(
          HttpStatus.PAYLOAD_TOO_LARGE,
          "UPLOAD_FILE_TOO_LARGE",
          FileSizeLimitExceededException.perFileMessage(limit, name));
    }
  }

  /** 경로 방식의 자식 주소 — 부모가 없으면 라이브러리 루트. 이름은 경로 문법으로 읽히지 않게 인코딩한다. */
  private static String childPath(String driveId, String parentId, String name) {
    return "/drives/"
        + GraphPager.enc(driveId)
        + (parentId == null ? "/root" : "/items/" + GraphPager.enc(parentId))
        + ":/"
        + GraphPager.enc(name);
  }

  // ───── 감사 ─────

  /** 표의 업로드 오류로 끝나면 FAILURE 를 남긴다. 위치 맞추기·5xx 등은 남기지 않는다. */
  private <T> T audited(Target target, Supplier<T> action) {
    try {
      return action.get();
    } catch (SharePointUploadException e) {
      auditFailure(target, e.code());
      throw e;
    } catch (SharePointWriteConsentRequiredException e) {
      auditFailure(target, SharePointWriteConsentRequiredException.CODE);
      throw e;
    }
  }

  /** 성공 감사 — SharePoint 가 돌려준 실제 이름과 항목 id 를 함께 남긴다(둘 다 보관이면 번호가 붙어 요청 이름과 다르다). */
  private void audit(Target t, SharePointItem created) {
    record(t, null, created);
  }

  /** 실패 감사. */
  private void auditFailure(Target t, String errorCode) {
    record(t, errorCode, null);
  }

  /**
   * 업로드 감사 한 건. 요청 흐름에 트랜잭션이 없어 짧게 열어야 테넌트 컨텍스트(RLS)가 걸린다. 저장에 실패해도 던지지 않고 로그만 남긴다 — 이미 올라간 파일이 실패로
   * 보이면 다시 시도가 중복을 만들고, 거절 이유도 500 에 묻힌다.
   *
   * @param errorCode null 이면 성공
   * @param created 성공했을 때 만들어진 항목
   */
  private void record(Target t, String errorCode, SharePointItem created) {
    Map<String, Object> meta = new LinkedHashMap<>();
    meta.put("accountId", t.accountId());
    meta.put("driveId", t.driveId());
    meta.put("folderId", t.folderId());
    // DB 는 NUL 문자를 저장하지 못한다 — 그런 이름의 거절(400)이 감사 저장 실패(500)로 바뀌지 않게 뺀다
    String fileName = t.fileName().replace("\u0000", "");
    meta.put("fileName", fileName);
    meta.put("sizeBytes", t.sizeBytes());
    meta.put("conflict", t.conflict().name());
    if (created != null) {
      meta.put("itemId", created.id());
      meta.put("itemName", created.name());
    }
    try {
      tx.executeWithoutResult(
          status ->
              auditLog.log(
                  t.userId(),
                  users
                      .findById(t.userId())
                      .map(com.workplace.user.dto.UserResponse::username)
                      .orElse(String.valueOf(t.userId())),
                  AUDIT_ACTION,
                  "drive",
                  t.driveId(),
                  "SharePoint 파일 업로드" + (errorCode == null ? ": " : " 실패: ") + fileName,
                  null,
                  null,
                  errorCode == null ? "SUCCESS" : "FAILURE",
                  errorCode,
                  meta));
    } catch (RuntimeException e) {
      log.warn(
          "SharePoint 업로드 감사 저장 실패 userId={} result={}",
          t.userId(),
          errorCode == null ? "SUCCESS" : errorCode,
          e);
    }
  }
}
