import React, { useState, useEffect } from 'react';
import { X, User, Shield } from 'lucide-react';
import { apiRequest } from '../lib/api';
import PasswordInput from './PasswordInput';

export default function LoginModal({ open, onClose, onLoginSuccess }) {
  const [mode, setMode] = useState('student');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setError('');
      setPin('');
      setPassword('');
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      if (mode === 'owner') {
        const res = await apiRequest('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ role: 'owner', username, password }),
        });
        onLoginSuccess({ role: 'owner', user: res.user });
      } else {
        const res = await apiRequest('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ role: 'student', phone, pin }),
        });
        onLoginSuccess({ role: 'student', student: res.student });
      }
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center overflow-y-auto overscroll-contain p-4">
      <div className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full p-6 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-[#F4F2EE]">Sign In</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Role Switch */}
        <div className="grid grid-cols-2 gap-2 bg-[#0D0C0B] p-1 rounded-xl border border-[#2A2521]">
          <button
            type="button"
            onClick={() => {
              setMode('student');
              setError('');
            }}
            className={`py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
              mode === 'student'
                ? 'bg-[#201B14] text-[#F0B04A] border border-[#E5A038]/50'
                : 'text-[#B0A99F]'
            }`}
          >
            <User size={15} /> Student
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('owner');
              setError('');
            }}
            className={`py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
              mode === 'owner'
                ? 'bg-[#162231] text-[#7CC0FF] border border-[#2C629E]/60'
                : 'text-[#B0A99F]'
            }`}
          >
            <Shield size={15} /> Owner / Admin
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'student' ? (
            <>
              <div>
                <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="10-digit registered mobile"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
                  Password / Temp PIN
                </label>
                <PasswordInput
                  key="student-pin"
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="Password or 6-digit temp PIN"
                  autoComplete="current-password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
                  Admin Username
                </label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter admin username"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#A4B0A8] mb-1">
                  Password
                </label>
                <PasswordInput
                  key="owner-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter admin password"
                  autoComplete="current-password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#2B362F] bg-[#111513] text-[#F1F5F2] placeholder:text-[#5F6C63] text-sm focus:outline-none focus:border-[#3B8259]"
                />
              </div>
            </>
          )}

          {error && (
            <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-300 font-medium">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn-primary w-full py-2.5 text-sm cursor-pointer disabled:opacity-60"
          >
            {loading ? 'Checking...' : mode === 'owner' ? 'Open Owner Dashboard' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
