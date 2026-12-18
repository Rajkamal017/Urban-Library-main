import React, { useEffect, useRef, useState, useCallback } from 'react';
import { ExternalLink, RefreshCw, ShieldCheck, X, Loader2 } from 'lucide-react';
import { apiRequest, formatRupee } from '../lib/api';

export default function YoupiCheckoutModal({ session, onSuccess, onClose }) {
  const [statusMessage, setStatusMessage] = useState('Waiting for UPI payment confirmation...');
  const [errorMsg, setErrorMsg] = useState('');
  const [checking, setChecking] = useState(false);
  const settledRef = useRef(false);

  const checkStatus = useCallback(
    async (manual = false) => {
      if (!session?.orderId || settledRef.current) return;
      if (manual) setChecking(true);
      try {
        const res = await apiRequest(`/payments/youpi/status/${encodeURIComponent(session.orderId)}`);
        if (settledRef.current) return;

        if (res.status === 'paid') {
          settledRef.current = true;
          onSuccess(res);
          return;
        }
        if (res.status === 'observed_pending') {
          setStatusMessage(
            'UPI payment detected by YouPI-PG observer. Awaiting bank statement reconciliation...'
          );
          return;
        }
        if (res.status === 'failed' || res.status === 'expired' || res.status === 'cancelled') {
          settledRef.current = true;
          setErrorMsg(`Payment ${res.status}. Please close and try again.`);
        }
      } catch (err) {
        if (manual) {
          setErrorMsg(err.message || 'Unable to check payment status.');
        }
      } finally {
        if (manual) setChecking(false);
      }
    },
    [session?.orderId, onSuccess]
  );

  useEffect(() => {
    if (!session?.orderId) return undefined;
    settledRef.current = false;
    setErrorMsg('');
    setStatusMessage('Waiting for UPI payment confirmation...');

    const interval = setInterval(() => {
      checkStatus(false);
    }, 2500);

    let expectedOrigin = null;
    try {
      expectedOrigin = new URL(session.checkoutUrl).origin;
    } catch {
      expectedOrigin = null;
    }

    const handleMessage = (event) => {
      if (expectedOrigin && event.origin !== expectedOrigin) return;
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      const evtName = String(payload.type || payload.event || payload.status || '').toLowerCase();
      if (evtName.includes('success') || evtName.includes('paid') || evtName.includes('observed')) {
        checkStatus(true);
      } else if (evtName.includes('cancel') || evtName.includes('close')) {
        onClose?.('Payment cancelled before completion.');
      }
    };

    const handleDomSuccess = () => checkStatus(true);
    const handleDomCancel = () => onClose?.('Payment cancelled before completion.');

    window.addEventListener('message', handleMessage);
    window.addEventListener('youpi:payment:success', handleDomSuccess);
    window.addEventListener('youpi:payment:cancelled', handleDomCancel);

    return () => {
      clearInterval(interval);
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('youpi:payment:success', handleDomSuccess);
      window.removeEventListener('youpi:payment:cancelled', handleDomCancel);
    };
  }, [session?.orderId, session?.checkoutUrl, checkStatus, onClose]);

  if (!session) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-lg w-full overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#2A2521] bg-[#121110]">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-[#F4F2EE]">
                {session.title || 'YouPI-PG UPI Checkout'}
              </h3>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#1C2A22] text-[#6EE7B7] border border-[#2F523D]">
                0% Fee UPI
              </span>
            </div>
            <p className="text-xs text-[#B0A99F] mt-0.5">
              Amount: <strong className="text-[#F0B04A]">{formatRupee(session.amount)}</strong> · Ref:{' '}
              <span className="font-mono">{session.orderId}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose?.('Payment cancelled before completion.')}
            className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
            aria-label="Close checkout"
          >
            <X size={18} />
          </button>
        </div>

        {/* Embedded YouPI-PG Checkout Iframe */}
        <div className="bg-[#0D0C0B] relative">
          <iframe
            title="YouPI-PG Checkout"
            src={session.checkoutUrl}
            className="w-full h-[440px] sm:h-[500px] border-0 bg-white"
            allow="payment *; clipboard-write"
          />
        </div>

        {/* Status & Controls */}
        <div className="p-4 space-y-3 border-t border-[#2A2521] bg-[#171513]">
          {errorMsg ? (
            <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-300 font-medium">
              {errorMsg}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#B0A99F]">
              <Loader2 size={14} className="text-[#F0B04A] animate-spin shrink-0" />
              <span>{statusMessage}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={checking}
                onClick={() => checkStatus(true)}
                className="btn-outline px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw size={12} className={checking ? 'animate-spin' : ''} />
                {checking ? 'Checking...' : 'Check Status'}
              </button>

              <a
                href={session.checkoutUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-[#7CC0FF] hover:underline inline-flex items-center gap-1 px-2 py-1.5"
              >
                Open in New Tab <ExternalLink size={12} />
              </a>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[#7D766D]">
              <ShieldCheck size={14} className="text-[#6EE7B7]" />
              <span>Powered by YouPI-PG</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
