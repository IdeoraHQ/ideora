import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

function localAiApiDevPlugin(): Plugin {
  return {
    name: 'ideora-local-ai-api',
    configureServer(server) {
      // Load both frontend/.env* and root .env* into process.env for local API routes
      const rootEnv = loadEnv(server.config.mode, path.resolve(__dirname, '..'), '');
      const frontendEnv = loadEnv(server.config.mode, __dirname, '');
      Object.assign(process.env, rootEnv, frontendEnv);

      server.middlewares.use(async (req, res, next) => {
        const urlStr = req.url || '';
        const parsedUrl = new URL(urlStr, 'http://localhost:5173');
        const pathname = parsedUrl.pathname.replace(/\/+$/, '');
        let moduleRelativePath: string | null = null;

        if (pathname.startsWith('/api/ai/')) {
          const routeName = pathname.replace(/^\/api\/ai\//, '');
          if (['chat', 'conversations', 'usage', 'suggest-roles'].includes(routeName)) {
            moduleRelativePath = `../api/ai/${routeName}.ts`;
          }
        } else if (pathname === '/api/admin/user-status') {
          moduleRelativePath = '../api/admin/user-status.ts';
        } else if (pathname === '/api/admin/trigger-email-worker') {
          moduleRelativePath = '../api/admin/trigger-email-worker.ts';
        } else if (pathname === '/api/moderation/evaluate') {
          moduleRelativePath = '../api/moderation/evaluate.ts';
        } else if (pathname === '/api/communications/unsubscribe') {
          moduleRelativePath = '../api/communications/unsubscribe.ts';
        } else if (pathname === '/api/webhooks/resend') {
          moduleRelativePath = '../api/webhooks/resend.ts';
        }

        if (!moduleRelativePath) {
          return next();
        }

        try {
          const modulePath = path.resolve(__dirname, moduleRelativePath);
          const mod = await server.ssrLoadModule(modulePath);
          const handler = mod.default;

          const bodyText = await new Promise<string>((resolve) => {
            if (req.method === 'GET' || req.method === 'HEAD') {
              resolve('');
              return;
            }
            const chunks: Buffer[] = [];
            req.on('data', (chunk: Buffer) => chunks.push(chunk));
            req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          });

          const query: Record<string, string> = {};
          parsedUrl.searchParams.forEach((v, k) => {
            query[k] = v;
          });

          const rawBodyDisabled = mod.config?.api?.bodyParser === false;
          let parsedBody: unknown = undefined;
          if (bodyText) {
            if (rawBodyDisabled) {
              parsedBody = bodyText;
            } else {
              try {
                parsedBody = JSON.parse(bodyText);
              } catch {
                parsedBody = bodyText;
              }
            }
          }

          const apiReq = {
            method: req.method,
            url: urlStr,
            headers: req.headers,
            query,
            body: parsedBody,
          };

          let statusCode = 200;
          const apiRes = {
            status(code: number) {
              statusCode = code;
              return apiRes;
            },
            setHeader(name: string, value: string) {
              res.setHeader(name, value);
            },
            json(payload: unknown) {
              res.statusCode = statusCode;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify(payload));
            },
            send(payload: unknown) {
              res.statusCode = statusCode;
              res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
            },
            end(payload?: unknown) {
              res.statusCode = statusCode;
              res.end(payload !== undefined ? String(payload) : undefined);
            },
          };

          await handler(apiReq, apiRes);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: (err as Error)?.message || 'Local AI API middleware error.',
            })
          );
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), localAiApiDevPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-router-dom',
      'lucide-react',
      '@supabase/supabase-js',
    ],
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          'supabase-vendor': ['@supabase/supabase-js'],
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
    warmup: {
      clientFiles: [
        './src/main.tsx',
        './src/App.tsx',
        './src/routes/index.tsx',
        './src/pages/HomePage.tsx',
        './src/pages/ExplorePage.tsx',
        './src/pages/AuthPage.tsx',
        './src/pages/IdeaDetailPage.tsx',
        './src/pages/DashboardPage.tsx',
        './src/pages/ProfilePage.tsx',
        './src/pages/CreateIdeaPage.tsx',
      ],
    },
  },
});
