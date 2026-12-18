import React, { useState, useEffect, useCallback, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  IndianRupee,
  UserPlus,
  QrCode,
  Search,
  MessageCircle,
  Edit3,
  Trash2,
  X,
  Lock,
  Armchair,
  Save,
  Download,
  KeyRound,
  Copy,
  RefreshCw,
} from 'lucide-react';
import {
  apiRequest,
  formatRupee,
  formatDateIndian,
  buildWhatsAppLink,
  planLabel,
  formatCabin,
  formatDuration,
  downloadCsv,
} from '../lib/api';

export default function OwnerDashboard({ activeTab, onNavigate, onSettingsUpdated }) {
  const [dash, setDash] = useState(null);
  const [students, setStudents] = useState([]);
  const [seatsData, setSeatsData] = useState(null);
  const [payments, setPayments] = useState([]);
  const [lockers, setLockers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [toast, setToast] = useState('');
  const syncInFlightRef = useRef(false);

  // Students filters
  const [search, setSearch] = useState('');
  const [stuFilter, setStuFilter] = useState('all');

  // Payments filter
  const [payFilter, setPayFilter] = useState('all');

  // Seats filter
  const [seatShiftView, setSeatShiftView] = useState('all');

  // Modals
  const [cashModalOpen, setCashModalOpen] = useState(false);
  const [cashForm, setCashForm] = useState({
    student_id: '',
    amount: '700',
    months: '1',
    note: 'Counter Cash',
    extend_plan: true,
  });

  const [addStuOpen, setAddStuOpen] = useState(false);
  const [addStuSaving, setAddStuSaving] = useState(false);
  const [addStuError, setAddStuError] = useState('');
  const [addForm, setAddForm] = useState({
    name: '',
    phone: '',
    exam_goal: '',
    plan_type: 'monthly_shift',
    shift: 'Morning',
    seat_no: '',
    locker_no: '',
    amount_paid: '1100',
    payment_mode: 'Cash',
    payment_status: 'paid',
  });

  const [editStu, setEditStu] = useState(null);
  const [qrPosterOpen, setQrPosterOpen] = useState(false);
  const [selectedLocker, setSelectedLocker] = useState(null);
  const [lockerAssignee, setLockerAssignee] = useState('');
  const [selectedSeat, setSelectedSeat] = useState(null);
  const [seatMorningId, setSeatMorningId] = useState('');
  const [seatEveningId, setSeatEveningId] = useState('');
  const [tempPinModal, setTempPinModal] = useState(null);
  const [copiedPin, setCopiedPin] = useState(false);
  const [settingsForm, setSettingsForm] = useState(null);

  const loadAll = useCallback(async ({ silent = false, syncSettings = true } = {}) => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    if (!silent) setRefreshing(true);
    try {
      const [dRes, sRes, seatRes, pRes, lRes] = await Promise.all([
        apiRequest('/owner/dashboard'),
        apiRequest('/owner/students'),
        apiRequest('/owner/seats'),
        apiRequest('/owner/payments'),
        apiRequest('/owner/lockers'),
      ]);
      setDash(dRes);
      setStudents(sRes.students || []);
      setSeatsData(seatRes);
      setPayments(pRes.payments || []);
      setLockers(lRes.lockers || []);
      setSettingsForm((prev) => (!prev || syncSettings ? dRes.settings : prev));
      setLastSyncedAt(new Date());
    } catch (err) {
      if (!silent) setToast(err.message);
    } finally {
      syncInFlightRef.current = false;
      setLoading(false);
      if (!silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    const silentRefresh = () => {
      if (document.visibilityState === 'visible') {
        loadAll({ silent: true, syncSettings: false });
      }
    };

    const intervalId = window.setInterval(silentRefresh, 15000);
    window.addEventListener('focus', silentRefresh);
    document.addEventListener('visibilitychange', silentRefresh);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', silentRefresh);
      document.removeEventListener('visibilitychange', silentRefresh);
    };
  }, [loadAll]);

  useEffect(() => {
    loadAll({ silent: true, syncSettings: false });
  }, [activeTab, loadAll]);

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  };

  if (loading || !dash) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-12 text-sm text-[#B0A99F]">
        Loading owner dashboard...
      </div>
    );
  }

  const { metrics, settings, pending_payments, expiring_soon, recent_checkins } = dash;

  const handleApprovePending = async (paymentId, isUpi = false) => {
    try {
      await apiRequest(`/owner/payments/${paymentId}/approve`, { method: 'POST' });
      showToast(isUpi ? 'UPI payment verified & membership activated!' : 'Cash payment marked as received!');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleRejectPending = async (paymentId) => {
    if (!window.confirm('Reject this UPI UTR submission?')) return;
    try {
      await apiRequest(`/owner/payments/${paymentId}/reject`, { method: 'POST' });
      showToast('Payment submission rejected.');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleResetDemoData = async () => {
    if (
      !window.confirm(
        'Clear all students, payments, and attendance records and reset all lockers to Available? Your library settings will be preserved.'
      )
    ) {
      return;
    }
    try {
      await apiRequest('/owner/reset-demo', {
        method: 'POST',
        body: JSON.stringify({ confirm: 'RESET' }),
      });
      showToast('All student, payment, and attendance records cleared!');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleCashSubmit = async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/owner/payments/cash', {
        method: 'POST',
        body: JSON.stringify({
          student_id: Number(cashForm.student_id),
          amount: Number(cashForm.amount),
          months: Number(cashForm.months),
          note: cashForm.note,
          extend_plan: cashForm.extend_plan,
        }),
      });
      setCashModalOpen(false);
      showToast('Cash payment entry saved!');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const openAddStudentModal = () => {
    setAddStuError('');
    setAddStuOpen(true);
  };

  const handleAddStudent = async (e) => {
    e.preventDefault();
    if (addStuSaving) return;

    const cleanName = addForm.name.trim();
    const cleanPhone = String(addForm.phone || '').replace(/\D/g, '').slice(-10);
    if (!cleanName) {
      setAddStuError('Please enter the student full name.');
      return;
    }
    if (cleanPhone.length < 10) {
      setAddStuError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setAddStuError('');
    setAddStuSaving(true);
    try {
      const res = await apiRequest('/owner/students', {
        method: 'POST',
        body: JSON.stringify({
          ...addForm,
          name: cleanName,
          phone: cleanPhone,
          seat_no: addForm.seat_no ? Number(addForm.seat_no) : null,
          locker_no: addForm.locker_no ? Number(addForm.locker_no) : null,
          amount_paid: Number(addForm.amount_paid || 0),
        }),
      });
      setAddStuOpen(false);
      setAddForm({
        name: '',
        phone: '',
        exam_goal: '',
        plan_type: 'monthly_shift',
        shift: 'Morning',
        seat_no: '',
        locker_no: '',
        amount_paid: '1100',
        payment_mode: 'Cash',
        payment_status: 'paid',
      });
      setCopiedPin(false);
      setTempPinModal({
        name: res.student.name,
        phone: res.student.phone,
        temp_pin: res.temp_pin,
        title: 'Student Added · Temporary PIN',
      });
      showToast('New student added! Share the temporary PIN.');
      await loadAll();
    } catch (err) {
      setAddStuError(err.message || 'Could not add student. Please try again.');
      showToast(err.message);
    } finally {
      setAddStuSaving(false);
    }
  };

  const handleResetTempPin = async (stu) => {
    if (!window.confirm(`Generate a new 6-digit temporary PIN for ${stu.name}?`)) return;
    try {
      const res = await apiRequest(`/owner/students/${stu.id}/reset-pin`, { method: 'POST' });
      setCopiedPin(false);
      setTempPinModal({
        name: res.student.name,
        phone: res.student.phone,
        temp_pin: res.temp_pin,
        title: 'Temporary PIN Reset',
      });
      showToast(`Temporary PIN reset for ${stu.name}.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleEditSave = async (e) => {
    e.preventDefault();
    try {
      await apiRequest(`/owner/students/${editStu.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editStu.name,
          phone: editStu.phone,
          exam_goal: editStu.exam_goal,
          plan_type: editStu.plan_type,
          shift: editStu.shift,
          seat_no: editStu.seat_no ? Number(editStu.seat_no) : null,
          locker_no: editStu.locker_no ? Number(editStu.locker_no) : null,
          valid_till: editStu.valid_till,
          status: editStu.status,
        }),
      });
      setEditStu(null);
      showToast('Student details updated.');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleDeleteStudent = async (stu) => {
    if (!window.confirm(`Remove ${stu.name} from the library?`)) return;
    try {
      await apiRequest(`/owner/students/${stu.id}`, { method: 'DELETE' });
      showToast(`${stu.name} removed.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleManualCheckin = async (stu) => {
    try {
      await apiRequest(`/owner/students/${stu.id}/checkin`, { method: 'POST' });
      showToast(`${stu.name} marked present today.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleManualCheckout = async (stu) => {
    try {
      await apiRequest(`/owner/students/${stu.id}/checkout`, { method: 'POST' });
      showToast(`${stu.name} checked out.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleSeatAssign = async (e) => {
    e.preventDefault();
    try {
      await apiRequest(`/owner/seats/${selectedSeat.seat_no}/assign`, {
        method: 'POST',
        body: JSON.stringify({
          morning_student_id: seatMorningId ? Number(seatMorningId) : null,
          evening_student_id: seatEveningId ? Number(seatEveningId) : null,
        }),
      });
      setSelectedSeat(null);
      showToast(`Cabin ${formatCabin(selectedSeat.seat_no)} updated.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleExportStudentsCsv = () => {
    const headers = [
      'ID',
      'Name',
      'Phone',
      'Exam Goal',
      'Plan',
      'Shift',
      'Cabin',
      'Locker',
      'Valid Till',
      'Status',
      'Present Days (Month)',
      'Study Hours (Month)',
    ];
    const rows = filteredStudents.map((s) => [
      s.id,
      s.name,
      s.phone,
      s.exam_goal,
      planLabel(s.plan_type),
      s.shift,
      formatCabin(s.seat_no),
      s.locker_no ? `L-${String(s.locker_no).padStart(2, '0')}` : 'None',
      s.valid_till,
      s.status,
      s.present_this_month,
      formatDuration(s.study_minutes_this_month),
    ]);
    downloadCsv(`urban-library-students-${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    showToast('Students CSV downloaded!');
  };

  const handleExportPaymentsCsv = () => {
    const headers = [
      'Receipt ID',
      'Date',
      'Student Name',
      'Phone',
      'Plan',
      'Shift',
      'Months',
      'Mode',
      'UTR Number',
      'Amount (INR)',
      'Status',
      'Note',
    ];
    const rows = filteredPayments.map((p) => [
      p.id,
      String(p.created_at || '').slice(0, 10),
      p.student_name,
      p.phone || '',
      p.plan_label,
      p.shift,
      p.months,
      p.mode,
      p.utr_number || '',
      p.amount,
      p.status,
      p.note || '',
    ]);
    downloadCsv(`urban-library-payments-${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    showToast('Payments CSV downloaded!');
  };

  const handleExportAttendanceCsv = async () => {
    try {
      const month = new Date().toISOString().slice(0, 7);
      const res = await apiRequest(`/owner/export/attendance?month=${month}`);
      const headers = [
        'Date',
        'Student Name',
        'Phone',
        'Shift',
        'Cabin',
        'Check-In',
        'Check-Out',
        'Duration',
        'Method',
      ];
      const rows = (res.records || []).map((r) => [
        r.date,
        r.student_name,
        r.phone,
        r.shift,
        formatCabin(r.seat_used),
        r.check_in_time,
        r.check_out_time || 'Inside',
        formatDuration(r.duration_minutes),
        r.method,
      ]);
      downloadCsv(`urban-library-attendance-${month}.csv`, headers, rows);
      showToast(`Attendance CSV (${month}) downloaded!`);
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleLockerAssign = async (e) => {
    e.preventDefault();
    try {
      await apiRequest(`/owner/lockers/${selectedLocker.locker_no}/assign`, {
        method: 'POST',
        body: JSON.stringify({ student_id: lockerAssignee ? Number(lockerAssignee) : null }),
      });
      setSelectedLocker(null);
      showToast('Locker status updated.');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleSettingsSave = async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest('/owner/settings', {
        method: 'PUT',
        body: JSON.stringify(settingsForm),
      });
      showToast('Library settings saved!');
      onSettingsUpdated(res.settings);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  const filteredStudents = students.filter((s) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.phone.includes(q) ||
      (s.exam_goal || '').toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (stuFilter === 'active') return s.status === 'active' && s.days_left >= 0;
    if (stuFilter === 'expiring') return s.days_left >= 0 && s.days_left <= 7;
    if (stuFilter === 'pending') {
      return (
        s.status === 'pending_cash' ||
        s.status === 'pending_verification' ||
        s.pending_amount > 0
      );
    }
    if (stuFilter === 'Morning' || stuFilter === 'Evening' || stuFilter === 'Full Day') {
      return s.shift === stuFilter;
    }
    return true;
  });

  const filteredPayments = payments.filter((p) => {
    if (payFilter === 'Online') return p.mode === 'Online';
    if (payFilter === 'Cash') return p.mode === 'Cash';
    if (payFilter === 'pending') {
      return p.status === 'pending' || p.status === 'pending_verification';
    }
    return true;
  });

  const openCashEntryFor = (stuId = '') => {
    const target = students.find((s) => s.id === Number(stuId));
    const defaultAmt =
      target?.pending_amount > 0
        ? String(target.pending_amount)
        : target?.shift === 'Full Day'
        ? settings.price_monthly_full
        : settings.price_monthly_shift;
    setCashForm({
      student_id: stuId ? String(stuId) : students[0]?.id ? String(students[0].id) : '',
      amount: defaultAmt || '700',
      months: '1',
      note: 'Counter Cash',
      extend_plan: true,
    });
    setCashModalOpen(true);
  };

  const inputCls =
    'w-full px-3.5 py-2 rounded-lg border border-[#322C27] bg-[#111513] text-[#F4F2EE] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#E5A038]';

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-10 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#B0A99F]">
        <div className="inline-flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[#38B778] animate-pulse" />
          <span>
            Live auto-sync (15s)
            {lastSyncedAt
              ? ` · Updated ${lastSyncedAt.toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}`
              : ''}
          </span>
        </div>
        <button
          type="button"
          onClick={() => loadAll({ silent: false, syncSettings: activeTab !== 'owner-settings' })}
          disabled={refreshing}
          className="btn-outline px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {toast && (
        <div className="p-3.5 rounded-xl bg-[#201B14] border border-[#E5A038]/50 flex items-center justify-between gap-3">
          <span className="text-sm text-[#F0B04A] font-medium">{toast}</span>
          <button type="button" onClick={() => setToast('')} className="text-[#F0B04A] cursor-pointer">
            <X size={16} />
          </button>
        </div>
      )}

      {/* TAB 1: OWNER DASHBOARD */}
      {activeTab === 'owner-dashboard' && (
        <>
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-[#F4F2EE]">Today's Summary</h1>
              <p className="text-[14px] text-[#B0A99F] mt-1">Owner dashboard</p>
            </div>
            <button
              type="button"
              onClick={() => setQrPosterOpen(true)}
              className="btn-outline px-4 py-2 text-xs inline-flex items-center gap-1.5 self-start cursor-pointer"
            >
              <QrCode size={14} /> Attendance QR Poster
            </button>
          </div>

          {/* Row 1: Seats & Present Today */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => onNavigate('owner-seats')}
              className="card-surface p-5 text-left hover:border-[#E5A038] transition-colors cursor-pointer"
            >
              <p className="text-[13px] text-[#B0A99F]">Morning seats</p>
              <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                {metrics.morning_occupied} / {metrics.total_morning_seats}
              </p>
              <p className="text-xs text-[#7D766D] mt-1">{metrics.morning_available} seats available</p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('owner-seats')}
              className="card-surface p-5 text-left hover:border-[#E5A038] transition-colors cursor-pointer"
            >
              <p className="text-[13px] text-[#B0A99F]">Evening seats</p>
              <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                {metrics.evening_occupied} / {metrics.total_evening_seats}
              </p>
              <p className="text-xs text-[#7D766D] mt-1">{metrics.evening_available} seats available</p>
            </button>

            <div className="card-surface p-5">
              <p className="text-[13px] text-[#B0A99F]">Present today</p>
              <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                {metrics.today_present}
                <span className="text-sm font-medium text-[#F0B04A] ml-2">
                  ({metrics.currently_inside_count || 0} inside now)
                </span>
              </p>
              <p className="text-xs text-[#7D766D] mt-1">QR + Desk check-ins</p>
            </div>
          </div>

          {/* Revenue (This Month) */}
          <section className="space-y-3">
            <h2 className="text-[17px] font-semibold text-[#F4F2EE]">Revenue (This Month)</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => {
                  setPayFilter('Online');
                  onNavigate('owner-payments');
                }}
                className="card-surface p-5 text-left hover:border-[#E5A038] transition-colors cursor-pointer"
              >
                <p className="text-[13px] text-[#B0A99F]">Online</p>
                <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                  {formatRupee(metrics.online_this_month)}
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPayFilter('Cash');
                  onNavigate('owner-payments');
                }}
                className="card-surface p-5 text-left hover:border-[#E5A038] transition-colors cursor-pointer"
              >
                <p className="text-[13px] text-[#B0A99F]">Cash</p>
                <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                  {formatRupee(metrics.cash_this_month)}
                </p>
              </button>
            </div>
          </section>

          {/* Needs Attention */}
          <section className="space-y-3">
            <h2 className="text-[17px] font-semibold text-[#F4F2EE]">Needs Attention</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <button
                type="button"
                onClick={() => {
                  setPayFilter('pending');
                  onNavigate('owner-payments');
                }}
                className="card-surface p-5 text-left hover:border-amber-600/70 transition-colors cursor-pointer"
              >
                <p className="text-[13px] text-[#B0A99F]">Fees pending</p>
                <p className="text-[21px] font-bold text-[#F4F2EE] mt-1">
                  {metrics.fees_pending_count} students
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setStuFilter('expiring');
                  onNavigate('owner-students');
                }}
                className="card-surface p-5 text-left hover:border-amber-600/70 transition-colors cursor-pointer"
              >
                <p className="text-[13px] text-[#B0A99F]">Expiring soon</p>
                <p className="text-[21px] font-bold text-[#F4F2EE] mt-1">
                  {metrics.expiring_soon_count} students
                </p>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('owner-lockers')}
                className="card-surface p-5 text-left hover:border-[#E5A038] transition-colors cursor-pointer"
              >
                <p className="text-[13px] text-[#B0A99F]">Available lockers</p>
                <p className="text-[21px] font-bold text-[#F4F2EE] mt-1">
                  {metrics.available_lockers}
                </p>
              </button>
            </div>
          </section>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => openCashEntryFor('')}
              className="btn-primary px-5 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
            >
              <IndianRupee size={15} /> Record Cash Payment
            </button>
            <button
              type="button"
              onClick={openAddStudentModal}
              className="btn-outline px-5 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
            >
              <UserPlus size={15} /> Add Student
            </button>
          </div>

          {/* Actionable Feeds */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
            <div className="card-surface p-5 space-y-3">
              <h3 className="text-[15px] font-semibold text-[#F4F2EE]">
                Pending Payment Approvals ({pending_payments.length})
              </h3>
              {pending_payments.length === 0 ? (
                <p className="text-xs text-[#7D766D]">No pending cash or UPI verification requests.</p>
              ) : (
                <div className="divide-y divide-[#2A2521]">
                  {pending_payments.map((p) => {
                    const isUpi = p.status === 'pending_verification';
                    return (
                      <div key={p.id} className="py-3 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-[#F4F2EE]">{p.student_name}</p>
                          <p className="text-xs text-[#B0A99F]">
                            {p.plan_label} · {p.shift} · {formatRupee(p.amount)}
                          </p>
                          {p.utr_number && (
                            <p className="text-[11px] font-mono text-[#F0B04A] mt-0.5">
                              UTR: {p.utr_number}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleApprovePending(p.id, isUpi)}
                            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-[#1D6FD1] text-white hover:bg-[#2780EB] cursor-pointer"
                          >
                            {isUpi ? 'Verify & Activate ✓' : 'Cash Received ✓'}
                          </button>
                          {isUpi && (
                            <button
                              type="button"
                              onClick={() => handleRejectPending(p.id)}
                              className="text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-red-700/60 text-red-400 hover:bg-red-950/40 cursor-pointer"
                            >
                              Reject
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="card-surface p-5 space-y-3">
              <h3 className="text-[15px] font-semibold text-[#F4F2EE]">
                Expiring Soon (Within 7 Days)
              </h3>
              {expiring_soon.length === 0 ? (
                <p className="text-xs text-[#7D766D]">No plans expiring in the next 7 days.</p>
              ) : (
                <div className="divide-y divide-[#2A2521]">
                  {expiring_soon.map((s) => (
                    <div key={s.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-[#F4F2EE]">{s.name}</p>
                        <p className="text-xs text-amber-400 font-medium">
                          {s.days_left === 0
                            ? 'Expires today'
                            : `${s.days_left} days left (${formatDateIndian(s.valid_till)})`}
                        </p>
                      </div>
                      <a
                        href={buildWhatsAppLink(
                          s.phone,
                          `Hello ${s.name}! Your ${s.shift} plan at ${settings.library_name} expires on ${formatDateIndian(
                            s.valid_till
                          )}. Please renew on time to keep your seat.`
                        )}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-[#201B14] text-[#F0B04A] border border-[#E5A038] hover:bg-[#22382B] inline-flex items-center gap-1 shrink-0"
                      >
                        <MessageCircle size={13} /> Remind
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Today's Live Check-ins */}
          <div className="card-surface p-5 space-y-3">
            <h3 className="text-[15px] font-semibold text-[#F4F2EE]">
              Live Check-ins Today ({recent_checkins.length})
            </h3>
            {recent_checkins.length === 0 ? (
              <p className="text-xs text-[#7D766D]">No students have checked in yet today.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {recent_checkins.map((c) => (
                  <div
                    key={c.id}
                    className="px-3 py-2 rounded-lg bg-[#111513] border border-[#2A2521] text-xs flex items-center gap-2"
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        c.check_out_at ? 'bg-[#7D766D]' : 'bg-emerald-400'
                      }`}
                    />
                    <span className="font-semibold text-[#F4F2EE]">{c.name}</span>
                    <span className="text-[#B0A99F]">
                      {c.check_in_time}
                      {c.check_out_time ? ` – ${c.check_out_time}` : ''}
                    </span>
                    {c.seat_used && (
                      <span className="text-[#F0B04A] font-medium">{formatCabin(c.seat_used)}</span>
                    )}
                    {c.duration_minutes > 0 && (
                      <span className="text-[#7CC0FF]">({formatDuration(c.duration_minutes)})</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: STUDENTS */}
      {activeTab === 'owner-students' && (
        <section className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold text-[#F4F2EE]">Students ({students.length})</h1>
              <p className="text-sm text-[#B0A99F]">Member directory, attendance, and fee status</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 self-start">
              <button
                type="button"
                onClick={handleExportStudentsCsv}
                className="btn-outline px-3.5 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download size={14} /> Students CSV
              </button>
              <button
                type="button"
                onClick={handleExportAttendanceCsv}
                className="btn-outline px-3.5 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download size={14} /> Attendance CSV
              </button>
              <button
                type="button"
                onClick={openAddStudentModal}
                className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5 cursor-pointer"
              >
                <UserPlus size={15} /> Add Student
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3.5 top-3 text-[#7D766D]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, mobile, or exam..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[#2A2521] bg-[#171513] text-[#F4F2EE] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#E5A038]"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'all', label: 'All' },
                { id: 'active', label: 'Active' },
                { id: 'expiring', label: 'Expiring' },
                { id: 'pending', label: 'Fee Pending' },
                { id: 'Morning', label: 'Morning' },
                { id: 'Evening', label: 'Evening' },
                { id: 'Full Day', label: 'Full Day' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStuFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    stuFilter === f.id
                      ? 'bg-[#1D6FD1] text-white'
                      : 'bg-[#171513] border border-[#2A2521] text-[#B0A99F] hover:bg-[#201B14]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="card-surface overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#121110] text-[#B0A99F] text-xs uppercase border-b border-[#2A2521]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Student</th>
                  <th className="px-4 py-3 font-semibold">Plan & Shift</th>
                  <th className="px-4 py-3 font-semibold">Seat / Locker</th>
                  <th className="px-4 py-3 font-semibold">Valid Till</th>
                  <th className="px-4 py-3 font-semibold">Attendance</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2A2521]">
                {filteredStudents.map((s) => (
                  <tr key={s.id} className="hover:bg-[#221E1B]">
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-[#F4F2EE]">{s.name}</p>
                      <p className="text-xs text-[#B0A99F]">
                        {s.phone} · {s.exam_goal}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-[#F4F2EE]">{s.shift}</p>
                      <p className="text-xs text-[#7D766D]">{planLabel(s.plan_type)}</p>
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <p className="font-medium text-[#F4F2EE]">{formatCabin(s.seat_no)}</p>
                      <p className="text-[#7D766D]">
                        {s.locker_no ? `L-${String(s.locker_no).padStart(2, '0')}` : 'No Locker'}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-xs font-medium text-[#F4F2EE]">
                        {formatDateIndian(s.valid_till)}
                      </p>
                      {s.status === 'pending_cash' ? (
                        <span className="inline-block mt-0.5 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-950/70 text-amber-300">
                          Cash Pending
                        </span>
                      ) : s.status === 'pending_verification' ? (
                        <span className="inline-block mt-0.5 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-950/70 text-amber-300">
                          UPI Pending
                        </span>
                      ) : s.days_left < 0 ? (
                        <span className="inline-block mt-0.5 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-950/70 text-red-300">
                          Expired
                        </span>
                      ) : s.days_left <= 7 ? (
                        <span className="inline-block mt-0.5 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-950/70 text-orange-300">
                          {s.days_left}d left
                        </span>
                      ) : (
                        <span className="inline-block mt-0.5 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#201B14] text-[#F0B04A]">
                          Active
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <p className="font-medium">
                        {s.present_this_month}d · {formatDuration(s.study_minutes_this_month)}
                      </p>
                      {s.currently_inside ? (
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="text-emerald-400 font-medium">
                            Inside ({s.checked_in_today})
                          </span>
                          <button
                            type="button"
                            onClick={() => handleManualCheckout(s)}
                            className="text-[#7CC0FF] underline cursor-pointer"
                          >
                            Check Out
                          </button>
                        </div>
                      ) : s.checked_in_today ? (
                        <span className="text-[#7D766D]">
                          {s.checked_in_today} – {s.checked_out_today}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleManualCheckin(s)}
                          className="text-[#F0B04A] underline cursor-pointer"
                        >
                          Mark Present
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          title="Cash Entry"
                          onClick={() => openCashEntryFor(s.id)}
                          className="p-1.5 rounded-lg border border-[#2A2521] text-[#F0B04A] hover:bg-[#201B14] cursor-pointer"
                        >
                          <IndianRupee size={14} />
                        </button>
                        <button
                          type="button"
                          title="Reset Temp PIN"
                          onClick={() => handleResetTempPin(s)}
                          className="p-1.5 rounded-lg border border-[#2A2521] text-[#7CC0FF] hover:bg-[#162231] cursor-pointer"
                        >
                          <KeyRound size={14} />
                        </button>
                        <button
                          type="button"
                          title="Edit"
                          onClick={() => setEditStu({ ...s })}
                          className="p-1.5 rounded-lg border border-[#2A2521] text-[#B0A99F] hover:bg-[#221E1B] cursor-pointer"
                        >
                          <Edit3 size={14} />
                        </button>
                        <button
                          type="button"
                          title="Delete"
                          onClick={() => handleDeleteStudent(s)}
                          className="p-1.5 rounded-lg border border-[#2A2521] text-red-400 hover:bg-red-950/40 cursor-pointer"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: SEATS */}
      {activeTab === 'owner-seats' && seatsData && (
        <section className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold text-[#F4F2EE]">Cabin Seats Map</h1>
              <p className="text-sm text-[#B0A99F]">
                Morning: {seatsData.occupancy.morning_occupied}/{seatsData.occupancy.total_morning_seats} ·
                Evening: {seatsData.occupancy.evening_occupied}/{seatsData.occupancy.total_evening_seats} · Click any cabin (A-1..A-{seatsData.seats.length}) to assign
              </p>
            </div>
            <div className="flex gap-1.5">
              {[
                { id: 'all', label: 'All Shifts' },
                { id: 'Morning', label: 'Morning' },
                { id: 'Evening', label: 'Evening' },
                { id: 'present', label: 'Present Today' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSeatShiftView(t.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    seatShiftView === t.id
                      ? 'bg-[#1D6FD1] text-white'
                      : 'bg-[#171513] border border-[#2A2521] text-[#B0A99F]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-3">
            {seatsData.seats.map((seat) => {
              const hasM = Boolean(seat.morning_holder);
              const hasE = Boolean(seat.evening_holder);
              const isPresent = Boolean(seat.present_today);

              let highlighted = false;
              if (seatShiftView === 'Morning' && hasM) highlighted = true;
              if (seatShiftView === 'Evening' && hasE) highlighted = true;
              if (seatShiftView === 'present' && isPresent) highlighted = true;
              if (seatShiftView === 'all' && (hasM || hasE)) highlighted = true;

              return (
                <button
                  key={seat.seat_no}
                  type="button"
                  onClick={() => {
                    setSelectedSeat(seat);
                    setSeatMorningId(seat.morning_holder?.id ? String(seat.morning_holder.id) : '');
                    setSeatEveningId(seat.evening_holder?.id ? String(seat.evening_holder.id) : '');
                  }}
                  className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                    isPresent && seatShiftView === 'present'
                      ? 'bg-[#1D6FD1] text-white border-[#E5A038]'
                      : highlighted
                      ? 'bg-[#201B14] border-[#E5A038]/60 hover:border-[#E5A038]'
                      : 'bg-[#171513] border-[#2A2521] hover:border-[#1D6FD1]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1D6FD1] text-white">
                      <Armchair size={12} /> {formatCabin(seat.seat_no)}
                    </span>
                    {isPresent && (
                      <span
                        className={`h-2 w-2 rounded-full ${
                          seat.present_today.currently_inside ? 'bg-emerald-400' : 'bg-[#7D766D]'
                        }`}
                        title={seat.present_today.currently_inside ? 'Inside Now' : 'Checked Out'}
                      />
                    )}
                  </div>
                  <div className="mt-2 space-y-0.5 text-[11px] text-[#B0A99F]">
                    <p className="truncate">
                      <span className="opacity-70">AM:</span>{' '}
                      {seat.morning_holder ? seat.morning_holder.name.split(' ')[0] : 'Empty'}
                    </p>
                    <p className="truncate">
                      <span className="opacity-70">PM:</span>{' '}
                      {seat.evening_holder ? seat.evening_holder.name.split(' ')[0] : 'Empty'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 4: PAYMENTS */}
      {activeTab === 'owner-payments' && (
        <section className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold text-[#F4F2EE]">Payments Ledger</h1>
              <p className="text-sm text-[#B0A99F]">
                Online: {formatRupee(metrics.online_this_month)} · Cash:{' '}
                {formatRupee(metrics.cash_this_month)} (this month)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 self-start">
              <button
                type="button"
                onClick={handleExportPaymentsCsv}
                className="btn-outline px-3.5 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download size={14} /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => openCashEntryFor('')}
                className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5 cursor-pointer"
              >
                <IndianRupee size={15} /> Record Cash Payment
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            {[
              { id: 'all', label: 'All' },
              { id: 'Online', label: 'Online' },
              { id: 'Cash', label: 'Cash' },
              { id: 'pending', label: 'Pending Approval' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setPayFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                  payFilter === f.id
                    ? 'bg-[#1D6FD1] text-white'
                    : 'bg-[#171513] border border-[#2A2521] text-[#B0A99F]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="card-surface overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#121110] text-[#B0A99F] text-xs uppercase border-b border-[#2A2521]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Date</th>
                  <th className="px-4 py-3 font-semibold">Student</th>
                  <th className="px-4 py-3 font-semibold">Plan</th>
                  <th className="px-4 py-3 font-semibold">Mode</th>
                  <th className="px-4 py-3 font-semibold">Amount</th>
                  <th className="px-4 py-3 font-semibold text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2A2521]">
                {filteredPayments.map((p) => (
                  <tr key={p.id} className="hover:bg-[#221E1B]">
                    <td className="px-4 py-3.5 text-xs whitespace-nowrap">
                      {formatDateIndian(p.created_at)}
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-[#F4F2EE]">{p.student_name}</p>
                      <p className="text-xs text-[#7D766D]">{p.note}</p>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[#B0A99F]">
                      {p.plan_label} · {p.shift}
                    </td>
                    <td className="px-4 py-3.5 text-xs font-medium">{p.mode}</td>
                    <td className="px-4 py-3.5 font-semibold text-[#F4F2EE]">
                      {formatRupee(p.amount)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      {p.status === 'paid' ? (
                        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[#201B14] text-[#F0B04A]">
                          Paid
                        </span>
                      ) : p.status === 'rejected' ? (
                        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-red-950/70 text-red-300">
                          Rejected
                        </span>
                      ) : p.status === 'pending_verification' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleApprovePending(p.id, true)}
                            className="text-xs font-semibold px-3 py-1 rounded-lg bg-[#1D6FD1] text-white hover:bg-[#2780EB] cursor-pointer"
                          >
                            Verify UTR ✓
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRejectPending(p.id)}
                            className="text-xs font-semibold px-2.5 py-1 rounded-lg border border-red-700/60 text-red-400 hover:bg-red-950/40 cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleApprovePending(p.id, false)}
                          className="text-xs font-semibold px-3 py-1 rounded-lg bg-[#1D6FD1] text-white hover:bg-[#2780EB] cursor-pointer"
                        >
                          Mark Cash Received
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 5: LOCKERS */}
      {activeTab === 'owner-lockers' && (
        <section className="space-y-5">
          <div>
            <h1 className="text-2xl font-bold text-[#F4F2EE]">Lockers ({lockers.length})</h1>
            <p className="text-sm text-[#B0A99F]">
              {metrics.available_lockers} lockers available · Click any locker to assign or release
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {lockers.map((l) => {
              const occupied = l.status === 'occupied';
              return (
                <button
                  key={l.locker_no}
                  type="button"
                  onClick={() => {
                    setSelectedLocker(l);
                    setLockerAssignee(l.student_id ? String(l.student_id) : '');
                  }}
                  className={`p-4 text-left cursor-pointer transition-all ${
                    occupied ? 'card-selected' : 'card-surface hover:border-[#E5A038]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-[#F4F2EE]">
                      L-{String(l.locker_no).padStart(2, '0')}
                    </span>
                    <Lock size={14} className={occupied ? 'text-[#F0B04A]' : 'text-[#7D766D]'} />
                  </div>
                  <p className="text-xs mt-2 truncate font-medium text-[#B0A99F]">
                    {occupied ? l.student_name : 'Available'}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 6: SETTINGS */}
      {activeTab === 'owner-settings' && settingsForm && (
        <section className="space-y-5">
          <div>
            <h1 className="text-2xl font-bold text-[#F4F2EE]">Library Settings</h1>
            <p className="text-sm text-[#B0A99F]">
              Manage timings, fees, address, and seat capacity here
            </p>
          </div>

          <form onSubmit={handleSettingsSave} className="card-surface p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Library Name</label>
                <input
                  type="text"
                  value={settingsForm.library_name || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, library_name: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">WhatsApp Number (with 91)</label>
                <input
                  type="text"
                  value={settingsForm.whatsapp || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, whatsapp: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Address</label>
                <input
                  type="text"
                  value={settingsForm.address || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, address: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Google Maps Link</label>
                <input
                  type="url"
                  value={settingsForm.maps_url || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, maps_url: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Morning Timing</label>
                <input
                  type="text"
                  value={settingsForm.morning_timing || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, morning_timing: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Evening Timing</label>
                <input
                  type="text"
                  value={settingsForm.evening_timing || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, evening_timing: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Full Day Timing</label>
                <input
                  type="text"
                  value={settingsForm.full_timing || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, full_timing: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Total Morning Seats</label>
                <input
                  type="number"
                  min="1"
                  value={settingsForm.total_morning_seats || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, total_morning_seats: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Total Evening Seats</label>
                <input
                  type="number"
                  min="1"
                  value={settingsForm.total_evening_seats || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, total_evening_seats: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Total Lockers</label>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={settingsForm.total_lockers || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, total_lockers: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Monthly Shift Price (₹)</label>
                <input
                  type="number"
                  value={settingsForm.price_monthly_shift || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, price_monthly_shift: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Monthly Full Day Price (₹)</label>
                <input
                  type="number"
                  value={settingsForm.price_monthly_full || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, price_monthly_full: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">3 Months Saver Price (₹)</label>
                <input
                  type="number"
                  value={settingsForm.price_quarterly || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, price_quarterly: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Locker Monthly Fee (₹)</label>
                <input
                  type="number"
                  value={settingsForm.locker_fee || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, locker_fee: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Registration Fee (₹)</label>
                <input
                  type="number"
                  value={settingsForm.registration_fee || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, registration_fee: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Security Deposit (₹)</label>
                <input
                  type="number"
                  value={settingsForm.security_deposit || ''}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, security_deposit: e.target.value })
                  }
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">UPI ID</label>
                <input
                  type="text"
                  value={settingsForm.upi_id || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, upi_id: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Daily Check-in QR Code</label>
                <input
                  type="text"
                  value={settingsForm.daily_qr_code || ''}
                  onChange={(e) => setSettingsForm({ ...settingsForm, daily_qr_code: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>

            <button type="submit" className="btn-primary px-6 py-2.5 text-sm inline-flex items-center gap-2 cursor-pointer">
              <Save size={15} /> Save Settings
            </button>
          </form>

          <div className="card-surface p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-red-900/40">
            <div>
              <h3 className="text-sm font-semibold text-[#F4F2EE]">Go Live / Clear Demo Records</h3>
              <p className="text-xs text-[#B0A99F] mt-0.5">
                Removes all students, payments, and attendance logs while keeping your library settings and locker slots intact.
              </p>
            </div>
            <button
              type="button"
              onClick={handleResetDemoData}
              className="px-4 py-2 rounded-lg border border-red-700/60 text-red-400 hover:bg-red-950/40 text-xs font-semibold cursor-pointer shrink-0"
            >
              Clear All Student Records
            </button>
          </div>
        </section>
      )}

      {/* MODAL: Cash Payment Entry */}
      {cashModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <form
            onSubmit={handleCashSubmit}
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#2A2521] shrink-0">
              <h3 className="text-lg font-bold text-[#F4F2EE]">Record Cash Payment</h3>
              <button
                type="button"
                onClick={() => setCashModalOpen(false)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto overscroll-contain flex-1 min-h-0">
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Select Student</label>
                <select
                  required
                  value={cashForm.student_id}
                  onChange={(e) => setCashForm({ ...cashForm, student_id: e.target.value })}
                  className={inputCls}
                >
                  <option value="">-- Select Student --</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.phone}) — {s.shift}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Amount (₹)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    required
                    value={cashForm.amount}
                    onChange={(e) => setCashForm({ ...cashForm, amount: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Months</label>
                  <select
                    value={cashForm.months}
                    onChange={(e) => setCashForm({ ...cashForm, months: e.target.value })}
                    className={inputCls}
                  >
                    <option value="1">1 Month</option>
                    <option value="3">3 Months</option>
                    <option value="6">6 Months</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">Note</label>
                <input
                  type="text"
                  value={cashForm.note}
                  onChange={(e) => setCashForm({ ...cashForm, note: e.target.value })}
                  className={inputCls}
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#F4F2EE] cursor-pointer">
                <input
                  type="checkbox"
                  checked={cashForm.extend_plan}
                  onChange={(e) => setCashForm({ ...cashForm, extend_plan: e.target.checked })}
                  className="accent-[#E5A038]"
                />
                Automatically extend validity date
              </label>
            </div>

            <div className="px-5 py-4 border-t border-[#2A2521] bg-[#171513] shrink-0">
              <button type="submit" className="btn-primary w-full py-3 text-sm cursor-pointer">
                Save Cash Entry
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Add Student */}
      {addStuOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <form
            noValidate
            onSubmit={handleAddStudent}
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-lg w-full max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#2A2521] shrink-0">
              <h3 className="text-lg font-bold text-[#F4F2EE]">Add Student</h3>
              <button
                type="button"
                onClick={() => setAddStuOpen(false)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto overscroll-contain flex-1 min-h-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={addForm.name}
                    onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Mobile *</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    required
                    value={addForm.phone}
                    onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Exam Goal</label>
                  <input
                    type="text"
                    value={addForm.exam_goal}
                    onChange={(e) => setAddForm({ ...addForm, exam_goal: e.target.value })}
                    placeholder="BPSC / SSC / NEET"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Plan</label>
                  <select
                    value={addForm.plan_type}
                    onChange={(e) => setAddForm({ ...addForm, plan_type: e.target.value })}
                    className={inputCls}
                  >
                    <option value="monthly_shift">Monthly · Shift Wise</option>
                    <option value="monthly_full">Monthly · Full Day</option>
                    <option value="quarterly">3 Months Saver</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Shift</label>
                  <select
                    value={addForm.plan_type === 'monthly_shift' ? addForm.shift : 'Full Day'}
                    disabled={addForm.plan_type !== 'monthly_shift'}
                    onChange={(e) => setAddForm({ ...addForm, shift: e.target.value })}
                    className={inputCls}
                  >
                    <option value="Morning">Morning</option>
                    <option value="Evening">Evening</option>
                    <option value="Full Day">Full Day</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Seat No. (optional)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={addForm.seat_no}
                    onChange={(e) => setAddForm({ ...addForm, seat_no: e.target.value })}
                    placeholder="Blank = Free Seat"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Locker No. (optional)</label>
                  <select
                    value={addForm.locker_no}
                    onChange={(e) => setAddForm({ ...addForm, locker_no: e.target.value })}
                    className={inputCls}
                  >
                    <option value="">No Locker</option>
                    {lockers
                      .filter((l) => l.status === 'available')
                      .map((l) => (
                        <option key={l.locker_no} value={l.locker_no}>
                          Locker #{l.locker_no}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Fees Collected (₹)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={addForm.amount_paid}
                    onChange={(e) => setAddForm({ ...addForm, amount_paid: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>

              <p className="text-[11px] text-[#7D766D]">
                A random 6-digit temporary PIN will be generated automatically; the student must set their own personal password on first sign-in.
              </p>
            </div>

            <div className="px-5 py-4 border-t border-[#2A2521] bg-[#171513] shrink-0 space-y-2.5">
              {addStuError && (
                <p className="text-xs text-[#F28B82] bg-[#2B1517] border border-[#E05252]/40 rounded-lg px-3 py-2">
                  {addStuError}
                </p>
              )}
              <button
                type="submit"
                disabled={addStuSaving}
                className="btn-primary w-full py-3 text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {addStuSaving ? 'Adding Student...' : 'Add Student & Generate PIN'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Edit Student */}
      {editStu && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <form
            onSubmit={handleEditSave}
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#2A2521] shrink-0">
              <h3 className="text-lg font-bold text-[#F4F2EE]">Edit: {editStu.name}</h3>
              <button
                type="button"
                onClick={() => setEditStu(null)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto overscroll-contain flex-1 min-h-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Full Name</label>
                  <input
                    type="text"
                    value={editStu.name}
                    onChange={(e) => setEditStu({ ...editStu, name: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Shift</label>
                  <select
                    value={editStu.shift}
                    onChange={(e) => setEditStu({ ...editStu, shift: e.target.value })}
                    className={inputCls}
                  >
                    <option value="Morning">Morning</option>
                    <option value="Evening">Evening</option>
                    <option value="Full Day">Full Day</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Valid Till</label>
                  <input
                    type="date"
                    value={editStu.valid_till}
                    onChange={(e) => setEditStu({ ...editStu, valid_till: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Seat No.</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={editStu.seat_no || ''}
                    onChange={(e) => setEditStu({ ...editStu, seat_no: e.target.value })}
                    placeholder="Free Seat"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">Status</label>
                  <select
                    value={editStu.status}
                    onChange={(e) => setEditStu({ ...editStu, status: e.target.value })}
                    className={inputCls}
                  >
                    <option value="active">Active</option>
                    <option value="pending_verification">UPI Pending</option>
                    <option value="pending_cash">Pending Cash</option>
                    <option value="expired">Expired</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="px-5 py-4 border-t border-[#2A2521] bg-[#171513] shrink-0">
              <button type="submit" className="btn-primary w-full py-3 text-sm cursor-pointer">
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Locker Assign */}
      {selectedLocker && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <form
            onSubmit={handleLockerAssign}
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#F4F2EE]">
                Locker L-{String(selectedLocker.locker_no).padStart(2, '0')}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedLocker(null)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                Assign to Student (or leave Available)
              </label>
              <select
                value={lockerAssignee}
                onChange={(e) => setLockerAssignee(e.target.value)}
                className={inputCls}
              >
                <option value="">-- Release Locker (Available) --</option>
                {students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.phone})
                  </option>
                ))}
              </select>
            </div>

            <button type="submit" className="btn-primary w-full py-2.5 text-sm cursor-pointer">
              Update Locker
            </button>
          </form>
        </div>
      )}

      {/* MODAL: Assign Cabin Seat */}
      {selectedSeat && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <form
            onSubmit={handleSeatAssign}
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#F4F2EE]">
                Cabin {formatCabin(selectedSeat.seat_no)}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedSeat(null)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                Morning / Full Day Student
              </label>
              <select
                value={seatMorningId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSeatMorningId(val);
                  const chosen = students.find((s) => String(s.id) === val);
                  if (chosen?.shift === 'Full Day') setSeatEveningId('');
                }}
                className={inputCls}
              >
                <option value="">-- Open / Unassigned --</option>
                {students
                  .filter((s) => s.shift === 'Morning' || s.shift === 'Full Day')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.shift})
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                Evening Student
              </label>
              <select
                value={seatEveningId}
                disabled={
                  students.find((s) => String(s.id) === seatMorningId)?.shift === 'Full Day'
                }
                onChange={(e) => setSeatEveningId(e.target.value)}
                className={inputCls}
              >
                <option value="">-- Open / Unassigned --</option>
                {students
                  .filter((s) => s.shift === 'Evening')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} (Evening)
                    </option>
                  ))}
              </select>
            </div>

            <button type="submit" className="btn-primary w-full py-2.5 text-sm cursor-pointer">
              Save Cabin Assignment
            </button>
          </form>
        </div>
      )}

      {/* MODAL: One-Time Temporary PIN Display */}
      {tempPinModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <div className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#F4F2EE] inline-flex items-center gap-2">
                <KeyRound size={17} className="text-[#F0B04A]" /> {tempPinModal.title}
              </h3>
              <button
                type="button"
                onClick={() => setTempPinModal(null)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="bg-[#0D0C0B] rounded-xl p-4 border border-[#2A2521] text-center space-y-1.5">
              <p className="text-xs text-[#B0A99F]">
                {tempPinModal.name} · {tempPinModal.phone}
              </p>
              <p className="text-3xl font-mono font-bold tracking-widest text-[#F0B04A]">
                {tempPinModal.temp_pin}
              </p>
              <p className="text-[11px] text-[#7D766D]">
                One-time temporary PIN. Student will set their own password on first login.
              </p>
            </div>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const text = `The Urban Library Login\nMobile: ${tempPinModal.phone}\nTemp PIN: ${tempPinModal.temp_pin}\nPortal: ${window.location.origin}`;
                  navigator.clipboard?.writeText(text);
                  setCopiedPin(true);
                }}
                className="btn-outline flex-1 py-2.5 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy size={14} /> {copiedPin ? 'Copied!' : 'Copy Details'}
              </button>
              <a
                href={buildWhatsAppLink(
                  tempPinModal.phone,
                  `Welcome to ${settings.library_name}! Your Student Portal login:\nMobile: ${tempPinModal.phone}\nTemporary PIN: ${tempPinModal.temp_pin}\nSign in at ${window.location.origin} and set your personal password.`
                )}
                target="_blank"
                rel="noreferrer"
                className="btn-primary flex-1 py-2.5 text-xs inline-flex items-center justify-center gap-1.5"
              >
                <MessageCircle size={14} /> Send on WhatsApp
              </a>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Printable Attendance QR Poster */}
      {qrPosterOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex justify-center items-start sm:items-center overflow-y-auto overscroll-contain p-3 sm:p-4">
          <div className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 text-center space-y-4 shadow-2xl">
            <div className="flex items-center justify-between text-left">
              <span className="text-xs font-semibold text-[#F0B04A] uppercase">
                {settings.library_name}
              </span>
              <button
                type="button"
                onClick={() => setQrPosterOpen(false)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <h3 className="text-xl font-bold text-[#F4F2EE]">Attendance Check-in QR</h3>
            <p className="text-xs text-[#B0A99F]">
              Scan this QR code from the Student Portal to mark daily attendance
            </p>
            <div className="bg-white p-4 rounded-xl inline-block">
              <QRCodeSVG value={settings.daily_qr_code || 'URBAN-DHANBAD-2026'} size={180} fgColor="#1D6FD1" />
            </div>
            <p className="font-mono text-sm font-bold text-[#F0B04A]">
              {settings.daily_qr_code || 'URBAN-DHANBAD-2026'}
            </p>
            <button
              type="button"
              onClick={() => window.print()}
              className="btn-primary w-full py-2.5 text-sm cursor-pointer"
            >
              Print QR Poster
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
