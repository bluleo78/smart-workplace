package com.workplace.board.outbound;

import com.workplace.board.repository.BoardRepository;
import com.workplace.global.realtime.AudienceResolver;
import java.util.Collection;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/** BOARD scope 수신자 = 그 게시판 범위 안의 활성 사람과 활성 게시판 관리자(WP-3633). */
@Component
@RequiredArgsConstructor
public class BoardAudienceResolver implements AudienceResolver {

  public static final String SCOPE = "BOARD";

  private final BoardRepository boards;

  @Override
  public String scopeType() {
    return SCOPE;
  }

  @Override
  public Collection<Long> resolve(long boardId) {
    return boards.audienceIds(boardId);
  }
}
