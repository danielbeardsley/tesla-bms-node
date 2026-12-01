import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    exclude: [
      '**/node_modules/*',
       '**/notyet/*',
       'dist/*',
       // Agent worktrees are full checkouts; their tests would run too
       '.claude/**',
    ],
  },
});
