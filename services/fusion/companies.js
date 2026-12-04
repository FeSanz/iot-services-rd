const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { selectFromDB, selectByParamsFromDB } = require("../../models/sql-execute");

const jwt = require('jsonwebtoken');
const { isSetupMode } = require('../../middleware/roles');

/** Rol del token si viene uno válido (sin exigirlo). */
function optionalRole(req) {
    const h = req.headers['authorization'];
    const token = h && h.split(' ')[1];
    if (!token) return null;
    try { return jwt.verify(token, process.env.JWT_SECRET).role || null; } catch { return null; }
}

//Insertar compañía: en la configuración inicial (sin SuperAdmin) o por un SuperAdmin. 2026-12-03.
router.post('/companies', async (req, res) => {
    const { Name, Description, EnabledFlag } = req.body;        
    try {        
        if (!(await isSetupMode()) && optionalRole(req) !== 'SuperAdmin') {
            return res.status(403).json({ errorsExistFlag: true, message: 'No tienes permiso para esta acción' });
        }
        const companyExist = await pool.query('SELECT COUNT(*) AS existCompany FROM MES_COMPANIES WHERE UPPER(name) = UPPER($1)', [Name]);
        
        if (parseInt(companyExist.rows[0].existcompany) > 0 ){
            return res.status(201).json({
            errorsExistFlag: true,
            message: "Los datos proporcionados ya existen"            
        });
        }
        
        const result = await pool.query(
            `INSERT INTO MES_COMPANIES(company_id, name, description, enabled_flag
            ) VALUES(nextval('mes_companies_company_id_seq'), $1, $2, $3)
        RETURNING company_id `,
            [Name, Description, EnabledFlag]
        );
        res.status(201).json({
            errorsExistFlag: false,
            message: "OK",
            result: result.rows[0]
        });
    } catch (err) {
        console.error('Error al crear compañía', err);
        await pool.query(`ROLLBACK`);
        res.status(500).json({
            errorsExistFlag: true,
            message: "Error",
        });
    }
});



//Exportar el router
module.exports = router;