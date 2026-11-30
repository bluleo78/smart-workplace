package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.repository.EmailMessageRepository;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

/** 폴더 메일 묶음 삭제기 단위 테스트(WP-2206) — 예외 전파와 묶음별 반복을 검증한다. */
class MailFolderMessagePurgerUnitTest {

  /** 둘째 묶음이 실패하면 같은 예외가 그대로 올라오고, 첫 묶음은 이미 커밋된 채 남는다(저장소 호출 정확히 2번). */
  @Test
  void purgeInBatches_secondBatchFails_exceptionPropagates_firstBatchCommitted() {
    EmailMessageRepository repo = mock(EmailMessageRepository.class);
    TenantScopedRunner runner = mock(TenantScopedRunner.class);
    PlatformTransactionManager tm = mock(PlatformTransactionManager.class);
    when(tm.getTransaction(any(TransactionDefinition.class)))
        .thenReturn(new SimpleTransactionStatus());
    RuntimeException boom = new RuntimeException("boom");
    when(repo.deleteByFolderBatch(eq(1L), eq(2L), eq(2))).thenReturn(2).thenThrow(boom);

    MailFolderMessagePurger purger = new MailFolderMessagePurger(repo, runner, tm);

    assertThatThrownBy(() -> purger.purgeInBatches(1L, 2L, 2)).isSameAs(boom);
    verify(repo, times(2)).deleteByFolderBatch(anyLong(), anyLong(), anyInt());
    // 묶음마다 새 트랜잭션 — 첫 묶음은 커밋됐다
    verify(tm, times(1)).commit(any(TransactionStatus.class));
    // 실패한 둘째 묶음은 되돌려졌다
    verify(tm, times(1)).rollback(any(TransactionStatus.class));
  }

  /**
   * 묶음 중 일부가 그 사이 다른 폴더로 옮겨져 묶음 크기보다 적게 지워져도 멈추지 않고, 지운 수가 0 이 될 때까지 되풀이해 폴더를 끝까지 비운다(WP-2206 리뷰 지적
   * — 999/1000 에서 멈춰 옛 메일이 남던 문제).
   */
  @Test
  void purgeInBatches_partialBatchFromConcurrentMove_keepsGoingUntilZero() {
    EmailMessageRepository repo = mock(EmailMessageRepository.class);
    TenantScopedRunner runner = mock(TenantScopedRunner.class);
    PlatformTransactionManager tm = mock(PlatformTransactionManager.class);
    when(tm.getTransaction(any(TransactionDefinition.class)))
        .thenReturn(new SimpleTransactionStatus());
    // 묶음 3: 첫 묶음은 한 통이 옮겨져 2통만, 다음 묶음 3통, 그다음 1통, 마지막 빈 묶음
    when(repo.deleteByFolderBatch(eq(1L), eq(2L), eq(3)))
        .thenReturn(2)
        .thenReturn(3)
        .thenReturn(1)
        .thenReturn(0);

    MailFolderMessagePurger purger = new MailFolderMessagePurger(repo, runner, tm);

    assertThat(purger.purgeInBatches(1L, 2L, 3)).isEqualTo(6);
    verify(repo, times(4)).deleteByFolderBatch(anyLong(), anyLong(), anyInt());
  }

  /** 묶음 크기가 1 미만이면 저장소를 부르지 않고 거부한다. */
  @Test
  void purgeInBatches_batchSizeBelowOne_rejected() {
    EmailMessageRepository repo = mock(EmailMessageRepository.class);
    MailFolderMessagePurger purger =
        new MailFolderMessagePurger(
            repo, mock(TenantScopedRunner.class), mock(PlatformTransactionManager.class));

    assertThatThrownBy(() -> purger.purgeInBatches(1L, 2L, 0))
        .isInstanceOf(IllegalArgumentException.class);
    verify(repo, times(0)).deleteByFolderBatch(anyLong(), anyLong(), anyInt());
  }
}
