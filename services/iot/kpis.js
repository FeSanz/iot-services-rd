// Indicadores (KPIs) de paros por organización — 2026-12-05. Solo lectura; sin cambios de esquema.
//   GET /kpis/summary?organization=ID&start=ISO&end=ISO[&machines=1,2][&tz=360][&bucket=hour|day|week|month]
//     → { period, total, machines[], failures[], areas[], types[], trend[], notes }
//   El cálculo está en lib/kpis.js (definiciones de disponibilidad, MTBF, MTTR y MTTA).
const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { computeKpis } = require('../../lib/kpis');

const MAX_DAYS = 400;

/** La organización debe ser del usuario (o de su compañía si es SuperAdmin). */
async function canSeeOrganization(user, orgId) {
    const r = await pool.query(`
        SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $1 AND uo.organization_id = $2
        UNION ALL
        SELECT 1 FROM mes_organizations o
        WHERE o.organization_id = $2 AND $3 = 'SuperAdmin' AND o.company_id IN (
            SELECT o2.company_id FROM mes_users_org u2 JOIN mes_organizations o2 ON o2.organization_id = u2.organization_id WHERE u2.user_id = $1)
        LIMIT 1`, [user.user_id, orgId, user.role || '']);
    return r.rowCount > 0;
}

router.get('/kpis/summary', authenticateToken, async (req, res) => {
    const orgId = parseInt(req.query.organization, 10);
    const start = new Date(String(req.query.start || ''));
    const end = new Date(String(req.query.end || ''));
    if (!Number.isInteger(orgId)) return res.status(400).json({ errorsExistFlag: true, message: 'Falta la organización' });
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
        return res.status(400).json({ errorsExistFlag: true, message: 'Periodo inválido (start y end en ISO, end mayor que start)' });
    }
    if (end - start > MAX_DAYS * 86400000) return res.status(400).json({ errorsExistFlag: true, message: `El periodo no puede pasar de ${MAX_DAYS} días` });
    const ids = String(req.query.machines || '').split(',').map(v => parseInt(v, 10)).filter(Number.isInteger);

    try {
        if (!(await canSeeOrganization(req.user, orgId))) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso a esa organización' });
        const mq = await pool.query(
            `SELECT machine_id, name, code, status FROM mes_machines
             WHERE organization_id = $1 ${ids.length ? 'AND machine_id = ANY($2)' : ''} ORDER BY name`,
            ids.length ? [orgId, ids] : [orgId]);
        const machineIds = mq.rows.map(m => m.machine_id);
        let alerts = [];
        if (machineIds.length) {
            // Paros que tocan el periodo: empezaron antes del fin y siguen abiertos o terminaron después del inicio
            const aq = await pool.query(
                `SELECT a.alert_id, a.machine_id, a.status, a.start_date, a.end_date, a.repair_time, a.response_time,
                        f.name, f.type, f.area
                 FROM mes_alerts a LEFT JOIN mes_failures f ON f.failure_id = a.failure_id
                 WHERE a.machine_id = ANY($1) AND a.start_date < $3
                   AND COALESCE(a.end_date, a.repair_time, now()) > $2
                 ORDER BY a.start_date`, [machineIds, start, end]);
            alerts = aq.rows;
        }
        const out = computeKpis({ machines: mq.rows, alerts, start, end, tzOffset: req.query.tz, bucket: req.query.bucket });
        res.json({ errorsExistFlag: false, message: 'OK', organization_id: orgId, ...out });
    } catch (error) {
        console.error('Error al calcular KPIs:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al calcular los indicadores' });
    }
});

module.exports = router;
