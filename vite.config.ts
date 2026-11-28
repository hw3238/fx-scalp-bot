import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * public 빌드( gh-pages 배포용 )에는 토큰이 절대 포함되지 않는다.
 * 현우님 개인 APK 는 `npm run build:personal` (mode=personal) 로 만들며,
 * 이때만 .env.local 의 METAAPI_TOKEN 이 번들에 주입된다.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const presetToken = mode === 'personal' ? env.METAAPI_TOKEN || '' : '';
  return {
    base: './',
    plugins: [react()],
    define: {
      __FX_PRESET_TOKEN__: JSON.stringify(presetToken),
    },
    build: { outDir: 'dist', sourcemap: false, target: 'es2020' },
    server: { port: 5180, host: '127.0.0.1' },
  };
});
