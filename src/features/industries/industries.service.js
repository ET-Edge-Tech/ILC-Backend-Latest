import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';

const shape = (i, withCount = false) => ({
  id: i.id,
  name: i.name,
  et_categories: i.et_categories,
  related_ids: i.related_ids,
  ...(withCount && { member_count: i._count?.members ?? 0 }),
});

// "Other" always sorts last; the rest by the saved order, then name.
const order = [{ sort: 'asc' }, { name: 'asc' }];

export async function listIndustries({ withCount = false } = {}) {
  const rows = await prisma.industry.findMany({
    orderBy: order,
    ...(withCount && { include: { _count: { select: { members: { where: { profile_status: { not: 'DELETED' } } } } } } }),
  });
  return rows.map((i) => shape(i, withCount));
}

async function checkRelated(ids, selfId) {
  if (!ids?.length) return;
  if (selfId && ids.includes(selfId)) throw badRequest('An industry cannot be related to itself');
  const found = await prisma.industry.count({ where: { id: { in: ids } } });
  if (found !== ids.length) throw badRequest('One of the related industries does not exist');
}

export async function createIndustry(actor, req, data) {
  await checkRelated(data.related_ids);
  try {
    const last = await prisma.industry.aggregate({ _max: { sort: true }, where: { sort: { lt: 999 } } });
    const row = await prisma.industry.create({ data: { ...data, sort: (last._max.sort ?? 0) + 1 } });
    audit(req, actor.id, 'INDUSTRY_CREATED', { industry_id: row.id });
    return shape(row);
  } catch (err) {
    if (err.code === 'P2002') throw conflict('There is already an industry with this name');
    throw err;
  }
}

export async function updateIndustry(actor, req, id, data) {
  if (!(await prisma.industry.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Industry not found');
  await checkRelated(data.related_ids, id);
  try {
    const row = await prisma.industry.update({ where: { id }, data });
    audit(req, actor.id, 'INDUSTRY_UPDATED', { industry_id: id, fields: Object.keys(data) });
    return shape(row);
  } catch (err) {
    if (err.code === 'P2002') throw conflict('There is already an industry with this name');
    throw err;
  }
}

// An industry that members still use cannot be removed. Others forget it as "related" in the same transaction.
export async function deleteIndustry(actor, req, id) {
  const row = await prisma.industry.findUnique({ where: { id }, include: { _count: { select: { members: true } } } });
  if (!row) throw notFound('Industry not found');
  if (row._count.members > 0) {
    throw conflict(`${row._count.members} member${row._count.members === 1 ? ' uses' : 's use'} this industry. Move them to another industry first.`);
  }
  await prisma.$transaction(async (tx) => {
    const holders = await tx.industry.findMany({ where: { related_ids: { has: id } }, select: { id: true, related_ids: true } });
    for (const h of holders) await tx.industry.update({ where: { id: h.id }, data: { related_ids: h.related_ids.filter((r) => r !== id) } });
    await tx.industry.delete({ where: { id } });
  });
  audit(req, actor.id, 'INDUSTRY_DELETED', { industry_id: id });
  return { message: 'Industry deleted' };
}
