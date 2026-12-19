import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Keep assets at the vendor deployment root. The Cravio main app proxies
  // /assets/* while the router mounts this app at /vendor/*.
  base: '/',
})
