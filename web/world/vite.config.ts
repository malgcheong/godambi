import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 호스트 앱이 file:// 이나 임의 경로에서 띄울 수 있도록 상대 경로로 묶는다.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
