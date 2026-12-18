import React, { useRef } from 'react';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import { X, Download, Printer, BadgeCheck } from 'lucide-react';
import UrbanLogo from './UrbanLogo';
import { formatCabin, formatDateIndian, planLabel } from '../lib/api';

function IdCardContent({ student, settings, memberCode, qrValue, qrWrapRef }) {
  return (
    <div
      className="rounded-2xl overflow-hidden border border-[#3A342E] shadow-xl w-full max-w-[460px]"
      style={{ backgroundColor: '#141210', color: '#F4F2EE' }}
    >
      <div
        className="px-5 py-4 border-b-4 border-[#E5A038] flex items-center justify-between gap-3"
        style={{ backgroundColor: '#1D6FD1' }}
      >
        <div className="flex items-center gap-3">
          <UrbanLogo size={36} />
          <div>
            <p className="text-sm font-bold leading-tight" style={{ color: '#FFFFFF' }}>
              {settings.library_name || 'The Urban Library · Dhanbad'}
            </p>
            <p
              className="text-[10px] tracking-wider uppercase mt-0.5"
              style={{ color: '#DBEAFE' }}
            >
              Digital Membership ID
            </p>
          </div>
        </div>
        <span
          className="font-mono text-xs font-bold px-2.5 py-1 rounded"
          style={{ backgroundColor: '#0F2744', color: '#F0B04A' }}
        >
          {memberCode}
        </span>
      </div>

      <div className="p-5 grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
        <div className="sm:col-span-8 space-y-3">
          <div>
            <h4 className="text-xl font-bold" style={{ color: '#F4F2EE' }}>
              {student.name}
            </h4>
            <p className="text-xs font-medium" style={{ color: '#F0B04A' }}>
              {student.exam_goal} · {student.phone}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div>
              <p className="text-[10px] uppercase font-semibold" style={{ color: '#8C847A' }}>
                Plan & Shift
              </p>
              <p className="font-semibold mt-0.5" style={{ color: '#F4F2EE' }}>
                {planLabel(student.plan_type)} · {student.shift}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase font-semibold" style={{ color: '#8C847A' }}>
                Cabin / Seat
              </p>
              <p className="font-semibold mt-0.5" style={{ color: '#F4F2EE' }}>
                {formatCabin(student.seat_no)}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase font-semibold" style={{ color: '#8C847A' }}>
                Locker
              </p>
              <p className="font-semibold mt-0.5" style={{ color: '#F4F2EE' }}>
                {student.locker_no ? `L-${String(student.locker_no).padStart(2, '0')}` : 'None'}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase font-semibold" style={{ color: '#8C847A' }}>
                Valid Till
              </p>
              <p className="font-semibold mt-0.5" style={{ color: '#F4F2EE' }}>
                {formatDateIndian(student.valid_till)}
              </p>
            </div>
          </div>
        </div>

        <div className="sm:col-span-4 flex flex-col items-center">
          <div ref={qrWrapRef} className="bg-white p-2 rounded-xl">
            <QRCodeSVG value={qrValue} size={104} fgColor="#1D6FD1" />
          </div>
          <span
            className="mt-2 text-[10px] font-semibold px-2.5 py-0.5 rounded-full border"
            style={
              student.status === 'active'
                ? { backgroundColor: '#201B14', color: '#F0B04A', borderColor: '#E5A038' }
                : { backgroundColor: '#451A03', color: '#FCD34D', borderColor: '#B45309' }
            }
          >
            {student.status === 'active' ? 'ACTIVE' : 'PENDING'}
          </span>
        </div>
      </div>

      <div
        className="px-5 py-2.5 border-t border-[#2A2521] text-[10px] truncate"
        style={{ backgroundColor: '#0D0C0B', color: '#8C847A' }}
      >
        {settings.address}
      </div>
    </div>
  );
}

export default function DigitalIdCardModal({ open, onClose, student, settings }) {
  const qrWrapRef = useRef(null);

  if (!open || !student) return null;

  const memberCode = `UL-${String(student.id).padStart(4, '0')}`;
  const qrValue = `URBAN-MEMBER:${memberCode}:${student.phone}`;

  const handleDownloadPng = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 560;
    const ctx = canvas.getContext('2d');

    // Background
    ctx.fillStyle = '#141210';
    ctx.fillRect(0, 0, 960, 560);

    // Top Urban Blue header band
    ctx.fillStyle = '#1D6FD1';
    ctx.fillRect(0, 0, 960, 128);

    // Gold accent stripe
    ctx.fillStyle = '#E5A038';
    ctx.fillRect(0, 128, 960, 6);

    // Outer border
    ctx.strokeStyle = '#3A342E';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 956, 556);

    // Header text
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 34px Inter, Arial, sans-serif';
    ctx.fillText(settings.library_name || 'The Urban Library · Dhanbad', 44, 62);
    ctx.fillStyle = '#DCEBFC';
    ctx.font = '18px Inter, Arial, sans-serif';
    ctx.fillText('OFFICIAL DIGITAL MEMBERSHIP ID CARD', 44, 96);

    // Member badge top-right
    ctx.fillStyle = '#0F2744';
    ctx.fillRect(735, 38, 180, 48);
    ctx.fillStyle = '#F0B04A';
    ctx.font = 'bold 22px monospace';
    ctx.fillText(memberCode, 768, 70);

    // Student Name & Goal
    ctx.fillStyle = '#F4F2EE';
    ctx.font = 'bold 40px Inter, Arial, sans-serif';
    ctx.fillText(student.name, 44, 210);
    ctx.fillStyle = '#F0B04A';
    ctx.font = '600 22px Inter, Arial, sans-serif';
    ctx.fillText(`${student.exam_goal || 'Self-Study Member'} · ${student.phone}`, 44, 248);

    // Details Grid
    const fields = [
      ['PLAN', `${planLabel(student.plan_type)} (${student.shift})`],
      ['CABIN / SEAT', formatCabin(student.seat_no)],
      ['LOCKER', student.locker_no ? `L-${String(student.locker_no).padStart(2, '0')}` : 'Not Assigned'],
      ['VALID TILL', formatDateIndian(student.valid_till)],
    ];

    fields.forEach(([label, value], i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 44 + col * 320;
      const y = 320 + row * 95;
      ctx.fillStyle = '#9C948A';
      ctx.font = 'bold 15px Inter, Arial, sans-serif';
      ctx.fillText(label, x, y);
      ctx.fillStyle = '#F4F2EE';
      ctx.font = 'bold 24px Inter, Arial, sans-serif';
      ctx.fillText(value, x, y + 32);
    });

    // Footer address
    ctx.fillStyle = '#7D766D';
    ctx.font = '15px Inter, Arial, sans-serif';
    ctx.fillText(
      settings.address || '2A, 2nd Floor, Shrishti Arijit Enclave, Hirapur, Dhanbad',
      44,
      522
    );

    // Render SVG QR into canvas
    const svgEl = qrWrapRef.current?.querySelector('svg');
    const finishDownload = () => {
      const link = document.createElement('a');
      link.download = `urban-library-id-${student.phone}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    };

    if (svgEl) {
      const xml = new XMLSerializer().serializeToString(svgEl);
      const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.onload = () => {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(690, 210, 224, 224);
        ctx.drawImage(img, 704, 224, 196, 196);
        URL.revokeObjectURL(url);
        finishDownload();
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        finishDownload();
      };
      img.src = url;
    } else {
      finishDownload();
    }
  };

  const handlePrintIdCard = () => {
    document.body.classList.add('print-id-card');
    const cleanup = () => {
      document.body.classList.remove('print-id-card');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 print:hidden">
        <div className="bg-[#171513] rounded-2xl border border-[#2A2521] max-w-lg w-full p-6 space-y-5 shadow-2xl">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-bold text-[#F4F2EE] inline-flex items-center gap-2">
              <BadgeCheck size={18} className="text-[#F0B04A]" /> Digital Library ID Card
            </h3>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>

          <IdCardContent
            student={student}
            settings={settings}
            memberCode={memberCode}
            qrValue={qrValue}
            qrWrapRef={qrWrapRef}
          />

          <div className="flex gap-3">
            <button
              type="button"
              onClick={handleDownloadPng}
              className="btn-primary flex-1 py-2.5 text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download size={15} /> Download PNG
            </button>
            <button
              type="button"
              onClick={handlePrintIdCard}
              className="btn-outline px-4 py-2.5 text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Printer size={15} /> Print
            </button>
          </div>
        </div>
      </div>

      {/* Dedicated print-only portal so ONLY the ID card prints */}
      {createPortal(
        <div className="hidden print:flex print:items-center print:justify-center print:min-h-screen print:p-8 print:bg-white">
          <IdCardContent
            student={student}
            settings={settings}
            memberCode={memberCode}
            qrValue={qrValue}
          />
        </div>,
        document.body
      )}
    </>
  );
}
