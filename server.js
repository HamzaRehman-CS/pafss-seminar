const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ExcelJS = require('exceljs');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Admin Auth Config (strictly lowercase credentials)
const ADMIN_USER = 'ushers';
const ADMIN_PASS = 'openday26';
const TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || 'ushers-openday26-paf-iast-secret';

function createAdminToken(username) {
  const payload = `${username}:${Date.now()}`;
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64');
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string') return false;
  try {
    const decoded = Buffer.from(token, 'base64').toString('utf8');
    const parts = decoded.split(':');
    if (parts.length !== 3) return false;
    const [user, ts, sig] = parts;
    if (user !== ADMIN_USER) return false;
    const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(`${user}:${ts}`).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expectedSig, 'hex'));
  } catch {
    return false;
  }
}

function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || req.headers['x-admin-token'] || req.query.token || '';
  if (!verifyAdminToken(token)) {
    return res.status(401).json({ success: false, message: 'Unauthorized. Please log in again.' });
  }
  next();
}

// Neon Cloud PostgreSQL Connection
const NEON_CONNECTION_STRING = process.env.DATABASE_URL ||
  'postgresql://neondb_owner:npg_Nm7ERXpOnG9t@ep-small-recipe-b4becr5v-pooler.c-6.us-east-2.aws.neon.tech/neondb?sslmode=require';

const isVercel = Boolean(process.env.VERCEL);

const pool = new Pool({
  connectionString: NEON_CONNECTION_STRING,
  ssl: { rejectUnauthorized: false },
  max: isVercel ? 5 : 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
  keepAlive: true
});

pool.on('error', (err) => {
  console.warn('Neon idle pool notice (auto-recovering):', err.message);
});

async function queryDb(sql, params = []) {
  try {
    return await pool.query(sql, params);
  } catch (err) {
    // Retry once automatically on transient Neon serverless wake-up or socket drop
    const msg = String(err.message || '').toLowerCase();
    if (msg.includes('terminated') || msg.includes('econnreset') || msg.includes('timeout') || msg.includes('connection')) {
      return await pool.query(sql, params);
    }
    throw err;
  }
}

// Local resilient cache fallback (writes to /tmp on read-only serverless environments like Vercel)
const DATA_DIR = isVercel ? '/tmp' : path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'usher_registrations.json');
try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('Backup dir notice:', e.message);
}

function readLocalCache() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch (e) {
    console.warn('Could not read local cache:', e.message);
  }
  return [];
}

function writeLocalCache(list) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2));
  } catch (e) {
    console.warn('Could not write local cache:', e.message);
  }
}

/**
 * Normalizes any local or international phone input into a clean E.164 digit string
 * suitable for `https://wa.me/<digits>` deep links while keeping original text intact.
 */
function normalizeWhatsAppNumber(rawPhone) {
  let digits = String(rawPhone || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Pakistani local mobile: 03XXXXXXXXX (11 digits) -> 923XXXXXXXXX
  if (digits.startsWith('0') && digits.length === 11) {
    digits = '92' + digits.slice(1);
  } else if (digits.startsWith('3') && digits.length === 10) {
    digits = '92' + digits;
  }
  return digits;
}

function mapRegistration(row) {
  if (!row) return null;
  const phone = row.phone || '';
  return {
    id: row.id,
    regCode: row.reg_code,
    fullName: row.full_name,
    universityId: row.university_id,
    gender: row.gender,
    phone,
    whatsappNumber: row.whatsapp_number || normalizeWhatsAppNumber(phone),
    email: row.email,
    program: row.program,
    semester: row.semester,
    city: row.city,
    confirmedAvailability: Boolean(row.confirmed_availability),
    selectionStatus: row.selection_status || 'pending',
    submittedAt: row.submitted_at
  };
}

let dbReady = false;
let initPromise = null;
async function initDb() {
  if (dbReady) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS usher_registrations (
          id SERIAL PRIMARY KEY,
          reg_code VARCHAR(32) UNIQUE NOT NULL,
          full_name VARCHAR(255) NOT NULL,
          university_id VARCHAR(64) NOT NULL,
          gender VARCHAR(16) NOT NULL,
          phone VARCHAR(32) NOT NULL,
          whatsapp_number VARCHAR(32) NOT NULL,
          email VARCHAR(255) NOT NULL,
          program VARCHAR(160) NOT NULL,
          semester VARCHAR(32) NOT NULL,
          city VARCHAR(128) NOT NULL,
          confirmed_availability BOOLEAN NOT NULL DEFAULT TRUE,
          selection_status VARCHAR(32) NOT NULL DEFAULT 'pending',
          submitted_at TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_usher_reg_univ_id ON usher_registrations (UPPER(university_id));
        CREATE INDEX IF NOT EXISTS idx_usher_reg_submitted ON usher_registrations (submitted_at DESC);
      `);
      dbReady = true;
      console.log('✅ Neon Cloud PostgreSQL connected: table "usher_registrations" verified.');
    } catch (err) {
      initPromise = null;
      console.error('⚠️ Neon DB init error:', err.message);
    }
  })();
  return initPromise;
}
initDb();

// Dedicated Routes
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/api/health', async (req, res) => {
  try {
    const dbCheck = await queryDb('SELECT current_database() AS db, NOW() AS now');
    return res.json({
      ok: true,
      database: dbCheck.rows[0].db,
      timestamp: dbCheck.rows[0].now
    });
  } catch (err) {
    return res.status(503).json({ ok: false, error: err.message });
  }
});

// 1. Public Registration Endpoint
app.post('/api/register', async (req, res) => {
  const {
    fullName,
    universityId,
    gender,
    phone,
    email,
    program,
    semester,
    city,
    confirmedAvailability
  } = req.body || {};

  const cleanName = String(fullName || '').trim();
  const cleanUnivId = String(universityId || '').trim().toUpperCase();
  const cleanGender = String(gender || '').trim();
  const cleanPhone = String(phone || '').trim().replace(/\s+/g, '');
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanProgram = String(program || '').trim();
  const cleanSemester = String(semester || '').trim();
  const cleanCity = String(city || '').trim();

  if (!cleanName || !cleanUnivId || !cleanGender || !cleanPhone || !cleanEmail || !cleanProgram || !cleanSemester || !cleanCity) {
    return res.status(400).json({ error: 'All registration fields are required.' });
  }

  if (!['Male', 'Female'].includes(cleanGender)) {
    return res.status(400).json({ error: 'Please select a valid gender (Male or Female).' });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  const phoneDigits = cleanPhone.replace(/\D/g, '');
  if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    return res.status(400).json({ error: 'Please enter a valid WhatsApp / mobile phone number (10–15 digits).' });
  }

  if (confirmedAvailability !== true) {
    return res.status(400).json({
      error: 'Please confirm your availability for the entire Open Day on Thursday, 10th December 2026.'
    });
  }

  const whatsappNumber = normalizeWhatsAppNumber(cleanPhone);

  try {
    if (!dbReady) await initDb();

    // Prevent accidental duplicate registrations by the same University Registration ID
    const dupCheck = await queryDb(
      'SELECT full_name FROM usher_registrations WHERE UPPER(university_id) = $1 LIMIT 1',
      [cleanUnivId]
    );
    if (dupCheck.rows.length > 0) {
      return res.status(409).json({
        error: `University ID "${cleanUnivId}" is already registered. Selected USHER'S will be contacted individually.`
      });
    }

    // Generate sequential code internally as unique DB identifier
    const codeRes = await queryDb('SELECT reg_code FROM usher_registrations');
    const maxNum = codeRes.rows.reduce((max, r) => {
      const m = String(r.reg_code || '').match(/USH-26-(\d+)/i);
      const n = m ? parseInt(m[1], 10) : 0;
      return n > max ? n : max;
    }, 0);
    const regCode = `USH-26-${String(maxNum + 1).padStart(3, '0')}`;

    const insertRes = await queryDb(
      `INSERT INTO usher_registrations (
        reg_code, full_name, university_id, gender, phone, whatsapp_number,
        email, program, semester, city, confirmed_availability, selection_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, 'pending')
      RETURNING *`,
      [
        regCode, cleanName, cleanUnivId, cleanGender, cleanPhone, whatsappNumber,
        cleanEmail, cleanProgram, cleanSemester, cleanCity
      ]
    );

    const record = mapRegistration(insertRes.rows[0]);
    const localList = readLocalCache();
    localList.unshift(record);
    writeLocalCache(localList);

    return res.status(201).json({
      success: true,
      message: 'Your registration for USHER\'S Society Open Day 2026 has been submitted successfully.',
      registration: record
    });
  } catch (err) {
    console.error('Registration DB error:', err);
    return res.status(500).json({ error: 'Unable to save registration right now. Please try again.' });
  }
});

// 2. Admin Authentication (ID: ushers | Password: openday26)
app.post('/api/admin/login', (req, res) => {
  const { id, password } = req.body || {};
  const cleanId = String(id || '').trim();
  const cleanPass = String(password || '').trim();

  if (!cleanId || !cleanPass) {
    return res.status(400).json({ success: false, message: 'Admin ID and password are required.' });
  }

  if (cleanId === ADMIN_USER && cleanPass === ADMIN_PASS) {
    const token = createAdminToken(cleanId);
    return res.json({
      success: true,
      token,
      user: { id: ADMIN_USER, role: 'USHER\'S Society Coordinator' }
    });
  }

  return res.status(401).json({
    success: false,
    message: 'Invalid Admin ID or Password.'
  });
});

// 3. Get All Registered Participants & Live Recruitment Quota Stats
app.get('/api/registrations', requireAdmin, async (req, res) => {
  try {
    if (!dbReady) await initDb();
    const result = await queryDb('SELECT * FROM usher_registrations ORDER BY submitted_at DESC, id DESC');
    const list = result.rows.map(mapRegistration);
    writeLocalCache(list);

    const stats = computeStats(list);
    return res.json({ success: true, registrations: list, stats });
  } catch (err) {
    console.warn('Neon DB fetch error, falling back to local cache:', err.message);
    const list = readLocalCache();
    return res.json({ success: true, registrations: list, stats: computeStats(list), cached: true });
  }
});

function computeStats(list) {
  let maleCount = 0;
  let femaleCount = 0;
  let selectedCount = 0;
  let selectedMale = 0;
  let selectedFemale = 0;

  for (const item of list) {
    const isMale = item.gender === 'Male';
    const isSelected = item.selectionStatus === 'selected';
    if (isMale) {
      maleCount++;
      if (isSelected) selectedMale++;
    } else {
      femaleCount++;
      if (isSelected) selectedFemale++;
    }
    if (isSelected) selectedCount++;
  }

  return {
    total: list.length,
    targetTotal: 60,
    maleCount,
    targetMale: 30,
    femaleCount,
    targetFemale: 30,
    selectedCount,
    selectedMale,
    selectedFemale,
    pendingCount: list.length - selectedCount
  };
}

// 4. Toggle / Update Selection Status
app.patch('/api/registrations/:id/status', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body || {};
  const nextStatus = status === 'selected' ? 'selected' : 'pending';

  try {
    const isNumeric = /^\d+$/.test(String(id));
    const query = isNumeric
      ? 'UPDATE usher_registrations SET selection_status = $1 WHERE id = $2 RETURNING *'
      : 'UPDATE usher_registrations SET selection_status = $1 WHERE UPPER(reg_code) = UPPER($2) RETURNING *';
    const updateRes = await queryDb(query, [nextStatus, isNumeric ? Number(id) : id]);

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Registration not found.' });
    }

    const updated = mapRegistration(updateRes.rows[0]);
    const cache = readLocalCache();
    const idx = cache.findIndex(r => r.id === updated.id || r.regCode === updated.regCode);
    if (idx !== -1) {
      cache[idx] = updated;
      writeLocalCache(cache);
    }

    return res.json({ success: true, registration: updated });
  } catch (err) {
    console.error('Status update error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update selection status.' });
  }
});

// 5. Delete Single Registration
app.delete('/api/registrations/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const isNumeric = /^\d+$/.test(String(id));
    const query = isNumeric
      ? 'DELETE FROM usher_registrations WHERE id = $1 RETURNING reg_code'
      : 'DELETE FROM usher_registrations WHERE UPPER(reg_code) = UPPER($1) RETURNING reg_code';
    const delRes = await queryDb(query, [isNumeric ? Number(id) : id]);

    if (delRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Record not found.' });
    }

    const cache = readLocalCache().filter(r => String(r.id) !== String(id) && String(r.regCode).toUpperCase() !== String(id).toUpperCase());
    writeLocalCache(cache);

    return res.json({ success: true, message: `Deleted ${delRes.rows[0].reg_code}.` });
  } catch (err) {
    console.error('Delete record error:', err);
    return res.status(500).json({ success: false, message: 'Failed to delete record.' });
  }
});

// 6. Bulk Delete Registrations (All, Only Pending, or Only Selected)
app.delete('/api/registrations', requireAdmin, async (req, res) => {
  const statusFilter = String(req.query.status || '').trim().toLowerCase();
  try {
    if (statusFilter === 'pending' || statusFilter === 'selected') {
      const delRes = await queryDb(
        'DELETE FROM usher_registrations WHERE selection_status = $1 RETURNING id',
        [statusFilter]
      );
      const cache = readLocalCache().filter(r => r.selectionStatus !== statusFilter);
      writeLocalCache(cache);
      return res.json({
        success: true,
        deletedCount: delRes.rowCount,
        message: `Deleted all ${delRes.rowCount} ${statusFilter} participant record(s).`
      });
    }

    await queryDb('DELETE FROM usher_registrations');
    writeLocalCache([]);
    return res.json({ success: true, message: 'All participant records have been deleted.' });
  } catch (err) {
    console.error('Bulk delete error:', err);
    return res.status(500).json({ success: false, message: 'Failed to clear records.' });
  }
});

// 7. Export Properly Formatted Excel (.xlsx) Workbook
app.get('/api/admin/export-excel', requireAdmin, async (req, res) => {
  try {
    const filterGender = req.query.gender;
    const filterStatus = req.query.status;

    const result = await queryDb('SELECT * FROM usher_registrations ORDER BY submitted_at ASC, id ASC');
    let rows = result.rows.map(mapRegistration);

    if (filterGender === 'Male' || filterGender === 'Female') {
      rows = rows.filter(r => r.gender === filterGender);
    }
    if (filterStatus === 'selected' || filterStatus === 'pending') {
      rows = rows.filter(r => r.selectionStatus === filterStatus);
    }

    const stats = computeStats(rows);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "PAF-IAST USHER'S Society";
    workbook.created = new Date();

    const sheet = workbook.addWorksheet("USHER'S Recruitment", {
      views: [{ state: 'frozen', ySplit: 4 }]
    });

    // Title Banner (Row 1)
    sheet.mergeCells('A1:L1');
    const titleCell = sheet.getCell('A1');
    titleCell.value = "PAF-IAST USHER'S SOCIETY — OPEN DAY 2026 RECRUITMENT";
    titleCell.font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF09305B' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    sheet.getRow(1).height = 34;

    // Summary Metadata Row (Row 2)
    sheet.mergeCells('A2:L2');
    const metaCell = sheet.getCell('A2');
    metaCell.value = `Event Date: Thursday, 10 December 2026  |  Team Selection: 60 USHER'S (30 Male / 30 Female)  |  Total Listed: ${rows.length} (Male: ${stats.maleCount}, Female: ${stats.femaleCount}, Selected: ${stats.selectedCount})  |  Exported: ${new Date().toLocaleString('en-PK')}`;
    metaCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF09305B' } };
    metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF4EB' } };
    metaCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    sheet.getRow(2).height = 24;

    sheet.getRow(3).height = 8;

    // Column Definitions (12 Clean Columns A–L, No Reference ID)
    const columns = [
      { header: '#', key: 'idx', width: 6 },
      { header: 'Full Name', key: 'fullName', width: 25 },
      { header: 'University Reg ID', key: 'universityId', width: 20 },
      { header: 'Gender', key: 'gender', width: 11 },
      { header: 'Phone (WhatsApp)', key: 'phone', width: 18 },
      { header: 'Email Address', key: 'email', width: 30 },
      { header: 'Program', key: 'program', width: 24 },
      { header: 'Semester', key: 'semester', width: 15 },
      { header: 'City', key: 'city', width: 16 },
      { header: '10 Dec Confirmed', key: 'confirmed', width: 16 },
      { header: 'Status', key: 'status', width: 14 },
      { header: 'Submitted At', key: 'submittedAt', width: 22 }
    ];

    sheet.columns = columns.map(c => ({ key: c.key, width: c.width }));
    const headerRow = sheet.getRow(4);
    headerRow.height = 28;
    columns.forEach((col, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = col.header;
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF143354' } };
      cell.alignment = { vertical: 'middle', horizontal: i === 0 || i === 3 || i === 9 || i === 10 ? 'center' : 'left' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF09305B' } },
        bottom: { style: 'medium', color: { argb: 'FFF5934D' } },
        left: { style: 'thin', color: { argb: 'FF1E446D' } },
        right: { style: 'thin', color: { argb: 'FF1E446D' } }
      };
    });

    // Data Rows
    rows.forEach((item, index) => {
      const rowNum = 5 + index;
      const excelRow = sheet.getRow(rowNum);
      excelRow.height = 22;

      const isSelected = item.selectionStatus === 'selected';
      const values = [
        index + 1,
        item.fullName,
        item.universityId,
        item.gender,
        String(item.phone),
        item.email,
        item.program,
        item.semester,
        item.city,
        item.confirmedAvailability ? 'Yes' : 'No',
        isSelected ? 'Selected' : 'Pending',
        item.submittedAt ? new Date(item.submittedAt).toLocaleString('en-PK') : ''
      ];

      const stripeFill = index % 2 === 1
        ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F7FA' } }
        : { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };

      values.forEach((val, colIdx) => {
        const cell = excelRow.getCell(colIdx + 1);
        cell.value = val;
        cell.fill = stripeFill;
        cell.font = { name: 'Calibri', size: 10.5, color: { argb: 'FF0F172A' } };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colIdx === 0 || colIdx === 3 || colIdx === 9 || colIdx === 10 ? 'center' : 'left'
        };

        // Preserve leading zeroes on phone numbers cleanly as text
        if (colIdx === 4) {
          cell.numFmt = '@';
        }
        // Color highlight for selection status & gender
        if (colIdx === 10) {
          cell.font = {
            name: 'Calibri',
            size: 10.5,
            bold: true,
            color: { argb: isSelected ? 'FF047857' : 'FF64748B' }
          };
        } else if (colIdx === 3) {
          cell.font = {
            name: 'Calibri',
            size: 10.5,
            bold: true,
            color: { argb: val === 'Female' ? 'FFC2410C' : 'FF09305B' }
          };
        }
      });
    });

    // Enable AutoFilter on header row
    sheet.autoFilter = {
      from: 'A4',
      to: `L${Math.max(4, 4 + rows.length)}`
    };

    const filename = `USHERS_Society_OpenDay2026_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Excel export error:', err);
    return res.status(500).json({ success: false, message: 'Failed to generate Excel sheet.' });
  }
});

function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

if (require.main === module) {
  app.listen(PORT, () => {
    const localIp = getLocalIp();
    console.log('====================================================');
    console.log("  USHER'S SOCIETY — OPEN DAY 2026 RECRUITMENT");
    console.log('  Event Date:  Thursday, 10th December 2026');
    console.log('  Recruitment: 60 Ushers (30 Male, 30 Female)');
    console.log(`  Local URL:   http://localhost:${PORT}`);
    console.log(`  Admin URL:   http://localhost:${PORT}/admin`);
    console.log(`  Network URL: http://${localIp}:${PORT}`);
    console.log('====================================================');
  });
}

module.exports = app;
