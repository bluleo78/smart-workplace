package com.workplace.wiki.recording.service;

import com.workplace.wiki.recording.engine.SpeechEngine;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 노트와 함께 지워진 녹음의 엔진 작업을 지운다(WP-3231) — 커밋 뒤 전용 스레드에서 한다. 엔진 호출은 하나에 최대 30초라, 노트를 지운 사람의 요청과 DB 연결을
 * 붙잡지 않는다. 실패해도 노트 삭제에는 영향이 없다(기록만 남긴다).
 */
@Slf4j
@Component
public class RecordingJobDiscarder implements DisposableBean {

  /** 밀릴 수 있는 삭제 묶음 수 — 넘치면 버린다. */
  private static final int QUEUE = 100;

  private final SpeechEngine engine;
  private final ThreadPoolTaskExecutor executor;

  public RecordingJobDiscarder(SpeechEngine engine) {
    this.engine = engine;
    this.executor = new ThreadPoolTaskExecutor();
    executor.setCorePoolSize(1);
    executor.setMaxPoolSize(1);
    executor.setQueueCapacity(QUEUE);
    executor.setThreadNamePrefix("recording-discard-");
    executor.initialize();
  }

  /** 삭제가 커밋되면 엔진 작업들을 전용 스레드에 넘긴다. */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onJobsAbandoned(RecordingJobsAbandoned event) {
    try {
      executor.execute(() -> event.jobIds().forEach(this::discard));
    } catch (TaskRejectedException e) {
      log.warn("엔진 작업 삭제가 밀려 {}건을 남겨 둡니다", event.jobIds().size());
    }
  }

  private void discard(String jobId) {
    try {
      engine.discard(jobId);
    } catch (RuntimeException e) {
      log.warn("엔진 작업 삭제 실패 cause={}", e.getClass().getSimpleName());
    }
  }

  @Override
  public void destroy() {
    executor.shutdown();
  }
}
