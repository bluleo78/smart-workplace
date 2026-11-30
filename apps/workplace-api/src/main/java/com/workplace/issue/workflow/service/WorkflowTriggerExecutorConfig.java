package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContextTaskDecorator;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * 워크플로우 트리거 시작 전용 실행기(WP-2182). 이슈 생성·라벨 추가·상태 변경의 커밋 콜백이 일을 여기로 넘겨, 요청 스레드가 커넥션을 쥔 채 두 번째 커넥션을 빌리지
 * 않게 한다(WP-751). 설정은 {@code issueAiSummaryExecutor} 를 따른다(코어 2·최대 4, TenantContext 전파).
 *
 * <p>큐가 넘치거나 종료 중이면 기본 AbortPolicy 대로 거절 예외를 던진다 — 넘기는 쪽({@code WorkflowTriggerService.submit})이 커밋
 * 콜백 안에서 잡아 경고만 남기고, 이슈 생성이면 미룬 AI 깨우기를 {@link #FALLBACK_EXECUTOR} 로 넘긴다(코드 리뷰 A). 버린 트리거는 다시 시도하지
 * 않는다(사람이 수동 시작하거나 사건을 다시 일으킨다). 종료 때는 받은 일을 마치고 닫는다(테스트 컨텍스트 종료·롤링 배포에서 시작 중 트랜잭션이 끊기지 않게).
 */
@Configuration
public class WorkflowTriggerExecutorConfig {

  /** {@code @Qualifier} 로 지정할 빈 이름. */
  public static final String EXECUTOR = "workflowTriggerExecutor";

  /** 트리거 실행기가 받지 않은 이슈 생성의 미룬 AI 깨우기 전용 — 붐비는 트리거 큐와 따로 둔다. */
  public static final String FALLBACK_EXECUTOR = "workflowTriggerFallbackExecutor";

  @Bean(name = EXECUTOR)
  public ThreadPoolTaskExecutor workflowTriggerExecutor() {
    return build("workflow-trigger-", 2, 4, 500);
  }

  /** 미룬 AI 깨우기 실행기 — 작고(코어 1·최대 2) 큐가 넉넉하다. 이것마저 넘치면 넘기는 쪽이 경고만 남긴다. */
  @Bean(name = FALLBACK_EXECUTOR)
  public ThreadPoolTaskExecutor workflowTriggerFallbackExecutor() {
    return build("workflow-trigger-fallback-", 1, 2, 1000);
  }

  /**
   * 두 실행기의 공통 설정. TenantContext 전파 — 워커 스레드의 트랜잭션이 RLS GUC(app.tenant_id) 를 받게 한다. 거절은 기본
   * AbortPolicy — 넘기는 쪽이 잡아 경고·미룬 깨우기로 처리한다. 종료 때는 받은 일을 마치고 닫는다. initialize() 는 빈
   * 수명주기(afterPropertiesSet)가 부른다.
   */
  private static ThreadPoolTaskExecutor build(String prefix, int core, int max, int queue) {
    ThreadPoolTaskExecutor ex = new ThreadPoolTaskExecutor();
    ex.setCorePoolSize(core);
    ex.setMaxPoolSize(max);
    ex.setQueueCapacity(queue);
    ex.setThreadNamePrefix(prefix);
    ex.setTaskDecorator(new TenantContextTaskDecorator());
    ex.setWaitForTasksToCompleteOnShutdown(true);
    ex.setAwaitTerminationSeconds(10);
    return ex;
  }
}
