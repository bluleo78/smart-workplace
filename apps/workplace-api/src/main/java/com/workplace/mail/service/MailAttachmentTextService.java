package com.workplace.mail.service;

import com.workplace.fileai.ExtractableTypes;
import com.workplace.fileai.ExtractionProfile;
import com.workplace.fileai.dto.ExtractedTextSlice;
import com.workplace.fileai.dto.ExtractionInfo;
import com.workplace.fileai.exception.InvalidTextRangeException;
import com.workplace.fileai.inbound.FileExtractionRequestedEvent;
import com.workplace.fileai.security.FileSecurityCheckService;
import com.workplace.fileai.security.dto.SecurityCheckView;
import com.workplace.fileai.service.ExtractedTextService;
import com.workplace.global.util.AfterCommit;
import com.workplace.mail.exception.EmailAttachmentNotFoundException;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.ContentAttachmentRepository.ExtractTarget;
import com.workplace.mail.service.MailAttachmentResolver.Resolved;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 첨부 추출 텍스트 구간 읽기(WP-358).
 *
 * <p>메일 첨부는 IMAP/Graph 에서 필요할 때 가져오며 코어 file 행이 없다. 그래서 첫 /text 요청 때 바이트를 가져와(첨부 캐시 hit 이면 provider
 * 왕복 없음) 평문 코어 file 사본으로 만들고 {@link FileExtractionRequestedEvent} 를 발행한다 — 이후는 이슈·챗 첨부와 같은 비동기 워커
 * 추출이라 첫 응답은 PENDING, 추출이 끝나면 READY. 사본 file id 는 content_attachment(같은 메일을 받은 사용자들이 공유하는 manifest)
 * 에 기록해 두 번째 요청부터는 fetch 없이 {@link ExtractedTextService#read} 만 한다.
 *
 * <p>응답 {@code fileId} 는 내부 사본 id 대신 호출자가 쓴 메일 attachmentId 를 돌려준다 — 사본은 만료로 다시 만들어질 수 있는 내부 식별자다.
 *
 * <p>트랜잭션 구간(WP-2213): readText 는 메서드 전체를 한 트랜잭션으로 감싸지 않고 ① 짧은 트랜잭션(소유 확인·빠른 경로·사전 거르기) → ② 트랜잭션 밖
 * 원본 받기(provider 왕복 동안 DB 연결·행 잠금을 쥐지 않고, WP-2210 의 죽은 캐시 행 삭제가 롤백되지 않게) → ③ 짧은 트랜잭션(잠금·링크 다시 보기·사본
 * 저장·링크·추출 요청 이벤트·읽기)으로 나눈다. 동시 첫 요청은 둘 다 원본을 받을 수 있다(잠금은 ③ 에서만 — 사본은 다시 보기로 하나, WP-2213 트레이드오프).
 * {@link FileExtractionRequestedEvent} 는 리스너가 활성 트랜잭션을 요구해 반드시 ③ 안에서 발행한다. {@code
 * MailAttachmentViewService} 의 TransactionTemplate 구간과 같은 모양이다.
 */
@Service
public class MailAttachmentTextService {

  private final MailAttachmentResolver resolver;
  private final ContentAttachmentRepository contentAttachmentRepo;
  private final MailAttachmentService attachmentService;
  private final MailExtractCopyStore copyStore;
  private final ApplicationEventPublisher eventPublisher;
  private final ExtractedTextService extractedText;
  private final FileSecurityCheckService securityChecks;

  /** 짧은 읽기·쓰기 트랜잭션 구간(WP-2213) — 원본 받기를 사이에 두고 ①·③ 을 따로 커밋한다. */
  private final TransactionTemplate tx;

  /**
   * 협력 빈과 트랜잭션 관리자를 받는다. {@code @Transactional} 대신 구간마다 쓸 {@link TransactionTemplate} 을 여기서
   * 만든다(WP-2213 — 원본 받기를 트랜잭션 밖에 두려고 메서드 전체를 한 트랜잭션으로 묶지 않는다).
   */
  public MailAttachmentTextService(
      MailAttachmentResolver resolver,
      ContentAttachmentRepository contentAttachmentRepo,
      MailAttachmentService attachmentService,
      MailExtractCopyStore copyStore,
      ApplicationEventPublisher eventPublisher,
      ExtractedTextService extractedText,
      FileSecurityCheckService securityChecks,
      PlatformTransactionManager txManager) {
    this.resolver = resolver;
    this.contentAttachmentRepo = contentAttachmentRepo;
    this.attachmentService = attachmentService;
    this.copyStore = copyStore;
    this.eventPublisher = eventPublisher;
    this.extractedText = extractedText;
    this.securityChecks = securityChecks;
    this.tx = new TransactionTemplate(txManager);
  }

  /** 점검 행이 없을 때의 응답(status null) — 사본이 아직 없거나 키를 둘 manifest 가 없는 첨부. */
  private static final SecurityCheckView EMPTY_CHECK =
      new SecurityCheckView(null, null, null, List.of(), null, null);

  /** AI 가 없는 워크스페이스의 요청 응답 — 행을 만들지 않는다. */
  private static final SecurityCheckView NO_AI_CHECK =
      new SecurityCheckView(null, null, null, List.of(), null, SecurityCheckView.REASON_NO_AI);

  /** 원본이 사본 상한(25MiB)을 넘어 점검할 수 없을 때의 응답 — 점검 상한(20MB) 초과와 같은 FAILED·TOO_LARGE 로 보인다. */
  private static final SecurityCheckView TOO_LARGE_CHECK =
      new SecurityCheckView(
          "FAILED", null, null, List.of(), null, SecurityCheckView.REASON_TOO_LARGE);

  /** 추출 대상 상한(바이트) — 이슈·메시징 첨부 업로드 상한과 같은 25MiB. 넘으면 사본을 만들지 않고 SKIPPED(TOO_LARGE). */
  @Value("${workplace.storage.attachment.max-file-size-bytes:26214400}")
  private long maxFileSize;

  /**
   * 첨부 추출 텍스트 구간 읽기. 권한은 /content 다운로드와 같다 — 본인 소유(활성 계정)의 첨부가 아니면 404(존재 은닉).
   *
   * <p>트랜잭션 구간(WP-2213): ① 짧은 트랜잭션 — 소유 확인·NONE·빠른 경로 읽기·추출 불가/사전 과대 SKIPPED. 최종 응답이 못 나오면 ② 트랜잭션
   * 밖에서 원본을 받고(첨부 캐시 miss 면 /content 와 똑같이 provider fetch 를 동기로 기다린다 — 연결·잠금 없음, 실패해도 죽은 캐시 행 삭제는
   * 커밋), ③ 짧은 트랜잭션에서 사본 file·추출 행을 만들고(첫 요청) 읽는다. 추출 자체는 비동기다.
   *
   * @throws InvalidTextRangeException offset &lt; 0 또는 limit &lt; 1
   */
  public ExtractedTextSlice readText(long userId, long attachmentId, int offset, int limit) {
    // ① 짧은 트랜잭션: 최종 응답(done)이 나오면 그대로, 아니면 원본을 받아야 하는 Resolved 를 돌려받는다.
    Plan<ExtractedTextSlice> plan = tx.execute(status -> plan(userId, attachmentId, offset, limit));
    if (plan.done() != null) return plan.done();
    Resolved r = plan.resolved();
    String mime = r.mime();

    // ② 트랜잭션 밖: 원본 받기 — /content 와 같은 오버로드(소유 검증은 자기 짧은 트랜잭션). 받은 원본이 상한을 넘는지는 ③ 의 ensureCopyWith 가
    // 판정한다(사본 없이 SKIPPED).
    byte[] content = attachmentService.download(userId, attachmentId).content();

    // ③ 짧은 트랜잭션: 사본 확보(잠금·다시 보기·저장·링크·이벤트)와 읽기. 받는 사이 다른 요청이 만든 사본이 있으면 그걸 쓴다.
    return tx.execute(
        status -> {
          Long fileId = ensureCopyWith(userId, r, content);
          if (fileId == null) {
            return skipped(attachmentId, offset, "oversize", mime);
          }
          return read(attachmentId, fileId, offset, limit);
        });
  }

  /**
   * ① 구간 결과(readText·requestSecurityCheck 공용) — {@code done} 이 있으면 최종 응답, 없으면 원본을 받을 {@code
   * resolved}.
   */
  private record Plan<T>(T done, Resolved resolved) {}

  /** readText ① 구간(트랜잭션 안): 원본을 받지 않고 끝낼 수 있으면 최종 응답을, 아니면 받을 대상을 돌려준다. */
  private Plan<ExtractedTextSlice> plan(long userId, long attachmentId, int offset, int limit) {
    // 소유 확인(아니면 404)·판정용 mime·manifest 사본 링크 — /view 와 같은 해석(MailAttachmentResolver).
    Resolved r = resolver.resolve(userId, attachmentId);
    // 사본 생성·fetch 전에 구간을 먼저 검증한다 — 잘못된 요청이 provider 왕복을 일으키지 않게.
    if (offset < 0) throw new InvalidTextRangeException("offset 은 0 이상이어야 합니다.");
    if (limit < 1) throw new InvalidTextRangeException("limit 은 1 이상이어야 합니다.");

    // manifest 없는 레거시 행(V100 이전 동기화)이나 manifest 행이 없으면 사본 링크를 둘 곳이 없다 — 추출 없음(NONE).
    ExtractTarget target = r.target();
    if (target == null) return new Plan<>(status(attachmentId, offset, ExtractionInfo.NONE), null);

    // 1) 유효한 사본이 있으면 바로 읽는다(빠른 경로 — 잠금·fetch 없음). 만료는 연장하지 않는다(생성 기준 고정 수명).
    if (target.extractFileId() != null && copyStore.isLive(target.extractFileId())) {
      return new Plan<>(read(attachmentId, target.extractFileId(), offset, limit), null);
    }

    // 2) 추출 불가 형식·과대 파일은 바이트를 가져오지 않고 바로 SKIPPED — 사유 문구는 공용 ExtractionReasons 를 그대로 쓴다.
    String mime = r.mime();
    if (!ExtractableTypes.supports(mime)) {
      return new Plan<>(
          skipped(attachmentId, offset, ExtractableTypes.skipReason(mime), mime), null);
    }
    // 사전 크기 차단(IMAP 은 base64 여유, Graph 는 정확) — 정확한 판정은 fetch 후.
    if (r.exceedsBeforeFetch(maxFileSize)) {
      return new Plan<>(skipped(attachmentId, offset, "oversize", mime), null);
    }
    return new Plan<>(null, r);
  }

  /**
   * HTML 보안 점검 조회(WP-1262). 권한은 /content 와 같다(본인 소유 아니면 404). 점검 결과는 메일 사본 file id 에 달리므로 사본이 아직
   * 없으면 행 없음(status null)으로 돌려준다 — 조회는 원본을 받지 않는다.
   */
  @Transactional(readOnly = true)
  public SecurityCheckView securityCheck(long userId, long attachmentId) {
    Resolved r = resolver.resolve(userId, attachmentId);
    Long copyId = r.target() == null ? null : r.target().extractFileId();
    return copyId == null ? EMPTY_CHECK : securityChecks.view(copyId);
  }

  /**
   * HTML 보안 점검 요청(WP-1262). 사본 file 을 확보해(/text 와 공유 — 없으면 원본을 받아 만든다) 그 id 로 점검 행을 만들고, 사본 바이너리는
   * 추출 직후 지워지므로 원본 바이트로 바로 점검한다. manifest 없는 레거시 첨부는 키를 둘 곳이 없어 행 없음, 원본이 사본 상한을 넘으면 TOO_LARGE.
   *
   * <p>AI 가 없는 워크스페이스는 원본 받기·사본 만들기 전에 NO_AI 로 끝낸다(그래서 NO_AI 가 TOO_LARGE 보다 먼저) — 어차피 점검할 수 없는데
   * provider 왕복·사본 file 을 만들 까닭이 없다. 이미 있는 사본의 결과는 조회와 같이 보인다.
   *
   * <p>트랜잭션 구간(WP-2213): 메서드 전체를 한 트랜잭션으로 감싸지 않는다. ① 짧은 트랜잭션(소유 확인·AI 없음·사전 과대·이미 끝난 점검) → ② 트랜잭션 밖
   * 원본 받기(provider 왕복 동안 연결·행 잠금을 쥐지 않는다) → ③ 짧은 트랜잭션에서 사본 확보({@link #ensureCopyWith} — ① 에서 살아 있던
   * 사본도 잠금 뒤 다시 본다) → ④ 트랜잭션 밖에서 {@code requestWithBytes}(자기 @Transactional 로 점검 행을 만든다).
   */
  public SecurityCheckView requestSecurityCheck(long userId, long attachmentId) {
    // ① 짧은 트랜잭션: 최종 응답(done)이 나오면 그대로, 아니면 원본을 받아야 하는 Resolved 를 돌려받는다.
    Plan<SecurityCheckView> plan = tx.execute(status -> checkPlan(userId, attachmentId));
    if (plan.done() != null) return plan.done();
    Resolved r = plan.resolved();

    // ② 트랜잭션 밖: 원본 받기 — /content 와 같은 오버로드(캐시 hit 이면 provider 왕복 없음).
    byte[] bytes = attachmentService.download(userId, attachmentId).content();

    // ③ 짧은 트랜잭션에서 사본을 확보한다 — ① 에서 살아 있던 사본도 다시 본다(받는 사이 만료·purge 로 사라졌으면 새로 만든다 — 사라진 file id 로
    // 점검 행을 만들지 않게). 잠금 뒤 다시 보기라 받는 사이 다른 요청이 만든 사본이 있으면 그걸 쓴다. 원본이 상한을 넘으면 TOO_LARGE.
    Long fileId = tx.execute(status -> ensureCopyWith(userId, r, bytes));
    if (fileId == null) return TOO_LARGE_CHECK;

    // ④ 트랜잭션 밖: 점검 요청 — requestWithBytes 는 자기 트랜잭션을 연다.
    return securityChecks.requestWithBytes(fileId, filenameOf(r), bytes);
  }

  /** requestSecurityCheck ① 구간(트랜잭션 안): 원본 없이 끝낼 수 있으면 최종 응답을, 아니면 받을 대상을 돌려준다. */
  private Plan<SecurityCheckView> checkPlan(long userId, long attachmentId) {
    Resolved r = resolver.resolve(userId, attachmentId);
    if (!securityChecks.aiAvailable()) {
      Long copyId = r.target() == null ? null : r.target().extractFileId();
      return new Plan<>(copyId == null ? NO_AI_CHECK : securityChecks.view(copyId), null);
    }
    if (r.target() == null) return new Plan<>(EMPTY_CHECK, null);
    if (r.exceedsBeforeFetch(maxFileSize)) return new Plan<>(TOO_LARGE_CHECK, null);
    ExtractTarget target = r.target();
    if (target.extractFileId() != null && copyStore.isLive(target.extractFileId())) {
      // 이미 끝난 점검(DONE)은 요청해도 그대로라 원본을 받지 않고 바로 돌려준다. SKIPPED 는 요청하면 다시 점검하므로 원본이 필요하다.
      SecurityCheckView current = securityChecks.view(target.extractFileId());
      if ("DONE".equals(current.status())) return new Plan<>(current, null);
    }
    return new Plan<>(null, r);
  }

  /**
   * 메일 첨부의 평문 사본 file 을 확보한다 — /text 와 보안 점검이 같은 사본(content_attachment.extract_file_id)을 쓴다. 이미 받은
   * 원본 {@code content} 로 사본을 만들고 추출을 요청한다. <b>트랜잭션 안(readText·requestSecurityCheck ③)에서 불러야
   * 한다</b>(WP-2213) — 잠금·추출 요청 이벤트(리스너가 활성 트랜잭션을 요구)·커밋 뒤 삭제가 그 트랜잭션에 묶인다. {@code r.target()} 은
   * null 이 아니어야 한다.
   *
   * <p>원본을 받는 동안 트랜잭션이 없었으므로 잠금 뒤 링크를 다시 본다 — 다른 요청이 그 사이 만든 사본이 살아 있으면 새로 만들지 않고 그걸 쓴다. 추출 불가
   * 형식(예: octet-stream 인 .html)도 사본을 만든다 — 추출 행은 SKIPPED 로 남고(사본이 살아 있는 동안 /text 는 빠른 경로로 그 SKIPPED
   * 추출 행을 읽는다), 평문 바이너리는 쓸 곳이 없으니 커밋 뒤 바로 지운다(추출 확정 이벤트가 없어 Releaser 가 지우지 않는다).
   *
   * @return 사본 file id — 받은 원본이 상한을 넘어 사본을 만들지 않았으면 null
   * @throws EmailAttachmentNotFoundException 받는 사이 원본 content(content_attachment 행)가 지워졌을 때
   */
  private Long ensureCopyWith(long userId, Resolved r, byte[] content) {
    long caId = r.ctx().contentAttachmentId();
    // 같은 첨부의 동시 첫 요청을 직렬화하고, 잠금 뒤 링크를 다시 본다(받는 사이 다른 요청이 방금 만들었을 수 있다).
    contentAttachmentRepo.lockForExtract(caId);
    // 행이 없으면(받는 사이 purge·content GC) 사본 없이 404 — 키 공유 잠금으로 읽어 저장·링크가 끝날 때까지 삭제를 막는다(WP-2213 리뷰 후속).
    Long linked =
        contentAttachmentRepo
            .findExtractTargetForKeyShare(caId)
            .orElseThrow(() -> new EmailAttachmentNotFoundException(r.ctx().attachmentId()))
            .extractFileId();
    if (linked != null && copyStore.isLive(linked)) {
      return linked;
    }
    if (content.length > maxFileSize) {
      return null;
    }
    String mime = r.mime();
    long fileId = copyStore.store(content, filenameOf(r), mime, userId);
    contentAttachmentRepo.linkExtractFile(caId, fileId);
    // 같은 트랜잭션에서 추출 행(PENDING/SKIPPED)이 생기고, 커밋 후 워커로 디스패치된다(실패해도 FileExtractionScheduler 백스톱이 재시도).
    eventPublisher.publishEvent(
        FileExtractionRequestedEvent.of(fileId, mime, ExtractionProfile.TEXT_ONLY));
    if (!ExtractableTypes.supports(mime)) {
      copyStore
          .copyStoragePath(fileId)
          .ifPresent(p -> AfterCommit.run(() -> copyStore.deleteBinary(p)));
    }
    return fileId;
  }

  /** 사본·점검에 쓰는 첨부 이름 — 화면·저장과 같은 규칙(WP-3474). */
  private static String filenameOf(Resolved r) {
    return MailAttachmentResolver.displayNameOf(r.ctx());
  }

  /** 공용 구간 읽기 후 응답 fileId 를 메일 attachmentId 로 바꾼다(내부 사본 id 비노출). */
  private ExtractedTextSlice read(long attachmentId, long fileId, int offset, int limit) {
    ExtractedTextSlice s = extractedText.read(fileId, offset, limit);
    return new ExtractedTextSlice(
        attachmentId,
        s.status(),
        s.offset(),
        s.totalChars(),
        s.truncated(),
        s.nextOffset(),
        s.text(),
        s.reasonCode(),
        s.reason(),
        s.pageCount());
  }

  /** 사본 없이 SKIPPED 응답을 만든다 — 원시 사유(image:/unsupported-mime:/oversize)를 공용 분류기로 코드·문구로 바꾼다. */
  private static ExtractedTextSlice skipped(
      long attachmentId, int offset, String rawReason, String mime) {
    return status(
        attachmentId,
        offset,
        ExtractionInfo.of("SKIPPED", rawReason, mime, null, null, false, null));
  }

  /**
   * READY 가 아닌 상태 응답 — ExtractedTextService.read 의 비-READY 형태와 같다(text·totalChars·nextOffset 은
   * null).
   */
  private static ExtractedTextSlice status(long attachmentId, int offset, ExtractionInfo info) {
    return new ExtractedTextSlice(
        attachmentId,
        info.status(),
        offset,
        null,
        null,
        null,
        null,
        info.reasonCode(),
        info.reason(),
        info.pageCount());
  }
}
