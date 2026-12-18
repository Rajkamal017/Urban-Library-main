import React, { useState, useEffect, useCallback } from 'react';
import { LogOut, X } from 'lucide-react';
import Navbar from './components/Navbar';
import PublicHome from './components/PublicHome';
import PlansJoin from './components/PlansJoin';
import LoginModal from './components/LoginModal';
import StudentPortal from './components/StudentPortal';
import OwnerDashboard from './components/OwnerDashboard';
import { apiRequest } from './lib/api';

const SESSION_KEY = 'urban_library_session_v1';
const THEME_KEY = 'urban_library_theme_v1';

export default function App() {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  const [overview, setOverview] = useState({
    settings: {
      library_name: 'The Urban Library · Dhanbad',
      address:
        '2A, 2nd Floor, Shrishti Arijit Enclave, Opp. Police Line Main Gate, Hirapur, Dhanbad - 826001',
      maps_url:
        'https://www.google.com/maps/place/The+Urban+Library+dhanbad/@23.8052564,86.4432654,820m/data=!3m2!1e3!4b1!4m6!3m5!1s0x39f6bd36052a7209:0xf8761ad1b579bf4c!8m2!3d23.8052564!4d86.4432654!16s%2Fg%2F11njr3xfh0?entry=ttu&g_ep=EgoyMDI2MTIxNC4wIKXMDSoASAFQAw%3D%3D',
      whatsapp: '919835200369',
      morning_timing: '6:00 AM – 2:00 PM',
      evening_timing: '2:00 PM – 10:00 PM',
      full_timing: '6:00 AM – 10:00 PM',
    },
    occupancy: {
      morning_available: 40,
      evening_available: 40,
      morning_occupied: 10,
      evening_occupied: 10,
      total_morning_seats: 50,
      total_evening_seats: 50,
      available_lockers: 16,
    },
  });

  const [session, setSession] = useState(() => {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const [activeTab, setActiveTab] = useState(() => {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed?.role === 'owner') return 'owner-dashboard';
      if (parsed?.role === 'student') return 'student-dashboard';
    } catch {
      // ignore
    }
    return 'home';
  });

  const [loginOpen, setLoginOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [joinNotice, setJoinNotice] = useState('');
  const [installPrompt, setInstallPrompt] = useState(() =>
    typeof window !== 'undefined' ? window.__deferredInstallPrompt || null : null
  );
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [isStandalone, setIsStandalone] = useState(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator?.standalone === true
    );
  });

  useEffect(() => {
    if (window.__deferredInstallPrompt) {
      setInstallPrompt(window.__deferredInstallPrompt);
    }
    const onBeforeInstall = (e) => {
      e.preventDefault();
      window.__deferredInstallPrompt = e;
      setInstallPrompt(e);
    };
    const onReady = () => {
      if (window.__deferredInstallPrompt) {
        setInstallPrompt(window.__deferredInstallPrompt);
      }
    };
    const onInstalled = () => {
      window.__deferredInstallPrompt = null;
      setInstallPrompt(null);
      setIsStandalone(true);
      setInstallGuideOpen(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('urban-install-ready', onReady);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('urban-app-installed', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('urban-install-ready', onReady);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('urban-app-installed', onInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    const promptEvent = installPrompt || window.__deferredInstallPrompt;
    if (promptEvent) {
      try {
        await promptEvent.prompt();
        await promptEvent.userChoice.catch(() => null);
      } finally {
        window.__deferredInstallPrompt = null;
        setInstallPrompt(null);
      }
      return;
    }
    setInstallGuideOpen(true);
  };

  const fetchOverview = useCallback(async () => {
    try {
      const data = await apiRequest('/public/overview');
      setOverview(data);
    } catch {
      // fallback to initial state
    }
  }, []);

  useEffect(() => {
    fetchOverview();
    const params = new URLSearchParams(window.location.search);
    const youpiOrderId = params.get('youpi_order');

    const handleYoupiReturn = async () => {
      if (!youpiOrderId) return false;
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete('youpi_order');
      window.history.replaceState({}, '', nextUrl.pathname + nextUrl.search + nextUrl.hash);
      try {
        const res = await apiRequest(`/payments/youpi/status/${encodeURIComponent(youpiOrderId)}`);
        if (res.status === 'paid' && res.student?.id) {
          saveSession({ role: 'student', studentId: res.student.id });
          setJoinNotice(
            res.kind === 'join'
              ? `Payment verified via YouPI-PG! Welcome, ${res.student.name} — your membership is now active.`
              : `Payment verified via YouPI-PG! Membership renewed for ${res.student.name}.`
          );
          setActiveTab('student-dashboard');
          fetchOverview();
          return true;
        }
      } catch {
        // fallback to normal auth check
      }
      return false;
    };

    handleYoupiReturn().then((handled) => {
      if (handled) return;
      apiRequest('/auth/me')
        .then((me) => {
          if (!me.authenticated) {
            setSession(null);
            localStorage.removeItem(SESSION_KEY);
            setActiveTab((tab) =>
              tab.startsWith('owner-') || tab.startsWith('student-') ? 'home' : tab
            );
            return;
          }
          if (me.role === 'owner') {
            saveSession({ role: 'owner', user: me.user });
            setActiveTab((tab) => (tab.startsWith('owner-') ? tab : 'owner-dashboard'));
          } else if (me.role === 'student') {
            saveSession({ role: 'student', studentId: me.studentId });
            setActiveTab((tab) => (tab.startsWith('student-') ? tab : 'student-dashboard'));
          }
        })
        .catch(() => {});
    });
  }, [fetchOverview]);

  const saveSession = (next) => {
    setSession(next);
    if (next) {
      localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } else {
      localStorage.removeItem(SESSION_KEY);
    }
  };

  const handleNavigate = (tab) => {
    setActiveTab(tab);
    if (tab === 'home' || tab === 'plans') {
      fetchOverview();
    }
  };

  const handleLoginSuccess = (authResult) => {
    if (authResult.role === 'owner') {
      saveSession({ role: 'owner', user: authResult.user });
      setActiveTab('owner-dashboard');
    } else {
      saveSession({ role: 'student', studentId: authResult.student.id });
      setActiveTab('student-dashboard');
    }
  };

  const handleSuccessJoin = (student, paymentMode) => {
    saveSession({ role: 'student', studentId: student.id });
    if (paymentMode === 'Razorpay' || paymentMode === 'YouPI-PG') {
      setJoinNotice(
        `Payment verified via ${paymentMode}! Welcome, ${student.name} — your membership is now active.`
      );
    } else if (paymentMode === 'Online') {
      setJoinNotice(
        `Welcome, ${student.name}! Your UPI UTR has been submitted for verification. Your membership will activate once the owner confirms receipt.`
      );
    } else {
      setJoinNotice(
        `Booking confirmed for ${student.name}! Please pay cash at the counter to activate your membership.`
      );
    }
    setActiveTab('student-dashboard');
    fetchOverview();
  };

  const handleLogout = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    } finally {
      setLogoutBusy(false);
      setLogoutConfirmOpen(false);
      saveSession(null);
      setJoinNotice('');
      setActiveTab('home');
      fetchOverview();
    }
  };

  const role = session?.role || null;

  return (
    <div className="min-h-screen flex flex-col bg-[#0D0C0B] text-[#F4F2EE]">
      <Navbar
        libraryName={overview.settings?.library_name || 'The Urban Library · Dhanbad'}
        role={role}
        activeTab={activeTab}
        theme={theme}
        showInstall={!isStandalone}
        onInstallApp={handleInstallApp}
        onToggleTheme={toggleTheme}
        onNavigate={handleNavigate}
        onOpenLogin={() => setLoginOpen(true)}
        onLogout={() => setLogoutConfirmOpen(true)}
      />

      <main className="flex-1">
        {!role && (activeTab === 'home' || activeTab === 'facilities' || activeTab === 'contact') && (
          <PublicHome
            settings={overview.settings}
            occupancy={overview.occupancy}
            activeSection={activeTab}
            theme={theme}
            onJoinClick={() => handleNavigate('plans')}
          />
        )}

        {!role && activeTab === 'plans' && (
          <PlansJoin
            settings={overview.settings}
            occupancy={overview.occupancy}
            razorpay={overview.razorpay}
            youpi={overview.youpi}
            onSuccessJoin={handleSuccessJoin}
            onBackHome={() => handleNavigate('home')}
          />
        )}

        {role === 'student' && (
          <StudentPortal
            studentId={session.studentId}
            activeTab={activeTab}
            joinNotice={joinNotice}
            onDismissNotice={() => setJoinNotice('')}
          />
        )}

        {role === 'owner' && (
          <OwnerDashboard
            activeTab={activeTab}
            onNavigate={handleNavigate}
            onSettingsUpdated={(newSettings) =>
              setOverview((prev) => ({ ...prev, settings: newSettings }))
            }
          />
        )}
      </main>

      <footer className="border-t border-[#2A2521] bg-[#121110]/85 py-5 px-4 sm:px-6 lg:px-10 text-xs text-[#7D766D]">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>
            {overview.settings?.library_name || 'The Urban Library · Dhanbad'} ·{' '}
            {overview.settings?.address}
          </span>
          {!role && (
            <button
              type="button"
              onClick={() => setLoginOpen(true)}
              className="text-[#7CC0FF] font-medium hover:underline cursor-pointer"
            >
              Student / Owner Login →
            </button>
          )}
        </div>
      </footer>

      <LoginModal
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onLoginSuccess={handleLoginSuccess}
      />

      {logoutConfirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center overflow-y-auto overscroll-contain p-4"
          onClick={() => !logoutBusy && setLogoutConfirmOpen(false)}
        >
          <div
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-sm w-full p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-950/50 border border-red-500/30 flex items-center justify-center text-red-400 shrink-0">
                  <LogOut size={18} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-[#F4F2EE]">Confirm Logout</h3>
                  <p className="text-xs text-[#B0A99F] mt-0.5">
                    {role === 'owner'
                      ? 'Sign out of Owner Dashboard?'
                      : 'Sign out of Student Portal?'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={logoutBusy}
                onClick={() => setLogoutConfirmOpen(false)}
                className="p-1 text-[#B0A99F] hover:text-[#F4F2EE] cursor-pointer disabled:opacity-50"
              >
                <X size={18} />
              </button>
            </div>

            <p className="text-xs text-[#B0A99F] leading-relaxed">
              {role === 'owner'
                ? 'Are you sure you want to log out from the Admin / Owner Dashboard? You will need your owner password to sign back in.'
                : 'Are you sure you want to log out from your Student Portal? You will need your mobile number and password to sign back in.'}
            </p>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={logoutBusy}
                onClick={() => setLogoutConfirmOpen(false)}
                className="btn-outline flex-1 py-2.5 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={logoutBusy}
                onClick={handleLogout}
                className="flex-1 py-2.5 text-xs font-semibold rounded-[10px] bg-[#D9383A] hover:bg-[#E04F51] text-white transition-colors cursor-pointer disabled:opacity-60"
              >
                {logoutBusy ? 'Logging out...' : 'Yes, Logout'}
              </button>
            </div>
          </div>
        </div>
      )}

      {installGuideOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center overflow-y-auto overscroll-contain p-4"
          onClick={() => setInstallGuideOpen(false)}
        >
          <div
            className="my-auto bg-[#171513] rounded-2xl border border-[#2A2521] max-w-md w-full p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <img src="/icon-192.png" alt="Urban Library App Icon" className="w-10 h-10 rounded-xl" />
                <div>
                  <h3 className="text-base font-bold text-[#F4F2EE]">Add Urban Library Shortcut</h3>
                  <p className="text-xs text-[#B0A99F]">Open directly from your home screen like an app</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInstallGuideOpen(false)}
                className="text-xs text-[#B0A99F] hover:text-[#F4F2EE] cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="space-y-3 text-xs text-[#B0A99F]">
              <div className="p-3.5 rounded-xl bg-[#0D0C0B] border border-[#2A2521] space-y-1">
                <p className="font-semibold text-[#F0B04A]">Android (Chrome / Edge / Samsung)</p>
                <p>
                  Tap the browser menu <strong className="text-[#F4F2EE]">⋮</strong> at top-right →
                  select <strong className="text-[#F4F2EE]">Add to Home screen</strong> or{' '}
                  <strong className="text-[#F4F2EE]">Install app</strong>.
                </p>
              </div>
              <div className="p-3.5 rounded-xl bg-[#0D0C0B] border border-[#2A2521] space-y-1">
                <p className="font-semibold text-[#7CC0FF]">iPhone / iPad (Safari)</p>
                <p>
                  Tap the <strong className="text-[#F4F2EE]">Share</strong> button at the bottom →
                  scroll down and tap <strong className="text-[#F4F2EE]">Add to Home Screen</strong>.
                </p>
              </div>
              <div className="p-3.5 rounded-xl bg-[#0D0C0B] border border-[#2A2521] space-y-1">
                <p className="font-semibold text-[#6EE7B7]">Desktop (Chrome / Edge)</p>
                <p>
                  Click the <strong className="text-[#F4F2EE]">Install icon</strong> at the right side of the address bar (or menu <strong className="text-[#F4F2EE]">⋮</strong> → <strong className="text-[#F4F2EE]">Cast, save, and share</strong> → <strong className="text-[#F4F2EE]">Install Urban Library</strong>).
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setInstallGuideOpen(false)}
              className="btn-primary w-full py-2.5 text-sm cursor-pointer"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
