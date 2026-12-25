import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import crypto from 'crypto';
import { initDb, query, run, get } from './database.js';

const app = express();
const httpServer = createServer(app);

// Configure CORS for Vite client (port 5173 or any origin)
const io = new Server(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PATCH', 'DELETE']
  }
});

app.use(cors());
app.use(express.json());

// Initialize Database
try {
  await initDb();
  console.log('Database initialized successfully.');
} catch (err) {
  console.error('Database initialization failed:', err);
}

// Background Task: Auto-release expired soft-locks every 15 seconds
setInterval(async () => {
  try {
    const nowIso = new Date().toISOString();
    const expiredReservations = await query(
      "SELECT id, resource_id, user_name, urgency FROM reservations WHERE status = 'pending_approval' AND expires_at IS NOT NULL AND expires_at < ?",
      [nowIso]
    );

    for (const exp of expiredReservations) {
      console.log(`[Auto-Release] Expired reservation ${exp.id} for ${exp.user_name}. Freeing resource ${exp.resource_id}`);
      await run("UPDATE reservations SET status = 'cancelled' WHERE id = ?", [exp.id]);
      await run("UPDATE resources SET status = 'available', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [exp.resource_id]);

      const resource = await get('SELECT hospital_id, name FROM resources WHERE id = ?', [exp.resource_id]);
      if (resource) {
        io.emit('resource_status_updated', { hospitalId: resource.hospital_id, reason: 'auto_release_expired' });
        io.emit('reservation_expired', {
          reservationId: exp.id,
          resourceId: exp.resource_id,
          resourceName: resource.name,
          userName: exp.user_name
        });
      }
    }
  } catch (err) {
    console.error('Error during auto-release check:', err.message);
  }
}, 15000);

// REST API Endpoints

// 1. GET /api/hospitals - Retrieve hospitals with count of available/total resources per category
app.get('/api/hospitals', async (req, res) => {
  try {
    const rows = await query(`
      SELECT 
        h.id as hospital_id,
        h.name as hospital_name,
        h.address,
        h.latitude,
        h.longitude,
        h.contact_number,
        h.emergency_hotline,
        h.api_key,
        c.id as category_id,
        c.code as category_code,
        c.name as category_name,
        c.icon as category_icon,
        COUNT(r.id) as total_count,
        SUM(CASE WHEN r.status = 'available' THEN 1 ELSE 0 END) as available_count
      FROM hospitals h
      CROSS JOIN categories c
      LEFT JOIN resources r ON r.hospital_id = h.id AND r.category_id = c.id
      GROUP BY h.id, c.id
    `);

    // Group rows by hospital
    const hospitalsMap = {};
    for (const row of rows) {
      const hid = row.hospital_id;
      if (!hospitalsMap[hid]) {
        hospitalsMap[hid] = {
          id: hid,
          name: row.hospital_name,
          address: row.address,
          latitude: row.latitude,
          longitude: row.longitude,
          contact_number: row.contact_number,
          emergency_hotline: row.emergency_hotline || row.contact_number,
          api_key: row.api_key,
          categories: {}
        };
      }
      hospitalsMap[hid].categories[row.category_code] = {
        id: row.category_id,
        name: row.category_name,
        icon: row.category_icon,
        total: row.total_count,
        available: row.available_count || 0
      };
    }

    res.json(Object.values(hospitalsMap));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// 2. GET /api/hospitals/:id/resources - Get detailed list of resources for a hospital
app.get('/api/hospitals/:id/resources', async (req, res) => {
  const { id } = req.params;
  try {
    const resources = await query(`
      SELECT 
        r.id,
        r.hospital_id,
        r.name,
        r.status,
        r.attributes,
        r.updated_at,
        c.name as category_name,
        c.code as category_code,
        c.icon as category_icon
      FROM resources r
      JOIN categories c ON r.category_id = c.id
      WHERE r.hospital_id = ?
      ORDER BY 
        CASE c.code 
          WHEN 'emergency_bed' THEN 1 
          WHEN 'icu_bed' THEN 2 
          WHEN 'general_bed' THEN 3 
          ELSE 4 
        END, r.name ASC
    `, [id]);

    const formatted = resources.map(resItem => ({
      ...resItem,
      attributes: resItem.attributes ? JSON.parse(resItem.attributes) : {}
    }));

    res.json(formatted);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// 3. GET /api/categories - Lists all categories
app.get('/api/categories', async (req, res) => {
  try {
    const categories = await query('SELECT * FROM categories ORDER BY code');
    res.json(categories);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// 4. POST /api/reservations - Request a reservation (Supports Emergency SOS, Bed & Doctor OPD)
app.post('/api/reservations', async (req, res) => {
  const { resourceId, userName, userContact, patientAge, reason, urgency = 'normal' } = req.body;

  if (!resourceId || !userName || !userContact) {
    return res.status(400).json({ error: 'Missing required parameters: resourceId, userName, userContact' });
  }

  try {
    // Check if resource exists and is available
    const resource = await get('SELECT * FROM resources WHERE id = ?', [resourceId]);
    if (!resource) {
      return res.status(404).json({ error: 'Resource not found' });
    }

    if (resource.status !== 'available') {
      return res.status(400).json({ error: `Resource is currently ${resource.status}` });
    }

    const reservationId = crypto.randomUUID();
    // Soft lock: 20 minutes for Emergency SOS, 15 minutes for regular
    const lockMinutes = urgency === 'emergency_sos' ? 20 : 15;
    const expiresAt = new Date(Date.now() + lockMinutes * 60 * 1000).toISOString();

    const category = await get('SELECT code, name FROM categories WHERE id = ?', [resource.category_id]);
    const hospital = await get('SELECT name, contact_number, emergency_hotline, address FROM hospitals WHERE id = ?', [resource.hospital_id]);

    // Generate readable token number
    const prefix = urgency === 'emergency_sos' ? 'SOS' : 
                   category.code === 'emergency_bed' ? 'ER' :
                   category.code === 'icu_bed' ? 'ICU' :
                   category.code === 'opd_appointment' ? 'OPD' : 'BED';
    const randDigits = Math.floor(1000 + Math.random() * 9000);
    const tokenNumber = `${prefix}-${randDigits}`;

    // Soft lock the resource
    await run('UPDATE resources SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', ['reserved', resourceId]);
    await run(`
      INSERT INTO reservations (id, resource_id, user_name, user_contact, patient_age, urgency, reason, token_number, status, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [reservationId, resourceId, userName, userContact, patientAge || null, urgency, reason || '', tokenNumber, 'pending_approval', expiresAt]);

    const broadcastPayload = {
      reservationId,
      resourceId,
      resourceName: resource.name,
      hospitalId: resource.hospital_id,
      hospitalName: hospital.name,
      emergencyHotline: hospital.emergency_hotline,
      categoryCode: category.code,
      categoryName: category.name,
      userName,
      userContact,
      patientAge,
      urgency,
      reason,
      tokenNumber,
      status: 'pending_approval',
      expiresAt,
      createdAt: new Date().toISOString()
    };

    // Broadcast live event to all clients & admins
    io.emit('resource_status_updated', { hospitalId: resource.hospital_id });
    io.emit('new_reservation_request', broadcastPayload);

    res.status(201).json({
      message: urgency === 'emergency_sos' ? 'EMERGENCY BED HELD (Pending Hospital Acknowledgment)' : 'Reservation request submitted successfully',
      reservationId,
      tokenNumber,
      expiresAt,
      urgency,
      hospitalName: hospital.name,
      resourceName: resource.name,
      categoryName: category.name
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create reservation' });
  }
});

// 5. GET /api/reservations - Fetch active reservation requests with full context
app.get('/api/reservations', async (req, res) => {
  try {
    const reservations = await query(`
      SELECT 
        res.id as reservation_id,
        res.user_name,
        res.user_contact,
        res.patient_age,
        res.urgency,
        res.reason,
        res.token_number,
        res.status as reservation_status,
        res.expires_at,
        res.created_at,
        r.id as resource_id,
        r.name as resource_name,
        r.attributes as resource_attributes,
        h.id as hospital_id,
        h.name as hospital_name,
        h.emergency_hotline,
        c.name as category_name,
        c.code as category_code
      FROM reservations res
      JOIN resources r ON res.resource_id = r.id
      JOIN hospitals h ON r.hospital_id = h.id
      JOIN categories c ON r.category_id = c.id
      WHERE res.status = 'pending_approval'
      ORDER BY 
        CASE res.urgency WHEN 'emergency_sos' THEN 1 ELSE 2 END,
        res.created_at DESC
    `);

    const parsed = reservations.map(r => ({
      ...r,
      resource_attributes: r.resource_attributes ? JSON.parse(r.resource_attributes) : {}
    }));

    res.json(parsed);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// 6. POST /api/reservations/:id/approve - Approve reservation
app.post('/api/reservations/:id/approve', async (req, res) => {
  const { id } = req.params;
  try {
    const reservation = await get('SELECT * FROM reservations WHERE id = ?', [id]);
    if (!reservation) {
      return res.status(404).json({ error: 'Reservation not found' });
    }

    if (reservation.status !== 'pending_approval') {
      return res.status(400).json({ error: `Reservation is already ${reservation.status}` });
    }

    // Confirm booking permanently (removes expiration timer)
    await run('UPDATE reservations SET status = ?, expires_at = NULL WHERE id = ?', ['confirmed', id]);
    await run('UPDATE resources SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', ['reserved', reservation.resource_id]);

    const resource = await get('SELECT hospital_id, name FROM resources WHERE id = ?', [reservation.resource_id]);

    io.emit('resource_status_updated', { hospitalId: resource.hospital_id });
    io.emit('reservation_approved', {
      reservationId: id,
      resourceId: reservation.resource_id,
      tokenNumber: reservation.token_number,
      resourceName: resource.name,
      userName: reservation.user_name
    });

    res.json({ message: 'Reservation approved and confirmed successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to approve reservation' });
  }
});

// 7. POST /api/reservations/:id/decline - Decline reservation with reason
app.post('/api/reservations/:id/decline', async (req, res) => {
  const { id } = req.params;
  const { reason = 'No clinical capacity at this time' } = req.body || {};

  try {
    const reservation = await get('SELECT * FROM reservations WHERE id = ?', [id]);
    if (!reservation) {
      return res.status(404).json({ error: 'Reservation not found' });
    }

    if (reservation.status !== 'pending_approval') {
      return res.status(400).json({ error: `Reservation is already ${reservation.status}` });
    }

    await run('UPDATE reservations SET status = ?, expires_at = NULL WHERE id = ?', ['cancelled', id]);
    await run('UPDATE resources SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', ['available', reservation.resource_id]);

    const resource = await get('SELECT hospital_id, name FROM resources WHERE id = ?', [reservation.resource_id]);

    io.emit('resource_status_updated', { hospitalId: resource.hospital_id });
    io.emit('reservation_declined', {
      reservationId: id,
      resourceId: reservation.resource_id,
      tokenNumber: reservation.token_number,
      reason
    });

    res.json({ message: 'Reservation declined and bed freed for new requests' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to decline reservation' });
  }
});

// 8. POST /api/resources/sync - Secure EHR/HIS Ingestion Endpoint
app.post('/api/resources/sync', async (req, res) => {
  const { hospitalId, resourceName, status, attributes, apiKey } = req.body;

  if (!hospitalId || !resourceName || !status) {
    return res.status(400).json({ error: 'Missing required parameters: hospitalId, resourceName, status' });
  }

  const validStatuses = ['available', 'reserved', 'occupied', 'maintenance'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
  }

  try {
    // Check API Key security (if provided via header or body, or allow sandbox test)
    const headerApiKey = req.headers['x-api-key'] || apiKey;
    const hospital = await get('SELECT * FROM hospitals WHERE id = ?', [hospitalId]);
    if (!hospital) {
      return res.status(404).json({ error: 'Hospital not found' });
    }

    // If apiKey is provided, verify it
    if (headerApiKey && hospital.api_key && headerApiKey !== hospital.api_key) {
      return res.status(401).json({ error: 'Unauthorized: Invalid API key for this hospital' });
    }

    // Find target resource
    const resource = await get(
      'SELECT * FROM resources WHERE hospital_id = ? AND name = ?',
      [hospitalId, resourceName]
    );

    if (!resource) {
      return res.status(404).json({ error: `Resource "${resourceName}" not found at ${hospital.name}` });
    }

    // Merge attributes
    const existingAttrs = resource.attributes ? JSON.parse(resource.attributes) : {};
    const mergedAttributes = attributes ? JSON.stringify({ ...existingAttrs, ...attributes }) : resource.attributes;

    await run(
      'UPDATE resources SET status = ?, attributes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [status, mergedAttributes, resource.id]
    );

    // If hospital marks bed occupied or maintenance, cancel any pending soft-locks
    if (status !== 'available' && status !== 'reserved') {
      await run(
        "UPDATE reservations SET status = 'cancelled' WHERE resource_id = ? AND status = 'pending_approval'",
        [resource.id]
      );
    }

    // Broadcast update across WebSocket cluster
    io.emit('resource_status_updated', {
      hospitalId,
      resourceName,
      status,
      timestamp: new Date().toISOString()
    });

    res.json({
      message: 'Resource telemetry synchronized successfully',
      resourceId: resource.id,
      hospitalName: hospital.name,
      resourceName,
      updatedStatus: status,
      attributes: mergedAttributes ? JSON.parse(mergedAttributes) : {}
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Telemetry sync failed' });
  }
});

// 9. POST /api/resources/batch-sync - Bulk Telemetry Simulation (Discharges & Admissions)
app.post('/api/resources/batch-sync', async (req, res) => {
  const { hospitalId, updates } = req.body;

  if (!hospitalId || !Array.isArray(updates) || updates.length === 0) {
    return res.status(400).json({ error: 'Invalid batch updates payload' });
  }

  try {
    const results = [];
    for (const item of updates) {
      const resource = await get('SELECT id, attributes FROM resources WHERE hospital_id = ? AND name = ?', [hospitalId, item.resourceName]);
      if (resource) {
        await run('UPDATE resources SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [item.status, resource.id]);
        results.push({ name: item.resourceName, status: item.status, success: true });
      }
    }

    io.emit('resource_status_updated', { hospitalId, batch: true });

    res.json({
      message: `Batch synchronized ${results.length} resources`,
      results
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Batch telemetry failed' });
  }
});

// 10. GET /api/stats - Global System Health & Bed Capacity Summary
app.get('/api/stats', async (req, res) => {
  try {
    const stats = await query(`
      SELECT 
        c.code,
        c.name,
        COUNT(r.id) as total,
        SUM(CASE WHEN r.status = 'available' THEN 1 ELSE 0 END) as available,
        SUM(CASE WHEN r.status = 'reserved' THEN 1 ELSE 0 END) as reserved,
        SUM(CASE WHEN r.status = 'occupied' THEN 1 ELSE 0 END) as occupied
      FROM categories c
      LEFT JOIN resources r ON r.category_id = c.id
      GROUP BY c.id
    `);

    const hospitalCount = await get('SELECT COUNT(*) as count FROM hospitals');
    const pendingReservations = await get("SELECT COUNT(*) as count FROM reservations WHERE status = 'pending_approval'");

    res.json({
      totalHospitals: hospitalCount.count,
      pendingRequests: pendingReservations.count,
      categoryStats: stats
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// WebSocket Server Event Handling
io.on('connection', (socket) => {
  console.log('[Socket.io] Client connected:', socket.id);

  socket.on('disconnect', () => {
    console.log('[Socket.io] Client disconnected:', socket.id);
  });
});

// Start the Server
const PORT = process.env.PORT || 3001;
if (process.env.NODE_ENV !== 'test') {
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
  });
}

export { app, httpServer, io };
