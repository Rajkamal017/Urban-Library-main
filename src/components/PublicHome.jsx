import React, { useState } from 'react';
import {
  Wifi,
  Wind,
  Lock,
  Clock,
  MapPin,
  MessageCircle,
  ArrowRight,
  CheckCircle2,
  Phone,
  ExternalLink,
  X,
  Camera,
  Sparkles,
  ShieldCheck,
  HelpCircle,
  ChevronDown,
} from 'lucide-react';
import { buildWhatsAppLink, formatRupee } from '../lib/api';

const DEFAULT_MAPS_URL =
  'https://www.google.com/maps/place/The+Urban+Library+dhanbad/@23.8052564,86.4432654,820m/data=!3m2!1e3!4b1!4m6!3m5!1s0x39f6bd36052a7209:0xf8761ad1b579bf4c!8m2!3d23.8052564!4d86.4432654!16s%2Fg%2F11njr3xfh0?entry=ttu&g_ep=EgoyMDI2MTIxNC4wIKXMDSoASAFQAw%3D%3D';

const HERO_SLIDES = [
  {
    src: '/images/desk-focus.webp',
    title: 'Warm-lit Wooden Study Desk',
    subtitle: 'Personal lamp, charging socket & zero distraction',
  },
  {
    src: '/images/booths-lockers.webp',
    title: 'AC Study Hall & Overhead Lockers',
    subtitle: 'Numbered booths (A-1 to A-23+) with personal key lockers',
  },
  {
    src: '/images/jee-booth.webp',
    title: 'Dedicated Exam Prep Cabin (A-16)',
    subtitle: 'Ideal setup for JEE, NEET, UPSC, SSC & BPSC aspirants',
  },
  {
    src: '/images/laptop-booth.webp',
    title: 'Laptop & Online Lecture Friendly',
    subtitle: 'High-speed WiFi and dedicated power sockets in every booth',
  },
];

const GALLERY_ITEMS = [
  {
    src: '/images/booths-lockers.webp',
    tag: 'Study Hall',
    title: 'Wooden Cabins & Personal Lockers',
    desc: 'Individual key-lockable overhead cabinet and ergonomic cushioned chair at every seat.',
  },
  {
    src: '/images/jee-booth.webp',
    tag: 'Focus Zone',
    title: 'Individual Partitioned Desk',
    desc: 'Organize your books, study planners, and daily timetable comfortably.',
  },
  {
    src: '/images/laptop-booth.webp',
    tag: 'Online Prep',
    title: 'Laptop & Lecture Ready',
    desc: 'Desk charging point and fast WiFi built for uninterrupted online classes.',
  },
  {
    src: '/images/hallway.webp',
    tag: 'Ambience',
    title: 'Calm LED-Lit Entry Corridor',
    desc: 'Quiet, clean, and positive study environment from 6:00 AM to 10:00 PM.',
  },
  {
    src: '/images/reception.webp',
    tag: 'Help Desk',
    title: 'Reception & Admission Counter',
    desc: 'Visit the desk directly for walk-in admissions, cash fees, and locker keys.',
  },
  {
    src: '/images/wall-art.webp',
    tag: 'Interiors',
    title: 'Warm Aesthetic Study Walls',
    desc: 'Thoughtful warm ambient lighting and decor designed to reduce study fatigue.',
  },
];

function getEmbedMapUrl(mapsUrl) {
  const match = String(mapsUrl || '').match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (match) {
    return `https://maps.google.com/maps?q=${match[1]},${match[2]}&z=16&output=embed`;
  }
  return 'https://maps.google.com/maps?q=23.8052564,86.4432654&z=16&output=embed';
}

export default function PublicHome({
  settings,
  occupancy,
  onJoinClick,
  activeSection,
  theme = 'dark',
}) {
  const [heroIdx, setHeroIdx] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [landmarkTab, setLandmarkTab] = useState('banner'); // banner | building
  const [lightbox, setLightbox] = useState(null);
  const [openFaq, setOpenFaq] = useState(0);

  const faqs = [
    {
      q: 'Can I take a trial visit before joining?',
      a: 'Yes! Visit us any day between 8:00 AM and 8:00 PM at Shrishti Arijit Enclave (or message us on WhatsApp) to inspect the AC hall, wooden cabins, lighting, and WiFi speed before registering.',
    },
    {
      q: 'How does the security deposit refund work?',
      a: `Your one-time security deposit (${formatRupee(
        settings.security_deposit || 300
      )}) is 100% refundable when you discontinue your membership, provided your locker key (if allotted) is returned and your desk is in good condition.`,
    },
    {
      q: 'What are the locker charges and key rules?',
      a: `Optional overhead personal lockers are available for ${formatRupee(
        settings.locker_fee || 150
      )}/month so you can safely leave your books overnight. Please keep your key safe; a lost key carries a nominal lock/key replacement fee.`,
    },
    {
      q: 'What is the silence and phone call policy?',
      a: 'Pin-drop silence is maintained inside the study hall at all times. Phones must stay on silent mode, and all voice or video calls should be taken outside the study hall near reception.',
    },
    {
      q: 'Can I switch shifts or upgrade to Full Day later?',
      a: 'Yes, you can switch between Morning and Evening shifts or upgrade to Full Day anytime (subject to seat availability) by paying the difference at the desk or during renewal.',
    },
  ];

  const mapsUrl = settings.maps_url || DEFAULT_MAPS_URL;
  const embedUrl = getEmbedMapUrl(mapsUrl);
  const ownerPhoneDisplay = String(settings.whatsapp || '919835200369').replace(/^91(?=\d{10}$)/, '');
  const whatsappUrl = buildWhatsAppLink(
    settings.whatsapp || '919835200369',
    `Hello! I would like to know more about seats and timings at ${settings.library_name || 'The Urban Library'}.`
  );

  React.useEffect(() => {
    if (activeSection === 'facilities') {
      document.getElementById('section-facilities')?.scrollIntoView({ behavior: 'smooth' });
    } else if (activeSection === 'contact') {
      document.getElementById('section-contact')?.scrollIntoView({ behavior: 'smooth' });
    } else if (activeSection === 'home') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activeSection]);

  React.useEffect(() => {
    if (heroPaused || lightbox) return undefined;
    const timer = setInterval(() => {
      setHeroIdx((prev) => (prev + 1) % HERO_SLIDES.length);
    }, 4000);
    return () => clearInterval(timer);
  }, [heroPaused, lightbox]);

  const currentHero = HERO_SLIDES[heroIdx];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-10 sm:py-12 space-y-12">
      {/* Hero Section with Real Brand Showcase */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-6 space-y-5">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-[#F0B04A] bg-[#201B14] border border-[#E5A038]/35 px-3 py-1.5 rounded-full">
            <Sparkles size={13} />
            <span>Opp. Police Line Main Gate · Hirapur, Dhanbad</span>
          </div>

          <div className="space-y-3">
            <h1 className="text-3xl sm:text-[40px] font-bold tracking-tight text-[#F4F2EE] leading-[1.15]">
              A quiet space <span className="text-[#F0B04A]">made for focus</span>
            </h1>
            <p className="text-[16px] text-[#B0A99F] leading-relaxed">
              Self-study library with open seating — pick any available cabin with warm wooden
              desks, personal key lockers, AC hall, and high-speed WiFi.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={onJoinClick}
              className="btn-primary px-6 py-2.5 text-[14px] inline-flex items-center gap-2 cursor-pointer"
            >
              Join Now
              <ArrowRight size={16} />
            </button>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-outline px-5 py-2.5 text-[14px] inline-flex items-center gap-2"
            >
              <MessageCircle size={16} />
              Ask on WhatsApp
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-[#B0A99F]">
            <span>• Morning & Evening Shifts</span>
            <span>• {occupancy.available_lockers} Lockers Available</span>
            <span>• {ownerPhoneDisplay}</span>
          </div>
        </div>

        {/* Right: Interactive Auto-Cycling Library Photo Preview */}
        <div
          className="lg:col-span-6 space-y-3"
          onMouseEnter={() => setHeroPaused(true)}
          onMouseLeave={() => setHeroPaused(false)}
        >
          <div className="relative rounded-2xl overflow-hidden border border-[#2A2521] bg-[#171513] aspect-[4/3] shadow-2xl">
            {HERO_SLIDES.map((slide, idx) => (
              <img
                key={slide.src}
                src={slide.src}
                alt={slide.title}
                className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ease-in-out ${
                  heroIdx === idx ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              />
            ))}
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
            <div className="absolute top-3 right-3 flex items-center gap-1.5 bg-black/55 backdrop-blur px-2.5 py-1 rounded-full border border-white/10">
              {HERO_SLIDES.map((slide, idx) => (
                <button
                  key={slide.src}
                  type="button"
                  aria-label={`Show slide ${idx + 1}`}
                  onClick={() => setHeroIdx(idx)}
                  className={`h-1.5 rounded-full transition-all cursor-pointer ${
                    heroIdx === idx ? 'w-5 bg-[#F0B04A]' : 'w-1.5 bg-white/40 hover:bg-white/70'
                  }`}
                />
              ))}
            </div>
            <div className="absolute bottom-0 inset-x-0 p-4 sm:p-5 flex items-end justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-[#F0B04A]">
                  Real Library View
                </p>
                <p className="text-sm sm:text-base font-bold text-white">{currentHero.title}</p>
                <p className="text-xs text-neutral-300 mt-0.5">{currentHero.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setLightbox(currentHero)}
                className="text-xs px-3 py-1.5 rounded-lg bg-black/60 hover:bg-black/80 text-white border border-white/20 shrink-0 cursor-pointer"
              >
                Zoom
              </button>
            </div>
          </div>

          {/* Thumbnail Switcher */}
          <div className="grid grid-cols-4 gap-2.5">
            {HERO_SLIDES.map((slide, idx) => (
              <button
                key={slide.src}
                type="button"
                onClick={() => setHeroIdx(idx)}
                className={`rounded-xl overflow-hidden border-2 aspect-[16/10] cursor-pointer transition-all ${
                  heroIdx === idx
                    ? 'border-[#E5A038] scale-[1.02]'
                    : 'border-[#2A2521] opacity-65 hover:opacity-100'
                }`}
              >
                <img src={slide.src} alt={slide.title} className="w-full h-full object-cover" />
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Seats Available Now */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-[18px] font-semibold text-[#F4F2EE]">Seats Available Now</h2>
          <span className="text-xs font-medium text-[#7CC0FF] bg-[#162231] border border-[#2C629E]/50 px-2.5 py-1 rounded-full">
            Live availability
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="card-surface p-5 flex items-center justify-between">
            <div>
              <p className="text-[13px] text-[#B0A99F]">Morning shift</p>
              <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                {occupancy.morning_available} seats
              </p>
              <p className="text-xs text-[#7D766D] mt-1">
                {settings.morning_timing} · {occupancy.morning_occupied}/
                {occupancy.total_morning_seats} booked
              </p>
            </div>
            <div className="h-10 w-10 rounded-full bg-[#201B14] text-[#F0B04A] border border-[#E5A038]/40 flex items-center justify-center font-semibold text-sm">
              AM
            </div>
          </div>

          <div className="card-surface p-5 flex items-center justify-between">
            <div>
              <p className="text-[13px] text-[#B0A99F]">Evening shift</p>
              <p className="text-[22px] font-bold text-[#F4F2EE] mt-1">
                {occupancy.evening_available} seats
              </p>
              <p className="text-xs text-[#7D766D] mt-1">
                {settings.evening_timing} · {occupancy.evening_occupied}/
                {occupancy.total_evening_seats} booked
              </p>
            </div>
            <div className="h-10 w-10 rounded-full bg-[#162231] text-[#7CC0FF] border border-[#2C629E]/50 flex items-center justify-center font-semibold text-sm">
              PM
            </div>
          </div>
        </div>
      </section>

      {/* Real Library Photo Gallery */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-[18px] font-semibold text-[#F4F2EE] inline-flex items-center gap-2">
              <Camera size={18} className="text-[#F0B04A]" /> Inside the Library
            </h2>
            <p className="text-xs text-[#B0A99F] mt-0.5">
              Real photos from The Urban Library · Dhanbad (click any photo to enlarge)
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {GALLERY_ITEMS.map((item) => (
            <button
              key={item.src}
              type="button"
              onClick={() => setLightbox(item)}
              className="card-surface overflow-hidden text-left group hover:border-[#E5A038]/60 transition-all cursor-pointer"
            >
              <div className="aspect-[16/10] overflow-hidden bg-[#11100F] relative">
                <img
                  src={item.src}
                  alt={item.title}
                  loading="lazy"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
                <span className="absolute top-2.5 left-2.5 text-[11px] font-semibold bg-black/70 backdrop-blur text-[#F0B04A] px-2.5 py-0.5 rounded-full border border-white/10">
                  {item.tag}
                </span>
              </div>
              <div className="p-4">
                <p className="text-sm font-semibold text-[#F4F2EE]">{item.title}</p>
                <p className="text-xs text-[#B0A99F] mt-1 line-clamp-2">{item.desc}</p>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Facilities */}
      <section id="section-facilities" className="space-y-3.5 scroll-mt-24">
        <h2 className="text-[18px] font-semibold text-[#F4F2EE]">Facilities</h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="card-surface p-5">
            <div className="flex items-center justify-between text-[#B0A99F] text-[13px]">
              <span>Internet</span>
              <Wifi size={16} className="text-[#7CC0FF]" />
            </div>
            <p className="text-[20px] font-bold text-[#F4F2EE] mt-1.5">WiFi</p>
            <p className="text-xs text-[#7D766D] mt-1">High-speed dual fiber</p>
          </div>

          <div className="card-surface p-5">
            <div className="flex items-center justify-between text-[#B0A99F] text-[13px]">
              <span>Comfort</span>
              <Wind size={16} className="text-[#7CC0FF]" />
            </div>
            <p className="text-[20px] font-bold text-[#F4F2EE] mt-1.5">AC</p>
            <p className="text-xs text-[#7D766D] mt-1">Silent cooling & power backup</p>
          </div>

          <div className="card-surface p-5">
            <div className="flex items-center justify-between text-[#B0A99F] text-[13px]">
              <span>Storage</span>
              <Lock size={16} className="text-[#F0B04A]" />
            </div>
            <p className="text-[20px] font-bold text-[#F4F2EE] mt-1.5">Locker</p>
            <p className="text-xs text-[#7D766D] mt-1">
              {occupancy.available_lockers} lockers available
            </p>
          </div>

          <div className="card-surface p-5">
            <div className="flex items-center justify-between text-[#B0A99F] text-[13px]">
              <span>Timings</span>
              <Clock size={16} className="text-[#F0B04A]" />
            </div>
            <p className="text-[17px] sm:text-[18px] font-bold text-[#F4F2EE] mt-1.5">
              {settings.full_timing || '6:00 AM – 10:00 PM'}
            </p>
            <p className="text-xs text-[#7D766D] mt-1">Open daily (including Sundays)</p>
          </div>
        </div>

        <div className="card-surface px-5 py-3.5 flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-[#B0A99F]">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 size={15} className="text-[#F0B04A]" /> RO Drinking Water
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 size={15} className="text-[#F0B04A]" /> Individual Desk LED & Charging Socket
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 size={15} className="text-[#F0B04A]" /> Daily Newspapers & Magazines
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 size={15} className="text-[#F0B04A]" /> CCTV Security & Separate Lunch Space
          </span>
        </div>
      </section>

      {/* Library Rules & FAQs */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-[18px] font-semibold text-[#F4F2EE] inline-flex items-center gap-2">
              <HelpCircle size={18} className="text-[#F0B04A]" /> Library Rules & FAQs
            </h2>
            <p className="text-xs text-[#B0A99F] mt-0.5">
              Clear guidelines for a calm, distraction-free study environment
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Core Rules */}
          <div className="lg:col-span-5 card-surface p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F4F2EE]">
              <ShieldCheck size={16} className="text-[#7CC0FF]" />
              <span>House Rules for Focus</span>
            </div>
            <ul className="space-y-3 text-xs sm:text-[13px] text-[#B0A99F]">
              <li className="flex items-start gap-2.5">
                <CheckCircle2 size={15} className="text-[#F0B04A] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-[#F4F2EE]">Pin-Drop Silence:</strong> Keep phones on
                  silent mode; attend calls outside the study hall only.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 size={15} className="text-[#F0B04A] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-[#F4F2EE]">Clean & Food-Free Desks:</strong> Use the
                  separate lunch area for meals; sealed water bottles are welcome at desks.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 size={15} className="text-[#F0B04A] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-[#F4F2EE]">QR Check-In & Check-Out:</strong> Scan the
                  desk QR when arriving and leaving to log your study hours.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <CheckCircle2 size={15} className="text-[#F0B04A] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-[#F4F2EE]">24/7 CCTV & Respectful Conduct:</strong>{' '}
                  Safe, disciplined space trusted by competitive exam aspirants and parents.
                </span>
              </li>
            </ul>
          </div>

          {/* Interactive FAQ Accordion */}
          <div className="lg:col-span-7 card-surface divide-y divide-[#2A2521] overflow-hidden">
            {faqs.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                    className="w-full px-5 py-4 text-left flex items-center justify-between gap-3 hover:bg-[#221E1B] transition-colors cursor-pointer"
                  >
                    <span className="text-sm font-semibold text-[#F4F2EE]">{item.q}</span>
                    <ChevronDown
                      size={16}
                      className={`text-[#F0B04A] shrink-0 transition-transform duration-200 ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-xs sm:text-[13px] text-[#B0A99F] leading-relaxed">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Location & Landmarks */}
      <section id="section-contact" className="space-y-3.5 scroll-mt-24">
        <h2 className="text-[18px] font-semibold text-[#F4F2EE]">Location & Landmarks</h2>
        <div className="card-surface p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-[13px] text-[#B0A99F] inline-flex items-center gap-1.5">
                <MapPin size={15} className="text-[#F0B04A]" /> Official Address
              </p>
              <p className="text-[17px] sm:text-[19px] font-bold text-[#F4F2EE]">
                {settings.address ||
                  '2A, 2nd Floor, Shrishti Arijit Enclave, Opp. Police Line Main Gate, Hirapur, Dhanbad - 826001'}
              </p>
              <p className="text-xs text-[#7CC0FF]">
                Contact: {ownerPhoneDisplay}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <a
                href={mapsUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-outline px-4 py-2 text-[13px] inline-flex items-center gap-1.5"
              >
                <MapPin size={14} /> Google Maps Directions <ExternalLink size={13} />
              </a>
              <a
                href={`tel:+${settings.whatsapp || '919835200369'}`}
                className="btn-outline px-4 py-2 text-[13px] inline-flex items-center gap-1.5"
              >
                <Phone size={14} /> Call Desk
              </a>
              <button
                type="button"
                onClick={onJoinClick}
                className="btn-primary px-4 py-2 text-[13px] cursor-pointer"
              >
                Book a Seat
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Interactive Map (adapts to Light/Dark theme) */}
            <div className="lg:col-span-7 relative rounded-xl overflow-hidden border border-[#2A2521] bg-[#11100F] h-64 sm:h-72">
              <iframe
                title="The Urban Library Dhanbad Location Map"
                src={embedUrl}
                style={
                  theme === 'dark'
                    ? {
                        filter:
                          'invert(92%) hue-rotate(180deg) saturate(85%) brightness(90%) contrast(95%)',
                      }
                    : undefined
                }
                className="w-full h-full border-0"
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                allowFullScreen
              />
              <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/5 rounded-xl" />
            </div>

            {/* Landmark Photo Switcher (Banner / Building) */}
            <div className="lg:col-span-5 flex flex-col rounded-xl overflow-hidden border border-[#2A2521] bg-[#11100F] h-64 sm:h-72">
              <div className="flex items-center justify-between px-3 py-2 border-b border-[#2A2521] bg-[#171513]">
                <span className="text-xs font-medium text-[#B0A99F]">Exterior Landmark</span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setLandmarkTab('banner')}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                      landmarkTab === 'banner'
                        ? 'bg-[#1D6FD1] text-white'
                        : 'text-[#B0A99F] hover:bg-[#221E1B]'
                    }`}
                  >
                    Board
                  </button>
                  <button
                    type="button"
                    onClick={() => setLandmarkTab('building')}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                      landmarkTab === 'building'
                        ? 'bg-[#1D6FD1] text-white'
                        : 'text-[#B0A99F] hover:bg-[#221E1B]'
                    }`}
                  >
                    Building
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  setLightbox({
                    src:
                      landmarkTab === 'banner'
                        ? '/images/brand-banner.webp'
                        : '/images/building.webp',
                    title:
                      landmarkTab === 'banner'
                        ? 'The Urban Library Official Board'
                        : 'Shrishti Arijit Enclave Building View',
                    desc: '2A, 2nd Floor, Shrishti Arijit Enclave, Opp. Police Line Main Gate, Dhanbad',
                  })
                }
                className="flex-1 overflow-hidden relative cursor-pointer group"
              >
                <img
                  src={
                    landmarkTab === 'banner' ? '/images/brand-banner.webp' : '/images/building.webp'
                  }
                  alt="The Urban Library Dhanbad Landmark"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
                <span className="absolute bottom-2 right-2 text-[11px] bg-black/70 text-white px-2.5 py-1 rounded-md border border-white/15">
                  Click to zoom
                </span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Lightbox Modal */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="bg-[#171513] border border-[#2A2521] rounded-2xl max-w-3xl w-full overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#2A2521]">
              <div>
                <h3 className="text-base font-bold text-[#F4F2EE]">{lightbox.title}</h3>
                {(lightbox.desc || lightbox.subtitle) && (
                  <p className="text-xs text-[#B0A99F]">{lightbox.desc || lightbox.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="p-1.5 rounded-lg hover:bg-[#221E1B] text-[#B0A99F] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <div className="bg-black flex items-center justify-center max-h-[75vh]">
              <img
                src={lightbox.src}
                alt={lightbox.title}
                className="max-h-[75vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
