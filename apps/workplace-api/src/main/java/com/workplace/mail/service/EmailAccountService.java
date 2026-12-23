package com.workplace.mail.service;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.util.AfterCommit;
import com.workplace.mail.dto.ConnectionTestResult;
import com.workplace.mail.dto.EmailAccountListItem;
import com.workplace.mail.dto.EmailAccountRequest;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailNotifyModes;
import com.workplace.mail.exception.DuplicateEmailAccountException;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.MailConnectionException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.exception.MailValidationException;
import com.workplace.mail.outbound.MailChangeNotifier;
import com.workplace.mail.outbound.MailDomainEvents.MailAccountConnectedEvent;
import com.workplace.mail.outbound.MailDomainEvents.MailAccountDisconnectedEvent;
import com.workplace.mail.repository.EmailAccountRepository;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 메일 계정 CRUD 오케스트레이션. 모든 작업은 callerId(=본인) 스코프. 생성/수정은 저장 전 IMAP/SMTP 연결을 실제로 검증하고 통과해야만 영속화한다.
 * 비밀번호 평문은 이 계층에서만 잠깐 다뤄 EncryptionService 로 암호화한 뒤 저장한다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class EmailAccountService {

  private final EmailAccountRepository repo;
  private final EncryptionService encryption;
  private final MailAccountCredentials credentials;
  private final MailConnectionTester tester;

  /** AI 분류 off→on 전환 시 최근 안읽음 classify 를 비동기로 수행하는 서비스. */
  private final MailClassifyBackfillService classifyBackfillService;

  /** 계정 연결 직후 즉시 동기화(#514)를 트리거하기 위한 도메인 이벤트 발행기. */
  private final ApplicationEventPublisher events;

  /** WP-64: 계정 변경 resource.changed 발행기. */
  private final MailChangeNotifier notifier;

  /** WP-1674: 계정 목록에 싣는 AI 분류 활성 판정용 비서 조회. */
  private final AssistantResolver assistantResolver;

  /**
   * 본인 계정 목록 + 계정별 AI 분류 활성 여부(WP-1674). 판정은 안 읽은 수와 같은 {@link MailClassifierProbe} — 한 요청 안에서 비서
   * 조회는 공통 1회·개인 1회로 끝난다.
   */
  @Transactional(readOnly = true)
  public List<EmailAccountListItem> list(long userId) {
    MailClassifierProbe probe = new MailClassifierProbe(assistantResolver, userId);
    return repo.listByUser(userId).stream()
        .map(a -> new EmailAccountListItem(a, probe.active(a.aiEnabled())))
        .toList();
  }

  /** 저장 없이 연결만 테스트(등록 폼의 [연결 테스트] 버튼). 비밀번호는 요청 본문 값을 그대로 사용한다. */
  @Transactional(readOnly = true)
  public ConnectionTestResult test(EmailAccountRequest req) {
    return runTest(req, req.password());
  }

  /**
   * 기존 계정의 [연결 테스트] — 수정 폼은 보안상 비밀번호를 미리 채우지 않으므로, 비밀번호가 비어 있으면 저장된 암호문을 복호화해 사용한다(update() 와 동일
   * 폴백). 본인 소유가 아니거나 없는 계정이면 404. 이를 통해 동기화는 되는데 테스트만 인증 실패하던 비대칭(#448)을 제거한다.
   */
  @Transactional(readOnly = true)
  public ConnectionTestResult test(long userId, long id, EmailAccountRequest req) {
    String storedEnc =
        repo.findEncryptedPassword(userId, id)
            .orElseThrow(() -> new EmailAccountNotFoundException(id));
    String effectivePassword =
        isBlank(req.password()) ? decryptStored(id, storedEnc) : req.password();
    return runTest(req, effectivePassword);
  }

  /**
   * 요청 비밀번호가 비어 저장값으로 폴백할 때의 복호화(WP-1892). 복호화 실패는 메일 서버 접속 실패(502)가 아니라 사용자가 비밀번호를 다시 입력해야 하는 입력
   * 문제이므로 400({@link MailValidationException}, 한국어 안내 그대로 노출)로 바꾼다.
   */
  private String decryptStored(long id, String storedEnc) {
    try {
      return credentials.decrypt(id, storedEnc);
    } catch (MailSyncException e) {
      throw new MailValidationException(MailServerErrors.CREDENTIAL_UNREADABLE);
    }
  }

  /** 계정 등록 — 비밀번호 필수, 중복 금지, 연결 테스트 통과 필수. */
  @Transactional
  public EmailAccountResponse create(long userId, EmailAccountRequest req) {
    if (isBlank(req.password())) {
      throw new MailValidationException("비밀번호를 입력하세요");
    }
    if (repo.existsByUserAndAddress(userId, req.emailAddress())) {
      throw new DuplicateEmailAccountException(req.emailAddress());
    }
    ConnectionTestResult result = runTest(req, req.password());
    if (!result.success()) {
      throw new MailConnectionException(result);
    }
    long id;
    try {
      id = repo.insert(userId, req, encryption.encrypt(req.password()));
    } catch (DuplicateKeyException e) {
      // 위 검사 뒤 대소문자만 다른 같은 주소가 동시에 등록됨 — DB 인덱스(lower, WP-1179)가 막은 것을 검사와 같은 409 로 돌려준다.
      throw asDuplicateAddress(e, req.emailAddress());
    }
    // 첫 동기화를 3분 주기 스케줄러까지 기다리지 않도록 즉시 동기화를 트리거(AFTER_COMMIT 에서 소비 — 커밋 후 신규 행이 보여야 sync 가능).
    events.publishEvent(new MailAccountConnectedEvent(userId, id));
    notifier.accountChanged(ResourceChangedEvent.OP_CREATED, userId, id, userId);
    return repo.findByIdAndUser(userId, id).orElseThrow();
  }

  /**
   * 주소 유일성 인덱스(uq_email_account_user_addr_ci — 옛 _addr 는 V244 가 지움) 위반만 「이미 등록된 주소」로 바꾼다 — 다른 유일성
   * 위반은 원래 예외 그대로 둬 원인을 가리지 않는다.
   */
  private static RuntimeException asDuplicateAddress(DuplicateKeyException e, String emailAddress) {
    String msg = e.getMostSpecificCause().getMessage();
    return msg != null && msg.contains("uq_email_account_user_addr")
        ? new DuplicateEmailAccountException(emailAddress)
        : e;
  }

  /** 계정 수정 — 비밀번호 빈 값이면 기존 유지. 연결 테스트 통과 필수. 본인 소유 아니면 404. */
  @Transactional
  public EmailAccountResponse update(long userId, long id, EmailAccountRequest req) {
    // 수정 전 현재 상태를 읽어 aiEnabled off→on 전환 감지에 사용한다.
    EmailAccountResponse before =
        repo.findByIdAndUser(userId, id).orElseThrow(() -> new EmailAccountNotFoundException(id));
    String storedEnc =
        repo.findEncryptedPassword(userId, id)
            .orElseThrow(() -> new EmailAccountNotFoundException(id));
    if (repo.existsByUserAndAddressExcludingId(userId, req.emailAddress(), id)) {
      throw new DuplicateEmailAccountException(req.emailAddress());
    }
    String effectivePassword =
        isBlank(req.password()) ? decryptStored(id, storedEnc) : req.password();

    ConnectionTestResult result = runTest(req, effectivePassword);
    if (!result.success()) {
      throw new MailConnectionException(result);
    }
    try {
      repo.update(userId, id, req, encryption.encrypt(effectivePassword));
    } catch (DuplicateKeyException e) {
      // 위 검사 뒤 다른 계정이 같은 주소(대소문자 무시)로 동시에 등록·수정됨 — 검사와 같은 409(WP-1179).
      throw asDuplicateAddress(e, req.emailAddress());
    }

    // AI 분류 off→on 전환 시에만 최근 안읽음 classify 백필(비동기). 가드가 곧 중복 방지.
    // 요청에 값이 없으면(null) 설정을 바꾸지 않았으므로 백필도 없다(WP-3372).
    if (!before.aiEnabled() && Boolean.TRUE.equals(req.aiEnabled())) {
      classifyQuietly(userId, id);
    }
    notifier.accountChanged(ResourceChangedEvent.OP_UPDATED, userId, id, userId);
    return repo.findByIdAndUser(userId, id).orElseThrow();
  }

  /**
   * 최근 안읽음 classify 백필을 커밋 뒤에 띄우되 분석 실행기가 가득 차 거절돼도 계정 저장 흐름을 깨지 않는다(WP-1812). 커밋 전에 제출하면 놀고 있는
   * 실행기가 바로 돌아 옛 ai_enabled=false 를 읽고 아무것도 안 할 수 있어 {@link AfterCommit} 으로 미룬다(트랜잭션 밖이면 즉시 실행).
   * 거절은 경고만 남기고 다음 동기화 주기가 다시 집는다.
   */
  private void classifyQuietly(long userId, long accountId) {
    AfterCommit.run(
        () -> {
          try {
            classifyBackfillService.classifyRecentUnread(userId, accountId);
          } catch (TaskRejectedException e) {
            log.warn("메일 분류 백필 실행기가 가득 차 건너뜀 account={}", accountId);
          }
        });
  }

  /**
   * 사용자의 모든 활성 메일 계정에 개인 비서 사용 여부를 일괄 설정한다(전역 토글).
   *
   * <p>off→on 전환 시 각 계정에 대해 최근 안읽음 classify 백필을 비동기로 트리거한다.
   *
   * @param userId 계정 소유자
   * @param aiEnabled 설정할 값
   */
  @Transactional
  public void setAiEnabledForAll(long userId, boolean aiEnabled) {
    // 전환 전 상태를 읽어 off→on 전환 계정만 백필한다.
    List<EmailAccountResponse> before = repo.listByUser(userId);
    repo.updateAiEnabledForAll(userId, aiEnabled);

    if (aiEnabled) {
      // off→on 전환된 계정만 백필 트리거 — 이미 켜져 있던 계정은 건너뜀.
      before.stream()
          .filter(acc -> !acc.aiEnabled())
          .forEach(acc -> classifyQuietly(userId, acc.id()));
    }
    // 전 계정 일괄 설정이라 특정 계정 id 가 없다 — accountId 0.
    notifier.accountChanged(ResourceChangedEvent.OP_UPDATED, userId, 0L, userId);
  }

  /** 계정 비활성화(soft delete). 본인 소유 아니면 404. */
  @Transactional
  public void delete(long userId, long id) {
    if (repo.softDelete(userId, id) == 0) {
      throw new EmailAccountNotFoundException(id);
    }
    // 비활성화는 즉시 화면에서 숨겨지고, 실제 물리 purge 는 5분 주기 스케줄러를 기다리지 않도록 즉시 트리거(AFTER_COMMIT 에서
    // 소비 — soft-delete 커밋 후 동작). 즉시 purge 실패 시 스케줄러가 백스톱으로 다음 사이클에 재시도한다.
    events.publishEvent(new MailAccountDisconnectedEvent(userId, id));
    notifier.accountChanged(ResourceChangedEvent.OP_DELETED, userId, id, userId);
  }

  /** 새 메일 알림 범위(ALL|WORK|OFF)를 저장한다. 본인 활성 계정이 아니면 404(EmailAccountNotFoundException). */
  @Transactional
  public void setNotifyMode(long userId, long id, String notifyMode) {
    // 컨트롤러 @Pattern 에만 기대지 않고 서비스에서도 거른다 — 다른 호출 경로가 잘못된 값을 저장하지 못하게 한다.
    // IllegalArgumentException 은 GlobalExceptionHandler 가 400 으로 매핑한다.
    if (!MailNotifyModes.isValid(notifyMode)) {
      throw new IllegalArgumentException("알림 범위는 ALL, WORK, OFF 중 하나여야 합니다: " + notifyMode);
    }
    if (repo.updateNotifyMode(userId, id, notifyMode) == 0) {
      throw new EmailAccountNotFoundException(id);
    }
    // 다른 탭·기기의 계정 목록(['mail-accounts'])이 새 알림 범위를 곧바로 따라오도록 실시간 변경 이벤트를 낸다.
    // WP-1789: 알림 범위 변경임을 change 표시로 실어, 웹이 이 변경에는 메일 목록 등을 다시 불러오지 않게 한다.
    notifier.accountNotifyModeChanged(userId, id, userId);
  }

  /** 공용: 주어진 비밀번호로 IMAP/SMTP 연결 검증. */
  private ConnectionTestResult runTest(EmailAccountRequest req, String password) {
    return tester.test(
        req.imapHost(),
        req.imapPort(),
        req.imapSecurity(),
        req.imapUsername(),
        req.smtpHost(),
        req.smtpPort(),
        req.smtpSecurity(),
        req.smtpUsername(),
        password);
  }

  private boolean isBlank(String s) {
    return s == null || s.isBlank();
  }
}
