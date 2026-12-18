import React, { useState, useMemo } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Lock, X, Sparkles, ShieldCheck, Copy } from 'lucide-react';
import { apiRequest, formatRupee } from '../lib/api';
import { openRazorpayCheckout } from '../lib/razorpay';
import PasswordInput from './PasswordInput';
import YoupiCheckoutModal from './YoupiCheckoutModal';

export default function PlansJoin({
  settings,
  occupancy,
  razorpay,
  youpi,
  onSuccessJoin,
  onBackHome,
}) {
  const [planType, setPlanType] = useState('monthly_shift');
  const [shift, setShift] = useState('Morning');
  const [includeLocker, setIncludeLocker] = useState(false);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [examGoal, setExamGoal] = useState('');
  const [pin, setPin] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [upiModalOpen, setUpiModalOpen] = useState(false);
  const [utrNumber, setUtrNumber] = useState('');
  const [upiError, setUpiError] = useState('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [youpiSession, setYoupiSession] = useState(null);

  const prices = useMemo(() => {
    const monthlyShift = Number(settings.price_monthly_shift || 700);
    const monthlyFull = Number(settings.price_monthly_full || 1000);
    const quarterly = Number(settings.price_quarterly || 2800);
    const regFee = Number(settings.registration_fee || 100);
    const deposit = Number(settings.security_deposit || 300);
    const lockerMonthly = Number(settings.locker_fee || 150);

    const months = planType === 'quarterly' ? 3 : 1;
    let baseFee = monthlyShift;
    if (planType === 'monthly_full') baseFee = monthlyFull;
    if (planType === 'quarterly') baseFee = quarterly;

    const lockerFee = includeLocker ? lockerMonthly * months : 0;
    const total = baseFee + regFee + deposit + lockerFee;

    return {
      monthlyShift,
      monthlyFull,
      quarterly,
      regFee,
      deposit,
      lockerMonthly,
      lockerFee,
      baseFee,
      total,
      months,
    };
  }, [settings, planType, includeLocker]);

  const effectiveShift = planType === 'monthly_shift' ? shift : 'Full Day';

  const validateForm = () => {
    if (!name.trim()) {
      setError('Please enter your full name.');
      return false;
    }
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) {
      setError('Please enter a valid 10-digit WhatsApp/mobile number.');
      return false;
    }
    if (pin.trim().length < 6) {
      setError('Please create a login password / PIN with at least 6 characters.');
      return false;
    }
    setError('');
    return true;
  };

  const submitJoin = async (paymentMode) => {
    if (!validateForm()) return;
    const cleanUtr = utrNumber.replace(/\s+/g, '');
    if (paymentMode === 'Online' && !/^\d{12}$/.test(cleanUtr)) {
      setUpiError('Please enter a valid 12-digit UPI UTR / Reference Number.');
      return;
    }
    setLoading(true);
    setError('');
    setUpiError('');
    try {
      const res = await apiRequest('/public/join', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim(),
          pin: pin.trim(),
          exam_goal: examGoal.trim() || 'Competitive Exam',
          plan_type: planType,
          shift: effectiveShift,
          include_locker: includeLocker,
          payment_mode: paymentMode,
          utr_number: paymentMode === 'Online' ? cleanUtr : undefined,
        }),
      });
      setUpiModalOpen(false);
      onSuccessJoin(res.student, paymentMode);
    } catch (err) {
      if (paymentMode === 'Online') {
        setUpiError(err.message);
      } else {
        setError(err.message);
        setUpiModalOpen(false);
      }
    } finally {
      setLoading(false);
    }
  };

  const buildJoinOrderBody = () => ({
    name: name.trim(),
    phone: phone.trim(),
    pin: pin.trim(),
    exam_goal: examGoal.trim() || 'Competitive Exam',
    plan_type: planType,
    shift: effectiveShift,
    include_locker: includeLocker,
  });

  const handleYoupiClick = async () => {
    if (!validateForm()) return;
    setLoading(true);
    setError('');
    try {
      const orderRes = await apiRequest('/payments/youpi/join-order', {
        method: 'POST',
        body: JSON.stringify(buildJoinOrderBody()),
      });
      setYoupiSession({
        orderId: orderRes.order_id,
        paymentId: orderRes.payment_id,
        checkoutUrl: orderRes.checkout_url,
        amount: orderRes.amount,
        title: `${settings.library_name || 'The Urban Library'} · UPI`,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRazorpayClick = async () => {
    if (!validateForm()) return;
    setLoading(true);
    setError('');
    try {
      const orderRes = await apiRequest('/payments/razorpay/join-order', {
        method: 'POST',
        body: JSON.stringify(buildJoinOrderBody()),
      });

      const rpRes = await openRazorpayCheckout({
        key: orderRes.key_id,
        orderId: orderRes.order_id,
        amountPaise: orderRes.amount_paise,
        title: settings.library_name || 'The Urban Library · Dhanbad',
        description: `Membership · ${planType === 'quarterly' ? '3 Months Saver' : effectiveShift}`,
        prefill: {
          name: orderRes.student_name,
          contact: orderRes.phone,
        },
      });

      const verifyRes = await apiRequest('/payments/razorpay/verify', {
        method: 'POST',
        body: JSON.stringify(rpRes),
      });
      onSuccessJoin(verifyRes.student, 'Razorpay');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleOnlineClick = async () => {
    if (youpi?.enabled) {
      await handleYoupiClick();
      return;
    }
    if (razorpay?.enabled) {
      await handleRazorpayClick();
      return;
    }
    if (!validateForm()) return;
    setUpiError('');
    setUtrNumber('');
    setUpiModalOpen(true);
  };

  const upiId = (settings.upi_id || '9835200368@slc').trim();
  const upiUri = `upi://pay?pa=${upiId}&pn=${encodeURIComponent(
    'The Urban Library Dhanbad'
  )}&am=${prices.total}&cu=INR`;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-10 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#F1F5F2]">Choose Your Plan</h1>
          <p className="text-[15px] text-[#A4B0A8] mt-1">Monthly or 3-month saver plans</p>
        </div>
        <button
          type="button"
          onClick={onBackHome}
          className="text-sm text-[#7CC0FF] font-medium hover:underline self-start sm:self-auto cursor-pointer"
        >
          ← Back to Home
        </button>
      </div>

      {/* 3 Plan Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => setPlanType('monthly_shift')}
          className={`text-left p-5 cursor-pointer transition-all ${
            planType === 'monthly_shift' ? 'card-selected' : 'card-surface hover:border-[#3B5242]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] text-[#B0A99F]">Monthly · Shift Wise</span>
            {planType === 'monthly_shift' && <Check size={16} className="text-[#F0B04A]" />}
          </div>
          <p className="text-[22px] font-bold text-[#F1F5F2] mt-1.5">
            {formatRupee(prices.monthlyShift)}
          </p>
          <p className="text-xs text-[#707D74] mt-1">8 hours daily · Morning or Evening</p>
        </button>

        <button
          type="button"
          onClick={() => setPlanType('monthly_full')}
          className={`text-left p-5 cursor-pointer transition-all ${
            planType === 'monthly_full' ? 'card-selected' : 'card-surface hover:border-[#3B5242]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] text-[#B0A99F]">Monthly · Full Day</span>
            {planType === 'monthly_full' && <Check size={16} className="text-[#F0B04A]" />}
          </div>
          <p className="text-[22px] font-bold text-[#F1F5F2] mt-1.5">
            {formatRupee(prices.monthlyFull)}
          </p>
          <p className="text-xs text-[#707D74] mt-1">16 hours daily · 6 AM – 10 PM</p>
        </button>

        <button
          type="button"
          onClick={() => setPlanType('quarterly')}
          className={`text-left p-5 cursor-pointer transition-all relative ${
            planType === 'quarterly' ? 'card-selected' : 'card-surface hover:border-[#3B5242]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] text-[#A4B0A8]">3 Months Saver</span>
            <span className="text-[11px] font-semibold bg-[#E5A038] text-[#0D0C0B] px-2 py-0.5 rounded-full inline-flex items-center gap-1">
              <Sparkles size={10} /> Save
            </span>
          </div>
          <p className="text-[22px] font-bold text-[#F1F5F2] mt-1.5">
            {formatRupee(prices.quarterly)}
          </p>
          <p className="text-xs text-[#707D74] mt-1">3 months Full day (Save ₹200)</p>
        </button>
      </div>

      {/* Shift selection */}
      <div className="space-y-3">
        <h2 className="text-[17px] font-semibold text-[#F1F5F2]">Shift</h2>
        {planType !== 'monthly_shift' ? (
          <div className="card-selected p-5 flex items-center justify-between">
            <div>
              <p className="text-[13px] text-[#A4B0A8]">
                {planType === 'quarterly' ? '3 Months Full Day Access' : 'Full Day Access'}
              </p>
              <p className="text-[19px] font-bold text-[#F1F5F2] mt-0.5">
                {settings.full_timing || '6:00 AM – 10:00 PM'}
              </p>
            </div>
            <span className="text-xs font-medium text-[#F0B04A] bg-[#121110] px-3 py-1 rounded-full border border-[#E5A038]/40">
              Both shifts included
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => setShift('Morning')}
              className={`text-left p-5 cursor-pointer transition-all ${
                shift === 'Morning' ? 'card-selected' : 'card-surface hover:border-[#3B5242]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] text-[#A4B0A8]">Morning</span>
                <span className="text-xs text-[#F0B04A] font-medium">
                  {occupancy.morning_available} seats available
                </span>
              </div>
              <p className="text-[19px] font-bold text-[#F1F5F2] mt-1">
                {settings.morning_timing || '6:00 AM – 2:00 PM'}
              </p>
            </button>

            <button
              type="button"
              onClick={() => setShift('Evening')}
              className={`text-left p-5 cursor-pointer transition-all ${
                shift === 'Evening' ? 'card-selected' : 'card-surface hover:border-[#3B5242]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] text-[#A4B0A8]">Evening</span>
                <span className="text-xs text-[#7CC0FF] font-medium">
                  {occupancy.evening_available} seats available
                </span>
              </div>
              <p className="text-[19px] font-bold text-[#F1F5F2] mt-1">
                {settings.evening_timing || '2:00 PM – 10:00 PM'}
              </p>
            </button>
          </div>
        )}
      </div>

      {/* Charges */}
      <div className="space-y-3">
        <h2 className="text-[17px] font-semibold text-[#F1F5F2]">Charges</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="card-surface p-5">
            <p className="text-[13px] text-[#A4B0A8]">Registration fee</p>
            <p className="text-[20px] font-bold text-[#F1F5F2] mt-1">
              {formatRupee(prices.regFee)}
            </p>
            <p className="text-xs text-[#707D74] mt-1">One-time joining charge</p>
          </div>

          <div className="card-surface p-5">
            <p className="text-[13px] text-[#A4B0A8]">Security deposit</p>
            <p className="text-[20px] font-bold text-[#F1F5F2] mt-1">
              {formatRupee(prices.deposit)}
            </p>
            <p className="text-xs text-[#707D74] mt-1">100% refundable on leaving</p>
          </div>

          <button
            type="button"
            onClick={() => setIncludeLocker((v) => !v)}
            className={`text-left p-5 cursor-pointer transition-all ${
              includeLocker ? 'card-selected' : 'card-surface hover:border-[#3B5242]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-[#A4B0A8] inline-flex items-center gap-1">
                <Lock size={13} /> Locker (optional)
              </span>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                  includeLocker
                    ? 'bg-[#E5A038] text-[#0D0C0B]'
                    : 'bg-[#26221E] text-[#B0A99F]'
                }`}
              >
                {includeLocker ? 'Added' : 'Click to add'}
              </span>
            </div>
            <p className="text-[20px] font-bold text-[#F1F5F2] mt-1">
              {formatRupee(prices.lockerMonthly)}
              <span className="text-xs font-normal text-[#A4B0A8]">/month</span>
            </p>
            <p className="text-xs text-[#707D74] mt-1">
              {occupancy.available_lockers} lockers available
            </p>
          </button>
        </div>
      </div>

      {/* Student Details & Summary */}
      <div className="card-surface p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#263029] pb-4">
          <div>
            <h3 className="text-[16px] font-semibold text-[#F1F5F2]">Your Details</h3>
            <p className="text-xs text-[#A4B0A8]">
              Use this mobile number to sign in to the Student Portal after registration
            </p>
          </div>
          <div className="text-left sm:text-right">
            <p className="text-xs text-[#B0A99F]">Total payable</p>
            <p className="text-2xl font-bold text-[#F0B04A]">{formatRupee(prices.total)}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#A4B0A8] mb-1">Full Name *</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Rahul Kumar"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
              WhatsApp / Mobile *
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="10-digit number"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
              Exam Target (optional)
            </label>
            <input
              type="text"
              value={examGoal}
              onChange={(e) => setExamGoal(e.target.value)}
              placeholder="e.g. BPSC, SSC, NEET"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
              Create Password / PIN *
            </label>
            <PasswordInput
              maxLength={64}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Min 6 characters"
              autoComplete="new-password"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
            />
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-300 font-medium">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          {youpi?.enabled && razorpay?.enabled ? (
            <>
              <button
                type="button"
                disabled={loading}
                onClick={handleYoupiClick}
                className="btn-primary px-6 py-2.5 text-[14px] cursor-pointer disabled:opacity-60"
              >
                {loading ? 'Processing...' : `Pay via YouPI UPI (${formatRupee(prices.total)})`}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={handleRazorpayClick}
                className="btn-outline px-5 py-2.5 text-[14px] cursor-pointer disabled:opacity-60"
              >
                {`Pay via Razorpay${razorpay?.mode === 'test' ? ' (Test)' : ''}`}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={handleOnlineClick}
              className="btn-primary px-6 py-2.5 text-[14px] cursor-pointer disabled:opacity-60"
            >
              {loading
                ? 'Processing...'
                : `Pay Online (${formatRupee(prices.total)})${
                    youpi?.enabled
                      ? ' · YouPI UPI'
                      : razorpay?.enabled && razorpay?.mode === 'test'
                      ? ' · Razorpay Test'
                      : ''
                  }`}
            </button>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={() => submitJoin('Cash')}
            className="btn-outline px-5 py-2.5 text-[14px] cursor-pointer disabled:opacity-60"
          >
            Pay Cash at Counter
          </button>
        </div>
      </div>

      {/* UPI Payment Modal */}
      {upiModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-[#F4F2EE]">Pay Online via UPI</h3>
                <p className="text-xs text-[#B0A99F]">Scan with GPay, PhonePe, Paytm, or BHIM</p>
              </div>
              <button
                type="button"
                onClick={() => setUpiModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="bg-[#0D0C0B] rounded-xl p-5 flex flex-col items-center gap-3 border border-[#2A2521]">
              <div className="bg-white p-3 rounded-xl">
                <QRCodeSVG value={upiUri} size={172} fgColor="#000000" />
              </div>
              <p className="text-xl font-bold text-[#F4F2EE]">{formatRupee(prices.total)}</p>
              <div className="flex items-center gap-2">
                <p className="text-xs text-[#7CC0FF] font-mono bg-[#171513] px-3 py-1 rounded-full border border-[#2A2521]">
                  {upiId}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(upiId);
                    setCopiedUpi(true);
                    setTimeout(() => setCopiedUpi(false), 2000);
                  }}
                  className="text-xs px-2.5 py-1 rounded-full border border-[#2A2521] bg-[#171513] text-[#F0B04A] hover:bg-[#221E1B] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy size={12} /> {copiedUpi ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B0A99F]">
                12-Digit UPI UTR / Reference No. *
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={12}
                value={utrNumber}
                onChange={(e) => {
                  setUtrNumber(e.target.value.replace(/\D/g, '').slice(0, 12));
                  setUpiError('');
                }}
                placeholder="e.g. 435112345678"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#322C27] bg-[#11100F] text-[#F4F2EE] font-mono text-sm focus:outline-none focus:border-[#E5A038]"
              />
              <p className="text-[11px] text-[#7D766D]">
                Find the 12-digit UTR / Ref ID in your GPay, PhonePe, or Paytm receipt.
              </p>
            </div>

            {upiError && (
              <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-300 font-medium">
                {upiError}
              </div>
            )}

            <div className="flex items-center gap-2 text-xs text-[#B0A99F]">
              <ShieldCheck size={16} className="text-[#F0B04A] shrink-0" />
              <span>Your membership activates as soon as the owner verifies your UTR.</span>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                disabled={loading}
                onClick={() => submitJoin('Online')}
                className="btn-primary flex-1 py-2.5 text-sm cursor-pointer disabled:opacity-60"
              >
                {loading ? 'Submitting...' : 'Submit UTR for Verification'}
              </button>
              <button
                type="button"
                onClick={() => setUpiModalOpen(false)}
                className="btn-outline px-4 py-2.5 text-sm cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <YoupiCheckoutModal
        session={youpiSession}
        onSuccess={(res) => {
          setYoupiSession(null);
          if (res.student) {
            onSuccessJoin(res.student, 'YouPI-PG');
          }
        }}
        onClose={(reason) => {
          setYoupiSession(null);
          if (reason) setError(reason);
        }}
      />
    </div>
  );
}
