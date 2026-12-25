import sqlite3 from 'sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dbPath = path.resolve(__dirname, '../../database.sqlite');

const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error connecting to SQLite database:', err.message);
  } else {
    console.log('Connected to the SQLite database.');
  }
});

// Promisify database operations for cleaner async/await code
export const query = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
};

export const run = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
};

export const get = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

// Initialize database schema
export async function initDb() {
  await run(`PRAGMA foreign_keys = ON;`);

  // Hospitals Table
  await run(`
    CREATE TABLE IF NOT EXISTS hospitals (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      contact_number TEXT,
      emergency_hotline TEXT,
      api_key TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Categories Table
  await run(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT UNIQUE NOT NULL,
      description TEXT,
      icon TEXT
    )
  `);

  // Resources Table
  await run(`
    CREATE TABLE IF NOT EXISTS resources (
      id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT CHECK(status IN ('available', 'reserved', 'occupied', 'maintenance')) DEFAULT 'available',
      attributes TEXT, -- JSON String with ward, floor, ventilator, oxygen, doctor, fee, etc.
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    )
  `);

  // Reservations Table
  await run(`
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY,
      resource_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_contact TEXT NOT NULL,
      patient_age INTEGER,
      urgency TEXT CHECK(urgency IN ('normal', 'emergency_sos')) DEFAULT 'normal',
      reason TEXT,
      token_number TEXT,
      status TEXT CHECK(status IN ('pending_approval', 'confirmed', 'cancelled', 'completed')) DEFAULT 'pending_approval',
      reserved_at TEXT DEFAULT CURRENT_TIMESTAMP,
      expires_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
    )
  `);

  // Seed Data if empty or if emergency_bed category is missing
  const emergencyCategory = await get(`SELECT id FROM categories WHERE code = 'emergency_bed'`);
  if (!emergencyCategory) {
    console.log('Seeding / Re-seeding comprehensive database with Emergency, ICU, General Beds, and OPD slots...');
    
    // Clear old tables for fresh comprehensive dataset
    await run(`DELETE FROM reservations`);
    await run(`DELETE FROM resources`);
    await run(`DELETE FROM hospitals`);
    await run(`DELETE FROM categories`);

    // 1. Seed Categories
    const catEmergencyId = crypto.randomUUID();
    const catIcuId = crypto.randomUUID();
    const catGeneralId = crypto.randomUUID();
    const catOpdId = crypto.randomUUID();

    await run(`
      INSERT INTO categories (id, name, code, description, icon) VALUES
      (?, 'Emergency Bay', 'emergency_bed', 'Trauma and immediate resuscitation bays with emergency monitoring', 'AlertCircle'),
      (?, 'ICU Bed', 'icu_bed', 'Intensive Care Unit bed equipped with ventilators and critical life-support tools', 'Activity'),
      (?, 'General Bed', 'general_bed', 'Standard ward and semi-private recovery beds for inpatient admission', 'Bed'),
      (?, 'OPD Appointment', 'opd_appointment', 'Outpatient Department doctor consultation slot with specialist token', 'Stethoscope')
    `, [catEmergencyId, catIcuId, catGeneralId, catOpdId]);

    // 2. Seed 4 Top Tier Hospitals with realistic geographical coordinates and API Keys
    const hosp1Id = crypto.randomUUID();
    const hosp2Id = crypto.randomUUID();
    const hosp3Id = crypto.randomUUID();
    const hosp4Id = crypto.randomUUID();

    await run(`
      INSERT INTO hospitals (id, name, address, latitude, longitude, contact_number, emergency_hotline, api_key) VALUES
      (?, 'Apollo City Central Hospital', '124 Medical Center Blvd, Downtown', 40.7128, -74.0060, '+1 (555) 019-2834', '+1 (555) 911-0001', 'key_apollo_c198a'),
      (?, 'St. Jude Super Specialty Hospital', '456 Mercy Way, Westside', 40.7306, -73.9352, '+1 (555) 014-9876', '+1 (555) 911-0002', 'key_stjude_m774b'),
      (?, 'Metro Health Trauma & Care Center', '789 Plaza Rd, Northside', 40.6782, -73.9442, '+1 (555) 016-5432', '+1 (555) 911-0003', 'key_metro_t991c'),
      (?, 'Grace Children & Mother Care Clinic', '32 Hope St, Greenfield', 40.7589, -73.9851, '+1 (555) 018-7721', '+1 (555) 911-0004', 'key_grace_g223d')
    `, [hosp1Id, hosp2Id, hosp3Id, hosp4Id]);

    // Helper function to insert resources
    const addResource = async (hospitalId, categoryId, name, status, attributes) => {
      await run(`
        INSERT INTO resources (id, hospital_id, category_id, name, status, attributes)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [crypto.randomUUID(), hospitalId, categoryId, name, status, JSON.stringify(attributes)]);
    };

    // --- HOSPITAL 1: Apollo City Central ---
    // Emergency Bays
    await addResource(hosp1Id, catEmergencyId, 'ER Trauma Bay 01', 'available', {
      triage_level: 'Level 1 Critical',
      ventilator: true,
      defibrillator: true,
      doctor_on_duty: 'Dr. Marcus Vance (ER Trauma Lead)',
      floor: 'Ground Floor ER Wing'
    });
    await addResource(hosp1Id, catEmergencyId, 'ER Rapid Bay 02', 'occupied', {
      triage_level: 'Level 2 Acute',
      ventilator: false,
      oxygen_equipped: true,
      floor: 'Ground Floor ER Wing'
    });
    // ICU Beds
    await addResource(hosp1Id, catIcuId, 'ICU Pod A-1', 'available', {
      icu_type: 'Cardiac Intensive Care (CCU)',
      ventilator: true,
      oxygen_supply: 'Central High Flow',
      dialysis_compatible: true,
      nurse_ratio: '1:1',
      daily_rate: '$1,200/day'
    });
    await addResource(hosp1Id, catIcuId, 'ICU Pod A-2', 'occupied', {
      icu_type: 'Neuro ICU',
      ventilator: true,
      oxygen_supply: 'Central High Flow',
      nurse_ratio: '1:1',
      daily_rate: '$1,200/day'
    });
    await addResource(hosp1Id, catIcuId, 'ICU Pod A-3', 'available', {
      icu_type: 'Medical ICU',
      ventilator: false,
      oxygen_supply: 'Wall Oxygen 15L',
      nurse_ratio: '1:2',
      daily_rate: '$950/day'
    });
    // General Beds
    await addResource(hosp1Id, catGeneralId, 'Bed G-101 (Ward A)', 'available', {
      ward_type: 'Semi-Private Room',
      floor: '2nd Floor',
      room_number: '204',
      oxygen_port: true,
      daily_rate: '$280/day'
    });
    await addResource(hosp1Id, catGeneralId, 'Bed G-102 (Ward A)', 'available', {
      ward_type: 'General Ward Shared',
      floor: '2nd Floor',
      room_number: '205',
      oxygen_port: true,
      daily_rate: '$150/day'
    });
    await addResource(hosp1Id, catGeneralId, 'Bed G-103 (Ward B)', 'occupied', {
      ward_type: 'General Ward Shared',
      floor: '2nd Floor',
      room_number: '206',
      oxygen_port: false,
      daily_rate: '$150/day'
    });
    await addResource(hosp1Id, catGeneralId, 'Bed G-104 (Deluxe Suite)', 'available', {
      ward_type: 'Private Deluxe Suite',
      floor: '4th Floor VIP Wing',
      room_number: '412',
      amenities: 'TV, Attendant Sofa, Private Bath',
      oxygen_port: true,
      daily_rate: '$550/day'
    });
    // OPD Appointments
    await addResource(hosp1Id, catOpdId, 'Dr. Sarah Connor - Slot 10:00 AM', 'available', {
      doctor_name: 'Dr. Sarah Connor',
      specialty: 'Cardiology',
      qualification: 'MD, FACC (Harvard Fellow)',
      experience: '16 years',
      time_slot: '10:00 AM - 10:30 AM',
      cabin: 'OPD Suite 102',
      consultation_fee: '$80'
    });
    await addResource(hosp1Id, catOpdId, 'Dr. Sarah Connor - Slot 11:30 AM', 'available', {
      doctor_name: 'Dr. Sarah Connor',
      specialty: 'Cardiology',
      qualification: 'MD, FACC',
      time_slot: '11:30 AM - 12:00 PM',
      cabin: 'OPD Suite 102',
      consultation_fee: '$80'
    });
    await addResource(hosp1Id, catOpdId, 'Dr. Robert Chen - Slot 02:00 PM', 'available', {
      doctor_name: 'Dr. Robert Chen',
      specialty: 'Neurology & Stroke Care',
      qualification: 'MD, PhD Neurologist',
      time_slot: '02:00 PM - 02:30 PM',
      cabin: 'OPD Suite 208',
      consultation_fee: '$90'
    });

    // --- HOSPITAL 2: St. Jude Super Specialty ---
    // Emergency Bays
    await addResource(hosp2Id, catEmergencyId, 'ER Resus Unit 01', 'available', {
      triage_level: 'Level 1 Resuscitation',
      ventilator: true,
      oxygen_equipped: true,
      floor: 'West Trauma Wing'
    });
    // ICU Beds
    await addResource(hosp2Id, catIcuId, 'ICU Bed W-401', 'available', {
      icu_type: 'Surgical ICU (SICU)',
      ventilator: true,
      dialysis_compatible: true,
      nurse_ratio: '1:1',
      daily_rate: '$1,350/day'
    });
    await addResource(hosp2Id, catIcuId, 'ICU Bed W-402', 'available', {
      icu_type: 'Surgical ICU (SICU)',
      ventilator: true,
      dialysis_compatible: false,
      nurse_ratio: '1:1',
      daily_rate: '$1,200/day'
    });
    // General Beds
    await addResource(hosp2Id, catGeneralId, 'Bed G-301 (Ortho Wing)', 'available', {
      ward_type: 'Semi-Private Orthopedic Ward',
      floor: '3rd Floor',
      room_number: '310',
      daily_rate: '$240/day'
    });
    await addResource(hosp2Id, catGeneralId, 'Bed G-302 (Ortho Wing)', 'occupied', {
      ward_type: 'Semi-Private Orthopedic Ward',
      floor: '3rd Floor',
      room_number: '311',
      daily_rate: '$240/day'
    });
    // OPD Appointments
    await addResource(hosp2Id, catOpdId, 'Dr. Elena Rostova - Slot 09:30 AM', 'available', {
      doctor_name: 'Dr. Elena Rostova',
      specialty: 'Orthopedics & Joint Replacement',
      qualification: 'MS Ortho, MCh',
      time_slot: '09:30 AM - 10:00 AM',
      cabin: 'Cabin 304',
      consultation_fee: '$75'
    });
    await addResource(hosp2Id, catOpdId, 'Dr. Alan Grant - Slot 11:00 AM', 'available', {
      doctor_name: 'Dr. Alan Grant',
      specialty: 'General Internal Medicine',
      qualification: 'MD Internal Medicine',
      time_slot: '11:00 AM - 11:30 AM',
      cabin: 'Cabin 108',
      consultation_fee: '$50'
    });

    // --- HOSPITAL 3: Metro Health Trauma & Care ---
    // Emergency Bays
    await addResource(hosp3Id, catEmergencyId, 'Trauma Bed T-01', 'available', {
      triage_level: 'Level 1 Critical Trauma',
      ventilator: true,
      portable_ultrasound: true,
      floor: 'ER Ground Bay 1'
    });
    await addResource(hosp3Id, catEmergencyId, 'Trauma Bed T-02', 'available', {
      triage_level: 'Level 2 Urgent',
      ventilator: false,
      floor: 'ER Ground Bay 2'
    });
    // ICU Beds
    await addResource(hosp3Id, catIcuId, 'ICU Pod 601', 'available', {
      icu_type: 'Trauma & Burns ICU',
      ventilator: true,
      oxygen_supply: 'Central',
      nurse_ratio: '1:1',
      daily_rate: '$1,100/day'
    });
    await addResource(hosp3Id, catIcuId, 'ICU Pod 602', 'maintenance', {
      icu_type: 'General Medical ICU',
      ventilator: false,
      daily_rate: '$900/day'
    });
    // General Beds
    await addResource(hosp3Id, catGeneralId, 'Bed G-501', 'available', {
      ward_type: 'General Ward',
      floor: '1st Floor',
      room_number: '101',
      daily_rate: '$130/day'
    });
    // OPD Appointments
    await addResource(hosp3Id, catOpdId, 'Dr. Maya Patel - Slot 03:00 PM', 'available', {
      doctor_name: 'Dr. Maya Patel',
      specialty: 'Pulmonology & Chest Specialist',
      qualification: 'MD, FCCP (Respiratory Care)',
      time_slot: '03:00 PM - 03:30 PM',
      cabin: 'Pulmonary Clinic 12',
      consultation_fee: '$85'
    });

    // --- HOSPITAL 4: Grace Children & Mother Care ---
    // Emergency Bays
    await addResource(hosp4Id, catEmergencyId, 'Pediatric ER Bay P-1', 'available', {
      triage_level: 'Pediatric Resuscitation',
      ventilator: true,
      pediatric_specialized: true,
      floor: '1st Floor Children Wing'
    });
    // ICU Beds
    await addResource(hosp4Id, catIcuId, 'NICU Incubator Bed 01', 'available', {
      icu_type: 'Neonatal Intensive Care (NICU)',
      ventilator: true,
      phototherapy: true,
      nurse_ratio: '1:1',
      daily_rate: '$1,400/day'
    });
    await addResource(hosp4Id, catIcuId, 'PICU Bed 02', 'occupied', {
      icu_type: 'Pediatric Intensive Care (PICU)',
      ventilator: true,
      nurse_ratio: '1:1',
      daily_rate: '$1,250/day'
    });
    // General Beds
    await addResource(hosp4Id, catGeneralId, 'Bed Mat-101', 'available', {
      ward_type: 'Maternity Recovery Suite',
      floor: '2nd Floor',
      room_number: '215',
      daily_rate: '$290/day'
    });
    // OPD Appointments
    await addResource(hosp4Id, catOpdId, 'Dr. Emily Watson - Slot 10:15 AM', 'available', {
      doctor_name: 'Dr. Emily Watson',
      specialty: 'Pediatrics & Child Health',
      qualification: 'MD, FAAP Pediatrician',
      time_slot: '10:15 AM - 10:45 AM',
      cabin: 'Pediatric Suite 01',
      consultation_fee: '$70'
    });

    console.log('Comprehensive database seeded successfully!');
  }
}

export default db;
