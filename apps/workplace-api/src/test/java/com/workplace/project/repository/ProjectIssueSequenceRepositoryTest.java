package com.workplace.project.repository;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.support.IntegrationTestBase;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 이슈 번호 시퀀스 리포지토리 — 시퀀스 행이 없을 때 사용자용 404 문구를 싣는지 검증한다. */
@Transactional
class ProjectIssueSequenceRepositoryTest extends IntegrationTestBase {

  @Autowired private ProjectIssueSequenceRepository sequenceRepository;

  @Test
  void 시퀀스_행이_없는_프로젝트는_숨김_404() {
    // 존재하지 않는 프로젝트 id — 시퀀스 행이 없어 UPDATE 가 0행
    assertThatThrownBy(() -> sequenceRepository.allocateNext(Long.MAX_VALUE))
        .isInstanceOf(ProjectNotFoundException.class)
        .hasMessage(ProjectNotFoundException.HIDDEN_MESSAGE);
  }
}
