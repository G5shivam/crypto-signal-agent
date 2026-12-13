import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        // Keep the browser's Host header so the server's same-origin check matches
        changeOrigin: false,
      },
    },
  },
});
