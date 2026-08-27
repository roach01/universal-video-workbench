import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '../../', '');
  return {
    base: '/',
    envDir: '../../',
    plugins: [react()],
    server: {
      host: env.WEB_HOST || '127.0.0.1',
      port: Number(env.WEB_PORT || 55000),
      strictPort: true,
      proxy: {
        '/api': {
          target: `http://${env.API_HOST || '127.0.0.1'}:${Number(env.API_PORT || 55001)}`,
        },
      },
    },
    preview: {
      host: env.WEB_HOST || '127.0.0.1',
      port: Number(env.WEB_PORT || 55000),
      strictPort: true,
      proxy: {
        '/api': {
          target: `http://${env.API_HOST || '127.0.0.1'}:${Number(env.API_PORT || 55001)}`,
        },
      },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'react-core', test: /node_modules[\\/](react|react-dom|scheduler)(?:[\\/]|$)/, priority: 30 },
              { name: 'router-core', test: /node_modules[\\/](react-router|react-router-dom)(?:[\\/]|$)/, priority: 25 },
              { name: 'motion-core', test: /node_modules[\\/]motion(?:[\\/]|$)/, priority: 20 },
              { name: 'data-core', test: /node_modules[\\/](@tanstack|@hookform|zod|ky|zustand|react-hook-form|lodash-es|dayjs)/, priority: 10 },
            ],
          },
        },
      },
    },
  };
});
