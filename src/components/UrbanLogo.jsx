import React from 'react';

export default function UrbanLogo({ size = 32 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="32" cy="32" r="30" fill="#1D6FD1" stroke="#6AB4FF" strokeWidth="2.5" />
      <circle cx="32" cy="32" r="21" fill="#0F2744" stroke="#3B8CE8" strokeWidth="1.5" />
      {/* Roof */}
      <path d="M18 28L32 17L46 28" stroke="#F4F2EE" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      {/* Three books under roof matching the real banner emblem */}
      <rect x="22" y="30" width="5" height="15" rx="1" fill="#D9483B" />
      <rect x="28.5" y="29" width="5" height="16" rx="1" fill="#F4F2EE" />
      <rect x="35.5" y="30.5" width="5" height="14.5" rx="1" transform="rotate(-10 35.5 30.5)" fill="#E5A038" />
    </svg>
  );
}
