import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const realBoardPath = path.resolve(__dirname, "src/dev/real-board.json");

// Tauri expects a fixed port and does not want Vite to clear the screen.
export default defineConfig({
  plugins: [
    react(),
    {
      name: "serve-dev-real-board",
      configureServer(server) {
        server.middlewares.use("/__dev_real_board.json", (_req, res, next) => {
          if (!fs.existsSync(realBoardPath)) return next();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          fs.createReadStream(realBoardPath).pipe(res);
        });
      },
    },
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/src/dev/real-board.json"] },
  },
});
