import React, { useState } from 'react';
import { Menu, X, Sun, Moon, Smartphone } from 'lucide-react';
import UrbanLogo from './UrbanLogo';

export default function Navbar({
  libraryName = 'The Urban Library · Dhanbad',
  role,
  activeTab,
  theme = 'dark',
  showInstall = false,
  onInstallApp,
  onToggleTheme,
  onNavigate,
  onOpenLogin,
  onLogout,
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const publicLinks = [
    { id: 'home', label: 'Home' },
    { id: 'plans', label: 'Plans' },
    { id: 'facilities', label: 'Facilities' },
    { id: 'contact', label: 'Contact' },
  ];

  const studentLinks = [
    { id: 'student-dashboard', label: 'Dashboard' },
    { id: 'student-payments', label: 'Payments' },
    { id: 'student-locker', label: 'Locker' },
  ];

  const ownerLinks = [
    { id: 'owner-dashboard', label: 'Dashboard' },
    { id: 'owner-students', label: 'Students' },
    { id: 'owner-seats', label: 'Seats' },
    { id: 'owner-payments', label: 'Payments' },
    { id: 'owner-lockers', label: 'Lockers' },
    { id: 'owner-settings', label: 'Settings' },
  ];

  const links =
    role === 'owner' ? ownerLinks : role === 'student' ? studentLinks : publicLinks;

  const handleLinkClick = (id) => {
    setMobileOpen(false);
    onNavigate(id);
  };

  return (
    <header className="sticky top-0 z-30 bg-[#121110]/95 backdrop-blur border-b border-[#2A2521]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 h-16 flex items-center justify-between">
        <button
          type="button"
          onClick={() =>
            handleLinkClick(
              role === 'owner'
                ? 'owner-dashboard'
                : role === 'student'
                ? 'student-dashboard'
                : 'home'
            )
          }
          className="text-left inline-flex items-center gap-2.5 font-semibold text-[15px] sm:text-[17px] tracking-tight text-[#F4F2EE] hover:opacity-90 transition-opacity cursor-pointer"
        >
          <UrbanLogo size={30} />
          <span>{libraryName}</span>
        </button>

        {/* Desktop Nav */}
        <nav className="hidden md:flex items-center gap-6 text-[14px]">
          {links.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleLinkClick(item.id)}
                className={`cursor-pointer transition-colors py-1 ${
                  isActive
                    ? 'text-[#F0B04A] font-semibold border-b-2 border-[#E5A038]'
                    : 'text-[#B0A99F] hover:text-[#F4F2EE]'
                }`}
              >
                {item.label}
              </button>
            );
          })}

          {role ? (
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onLogout();
              }}
              className="cursor-pointer text-[#B0A99F] hover:text-red-400 font-medium transition-colors"
            >
              Logout
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onOpenLogin();
              }}
              className="cursor-pointer text-[#7CC0FF] font-semibold hover:underline"
            >
              Login
            </button>
          )}

          {showInstall && (
            <button
              type="button"
              onClick={onInstallApp}
              title="Install App Shortcut on Phone / Desktop"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#2C629E]/60 bg-[#162231] text-xs font-semibold text-[#7CC0FF] hover:bg-[#1C2D42] cursor-pointer transition-colors"
            >
              <Smartphone size={14} />
              <span>Install App</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
            aria-label="Toggle theme"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#2A2521] bg-[#171513] text-xs font-medium text-[#B0A99F] hover:text-[#F4F2EE] hover:bg-[#221E1B] cursor-pointer transition-colors"
          >
            {theme === 'dark' ? (
              <>
                <Sun size={14} className="text-[#F0B04A]" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon size={14} className="text-[#1D6FD1]" />
                <span>Dark</span>
              </>
            )}
          </button>
        </nav>

        {/* Mobile controls */}
        <div className="md:hidden flex items-center gap-1.5">
          {showInstall && (
            <button
              type="button"
              onClick={onInstallApp}
              title="Install App Shortcut"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#2C629E]/60 bg-[#162231] text-[11px] font-semibold text-[#7CC0FF]"
            >
              <Smartphone size={14} />
              <span>App</span>
            </button>
          )}
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
            aria-label="Toggle theme"
            className="p-2 rounded-lg border border-[#2A2521] bg-[#171513] text-[#F4F2EE]"
          >
            {theme === 'dark' ? (
              <Sun size={17} className="text-[#F0B04A]" />
            ) : (
              <Moon size={17} className="text-[#1D6FD1]" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="p-2 rounded-lg text-[#F4F2EE] hover:bg-[#201B14]"
            aria-label="Toggle Menu"
          >
            {mobileOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>

      {/* Mobile Dropdown */}
      {mobileOpen && (
        <div className="md:hidden border-t border-[#2A2521] bg-[#171513] px-4 py-3 flex flex-col gap-2">
          {links.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleLinkClick(item.id)}
              className={`text-left px-3 py-2 rounded-lg text-sm ${
                activeTab === item.id
                  ? 'bg-[#201B14] text-[#F0B04A] font-semibold'
                  : 'text-[#B0A99F] hover:bg-[#221E1B]'
              }`}
            >
              {item.label}
            </button>
          ))}
          {role ? (
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onLogout();
              }}
              className="text-left px-3 py-2 rounded-lg text-sm text-red-400 font-medium hover:bg-red-950/40"
            >
              Logout
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onOpenLogin();
              }}
              className="text-left px-3 py-2 rounded-lg text-sm text-[#7CC0FF] font-semibold bg-[#162231]"
            >
              Login
            </button>
          )}
        </div>
      )}
    </header>
  );
}
