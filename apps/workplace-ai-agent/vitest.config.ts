import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // 테스트 서버의 임시 포트를 127.0.0.1 에 묶는다 — 다른 테스트 프로세스와 포트를 나눠 써 요청이 가로채이지 않게(loopbackListen.ts).
    // 바깥 이름의 실제 DNS 조회를 막는다 — 조회가 느린 환경에서 테스트가 시간 초과하지 않게(noRealDns.ts).
    setupFiles: ['./src/testing/loopbackListen.ts', './src/testing/noRealDns.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: './coverage',
      exclude: [
        'dist/**',
        'node_modules/**',
        '**/*.test.ts',
        '**/*.d.ts',
        'vitest.config.ts',
      ],
    },
  },
});
