package com.workplace.mail.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.exception.EmailAttachmentNotFoundException;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailAttachmentRepository;
import com.workplace.mail.repository.EmailAttachmentRepository.AttachmentDownloadContext;
import com.workplace.mail.repository.MailAttachmentBlobRepository;
import jakarta.mail.Folder;
import jakarta.mail.Message;
import jakarta.mail.Store;
import jakarta.mail.UIDFolder;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.function.LongConsumer;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 첨부 파일 다운로드 서비스. DB 에 저장된 첨부 메타(ordinal)를 기반으로 IMAP 또는 Graph API 에서 바이너리를 재조회해 반환한다.
 *
 * <p>cache hit/miss/재fetch/TTL 슬라이딩/25MB knob 를 구현한다(slice③). provider fetch 는 content_hash 기반 blob
 * 캐시가 miss 일 때만 발생한다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class MailAttachmentService {

  private final EmailAttachmentRepository attachmentRepo;
  private final EmailAccountRepository accountRepo;
  private final MailAccountCredentials credentials;
  private final ImapConnector imapConnector;
  private final MailMessageParser parser;
  private final GraphTokenService graphTokenService;
  private final GraphApiClient graphApiClient;
  private final MailAttachmentBlobRepository blobRepo;
  private final MailAttachmentBlobStore blobStore;
  private final ContentAttachmentRepository contentAttachmentRepo;
  private final PlatformTransactionManager txManager;

  /** 첨부 캐시 최대 크기(바이트). 초과하는 첨부는 매번 provider 에서 재fetch 하고 blob 에 저장하지 않는다. 기본값 25MiB(26214400). */
  @Value("${workplace.storage.mail.max-cache-bytes:26214400}")
  private long maxCacheBytes;

  /**
   * 다운로드 결과 캐리어.
   *
   * @param contentHash 바이트의 sha256(모르면 null) — WP-574 보낸 메일 첨부 기록이 다시 해시하지 않게. 보통은 캐시 blob 의 키지만,
   *     다시 받은 원본이 기록된 해시와 달라 캐시하지 않은 경우(WP-2214)에는 그 해시의 blob 이 없을 수 있다 — 쓰는 쪽은 blob 이 없으면 새로 쓴다
   */
  public record AttachmentDownload(
      byte[] content, String filename, String contentType, String contentHash) {

    /** 해시를 모르는 다운로드. */
    public AttachmentDownload(byte[] content, String filename, String contentType) {
      this(content, filename, contentType, null);
    }
  }

  /** IMAP 접속 정보 — 짧은 트랜잭션에서 읽어 두고 접속·받기는 트랜잭션 밖에서 한다. Graph 는 null(토큰 서비스가 자기 트랜잭션으로 읽는다). */
  private record ImapLogin(EmailAccountResponse account, String password) {}

  /** 캐시 조회 결과 — 적중이면 fileRef, 아니면 provider 접속 정보(Graph 는 null). */
  private record Lookup(String cachedFileRef, long cachedSize, ImapLogin login) {}

  /**
   * 첨부 파일 바이너리 다운로드. 소유 검증 포함. 캐시 hit 시 blob 에서 즉시 반환, miss 시 provider fetch 후 캐시에 등록한다.
   *
   * <p>트랜잭션을 걸지 않는다(WP-2210, WP-432) — provider·파일 I/O 동안 DB 연결과 행 잠금을 잡지 않기 위해서다. RLS GUC 주입이 필요한
   * 소유 검증은 여기서 짧은 트랜잭션으로 읽고(없으면 거짓 404), 이후 캐시 조회·접속 정보·캐시 등록은 {@link #downloadForPreview(long,
   * AttachmentDownloadContext, LongConsumer)} 가 각자 짧은 트랜잭션으로 한다.
   *
   * <p>provider 로 IMAP/Graph 경로를 분기한다.
   */
  public AttachmentDownload download(long userId, long attachmentId) {
    // §3 소유 검증 — userId 미소유/없음이면 empty → 404. RLS 때문에 짧은 트랜잭션 안에서 읽는다.
    AttachmentDownloadContext ctx =
        new TransactionTemplate(txManager)
            .execute(
                s ->
                    attachmentRepo
                        .findContextForDownload(userId, attachmentId)
                        .orElseThrow(() -> new EmailAttachmentNotFoundException(attachmentId)));
    return download(userId, ctx);
  }

  /**
   * 이미 소유를 확인한 컨텍스트로 바이너리를 받는다(WP-388) — 호출자(보기)가 같은 요청에서 {@link
   * EmailAttachmentRepository#findContextForDownload} 로 소유·메타를 읽었으면 다시 조회하지 않게 한다. 캐시·provider 경로는
   * {@link #download(long, long)} 과 같다.
   *
   * <p>트랜잭션 없이 {@link #downloadForPreview(long, AttachmentDownloadContext, LongConsumer)} 에 위임하고 해시
   * 없는 결과로 돌려준다(WP-2210) — 죽은 행 삭제·캐시 등록은 거기서 각자 짧은 트랜잭션으로 커밋된다.
   *
   * @param ctx 이 userId 로 조회한 컨텍스트(다른 사용자의 컨텍스트를 넘기면 소유 검증을 우회한다 — 호출자 책임)
   */
  public AttachmentDownload download(long userId, AttachmentDownloadContext ctx) {
    AttachmentDownload r = downloadForPreview(userId, ctx, size -> {});
    return new AttachmentDownload(r.content(), r.filename(), r.contentType());
  }

  /**
   * {@link #download(long, AttachmentDownloadContext)} 와 같은 캐시·provider 경로를, provider 를 부르는 동안 DB
   * 연결을 잡지 않고 한다 (WP-432 미리보기 — 해시 채우기와 변환 작업이 원본을 받는다). 호출자가 트랜잭션 밖에서 불러야 의미가 있다.
   *
   * <ol>
   *   <li>짧은 트랜잭션: 캐시 조회(+TTL 갱신) 또는 IMAP 접속 정보 읽기(RLS — 트랜잭션 밖이면 빈 결과로 거짓 404).
   *   <li>트랜잭션 없음: 캐시 blob 복호화 또는 provider 받기.
   *   <li>짧은 트랜잭션: 캐시 등록(blob 행·content_hash) — blob 파일은 그 전에 트랜잭션 밖에서 쓴다. 받은 원본의 해시가 기록된
   *       content_hash 와 다르면 등록하지 않는다(WP-2214).
   * </ol>
   *
   * @param ctx 이 userId 로 소유를 확인한 컨텍스트(호출자 책임)
   * @throws EmailAttachmentNotFoundException 원본이 provider 에 없을 때
   */
  public AttachmentDownload downloadForPreview(long userId, AttachmentDownloadContext ctx) {
    return downloadForPreview(userId, ctx, size -> {});
  }

  /**
   * {@link #downloadForPreview(long, AttachmentDownloadContext)} 에 캐시 적중 시 받기 전 크기 확인을 더한 형태(WP-574
   * — 발송이 첨부 합계 상한을 캐시 blob 의 실제 크기로 먼저 본다). 확인이 예외를 던지면 blob 을 읽지 않고 그대로 전파한다.
   *
   * @param beforeCachedLoad 캐시 적중 시 blob 실제 크기를 받는 확인(예외로 중단)
   */
  public AttachmentDownload downloadForPreview(
      long userId, AttachmentDownloadContext ctx, LongConsumer beforeCachedLoad) {
    // 이름 없는 첨부는 저장·목록과 같은 attachment-{id} 로 내려받게 한다(WP-3474)
    String filename = MailAttachmentResolver.displayNameOf(ctx);
    String contentType = ctx.contentType() != null ? ctx.contentType() : "application/octet-stream";
    TransactionTemplate tx = new TransactionTemplate(txManager);

    Lookup lookup =
        tx.execute(
            s -> {
              if (ctx.contentHash() != null) {
                var hit = blobRepo.findByHash(ctx.contentHash());
                // touch=false 면 그 사이 GC 가 행을 지운 것(WP-2210) — 적중으로 치지 않고 miss 로 넘긴다
                if (hit.isPresent()) {
                  if (blobRepo.touch(ctx.contentHash())) {
                    return new Lookup(hit.get().fileRef(), hit.get().sizeBytes(), null);
                  }
                  logCacheBlobGone(ctx);
                }
              }
              return new Lookup(null, 0, providerLogin(userId, ctx));
            });
    ImapLogin login = lookup.login();
    if (lookup.cachedFileRef() != null) {
      beforeCachedLoad.accept(lookup.cachedSize());
      // 파일이 GC 로 이미 지워졌으면(WP-2210) 경고 뒤 원본에서 다시 받는다 — 접속 정보는 짧은 트랜잭션으로 읽는다
      var cached = blobStore.loadIfPresent(lookup.cachedFileRef());
      if (cached.isPresent()) {
        return new AttachmentDownload(cached.get(), filename, contentType, ctx.contentHash());
      }
      logCacheBlobGone(ctx);
      String deadFileRef = lookup.cachedFileRef();
      // 파일만 사라진 행은 먼저 자기 트랜잭션으로 커밋해 지운다(WP-2210) — 아래 접속 정보 읽기(404 가능)가
      // 롤백돼도 삭제가 되돌려지지 않게 하고, 다시 받기가 새 행을 등록해 캐시가 되살아난다
      tx.executeWithoutResult(s -> blobRepo.deleteIfFileRef(ctx.contentHash(), deadFileRef));
      login = tx.execute(s -> providerLogin(userId, ctx));
    }

    byte[] content = fetchWith(login, userId, ctx);

    if (cacheable(ctx, content)) {
      String hash = sha256Hex(content);
      if (ctx.contentHash() != null && !ctx.contentHash().equals(hash)) {
        // 캐시 해시와 다시 받은 원본이 다르면 원본이 바뀐 것 — 남겨 둔다(WP-2210).
        // content_hash 는 불변이라 새 해시로 blob 을 만들어도 아무 첨부도 참조하지 못하고 받을 때마다 고아 행·파일만
        // 쌓인다(WP-2214) — 캐시하지 않고 받은 바이트와 그 해시만 돌려준다.
        log.warn(
            "메일 첨부 원본이 캐시 해시와 다름(WP-2210) — 캐시하지 않음(WP-2214): attachmentId={} cached={} fetched={}",
            ctx.attachmentId(),
            shortHash(ctx.contentHash()),
            shortHash(hash));
      } else {
        String fileRef = storeBlob(hash, content);
        Boolean kept = tx.execute(s -> registerCache(ctx, hash, fileRef, content.length));
        if (!Boolean.TRUE.equals(kept)) {
          // 첫 기록에 졌거나 그사이 첨부 행이 지워졌다(WP-2222) — 되돌린 등록의 파일은 트랜잭션 밖에서 지운다(디스크 I/O)
          blobStore.deleteQuietly(fileRef);
          log.warn(
              "메일 첨부 해시 기록이 받은 해시와 다르거나 첨부가 사라져 캐시 등록을 되돌림(WP-2222): attachmentId={} fetched={}",
              ctx.attachmentId(),
              shortHash(hash));
        }
      }
      return new AttachmentDownload(content, filename, contentType, hash);
    }
    return new AttachmentDownload(content, filename, contentType);
  }

  /** 캐시 blob 이 사라져 원본에서 다시 받는 경우를 남긴다(WP-2210) — 해시는 앞 8자만. */
  private void logCacheBlobGone(AttachmentDownloadContext ctx) {
    log.warn(
        "메일 첨부 캐시 blob 이 사라져 원본에서 다시 받음(WP-2210): attachmentId={} hash={}",
        ctx.attachmentId(),
        shortHash(ctx.contentHash()));
  }

  /** 로그용 해시 앞 8자(WP-2210) — 8자 이하면 그대로. */
  static String shortHash(String hash) {
    return hash.length() > 8 ? hash.substring(0, 8) : hash;
  }

  /** 캐시 대상인지 — 상한 이하이고 manifest 가 있는 첨부만(레거시 contentAttachmentId==0 은 기록할 곳이 없다). */
  private boolean cacheable(AttachmentDownloadContext ctx, byte[] content) {
    return content.length <= maxCacheBytes && ctx.contentAttachmentId() != 0;
  }

  /** 캐시 blob 파일을 암호화해 쓴다(디스크 I/O — 트랜잭션 밖이어도 된다). */
  private String storeBlob(String hash, byte[] content) {
    return blobStore.store(TenantContext.get(), hash, content);
  }

  /**
   * 캐시 blob 행·content_hash 를 기록한다(트랜잭션 안). 등록이 남았으면 true, 되돌렸으면 false(WP-2222).
   *
   * <p>동시 첫 열람에서 다른 요청이 다른 해시를 먼저 기록하면 content_hash 는 불변이라 내 해시의 blob 은 아무 첨부도 참조하지 못하는 고아다 — 행을 내
   * file_ref 일 때만 지우고(같은 해시를 다른 첨부가 이미 등록했다면 그 행은 남긴다) false 를 돌려 호출자가 파일을 지우게 한다.
   */
  private boolean registerCache(
      AttachmentDownloadContext ctx, String hash, String fileRef, long sizeBytes) {
    // 동시 경쟁 흡수 — 이미 있으면 충돌 때 마지막 접근을 갱신하고 행을 잠근다(WP-2209). GC 삭제는 잠긴 행을 건너뛰고(WP-2211)
    // 커밋 뒤에는 갱신된 접근이 최근 접근 유예에 걸려 남는다. 같은 해시를 먼저 등록한 행이 있으면 이 요청의 fileRef 파일은
    // 행 없이 남는다(orphan) — 고아 파일 백스톱 스윕이 정리한다.
    blobRepo.insertIfAbsent(hash, fileRef, sizeBytes);
    // 불변 content_hash 1회 기록(이미 non-null 이면 NO-OP) 후 실제 기록된 값을 확인한다.
    String recorded =
        contentAttachmentRepo.recordContentHashIfNull(ctx.contentAttachmentId(), hash);
    if (hash.equals(recorded)) {
      return true;
    }
    blobRepo.deleteIfFileRef(hash, fileRef);
    return false;
  }

  /**
   * provider 받기 전 DB 에서 읽을 것(트랜잭션 안) — IMAP 은 계정·비밀번호, Graph 는 없음(null). 받을 수 없는 좌표(로컬 작성 보낸메일
   * imap_uid=0)는 여기서 404 로 끊는다.
   */
  private ImapLogin providerLogin(long userId, AttachmentDownloadContext ctx) {
    long attachmentId = ctx.attachmentId();
    if ("M365_GRAPH".equals(ctx.provider())) {
      return null;
    }
    // 로컬에서 작성한 보낸메일(imap_uid=0) — IMAP 에 파트 없으므로 404.
    if (ctx.imapUid() == 0L) {
      throw new EmailAttachmentNotFoundException(attachmentId);
    }
    EmailAccountResponse account =
        accountRepo
            .findByIdAndUser(userId, ctx.accountId())
            .orElseThrow(() -> new EmailAttachmentNotFoundException(attachmentId));
    String password =
        accountRepo
            .findEncryptedPassword(userId, ctx.accountId())
            .map(enc -> credentials.decrypt(ctx.accountId(), enc))
            .orElseThrow(() -> new EmailAttachmentNotFoundException(attachmentId));
    return new ImapLogin(account, password);
  }

  /** provider 분기 — IMAP 또는 Graph 에서 바이트를 가져온다(접속·받기만 — 트랜잭션 밖에서 불러도 된다). */
  private byte[] fetchWith(ImapLogin login, long userId, AttachmentDownloadContext ctx) {
    if ("M365_GRAPH".equals(ctx.provider())) {
      return graphBytes(userId, ctx, ctx.attachmentId());
    }
    return imapBytes(login, ctx, ctx.attachmentId());
  }

  /**
   * Graph API 에서 첨부 바이트를 가져온다. GET /me/messages/{msgId}/attachments/{attachId} — ordinal 의존 없이 안정
   * id 기반. contentBytes 는 base64 인코딩되어 있어 디코드해 반환한다.
   *
   * <p>V91 이전 동기화 행(provider_attachment_id=null)은 404 처리한다.
   */
  private byte[] graphBytes(long userId, AttachmentDownloadContext ctx, long attachmentId) {
    if (ctx.providerMessageId() == null) {
      log.warn("Graph 첨부 다운로드: provider_message_id 없음 (attachmentId={})", attachmentId);
      throw new EmailAttachmentNotFoundException(attachmentId);
    }
    if (ctx.providerAttachmentId() == null) {
      log.warn(
          "Graph 첨부 다운로드: provider_attachment_id 없음(V91 이전 동기화 행) (attachmentId={})", attachmentId);
      throw new EmailAttachmentNotFoundException(attachmentId);
    }
    try {
      String accessToken = graphTokenService.getAccessToken(userId, ctx.accountId());
      String url =
          "/me/messages/" + ctx.providerMessageId() + "/attachments/" + ctx.providerAttachmentId();
      GraphAttachment attachment = graphApiClient.get(accessToken, url, GraphAttachment.class);

      if (attachment == null || attachment.contentBytes() == null) {
        log.warn("Graph 첨부 다운로드: contentBytes 없음 (attachmentId={})", attachmentId);
        throw new EmailAttachmentNotFoundException(attachmentId);
      }
      return Base64.getDecoder().decode(attachment.contentBytes());
    } catch (EmailAttachmentNotFoundException | MailCredentialUnreadableException e) {
      // 토큰 복호화 실패도 500 으로 감싸지 않고 그대로 올려 502 + 「계정을 다시 연결」 안내가 되게 한다(WP-1907)
      throw e;
    } catch (Exception e) {
      log.warn("Graph 첨부 다운로드 실패 (attachmentId={}): {}", attachmentId, e.toString());
      throw new RuntimeException("Graph 첨부 파일 다운로드에 실패했습니다", e);
    }
  }

  /** IMAP 에서 첨부 바이트를 가져온다(접속 정보는 {@link #providerLogin} 이 미리 읽었다). */
  private byte[] imapBytes(ImapLogin login, AttachmentDownloadContext ctx, long attachmentId) {
    Store store = null;
    Folder folder = null;
    try {
      store = imapConnector.connect(login.account(), login.password());
      folder = store.getFolder(ctx.folderName());
      folder.open(Folder.READ_ONLY);
      Message msg = ((UIDFolder) folder).getMessageByUID(ctx.imapUid());
      if (msg == null) {
        log.warn("첨부 다운로드: IMAP 메시지 없음 (attachmentId={}, uid={})", attachmentId, ctx.imapUid());
        throw new EmailAttachmentNotFoundException(attachmentId);
      }

      byte[] content = parser.extractAttachmentBytes(msg, ctx.ordinal());
      if (content == null) {
        log.warn("첨부 다운로드: ordinal 불일치 (attachmentId={}, ordinal={})", attachmentId, ctx.ordinal());
        throw new EmailAttachmentNotFoundException(attachmentId);
      }
      return content;
    } catch (EmailAttachmentNotFoundException e) {
      throw e;
    } catch (Exception e) {
      log.warn("첨부 다운로드 실패 (attachmentId={}): {}", attachmentId, e.toString());
      throw new RuntimeException("첨부 파일 다운로드에 실패했습니다", e);
    } finally {
      closeQuietly(folder, store);
    }
  }

  /**
   * SHA-256 hex 다이제스트. 첨부 바이트의 content_hash 계산에 사용한다. MessageDigest 는 스레드-안전하지 않으므로 매번 new 인스턴스를
   * 생성한다(성능 트레이드오프 vs 동시성).
   */
  static String sha256Hex(byte[] data) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      byte[] digest = md.digest(data);
      StringBuilder sb = new StringBuilder(digest.length * 2);
      for (byte b : digest) {
        sb.append(String.format("%02x", b));
      }
      return sb.toString();
    } catch (Exception e) {
      throw new RuntimeException("SHA-256 계산 실패", e);
    }
  }

  /**
   * Graph 단일 첨부 항목. GET /me/messages/{id}/attachments/{aid} 응답 역직렬화용. contentBytes 는 base64 인코딩된
   * 바이너리.
   */
  @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)
  public record GraphAttachment(String name, String contentType, String contentBytes) {}

  private void closeQuietly(Folder folder, Store store) {
    try {
      if (folder != null && folder.isOpen()) {
        folder.close(false);
      }
    } catch (Exception ignored) {
      // 리소스 정리 — 결과에 영향 없음
    }
    try {
      if (store != null) {
        store.close();
      }
    } catch (Exception ignored) {
      // 리소스 정리 — 결과에 영향 없음
    }
  }
}
