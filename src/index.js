import http from 'node:http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env, isProd } from './lib/env.js';
import { prisma } from './lib/db.js';
import { buildLimits } from './lib/rate-limits.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import authRoutes from './features/auth/auth.routes.js';
import accessRoutes from './features/access/access.routes.js';
import industriesRoutes from './features/industries/industries.routes.js';
import usersRoutes from './features/users/users.routes.js';
import spocsRoutes from './features/spocs/spocs.routes.js';
import settingsRoutes from './features/settings/settings.routes.js';
import notificationsRoutes from './features/notifications/notifications.routes.js';
import gfRoutes from './features/gf/gf.routes.js';
import eventsRoutes from './features/events/events.routes.js';
import meetingsRoutes from './features/meetings/meetings.routes.js';
import calendarRoutes from './features/calendar/calendar.routes.js';
import newsRoutes from './features/news/news.routes.js';
import magazinesRoutes from './features/magazines/magazines.routes.js';
import { chatRouter, membersRouter } from './features/chat/chat.routes.js';
import resourcesRoutes from './features/resources/resources.routes.js';
import glimpsesRoutes from './features/glimpses/glimpses.routes.js';
import announcementsRoutes from './features/announcements/announcements.routes.js';
import broadcastRoutes from './features/broadcast/broadcast.routes.js';
import auditRoutes from './features/audit/audit.routes.js';
import spocRoutes from './features/spoc/spoc.routes.js';
import { opsRouter } from './features/ops/ops.routes.js';
import uploadsRoutes from './features/uploads/uploads.routes.js';
import dashboardRoutes from './features/dashboard/dashboard.routes.js';
import designationsRoutes from './features/designations/designations.routes.js';
import { startJobs } from './lib/jobs.js';
import { allowedOrigins } from './lib/origins.js';
import { initSocket } from './lib/socket.js';
import { inputGuard } from './lib/input-guard.js';
import { warnIfUnscanned } from './lib/virus-scan.js';

const app = express();

// Needed so rate limits and logs see the real client address behind Traefik.
app.set('trust proxy', 1);

// crossOriginResourcePolicy off so S3 and WordPress images load.
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(
  cors({
    credentials: true,
    origin(origin, cb) {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      return cb(new Error('Not allowed by CORS'));
    },
  }),
);
// Only the routes that receive a photo inside the request (base64) may be big: 10 MB. Everything else is 1 MB,
// so nobody can tie the server up with huge bodies. (A body already read here is skipped by the next parser.)
app.use(['/api/admin/users', '/api/admin/spocs', '/api/auth/profile', '/api/glimpses'], express.json({ limit: '10mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use(inputGuard);

// Global limit: per signed-in person (3000 per 15 minutes) or, for visitors, per network address (1000). See lib/rate-limits.js.
// Only when live: while testing (development) there is no global limit, so a test screen can never lock an account out.
if (isProd) app.use('/api/', buildLimits(true).global);

app.get('/api/health', async (_req, res) => {
  let database = 'ok';
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    database = 'down';
  }
  res.json({ status: 'ok', environment: env.NODE_ENV, database, time: new Date().toISOString() });
});

// Feature routers are mounted here as they are built (auth, admin, events ...).
app.use('/api/auth', authRoutes);
app.use('/api/admin', accessRoutes);
app.use('/api/industries', industriesRoutes);
app.use('/api/admin', usersRoutes);
app.use('/api/admin', spocsRoutes);
app.use('/api/admin', settingsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/gf', gfRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/meetings', meetingsRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/news', newsRoutes);
app.use('/api/magazines', magazinesRoutes);
app.use('/api/chat', chatRouter);
app.use('/api/members', membersRouter);
app.use('/api/resources', resourcesRoutes);
app.use('/api/glimpses', glimpsesRoutes);
app.use('/api/designations', designationsRoutes);
app.use('/api/uploads', uploadsRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/announcements', announcementsRoutes);
app.use('/api/admin', broadcastRoutes);
app.use('/api/admin', auditRoutes);
app.use('/api/spoc', spocRoutes);
app.use('/api/admin/ops', opsRouter('ADMIN'));

app.use(notFoundHandler);
app.use(errorHandler);

const server = http.createServer(app);
initSocket(server); // real-time chat runs on the same server
server.listen(env.PORT, () => {
  if (env.JOBS_ENABLED) startJobs();
  else console.log('Daily jobs are OFF on this server (JOBS_ENABLED=false).');
  warnIfUnscanned();
  console.log(`ILC API listening on port ${env.PORT} (${isProd ? 'production' : 'development'})`);
});
