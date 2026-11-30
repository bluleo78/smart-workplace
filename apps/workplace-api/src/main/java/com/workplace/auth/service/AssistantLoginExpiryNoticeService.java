package com.workplace.auth.service;

import com.workplace.auth.dto.AiAgentCredentialRow;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.AssistantLoginNoticeRepository;
import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.notify.service.NotificationService;
import com.workplace.tenant.repository.MembershipRepository;
import java.time.Instant;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 개인 비서 Gen:iA 로그인 만료 알림 발송(WP-2175) — 만료 7일 전 1회·만료 1회를 자격증명 주인의 모든 ACTIVE 소속 테넌트 인박스에 넣는다.
 * 스케줄러({@link AssistantLoginExpiryNoticeScheduler})가 부르는 유일한 진입점은 {@link #sendDue} 이다.
 *
 * <p>중복 방지는 두 겹이다 — 파드 간 동시 실행은 ShedLock(스케줄러)이 막고, 같은 회차(테넌트·자격증명·만료 시각·종류)는 발송 이력 테이블
 * (assistant_login_notice PK)이 막는다. 발송은 테넌트마다 별도 트랜잭션으로 {@link TenantContext#runAs} 안에서만 쓰며(RLS GUC
 * 주입), 이력 삽입과 알림 생성을 한 트랜잭션에서 묶어 「이력만 남고 알림이 없거나」 그 반대인 절반 상태가 남지 않는다.
 */
@Slf4j
@Service
public class AssistantLoginExpiryNoticeService {

  /** 발송 이력 kind — 만료 7일 전 알림(설계 §5.2, 두 값뿐). */
  private static final String KIND_EXPIRING = "EXPIRING";

  /** 발송 이력 kind — 만료 알림. */
  private static final String KIND_EXPIRED = "EXPIRED";

  /** 7일 전 알림 창 — 만료 시각 기준 7일 안이면 EXPIRING(정각 포함). 배지(Task 5)와 같은 기준이라 한곳에 둔다(Review Focus 1). */
  private static final long EXPIRING_DAYS = 7;

  /** 문구 날짜 자리의 시간대 — 사용자 화면(브라우저 KST)과 서버(UTC)가 어긋나지 않게 KST 로 고정한다(최종 리뷰 Important 1). */
  private static final ZoneId KST = ZoneId.of("Asia/Seoul");

  private final AiAgentCredentialRepository credentialRepo;
  private final PersonalAssistantRepository personalRepo;
  private final MembershipRepository membershipRepo;
  private final AssistantLoginNoticeRepository noticeRepo;
  private final NotificationService notificationService;
  private final TransactionTemplate tx;

  public AssistantLoginExpiryNoticeService(
      AiAgentCredentialRepository credentialRepo,
      PersonalAssistantRepository personalRepo,
      MembershipRepository membershipRepo,
      AssistantLoginNoticeRepository noticeRepo,
      NotificationService notificationService,
      PlatformTransactionManager txManager) {
    this.credentialRepo = credentialRepo;
    this.personalRepo = personalRepo;
    this.membershipRepo = membershipRepo;
    this.noticeRepo = noticeRepo;
    this.notificationService = notificationService;
    // 스케줄러는 요청 밖 스레드라 감싸는 트랜잭션이 없다 — 테넌트마다 이 새 트랜잭션으로 GUC 를 주입받고 발송한다.
    this.tx = new TransactionTemplate(txManager);
  }

  /**
   * 지금 시각 기준 발송할 알림을 모두 보낸다 — 스케줄러가 부르는 유일한 진입점(설계 §5.3).
   *
   * <p>만료 시각이 있고 회수되지 않은 자격증명을 커서 없이 한 번에 읽어(행 수가 적다) 각각을 독립적으로 처리한다. 한 대상의 실패는 예외를 밖으로 넘기지 않고 로그로만
   * 남긴 뒤 다음 대상으로 넘어가서, 한 사람의 문제가 나머지 발송을 멈추지 않는다.
   */
  public void sendDue(Instant now) {
    List<AiAgentCredentialRow> targets = credentialRepo.findLoginExpiryDue();
    if (targets.isEmpty()) return;
    // 주인 한 번에 — 개인 비서 AGENT(user) → 주인 은 여기서만 해석한다.
    Map<Long, Long> owners =
        personalRepo.findOwnerIds(targets.stream().map(AiAgentCredentialRow::userId).toList());
    for (AiAgentCredentialRow credential : targets) {
      try {
        sendFor(credential, owners.get(credential.userId()), now);
      } catch (Exception e) {
        log.warn("개인 비서 로그인 만료 알림 발송 실패 — 자격증명 {} 건너뜀", credential.id(), e);
      }
    }
  }

  /**
   * 자격증명 한 건 — 지금 보낼 kind 가 아니면 건너뛰고(7일 밖·만료 시각 없음), 주인의 ACTIVE 소속 테넌트마다 한 건씩 보낸다. 소속이 없으면 이번 회차에서
   * 건너뛰어 다음 주기에 다시 본다(설계 §5.3 — 보고 아무도 없는 곳에 보내지 않는다).
   */
  private void sendFor(AiAgentCredentialRow credential, Long ownerId, Instant now) {
    String kind = kindFor(credential.loginExpiresAt(), now);
    if (kind == null) return;
    if (ownerId == null) {
      // 개인 비서 연결이 없는 AGENT — 주인을 알 수 없어 보낼 수 없다.
      log.debug("개인 비서 주인을 찾지 못해 건너뜀 — 자격증명 {}", credential.id());
      return;
    }
    List<Long> tenantIds = membershipRepo.findActiveTenantIdsByUser(ownerId);
    if (tenantIds.isEmpty()) return;
    for (long tenantId : tenantIds) {
      // 테넌트마다 감싼다 — 한 테넌트의 실패(RLS·FK·트랜잭션 오류)가 같은 사람의 남은 테넌트 발송을 멈추지 않는다(리뷰 후속 ①).
      try {
        TenantContext.runAs(tenantId, () -> sendInTenant(tenantId, ownerId, credential, kind));
      } catch (Exception e) {
        log.warn("개인 비서 로그인 만료 알림 발송 실패 — 자격증명 {}, 테넌트 {} 건너뜀", credential.id(), tenantId, e);
      }
    }
  }

  /**
   * 테넌트 1곳 발송 — 발송 이력 삽입과 알림 생성을 같은 트랜잭션에서 한다(이력만 남거나 알림만 남는 절반 상태 방지). 이력이 이미 있으면 {@code
   * insertIfAbsent} 가 false 를 돌려 알림을 만들지 않는다 — 파드가 동시에 돌아도 한 건만 남는다.
   */
  private void sendInTenant(
      long tenantId, long ownerId, AiAgentCredentialRow credential, String kind) {
    Boolean sent =
        tx.execute(
            status -> {
              if (!noticeRepo.insertIfAbsent(
                  tenantId, ownerId, credential.id(), credential.loginExpiresAt(), kind)) {
                return false;
              }
              if (KIND_EXPIRING.equals(kind)) {
                notificationService.createPersonalAssistantLoginExpiringAndFanOut(
                    ownerId, formatDate(credential.loginExpiresAt()));
              } else {
                notificationService.createPersonalAssistantLoginExpiredAndFanOut(ownerId);
              }
              return true;
            });
    if (Boolean.TRUE.equals(sent)) {
      log.info(
          "개인 비서 Gen:iA 로그인 {} 알림 발송 — 자격증명 {}, 사용자 {}, 테넌트 {}",
          kind,
          credential.id(),
          ownerId,
          tenantId);
    }
  }

  /**
   * 이 만료 시각에 지금 무엇을 보낼지 — 만료했으면 {@code "EXPIRED"}, 만료 7일 안(정각 포함)이면 {@code "EXPIRING"}, 그 밖·만료 시각
   * 없으면 {@code null} 을 돌려준다.
   *
   * <p>배지(개인 비서 섹션, Task 5)와 같은 기준이라 공개로 둔다(Review Focus 1) — 알림과 배지가 갈리면 사용자가 알림을 받고도 배지를 못 보게 된다.
   * 만료 시각과 시각이 같으면(정각) 만료로 본다.
   */
  public static String kindFor(Instant loginExpiresAt, Instant now) {
    if (loginExpiresAt == null) return null;
    if (!loginExpiresAt.isAfter(now)) return KIND_EXPIRED;
    if (!loginExpiresAt.minus(EXPIRING_DAYS, ChronoUnit.DAYS).isAfter(now)) return KIND_EXPIRING;
    return null;
  }

  /** {@link #kindFor} 가 발송 대상인지 — 다른 판정 자리(배지 등)가 같은 기준을 쓰게 공개한 얇은 래퍼(Review Focus 1). */
  public static boolean noticeDue(Instant loginExpiresAt, Instant now) {
    return kindFor(loginExpiresAt, now) != null;
  }

  /**
   * 7일 전 문구의 만료일 자리(yyyy-MM-dd) — 서버는 UTC 로 띄우고(WorkplaceApplication) 웹 formatDateOnly 는 브라우저
   * 시간대(사용자는 KST)로 읽으므로, 기본 시간대를 쓰면 UTC 날짜와 하루 어긋난다. KST 고정으로 둘 날짜가 같다(최종 리뷰 Important 1).
   */
  private static String formatDate(Instant loginExpiresAt) {
    return loginExpiresAt.atZone(KST).toLocalDate().toString();
  }
}
