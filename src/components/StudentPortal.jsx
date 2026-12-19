import React, { useState, useEffect, useCallback, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  QrCode,
  RefreshCw,
  CheckCircle2,
  Clock,
  Lock,
  MessageCircle,
  X,
  Receipt,
  CalendarDays,
  AlertCircle,
  LogOut,
  Camera,
  BadgeCheck,
  KeyRound,
} from 'lucide-react';
import {
  apiRequest,
  formatRupee,
  formatDateIndian,
  buildWhatsAppLink,
  formatCabin,
  formatDuration,
} from '../lib/api';
import { openRazorpayCheckout } from '../lib/razorpay';
import DigitalIdCardModal from './DigitalIdCardModal';
import PasswordInput from './PasswordInput';
import YoupiCheckoutModal from './YoupiCheckoutModal';

export default function StudentPortal({ studentId, activeTab, joinNotice, onDismissNotice }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState('');

  // QR Check-in modal + Camera scanner
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrInput, setQrInput] = useState('');
  const [seatInput, setSeatInput] = useState('');
  const [qrError, setQrError] = useState('');
  const [qrBusy, setQrBusy] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const scannerRef = useRef(null);

  // Digital ID Card modal
  const [idCardOpen, setIdCardOpen] = useState(false);

  // Renew modal
  const [renewOpen, setRenewOpen] = useState(false);
  const [renewStep, setRenewStep] = useState('choose'); // choose | upi
  const [renewPlan, setRenewPlan] = useState('monthly_shift');
  const [renewShift, setRenewShift] = useState('Morning');
  const [renewLocker, setRenewLocker] = useState(false);
  const [renewUtr, setRenewUtr] = useState('');
  const [renewError, setRenewError] = useState('');
  const [renewBusy, setRenewBusy] = useState(false);
  const [youpiSession, setYoupiSession] = useState(null);

  // Receipt modal
  const [receiptPayment, setReceiptPayment] = useState(null);

  // Change Password modal / First-login force change
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  const loadStudentData = useCallback(async () => {
    try {
      const res = await apiRequest(`/student/${studentId}`);
      setData(res);
      setRenewPlan(res.student.plan_type || 'monthly_shift');
      setRenewShift(res.student.shift === 'Full Day' ? 'Morning' : res.student.shift || 'Morning');
      setRenewLocker(Boolean(res.student.locker_no));
      setSeatInput(res.student.seat_no ? String(res.student.seat_no) : '');
    } catch (err) {
      setToast(err.message);
    } finally {
      setLoading(false);
    }
  }, [studentId]);

  useEffect(() => {
    loadStudentData();
  }, [loadStudentData]);

  const stopCamera = useCallback(async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch {
        // ignore if already stopped
      }
      scannerRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    if (!qrModalOpen) {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [qrModalOpen, stopCamera]);

  const handleCheckIn = useCallback(
    async (overrideCode) => {
      setQrBusy(true);
      setQrError('');
      try {
        await stopCamera();
        const res = await apiRequest(`/student/${studentId}/checkin`, {
          method: 'POST',
          body: JSON.stringify({
            qr_code: overrideCode ?? qrInput,
            seat_used: seatInput ? Number(seatInput) : data?.student?.seat_no,
          }),
        });
        setToast(res.message);
        setQrModalOpen(false);
        await loadStudentData();
      } catch (err) {
        setQrError(err.message);
      } finally {
        setQrBusy(false);
      }
    },
    [studentId, qrInput, seatInput, data, loadStudentData, stopCamera]
  );

  if (loading || !data) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-12 text-sm text-[#B0A99F]">
        Loading student portal...
      </div>
    );
  }

  const { student, attendance, payments, settings, razorpay, youpi } = data;
  const firstName = student.name.split(' ')[0];
  const isExpiringSoon = student.days_left >= 0 && student.days_left <= 5;
  const isExpired = student.days_left < 0;

  const startCameraScanner = async () => {
    setQrError('');
    setCameraActive(true);
    // Allow React to mount #qr-camera-region
    setTimeout(async () => {
      try {
        const scanner = new Html5Qrcode('qr-camera-region');
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 210, height: 210 } },
          (decodedText) => {
            handleCheckIn(decodedText);
          },
          () => {}
        );
      } catch (err) {
        setCameraActive(false);
        scannerRef.current = null;
        setQrError(
          err?.message || 'Camera access unavailable. Use the quick tap or manual code below.'
        );
      }
    }, 80);
  };

  const handleCheckOut = async () => {
    setQrBusy(true);
    try {
      const res = await apiRequest(`/student/${studentId}/checkout`, { method: 'POST' });
      setToast(res.message);
      await loadStudentData();
    } catch (err) {
      setToast(err.message);
    } finally {
      setQrBusy(false);
    }
  };

  const handleRenew = async (paymentMode) => {
    const cleanUtr = renewUtr.replace(/\s+/g, '');
    if (paymentMode === 'Online' && !/^\d{12}$/.test(cleanUtr)) {
      setRenewError('Please enter a valid 12-digit UPI UTR / Reference Number.');
      return;
    }
    setRenewBusy(true);
    setRenewError('');
    try {
      await apiRequest(`/student/${student.id}/renew`, {
        method: 'POST',
        body: JSON.stringify({
          plan_type: renewPlan,
          shift: renewPlan === 'monthly_shift' ? renewShift : 'Full Day',
          include_locker: renewLocker,
          payment_mode: paymentMode,
          utr_number: paymentMode === 'Online' ? cleanUtr : undefined,
        }),
      });
      setRenewOpen(false);
      setRenewStep('choose');
      setRenewUtr('');
      setToast(
        paymentMode === 'Online'
          ? 'Renewal UTR submitted! Plan will extend once the owner verifies payment.'
          : 'Renewal request submitted. Please pay cash at the counter.'
      );
      await loadStudentData();
    } catch (err) {
      setRenewError(err.message);
    } finally {
      setRenewBusy(false);
    }
  };

  const buildRenewOrderBody = () => ({
    plan_type: renewPlan,
    shift: renewPlan === 'monthly_shift' ? renewShift : 'Full Day',
    include_locker: renewLocker,
  });

  const handleRenewYoupi = async () => {
    setRenewError('');
    setRenewBusy(true);
    try {
      const orderRes = await apiRequest(`/student/${student.id}/youpi-order`, {
        method: 'POST',
        body: JSON.stringify(buildRenewOrderBody()),
      });
      setYoupiSession({
        orderId: orderRes.order_id,
        paymentId: orderRes.payment_id,
        checkoutUrl: orderRes.checkout_url,
        amount: orderRes.amount,
        title: `${settings.library_name || 'The Urban Library'} · Renewal UPI`,
      });
    } catch (err) {
      setRenewError(err.message);
    } finally {
      setRenewBusy(false);
    }
  };

  const handleRenewRazorpay = async () => {
    setRenewError('');
    setRenewBusy(true);
    try {
      const orderRes = await apiRequest(`/student/${student.id}/razorpay-order`, {
        method: 'POST',
        body: JSON.stringify(buildRenewOrderBody()),
      });

      const rpRes = await openRazorpayCheckout({
        key: orderRes.key_id,
        orderId: orderRes.order_id,
        amountPaise: orderRes.amount_paise,
        title: settings.library_name || 'The Urban Library · Dhanbad',
        description: `Plan Renewal · ${renewPlan === 'quarterly' ? '3 Months Saver' : renewPlan === 'monthly_full' ? 'Full Day' : renewShift}`,
        prefill: {
          name: orderRes.student_name,
          contact: orderRes.phone,
        },
      });

      await apiRequest('/payments/razorpay/verify', {
        method: 'POST',
        body: JSON.stringify(rpRes),
      });
      setRenewOpen(false);
      setRenewStep('choose');
      setToast('Payment verified via Razorpay! Membership renewed.');
      await loadStudentData();
    } catch (err) {
      setRenewError(err.message);
    } finally {
      setRenewBusy(false);
    }
  };

  const handleRenewOnline = async () => {
    setRenewError('');
    if (youpi?.enabled) {
      await handleRenewYoupi();
      return;
    }
    if (razorpay?.enabled) {
      await handleRenewRazorpay();
      return;
    }
    setRenewStep('upi');
  };

  const toggleWhatsappReminder = async () => {
    try {
      await apiRequest(`/student/${student.id}/preferences`, {
        method: 'PATCH',
        body: JSON.stringify({ whatsapp_reminder: !student.whatsapp_reminder }),
      });
      await loadStudentData();
    } catch (err) {
      setToast(err.message);
    }
  };

  const calcRenewAmount = () => {
    const months = renewPlan === 'quarterly' ? 3 : 1;
    let base = Number(settings.price_monthly_shift || 700);
    if (renewPlan === 'monthly_full') base = Number(settings.price_monthly_full || 1000);
    if (renewPlan === 'quarterly') base = Number(settings.price_quarterly || 2800);
    const lock = renewLocker ? Number(settings.locker_fee || 150) * months : 0;
    return base + lock;
  };

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    if (newPw.trim().length < 6) {
      setPwError('New password must be at least 6 characters long.');
      return;
    }
    if (newPw !== confirmPw) {
      setPwError('Passwords do not match.');
      return;
    }
    setPwBusy(true);
    setPwError('');
    try {
      const res = await apiRequest(`/student/${student.id}/change-password`, {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPw,
          new_password: newPw.trim(),
        }),
      });
      setPwModalOpen(false);
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      setToast(res.message || 'Password updated successfully.');
      await loadStudentData();
    } catch (err) {
      setPwError(err.message);
    } finally {
      setPwBusy(false);
    }
  };

  if (Number(student.must_change_pin) === 1) {
    return (
      <div className="max-w-md mx-auto px-4 py-14">
        <form
          onSubmit={handlePasswordChange}
          className="card-surface p-6 space-y-5 shadow-2xl"
        >
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#F0B04A] bg-[#201B14] border border-[#E5A038]/40 px-3 py-1 rounded-full">
              <KeyRound size={13} /> First-Time Security Setup
            </div>
            <h1 className="text-2xl font-bold text-[#F4F2EE]">
              Welcome, {firstName}! Set Your Password
            </h1>
            <p className="text-xs text-[#B0A99F]">
              You signed in with a temporary PIN. Please create your own private password (min 6 characters) before entering your portal.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                New Personal Password *
              </label>
              <PasswordInput
                required
                minLength={6}
                value={newPw}
                onChange={(e) => {
                  setNewPw(e.target.value);
                  setPwError('');
                }}
                placeholder="At least 6 characters"
                autoComplete="new-password"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                Confirm New Password *
              </label>
              <PasswordInput
                required
                minLength={6}
                value={confirmPw}
                onChange={(e) => {
                  setConfirmPw(e.target.value);
                  setPwError('');
                }}
                placeholder="Re-enter new password"
                autoComplete="new-password"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
              />
            </div>
          </div>

          {pwError && (
            <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-300 font-medium">
              {pwError}
            </div>
          )}

          <button
            type="submit"
            disabled={pwBusy}
            className="btn-primary w-full py-2.5 text-sm cursor-pointer disabled:opacity-60"
          >
            {pwBusy ? 'Saving...' : 'Save Password & Enter Portal'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-10 space-y-8">
      {/* Banners */}
      {joinNotice && (
        <div className="p-4 rounded-xl bg-[#201B14] border border-[#E5A038]/50 flex items-center justify-between gap-3">
          <p className="text-sm text-[#F0B04A] font-medium">{joinNotice}</p>
          <button
            type="button"
            onClick={onDismissNotice}
            className="text-xs text-[#F0B04A] underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {toast && (
        <div className="p-3.5 rounded-xl bg-[#201B14] border border-[#E5A038]/50 flex items-center justify-between gap-3">
          <span className="text-sm text-[#F0B04A] font-medium">{toast}</span>
          <button
            type="button"
            onClick={() => setToast('')}
            className="text-[#F0B04A] cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {student.status === 'pending_cash' && (
        <div className="p-4 rounded-xl bg-amber-950/50 border border-amber-700/50 flex items-start gap-3">
          <AlertCircle size={18} className="text-amber-400 mt-0.5 shrink-0" />
          <div className="text-sm text-amber-200">
            <p className="font-semibold">Cash payment pending at counter</p>
            <p className="text-xs mt-0.5 text-amber-300/90">
              Please pay and verify your cash fee at the library counter to activate your membership.
            </p>
          </div>
        </div>
      )}

      {student.status === 'pending_verification' && (
        <div className="p-4 rounded-xl bg-amber-950/50 border border-amber-700/50 flex items-start gap-3">
          <AlertCircle size={18} className="text-amber-400 mt-0.5 shrink-0" />
          <div className="text-sm text-amber-200">
            <p className="font-semibold">UPI payment verification pending</p>
            <p className="text-xs mt-0.5 text-amber-300/90">
              Your 12-digit UTR has been submitted. Your membership activates as soon as the owner confirms receipt.
            </p>
          </div>
        </div>
      )}

      {activeTab === 'student-dashboard' && (
        <>
          {/* Greeting */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-[#F4F2EE]">
                Welcome, {firstName}
              </h1>
              <p className="text-[14px] text-[#B0A99F] mt-1">
                {student.exam_goal} · Mobile: {student.phone}
                {student.seat_no ? ` · Fixed Cabin ${formatCabin(student.seat_no)}` : ' · Open Seating'}
              </p>
            </div>
            {attendance.currently_checked_in ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold bg-[#201B14] text-[#F0B04A] border border-[#E5A038] px-3 py-1.5 rounded-full self-start">
                <CheckCircle2 size={14} /> Studying Inside (since {attendance.today_record?.check_in_time})
              </span>
            ) : attendance.checked_in_today ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold bg-[#162231] text-[#7CC0FF] border border-[#2C629E]/60 px-3 py-1.5 rounded-full self-start">
                <CheckCircle2 size={14} /> Checked Out Today ({formatDuration(attendance.today_record?.duration_minutes)})
              </span>
            ) : null}
          </div>

          {/* Aapki membership */}
          <section className="space-y-3.5">
            <h2 className="text-[17px] font-semibold text-[#F4F2EE]">Your Membership</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="card-selected p-5">
                <p className="text-[13px] text-[#B0A99F]">Plan</p>
                <p className="text-[20px] font-bold text-[#F4F2EE] mt-1">
                  {student.plan_type === 'quarterly'
                    ? `3 Months · ${student.shift}`
                    : `Monthly · ${student.shift}`}
                </p>
                <p className="text-xs text-[#F0B04A] mt-1 font-medium">
                  {student.status === 'pending_cash'
                    ? 'Pending Cash Approval'
                    : student.status === 'pending_verification'
                    ? 'Pending UPI Verification'
                    : 'Active Membership'}
                </p>
              </div>

              <div className="card-surface p-5">
                <p className="text-[13px] text-[#B0A99F]">Valid till</p>
                <p className="text-[20px] font-bold text-[#F4F2EE] mt-1">
                  {formatDateIndian(student.valid_till)}
                </p>
                <p
                  className={`text-xs mt-1 font-medium ${
                    isExpired
                      ? 'text-red-400'
                      : isExpiringSoon
                      ? 'text-amber-400'
                      : 'text-[#7D766D]'
                  }`}
                >
                  {isExpired
                    ? `Expired ${Math.abs(student.days_left)} days ago`
                    : `${student.days_left} days remaining`}
                </p>
              </div>

              <div className="card-surface p-5">
                <p className="text-[13px] text-[#B0A99F]">Locker</p>
                <p className="text-[20px] font-bold text-[#F4F2EE] mt-1">
                  {student.locker_no ? `No. ${String(student.locker_no).padStart(2, '0')}` : 'Not Assigned'}
                </p>
                <p className="text-xs text-[#7D766D] mt-1">
                  {student.locker_no ? 'Personal key allotted' : 'Available on request at counter'}
                </p>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {attendance.currently_checked_in ? (
                <button
                  type="button"
                  disabled={qrBusy}
                  onClick={handleCheckOut}
                  className="btn-primary px-5 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <LogOut size={16} />
                  {qrBusy ? 'Checking out...' : 'Check Out Now'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setQrError('');
                    setQrInput('');
                    setQrModalOpen(true);
                  }}
                  className="btn-primary px-5 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
                >
                  <QrCode size={16} />
                  {attendance.checked_in_today ? 'Check In Again (QR)' : 'Attendance: Scan QR'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setIdCardOpen(true)}
                className="btn-outline px-5 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
              >
                <BadgeCheck size={16} />
                Digital ID Card
              </button>

              <button
                type="button"
                onClick={() => {
                  setRenewStep('choose');
                  setRenewUtr('');
                  setRenewError('');
                  setRenewOpen(true);
                }}
                className="btn-outline px-5 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw size={15} />
                Renew Plan
              </button>

              <button
                type="button"
                onClick={() => {
                  setCurrentPw('');
                  setNewPw('');
                  setConfirmPw('');
                  setPwError('');
                  setPwModalOpen(true);
                }}
                className="btn-outline px-4 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
              >
                <KeyRound size={15} />
                Change Password
              </button>
            </div>
          </section>

          {/* This Month */}
          <section className="space-y-3.5">
            <h2 className="text-[17px] font-semibold text-[#F4F2EE]">This Month</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="card-surface p-5">
                <p className="text-[13px] text-[#B0A99F]">Present days</p>
                <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                  {attendance.present_days} days
                </p>
                <p className="text-xs text-[#7D766D] mt-1">Total check-ins this month</p>
              </div>

              <div className="card-surface p-5">
                <p className="text-[13px] text-[#B0A99F]">Study hours</p>
                <p className="text-[22px] font-bold text-[#F0B04A] mt-1">
                  {formatDuration(attendance.total_minutes_this_month)}
                </p>
                <p className="text-xs text-[#7D766D] mt-1">Logged this month</p>
              </div>

              <div className="card-surface p-5">
                <p className="text-[13px] text-[#B0A99F]">Last check-in</p>
                <p className="text-[18px] font-bold text-[#F4F2EE] mt-1">
                  {attendance.last_check_in
                    ? `${formatDateIndian(attendance.last_check_in.date)}, ${
                        attendance.last_check_in.check_in_time
                      }`
                    : 'No check-ins yet'}
                </p>
                <p className="text-xs text-[#7D766D] mt-1">
                  {attendance.last_check_in?.seat_used
                    ? `Cabin ${formatCabin(attendance.last_check_in.seat_used)}`
                    : 'Check in by scanning desk QR'}
                </p>
              </div>

              <div className="card-surface p-5 flex items-center justify-between">
                <div>
                  <p className="text-[13px] text-[#B0A99F]">Expiry reminder</p>
                  <p className="text-[19px] font-bold text-[#F4F2EE] mt-1">
                    {student.whatsapp_reminder ? 'On WhatsApp' : 'Disabled'}
                  </p>
                  <p className="text-xs text-[#7D766D] mt-1">Sent 3 days before expiry</p>
                </div>
                <button
                  type="button"
                  onClick={toggleWhatsappReminder}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors ${
                    student.whatsapp_reminder
                      ? 'bg-[#201B14] text-[#F0B04A] border border-[#E5A038]'
                      : 'bg-[#222B25] text-[#B0A99F]'
                  }`}
                >
                  {student.whatsapp_reminder ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          </section>

          {/* Recent Attendance Log */}
          <section className="space-y-3">
            <h2 className="text-[16px] font-semibold text-[#F4F2EE] inline-flex items-center gap-2">
              <CalendarDays size={16} className="text-[#F0B04A]" /> Recent Attendance
            </h2>
            <div className="card-surface overflow-hidden">
              {attendance.history.length === 0 ? (
                <p className="p-5 text-sm text-[#B0A99F]">No attendance records yet.</p>
              ) : (
                <div className="divide-y divide-[#2A2521]">
                  {attendance.history.slice(0, 6).map((row) => (
                    <div
                      key={row.id}
                      className="px-5 py-3 flex items-center justify-between text-sm"
                    >
                      <div className="flex items-center gap-3">
                        <span className="h-2 w-2 rounded-full bg-[#F0B04A]" />
                        <span className="font-medium text-[#F4F2EE]">
                          {formatDateIndian(row.date)}
                        </span>
                        {row.seat_used && (
                          <span className="text-xs text-[#B0A99F] bg-[#221E1B] px-2 py-0.5 rounded">
                            {formatCabin(row.seat_used)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-[#B0A99F]">
                        <Clock size={13} />
                        <span>
                          {row.check_in_time}
                          {row.check_out_time ? ` – ${row.check_out_time}` : ''}
                        </span>
                        {row.duration_minutes > 0 && (
                          <span className="text-[#F0B04A] font-medium">
                            ({formatDuration(row.duration_minutes)})
                          </span>
                        )}
                        <span className="text-[#7D766D]">({row.method})</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {activeTab === 'student-payments' && (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h1 className="text-2xl font-bold text-[#F4F2EE]">Your Payments</h1>
              <p className="text-sm text-[#B0A99F]">All fee receipts and payment history</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setRenewStep('choose');
                setRenewUtr('');
                setRenewError('');
                setRenewOpen(true);
              }}
              className="btn-primary px-4 py-2 text-sm cursor-pointer self-start"
            >
              + New Payment / Renew
            </button>
          </div>

          <div className="card-surface overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#121110] text-[#B0A99F] text-xs uppercase border-b border-[#2A2521]">
                <tr>
                  <th className="px-5 py-3.5 font-semibold">Date</th>
                  <th className="px-5 py-3.5 font-semibold">Plan & Shift</th>
                  <th className="px-5 py-3.5 font-semibold">Mode</th>
                  <th className="px-5 py-3.5 font-semibold">Amount</th>
                  <th className="px-5 py-3.5 font-semibold">Status</th>
                  <th className="px-5 py-3.5 font-semibold text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2A2521]">
                {payments.map((p) => (
                  <tr key={p.id} className="hover:bg-[#221E1B]">
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      {formatDateIndian(p.created_at)}
                    </td>
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-[#F4F2EE]">{p.plan_label}</p>
                      <p className="text-xs text-[#7D766D]">{p.shift}</p>
                    </td>
                    <td className="px-5 py-3.5 text-[#B0A99F]">
                      <p>{p.mode}</p>
                      {p.utr_number && (
                        <p className="text-[11px] font-mono text-[#7D766D]">UTR: {p.utr_number}</p>
                      )}
                    </td>
                    <td className="px-5 py-3.5 font-semibold text-[#F4F2EE]">
                      {formatRupee(p.amount)}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                          p.status === 'paid'
                            ? 'bg-[#201B14] text-[#F0B04A]'
                            : p.status === 'rejected'
                            ? 'bg-red-950/70 text-red-300'
                            : 'bg-amber-950/70 text-amber-300'
                        }`}
                      >
                        {p.status === 'paid'
                          ? 'Paid'
                          : p.status === 'pending_verification'
                          ? 'Pending Verification'
                          : p.status === 'rejected'
                          ? 'Rejected'
                          : 'Pending Cash'}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => setReceiptPayment(p)}
                        className="text-xs font-medium text-[#F0B04A] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Receipt size={14} /> View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'student-locker' && (
        <section className="space-y-5">
          <div>
            <h1 className="text-2xl font-bold text-[#F4F2EE]">Locker Facility</h1>
            <p className="text-sm text-[#B0A99F]">Keep your books and belongings safe</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="card-selected p-6 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm text-[#B0A99F]">Your Locker</span>
                <Lock size={18} className="text-[#F0B04A]" />
              </div>
              <p className="text-3xl font-bold text-[#F4F2EE]">
                {student.locker_no
                  ? `Locker No. ${String(student.locker_no).padStart(2, '0')}`
                  : 'Not Assigned'}
              </p>
              <p className="text-xs text-[#B0A99F]">
                {student.locker_no
                  ? `Monthly charge: ${formatRupee(settings.locker_fee || 150)}/month`
                  : `Add a personal locker for just ${formatRupee(settings.locker_fee || 150)}/month`}
              </p>
            </div>

            <div className="card-surface p-6 flex flex-col justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#F4F2EE]">Request or change a locker?</p>
                <p className="text-xs text-[#B0A99F]">
                  Message the library desk on WhatsApp to request a new locker, key replacement, or release.
                </p>
              </div>
              <a
                href={buildWhatsAppLink(
                  settings.whatsapp || '919835200369',
                  `Hello! I am ${student.name} (${student.phone}). I would like to inquire about a library locker.`
                )}
                target="_blank"
                rel="noreferrer"
                className="btn-outline px-4 py-2 text-sm inline-flex items-center justify-center gap-2 self-start"
              >
                <MessageCircle size={15} /> Message Owner on WhatsApp
              </a>
            </div>
          </div>
        </section>
      )}

      {/* QR Scan Attendance Modal */}
      {qrModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-[#F4F2EE]">Attendance Check-in</h3>
                <p className="text-xs text-[#B0A99F]">Scan the QR code displayed at the library desk</p>
              </div>
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="bg-[#0D0C0B] rounded-xl p-4 flex flex-col items-center gap-3 border border-[#2A2521]">
              {cameraActive ? (
                <div className="w-full space-y-2.5">
                  <div
                    id="qr-camera-region"
                    className="w-full rounded-xl overflow-hidden bg-black min-h-[220px]"
                  />
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="btn-outline w-full py-2 text-xs cursor-pointer"
                  >
                    Stop Camera
                  </button>
                </div>
              ) : (
                <>
                  <div className="bg-white p-3 rounded-xl">
                    <QRCodeSVG value={settings.daily_qr_code || 'URBAN-DHANBAD-2026'} size={130} fgColor="#1D6FD1" />
                  </div>
                  <p className="text-xs text-[#B0A99F]">
                    Library Desk Code:{' '}
                    <span className="font-mono font-semibold text-[#F0B04A]">
                      {settings.daily_qr_code || 'URBAN-DHANBAD-2026'}
                    </span>
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full">
                    <button
                      type="button"
                      disabled={qrBusy}
                      onClick={startCameraScanner}
                      className="btn-primary py-2.5 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Camera size={14} /> Scan with Camera
                    </button>
                    <button
                      type="button"
                      disabled={qrBusy}
                      onClick={() => handleCheckIn(settings.daily_qr_code || 'URBAN-DHANBAD-2026')}
                      className="btn-outline py-2.5 text-xs cursor-pointer disabled:opacity-60"
                    >
                      {qrBusy ? 'Marking...' : 'Quick Tap Check-in'}
                    </button>
                  </div>
                </>
              )}
            </div>

            <div className="space-y-3 border-t border-[#2A2521] pt-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                    Today's Seat No. (optional)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={seatInput}
                    onChange={(e) => setSeatInput(e.target.value)}
                    placeholder="e.g. 12"
                    className="w-full px-3 py-2 rounded-lg border border-[#322C27] bg-[#111513] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                    Manual QR Code
                  </label>
                  <input
                    type="text"
                    value={qrInput}
                    onChange={(e) => setQrInput(e.target.value)}
                    placeholder="Enter code"
                    className="w-full px-3 py-2 rounded-lg border border-[#322C27] bg-[#111513] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
                  />
                </div>
              </div>

              {qrError && <p className="text-xs text-red-400 font-medium">{qrError}</p>}

              {qrInput && (
                <button
                  type="button"
                  disabled={qrBusy}
                  onClick={() => handleCheckIn(qrInput)}
                  className="btn-outline w-full py-2 text-sm cursor-pointer"
                >
                  Check in with Code
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Renew Plan Modal */}
      {renewOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#F4F2EE]">
                {renewStep === 'upi' ? 'Pay Renewal via UPI' : 'Renew Plan'}
              </h3>
              <button
                type="button"
                onClick={() => setRenewOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {renewStep === 'choose' ? (
              <>
                <div className="space-y-3">
                  <label className="block text-xs font-medium text-[#B0A99F]">Select a plan</label>
                  <div className="grid grid-cols-1 gap-2">
                    {[
                      { id: 'monthly_shift', title: 'Monthly · Shift Wise', price: settings.price_monthly_shift },
                      { id: 'monthly_full', title: 'Monthly · Full Day', price: settings.price_monthly_full },
                      { id: 'quarterly', title: '3 Months Saver · Full Day', price: settings.price_quarterly },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRenewPlan(opt.id)}
                        className={`px-4 py-3 text-left flex items-center justify-between cursor-pointer ${
                          renewPlan === opt.id ? 'card-selected' : 'card-surface'
                        }`}
                      >
                        <span className="text-sm font-medium text-[#F4F2EE]">{opt.title}</span>
                        <span className="text-sm font-bold text-[#F0B04A]">{formatRupee(opt.price)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {renewPlan === 'monthly_shift' ? (
                  <div className="grid grid-cols-2 gap-2">
                    {['Morning', 'Evening'].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setRenewShift(s)}
                        className={`py-2.5 text-sm font-medium cursor-pointer ${
                          renewShift === s ? 'card-selected text-[#F0B04A]' : 'card-surface text-[#B0A99F]'
                        }`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="card-selected px-4 py-3 flex items-center justify-between text-xs">
                    <span className="text-[#B0A99F]">Shift Included</span>
                    <span className="font-semibold text-[#F0B04A]">
                      Full Day ({settings.full_timing || '6:00 AM – 10:00 PM'})
                    </span>
                  </div>
                )}

                <label className="flex items-center justify-between p-3.5 rounded-xl border border-[#2A2521] bg-[#111513] cursor-pointer">
                  <span className="text-sm text-[#F4F2EE]">
                    Include personal locker ({formatRupee(settings.locker_fee || 150)}/mo)
                  </span>
                  <input
                    type="checkbox"
                    checked={renewLocker}
                    onChange={(e) => setRenewLocker(e.target.checked)}
                    className="accent-[#E5A038] h-4 w-4"
                  />
                </label>

                <div className="flex items-center justify-between pt-2 border-t border-[#2A2521]">
                  <span className="text-sm text-[#B0A99F]">Total Renewal Amount</span>
                  <span className="text-xl font-bold text-[#F0B04A]">
                    {formatRupee(calcRenewAmount())}
                  </span>
                </div>

                {renewError && (
                  <p className="text-xs text-red-400 font-medium">{renewError}</p>
                )}

                <div className="flex flex-wrap gap-3">
                  {youpi?.enabled && razorpay?.enabled ? (
                    <>
                      <button
                        type="button"
                        disabled={renewBusy}
                        onClick={handleRenewYoupi}
                        className="btn-primary flex-1 py-2.5 text-sm cursor-pointer disabled:opacity-60"
                      >
                        {renewBusy ? 'Opening...' : 'Pay via YouPI UPI'}
                      </button>
                      <button
                        type="button"
                        disabled={renewBusy}
                        onClick={handleRenewRazorpay}
                        className="btn-outline flex-1 py-2.5 text-sm cursor-pointer disabled:opacity-60"
                      >
                        {`Razorpay${razorpay?.mode === 'test' ? ' (Test)' : ''}`}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={renewBusy}
                      onClick={handleRenewOnline}
                      className="btn-primary flex-1 py-2.5 text-sm cursor-pointer disabled:opacity-60"
                    >
                      {renewBusy
                        ? 'Opening...'
                        : `Pay Online${
                            youpi?.enabled
                              ? ' · YouPI UPI'
                              : razorpay?.enabled && razorpay?.mode === 'test'
                              ? ' (Test)'
                              : ''
                          }`}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={renewBusy}
                    onClick={() => handleRenew('Cash')}
                    className="btn-outline flex-1 py-2.5 text-sm cursor-pointer disabled:opacity-60"
                  >
                    Pay Cash at Counter
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="bg-[#0D0C0B] rounded-xl p-4 flex flex-col items-center gap-2.5 border border-[#2A2521]">
                  <div className="bg-white p-2.5 rounded-xl">
                    <QRCodeSVG
                      value={`upi://pay?pa=${(settings.upi_id || '9835200368@slc').trim()}&pn=${encodeURIComponent(
                        'The Urban Library Dhanbad'
                      )}&am=${calcRenewAmount()}&cu=INR`}
                      size={156}
                      fgColor="#000000"
                    />
                  </div>
                  <p className="text-lg font-bold text-[#F4F2EE]">{formatRupee(calcRenewAmount())}</p>
                  <p className="text-xs text-[#7CC0FF] font-mono bg-[#171513] px-3 py-1 rounded-full border border-[#2A2521]">
                    {(settings.upi_id || '9835200368@slc').trim()}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[#B0A99F]">
                    12-Digit UPI UTR / Reference No. *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={12}
                    value={renewUtr}
                    onChange={(e) => {
                      setRenewUtr(e.target.value.replace(/\D/g, '').slice(0, 12));
                      setRenewError('');
                    }}
                    placeholder="e.g. 435112345678"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] font-mono text-sm focus:outline-none focus:border-[#E5A038]"
                  />
                </div>

                {renewError && (
                  <p className="text-xs text-red-400 font-medium">{renewError}</p>
                )}

                <div className="flex gap-3">
                  <button
                    type="button"
                    disabled={renewBusy}
                    onClick={() => handleRenew('Online')}
                    className="btn-primary flex-1 py-2.5 text-sm cursor-pointer disabled:opacity-60"
                  >
                    {renewBusy ? 'Submitting...' : 'Submit UTR'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenewError('');
                      setRenewStep('choose');
                    }}
                    className="btn-outline px-4 py-2.5 text-sm cursor-pointer"
                  >
                    Back
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Receipt Modal */}
      {receiptPayment && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#2A2521] pb-3">
              <div>
                <p className="text-xs font-semibold text-[#F0B04A] uppercase">
                  {settings.library_name}
                </p>
                <h3 className="text-lg font-bold text-[#F4F2EE]">Fee Receipt #{receiptPayment.id}</h3>
              </div>
              <button
                type="button"
                onClick={() => setReceiptPayment(null)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-[#B0A99F]">Student</span>
                <span className="font-medium text-[#F4F2EE]">{student.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#B0A99F]">Date</span>
                <span>{formatDateIndian(receiptPayment.created_at)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#B0A99F]">Plan</span>
                <span>
                  {receiptPayment.plan_label} ({receiptPayment.shift})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#B0A99F]">Mode</span>
                <span>{receiptPayment.mode}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#B0A99F]">Status</span>
                <span className="font-semibold">
                  {receiptPayment.status === 'paid'
                    ? 'Paid'
                    : receiptPayment.status === 'pending_verification'
                    ? 'Pending Verification'
                    : receiptPayment.status === 'rejected'
                    ? 'Rejected'
                    : 'Pending Cash'}
                </span>
              </div>
              <div className="flex justify-between border-t border-[#2A2521] pt-2 text-base font-bold">
                <span>Total</span>
                <span className="text-[#F0B04A]">{formatRupee(receiptPayment.amount)}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => window.print()}
              className="btn-outline w-full py-2 text-sm cursor-pointer"
            >
              Print / Save PDF
            </button>
          </div>
        </div>
      )}
      <DigitalIdCardModal
        open={idCardOpen}
        onClose={() => setIdCardOpen(false)}
        student={student}
        settings={settings}
      />

      <YoupiCheckoutModal
        session={youpiSession}
        onSuccess={async () => {
          setYoupiSession(null);
          setRenewOpen(false);
          setRenewStep('choose');
          setToast('Payment verified via YouPI-PG! Membership renewed.');
          await loadStudentData();
        }}
        onClose={(reason) => {
          setYoupiSession(null);
          if (reason) setRenewError(reason);
        }}
      />

      {/* Change Password Modal */}
      {pwModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handlePasswordChange}
            className="bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#F4F2EE] inline-flex items-center gap-2">
                <KeyRound size={17} className="text-[#F0B04A]" /> Change Password
              </h3>
              <button
                type="button"
                onClick={() => setPwModalOpen(false)}
                className="p-1 text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                  Current Password / PIN *
                </label>
                <PasswordInput
                  required
                  value={currentPw}
                  onChange={(e) => {
                    setCurrentPw(e.target.value);
                    setPwError('');
                  }}
                  autoComplete="current-password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                  New Password (min 6 chars) *
                </label>
                <PasswordInput
                  required
                  minLength={6}
                  value={newPw}
                  onChange={(e) => {
                    setNewPw(e.target.value);
                    setPwError('');
                  }}
                  autoComplete="new-password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#B0A99F] mb-1">
                  Confirm New Password *
                </label>
                <PasswordInput
                  required
                  minLength={6}
                  value={confirmPw}
                  onChange={(e) => {
                    setConfirmPw(e.target.value);
                    setPwError('');
                  }}
                  autoComplete="new-password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] text-sm focus:outline-none focus:border-[#E5A038]"
                />
              </div>
            </div>

            {pwError && (
              <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-300 font-medium">
                {pwError}
              </div>
            )}

            <button
              type="submit"
              disabled={pwBusy}
              className="btn-primary w-full py-2.5 text-sm cursor-pointer disabled:opacity-60"
            >
              {pwBusy ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
