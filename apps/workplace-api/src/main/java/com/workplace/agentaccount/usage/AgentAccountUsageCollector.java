package com.workplace.agentaccount.usage;

import static com.workplace.agentaccount.service.AgentAccountService.STATUS_ACTIVE;
import static com.workplace.agentaccount.service.AgentAccountService.STATUS_NEEDS_CHECK;
import static com.workplace.agentaccount.service.AgentAccountService.STATUS_RELOGIN_REQUIRED;

import com.workplace.agentaccount.dto.AgentAccountRow;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.auth.outbound.AiLimitWaitNoticeEvent;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * AI 계정 사용량 수집 서비스(WP-1449). 테넌트의 조회 대상 계정(폐기 안 된 Claude·ChatGPT 계정)마다 임대를 잡고, 원문을 복호화해 provider 별
 * 조회기로 사용률을 읽어 저장한다.
 *
 * <ul>
 *   <li><b>트랜잭션 밖 네트워크</b> — 조회기 호출(외부 HTTPS)은 어떤 트랜잭션에도 싸이지 않는다. 계정 읽기·결과 저장만 짧은 트랜잭션(GUC 주입)으로
 *       연다. 감싸면 커넥션이 외부 왕복 내내 idle-in-transaction 으로 묶인다.
 *   <li><b>한 번에 한 쪽만</b> — 여러 대·여러 회차가 같은 계정을 잡아도 {@link AgentAccountUsageRepository#tryClaim} 이
 *       한쪽만 통과시킨다.
 *   <li><b>폐기·원문 교체 경합</b> — 결과를 저장할 때 계정 행을 잠가 다시 읽는다. 그 사이 폐기됐거나 원문이 바뀌었으면(secret_version) 결과를
 *       버리고 임대만 푼다 — 폐기 계정에 스냅샷이 새로 생기거나, 옛 원문의 401 로 새 원문 계정이 「다시 로그인 필요」가 되지 않게.
 *   <li><b>계정 상태 전이</b> — 「확인 필요(NEEDS_CHECK)」·「다시 로그인 필요(RELOGIN_REQUIRED)」 계정은 조회 성공이면
 *       「정상(ACTIVE)」, 「확인 필요」 계정이 401 계열(UNAUTHORIZED·TOKEN_EXPIRED)이면 「다시 로그인
 *       필요(RELOGIN_REQUIRED)」. 「정상」 계정의 401 은 상태를 바꾸지 않고 실패 이유만 남긴다(일시적 거절일 수 있다).
 *   <li><b>평문 금지</b> — 복호화한 원문은 지역 변수로만 조회기에 넘기고 저장·로그하지 않는다. 실패 이유는 조회기 예외의 코드·짧은 문구만.
 * </ul>
 */
@Slf4j
@Service
public class AgentAccountUsageCollector {

  /** 「확인 필요」 계정을 「다시 로그인 필요」로 넘기는 401 계열 실패 코드. */
  private static final Set<String> UNAUTHORIZED_CODES = Set.of("UNAUTHORIZED", "TOKEN_EXPIRED");

  private final AgentAccountRepository accounts;
  private final AgentAccountUsageRepository usage;
  private final EncryptionService encryption;
  private final AgentAccountUsageProperties props;
  private final UserRepository userRepository;
  private final ApplicationEventPublisher publisher;

  /** provider → 조회기. */
  private final Map<String, UsageProbe> probes;

  /** 계정 읽기·결과 저장용 짧은 트랜잭션 — 이미 트랜잭션 안이면 합류한다(테스트). 네트워크 호출은 이 밖에서. */
  private final TransactionTemplate tx;

  public AgentAccountUsageCollector(
      AgentAccountRepository accounts,
      AgentAccountUsageRepository usage,
      EncryptionService encryption,
      List<UsageProbe> probes,
      AgentAccountUsageProperties props,
      PlatformTransactionManager txManager,
      UserRepository userRepository,
      ApplicationEventPublisher publisher) {
    this.accounts = accounts;
    this.usage = usage;
    this.encryption = encryption;
    this.props = props;
    this.userRepository = userRepository;
    this.publisher = publisher;
    this.probes =
        probes.stream()
            .collect(Collectors.toUnmodifiableMap(UsageProbe::provider, Function.identity()));
    this.tx = new TransactionTemplate(txManager);
  }

  /** 조회 한 번의 결과 — 성공(reading) 또는 실패(코드·문구) 중 하나. 원문은 담지 않는다. */
  private record Outcome(UsageReading reading, String errorCode, String errorMessage) {
    static Outcome success(UsageReading reading) {
      return new Outcome(reading, null, null);
    }

    static Outcome failure(String code, String message) {
      return new Outcome(null, code, message);
    }

    boolean succeeded() {
      return reading != null;
    }
  }

  /**
   * 테넌트 하나의 조회 대상 계정을 모두 조회한다. 그 테넌트를 활성 테넌트로 세운 채(GUC 는 짧은 트랜잭션마다 주입) 돌고, 끝나면 이전 테넌트로 되돌린다. 한 계정의
   * 예외는 로그만 남기고(원문·예외 메시지 없이) 다음 계정으로 넘어간다.
   */
  public void collectTenant(long tenantId) {
    TenantContext.runAs(
        tenantId,
        () -> {
          List<AgentAccountRow> targets =
              tx.execute(
                  s ->
                      accounts.findAllActive().stream()
                          .filter(a -> isProbed(a.provider()))
                          .toList());
          for (AgentAccountRow a : targets) {
            try {
              collectAccount(tenantId, a);
            } catch (RuntimeException e) {
              // 예외 메시지에 URL·응답 조각이 섞일 수 있어 종류만 남긴다.
              log.warn(
                  "AI 계정 사용량 조회 실패 — 테넌트 {} 계정 {} 건너뜀: {}",
                  tenantId,
                  a.id(),
                  e.getClass().getSimpleName());
            }
          }
        });
  }

  /**
   * 계정 하나를 조회한다. 조회 대상이 아니거나(폐기·genia·opencode), 임대를 못 잡았거나(간격 안·다른 쪽이 조회 중), 조회 중 폐기·원문 교체로 결과를
   * 버렸으면 false. 조회 결과(성공·실패)를 저장했으면 true.
   *
   * <p>현재 테넌트(TenantContext)가 tenantId 로 서 있어야 한다 — {@link #collectTenant} 가 세운다.
   */
  public boolean collectAccount(long tenantId, long accountId) {
    Optional<AgentAccountRow> before = tx.execute(s -> accounts.findActive(accountId));
    if (before.isEmpty() || !isProbed(before.get().provider())) return false;
    return collectAccount(tenantId, before.get());
  }

  /**
   * 이미 읽은 계정 행으로 조회한다({@link #collectTenant} 가 목록에서 읽은 행을 그대로 넘겨 계정마다 다시 읽지 않는다). 조회 대상 여부는 호출자가
   * 걸렀다고 본다. 저장 때의 잠금 재조회(save)는 그대로라 조회 중 폐기·원문 교체 경합은 여전히 막는다.
   */
  boolean collectAccount(long tenantId, AgentAccountRow account) {
    long accountId = account.id();
    if (!usage.tryClaim(tenantId, accountId, props.interval(), props.lease())) return false;

    Outcome outcome;
    try {
      // 네트워크 호출 — 트랜잭션 밖.
      outcome = probe(account);
    } catch (RuntimeException e) {
      // 예상 못 한 오류 — 결과 없이 임대만 풀어 다음 회차가 임대 만료를 기다리지 않게 하고, 호출자(테넌트 순회)가 로그를 남긴다.
      usage.releaseLease(accountId);
      throw e;
    }
    return Boolean.TRUE.equals(tx.execute(s -> save(tenantId, account, outcome)));
  }

  /** 원문을 복호화해 조회기를 부른다. 복호화 실패는 네트워크 호출 없이 BAD_SECRET 실패. */
  private Outcome probe(AgentAccountRow account) {
    String secret;
    try {
      secret = encryption.decrypt(account.encryptedSecret());
    } catch (RuntimeException e) {
      // 암호문·키 문제 — 원인 메시지는 싣지 않는다.
      return Outcome.failure("BAD_SECRET", "저장된 키를 읽을 수 없음");
    }
    try {
      return Outcome.success(readWithRetry(probes.get(account.provider()), secret));
    } catch (UsageProbeException e) {
      return Outcome.failure(e.code(), e.userMessage());
    }
  }

  /**
   * 조회기를 부르고, NETWORK 실패면 같은 회차 안에서 바로 한 번 더 시도한다(WP-1487). 끊긴 연결·일시 네트워크 오류는 곧바로 다시 하면 대개 통하는데,
   * 기다리면 다음 회차(10분 뒤)까지 「연결 실패」로 남는다. 401·403·HTTP_xxx·BAD_RESPONSE·BAD_SECRET 은 다시 해도 같은 결과라 재시도하지
   * 않는다. 최악(연결 5초 + 응답 15초)×2 도 임대(2분) 안에 끝난다.
   */
  private static UsageReading readWithRetry(UsageProbe probe, String secret)
      throws UsageProbeException {
    try {
      return probe.read(secret);
    } catch (UsageProbeException e) {
      if (!"NETWORK".equals(e.code())) throw e;
      return probe.read(secret);
    }
  }

  /**
   * 결과를 저장하고 계정 상태를 옮긴다(트랜잭션 안). 계정 행을 잠가 다시 읽어 폐기·원문 교체 경합을 막는다 — 폐기·교체와 이 저장이 차례로 선다.
   *
   * <p>조회 응답에 빠진 창의 옛 값은 갈아 끼우지 않고 두되, 지난 주기의 것이면 지운다(WP-3099 — {@link #applySuccess}). 안 그러면 초기화
   * 시각 없는 100% 옛 창이 계정을 「한도 도달」에 묶는다.
   *
   * @return 저장했으면 true, 결과를 버렸으면 false
   */
  private boolean save(long tenantId, AgentAccountRow probed, Outcome outcome) {
    Optional<AgentAccountRow> current = accounts.findActiveForUpdate(probed.id());
    if (current.isEmpty() || current.get().secretVersion() != probed.secretVersion()) {
      // 조회 중 폐기됐거나 원문이 바뀌었다 — 옛 결과는 버리고 다음 회차가 새 원문으로 다시 조회하게 임대만 푼다.
      usage.releaseLease(probed.id());
      return false;
    }
    String status = current.get().status();
    if (outcome.succeeded()) {
      applySuccess(tenantId, current.get(), outcome.reading(), false);
    } else {
      usage.saveFailure(probed.id(), outcome.errorCode(), outcome.errorMessage());
      if (STATUS_NEEDS_CHECK.equals(status) && UNAUTHORIZED_CODES.contains(outcome.errorCode())) {
        accounts.updateStatus(probed.id(), STATUS_RELOGIN_REQUIRED);
      }
    }
    return true;
  }

  /**
   * 성공한 결과를 저장하고 한도 전환 알림을 내며 계정 상태를 되돌린다(트랜잭션 안, 계정 행을 이미 잠가 확인한 뒤). 서버 조회({@link #save})와 Pod
   * 보고({@link #saveReported})가 같이 쓴다. {@code replaceWindows=false} 면 받지 못한 창 중 지난 주기의 옛 값을 먼저 지운다.
   */
  private void applySuccess(
      long tenantId, AgentAccountRow account, UsageReading reading, boolean replaceWindows) {
    if (!replaceWindows) {
      // 갈아 끼우지 않는 저장(서버 조회·일부가 버려진 받기 보고)은 받지 못한 창의 옛 값을 남긴다 — 다만 아직 같은 주기의 것일 때만 둔다
      // (받은 창은 곧 덮어쓰므로 건드리지 않는다). 영영 남은 초기화 시각 없는 100% 옛 창이 계정을 「한도 도달」에 묶지 않게(WP-3099). 저장 앞에서
      // 지워 한도 알림의 이전 판정이 곧 지울 옛 창을 보지 않게 한다.
      usage.deleteStaleWindowsExcept(
          account.id(),
          reading.windows().stream().map(w -> w.window().key()).toList(),
          Instant.now());
    }
    // 이전 판정은 저장 전 값으로 해야 하므로 알림 준비는 저장 앞에서, 이벤트 발행은 저장·상태 갱신 뒤 맨 끝에 한다 — 알림 준비 실패가 사용량 저장을 되돌리지 않게.
    Optional<AiLimitWaitNoticeEvent> notice = prepareLimitNotice(tenantId, account, reading);
    usage.saveSuccess(account.id(), reading.windows(), reading.limitReached(), replaceWindows);
    // 조회 성공은 저장된 키가 지금 통한다는 증거다 — 「확인 필요」뿐 아니라 「다시 로그인 필요」(일시 장애 중 401 로 넘어갔을 수 있다)도 「정상」으로
    // 되돌린다. 안 그러면 상태 계산에서 RELOGIN_REQUIRED 가 이겨 이후 조회가 계속 성공해도 빨간 표시가 남는다.
    String status = account.status();
    if (STATUS_NEEDS_CHECK.equals(status) || STATUS_RELOGIN_REQUIRED.equals(status)) {
      accounts.updateStatus(account.id(), STATUS_ACTIVE);
    }
    // 알림 발행은 마지막에 — 앞의 쓰기가 실패해 savepoint(받기 결과 경로)나 트랜잭션이 되돌려지면 저장되지 않은 사용량으로 알림이 나가지 않게(WP-3043
    // 리뷰).
    notice.ifPresent(this::publishQuietly);
  }

  /**
   * Pod 가 올린 사용량을 저장한다(WP-3042) — Gemini 계정은 서버가 조회하지 못해 Pod 가 보고한다. 트랜잭션 안에서 계정 행을 잠가 폐기되지 않았고
   * {@code secretVersion} 이 지금 버전과 같을 때만 서버 조회와 같은 성공 저장 경로({@link #applySuccess})를 탄다 — 아니면 저장 없이
   * false. 조회 임대는 잡지 않는다. 성공 저장({@link AgentAccountUsageRepository#saveSuccess})이 조회 기록 행의
   * 임대(lease_until)를 비우지만, Gemini 는 서버 주기 조회 대상이 아니라 잡힌 임대가 없어 다른 조회를 끊지 않는다.
   *
   * <p>현재 테넌트(TenantContext)가 tenantId 로 서 있어야 한다.
   *
   * <p>보고에 없는 창의 옛 값은 지운다(보고는 그때 있는 창 전부다). 창이 하나도 없는 보고는 저장하지 않고 false(WP-3090).
   *
   * @return 저장했으면 true, 창이 없거나 계정이 폐기됐거나 원문 버전이 달라 버렸으면 false
   */
  public boolean saveReported(
      long tenantId, long accountId, long secretVersion, UsageReading reading) {
    return saveReported(tenantId, accountId, secretVersion, reading, true);
  }

  /**
   * {@link #saveReported(long, long, long, UsageReading)} 와 같되 창을 갈아 끼울지 호출자가 정한다(WP-3043 리뷰) — 모델
   * 목록 받기의 사용량처럼 보고 일부가 버려졌으면 {@code replaceWindows=false} 로 남은 창만 덮어써 버려진 창의 옛 값을 지키게 한다. 다만 지킨 옛
   * 값이 지난 주기의 것이면 지운다({@link AgentAccountUsageRepository#deleteStaleWindowsExcept}).
   *
   * @return 저장했으면 true, 창이 없거나 계정이 폐기됐거나 원문 버전이 달라 버렸으면 false
   */
  public boolean saveReported(
      long tenantId,
      long accountId,
      long secretVersion,
      UsageReading reading,
      boolean replaceWindows) {
    // 창이 없으면 저장할 값이 없다 — 저장하면 확인 기록이 성공으로 덮인다(WP-3090). HTTP 는 isAnyWindowPresent 로 막지만
    // 갈아 끼우기(replaceWindows)를 하는 저장 경로가 모두 여기를 지나므로 여기서도 막는다.
    if (reading.windows().isEmpty()) return false;
    return Boolean.TRUE.equals(
        tx.execute(
            s -> {
              Optional<AgentAccountRow> current = accounts.findActiveForUpdate(accountId);
              if (current.isEmpty() || current.get().secretVersion() != secretVersion) {
                return false;
              }
              // Pod 보고는 그때 있는 창 전부라 보통 창을 갈아 끼운다 — 빠진 창의 옛 값이 판정에 남지 않게(일부가 버려진 보고는 호출자가 끈다).
              // 갈아 끼우지 않을 때 지난 주기의 옛 창을 지우는 일은 applySuccess 가 한다.
              applySuccess(tenantId, current.get(), reading, replaceWindows);
              return true;
            }));
  }

  /**
   * 받기 보고의 창이 모두 버려져 저장할 값이 없을 때, 저장된 창 중 지난 주기의 옛 값만 지운다(WP-3099) — 초기화 시각 없는 100% 옛 창이 영영 남아 계정을
   * 「한도 도달」에 묶지 않게. {@link #saveReported} 와 같이 트랜잭션 안에서 계정 행을 잠가 폐기됐거나 {@code secretVersion} 이 지금
   * 버전과 다르면 아무것도 하지 않는다. 저장·상태 변경·한도 알림·조회 기록 갱신은 하지 않는다(받은 값이 없으니 확인 기록을 성공으로 덮지 않는다). 받은 창이 없으므로
   * 모든 창이 지울 후보이고, 아직 같은 주기의 창은 {@link AgentAccountUsageRepository#deleteStaleWindowsExcept} 가 남긴다.
   *
   * <p>현재 테넌트(TenantContext)가 tenantId 로 서 있어야 한다.
   */
  public void pruneStaleReported(long tenantId, long accountId, long secretVersion) {
    tx.executeWithoutResult(
        s -> {
          Optional<AgentAccountRow> current = accounts.findActiveForUpdate(accountId);
          if (current.isEmpty() || current.get().secretVersion() != secretVersion) return;
          usage.deleteStaleWindowsExcept(accountId, List.of(), Instant.now());
        });
  }

  /**
   * 이 조회로 계정이 한도에 새로 걸렸으면 활성 관리자에게 알린다(WP-2108) — 저장 전의 마지막 성공 값으로 이전 판정을 한다. 마지막 시도가 실패였는지는 보지
   * 않는다: 한도 중간에 낀 조회 실패(CHECK_FAILED)가 두 번째 알림을 만들지 않게. 이벤트는 트랜잭션 안에서 내고 커밋 뒤(AFTER_COMMIT)에 전달된다.
   * 활성 관리자가 없으면 받을 사람이 없어 내지 않는다.
   */
  private Optional<AiLimitWaitNoticeEvent> prepareLimitNotice(
      long tenantId, AgentAccountRow account, UsageReading reading) {
    try {
      return buildLimitNotice(tenantId, account, reading);
    } catch (RuntimeException e) {
      // 알림은 부가 기능 — 준비에 실패해도 사용량 저장·상태 갱신은 계속한다.
      log.warn("계정 한도 알림 준비 실패 accountId={}: {}", account.id(), e.toString());
      return Optional.empty();
    }
  }

  /** 이벤트 발행 실패도 사용량 저장 트랜잭션을 되돌리지 않게 로그만 남긴다. */
  private void publishQuietly(AiLimitWaitNoticeEvent event) {
    try {
      publisher.publishEvent(event);
    } catch (RuntimeException e) {
      log.warn("계정 한도 알림 발행 실패: {}", e.toString());
    }
  }

  private Optional<AiLimitWaitNoticeEvent> buildLimitNotice(
      long tenantId, AgentAccountRow account, UsageReading reading) {
    Instant now = Instant.now();
    if (!UsageStatusCalculator.limitReached(reading.windows(), reading.limitReached(), now)) {
      return Optional.empty();
    }
    long id = account.id();
    UsageCheckRow check = usage.findChecks(List.of(id)).get(id);
    // 직전 확인이 없거나 성공한 적 없으면 직전 한도 상태가 없으니 스냅샷을 읽지 않는다.
    if (check != null && check.succeededAt() != null) {
      List<UsageSnapshot> prevSnaps = usage.findSnapshots(List.of(id)).getOrDefault(id, List.of());
      if (UsageStatusCalculator.limitReached(prevSnaps, check.limitReached(), now)) {
        return Optional.empty();
      }
    }
    List<Long> admins = userRepository.findWorkspaceActiveAdminIds(tenantId);
    if (admins.isEmpty()) return Optional.empty();
    return Optional.of(
        new AiLimitWaitNoticeEvent(
            tenantId,
            admins,
            null,
            AssistantLimitWaitService.SCOPE_ACCOUNT,
            AssistantLimitWaitService.accountNotice(
                account.label(),
                UsageStatusCalculator.limitResetsAt(reading.windows(), now),
                now)));
  }

  /** 사용량을 조회하는 provider 인가 — 조회기가 등록된 종류만(genia·opencode 는 한도가 없어 조회기가 없다). */
  private boolean isProbed(String provider) {
    return probes.containsKey(provider);
  }
}
