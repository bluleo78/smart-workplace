package com.workplace.auth.service;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.dto.AiAgentCredentialRow;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.AssistantLoginNoticeRepository;
import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.notify.service.NotificationService;
import com.workplace.tenant.repository.MembershipRepository;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;

/**
 * 리뷰 후속 ① — 한 테넌트의 발송 실패가 같은 사람의 남은 테넌트 발송을 막지 않는지(AssistantLoginExpiryNoticeService). 실제 DB 장애는 격리
 * 스택에서 재현하기 어려워(테넌트마다 GUC·트랜잭션이 걸려) 발송 이력 삽입만 실패로 갈라 잡는다.
 */
@ExtendWith(MockitoExtension.class)
class AssistantLoginExpiryNoticeServiceTenantIsolationTest {

  @Mock AiAgentCredentialRepository credentialRepo;
  @Mock PersonalAssistantRepository personalRepo;
  @Mock MembershipRepository membershipRepo;
  @Mock AssistantLoginNoticeRepository noticeRepo;
  @Mock NotificationService notificationService;
  @Mock PlatformTransactionManager txManager;
  @Mock TransactionStatus txStatus;

  private AssistantLoginExpiryNoticeService service;

  @BeforeEach
  void setUp() {
    service =
        new AssistantLoginExpiryNoticeService(
            credentialRepo,
            personalRepo,
            membershipRepo,
            noticeRepo,
            notificationService,
            txManager);
    when(txManager.getTransaction(any())).thenReturn(txStatus);
  }

  @Test
  void 한_테넌트가_실패해도_다른_테넌트는_보낸다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.plus(6, ChronoUnit.DAYS);
    long agentId = 11L;
    long ownerId = 22L;
    AiAgentCredentialRow credential =
        new AiAgentCredentialRow(
            7L,
            agentId,
            "opencode",
            "iv:ct",
            "assistant",
            agentId,
            now,
            null,
            null,
            null,
            "genia",
            "genia@example.com",
            expires);
    when(credentialRepo.findLoginExpiryDue()).thenReturn(List.of(credential));
    when(personalRepo.findOwnerIds(List.of(agentId))).thenReturn(Map.of(agentId, ownerId));
    when(membershipRepo.findActiveTenantIdsByUser(ownerId)).thenReturn(List.of(1L, 2L));
    // 첫 테넌트의 이력 삽입만 실패 — 두 번째 테넌트는 그대로 발송돼야 한다(리뷰 후속 ①).
    when(noticeRepo.insertIfAbsent(eq(1L), anyLong(), anyLong(), any(), anyString()))
        .thenThrow(new IllegalStateException("테넌트 1 발송 실패"));
    when(noticeRepo.insertIfAbsent(eq(2L), anyLong(), anyLong(), any(), anyString()))
        .thenReturn(true);

    // 예외가 밖으로 새면 스케줄러 회차 전체가 끊긴다 — 여기서는 끝까지 돈다.
    service.sendDue(now);

    verify(noticeRepo).insertIfAbsent(eq(1L), anyLong(), anyLong(), any(), anyString());
    // 첫 테넌트가 실패해도 두 번째 테넌트는 발송 이력까지 간다 — 그래야 알림도 만들어진다.
    verify(noticeRepo).insertIfAbsent(eq(2L), anyLong(), anyLong(), any(), anyString());
    verify(notificationService, times(1))
        .createPersonalAssistantLoginExpiringAndFanOut(eq(ownerId), anyString());
    verify(notificationService, never()).createPersonalAssistantLoginExpiredAndFanOut(anyLong());
  }
}
