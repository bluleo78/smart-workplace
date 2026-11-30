package com.workplace.mail.service;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.repository.EmailMessageRepository;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 폴더의 메일을 묶음으로 나눠 지우는 도우미(WP-2206).
 *
 * <p>메일 동기화는 스케줄러 문장 제한(30초, WP-2205) 아래에서 도는데, 폴더 전체를 한 문장으로 지우면 큰 폴더에서 시간 초과로 실패한다. 그래서 묶음마다 문장
 * 하나로 지우고, 지운 수가 0 이 될 때까지 되풀이한다.
 */
@Component
public class MailFolderMessagePurger {

  private final EmailMessageRepository repo;
  private final TenantScopedRunner runner;
  private final TransactionTemplate txTemplate;

  public MailFolderMessagePurger(
      EmailMessageRepository repo,
      TenantScopedRunner runner,
      PlatformTransactionManager txManager) {
    this.repo = repo;
    this.runner = runner;
    this.txTemplate = new TransactionTemplate(txManager);
  }

  /**
   * 폴더를 묶음으로 나눠 비운다. 묶음마다 트랜잭션 템플릿(전파 REQUIRED)으로 감싸므로, 바깥 트랜잭션이 없으면 묶음마다 새로 커밋하고(앞 묶음은 남는다), 이미 열린
   * 트랜잭션 안에서 부르면 그 트랜잭션에 합류해 전체가 함께 커밋·롤백된다. 어느 쪽이든 문장 제한은 묶음 단위로 지켜진다. 중간에 실패하면 예외를 그대로 올린다(삼키지
   * 않는다).
   *
   * @return 지운 메일 수 합계
   */
  public int purgeInBatches(long accountId, long folderId) {
    return purgeInBatches(accountId, folderId, runner.retentionBatchSize());
  }

  /**
   * {@link #purgeInBatches(long, long)} 의 묶음 크기 지정판(테스트용 — 테스트가 다른 패키지라 공개).
   *
   * <p>지운 수가 0 이 될 때까지 되풀이한다 — {@link TenantScopedRunner#drain} 처럼 묶음 크기 미만에서 멈추면, 그 묶음에서 고른 메일 중
   * 하나가 그 사이 다른 폴더로 옮겨져(삭제 문장이 다시 확인해 건너뜀) 999/1000 만 지운 때 폴더에 옛 메일이 남는다. UIDVALIDITY 경로는 새 값이 저장돼
   * 다음 동기화도 지우지 않으므로 끝까지 비워야 한다. 마지막에 빈 묶음 한 번이 더 돈다.
   */
  public int purgeInBatches(long accountId, long folderId, int batchSize) {
    if (batchSize < 1) {
      throw new IllegalArgumentException("batchSize 는 1 이상이어야 한다: " + batchSize);
    }
    int total = 0;
    while (true) {
      Integer deleted =
          txTemplate.execute(s -> repo.deleteByFolderBatch(accountId, folderId, batchSize));
      if (deleted == null || deleted == 0) {
        return total;
      }
      total += deleted;
    }
  }
}
