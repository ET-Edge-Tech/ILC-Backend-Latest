import { Server } from 'socket.io';
import { prisma } from './db.js';
import { hashToken, verifyToken } from './jwt.js';
import { checkSession } from './auth.js';
import { allowedOrigins } from './origins.js';

let io = null;

// Real-time connection. Each signed-in person joins a private room named user:<id>.
// The same checks as the normal API run when the connection is opened: valid token,
// not logged out (blacklist), and the account still exists.
export function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: allowedOrigins, methods: ['GET', 'POST'], credentials: true },
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Unauthorized'));

      let payload;
      try {
        payload = verifyToken(token);
      } catch {
        return next(new Error('Unauthorized'));
      }

      const blocked = await prisma.tokenBlacklist.findUnique({
        where: { token_hash: hashToken(token) },
        select: { id: true },
      });
      if (blocked) return next(new Error('Unauthorized'));

      if (payload.role !== 'SPOC') {
        const account = await prisma.user.findUnique({
          where: { id: payload.id },
          select: { id: true, profile_status: true, can_sign_in: true, sessions_valid_after: true, last_active_at: true },
        });
        if (!account || account.profile_status === 'DELETED' || !account.can_sign_in)
          return next(new Error('Unauthorized'));
        checkSession(payload, account, 'user'); // signed out everywhere, or idle staff: refused
      }

      socket.user = { id: payload.id, role: payload.role };
      return next();
    } catch {
      return next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.user.id}`);
  });

  return io;
}

// Signs a person out everywhere at once: tells every open tab/device, then closes their live connections.
// Used when an account is deleted or deactivated, so nobody stays signed in on a screen that no longer works.
export function endSessions(userId) {
  io?.to(`user:${userId}`).emit('session_ended');
  io?.in(`user:${userId}`).disconnectSockets(true);
}

// Sends an event to every open tab/device of one person. Does nothing if sockets are not running.
export function emitToUser(userId, event, payload) {
  io?.to(`user:${userId}`).emit(event, payload);
}
