package com.workplace.devlink.client;

import java.util.List;

/**
 * 쪽 넘김을 끝까지 따라간 목록 결과(WP-2340).
 *
 * @param items 받은 항목(받은 순서)
 * @param truncated 쪽 상한(10쪽)을 넘겨 더 있는데 받지 않았으면 true — 호출자가 부분 결과임을 알린다
 */
public record GitLabPage<T>(List<T> items, boolean truncated) {}
