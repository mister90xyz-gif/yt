import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from './server/db.ts';
import { scheduleQueue } from './server/queueManager.ts';
import { apiRouter } from './server/routes.ts';
import { ensureStorageTree } from './server/storage.ts';

const PORT = 3000;

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const settings = getSettings();
  ensureStorageTree(settings.outputDirectory);

  app.use('/api', apiRouter);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StudioTube server listening on http://0.0.0.0:${PORT}`);
    setTimeout(() => scheduleQueue(), 500);
  });
}

startServer().catch((err) => {
  console.error('Failed to start StudioTube server:', err);
  process.exit(1);
});
