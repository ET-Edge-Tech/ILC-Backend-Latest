import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { auth } from '../../lib/auth.js';
import { rbac } from '../../lib/rbac.js';
import {
  conversationQuery,
  directoryQuery,
  memberIdParam,
  partnerParam,
  sendSchema,
} from './chat.schemas.js';
import * as service from './chat.service.js';

// Every route: auth first, then rbac. Chat is for members (CEO) only: not SPOCs, not admins.
const memberOnly = [auth, rbac('CEO')];

// Stops flooding: at most 30 messages a minute per person (it runs after auth, so it can use the user id).
const sendLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: (req) => req.user.id,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { ip: false },
  handler: (_req, res) =>
    res.status(429).json({ error: 'You are sending messages too fast. Please wait a moment.' }),
});

// ---- /api/chat -------------------------------------------------------------------------------------
export const chatRouter = Router();

chatRouter.get('/threads', memberOnly, async (req, res) => {
  res.json({ threads: await service.listThreads(req.user) });
});

chatRouter.get('/unread-count', memberOnly, async (req, res) => {
  res.json(await service.unreadCount(req.user));
});

chatRouter.get('/conversations/:partnerId', memberOnly, async (req, res) => {
  const { partnerId } = partnerParam.parse(req.params);
  res.json(await service.getConversation(req.user, partnerId, conversationQuery.parse(req.query)));
});

chatRouter.patch('/conversations/:partnerId/read', memberOnly, async (req, res) => {
  const { partnerId } = partnerParam.parse(req.params);
  res.json(await service.markRead(req.user, partnerId));
});

chatRouter.post('/messages', memberOnly, sendLimiter, async (req, res) => {
  const message = await service.sendMessage(req.user, req, sendSchema.parse(req.body));
  res.status(201).json({ message });
});

// ---- /api/members (the directory shown on The Council page) ---------------------------------------
export const membersRouter = Router();

membersRouter.get('/', memberOnly, async (req, res) => {
  res.json({ members: await service.listMembers(req.user, directoryQuery.parse(req.query)) });
});

membersRouter.get('/:id', memberOnly, async (req, res) => {
  const { id } = memberIdParam.parse(req.params);
  res.json({ member: await service.getMember(id) });
});
