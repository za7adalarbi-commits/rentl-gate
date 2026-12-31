import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from './server/app.ts';
import { isDatabaseConfigured, isProduction } from './server/env.ts';
import { logger } from './server/logger.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const isProd = isProduction();
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath, { maxAge: '1h', index: false }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'نقطة النهاية غير موجودة.' });
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    logger.info('server_started', {
      port: PORT,
      mode: isProd ? 'production' : 'development',
      databaseConfigured: isDatabaseConfigured(),
    });
  });
}

process.on('unhandledRejection', (reason) => {
  logger.error('unhandled_promise_rejection', { error: reason instanceof Error ? reason : String(reason) });
});

process.on('uncaughtException', (err) => {
  logger.error('uncaught_exception', { error: err });
});

startServer().catch((err) => {
  logger.error('server_boot_failed', { error: err });
  process.exit(1);
});
