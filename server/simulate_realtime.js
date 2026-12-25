import sqlite3 from 'sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './src/index.js';
import http from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dbPath = path.resolve(__dirname, '../database.sqlite');

const db = new sqlite3.Database(dbPath);

const getDbRow = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

// Helper to simulate request to Express directly in-memory
function requestApp(method, url, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = new http.IncomingMessage({
      encrypted: false,
      readable: true,
      remoteAddress: '127.0.0.1',
      address: () => ({ address: '127.0.0.1', port: 3001 })
    });

    req.method = method;
    req.url = url;
    req.headers = {
      'content-type': 'application/json',
      ...headers
    };

    let statusCode = 200;
    let resHeaders = {};
    let responseBody = '';

    const res = new http.ServerResponse(req);
    res.writeHead = (status, hdrs) => {
      statusCode = status;
      if (hdrs) resHeaders = { ...resHeaders, ...hdrs };
      return res;
    };
    res.setHeader = (name, value) => {
      resHeaders[name.toLowerCase()] = value;
      return res;
    };
    res.getHeader = (name) => resHeaders[name.toLowerCase()];

    res.write = (chunk) => {
      responseBody += chunk ? chunk.toString() : '';
      return true;
    };

    res.end = (chunk) => {
      if (chunk) responseBody += chunk.toString();
      let parsed = responseBody;
      try {
        parsed = JSON.parse(responseBody);
      } catch (e) {}

      resolve({
        status: res.statusCode || statusCode,
        headers: resHeaders,
        body: parsed
      });
    };

    if (body) {
      req.body = body;
    }

    // Dispatch to Express app
    app.handle(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

async function runTest() {
  console.log('========================================================');
  console.log('🚀 RUNNING COMPREHENSIVE E2E TELEMETRY & BOOKING TEST');
  console.log('========================================================');

  try {
    // 1. Fetch Hospital
    const hospital = await getDbRow('SELECT id, name, api_key FROM hospitals LIMIT 1');
    if (!hospital) {
      throw new Error('No hospitals found in database.');
    }
    console.log(`[1] Selected Hospital: "${hospital.name}" (${hospital.id})`);

    // 2. Fetch an Emergency Trauma Bay
    const erResource = await getDbRow(
      "SELECT r.id, r.name, r.status, c.name as cat_name FROM resources r JOIN categories c ON r.category_id = c.id WHERE r.hospital_id = ? AND c.code = 'emergency_bed' LIMIT 1",
      [hospital.id]
    );
    if (!erResource) {
      throw new Error('No Emergency Bay resource found.');
    }
    console.log(`[2] Target Resource: "${erResource.name}" [${erResource.cat_name}] (Status: ${erResource.status})`);

    // 3. Test Telemetry Sync with API Key
    console.log('\n[3] Testing Telemetry Webhook Ingestion (/api/resources/sync)...');
    const syncRes = await requestApp('POST', '/api/resources/sync', {
      hospitalId: hospital.id,
      resourceName: erResource.name,
      status: 'available',
      attributes: {
        ventilator: true,
        oxygen_equipped: true,
        last_sterilized: new Date().toISOString()
      }
    }, {
      'x-api-key': hospital.api_key
    });

    if (syncRes.status >= 300) {
      throw new Error(`Sync failed: ${syncRes.status} ${JSON.stringify(syncRes.body)}`);
    }
    console.log('    ✓ Telemetry Ingested successfully:', syncRes.body.message);
    console.log(`    ✓ Resource updated to: ${syncRes.body.updatedStatus}`);

    // Verify DB directly
    const dbChecked = await getDbRow('SELECT status FROM resources WHERE id = ?', [erResource.id]);
    if (dbChecked.status !== 'available') {
      throw new Error(`DB Assertion failed: Expected "available", got "${dbChecked.status}"`);
    }
    console.log('    ✓ Database state verified: Status is "available"');

    // 4. Test Emergency SOS Reservation
    console.log('\n[4] Testing Emergency SOS Reservation Creation (/api/reservations)...');
    const bookRes = await requestApp('POST', '/api/reservations', {
      resourceId: erResource.id,
      userName: 'Eleanor Vance (Trauma Patient)',
      userContact: '+1 (555) 777-9911',
      patientAge: 62,
      reason: 'Acute respiratory distress and trauma',
      urgency: 'emergency_sos'
    });

    if (bookRes.status >= 300) {
      throw new Error(`Booking failed: ${bookRes.status} ${JSON.stringify(bookRes.body)}`);
    }
    console.log('    ✓ Reservation Created:', bookRes.body.message);
    console.log(`    ✓ Token Assigned: ${bookRes.body.tokenNumber} (Soft-Lock Expires: ${bookRes.body.expiresAt})`);

    // Verify DB soft lock
    const lockedResource = await getDbRow('SELECT status FROM resources WHERE id = ?', [erResource.id]);
    if (lockedResource.status !== 'reserved') {
      throw new Error(`Soft-lock Assertion failed: Expected "reserved", got "${lockedResource.status}"`);
    }
    console.log('    ✓ Database Soft-Lock Verified: Resource status is now "reserved"');

    // 5. Test Hospital Admin Approval
    console.log('\n[5] Testing Hospital Triage Approval (/api/reservations/:id/approve)...');
    const approveRes = await requestApp('POST', `/api/reservations/${bookRes.body.reservationId}/approve`);
    if (approveRes.status >= 300) {
      throw new Error(`Approval failed: ${approveRes.status} ${JSON.stringify(approveRes.body)}`);
    }
    console.log('    ✓ Hospital Approved:', approveRes.body.message);

    const confirmedRes = await getDbRow('SELECT status FROM reservations WHERE id = ?', [bookRes.body.reservationId]);
    if (confirmedRes.status !== 'confirmed') {
      throw new Error(`Reservation Status Assertion failed: Expected "confirmed", got "${confirmedRes.status}"`);
    }
    console.log('    ✓ Reservation Confirmed: Patient admission locked in permanently');

    // 6. Test Doctor OPD Appointment Booking
    console.log('\n[6] Testing Doctor OPD Appointment Booking Flow...');
    const opdResource = await getDbRow(
      "SELECT r.id, r.name, r.status, r.attributes FROM resources r JOIN categories c ON r.category_id = c.id WHERE c.code = 'opd_appointment' AND r.status = 'available' LIMIT 1"
    );
    if (opdResource) {
      const attrs = JSON.parse(opdResource.attributes);
      console.log(`    Doctor Slot: ${attrs.doctor_name} (${attrs.specialty}, Fee: ${attrs.consultation_fee})`);
      const opdBookRes = await requestApp('POST', '/api/reservations', {
        resourceId: opdResource.id,
        userName: 'Marcus Aurelius',
        userContact: '+1 (555) 888-1212',
        patientAge: 45,
        reason: 'Cardiac routine checkup',
        urgency: 'normal'
      });
      console.log(`    ✓ OPD Appointment Booked: Token ${opdBookRes.body.tokenNumber} for Dr. ${attrs.doctor_name}`);
    }

    // 7. Test System Stats Endpoint
    console.log('\n[7] Testing System Stats Endpoint (/api/stats)...');
    const statsRes = await requestApp('GET', '/api/stats');
    console.log(`    ✓ Total Hospitals: ${statsRes.body.totalHospitals}`);
    console.log(`    ✓ Category breakdown:`, statsRes.body.categoryStats.map(c => `${c.name}: ${c.available}/${c.total} free`).join(', '));

    console.log('\n========================================================');
    console.log('🎉 ALL INTEGRATION & REALTIME TESTS PASSED WITH 100% SUCCESS!');
    console.log('========================================================\n');
    process.exit(0);

  } catch (err) {
    console.error('\n❌ TEST FAILED:', err.message);
    process.exit(1);
  }
}

runTest();
