import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { perm, rbac } from '../../lib/rbac.js';
import {
  attendanceSchema,
  interestIdParam,
  interestSchema,
  memberIdParam,
  noteIdParam,
  noteSchema,
  opsPatchSchema,
  planItemIdParam,
  planItemPatchSchema,
  planItemSchema,
  reminderIdParam,
  reminderSchema,
  resolveSchema,
  taskDoneSchema,
  taskSnoozeSchema,
} from './ops.schemas.js';
import * as tools from './ops.tools.js';
import * as groups from './ops.groups.js';
import * as service from './ops.service.js';
import * as settings from './ops.settings.js';
import { getAnswerSheet } from '../gf/gf.progress.js';
import * as benefits from './ops.benefits.js';

// One set of routes, mounted twice: /api/spoc/ops (a SPOC sees only their own members) and
// /api/admin/ops (an Admin sees everyone). The service decides the scope from the signed-in person.
export function opsRouter(role) {
  const router = Router();
  // The SPOC workspace needs the SPOC permission; the Admin side needs Operations access. Who sees which members
  // is decided by the role in the service (a SPOC: own members only).
  const guard = role === 'ADMIN' ? [auth, perm('ops.view')] : [auth, rbac('SPOC'), perm('spoc.members')];
  const settingsGuard = [auth, perm('ops.settings')];

  router.get('/summary', guard, async (req, res) => res.json(await service.getSummary(req.user)));
  router.get('/signals', guard, async (req, res) => res.json(await service.listSignals(req.user)));
  router.get('/members', guard, async (req, res) => res.json(await service.listMembers(req.user)));
  router.get('/journey', guard, async (req, res) => res.json(await service.getJourney(req.user)));

  // The Leadership Dashboard and the Ops Settings are for Admins only (not mounted for SPOCs at all).
  if (role === 'ADMIN') {
    router.get('/dashboard', guard, async (req, res) => res.json(await service.getDashboard(req.user)));

    router.get('/settings', settingsGuard, async (_req, res) => res.json(await settings.getSettings()));

    router.put('/settings', settingsGuard, async (req, res) => {
      res.json(await settings.saveSettings(req.user, req, settings.rulesSchema.parse(req.body)));
    });

    router.post('/settings/reset', settingsGuard, async (req, res) => {
      res.json(await settings.resetSettings(req.user, req));
    });
  }

  // Suggestions for the interest box: tags already used for any member.
  router.get('/interest-tags', guard, async (_req, res) => res.json(await service.listInterestTags()));

  // The member timeline: everything about one member in one place (never chat).
  // ---- benefits ("entitlement tracker") ----
  const benefitParam = z.object({ id: z.string().uuid('Invalid id'), benefitId: z.string().uuid('Invalid id') });
  const useParam = z.object({ id: z.string().uuid('Invalid id'), useId: z.string().uuid('Invalid id') });

  // The benefits list (everyone with Operations access reads it; only Ops Settings may change it).
  router.get('/benefits', guard, async (_req, res) => res.json({ benefits: await benefits.listBenefitTypes() }));
  router.put('/benefits', settingsGuard, async (req, res) => {
    const out = await benefits.saveBenefitTypes(benefits.benefitListSchema.parse(req.body).benefits);
    service.record(req, req.user, 'OPS_BENEFITS_SAVED', { count: out.benefits.length });
    res.json(out);
  });

  // One member: each benefit with used / allowed / owed this membership year.
  router.get('/members/:id/benefits', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    const u = await service.loadMember(req.user, id);
    res.json(u._benefits);
  });
  router.post('/members/:id/benefits/:benefitId/uses', guard, async (req, res) => {
    const { id, benefitId } = benefitParam.parse(req.params);
    await service.loadMember(req.user, id);
    const use = await benefits.addUse(req.user, id, benefitId, benefits.useSchema.parse(req.body));
    service.record(req, req.user, 'OPS_BENEFIT_USED', { target_id: id, benefit_id: benefitId, use_id: use.id });
    res.status(201).json((await service.loadMember(req.user, id))._benefits);
  });
  router.delete('/members/:id/benefits/uses/:useId', guard, async (req, res) => {
    const { id, useId } = useParam.parse(req.params);
    await service.loadMember(req.user, id);
    await benefits.removeUse(id, useId);
    service.record(req, req.user, 'OPS_BENEFIT_UNUSED', { target_id: id, use_id: useId });
    res.json((await service.loadMember(req.user, id))._benefits);
  });

  // The member's onboarding form answers, read-only. Only for a member the caller looks after (404 otherwise).
  // The log holds the member id only, never the answers.
  router.get('/members/:id/form', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    await service.loadMember(req.user, id);
    const { editor: _editor, ...sheet } = await getAnswerSheet(id);
    service.record(req, req.user, 'FORM_ANSWERS_VIEWED', { target_id: id });
    res.json(sheet);
  });

  router.get('/members/:id/timeline', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.json(await tools.timeline(req.user, id));
  });

  router.get('/members/:id', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.json(await service.getMember(req.user, id));
  });

  // The year plan: extra checkpoints, added, edited, ticked off or removed by hand.
  router.post('/members/:id/plan', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.status(201).json(await service.addPlanItem(req.user, req, id, planItemSchema.parse(req.body)));
  });
  router.patch('/members/:id/plan/:itemId', guard, async (req, res) => {
    const { id, itemId } = planItemIdParam.parse(req.params);
    res.json(await service.updatePlanItem(req.user, req, id, itemId, planItemPatchSchema.parse(req.body)));
  });
  router.delete('/members/:id/plan/:itemId', guard, async (req, res) => {
    const { id, itemId } = planItemIdParam.parse(req.params);
    res.json(await service.removePlanItem(req.user, req, id, itemId));
  });

  router.patch('/members/:id', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.json(await service.updateMember(req.user, req, id, opsPatchSchema.parse(req.body)));
  });

  router.post('/members/:id/touchpoint', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.json(await service.logTouchpoint(req.user, req, id));
  });

  router.post('/members/:id/notes', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.status(201).json(await service.addNote(req.user, req, id, noteSchema.parse(req.body)));
  });

  router.delete('/members/:id/notes/:noteId', guard, async (req, res) => {
    const { id, noteId } = noteIdParam.parse(req.params);
    res.json(await service.deleteNote(req.user, req, id, noteId));
  });

  router.post('/members/:id/interests', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    res.status(201).json(await service.addInterest(req.user, req, id, interestSchema.parse(req.body)));
  });

  router.delete('/members/:id/interests/:interestId', guard, async (req, res) => {
    const { id, interestId } = interestIdParam.parse(req.params);
    res.json(await service.removeInterest(req.user, req, id, interestId));
  });

  // "My day" and reminders are a relationship manager's own to-do list, so they exist for SPOCs only.
  if (role === 'SPOC') {
    // Group actions, introductions and the after-event list (own members only).
    router.post('/groups/message', guard, async (req, res) => res.json(await groups.groupMessage(req.user, req, groups.groupMessageSchema.parse(req.body))));
    router.post('/groups/log', guard, async (req, res) => res.json(await groups.groupLog(req.user, req, groups.groupLogSchema.parse(req.body))));
    router.post('/groups/export', guard, async (req, res) => {
      const csv = await groups.groupExport(req.user, req, groups.groupExportSchema.parse(req.body));
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="members.csv"' });
      res.send(csv);
    });
    router.post('/introductions', guard, async (req, res) => res.json(await groups.introduce(req.user, req, groups.introSchema.parse(req.body))));
    router.get('/events/:eventId/after', guard, async (req, res) => {
      const { eventId } = z.object({ eventId: z.string().uuid('Invalid id') }).parse(req.params);
      res.json(await groups.afterEvent(req.user, eventId));
    });

    router.get('/today', guard, async (req, res) => res.json(await tools.myDay(req.user)));
    router.get('/calendar', guard, async (req, res) => {
      const { month } = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use the month format YYYY-MM') }).parse(req.query);
      res.json(await tools.calendar(req.user, month));
    });
    router.post('/today/done', guard, async (req, res) => res.json(await tools.done(req.user, req, taskDoneSchema.parse(req.body).key)));
    router.post('/today/snooze', guard, async (req, res) => {
      const { key, days } = taskSnoozeSchema.parse(req.body);
      res.json(await tools.snooze(req.user, req, key, days));
    });

    router.post('/members/:id/reminders', guard, async (req, res) => {
      const { id } = memberIdParam.parse(req.params);
      res.status(201).json(await service.addReminder(req.user, req, id, reminderSchema.parse(req.body)));
    });

    router.delete('/members/:id/reminders/:reminderId', guard, async (req, res) => {
      const { id, reminderId } = reminderIdParam.parse(req.params);
      res.json(await service.removeReminder(req.user, req, id, reminderId));
    });
  }

  router.post('/members/:id/attendance', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    const { result } = attendanceSchema.parse(req.body);
    res.json(await service.recordAttendance(req.user, req, id, result));
  });

  router.post('/members/:id/signals/resolve', guard, async (req, res) => {
    const { id } = memberIdParam.parse(req.params);
    const { code } = resolveSchema.parse(req.body);
    res.json(await service.resolveSignal(req.user, req, id, code));
  });

  return router;
}
