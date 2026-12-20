import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createBreachClockApp } from './server/app.ts';

async function main() {
  const runtime = await createBreachClockApp();
  const isProd = runtime.config.nodeEnv === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    runtime.app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      runtime.app.use(express.static(distDir));
      runtime.app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = runtime.app.listen(runtime.config.port, '0.0.0.0', () => {
    console.log(`\n=============================================================`);
    console.log(`  BreachClock API & Copilot Server running on port ${runtime.config.port}`);
    console.log(`  Demo Object Storage HTTP Endpoint: ${runtime.localStorage.getBaseUrl()}`);
    console.log(`  DEMO_MODE=${runtime.config.demoMode} | CLOUD_PROVIDER=${runtime.config.cloudProvider}`);
    if (runtime.config.demoMode) {
      console.log(`  Demo Owner Login: priya@salon-demo.in / DemoPass123!`);
    }
    console.log(`=============================================================\n`);
  });

  // Mitigate slow-header / Slowloris connection exhaustion
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  const shutdown = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
