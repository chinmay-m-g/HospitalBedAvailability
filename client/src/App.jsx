import React, { useState, useEffect, useMemo, useRef } from 'react';
import { io } from 'socket.io-client';
import { 
  Building2, Search, Activity, User, Phone, CheckCircle2, 
  XCircle, Clock, Send, ShieldAlert, AlertTriangle, Code, 
  Terminal, ShieldCheck, HelpCircle, RefreshCw, AlertCircle,
  Stethoscope, Bed, HeartPulse, Zap, Volume2, VolumeX,
  MapPin, ExternalLink, QrCode, Filter, Sparkles, Siren
} from 'lucide-react';

const SOCKET_URL = 'http://localhost:3001';
const API_URL = 'http://localhost:3001/api';

// Audio chime generator using Web Audio API for admin alert
function playAlertChime(isEmergency = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = isEmergency ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(isEmergency ? 880 : 587.33, ctx.currentTime); // A5 or D5
    if (isEmergency) {
      osc.frequency.exponentialRampToValueAtTime(1200, ctx.currentTime + 0.15);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.3);
    } else {
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.2);
    }

    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.45);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch (err) {
    // Audio context may be restricted by browser until user gesture
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState('public'); // 'public', 'admin', 'api-sync'
  const [isEmergencyMode, setIsEmergencyMode] = useState(false);
  const [hospitals, setHospitals] = useState([]);
  const [categories, setCategories] = useState([]);
  const [systemStats, setSystemStats] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState('all');
  const [onlyVentilators, setOnlyVentilators] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [activeHospital, setActiveHospital] = useState(null);
  const [resources, setResources] = useState([]);

  // Admin and Reservations state
  const [adminReservations, setAdminReservations] = useState([]);
  const [myReservations, setMyReservations] = useState(() => {
    try {
      const saved = localStorage.getItem('aurabed_bookings');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Modals & Forms
  const [bookingModal, setBookingModal] = useState({ open: false, resource: null, isEmergency: false });
  const [bookingForm, setBookingForm] = useState({
    userName: '',
    userContact: '',
    patientAge: '',
    reason: '',
    urgency: 'normal'
  });

  // Decline Modal
  const [declineModal, setDeclineModal] = useState({ open: false, reservationId: null, reason: '' });

  // API Simulator state
  const [apiSyncForm, setApiSyncForm] = useState({
    hospitalId: '',
    resourceName: 'ER Trauma Bay 01',
    status: 'available',
    apiKey: 'key_apollo_c198a',
    attributes: '{\n  "ventilator": true,\n  "oxygen_equipped": true\n}'
  });
  const [apiLogs, setApiLogs] = useState([]);

  // Toast notifications & Mesh status
  const [toasts, setToasts] = useState([]);
  const [meshLatency, setMeshLatency] = useState(14);
  const [lastSyncTime, setLastSyncTime] = useState('Just now');

  const addToast = (message, type = 'info', title = '') => {
    const id = crypto.randomUUID();
    setToasts(prev => [...prev, { id, message, type, title }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 5500);
  };

  // Socket Connection and live event subscriptions
  useEffect(() => {
    const socket = io(SOCKET_URL);

    socket.on('connect', () => {
      setMeshLatency(Math.floor(10 + Math.random() * 8));
      setLastSyncTime('Just now');
    });

    socket.on('resource_status_updated', (data) => {
      fetchHospitals();
      fetchSystemStats();
      if (activeHospital && activeHospital.id === data.hospitalId) {
        fetchResources(activeHospital.id);
      }
      setLastSyncTime(new Date().toLocaleTimeString());
      addToast(`Real-time update: Resource telemetry synchronized!`, 'info', 'Central Mesh Sync');
    });

    socket.on('new_reservation_request', (payload) => {
      fetchAdminReservations();
      if (soundEnabled) {
        playAlertChime(payload.urgency === 'emergency_sos');
      }
      const isSos = payload.urgency === 'emergency_sos';
      addToast(
        `${isSos ? '🚨 EMERGENCY SOS' : 'New Booking'}: ${payload.userName} requested ${payload.resourceName} (${payload.tokenNumber})`,
        isSos ? 'error' : 'info',
        payload.hospitalName
      );
    });

    socket.on('reservation_approved', (data) => {
      updateLocalBookingStatus(data.reservationId, 'confirmed');
      fetchAdminReservations();
      fetchHospitals();
      if (activeHospital) fetchResources(activeHospital.id);
      addToast(`Reservation ${data.tokenNumber || ''} CONFIRMED by hospital!`, 'success', 'Bed Locked');
    });

    socket.on('reservation_declined', (data) => {
      updateLocalBookingStatus(data.reservationId, 'cancelled');
      fetchAdminReservations();
      fetchHospitals();
      if (activeHospital) fetchResources(activeHospital.id);
      addToast(`Reservation was declined. Bed has been released.`, 'error', 'Request Notice');
    });

    socket.on('reservation_expired', (data) => {
      updateLocalBookingStatus(data.reservationId, 'cancelled');
      fetchAdminReservations();
      fetchHospitals();
      if (activeHospital) fetchResources(activeHospital.id);
      addToast(`Hold expired for ${data.resourceName}. Automatically released.`, 'info', 'Auto-Release');
    });

    // Initial Data Ingestion
    fetchHospitals();
    fetchCategories();
    fetchAdminReservations();
    fetchSystemStats();

    const statsInterval = setInterval(fetchSystemStats, 10000);

    return () => {
      socket.disconnect();
      clearInterval(statsInterval);
    };
  }, [activeHospital, soundEnabled]);

  // Sync personal bookings with localStorage
  useEffect(() => {
    localStorage.setItem('aurabed_bookings', JSON.stringify(myReservations));
  }, [myReservations]);

  const updateLocalBookingStatus = (id, newStatus) => {
    setMyReservations(prev => 
      prev.map(res => res.reservationId === id ? { ...res, status: newStatus } : res)
    );
  };

  // API Calls
  const fetchHospitals = async () => {
    try {
      const res = await fetch(`${API_URL}/hospitals`);
      const data = await res.json();
      setHospitals(data);
      if (activeHospital) {
        const found = data.find(h => h.id === activeHospital.id);
        if (found) setActiveHospital(found);
      }
    } catch (err) {
      console.error('Error fetching hospitals:', err);
    }
  };

  const fetchCategories = async () => {
    try {
      const res = await fetch(`${API_URL}/categories`);
      const data = await res.json();
      setCategories(data);
    } catch (err) {
      console.error('Error fetching categories:', err);
    }
  };

  const fetchSystemStats = async () => {
    try {
      const res = await fetch(`${API_URL}/stats`);
      const data = await res.json();
      setSystemStats(data);
    } catch (err) {
      console.error('Error fetching stats:', err);
    }
  };

  const fetchResources = async (hospitalId) => {
    try {
      const res = await fetch(`${API_URL}/hospitals/${hospitalId}/resources`);
      const data = await res.json();
      setResources(data);
    } catch (err) {
      console.error('Error fetching resources:', err);
    }
  };

  const fetchAdminReservations = async () => {
    try {
      const res = await fetch(`${API_URL}/reservations`);
      const data = await res.json();
      setAdminReservations(data);
    } catch (err) {
      console.error('Error fetching admin reservations:', err);
    }
  };

  const handleSelectHospital = (hosp) => {
    setActiveHospital(hosp);
    fetchResources(hosp.id);
    setApiSyncForm(prev => ({
      ...prev,
      hospitalId: hosp.id,
      apiKey: hosp.api_key || prev.apiKey
    }));
  };

  // Open Booking Modal
  const handleOpenBooking = (resource, emergency = false) => {
    if (resource.status !== 'available') return;
    setBookingModal({
      open: true,
      resource,
      isEmergency: emergency || isEmergencyMode || resource.category_code === 'emergency_bed'
    });
    setBookingForm({
      userName: '',
      userContact: '',
      patientAge: '',
      reason: '',
      urgency: (emergency || isEmergencyMode || resource.category_code === 'emergency_bed') ? 'emergency_sos' : 'normal'
    });
  };

  const handleBookingSubmit = async (e) => {
    e.preventDefault();
    const { resource, isEmergency } = bookingModal;

    try {
      const res = await fetch(`${API_URL}/reservations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resourceId: resource.id,
          userName: bookingForm.userName,
          userContact: bookingForm.userContact,
          patientAge: bookingForm.patientAge ? parseInt(bookingForm.patientAge) : null,
          reason: bookingForm.reason,
          urgency: isEmergency ? 'emergency_sos' : 'normal'
        })
      });

      const data = await res.json();
      if (res.ok) {
        addToast(
          isEmergency ? `EMERGENCY BED HELD: Token ${data.tokenNumber}` : `Reservation requested: Token ${data.tokenNumber}`,
          'success',
          'Soft-Lock Active'
        );

        const newBooking = {
          reservationId: data.reservationId,
          tokenNumber: data.tokenNumber,
          resourceId: resource.id,
          resourceName: resource.name,
          hospitalId: activeHospital.id,
          hospitalName: activeHospital.name,
          emergencyHotline: activeHospital.emergency_hotline,
          categoryCode: resource.category_code,
          categoryName: resource.category_name,
          urgency: data.urgency,
          status: 'pending_approval',
          expiresAt: data.expiresAt,
          userName: bookingForm.userName,
          createdAt: new Date().toISOString()
        };

        setMyReservations(prev => [newBooking, ...prev]);
        setBookingModal({ open: false, resource: null, isEmergency: false });
        fetchHospitals();
        fetchResources(activeHospital.id);
      } else {
        addToast(data.error || 'Failed to complete booking', 'error', 'Error');
      }
    } catch (err) {
      console.error(err);
      addToast('Network error while booking', 'error', 'Error');
    }
  };

  // Admin Actions
  const handleApprove = async (reservationId) => {
    try {
      const res = await fetch(`${API_URL}/reservations/${reservationId}/approve`, {
        method: 'POST'
      });
      if (res.ok) {
        addToast('Reservation approved and bed locked in', 'success', 'Admin Confirmation');
        fetchAdminReservations();
        fetchHospitals();
      }
    } catch (err) {
      addToast('Failed to approve reservation', 'error');
    }
  };

  const handleDeclineConfirm = async () => {
    if (!declineModal.reservationId) return;
    try {
      const res = await fetch(`${API_URL}/reservations/${declineModal.reservationId}/decline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: declineModal.reason || 'Hospital at capacity' })
      });
      if (res.ok) {
        addToast('Reservation declined and resource released', 'info', 'Admin Action');
        setDeclineModal({ open: false, reservationId: null, reason: '' });
        fetchAdminReservations();
        fetchHospitals();
      }
    } catch (err) {
      addToast('Failed to decline reservation', 'error');
    }
  };

  // API Sync Simulation Call
  const handleApiSyncSubmit = async (e) => {
    e.preventDefault();
    let parsedAttributes = {};
    try {
      parsedAttributes = JSON.parse(apiSyncForm.attributes);
    } catch (err) {
      addToast('Invalid JSON in Attributes field', 'error');
      return;
    }

    const payload = {
      hospitalId: apiSyncForm.hospitalId,
      resourceName: apiSyncForm.resourceName,
      status: apiSyncForm.status,
      apiKey: apiSyncForm.apiKey,
      attributes: parsedAttributes
    };

    const logEntry = {
      timestamp: new Date().toLocaleTimeString(),
      method: 'POST',
      url: '/api/resources/sync',
      payload
    };

    try {
      const res = await fetch(`${API_URL}/resources/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiSyncForm.apiKey
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      logEntry.status = res.status;
      logEntry.response = data;
      setApiLogs(prev => [logEntry, ...prev]);

      if (res.ok) {
        addToast('EHR Telemetry event successfully ingested!', 'success', 'Webhook Ingested');
        fetchHospitals();
      } else {
        addToast(data.error || 'Sync rejected', 'error', 'Telemetry Error');
      }
    } catch (err) {
      logEntry.status = 500;
      logEntry.response = { error: 'Connection failed' };
      setApiLogs(prev => [logEntry, ...prev]);
      addToast('Connection failed', 'error');
    }
  };

  // Preset quick telemetry triggers for testing
  const triggerPresetTelemetry = async (name, status, attrs = {}) => {
    if (!activeHospital) {
      addToast('Please select a hospital first', 'error');
      return;
    }
    try {
      const res = await fetch(`${API_URL}/resources/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': activeHospital.api_key },
        body: JSON.stringify({
          hospitalId: activeHospital.id,
          resourceName: name,
          status,
          attributes: attrs
        })
      });
      const data = await res.json();
      if (res.ok) {
        addToast(`Simulated: ${name} is now ${status.toUpperCase()}`, 'success', 'Telemetry Pulse');
        fetchHospitals();
        fetchResources(activeHospital.id);
      } else {
        addToast(data.error || 'Preset failed', 'error');
      }
    } catch (err) {
      addToast('Preset error', 'error');
    }
  };

  // Filtered Hospitals
  const filteredHospitals = useMemo(() => {
    return hospitals.filter(h => {
      const matchesSearch = h.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                            h.address.toLowerCase().includes(searchQuery.toLowerCase());
      if (!matchesSearch) return false;

      if (isEmergencyMode) {
        const erAvail = h.categories.emergency_bed?.available > 0;
        const icuAvail = h.categories.icu_bed?.available > 0;
        return erAvail || icuAvail;
      }
      return true;
    });
  }, [hospitals, searchQuery, isEmergencyMode]);

  // Filtered Resources for Selected Hospital
  const filteredResources = useMemo(() => {
    return resources.filter(r => {
      if (selectedCategoryFilter !== 'all' && r.category_code !== selectedCategoryFilter) {
        return false;
      }
      if (onlyVentilators && !r.attributes?.ventilator) {
        return false;
      }
      return true;
    });
  }, [resources, selectedCategoryFilter, onlyVentilators]);

  // Countdown Timer Component
  const ReservationTimer = ({ expiresAt, status }) => {
    const [timeLeft, setTimeLeft] = useState('');
    useEffect(() => {
      if (!expiresAt || status !== 'pending_approval') {
        setTimeLeft('');
        return;
      }
      const tick = () => {
        const diff = new Date(expiresAt) - new Date();
        if (diff <= 0) {
          setTimeLeft('Expired');
          return;
        }
        const m = Math.floor(diff / 60000);
        const s = Math.floor((diff % 60000) / 1000);
        setTimeLeft(`${m}:${s < 10 ? '0' : ''}${s}`);
      };
      tick();
      const interval = setInterval(tick, 1000);
      return () => clearInterval(interval);
    }, [expiresAt, status]);

    if (status !== 'pending_approval' || !timeLeft) return null;
    return (
      <span className="badge maintenance" style={{ fontSize: '0.75rem', padding: '3px 8px' }}>
        <Clock size={12} /> Soft-Lock: {timeLeft}
      </span>
    );
  };

  return (
    <div>
      {/* Toast Notification Container */}
      <div className="toast-container">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.type === 'error' ? <AlertTriangle size={20} color="var(--color-sos)" /> : <Activity size={20} color="var(--primary)" />}
            <div>
              {t.title && <strong style={{ display: 'block', fontSize: '0.85rem' }}>{t.title}</strong>}
              <div style={{ fontSize: '0.88rem' }}>{t.message}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Primary Navigation Bar */}
      <nav className="navbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{ width: '42px', height: '42px', background: isEmergencyMode ? 'var(--color-sos)' : 'var(--primary)', borderRadius: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ffffff', boxShadow: '0 4px 14px var(--primary-glow)' }}>
            <Activity size={26} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h1 style={{ fontSize: '1.28rem', fontWeight: '800' }}>AuraBed Live</h1>
              <span className="badge" style={{ background: 'var(--color-available-glow)', color: 'var(--color-available)', fontSize: '0.68rem' }}>
                <span className="pulse-dot available"></span> LIVE MESH
              </span>
            </div>
            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginTop: '-2px' }}>
              Global Real-Time Bed & OPD Registry • Latency {meshLatency}ms • Sync: {lastSyncTime}
            </span>
          </div>
        </div>

        {/* View Switcher Tabs */}
        <div className="nav-links">
          <button 
            className={`nav-link ${activeTab === 'public' ? 'active' : ''}`}
            onClick={() => setActiveTab('public')}
          >
            <Bed size={16} /> Patient Portal
          </button>
          <button 
            className={`nav-link ${activeTab === 'admin' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('admin');
              fetchAdminReservations();
            }}
          >
            <ShieldAlert size={16} /> Hospital Admin Room
            {adminReservations.length > 0 && (
              <span style={{ background: 'var(--color-sos)', color: '#fff', borderRadius: '10px', padding: '1px 7px', fontSize: '0.72rem', fontWeight: '800' }}>
                {adminReservations.length}
              </span>
            )}
          </button>
          <button 
            className={`nav-link ${activeTab === 'api-sync' ? 'active' : ''}`}
            onClick={() => setActiveTab('api-sync')}
          >
            <Code size={16} /> EHR Ingestion Sandbox
          </button>
        </div>
      </nav>

      <div className="app-container">

        {/* ===================== TAB 1: PATIENT PUBLIC PORTAL ===================== */}
        {activeTab === 'public' && (
          <div>
            {/* EMERGENCY SOS BAR */}
            <div className="emergency-banner" style={{ borderColor: isEmergencyMode ? 'var(--color-sos)' : 'rgba(239, 68, 68, 0.3)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <div style={{ width: '44px', height: '44px', borderRadius: '12px', background: 'var(--color-sos)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}>
                  <Siren size={24} className="pulse-dot sos" style={{ width: '24px', height: '24px' }} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.05rem', color: 'var(--color-sos)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    Need Immediate Resuscitation, Trauma Bay, or ICU?
                  </h3>
                  <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                    Activate Emergency Mode to filter hospitals with active emergency trauma beds, ventilators, and 1-tap fast hold.
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button 
                  className={isEmergencyMode ? 'btn-sos' : 'btn-secondary'}
                  onClick={() => {
                    setIsEmergencyMode(!isEmergencyMode);
                    if (!isEmergencyMode) {
                      addToast('Emergency Mode Activated: Showing nearest Trauma & ICU centers', 'error', 'SOS Triage Filter');
                    }
                  }}
                  style={{ padding: '8px 18px', fontSize: '0.88rem' }}
                >
                  <Zap size={16} /> {isEmergencyMode ? 'Exit Emergency Mode' : 'Activate Emergency Mode'}
                </button>
              </div>
            </div>

            {/* LIVE SYSTEM CAPACITY STATS */}
            {systemStats && (
              <div className="stats-bar">
                {systemStats.categoryStats.map(stat => (
                  <div key={stat.code} className="stat-card">
                    <div style={{
                      width: '38px', height: '38px', borderRadius: '10px',
                      background: stat.code === 'emergency_bed' ? 'var(--color-sos-glow)' :
                                  stat.code === 'icu_bed' ? 'var(--color-reserved-glow)' :
                                  stat.code === 'general_bed' ? 'var(--color-available-glow)' : 'var(--primary-glow)',
                      color: stat.code === 'emergency_bed' ? 'var(--color-sos)' :
                             stat.code === 'icu_bed' ? 'var(--color-reserved)' :
                             stat.code === 'general_bed' ? 'var(--color-available)' : 'var(--primary)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      {stat.code === 'emergency_bed' ? <AlertCircle size={20} /> :
                       stat.code === 'icu_bed' ? <Activity size={20} /> :
                       stat.code === 'general_bed' ? <Bed size={20} /> : <Stethoscope size={20} />}
                    </div>
                    <div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: '600', textTransform: 'uppercase' }}>
                        {stat.name}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                        <span style={{ fontSize: '1.25rem', fontWeight: '800', color: stat.available > 0 ? 'var(--color-available)' : 'var(--color-occupied)' }}>
                          {stat.available || 0}
                        </span>
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          / {stat.total} Free
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* TWO-COLUMN LAYOUT: HOSPITALS LIST & RESOURCE BROWSER */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', alignItems: 'stretch' }}>
              
              {/* LEFT: Hospital Finder */}
              <div style={{ flex: '1 1 420px', minWidth: '340px' }}>
                <div className="glass-panel" style={{ marginBottom: '18px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h3 style={{ fontSize: '1.15rem' }}>Select Hospital Center</h3>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      {filteredHospitals.length} Found
                    </span>
                  </div>

                  <div style={{ position: 'relative' }}>
                    <input 
                      type="text" 
                      placeholder="Search hospital name, address, downtown..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '12px 14px 12px 42px',
                        borderRadius: '12px',
                        border: '1px solid var(--input-border)',
                        background: 'var(--input-bg)',
                        color: 'var(--text-main)',
                        fontSize: '0.95rem',
                        outline: 'none'
                      }}
                    />
                    <Search size={18} style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  </div>
                </div>

                <div className="hospital-grid" style={{ marginTop: '0' }}>
                  {filteredHospitals.map(h => (
                    <div 
                      key={h.id}
                      className="glass-panel hospital-card"
                      onClick={() => handleSelectHospital(h)}
                      style={{
                        borderColor: activeHospital?.id === h.id ? 'var(--primary)' : 'var(--panel-border)',
                        borderWidth: activeHospital?.id === h.id ? '2px' : '1px'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                          <h4 style={{ fontSize: '1.12rem', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {h.name}
                          </h4>
                          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                            <MapPin size={13} /> {h.address}
                          </span>
                        </div>
                      </div>

                      {/* Hotlines */}
                      <div style={{ display: 'flex', gap: '12px', marginTop: '10px', fontSize: '0.8rem' }}>
                        <a 
                          href={`tel:${h.emergency_hotline}`} 
                          onClick={(e) => e.stopPropagation()} 
                          style={{ color: 'var(--color-sos)', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', fontWeight: '700' }}
                        >
                          <Phone size={12} /> ER Hotline: {h.emergency_hotline}
                        </a>
                      </div>

                      {/* Pill Counters for all 4 categories */}
                      <div className="availability-pill-container">
                        <div className="availability-pill">
                          <span style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <AlertCircle size={13} color="var(--color-sos)" /> ER Bays:
                          </span>
                          <strong style={{ color: h.categories.emergency_bed?.available > 0 ? 'var(--color-available)' : 'var(--color-occupied)' }}>
                            {h.categories.emergency_bed?.available || 0} / {h.categories.emergency_bed?.total || 0}
                          </strong>
                        </div>

                        <div className="availability-pill">
                          <span style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Activity size={13} color="var(--color-reserved)" /> ICU Beds:
                          </span>
                          <strong style={{ color: h.categories.icu_bed?.available > 0 ? 'var(--color-available)' : 'var(--color-occupied)' }}>
                            {h.categories.icu_bed?.available || 0} / {h.categories.icu_bed?.total || 0}
                          </strong>
                        </div>

                        <div className="availability-pill">
                          <span style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Bed size={13} color="var(--color-available)" /> General Beds:
                          </span>
                          <strong style={{ color: h.categories.general_bed?.available > 0 ? 'var(--color-available)' : 'var(--color-occupied)' }}>
                            {h.categories.general_bed?.available || 0} / {h.categories.general_bed?.total || 0}
                          </strong>
                        </div>

                        <div className="availability-pill">
                          <span style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Stethoscope size={13} color="var(--primary)" /> OPD Doctors:
                          </span>
                          <strong style={{ color: h.categories.opd_appointment?.available > 0 ? 'var(--primary)' : 'var(--color-occupied)' }}>
                            {h.categories.opd_appointment?.available || 0} Slots
                          </strong>
                        </div>
                      </div>
                    </div>
                  ))}

                  {filteredHospitals.length === 0 && (
                    <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                      No hospital centers match your criteria. Try turning off Emergency Mode or expanding your search.
                    </div>
                  )}
                </div>
              </div>

              {/* RIGHT: Selected Hospital Resource & Bed Explorer */}
              <div style={{ flex: '1 1 600px', minWidth: '350px' }}>
                {activeHospital ? (
                  <div className="glass-panel" style={{ height: '100%' }}>
                    
                    {/* Header */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', borderBottom: '1px solid var(--panel-border)', paddingBottom: '16px' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span className="pulse-dot available"></span>
                          <h2 style={{ fontSize: '1.35rem' }}>{activeHospital.name}</h2>
                        </div>
                        <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                          {activeHospital.address} • Desk: {activeHospital.contact_number}
                        </span>
                      </div>

                      {/* Fast Category Filter Tabs */}
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <button 
                          className={`btn-secondary ${selectedCategoryFilter === 'all' ? 'btn-primary' : ''}`}
                          onClick={() => setSelectedCategoryFilter('all')}
                          style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                        >
                          All ({resources.length})
                        </button>
                        <button 
                          className={`btn-secondary ${selectedCategoryFilter === 'emergency_bed' ? 'btn-sos' : ''}`}
                          onClick={() => setSelectedCategoryFilter('emergency_bed')}
                          style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                        >
                          <AlertCircle size={13} /> ER Bays
                        </button>
                        <button 
                          className={`btn-secondary ${selectedCategoryFilter === 'icu_bed' ? 'btn-primary' : ''}`}
                          onClick={() => setSelectedCategoryFilter('icu_bed')}
                          style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                        >
                          <Activity size={13} /> ICU Beds
                        </button>
                        <button 
                          className={`btn-secondary ${selectedCategoryFilter === 'general_bed' ? 'btn-primary' : ''}`}
                          onClick={() => setSelectedCategoryFilter('general_bed')}
                          style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                        >
                          <Bed size={13} /> General
                        </button>
                        <button 
                          className={`btn-secondary ${selectedCategoryFilter === 'opd_appointment' ? 'btn-primary' : ''}`}
                          onClick={() => setSelectedCategoryFilter('opd_appointment')}
                          style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                        >
                          <Stethoscope size={13} /> OPD Doctors
                        </button>
                      </div>
                    </div>

                    {/* Secondary Filters (e.g. Ventilator Only) & Quick Presets */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '14px 0', flexWrap: 'wrap', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', cursor: 'pointer' }}>
                        <input 
                          type="checkbox" 
                          checked={onlyVentilators} 
                          onChange={(e) => setOnlyVentilators(e.target.checked)} 
                        />
                        <span>Only show with <strong>Ventilator</strong> equipped</span>
                      </label>

                      {/* Quick Hospital Telemetry Simulation Buttons for User testing */}
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button 
                          className="btn-secondary" 
                          onClick={() => triggerPresetTelemetry('ER Trauma Bay 01', 'available', { ventilator: true })}
                          style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                          title="Simulate ER Bay becoming available via API"
                        >
                          ⚡ Discharge ER Bay
                        </button>
                        <button 
                          className="btn-secondary" 
                          onClick={() => triggerPresetTelemetry('ICU Pod A-1', 'available', { ventilator: true })}
                          style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                          title="Simulate ICU bed becoming available via API"
                        >
                          ⚡ Free ICU Pod
                        </button>
                      </div>
                    </div>

                    {/* Legend */}
                    <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', marginBottom: '16px', fontSize: '0.78rem' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: 'var(--color-available)' }}></span> Available (Ready)
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: 'var(--color-reserved)' }}></span> Reserved / Soft-Locked
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: 'var(--color-occupied)' }}></span> Occupied (Patient Admitted)
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: 'var(--color-maintenance)' }}></span> Sterilizing / Maintenance
                      </span>
                    </div>

                    {/* Resources Grid */}
                    <div className="resource-grid">
                      {filteredResources.map(r => {
                        const isAvail = r.status === 'available';
                        const isER = r.category_code === 'emergency_bed';
                        const isICU = r.category_code === 'icu_bed';
                        const isOPD = r.category_code === 'opd_appointment';

                        return (
                          <div 
                            key={r.id}
                            className={`resource-card ${r.status}`}
                            onClick={() => isAvail && handleOpenBooking(r, isER)}
                            style={{
                              cursor: isAvail ? 'pointer' : 'not-allowed',
                              opacity: isAvail ? 1 : 0.68
                            }}
                          >
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                <span style={{ fontWeight: '700', fontSize: '0.94rem' }}>{r.name}</span>
                                {isER && <span className="badge sos" style={{ fontSize: '0.62rem' }}>ER SOS</span>}
                              </div>
                              <span className={`badge ${r.status}`} style={{ marginTop: '6px', fontSize: '0.66rem' }}>
                                {r.status}
                              </span>

                              {/* Rich Details */}
                              <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '8px' }}>
                                {isER && (
                                  <>
                                    <div>{r.attributes.triage_level}</div>
                                    {r.attributes.ventilator && <div style={{ color: 'var(--primary)', fontWeight: '600' }}>• Ventilator Ready</div>}
                                    {r.attributes.doctor_on_duty && <div>• {r.attributes.doctor_on_duty}</div>}
                                  </>
                                )}
                                {isICU && (
                                  <>
                                    <div>{r.attributes.icu_type}</div>
                                    <div>{r.attributes.ventilator ? '• Ventilator Connected' : '• Central Oxygen'}</div>
                                    {r.attributes.daily_rate && <div>• {r.attributes.daily_rate}</div>}
                                  </>
                                )}
                                {isOPD && (
                                  <>
                                    <strong style={{ color: 'var(--text-main)', display: 'block' }}>{r.attributes.doctor_name}</strong>
                                    <div>{r.attributes.specialty}</div>
                                    <div style={{ color: 'var(--primary)' }}>• {r.attributes.time_slot}</div>
                                    <div>• Fee: {r.attributes.consultation_fee} ({r.attributes.cabin})</div>
                                  </>
                                )}
                                {r.category_code === 'general_bed' && (
                                  <>
                                    <div>{r.attributes.ward_type}</div>
                                    <div>Floor: {r.attributes.floor} (Rm {r.attributes.room_number})</div>
                                    {r.attributes.daily_rate && <div>• {r.attributes.daily_rate}</div>}
                                  </>
                                )}
                              </div>
                            </div>

                            {isAvail && (
                              <button 
                                className={isER ? 'btn-sos' : 'btn-primary'}
                                style={{ padding: '6px 10px', fontSize: '0.78rem', marginTop: '12px', width: '100%' }}
                              >
                                {isER ? 'Hold ER Bay' : isOPD ? 'Book Appointment' : 'Reserve Bed'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {filteredResources.length === 0 && (
                      <div style={{ textAlign: 'center', padding: '60px', color: 'var(--text-muted)' }}>
                        No beds or doctor slots found matching current filters.
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="glass-panel" style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '380px', borderStyle: 'dashed' }}>
                    <Building2 size={54} style={{ color: 'var(--text-muted)', marginBottom: '16px' }} />
                    <h3 style={{ fontSize: '1.2rem' }}>Select a Hospital Center to Inspect Beds</h3>
                    <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', maxWidth: '420px', textAlign: 'center' }}>
                      Click on any hospital on the left to see live bed allocations, doctor appointment slots, and lock in reservations.
                    </p>
                  </div>
                )}
              </div>

            </div>

            {/* MY DIGITAL ADMISSION PASSES & BOOKINGS */}
            {myReservations.length > 0 && (
              <div className="glass-panel" style={{ marginTop: '30px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <ShieldCheck size={22} style={{ color: 'var(--color-available)' }} />
                    <h3 style={{ fontSize: '1.25rem' }}>My Online Reservations & Digital Admission Passes</h3>
                  </div>
                  <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                    Show this digital ticket at hospital triage reception upon arrival
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '20px' }}>
                  {myReservations.map(res => (
                    <div key={res.reservationId} className="ticket-card">
                      <div className="ticket-header">
                        <div>
                          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: '700', textTransform: 'uppercase' }}>
                            {res.hospitalName}
                          </span>
                          <h4 style={{ fontSize: '1.1rem', marginTop: '2px' }}>{res.resourceName}</h4>
                          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Category: {res.categoryName}</span>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span className={`token-badge ${res.urgency === 'emergency_sos' ? 'emergency' : ''}`}>
                            {res.tokenNumber}
                          </span>
                        </div>
                      </div>

                      {/* Patient & Status Bar */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', marginBottom: '14px' }}>
                        <div>
                          <span style={{ color: 'var(--text-muted)' }}>Patient: </span>
                          <strong>{res.userName}</strong>
                        </div>
                        <div>
                          <span className={`badge ${res.status === 'confirmed' ? 'available' : res.status === 'cancelled' ? 'occupied' : 'reserved'}`}>
                            {res.status === 'confirmed' ? 'Bed Confirmed' : res.status === 'cancelled' ? 'Cancelled' : 'Pending Hospital Review'}
                          </span>
                        </div>
                      </div>

                      {/* Auto-Release Countdown if pending */}
                      {res.status === 'pending_approval' && (
                        <div style={{ background: 'var(--color-maintenance-glow)', padding: '8px 12px', borderRadius: '8px', fontSize: '0.8rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                          <span style={{ color: 'var(--color-maintenance)' }}>Auto-release if unconfirmed:</span>
                          <ReservationTimer expiresAt={res.expiresAt} status={res.status} />
                        </div>
                      )}

                      {/* QR Representation & Desk Actions */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '14px', borderTop: '1px dashed var(--panel-border)', paddingTop: '14px' }}>
                        <div style={{ background: '#fff', padding: '6px', borderRadius: '6px', color: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <QrCode size={40} />
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', flex: 1 }}>
                          <div>Triage Reception Code: <strong>{res.tokenNumber}</strong></div>
                          {res.emergencyHotline && (
                            <a href={`tel:${res.emergencyHotline}`} style={{ color: 'var(--color-sos)', fontWeight: '700', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '3px', marginTop: '4px' }}>
                              <Phone size={12} /> Call Desk: {res.emergencyHotline}
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ===================== TAB 2: HOSPITAL ADMIN CONTROL ROOM ===================== */}
        {activeTab === 'admin' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            
            {/* Top Alert & Sound Controls */}
            <div className="glass-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px' }}>
                <div>
                  <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '1.35rem' }}>
                    <ShieldAlert style={{ color: 'var(--primary)' }} />
                    Hospital Triage & Admission Desk
                  </h2>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.86rem' }}>
                    Real-time queue of patient booking requests. Approve immediately to lock the bed and notify the patient.
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <button 
                    className="btn-secondary" 
                    onClick={() => setSoundEnabled(!soundEnabled)}
                    style={{ fontSize: '0.84rem' }}
                  >
                    {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                    {soundEnabled ? 'Chime Alerts: ON' : 'Chime Alerts: MUTED'}
                  </button>
                  <button className="btn-secondary" onClick={fetchAdminReservations}>
                    <RefreshCw size={14} /> Refresh Queue
                  </button>
                </div>
              </div>

              {/* Table of Incoming Requests */}
              <div style={{ overflowX: 'auto', marginTop: '16px' }}>
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Urgency</th>
                      <th>Token</th>
                      <th>Hospital</th>
                      <th>Resource / Slot</th>
                      <th>Patient Name & Age</th>
                      <th>Contact Details</th>
                      <th>Reason / Clinical Info</th>
                      <th>Remaining Soft-Lock</th>
                      <th style={{ textAlign: 'right' }}>Triage Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminReservations.map(r => {
                      const isSos = r.urgency === 'emergency_sos';
                      return (
                        <tr key={r.reservation_id} style={{ background: isSos ? 'var(--color-sos-bg)' : 'transparent' }}>
                          <td>
                            {isSos ? (
                              <span className="badge sos"><AlertTriangle size={12} /> EMERGENCY SOS</span>
                            ) : (
                              <span className="badge" style={{ background: 'var(--panel-border)' }}>Normal</span>
                            )}
                          </td>
                          <td>
                            <strong style={{ fontFamily: 'monospace', fontSize: '0.92rem' }}>{r.token_number}</strong>
                          </td>
                          <td style={{ fontWeight: '600' }}>{r.hospital_name}</td>
                          <td>
                            <strong>{r.resource_name}</strong>
                            <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>
                              {r.category_name}
                            </span>
                          </td>
                          <td>
                            <strong>{r.user_name}</strong>
                            {r.patient_age && <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block' }}>Age: {r.patient_age} yrs</span>}
                          </td>
                          <td>
                            <a href={`tel:${r.user_contact}`} style={{ color: 'var(--primary)', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', fontWeight: '600' }}>
                              <Phone size={13} /> {r.user_contact}
                            </a>
                          </td>
                          <td style={{ fontSize: '0.82rem', maxWidth: '200px' }}>
                            {r.reason || <span style={{ color: 'var(--text-muted)' }}>None provided</span>}
                          </td>
                          <td>
                            <ReservationTimer expiresAt={r.expires_at} status="pending_approval" />
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                              <button 
                                className="btn-success"
                                onClick={() => handleApprove(r.reservation_id)}
                                style={{ padding: '6px 12px', fontSize: '0.82rem' }}
                              >
                                <CheckCircle2 size={13} /> Approve
                              </button>
                              <button 
                                className="btn-secondary"
                                onClick={() => setDeclineModal({ open: true, reservationId: r.reservation_id, reason: '' })}
                                style={{ padding: '6px 12px', fontSize: '0.82rem', color: 'var(--color-occupied)', borderColor: 'var(--color-occupied-glow)' }}
                              >
                                <XCircle size={13} /> Decline
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}

                    {adminReservations.length === 0 && (
                      <tr>
                        <td colSpan="9" style={{ textAlign: 'center', padding: '50px', color: 'var(--text-muted)' }}>
                          No pending reservation requests in triage queue. All systems operating normally.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Manual Bed Status Manager & Override Console */}
            <div className="glass-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <div>
                  <h3 style={{ fontSize: '1.2rem' }}>Direct Hospital Bed & Capacity Controller</h3>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                    Manually adjust bed status (Available, Occupied, Reserved, Maintenance) in case of walk-in or manual discharge.
                  </span>
                </div>
              </div>

              {/* Hospital Selector Buttons */}
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '18px' }}>
                {hospitals.map(h => (
                  <button 
                    key={h.id}
                    className={`btn-secondary ${activeHospital?.id === h.id ? 'btn-primary' : ''}`}
                    onClick={() => handleSelectHospital(h)}
                    style={{ fontSize: '0.86rem' }}
                  >
                    {h.name}
                  </button>
                ))}
              </div>

              {activeHospital && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '16px' }}>
                  {resources.map(res => (
                    <div 
                      key={res.id} 
                      className="glass-panel" 
                      style={{ 
                        background: 'var(--input-bg)', 
                        padding: '14px', 
                        borderLeft: `4px solid var(--color-${res.status})` 
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                          <strong style={{ fontSize: '0.94rem' }}>{res.name}</strong>
                          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>{res.category_name}</span>
                        </div>
                        <span className={`badge ${res.status}`} style={{ fontSize: '0.64rem' }}>
                          {res.status}
                        </span>
                      </div>

                      <div style={{ marginTop: '12px' }}>
                        <select 
                          value={res.status}
                          onChange={async (e) => {
                            try {
                              const updateRes = await fetch(`${API_URL}/resources/sync`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', 'x-api-key': activeHospital.api_key },
                                body: JSON.stringify({
                                  hospitalId: activeHospital.id,
                                  resourceName: res.name,
                                  status: e.target.value
                                })
                              });
                              if (updateRes.ok) {
                                addToast(`Updated ${res.name} to ${e.target.value.toUpperCase()}`, 'success');
                                fetchHospitals();
                                fetchResources(activeHospital.id);
                              }
                            } catch (err) {
                              addToast('Update failed', 'error');
                            }
                          }}
                          style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', background: 'var(--bg-color)', border: '1px solid var(--panel-border)', color: 'var(--text-main)', fontSize: '0.85rem' }}
                        >
                          <option value="available">Available (Vacated)</option>
                          <option value="reserved">Reserved (Locked)</option>
                          <option value="occupied">Occupied (Patient In Bed)</option>
                          <option value="maintenance">Maintenance (Sterilizing)</option>
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        )}

        {/* ===================== TAB 3: EHR TELEMETRY INGESTION SANDBOX ===================== */}
        {activeTab === 'api-sync' && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px' }}>
            
            {/* LEFT: Dispatch Form */}
            <div style={{ flex: '1 1 360px', minWidth: '320px' }} className="glass-panel">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '14px' }}>
                <Code size={22} style={{ color: 'var(--primary)' }} />
                <h3 style={{ fontSize: '1.2rem' }}>HIS Telemetry Ingestion Simulator</h3>
              </div>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.86rem', marginBottom: '18px' }}>
                Mimics how a hospital EHR system (Epic, Cerner, or local sensors) pushes live updates to the central bed registry.
              </p>

              <form onSubmit={handleApiSyncSubmit}>
                <div className="form-group">
                  <label>1. Hospital Center</label>
                  <select 
                    value={apiSyncForm.hospitalId}
                    onChange={(e) => {
                      const selectedHosp = hospitals.find(h => h.id === e.target.value);
                      setApiSyncForm(prev => ({
                        ...prev,
                        hospitalId: e.target.value,
                        apiKey: selectedHosp ? selectedHosp.api_key : prev.apiKey
                      }));
                    }}
                    required
                  >
                    <option value="">Select Hospital Center...</option>
                    {hospitals.map(h => (
                      <option key={h.id} value={h.id}>{h.name}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label>2. API Key (x-api-key)</label>
                  <input 
                    type="text" 
                    value={apiSyncForm.apiKey}
                    onChange={(e) => setApiSyncForm(prev => ({ ...prev, apiKey: e.target.value }))}
                    placeholder="API authorization key..."
                  />
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Auto-filled from hospital credentials.</span>
                </div>

                <div className="form-group">
                  <label>3. Bed / Resource Name</label>
                  <input 
                    type="text" 
                    value={apiSyncForm.resourceName}
                    onChange={(e) => setApiSyncForm(prev => ({ ...prev, resourceName: e.target.value }))}
                    placeholder="e.g. ER Trauma Bay 01, ICU Pod A-1, Bed G-101"
                    required
                  />
                </div>

                <div className="form-group">
                  <label>4. New Telemetry Status</label>
                  <select 
                    value={apiSyncForm.status}
                    onChange={(e) => setApiSyncForm(prev => ({ ...prev, status: e.target.value }))}
                  >
                    <option value="available">Available (Discharged / Cleaned)</option>
                    <option value="occupied">Occupied (Admitted Patient)</option>
                    <option value="reserved">Reserved (Booked)</option>
                    <option value="maintenance">Maintenance (Sterilizing / Broken)</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>5. Attributes JSON Payload</label>
                  <textarea 
                    value={apiSyncForm.attributes}
                    onChange={(e) => setApiSyncForm(prev => ({ ...prev, attributes: e.target.value }))}
                    rows="4"
                    style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}
                  ></textarea>
                </div>

                <button type="submit" className="btn-primary" style={{ width: '100%' }}>
                  <Send size={15} /> Dispatch Telemetry Webhook (POST)
                </button>
              </form>
            </div>

            {/* RIGHT: Live Webhook Log Console */}
            <div style={{ flex: '1.5 1 450px', minWidth: '350px' }} className="glass-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Terminal size={22} style={{ color: 'var(--color-available)' }} />
                  <h3 style={{ fontSize: '1.2rem' }}>Live Webhook Console & Log Stream</h3>
                </div>
                {apiLogs.length > 0 && (
                  <button className="btn-secondary" onClick={() => setApiLogs([])} style={{ fontSize: '0.75rem', padding: '4px 8px' }}>
                    Clear Logs
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {apiLogs.map((log, idx) => (
                  <div key={idx} style={{ background: '#090d16', border: '1px solid var(--panel-border)', borderRadius: '10px', padding: '14px', fontFamily: 'monospace', fontSize: '0.82rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748b', marginBottom: '6px' }}>
                      <span>[{log.timestamp}] HTTP {log.method}</span>
                      <span style={{ color: log.status < 300 ? '#10b981' : '#f43f5e', fontWeight: '700' }}>
                        STATUS {log.status}
                      </span>
                    </div>
                    <div style={{ color: '#38bdf8', marginBottom: '8px' }}>POST {log.url}</div>
                    
                    <div style={{ display: 'flex', gap: '16px' }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ color: '#e2e8f0', fontSize: '0.74rem', borderBottom: '1px solid #1e293b', paddingBottom: '3px', marginBottom: '4px' }}>Payload:</div>
                        <pre style={{ color: '#94a3b8', maxHeight: '110px', overflowX: 'auto' }}>{JSON.stringify(log.payload, null, 2)}</pre>
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ color: '#e2e8f0', fontSize: '0.74rem', borderBottom: '1px solid #1e293b', paddingBottom: '3px', marginBottom: '4px' }}>Central DB Response:</div>
                        <pre style={{ color: '#94a3b8', maxHeight: '110px', overflowX: 'auto' }}>{JSON.stringify(log.response, null, 2)}</pre>
                      </div>
                    </div>
                  </div>
                ))}

                {apiLogs.length === 0 && (
                  <div style={{ textAlign: 'center', padding: '60px', color: 'var(--text-muted)', border: '1px dashed var(--panel-border)', borderRadius: '10px' }}>
                    Telemetry API dispatch events will show here in real-time.
                  </div>
                )}
              </div>
            </div>

          </div>
        )}

      </div>

      {/* ===================== BOOKING MODAL ===================== */}
      {bookingModal.open && (
        <div className="modal-overlay" onClick={() => setBookingModal({ open: false, resource: null, isEmergency: false })}>
          <div className="glass-panel modal-content" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {bookingModal.isEmergency && <Siren size={20} color="var(--color-sos)" />}
                  {bookingModal.isEmergency ? 'Emergency Bed Hold' : 'Book / Reserve Bed'}
                </h3>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                  {bookingModal.resource.name} • {activeHospital.name}
                </span>
              </div>
              <button 
                onClick={() => setBookingModal({ open: false, resource: null, isEmergency: false })}
                style={{ background: 'transparent', padding: '4px', border: 'none', color: 'var(--text-muted)' }}
              >
                <XCircle size={20} />
              </button>
            </div>

            {/* Soft Lock Notice */}
            <div style={{ 
              background: bookingModal.isEmergency ? 'var(--color-sos-bg)' : 'var(--primary-glow)', 
              border: `1px solid ${bookingModal.isEmergency ? 'rgba(239,68,68,0.3)' : 'var(--panel-border)'}`,
              borderRadius: '10px', 
              padding: '12px', 
              marginBottom: '16px', 
              display: 'flex', 
              gap: '10px', 
              alignItems: 'center', 
              fontSize: '0.84rem' 
            }}>
              <Clock size={18} style={{ color: bookingModal.isEmergency ? 'var(--color-sos)' : 'var(--primary)', flexShrink: 0 }} />
              <div>
                <strong>{bookingModal.isEmergency ? '20-Minute Emergency Hold' : '15-Minute Soft Lock'}:</strong> Bed will be temporarily locked while awaiting hospital triage acknowledgment.
              </div>
            </div>

            <form onSubmit={handleBookingSubmit}>
              <div className="form-group">
                <label><User size={14} style={{ display: 'inline', marginRight: '4px' }} /> Patient Full Name *</label>
                <input 
                  type="text" 
                  value={bookingForm.userName}
                  onChange={(e) => setBookingForm(prev => ({ ...prev, userName: e.target.value }))}
                  placeholder="e.g. Eleanor Vance"
                  required
                />
              </div>

              <div className="form-group">
                <label><Phone size={14} style={{ display: 'inline', marginRight: '4px' }} /> Contact Phone Number *</label>
                <input 
                  type="tel" 
                  value={bookingForm.userContact}
                  onChange={(e) => setBookingForm(prev => ({ ...prev, userContact: e.target.value }))}
                  placeholder="e.g. +1 (555) 234-5678"
                  required
                />
              </div>

              <div className="form-group">
                <label>Patient Age (Optional)</label>
                <input 
                  type="number" 
                  value={bookingForm.patientAge}
                  onChange={(e) => setBookingForm(prev => ({ ...prev, patientAge: e.target.value }))}
                  placeholder="e.g. 58"
                />
              </div>

              <div className="form-group">
                <label>Reason for Admission / Symptoms</label>
                <textarea 
                  value={bookingForm.reason}
                  onChange={(e) => setBookingForm(prev => ({ ...prev, reason: e.target.value }))}
                  rows="3"
                  placeholder={bookingModal.isEmergency ? "e.g. Acute breathlessness, chest pain, trauma..." : "e.g. Scheduled elective surgery, physician referral..."}
                ></textarea>
              </div>

              <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '20px' }}>
                <button 
                  type="button" 
                  className="btn-secondary" 
                  onClick={() => setBookingModal({ open: false, resource: null, isEmergency: false })}
                >
                  Cancel
                </button>
                <button 
                  type="submit" 
                  className={bookingModal.isEmergency ? 'btn-sos' : 'btn-primary'}
                >
                  {bookingModal.isEmergency ? 'Confirm Immediate ER Hold' : 'Submit Reservation Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================== DECLINE MODAL ===================== */}
      {declineModal.open && (
        <div className="modal-overlay" onClick={() => setDeclineModal({ open: false, reservationId: null, reason: '' })}>
          <div className="glass-panel modal-content" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: '1.2rem', marginBottom: '12px', color: 'var(--color-occupied)' }}>
              Decline Bed Reservation
            </h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.86rem', marginBottom: '16px' }}>
              Specify reason for declining. The bed will be immediately returned to available status for other patients.
            </p>

            <div className="form-group">
              <label>Reason</label>
              <select 
                value={declineModal.reason}
                onChange={(e) => setDeclineModal(prev => ({ ...prev, reason: e.target.value }))}
              >
                <option value="Ward currently at maximum clinical nurse capacity">Ward at max nurse capacity</option>
                <option value="Requires specialized physician not currently on duty">Requires unavailable specialist</option>
                <option value="Diverted to nearest regional trauma center">Diverted to trauma center</option>
                <option value="Duplicate request detected">Duplicate request</option>
              </select>
            </div>

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '20px' }}>
              <button 
                type="button" 
                className="btn-secondary" 
                onClick={() => setDeclineModal({ open: false, reservationId: null, reason: '' })}
              >
                Cancel
              </button>
              <button 
                type="button" 
                className="btn-secondary"
                onClick={handleDeclineConfirm}
                style={{ color: 'var(--color-occupied)', borderColor: 'var(--color-occupied)' }}
              >
                Confirm Decline & Release Bed
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
