import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { estateReport } from '../services/reportService';
import { assignedFarmIds } from '../services/farmAccess';
import { chatExport } from '../services/chatHistory';
import { masterExport } from '../services/masterExport';
import { normalizeDate } from '../services/dates';

export const reportsRouter = Router();
reportsRouter.use(requireAuth);
reportsRouter.get('/', async (req, res) => {
  try {
    const audit = req.query.audit === 'true';
    if (audit && req.user!.role !== 'admin') { res.status(403).json({ error: 'Audit exports require administrator access' }); return; }
    if (req.query.allChats === 'true' && req.user!.role !== 'admin') { res.status(403).json({ error: 'All-user chat exports require administrator access' }); return; }
    const masters = req.query.masters === 'true';
    if (masters && (req.user!.role !== 'admin' || req.query.start || req.query.end || req.query.farms)) { res.status(403).json({ error: 'Complete record exports require an administrator and all dates/farms' }); return; }
    let farms = typeof req.query.farms === 'string' ? req.query.farms.split(',').filter(Boolean) : undefined;
    const allowed = assignedFarmIds(req.user!);
    if (req.user!.role !== 'admin' && req.user!.permissions?.view_reports === false) { res.status(403).json({ error: 'Report access is disabled for this account' }); return; }
    if (allowed) {
      if (!allowed.length || farms?.some((id) => !allowed.includes(id))) { res.status(403).json({ error: 'Exports are limited to your assigned farms' }); return; }
      farms = farms?.length ? farms : allowed;
    }
    const rawStart = typeof req.query.start === 'string' ? req.query.start : undefined;
    const rawEnd = typeof req.query.end === 'string' ? req.query.end : undefined;
    const start = rawStart ? (normalizeDate(rawStart) ?? rawStart) : undefined;
    const end = rawEnd ? (normalizeDate(rawEnd) ?? rawEnd) : undefined;
    const report = await estateReport({ start, end, farms, audit, excludePayments: allowed !== undefined });
    // Staff estate reports do not depend on chat archives or Google Sheets.
    // Administrator chat dates remain independent of attendance dates.
    if (req.user!.role === 'admin') report.sheets.push(await chatExport(req.query.allChats === 'true' ? undefined : req.user!.id, start, end));
    if (masters) report.sheets.push(...await masterExport());
    res.json(report);
  } catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
