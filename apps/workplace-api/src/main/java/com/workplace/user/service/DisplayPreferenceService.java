package com.workplace.user.service;

import com.workplace.user.dto.BodyFontSize;
import com.workplace.user.dto.DisplayPreferencesResponse;
import com.workplace.user.repository.UserRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 사용자 화면 설정(WP-2269) — 지금은 본문 글자 크기 하나. "user" 는 RLS 비대상이라 어느 스레드에서도 같은 결과다. */
@Service
@RequiredArgsConstructor
public class DisplayPreferenceService {

  private final UserRepository userRepository;

  /** 현재 설정 — 미설정(NULL)·없는 사용자는 MEDIUM. */
  @Transactional(readOnly = true)
  public DisplayPreferencesResponse current(long userId) {
    return new DisplayPreferencesResponse(userRepository.findBodyFontSize(userId));
  }

  /** 본문 글자 크기 저장. */
  @Transactional
  public void update(long userId, BodyFontSize size) {
    userRepository.updateBodyFontSize(userId, size);
  }
}
