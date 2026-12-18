// Partner Fleet & Rate Ledger — Stripe Sail Design System
// Displays verified partner vehicles, calculated transfer & standby rates from PDF rate cards,
// Luxury vs. Standard classification, and real vehicle inspection photos.

import { esc, attr, toast, dialog } from '../ui.js';
import * as core from '../../supabase/functions/_shared/core/index.js';

let pricingMode = 'net'; // 'net' | 'vat' (+10% Italian VAT)
let activeTab = 'all'; // 'all' | 'confirmed' | 'luxury' | 'standard' | 'pending'
let searchQuery = '';
let sizeFilter = 'all'; // 'all' | 'group:7_8' | 'group:12_16' | 'group:19_20' | 'group:28_30' | 'group:50_plus' | 'group:12_20' | 'exact:<pax>'
let groupBySize = true; // default true: visually organize vehicles by size bracket
let sortOrder = 'seats_asc'; // 'seats_asc' | 'seats_desc' | 'default'

// Logical Size Groups for Northern Italy & Lake Como Wedding Fleet
export const SIZE_GROUPS = [
  {
    key: 'group:3_4',
    label: 'Luxury Sedan',
    shortLabel: '3–4 Seats',
    paxRange: '3–4 seats',
    desc: 'Mercedes S-Class & E-Class',
    matcher: (p) => p >= 1 && p <= 4
  },
  {
    key: 'group:7_8',
    label: 'Minivan & VIP Van',
    shortLabel: '7–8 Seats',
    paxRange: '7–8 seats',
    desc: 'Mercedes V-Class & Sprinter VIP',
    matcher: (p) => p >= 5 && p <= 8
  },
  {
    key: 'group:12_16',
    label: 'Executive Minibus',
    shortLabel: '12–16 Seats',
    paxRange: '12–16 seats',
    desc: 'Mercedes Sprinter & Ford Transit',
    matcher: (p) => p >= 9 && p <= 16
  },
  {
    key: 'group:19_20',
    label: 'Touring Minibus',
    shortLabel: '19–20 Seats',
    paxRange: '19–20 seats',
    desc: 'Mercedes Minibus GT & Indcar Wing',
    matcher: (p) => p >= 17 && p <= 22
  },
  {
    key: 'group:28_30',
    label: 'Midibus / Small Coach',
    shortLabel: '28–30 Seats',
    paxRange: '28–30 seats',
    desc: 'Iveco Midibus & Mago 2',
    matcher: (p) => p >= 23 && p <= 35
  },
  {
    key: 'group:50_plus',
    label: 'Full-Size GT Coach',
    shortLabel: '50+ Seats',
    paxRange: '50+ seats',
    desc: 'Mercedes Tourismo & Setra GT',
    matcher: (p) => p >= 36
  }
];

export function getVehicleSizeGroup(pax) {
  const p = Number(pax) || 8;
  for (const grp of SIZE_GROUPS) {
    if (grp.matcher(p)) return grp;
  }
  return SIZE_GROUPS[1]; // fallback: 7-8 seats
}

export function matchesSizeFilter(pax, filter) {
  if (!filter || filter === 'all') return true;
  const p = Number(pax) || 8;
  if (filter.startsWith('exact:')) {
    const target = Number(filter.replace('exact:', ''));
    return p === target;
  }
  if (filter === 'group:12_20') {
    return p >= 9 && p <= 22;
  }
  const grp = SIZE_GROUPS.find((g) => g.key === filter);
  if (grp) return grp.matcher(p);
  return true;
}

// Service, Route & Vehicle Taxonomy for Multi-Tier Trip Calculator
export const ROUTE_CATALOG = {
  transfers: [
    { key: 'mxp_como', label: 'Malpensa (MXP) ⇄ Como', region: 'Lake Como ⇄ Airports' },
    { key: 'lin_como', label: 'Linate (LIN) ⇄ Como', region: 'Lake Como ⇄ Airports' },
    { key: 'bgy_como', label: 'Bergamo (BGY) ⇄ Como', region: 'Lake Como ⇄ Airports' },
    { key: 'mxp_milano', label: 'Malpensa (MXP) ⇄ Milano', region: 'Milan ⇄ Airports' },
    { key: 'lin_milano', label: 'Linate (LIN) ⇄ Milano', region: 'Milan ⇄ Airports' },
    { key: 'bgy_milano', label: 'Bergamo (BGY) ⇄ Milano', region: 'Milan ⇄ Airports' },
    { key: 'stazione_milano', label: 'Stazione Centrale ⇄ Milano Hotel', region: 'Milan City Transfers' },
    { key: 'mxp_stazione', label: 'Malpensa (MXP) ⇄ Stazione Centrale', region: 'Milan ⇄ Airports' },
    { key: 'milano_como', label: 'Milano Centro / FS ⇄ Como', region: 'Lake Como Excursions & City' },
    { key: 'tremezzo', label: 'Como ⇄ Tremezzo', region: 'Lake Como Excursions & City' },
    { key: 'bellagio', label: 'Como ⇄ Bellagio', region: 'Lake Como Excursions & City' }
  ],
  standby: [
    { key: 'dispo_4h', label: 'Disposizione 4h (Half Day)', desc: '75–100 km included · Standby & local touring' },
    { key: 'dispo_8h', label: 'Disposizione 8h (Full Day)', desc: '150–200 km included · Full-day disposal' },
    { key: 'dispo_8h_vip', label: 'Disposizione 8h Top VIP', desc: '150 km included · Club tables & mood lighting' },
    { key: 'hourly', label: 'Tariffa Oraria (Custom Hours)', desc: 'Hourly disposal at verified vehicle rate' }
  ]
};

// Dynamic Category Taxonomy (Auto-adapts to newly added vehicles in the table)
export function inferCategoryFromPax(pax) {
  const p = Number(pax) || 8;
  if (p <= 4) return 'sedan_3_4';
  if (p <= 8) return 'minivan_7_8';
  if (p <= 16) return 'minibus_12_16';
  if (p <= 22) return 'minibus_20';
  if (p <= 35) return 'coach_30';
  return 'coach_50';
}

export function inferCategoryLabel(cat, pax) {
  switch (cat) {
    case 'sedan_3_4': return `Luxury Sedan (${pax || '3–4'} Pax)`;
    case 'minivan_7_8': return `VIP Minivan (${pax || '7–8'} Pax)`;
    case 'minibus_12_16': return `Executive Minibus (${pax || '12–16'} Pax)`;
    case 'minibus_20': return `Touring Minibus (${pax || '18–22'} Pax)`;
    case 'coach_30': return `Executive Midibus / Coach (${pax || '30'} Pax)`;
    case 'coach_50': return `Full-Size GT Coach (${pax || '50+'} Pax)`;
    default: return `${cat} (${pax || ''} Pax)`;
  }
}

export function getTransportCategories(rows = FLEET_LEDGER_ROWS) {
  const allRows = (Array.isArray(rows) && rows.length > 0 ? rows : FLEET_LEDGER_ROWS).filter((r) => !r.excludedFromPricing);
  const paxes = allRows.map((r) => r.pax || 8).filter(Boolean);
  const minPax = paxes.length > 0 ? Math.min(...paxes) : 7;
  const maxPax = paxes.length > 0 ? Math.max(...paxes) : 30;

  const standardLabels = {
    all: { label: `All Transport Types (${minPax}–${maxPax} pax)`, paxRange: `${minPax}–${maxPax} pax`, desc: 'All available vehicles' },
    sedan_3_4: { label: 'Luxury Sedan (3–4 Pax)', paxRange: '3–4 pax', desc: 'Mercedes S-Class & E-Class' },
    minivan_7_8: { label: 'VIP Minivan (7–8 Pax)', paxRange: '7–8 pax', desc: 'Mercedes Sprinter VIP & V-Class' },
    minibus_12_16: { label: 'Executive Minibus (12–16 Pax)', paxRange: '12–16 pax', desc: 'Mercedes Sprinter & Ford Transit' },
    minibus_20: { label: 'Touring Minibus (18–22 Pax)', paxRange: '18–22 pax', desc: 'Mercedes Minibus 20 Pax' },
    coach_30: { label: 'Executive Midibus / Coach (30 Pax)', paxRange: '30 pax', desc: 'Executive Midibus 30 Pax' },
    coach_50: { label: 'Full-Size GT Coach (50+ Pax)', paxRange: '50+ pax', desc: 'Grand Tourismo Coaches' }
  };

  const map = new Map();
  map.set('all', { key: 'all', ...standardLabels.all });

  allRows.forEach((r) => {
    const catKey = r.category || inferCategoryFromPax(r.pax);
    if (!map.has(catKey)) {
      const std = standardLabels[catKey];
      map.set(catKey, {
        key: catKey,
        label: std ? std.label : (r.categoryLabel || inferCategoryLabel(catKey, r.pax)),
        paxRange: std ? std.paxRange : `${r.pax} pax`,
        desc: std ? std.desc : `${r.vehicleModel} category`
      });
    }
  });

  return Array.from(map.values());
}

export const TRANSPORT_CATEGORIES = [
  { key: 'all', label: 'All Transport Types (7–55 pax)', paxRange: '7–55 pax' },
  { key: 'minivan_7_8', label: 'VIP Minivan (7–8 Pax)', paxRange: '7–8 pax', desc: 'Mercedes Sprinter VIP (Avantgarde)' },
  { key: 'minibus_20', label: 'Touring Minibus (20 Pax)', paxRange: '20 pax', desc: 'Mercedes Minibus 20 Pax (Avantgarde)' },
  { key: 'coach_30', label: 'Touring Midibus / Coach (30 Pax)', paxRange: '30 pax', desc: 'Executive Midibus 30 Pax (Avantgarde)' }
];

export function getAllTransferRoutes(rows = FLEET_LEDGER_ROWS) {
  const routes = [...ROUTE_CATALOG.transfers];
  const keys = new Set(routes.map((r) => r.key));

  (rows || []).filter((v) => !v.excludedFromPricing).forEach((v) => {
    if (v.transfers && typeof v.transfers === 'object') {
      Object.entries(v.transfers).forEach(([k, t]) => {
        if (!keys.has(k) && t && t.net !== null && t.net !== undefined && Number(t.net) > 0) {
          keys.add(k);
          routes.push({
            key: k,
            label: t.label || k,
            region: 'Partner Specific Routes'
          });
        }
      });
    }
  });

  return routes;
}

// Expanded State for the Customizable Multi-Tier Trip Calculator
let calcState = {
  serviceType: 'transfer', // 'transfer' | 'standby'
  routeKey: 'mxp_como',
  transportCategory: 'all', // 'all' | any category
  tierFilter: 'all', // 'all' | 'luxury' | 'standard'
  passengerCount: 8,
  vehicleId: 'avantgarde_sprinter_8_bw',
  standbyHours: 8, // custom hourly standby duration
  tripDirection: 'one_way', // 'one_way' | 'round_trip' (2x)
  extraHours: 0,
  extraWaitHours: 0,
  includeZtl: false,
  nightWindow: false,
  includeVat: false,
  clientMarkupPct: 25
};

export function selectSpecificVehicle(vehicleId, rows = FLEET_LEDGER_ROWS) {
  const allRows = Array.isArray(rows) && rows.length > 0 ? rows : FLEET_LEDGER_ROWS;
  const veh = allRows.find((r) => r.id === vehicleId && !r.excludedFromPricing);
  if (!veh) return null;
  calcState.vehicleId = veh.id;
  if (veh.category) calcState.transportCategory = veh.category;
  if (veh.tier) calcState.tierFilter = veh.tier;
  if (veh.pax) calcState.passengerCount = veh.pax;

  // Smart service & route adaptation
  if (calcState.serviceType === 'transfer') {
    const hasCurrentRoute = Boolean(veh.transfers && veh.transfers[calcState.routeKey] && Number(veh.transfers[calcState.routeKey].net) > 0);
    if (!hasCurrentRoute) {
      const validRoutes = veh.transfers ? Object.keys(veh.transfers).filter((k) => veh.transfers[k] && Number(veh.transfers[k].net) > 0) : [];
      if (validRoutes.length > 0) {
        calcState.routeKey = validRoutes[0];
      } else if (veh.standby) {
        calcState.serviceType = 'standby';
        calcState.routeKey = veh.standby.dispo_8h ? 'dispo_8h' : (veh.standby.hourly ? 'hourly' : 'dispo_4h');
      }
    }
  } else {
    // Standby mode
    const hasCurrentStandby = Boolean(veh.standby && (veh.standby[calcState.routeKey] || (calcState.routeKey === 'hourly' && (veh.standby.hourly || veh.standby.extra_hour))));
    if (!hasCurrentStandby) {
      if (veh.standby) {
        calcState.routeKey = veh.standby.dispo_8h ? 'dispo_8h' : (veh.standby.hourly ? 'hourly' : 'dispo_4h');
      }
    }
  }
  return veh;
}

const PDF_COMO_DRIVER = 'assets/partner_fleet/como_driver/como_driver_rates_2027.pdf';
const PDF_LANDWAY = 'assets/partner_fleet/landway/landway_rates_2027.pdf';

export const FLEET_LEDGER_ROWS = [
  {
    id: 'como_sprinter_12',
    partnerId: 'partner_1792765279097_26hr',
    vehicleModel: 'Mercedes-Benz Sprinter',
    paxLabel: '12 pax',
    coachbuilder: 'Tomassini Style · Executive Conversion',
    pax: 12,
    category: 'minibus_12_16',
    categoryLabel: 'Executive Minibus (12–16 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Total Black · Unbranded · Two-tone leather · Privacy curtains',
    partnerName: 'Como Driver Services',
    baseCity: 'Lurate Caccivio (Como)',
    contactPerson: 'Salvatore Calzolaio',
    phone: '+39 320 727 0552',
    email: 'info@comodriver.com',
    website: 'https://www.comodriver.com',
    status: 'confirmed',
    excludedFromPricing: true,
    excludedReason: 'Excluded from price calculations (overpriced vs 19–20p touring minibuses)',
    statusLabel: 'Rates & 4 photos verified',
    repliedAt: '28 Oct 2026 · 09:22',
    ratePdf: PDF_COMO_DRIVER,
    ratePdfName: 'DORONGO 2027.pdf (2 pages)',
    transfers: {
      mxp_como: { label: 'Aeroporto di Malpensa', net: 350 },
      milano_como: { label: 'Milano Centro / Milano FS', net: 400 },
      lin_como: { label: 'Aeroporto di Linate', net: 400 },
      bgy_como: { label: 'Aeroporto di Bergamo', net: 450 },
      tremezzo: { label: 'Tremezzo', net: 300 },
      bellagio: { label: 'Bellagio', net: 300 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (100 km inclusi)', net: 500 },
      dispo_8h: { label: 'Disposizione 8h (200 km inclusi)', net: 900 },
      extra_hour: { label: 'Ore Extra', net: 100 },
      extra_wait: { label: 'Attesa extra (>1h aeroporto / >20m hotel)', net: 80 }
    },
    terms: {
      payment: 'Pagamento anticipato vista fattura',
      vat: 'Prezzi IVA 10% esclusa',
      included: 'Carburante, pedaggi autostradali, parcheggi, attesa 1h volo / 20m hotel',
      nightSurcharge: '+20% tra le 22:00 e le 06:00',
      cancellation: '14–28 giorni: 50% rimborso · <14 giorni: nessun rimborso (100% penale)'
    },
    photos: [
      {
        id: 'sprinter_ext_1',
        src: 'assets/partner_fleet/como_driver/sprinter_12_ext_1.jpg',
        file: 'Esterno Sprinter .jpeg',
        title: 'Exterior — Total Black Tomassini Style',
        caption: 'Unbranded total-black Mercedes-Benz Sprinter 12-seater with tinted privacy glass.'
      },
      {
        id: 'sprinter_int_1',
        src: 'assets/partner_fleet/como_driver/sprinter_12_int_1.jpg',
        file: 'Interno Sprinter 01.jpeg',
        title: 'Interior Cabin — Entry & Leather Seating',
        caption: 'Two-tone black & grey leather seats, wood-effect floor, and sliding door entry step.'
      },
      {
        id: 'sprinter_int_2',
        src: 'assets/partner_fleet/como_driver/sprinter_12_int_2.jpg',
        file: 'Interno Sprinter 02.jpeg',
        title: 'Interior Cabin — Passenger Rows & Curtains',
        caption: 'Individual contoured leather seats with 3-point belts and pleated window curtains.'
      },
      {
        id: 'sprinter_int_3',
        src: 'assets/partner_fleet/como_driver/sprinter_12_int_3.jpg',
        file: 'Interno Sprinter 03.jpeg',
        title: 'Interior Cabin — Rear 4-Seat Row',
        caption: 'Back row 4-passenger bench in matching black/grey leather trim.'
      }
    ]
  },
  {
    id: 'como_transit_16',
    partnerId: 'partner_1792765279097_26hr',
    vehicleModel: 'Ford Transit Minibus',
    paxLabel: '16 pax',
    coachbuilder: 'Carind · High-Roof Shuttle',
    pax: 16,
    category: 'minibus_12_16',
    categoryLabel: 'Executive Minibus (12–16 Pax)',
    tier: 'standard',
    tierLabel: 'Standard Shuttle',
    tierSpec: 'White exterior · High-back cloth/leatherette seats · Wood floor',
    partnerName: 'Como Driver Services',
    baseCity: 'Lurate Caccivio (Como)',
    contactPerson: 'Salvatore Calzolaio',
    phone: '+39 320 727 0552',
    email: 'info@comodriver.com',
    website: 'https://www.comodriver.com',
    status: 'confirmed',
    excludedFromPricing: true,
    excludedReason: 'Excluded from price calculations (overpriced vs 19–20p touring minibuses)',
    statusLabel: 'Rates & 3 photos verified',
    repliedAt: '28 Oct 2026 · 09:22',
    ratePdf: PDF_COMO_DRIVER,
    ratePdfName: 'DORONGO 2027.pdf (2 pages)',
    transfers: {
      mxp_como: { label: 'Aeroporto di Malpensa', net: 400 },
      milano_como: { label: 'Milano Centro / Milano FS', net: 450 },
      lin_como: { label: 'Aeroporto di Linate', net: 450 },
      bgy_como: { label: 'Aeroporto di Bergamo', net: 500 },
      tremezzo: { label: 'Tremezzo', net: 350 },
      bellagio: { label: 'Bellagio', net: 350 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (100 km inclusi)', net: 500 },
      dispo_8h: { label: 'Disposizione 8h (200 km inclusi)', net: 900 },
      extra_hour: { label: 'Ore Extra', net: 100 },
      extra_wait: { label: 'Attesa extra (>1h aeroporto / >20m hotel)', net: 80 }
    },
    terms: {
      payment: 'Pagamento anticipato vista fattura',
      vat: 'Prezzi IVA 10% esclusa',
      included: 'Carburante, pedaggi autostradali, parcheggi, attesa 1h volo / 20m hotel',
      nightSurcharge: '+20% tra le 22:00 e le 06:00',
      cancellation: '14–28 giorni: 50% rimborso · <14 giorni: nessun rimborso (100% penale)'
    },
    photos: [
      {
        id: 'transit_ext_1',
        src: 'assets/partner_fleet/como_driver/transit_16_ext_villa_erba.jpg',
        file: 'Immagine WhatsApp 2024-11-14 ore 10.38.37_00b2dee4.jpg',
        title: 'Exterior — Villa Erba (Cernobbio)',
        caption: 'White Ford Transit 16-seat minibus staged at Villa Erba on Lake Como.'
      },
      {
        id: 'transit_ext_2',
        src: 'assets/partner_fleet/como_driver/transit_16_ext_2.jpg',
        file: 'Minibus Ford Esterno 2.jpg',
        title: 'Exterior — Front Quarter & Boarding Step',
        caption: 'Carind conversion with power sliding door and automatic boarding step.'
      },
      {
        id: 'transit_int_1',
        src: 'assets/partner_fleet/como_driver/transit_16_int_1.jpg',
        file: 'Minibus Ford Interno - Copia.jpg',
        title: 'Interior Cabin — 16 Passenger Seats',
        caption: 'Center aisle layout with 16 high-back cloth/leatherette seats and dark wood-look floor.'
      }
    ]
  },
  {
    id: 'avantgarde_sprinter_7_red',
    partnerId: 'partner_1792765279535_l9ei',
    vehicleModel: 'Mercedes-Benz Sprinter (Red Interior)',
    paxLabel: '6 pax + 1 front',
    coachbuilder: 'VIP Diamond Carmine Red Leather Interior (6 rear + 1 front)',
    pax: 7,
    category: 'minivan_7_8',
    categoryLabel: 'VIP Minivan (7 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '6 rear VIP seats + 1 front passenger seat · Carmine red leather · Wood-effect deck · Reclining armchairs & curtains',
    partnerName: 'Avantgarde Limousine Service (Milano Cab)',
    baseCity: 'Milano (Via Calatafimi 12)',
    contactPerson: 'Vincenzo Lombardi',
    phone: '+39 333 269 7376',
    email: 'info@milanocab.it',
    website: 'https://www.avantgardelimousineservice.it/',
    secondaryWebsite: 'https://www.milanocab.it',
    status: 'confirmed',
    statusLabel: 'MXP–MI €250 · MXP–Como €380 · MXP–St.Moritz €1,100 (IVA es.) · 8h €800',
    repliedAt: '07 Dec 2026 · WA Confirmed',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Malpensa (MXP) ⇄ Milano', net: 250 },
      mxp_como: { label: 'Malpensa (MXP) ⇄ Como', net: 380 },
      mxp_st_moritz: { label: 'Malpensa (MXP) → St. Moritz', net: 1100 }
    },
    standby: {
      dispo_8h: { label: 'Disposizione 8h (150 km)', net: 800 },
      extra_hour: null,
      extra_wait: null
    },
    terms: {
      payment: 'POS a bordo / Bonifico su fattura',
      vat: 'Prezzi IVA 10% esclusa ("più IVA")',
      included: '150 km inclusi su disposizione 8h · Deposito Milano',
      extra: 'Eventuale ZTL Area C Milano (€97.50)',
      nightSurcharge: null,
      cancellation: null
    },
    photos: [
      {
        id: 'avantgarde_7p_red_ext',
        src: 'assets/partner_fleet/avantgarde/sprinter_7p_red_ext.jpg',
        file: 'sprinter_7p_red_ext.jpg',
        title: 'Exterior — Mercedes Sprinter 7 Pax (Red Interior)',
        caption: 'Total black Mercedes Sprinter configured with VIP Carmine Red leather interior.'
      },
      {
        id: 'avantgarde_7p_red_int_1',
        src: 'assets/partner_fleet/avantgarde/sprinter_7p_red_int_1.jpg',
        file: 'sprinter_7p_red_int_1.jpg',
        title: 'Interior — Carmine Red Diamond-Quilted Leather (7 Pax)',
        caption: 'Luxury diamond-stitched red leather armchairs with individual headrests.'
      },
      {
        id: 'avantgarde_7p_red_int_2',
        src: 'assets/partner_fleet/avantgarde/sprinter_7p_red_int_2.jpg',
        file: 'sprinter_7p_red_int_2.jpg',
        title: 'Interior Cabin — Red Seats & Wood-Tone Deck (7 Pax)',
        caption: 'Spacious passenger cabin with wide aisle and ambient mood lighting.'
      },
      {
        id: 'avantgarde_7p_red_int_3',
        src: 'assets/partner_fleet/avantgarde/sprinter_7p_red_int_3.jpg',
        file: 'sprinter_7p_red_int_3.jpg',
        title: 'Interior — Rear Reclining Seats & Privacy Curtains (7 Pax)',
        caption: 'Rear cabin view with pleated privacy curtains and deep luggage boot behind.'
      }
    ]
  },
  {
    id: 'avantgarde_sprinter_8_bw',
    partnerId: 'partner_1792765279535_l9ei',
    vehicleModel: 'Mercedes-Benz Sprinter VIP (Yacht Edition)',
    paxLabel: '7 pax + 1 front',
    coachbuilder: 'Two-Tone Silver & Navy Exterior · Yacht Pinstripe Leather & TV Partition (7 rear + 1 front)',
    pax: 8,
    category: 'minivan_7_8',
    categoryLabel: 'VIP Minivan (8 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '7 rear VIP seats + 1 front passenger seat · Silver hood/roof over metallic navy body (GL-995RH) · Navy quilted leather & blue/white pinstripe console w/ TV',
    partnerName: 'Avantgarde Limousine Service (Milano Cab)',
    baseCity: 'Milano (Via Calatafimi 12)',
    contactPerson: 'Vincenzo Lombardi',
    phone: '+39 333 269 7376',
    email: 'info@milanocab.it',
    website: 'https://www.avantgardelimousineservice.it/',
    secondaryWebsite: 'https://www.milanocab.it',
    status: 'confirmed',
    statusLabel: 'MXP–MI €250 · MXP–Como €380 · MXP–St.Moritz €1,300 (IVA es.) · 8h €800',
    repliedAt: '07 Dec 2026 · WA Confirmed',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Malpensa (MXP) ⇄ Milano', net: 250 },
      mxp_como: { label: 'Malpensa (MXP) ⇄ Como', net: 380 },
      mxp_st_moritz: { label: 'Malpensa (MXP) → St. Moritz', net: 1300 }
    },
    standby: {
      dispo_8h: { label: 'Disposizione 8h (150 km)', net: 800 },
      extra_hour: null,
      extra_wait: null
    },
    terms: {
      payment: 'POS a bordo / Bonifico su fattura',
      vat: 'Prezzi IVA 10% esclusa ("più IVA")',
      included: '150 km inclusi su disposizione 8h · Deposito Milano',
      extra: 'Eventuale ZTL Area C Milano (€97.50)',
      nightSurcharge: null,
      cancellation: null
    },
    photos: [
      {
        id: 'avantgarde_8p_bw_ext_1',
        src: 'assets/partner_fleet/avantgarde/sprinter_8p_bw_ext_1.jpg',
        file: 'sprinter_8p_bw_ext_1.jpg',
        title: 'Exterior — Mercedes Sprinter 8 Pax Two-Tone Silver & Navy (Side View)',
        caption: 'Two-tone Maybach-style silver upper over deep metallic navy lower body (8 passenger seats + driver, plate GL-995RH).'
      },
      {
        id: 'avantgarde_8p_bw_ext_2',
        src: 'assets/partner_fleet/avantgarde/sprinter_8p_bw_ext_2.jpg',
        file: 'sprinter_8p_bw_ext_2.jpg',
        title: 'Exterior — Mercedes Sprinter 8 Pax Two-Tone (Front Quarter)',
        caption: 'Unbranded two-tone silver & metallic navy Sprinter with Panamericana grille, discreet for VIP weddings and executive delegations.'
      },
      {
        id: 'avantgarde_8p_bw_int_tv',
        src: 'assets/partner_fleet/avantgarde/sprinter_8p_bw_int_tv.jpg',
        file: 'sprinter_8p_bw_int_tv.jpg',
        title: 'Interior — Navy Diamond Leather & Yacht Pinstripe w/ TV Partition',
        caption: 'Forward cabin bulkhead with large smart TV screen, blue/white yacht-pinstripe console, and starlight LED ceiling.'
      },
      {
        id: 'avantgarde_8p_bw_int_2',
        src: 'assets/partner_fleet/avantgarde/sprinter_8p_bw_int_2.jpg',
        file: 'sprinter_8p_bw_int_2.jpg',
        title: 'Interior — Navy Conference Armchairs & Rear Bench',
        caption: 'Club seating in navy diamond-quilted leather facing center pinstripe consoles plus 3-seat rear bench.'
      }
    ]
  },
  {
    id: 'avantgarde_sprinter_8_top_vip',
    partnerId: 'partner_1792765279535_l9ei',
    vehicleModel: 'Mercedes-Benz Sprinter Top VIP',
    paxLabel: '7 pax + 1 front',
    coachbuilder: 'Charcoal Grey Metallic · Cognac Diamond Maybach Seats (7 rear + 1 front · Video Verified)',
    pax: 8,
    category: 'minivan_7_8',
    categoryLabel: 'VIP Minivan (8 Pax Top)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '7 rear VIP seats + 1 front passenger seat · Metallic charcoal grey w/ Panamericana grille & chrome mirrors · Saddle cognac leather & mahogany tables · €140/h + IVA (8h €1,200 + IVA)',
    partnerName: 'Avantgarde Limousine Service (Milano Cab)',
    baseCity: 'Milano (Via Calatafimi 12)',
    contactPerson: 'Vincenzo Lombardi',
    phone: '+39 333 269 7376',
    email: 'info@milanocab.it',
    website: 'https://www.avantgardelimousineservice.it/',
    secondaryWebsite: 'https://www.milanocab.it',
    status: 'confirmed',
    statusLabel: '€140/h + IVA (8h €1,200) · MXP–St.Moritz €1,300 (IVA es.)',
    repliedAt: '07 Dec 2026 · WA Confirmed',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Malpensa (MXP) ⇄ Milano', net: 250 },
      mxp_como: { label: 'Malpensa (MXP) ⇄ Como', net: 380 },
      mxp_st_moritz: { label: 'Malpensa (MXP) → St. Moritz', net: 1300 }
    },
    standby: {
      hourly: { label: 'Tariffa oraria a disposizione', net: 140 },
      dispo_4h: { label: 'Disposizione 4h', net: 560 },
      dispo_8h: { label: 'Disposizione 8h (150 km)', net: 1200 },
      extra_hour: { label: 'Ore Extra', net: 140 },
      extra_wait: { label: 'Attesa extra', net: 140 }
    },
    terms: {
      payment: 'POS a bordo / Bonifico su fattura',
      vat: 'Prezzi IVA 10% esclusa ("più IVA")',
      included: '150 km inclusi su disposizione 8h · Deposito Milano',
      extra: 'Eventuale ZTL Area C Milano (€97.50)',
      nightSurcharge: null,
      cancellation: null
    },
    photos: [
      {
        id: 'avantgarde_8p_top_vip_video',
        src: 'assets/partner_fleet/avantgarde/top_8_pax.mp4',
        file: 'top 8 pax.mp4',
        title: 'Video Walkthrough — Charcoal Grey Sprinter Top 8 VIP (Cognac Leather)',
        caption: 'Video walkthrough of charcoal grey Mercedes Sprinter Top 8 VIP with saddle cognac electric seats and mahogany tables (€140/h + IVA · €1,200 / 8h + IVA).'
      }
    ]
  },
  {
    id: 'avantgarde_minibus_18',
    partnerId: 'partner_1792765279535_l9ei',
    vehicleModel: 'Mercedes-Benz Minibus',
    paxLabel: '20 pax',
    coachbuilder: 'Executive Coach Conversion (2x Units · WA Verified)',
    pax: 20,
    category: 'minibus_20',
    categoryLabel: 'Touring Minibus (20 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Leather reclining seats · Panoramic glass · Overhead luggage racks',
    partnerName: 'Avantgarde Limousine Service (Milano Cab)',
    baseCity: 'Milano (Via Calatafimi 12)',
    contactPerson: 'Vincenzo Lombardi',
    phone: '+39 333 269 7376',
    email: 'info@milanocab.it',
    website: 'https://www.avantgardelimousineservice.it/',
    secondaryWebsite: 'https://www.milanocab.it',
    status: 'confirmed',
    statusLabel: 'MXP €330 · 4h €550 · 8h €950 (+IVA)',
    repliedAt: '28–29 Oct 2026 · WA Confirmed',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Malpensa (MXP) ⇄ Milano', net: 330 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h', net: 550 },
      dispo_8h: { label: 'Disposizione 8h', net: 950 },
      extra_hour: null,
      extra_wait: null
    },
    terms: {
      payment: 'POS a bordo / Bonifico su fattura',
      vat: 'Prezzi IVA 10% esclusa ("più IVA")',
      included: '2 unità disponibili · Deposito Milano',
      extra: 'Eventuale ZTL Area C Milano (€97.50)',
      nightSurcharge: null,
      cancellation: null
    },
    photos: [
      {
        id: 'avantgarde_20_ext',
        src: 'assets/partner_fleet/avantgarde/minibus_20p_ext.jpg',
        file: 'minibus_20p_ext.jpg',
        title: 'Exterior — Mercedes Minibus 20 Pax (Total Black)',
        caption: 'Total black Mercedes touring minibus with tinted privacy windows and touring coach door.'
      },
      {
        id: 'avantgarde_20_int_1',
        src: 'assets/partner_fleet/avantgarde/minibus_20p_int_1.jpg',
        file: 'minibus_20p_int_1.jpg',
        title: 'Interior — 20 Passenger High-Back Leather Seats',
        caption: 'Spacious high-back leather seats with 3-point belts, center aisle, and overhead parcel racks.'
      },
      {
        id: 'avantgarde_20_int_ambient',
        src: 'assets/partner_fleet/avantgarde/minibus_20p_int_ambient.jpg',
        file: 'minibus_20p_int_ambient.jpg',
        title: 'Interior — Nighttime Blue LED Mood Lighting',
        caption: 'Interior illuminated with blue ambient ceiling LEDs for evening and late-night guest returns.'
      }
    ]
  },
  {
    id: 'avantgarde_coach_30',
    partnerId: 'partner_1792765279535_l9ei',
    vehicleModel: 'Iveco Executive Midibus',
    paxLabel: '30 pax',
    coachbuilder: 'Matte Satin Black Touring Midibus (WA Ext + Int Verified)',
    pax: 30,
    category: 'coach_30',
    categoryLabel: 'Touring Midibus / Coach (30 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Matte black unbranded exterior (cyan hood stripe & tricolore accent) · Black/red piped seats · Reversing camera & AC',
    partnerName: 'Avantgarde Limousine Service (Milano Cab)',
    baseCity: 'Milano (Via Calatafimi 12)',
    contactPerson: 'Vincenzo Lombardi',
    phone: '+39 333 269 7376',
    email: 'info@milanocab.it',
    website: 'https://www.avantgardelimousineservice.it/',
    secondaryWebsite: 'https://www.milanocab.it',
    status: 'confirmed',
    statusLabel: 'MXP–MI €400 · MXP–Como €500 · 4h €600 · 8h €1,200 (+IVA)',
    repliedAt: '29 Oct 2026 · WA Confirmed',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Malpensa (MXP) ⇄ Milano', net: 400 },
      mxp_como: { label: 'Malpensa (MXP) ⇄ Como', net: 500 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (75 km)', net: 600 },
      dispo_8h: { label: 'Disposizione 8h (150 km)', net: 1200 },
      extra_hour: null,
      extra_wait: null
    },
    terms: {
      payment: 'POS a bordo / Bonifico su fattura',
      vat: 'Prezzi IVA 10% esclusa ("più IVA")',
      included: '75 km inclusi su 4h · 150 km inclusi su 8h',
      extra: 'Eventuale ZTL Area C Milano (€97.50)',
      nightSurcharge: null,
      cancellation: null
    },
    photos: [
      {
        id: 'avantgarde_30_ext_side',
        src: 'assets/partner_fleet/avantgarde/coach_30p_ext_side.jpg',
        file: 'coach_30p_ext_side.jpg',
        title: 'Exterior — Matte Black Iveco Midibus 30 Pax (Side Profile)',
        caption: 'Matte satin black unbranded Iveco midibus with deep tinted panoramic windows, cyan hood stripe, and tricolore window accent.'
      },
      {
        id: 'avantgarde_30_ext_back',
        src: 'assets/partner_fleet/avantgarde/coach_30p_ext_back.jpg',
        file: 'coach_30p_ext_back.jpg',
        title: 'Exterior — 30 Pax Matte Black Midibus (Rear Luggage Boot)',
        caption: 'Matte black rear elevation with large luggage compartment boot and reversing camera.'
      },
      {
        id: 'avantgarde_30_int_1',
        src: 'assets/partner_fleet/avantgarde/coach_30p_int_1.jpg',
        file: 'coach_30p_int_1.jpg',
        title: 'Interior — Forward View Toward Cockpit & Windshield',
        caption: 'Forward cabin view showing center aisle toward driver cockpit, black seats with burgundy piping, and red curtains.'
      },
      {
        id: 'avantgarde_30_int_2',
        src: 'assets/partner_fleet/avantgarde/coach_30p_int_2.jpg',
        file: 'coach_30p_int_2.jpg',
        title: 'Interior — Right-Side Reclining Seats Looking Rearward',
        caption: 'Contoured black leather/cloth touring seats with burgundy red trim, 3-point seatbelts, and red curtains toward rear exit.'
      },
      {
        id: 'avantgarde_30_int_3',
        src: 'assets/partner_fleet/avantgarde/coach_30p_int_3.jpg',
        file: 'coach_30p_int_3.jpg',
        title: 'Interior — Left-Side Reclining Seats & Overhead AC Ducts',
        caption: 'Left-hand 2+2 seating rows looking toward rear bench with warm overhead LED strips and individual reading spots.'
      },
      {
        id: 'avantgarde_30_int_4',
        src: 'assets/partner_fleet/avantgarde/coach_30p_int_4.jpg',
        file: 'coach_30p_int_4.jpg',
        title: 'Interior — Full-Length Aisle & Rear Bench View',
        caption: 'Symmetrical view down illuminated center aisle toward rear 5-seat bench and overhead luggage racks.'
      }
    ]
  },
  // --- LANDWAY TOURISM (COMO / MILANO) ---
  {
    id: 'landway_minibus_19',
    partnerId: 'partner_1792761170109_96nx',
    vehicleModel: 'Mercedes-Benz Minibus GT',
    paxLabel: '19 pax',
    coachbuilder: 'Executive Minibus · Luxury VIP (19+1+1)',
    pax: 19,
    category: 'minibus_20',
    categoryLabel: 'Touring Minibus (18–22 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '100% Luxury fitted · Clean unbranded sides (small rear logo only)',
    partnerName: 'Landway Tourism',
    baseCity: 'Como / Milano',
    contactPerson: 'Melissa (Emergency: Massimo Rossi)',
    phone: '+39 02 3929 7050',
    email: 'info@landwaytourism.com',
    website: 'https://www.landwaytourism.com',
    status: 'confirmed',
    statusLabel: 'Rates & 5 photos verified (Interior + Exterior)',
    repliedAt: '03 Nov 2026 · 15:07',
    ratePdf: PDF_LANDWAY,
    ratePdfName: 'Listino Prezzi 2027 X DOROGO (PDF)',
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 350 },
      bgy_milano: { label: 'Milano Centro ⇄ Bergamo BGY', net: 350 },
      lin_milano: { label: 'Milano Centro ⇄ Linate LIN', net: 300 },
      stazione_milano: { label: 'Stazione Centrale ⇄ Milano Hotel', net: 300 },
      mxp_stazione: { label: 'Malpensa MXP ⇄ Stazione Centrale', net: 350 },
      milano_como: { label: 'Milano Hotel ⇄ Como', net: 450 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (Half Day)', net: 400 },
      dispo_8h: { label: 'Disposizione 8h (Full Day)', net: 700 },
      extra_hour: { label: 'Ore extra / attesa', net: 80 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: '30% >36h · 50% 24–36h · 100% <24h',
      included: 'Ore extra/attesa €80/h · Ore notturne €100/h (22:00-05:00) · ZTL Milano €60 esente IVA · Parcheggio MXP €30/h (solo pick-up) · Parcheggio BGY €15/h (pick-up e drop-off)',
      luggage: '12 valigie da stiva (hold bags) · 14–15 valigie medie (~45–60L) · 19 valigie piccole (cabin trolleys). Capacità: 19 pax + guida + autista'
    },
    photos: [
      {
        id: 'landway_minibus_19_ext_1',
        src: 'assets/partner_fleet/landway/19_posti_villa_erba_1.jpeg',
        file: '19 posti villa erba 1.jpeg',
        title: 'Exterior Front 3/4 — Mercedes-Benz Minibus 19 Pax at Villa Erba',
        caption: 'Total black unbranded Mercedes-Benz Sprinter luxury minibus parked at Villa Erba on Lake Como.'
      },
      {
        id: 'landway_minibus_19_ext_2',
        src: 'assets/partner_fleet/landway/19_posti_villa_erba_2.jpeg',
        file: '19 posti villa erba 2.jpeg',
        title: 'Exterior Side Profile — Mercedes-Benz Minibus 19 Pax at Villa Erba',
        caption: 'Full side profile showing tinted privacy glass and clean unbranded bodywork with lake backdrop.'
      },
      {
        id: 'landway_minibus_19_ext_3',
        src: 'assets/partner_fleet/landway/19_posti_villa_erba_3.jpeg',
        file: '19 posti villa erba 3.jpeg',
        title: 'Exterior Rear 3/4 — Mercedes-Benz Minibus 19 Pax at Villa Erba',
        caption: 'Rear view confirming unbranded clean coachwork with discreet small rear logo only.'
      },
      {
        id: 'landway_minibus_19_int_1',
        src: 'assets/partner_fleet/landway/19_posti_1_HD150SX.jpeg',
        file: '19 posti 1 HD150SX.jpeg',
        title: 'Interior VIP Cabin — Executive Leather Seating (19 Pax)',
        caption: 'Luxury contoured dark leather seating with individual headrests, ambient lighting, and executive aisle.'
      },
      {
        id: 'landway_minibus_19_int_2',
        src: 'assets/partner_fleet/landway/19_posti_2_HD150SX.jpeg',
        file: '19 posti 2 HD150SX.jpeg',
        title: 'Interior Forward View — Chauffeur Cockpit & Passenger Cabin',
        caption: 'Forward cabin perspective showing panoramic front windscreen, clean cockpit, and passenger rows.'
      }
    ]
  },
  {
    id: 'landway_minibus_19_older',
    partnerId: 'partner_1792761170109_96nx',
    vehicleModel: 'Mercedes-Benz Sprinter Minibus (Older Version · 2x Units)',
    paxLabel: '19 pax',
    coachbuilder: 'Executive Minibus · Older Version · 2x Units (19+1+1)',
    pax: 19,
    category: 'minibus_20',
    categoryLabel: 'Touring Minibus (18–22 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '2x units available (Numero mezzi: 2) · Older Version · Landway logo on side door · Note: Confirm with Landway that prices are the same as the newer unit',
    partnerName: 'Landway Tourism',
    baseCity: 'Como / Milano',
    contactPerson: 'Melissa (Emergency: Massimo Rossi)',
    phone: '+39 02 3929 7050',
    email: 'info@landwaytourism.com',
    website: 'https://www.landwaytourism.com/flotta/',
    status: 'confirmed',
    statusBadge: 'Older Version · Confirm Prices',
    statusLabel: 'Older Version · Same 2027 rates applied — confirm with Landway that prices are the same',
    repliedAt: '03 Nov 2026 · 15:07',
    ratePdf: PDF_LANDWAY,
    ratePdfName: 'Listino Prezzi 2027 X DOROGO (PDF)',
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 350 },
      bgy_milano: { label: 'Milano Centro ⇄ Bergamo BGY', net: 350 },
      lin_milano: { label: 'Milano Centro ⇄ Linate LIN', net: 300 },
      stazione_milano: { label: 'Stazione Centrale ⇄ Milano Hotel', net: 300 },
      mxp_stazione: { label: 'Malpensa MXP ⇄ Stazione Centrale', net: 350 },
      milano_como: { label: 'Milano Hotel ⇄ Como', net: 450 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (Half Day)', net: 400 },
      dispo_8h: { label: 'Disposizione 8h (Full Day)', net: 700 },
      extra_hour: { label: 'Ore extra / attesa', net: 80 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: '30% >36h · 50% 24–36h · 100% <24h',
      included: 'Note: Confirm with Landway that rates for this older version match the 2027 listino · Ore extra/attesa €80/h · Ore notturne €100/h (22:00-05:00) · ZTL Milano €60 esente IVA',
      luggage: 'Capacità: 19 passeggeri + 1 guida + 1 autista (bagno, aria condizionata, tavolini richiudibili, microfono)'
    },
    photos: [
      {
        id: 'landway_minibus_19_older_1',
        src: 'assets/partner_fleet/landway/sprinter_19_older_1.jpg',
        file: 'sprinter_19_older_1.jpg',
        title: 'Exterior Front-Left 3/4 — Older Version Sprinter 19 Pax',
        caption: 'Black Mercedes Sprinter (older version) with Landway Tourism logo on lower side door.'
      },
      {
        id: 'landway_minibus_19_older_2',
        src: 'assets/partner_fleet/landway/sprinter_19_older_2.jpg',
        file: 'sprinter_19_older_2.jpg',
        title: 'Exterior Front-Right 3/4 — Older Version Sprinter 19 Pax',
        caption: 'Front-right exterior profile showing tinted panoramic windows and Landway door emblem.'
      },
      {
        id: 'landway_minibus_19_older_3',
        src: 'assets/partner_fleet/landway/sprinter_19_older_3.jpg',
        file: 'sprinter_19_older_3.jpg',
        title: 'Interior Center Aisle — Black Leather Seats with Tan Piping',
        caption: 'Executive cabin interior with wood-look aisle, ambient ceiling lighting, and reclining black leather seats.'
      },
      {
        id: 'landway_minibus_19_older_4',
        src: 'assets/partner_fleet/landway/sprinter_19_older_4.jpg',
        file: 'sprinter_19_older_4.jpg',
        title: 'Interior Conference Table — 4-Seat Lounge with Cup Holders',
        caption: 'Forward lounge table configuration with cup holders, window curtains, and cockpit view.'
      }
    ]
  },
  {
    id: 'landway_midibus_29',
    partnerId: 'partner_1792761170109_96nx',
    vehicleModel: 'Iveco Midibus GT',
    paxLabel: '29 pax',
    coachbuilder: 'Executive Midibus · Luxury VIP (27/29+1+1)',
    pax: 29,
    category: 'coach_30',
    categoryLabel: 'Executive Midibus / Coach (30 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '100% Luxury fitted · Clean unbranded body sides (small Landway logo & contact text on lower glass entry door)',
    partnerName: 'Landway Tourism',
    baseCity: 'Como / Milano',
    contactPerson: 'Melissa (Emergency: Massimo Rossi)',
    phone: '+39 02 3929 7050',
    email: 'info@landwaytourism.com',
    website: 'https://www.landwaytourism.com',
    status: 'confirmed',
    statusLabel: 'Rates & 3 photos verified (Interior + Exterior)',
    repliedAt: '03 Nov 2026 · 15:07',
    ratePdf: PDF_LANDWAY,
    ratePdfName: 'Listino Prezzi 2027 X DOROGO (PDF)',
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 400 },
      bgy_milano: { label: 'Milano Centro ⇄ Bergamo BGY', net: 400 },
      lin_milano: { label: 'Milano Centro ⇄ Linate LIN', net: 350 },
      stazione_milano: { label: 'Stazione Centrale ⇄ Milano Hotel', net: 350 },
      mxp_stazione: { label: 'Malpensa MXP ⇄ Stazione Centrale', net: 400 },
      milano_como: { label: 'Milano Hotel ⇄ Como', net: 500 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (Half Day)', net: 500 },
      dispo_8h: { label: 'Disposizione 8h (Full Day)', net: 800 },
      extra_hour: { label: 'Ore extra / attesa', net: 80 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: '30% >36h · 50% 24–36h · 100% <24h',
      included: 'Ore extra/attesa €80/h · Ore notturne €100/h (22:00-05:00) · ZTL Milano €100 esente IVA · Parcheggio MXP €30/h (solo pick-up) · Parcheggio BGY €15/h (pick-up e drop-off)',
      luggage: '10–13 valigie da stiva (hold bags) · 20–25 valigie medie (~45–60L) · 27–29 valigie piccole (cabin trolleys). Capacità: 27–29 pax + guida + autista'
    },
    photos: [
      {
        id: 'landway_midibus_29_ext_1',
        src: 'assets/partner_fleet/landway/29_posti_2.jpeg',
        file: '29 posti 2.jpeg',
        title: 'Exterior & Cabin Entrance — Iveco Midibus 29 Pax',
        caption: 'Total black 29-seater touring midibus with open entry showing grey/black leather seats and small Landway logo/phone on lower door glass.'
      },
      {
        id: 'landway_midibus_29_int_1',
        src: 'assets/partner_fleet/landway/29_posti_3.jpeg',
        file: '29 posti 3.jpeg',
        title: 'Interior VIP Cabin — Executive Leather Passenger Seats',
        caption: 'Contoured luxury leather seating with dual-tone grey/black upholstery, 3-point seatbelts, and armrests.'
      },
      {
        id: 'landway_midibus_29_int_2',
        src: 'assets/partner_fleet/landway/29_posti_5.jpeg',
        file: '29 posti 5.jpeg',
        title: 'Interior Cabin Aisle — High Panoramic Ceiling',
        caption: 'Aisle perspective toward rear showing full passenger cabin, red curtains, overhead parcel racks, and AC vents.'
      }
    ]
  },
  {
    id: 'landway_coach_50',
    partnerId: 'partner_1792761170109_96nx',
    vehicleModel: 'Mercedes Tourismo & Setra GT Coach',
    paxLabel: '50 pax',
    coachbuilder: 'Gran Turismo Coach (49/51/53/55+1+1)',
    pax: 50,
    category: 'coach_50',
    categoryLabel: 'Full-Size GT Coach (50+ Pax)',
    tier: 'standard',
    tierLabel: 'Standard GT (Branded Livery)',
    tierSpec: '100% Luxury fitted interior · Has Landway company logos on sides & rear',
    partnerName: 'Landway Tourism',
    baseCity: 'Como / Milano',
    contactPerson: 'Melissa (Emergency: Massimo Rossi)',
    phone: '+39 02 3929 7050',
    email: 'info@landwaytourism.com',
    website: 'https://www.landwaytourism.com',
    status: 'confirmed',
    statusLabel: 'Rates & 4 photos verified (Interior + Exterior)',
    repliedAt: '03 Nov 2026 · 15:07',
    ratePdf: PDF_LANDWAY,
    ratePdfName: 'Listino Prezzi 2027 X DOROGO (PDF)',
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 450 },
      bgy_milano: { label: 'Milano Centro ⇄ Bergamo BGY', net: 450 },
      lin_milano: { label: 'Milano Centro ⇄ Linate LIN', net: 400 },
      stazione_milano: { label: 'Stazione Centrale ⇄ Milano Hotel', net: 400 },
      mxp_stazione: { label: 'Malpensa MXP ⇄ Stazione Centrale', net: 450 },
      milano_como: { label: 'Milano Hotel ⇄ Como', net: 550 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h (Half Day)', net: 600 },
      dispo_8h: { label: 'Disposizione 8h (Full Day)', net: 900 },
      extra_hour: { label: 'Ore extra / attesa', net: 80 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: '30% >36h · 50% 24–36h · 100% <24h',
      included: 'Ore extra/attesa €80/h · Ore notturne €100/h (22:00-05:00) · ZTL Milano €150 esente IVA · Parcheggio MXP €30/h (solo pick-up) · Parcheggio BGY €15/h (pick-up e drop-off)',
      luggage: 'Ampio bagagliaio passante per 50 valigie grandi da stiva + cappelliere interne. Capacità: 50–55 pax + guida + autista'
    },
    photos: [
      {
        id: 'landway_coach_50_ext_1',
        src: 'assets/partner_fleet/landway/3_BUS_50_POSTI_.jpeg',
        file: '3 BUS 50 POSTI .jpeg',
        title: 'Exterior Fleet Convoy — 3x Mercedes Tourismo GT Coaches (50 Pax)',
        caption: 'Convoy of 3 Mercedes-Benz Tourismo 50-seater Gran Turismo coaches showing side livery.'
      },
      {
        id: 'landway_coach_50_ext_2',
        src: 'assets/partner_fleet/landway/50_SEAT_BUS_.png',
        file: '50 SEAT BUS .png',
        title: 'Exterior Profile — Gran Turismo Coach (50 Pax)',
        caption: 'Full side exterior profile of Landway 50-seat touring coach.'
      },
      {
        id: 'landway_coach_50_int_1',
        src: 'assets/partner_fleet/landway/50_posti_interni_HA526.jpeg',
        file: '50 posti interni HA526.jpeg',
        title: 'Interior VIP Cabin — Executive Touring Recliners',
        caption: 'Long-distance executive cabin with wide reclining touring seats, aisle grab handles, and high ceiling.'
      },
      {
        id: 'landway_coach_50_int_2',
        src: 'assets/partner_fleet/landway/50_posti_interni_GN150.jpeg',
        file: '50 posti interni GN150.jpeg',
        title: 'Interior Passenger Cabin — Overhead Racks & Reading Lights (GN150)',
        caption: 'Forward passenger cabin perspective (GN150 depot shot) showing climate control nozzles, reading lights, and touring upholstery.'
      }
    ]
  },

  // --- PERLETTI AUTOSERVIZI (TOP CLASS LINE) ---
  {
    id: 'perletti_vclass_7',
    partnerId: 'partner_perletti_topclass',
    vehicleModel: 'Mercedes-Benz V-Class (2x Units)',
    paxLabel: '7 pax',
    coachbuilder: 'Luxury Minivan · Perletti Auto Division',
    pax: 7,
    category: 'minivan_7_8',
    categoryLabel: 'VIP Minivan (7 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '2x Classe V confirmed in 02 Nov email · Black 100% unbranded exterior on perlettibus.it · Interior photos & V-Class rates pending',
    partnerName: 'Perletti Autoservizi',
    baseCity: 'Bergamo / Milano',
    contactPerson: 'Andrea',
    phone: '+39 338 666 8249',
    email: 'info@perlettibus.it',
    website: 'https://www.perlettibus.it/perlettibus/parco-mezzi/auto/',
    status: 'pending',
    statusLabel: 'Confirmed in email · 1 site ext photo · Rates & interior pending',
    repliedAt: '02 Nov 2026 · 17:10',
    ratePdf: null,
    ratePdfName: null,
    transfers: null,
    transferNote: 'Andrea confirmed 2x Mercedes Classe V (7 pax) on 02 Nov ("se ha esigenze particolari ci chiede"); bespoke transfer quote on request.',
    standby: null,
    standbyNote: 'Awaiting V-Class 4h/8h net tariff & interior cabin photos (not published on perlettibus.it).',
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: '30% fino a 48h · 50% nelle 48h · 100% nelle 24h'
    },
    photos: [
      {
        id: 'perletti_vclass_7_ext_1',
        src: 'assets/partner_fleet/perletti/perletti_vclass_7p.jpg',
        file: 'perletti-auto-mercedes-classe-V-2025-im1.jpg',
        title: 'Exterior — Mercedes-Benz Classe V (Unbranded Black · perlettibus.it)',
        caption: 'Unbranded black Mercedes-Benz Classe V from perlettibus.it/parco-mezzi/auto/ (referenced by Andrea in 02 Nov email). Interior photos pending.'
      }
    ]
  },
  {
    id: 'perletti_minibus_20',
    partnerId: 'partner_perletti_topclass',
    vehicleModel: 'Mercedes-Benz Gran Capri',
    paxLabel: '20 pax',
    coachbuilder: 'Executive Minibus · Top Class Line',
    pax: 20,
    category: 'minibus_20',
    categoryLabel: 'Touring Minibus (18–22 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Modern black Gran Capri has small PERLETTI AUTOSERVIZI door text only (older Sprinter unit has side swoosh); interiors not published on site',
    partnerName: 'Perletti Autoservizi',
    baseCity: 'Bergamo / Milano',
    contactPerson: 'Andrea',
    phone: '+39 338 666 8249',
    email: 'info@perlettibus.it',
    website: 'https://www.perlettibus.it/perlettibus/parco-mezzi/mini-bus/',
    status: 'confirmed',
    statusLabel: 'Rates & 2 website exteriors verified · Interiors pending',
    repliedAt: '02 Nov 2026 · 17:10',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 500 },
      milano_como: { label: 'Milano Centro ⇄ Como', net: 550 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h', net: 700 },
      dispo_8h: { label: 'Disposizione 8h', net: 900 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: 'Quotazioni di riferimento; parcheggi e ZTL esclusi',
      cancellation: '30% fino a 48h · 50% nelle 48h · 100% nelle 24h'
    },
    photos: [
      {
        id: 'perletti_minibus_ext_capri',
        src: 'assets/partner_fleet/perletti/perletti_gran_capri_20p.jpg',
        file: 'image0-scaled-800x507-1.jpg',
        title: 'Exterior — Mercedes Gran Capri (2023 · Discreet Door Text)',
        caption: 'Modern black Mercedes Gran Capri minibus on perlettibus.it/mini-bus/ with small PERLETTI AUTOSERVIZI text below front door only. Interior photo pending.'
      },
      {
        id: 'perletti_minibus_ext_1',
        src: 'assets/partner_fleet/perletti/perletti_sprinter_minibus.png',
        file: 'perletti_sprinter_minibus.png',
        title: 'Exterior — Earlier Mercedes Sprinter Minibus (Swoosh Livery)',
        caption: 'Older black Sprinter at Perletti depot carrying cursive Perletti branding and silver side swoosh. Interior photo pending.'
      }
    ]
  },
  {
    id: 'perletti_midibus_30',
    partnerId: 'partner_perletti_topclass',
    vehicleModel: 'Iveco Wing Midibus (GH-467MB)',
    paxLabel: '28 pax',
    coachbuilder: 'Executive Midibus · Top Class Line (Iveco Indcar Wing)',
    pax: 28,
    category: 'coach_30',
    categoryLabel: 'Executive Midibus / Coach (28–30 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Black Iveco Wing GH-467MB with cursive Perletti side script (lower-branding option vs Mago 2); interior pending',
    partnerName: 'Perletti Autoservizi',
    baseCity: 'Bergamo / Milano',
    contactPerson: 'Andrea',
    phone: '+39 338 666 8249',
    email: 'info@perlettibus.it',
    website: 'https://www.perlettibus.it/perlettibus/parco-mezzi/mini-bus/',
    status: 'confirmed',
    statusLabel: 'Rates & exterior photo verified · Interior pending',
    repliedAt: '02 Nov 2026 · 17:10',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 550 },
      milano_como: { label: 'Milano Centro ⇄ Como', net: 600 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h', net: 700 },
      dispo_8h: { label: 'Disposizione 8h', net: 900 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: 'Quotazioni di riferimento; parcheggi e ZTL esclusi',
      cancellation: '30% fino a 48h · 50% nelle 48h · 100% nelle 24h'
    },
    photos: [
      {
        id: 'perletti_midibus_wing_ext',
        src: 'assets/partner_fleet/perletti/perletti_iveco_wing_28p.jpg',
        file: 'GH467MB-esterno-800x507-1.jpg',
        title: 'Exterior — Iveco Wing Midibus 28 Pax (Plate GH-467MB)',
        caption: 'Black Iveco Wing 28-seater on perlettibus.it/mini-bus/ with cursive Perletti lettering on side. Interior photo pending.'
      }
    ]
  },
  {
    id: 'perletti_mago2_30',
    partnerId: 'partner_perletti_topclass',
    vehicleModel: 'Iveco Mago 2 Midibus',
    paxLabel: '30 pax',
    coachbuilder: 'Executive Midibus · Top Class Line (Iveco Indcar Mago 2)',
    pax: 30,
    category: 'coach_30',
    categoryLabel: 'Executive Midibus / Coach (28–30 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Black Iveco Mago 2 with decorative pearl/silver swirl graphic & Perletti script; interior pending',
    partnerName: 'Perletti Autoservizi',
    baseCity: 'Bergamo / Milano',
    contactPerson: 'Andrea',
    phone: '+39 338 666 8249',
    email: 'info@perlettibus.it',
    website: 'https://www.perlettibus.it/perlettibus/parco-mezzi/mini-bus/',
    status: 'confirmed',
    statusLabel: 'Rates & exterior photo verified · Interior pending',
    repliedAt: '02 Nov 2026 · 17:10',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 550 },
      milano_como: { label: 'Milano Centro ⇄ Como', net: 600 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h', net: 700 },
      dispo_8h: { label: 'Disposizione 8h', net: 900 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: 'Quotazioni di riferimento; parcheggi e ZTL esclusi',
      cancellation: '30% fino a 48h · 50% nelle 48h · 100% nelle 24h'
    },
    photos: [
      {
        id: 'perletti_midibus_mago2_ext',
        src: 'assets/partner_fleet/perletti/perletti_iveco_mago2_30p.jpg',
        file: 'minibus-008-a.jpg',
        title: 'Exterior — Iveco Mago 2 Midibus 28–30 Pax (Swirl Livery)',
        caption: 'Black Iveco Mago 2 on perlettibus.it/mini-bus/ with Perletti script and decorative pearl/silver graphic. Interior photo pending.'
      }
    ]
  },
  {
    id: 'perletti_coach_52',
    partnerId: 'partner_perletti_topclass',
    vehicleModel: 'Setra S 515 HD, Tourismo & Neoplan GT',
    paxLabel: '52 pax',
    coachbuilder: 'Gran Turismo 2-Axle Coaches (51–55 pax)',
    pax: 52,
    category: 'coach_50',
    categoryLabel: 'Full-Size GT Coach (50+ Pax)',
    tier: 'standard',
    tierLabel: 'Grand Tourismo Coach',
    tierSpec: '2023–2026 black Neoplan/Setra/Tourismo units have discreet front-door text only; older fleet units have silver side graphics; interiors missing',
    partnerName: 'Perletti Autoservizi',
    baseCity: 'Bergamo / Milano',
    contactPerson: 'Andrea',
    phone: '+39 338 666 8249',
    email: 'info@perlettibus.it',
    website: 'https://www.perlettibus.it/perlettibus/parco-mezzi/bus/',
    status: 'confirmed',
    statusLabel: 'Rates & 7 GT exteriors verified · Interiors pending',
    repliedAt: '04 Nov 2026 · 11:00',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 600 },
      milano_como: { label: 'Milano ⇄ Como', net: 700 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h', net: 700 },
      dispo_8h: { label: 'Disposizione 8h', net: 900 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: 'Parcheggio ed eventuale Area C Milano esclusi',
      cancellation: '30% fino a 48h · 50% nelle 48h · 100% nelle 24h'
    },
    photos: [
      {
        id: 'perletti_coach_52_setra_blk',
        src: 'assets/partner_fleet/perletti/perletti_setra_515_black_52p.jpg',
        file: 'perletti-bus-setra-515-2023-im1.jpg',
        title: 'Exterior — Setra S 515 HD Restyling (Clean Black · Minimal Branding)',
        caption: 'Late-model black Setra S 515 HD from perlettibus.it/bus/ with tiny white front-corner company text only (matches 04 Nov email).'
      },
      {
        id: 'perletti_coach_52_tourismo_2025',
        src: 'assets/partner_fleet/perletti/perletti_tourismo_2025_52p.jpg',
        file: 'perletti-bus-mercedes-tourismo-2025-im1.jpg',
        title: 'Exterior — Mercedes-Benz Tourismo (2025 · Minimal Branding)',
        caption: '2025 black Mercedes Tourismo from perlettibus.it/bus/ with discreet Perletti name by front entry door only.'
      },
      {
        id: 'perletti_coach_52_neoplan_2026',
        src: 'assets/partner_fleet/perletti/perletti_neoplan_2026_52p.jpg',
        file: 'HD565XR.jpg',
        title: 'Exterior — Neoplan Tourliner (2026 · Plate HD-565XR)',
        caption: 'Newest 2026 black Neoplan Tourliner from perlettibus.it/bus/ with clean unbranded body panels and small front-door lettering.'
      },
      {
        id: 'perletti_coach_52_neoplan_2025',
        src: 'assets/partner_fleet/perletti/perletti_neoplan_2025_52p.jpg',
        file: 'perletti-bus-neoplan-tourliner-2025-im1.jpg',
        title: 'Exterior — Neoplan Tourliner (2025 · Minimal Branding)',
        caption: '2025 black Neoplan Tourliner from perlettibus.it/bus/ with discreet door name only.'
      },
      {
        id: 'perletti_coach_52_tourismo_fk902wg',
        src: 'assets/partner_fleet/perletti/perletti_tourismo_fk902wg_52p.jpg',
        file: 'FK902WG.jpg',
        title: 'Exterior — Mercedes Tourismo MB E 15 RHD (Plate FK-902WG)',
        caption: 'Clean black Mercedes Tourismo 15 RHD from perlettibus.it/bus/ with discreet white door text.'
      },
      {
        id: 'perletti_coach_52_setra_grey',
        src: 'assets/partner_fleet/perletti/perletti_setra_515_grey_52p.jpg',
        file: 'Setra-515-grigio.jpg',
        title: 'Exterior — Setra S 515 HD Metallic Grey (Clean Livery)',
        caption: 'Metallic silver-grey Setra S 515 HD from perlettibus.it/bus/ without side swirl graphics.'
      },
      {
        id: 'perletti_coach_52_ext_2',
        src: 'assets/partner_fleet/perletti/perletti_gt_fleet_lineup.jpg',
        file: 'perletti_gt_fleet_lineup.jpg',
        title: 'Exterior — Earlier GT Lineup (Setra + Irizar i6)',
        caption: 'Older GT coaches at Perletti depot showing website windscreen banners and side branding. Interior photos missing.'
      }
    ]
  },
  {
    id: 'perletti_maxibus_64',
    partnerId: 'partner_perletti_topclass',
    vehicleModel: 'Mercedes-Benz Tourismo RHD-L 3-Axle',
    paxLabel: '64 pax',
    coachbuilder: 'MaxiBus 3-Axle Coach · Older Swirl Livery',
    pax: 64,
    category: 'coach_50',
    categoryLabel: 'Full-Size GT Coach (50+ Pax)',
    tier: 'standard',
    tierLabel: 'MaxiBus 64 Pax',
    tierSpec: '3-axle 64-seat MaxiBus from perlettibus.it/maxi-bus/ (previously mislabeled under 52 pax) · Large silver swirl graphic & Perletti script',
    partnerName: 'Perletti Autoservizi',
    baseCity: 'Bergamo / Milano',
    contactPerson: 'Andrea',
    phone: '+39 338 666 8249',
    email: 'info@perlettibus.it',
    website: 'https://www.perlettibus.it/perlettibus/parco-mezzi/maxi-bus/',
    status: 'pending',
    statusLabel: 'On site · Differential 64p rate & interior pending',
    repliedAt: '04 Nov 2026 · 11:00',
    ratePdf: null,
    ratePdfName: null,
    transfers: null,
    transferNote: 'Andrea quoted 52-pax coaches on 04 Nov (MXP €600, Como €700); confirm whether 64-pax 3-axle Tourismo carries a surcharge.',
    standby: null,
    standbyNote: 'Awaiting 64-pax standby quote & cabin interior photos (photo re-matched from mislabeled 52p slot).',
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: '30% fino a 48h · 50% nelle 48h · 100% nelle 24h'
    },
    photos: [
      {
        id: 'perletti_maxibus_64_ext_1',
        src: 'assets/partner_fleet/perletti/perletti_tourismo_52.png',
        file: 'TOUR_007.png',
        title: 'Exterior — Mercedes Tourismo RHD-L 3-Axle MaxiBus (64 pax)',
        caption: 'Black 3-axle Tourismo RHD-L 64-seater from perlettibus.it/maxi-bus/ featuring Perletti script and large silver swirl graphic.'
      }
    ]
  },
  {
    id: 'guizzetti_sprinter_8',
    partnerId: 'partner_1793030996221_7t9y',
    vehicleModel: 'Mercedes-Benz Sprinter Luxury (8+1 posti)',
    paxLabel: '8 pax',
    coachbuilder: 'Executive Minivan · 8+1 Luxury (Arrival Jan/Feb 2027)',
    pax: 8,
    category: 'minivan_7_8',
    categoryLabel: 'VIP Minivan (7–8 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Total Black unbranded livery · 100% discreet · Fleet arrival Jan/Feb 2027',
    partnerName: 'Autoservizi Guizzetti',
    baseCity: 'Sovere (Bergamo / Brescia)',
    contactPerson: 'Cristian (Cell: 335 747 1244 · Ufficio: 035 982277)',
    phone: '+39 335 747 1244',
    secondaryPhone: '+39 035 982277',
    email: 'info@autoserviziguizzetti.com',
    website: 'https://www.autoserviziguizzetti.com',
    status: 'pending',
    statusBadge: 'Contact Jan/Feb 2027',
    statusLabel: 'Arriving Jan/Feb 2027 · Contact mid-Jan / Feb 2027',
    repliedAt: '03 Nov 2026 · 06:37',
    ratePdf: null,
    ratePdfName: null,
    transfers: null,
    transferNote: 'New 8+1 luxury minivan arriving Jan/Feb 2027. Cristian will send transfer rates and photos upon vehicle delivery.',
    standby: null,
    standbyNote: 'Awaiting 4h & 8h standby rates from Cristian (follow-up scheduled for mid-January 2027).',
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: 'Awaiting rate sheet and cancellation policy upon vehicle arrival'
    },
    photos: []
  },
  {
    id: 'guizzetti_minibus_19',
    partnerId: 'partner_1793030996221_7t9y',
    vehicleModel: 'Mercedes-Benz Sprinter Luxury (19+1)',
    paxLabel: '19 pax',
    coachbuilder: 'Total Black Extended High-Roof · 2+1 Quilted Leather',
    pax: 19,
    category: 'minibus_20',
    categoryLabel: 'Touring Minibus (18–22 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '100% unbranded Total Black exterior · 2+1 luxury quilted black leather w/ red piping (5x3 + 4 rear = 19 seats)',
    partnerName: 'Autoservizi Guizzetti',
    baseCity: 'Sovere (Bergamo / Brescia)',
    contactPerson: 'Cristian (Cell: 335 747 1244 · Ufficio: 035 982277)',
    phone: '+39 335 747 1244',
    secondaryPhone: '+39 035 982277',
    email: 'info@autoserviziguizzetti.com',
    website: 'https://www.autoserviziguizzetti.com',
    status: 'confirmed',
    statusLabel: 'Rates & 2 real email photos verified',
    repliedAt: '03 Nov 2026 · 06:37',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 350 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h Milano', net: 450 },
      dispo_8h: { label: 'Disposizione 8h Milano', net: 650 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: '+ €30 parcheggio Malpensa; eventuale Area C Milano da aggiungere; Spica 19+1 nuovo in arrivo 2027',
      cancellation: 'In attesa di policy formale da Cristian'
    },
    photos: [
      {
        src: 'assets/partner_fleet/guizzetti/sprinter_19_luxury_ext.jpg',
        file: 'esterno.jpg',
        title: 'Mercedes Sprinter Luxury 19+1 · Exterior (100% Unbranded)',
        caption: 'Total-black extended high-roof Mercedes Sprinter (pre-delivery plate 34 G 82377) sent in Email #42. Zero branding.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/sprinter_19_luxury_int.jpg',
        file: 'interno.jpg',
        title: 'Mercedes Sprinter Luxury 19+1 · VIP 2+1 Leather Cabin',
        caption: '2+1 diamond-quilted black leather seats with red piping (5 rows of 3 + 4 rear bench = 19 seats) & blue ambient LED strip.'
      }
    ]
  },
  {
    id: 'guizzetti_midibus_30',
    partnerId: 'partner_1793030996221_7t9y',
    vehicleModel: 'Temsa Midibus #115 (CY-923SE)',
    paxLabel: '30 pax',
    coachbuilder: 'Midibus GT (Temsa CY-923SE)',
    pax: 30,
    category: 'coach_30',
    categoryLabel: 'Executive Midibus / Coach (30 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Temsa #115 (CY-923SE) — 100% unbranded metallic charcoal grey body panels',
    partnerName: 'Autoservizi Guizzetti',
    baseCity: 'Sovere (Bergamo / Brescia)',
    contactPerson: 'Cristian (Cell: 335 747 1244 · Ufficio: 035 982277)',
    phone: '+39 335 747 1244',
    secondaryPhone: '+39 035 982277',
    email: 'info@autoserviziguizzetti.com',
    website: 'https://www.autoserviziguizzetti.com',
    status: 'confirmed',
    statusLabel: 'Rates & 2 real email photos verified (#115)',
    repliedAt: '03 Nov 2026 · 06:37',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 380 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h Milano', net: 500 },
      dispo_8h: { label: 'Disposizione 8h Milano', net: 720 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: '+ €30 parcheggio Malpensa; eventuale Area C Milano da aggiungere',
      cancellation: 'In attesa di policy formale da Cristian'
    },
    photos: [
      {
        src: 'assets/partner_fleet/guizzetti/temsa_115_midibus_ext.jpg',
        file: '115- ESTERNO.jpg',
        title: 'Fleet #115 — Temsa Midibus GT (CY-923SE) · Unbranded Exterior',
        caption: 'Metallic charcoal grey Temsa midibus #115 photographed at EMSA dealer — 100% clean unbranded body panels.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/temsa_115_midibus_int.jpg',
        file: '115- INTERNO.jpg',
        title: 'Fleet #115 — Temsa Midibus GT · Interior (2+2)',
        caption: 'Verified interior of Fleet #115 showing 2+2 touring seating in blue-grey patterned upholstery.'
      }
    ]
  },
  {
    id: 'guizzetti_iveco_121_30',
    partnerId: 'partner_1793030996221_7t9y',
    vehicleModel: 'Iveco Indcar Wing Midibus #121',
    paxLabel: '30 pax',
    coachbuilder: 'Midibus GT (Iveco Indcar Wing #121)',
    pax: 30,
    category: 'coach_30',
    categoryLabel: 'Executive Midibus / Coach (30 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Iveco #121 — small door logo, rear Guizzetti script & French Angles Morts sticker',
    partnerName: 'Autoservizi Guizzetti',
    baseCity: 'Sovere (Bergamo / Brescia)',
    contactPerson: 'Cristian (Cell: 335 747 1244 · Ufficio: 035 982277)',
    phone: '+39 335 747 1244',
    secondaryPhone: '+39 035 982277',
    email: 'info@autoserviziguizzetti.com',
    website: 'https://www.autoserviziguizzetti.com',
    status: 'confirmed',
    statusLabel: 'Rates & 2 real email photos verified (#121)',
    repliedAt: '03 Nov 2026 · 06:37',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 380 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h Milano', net: 500 },
      dispo_8h: { label: 'Disposizione 8h Milano', net: 720 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: '+ €30 parcheggio Malpensa; eventuale Area C Milano da aggiungere',
      cancellation: 'In attesa di policy formale da Cristian'
    },
    photos: [
      {
        src: 'assets/partner_fleet/guizzetti/iveco_121_midibus_ext.jpeg',
        file: '121 - lato.jpeg',
        title: 'Fleet #121 — Iveco Indcar Wing Midibus · Exterior',
        caption: 'Metallic grey/black Iveco midibus #121 with small round door emblem, rear window Guizzetti script, and Angles Morts sticker.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/iveco_121_midibus_int.jpeg',
        file: '121 interno.jpeg',
        title: 'Fleet #121 — Iveco Indcar Wing Midibus · Interior (2+2)',
        caption: 'Verified interior of Fleet #121 showing 2+2 charcoal/red touring seats.'
      }
    ]
  },
  {
    id: 'guizzetti_coach_50',
    partnerId: 'partner_1793030996221_7t9y',
    vehicleModel: 'Mercedes-Benz Tourismo & Irizar i6S GT',
    paxLabel: '50 pax',
    coachbuilder: 'Gran Turismo Euro 6 Coaches (#103, #104, GX-382AE & 2x Tourismo)',
    pax: 50,
    category: 'coach_50',
    categoryLabel: 'Full-Size GT Coach (50+ Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: '2x new Tourismo (HE-710JW/HE-709JW) 100% unbranded · Irizar i6S (#103 3-axle, #104, GX-382AE) small door logo + roof/rear script',
    partnerName: 'Autoservizi Guizzetti',
    baseCity: 'Sovere (Bergamo / Brescia)',
    contactPerson: 'Cristian (Cell: 335 747 1244 · Ufficio: 035 982277)',
    phone: '+39 335 747 1244',
    secondaryPhone: '+39 035 982277',
    email: 'info@autoserviziguizzetti.com',
    website: 'https://www.autoserviziguizzetti.com',
    status: 'confirmed',
    statusLabel: 'Rates & 8 real email photos verified (4 GT pairs)',
    repliedAt: '03 Nov 2026 · 06:37',
    ratePdf: null,
    ratePdfName: null,
    transfers: {
      mxp_milano: { label: 'Milano Centro ⇄ Malpensa MXP', net: 420 }
    },
    standby: {
      dispo_4h: { label: 'Disposizione 4h Milano', net: 550 },
      dispo_8h: { label: 'Disposizione 8h Milano', net: 800 }
    },
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      included: '+ €30 parcheggio Malpensa; eventuale Area C Milano da aggiungere; nuovi Tourismo 65p / Setra 51p / Irizar i8 / Scania in arrivo',
      cancellation: 'In attesa di policy formale da Cristian'
    },
    photos: [
      {
        src: 'assets/partner_fleet/guizzetti/tourismo_new_ext.jpeg',
        file: 'fronte + lato.jpeg',
        title: 'Mercedes-Benz Tourismo GT (HE-710JW & HE-709JW) · 100% Unbranded',
        caption: 'Pair of brand-new anthracite metallic Mercedes Tourismo coaches — 100% unbranded bodywork (missing from previous dataset).'
      },
      {
        src: 'assets/partner_fleet/guizzetti/tourismo_new_int.jpeg',
        file: 'interno.jpeg (8)',
        title: 'New Mercedes-Benz Tourismo GT · Interior',
        caption: 'Brand-new Mercedes Tourismo cabin interior with two-tone brown/charcoal touring seats and tan headrests.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/irizar_104_ext.jpg',
        file: '104 - Esterno 3.jpg',
        title: 'Fleet #104 — Irizar i6S GT 2-Axle · Exterior',
        caption: 'Black/silver Irizar i6S GT coach #104 with small door logo and discreet Guizzetti script on roof rail/rear (previously misassigned to 30 pax).'
      },
      {
        src: 'assets/partner_fleet/guizzetti/irizar_104_int.jpg',
        file: '104 - Interno 2.jpg',
        title: 'Fleet #104 — Irizar i6S GT · Interior',
        caption: 'Verified interior of Coach #104 with contoured two-tone seats and red window curtains.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/irizar_gx382ae_ext.jpeg',
        file: 'laterale dx.jpeg',
        title: 'Irizar i6S GT (GX-382AE) · Right-Side Exterior',
        caption: 'Anthracite/silver 2-axle Irizar i6S GT (GX-382AE) with small front-door emblem and roof/rear script.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/irizar_gx382ae_int.jpeg',
        file: 'interno.jpeg (4)',
        title: 'Irizar i6S GT (GX-382AE) · Interior',
        caption: 'Verified cabin interior of GX-382AE showing Irizar touring recliners.'
      },
      {
        src: 'assets/partner_fleet/guizzetti/irizar_103_3axle_ext.jpeg',
        file: '103 - laterale.jpeg',
        title: 'Fleet #103 — Irizar i6S GT 3-Axle (~55–60+ pax) · Exterior',
        caption: 'Full-size 3-axle Irizar i6S GT coach #103 (previously misassigned to 19-pax minibus slot).'
      },
      {
        src: 'assets/partner_fleet/guizzetti/irizar_103_3axle_int.jpg',
        file: 'interno 103.jpg',
        title: 'Fleet #103 — Irizar i6S GT 3-Axle · Interior',
        caption: 'Verified interior of 3-axle Coach #103 with tan headrests, Irizar logos, and dark green curtains.'
      }
    ]
  },
  {
    id: 'guizzetti_double_83',
    partnerId: 'partner_1793030996221_7t9y',
    vehicleModel: 'Double-Decker 3-Axle Coach',
    paxLabel: '83 pax',
    coachbuilder: 'High-Capacity 83-Seat Double-Decker',
    pax: 83,
    category: 'coach_50',
    categoryLabel: 'Full-Size GT Coach (50+ Pax)',
    tier: 'standard',
    tierLabel: 'Heavily Branded (83p)',
    tierSpec: 'WARNING: Giant Viking ship mural & huge Guizzetti script on sides — unsuitable for unbranded VIP weddings; interior & 83p rates missing',
    partnerName: 'Autoservizi Guizzetti',
    baseCity: 'Sovere (Bergamo / Brescia)',
    contactPerson: 'Cristian (Cell: 335 747 1244 · Ufficio: 035 982277)',
    phone: '+39 335 747 1244',
    secondaryPhone: '+39 035 982277',
    email: 'info@autoserviziguizzetti.com',
    website: 'https://www.autoserviziguizzetti.com',
    status: 'pending',
    statusLabel: 'Exterior verified · 83p quote & interior pending',
    repliedAt: '03 Nov 2026 · 06:37',
    ratePdf: null,
    ratePdfName: null,
    transfers: null,
    transferNote: 'Cristian confirmed fleet goes up to 83 seats & attached exterior #6 in Email #42, but quoted only up to 50–55p.',
    standby: null,
    standbyNote: 'Awaiting 83-pax net rates and interior photos (double-decker interior was skipped in Email #45).',
    terms: {
      vat: 'Prezzi IVA 10% esclusa',
      cancellation: 'In attesa di quotazione dedicata e policy'
    },
    photos: [
      {
        src: 'assets/partner_fleet/guizzetti/doubledecker_83_ext.jpg',
        file: 'laterale dx.JPG',
        title: 'Double-Decker 83 Pax · Exterior (Viking Livery — Branded)',
        caption: '3-axle 83-seat double-decker sent in Email #42 (#6). Features large Guizzetti lettering & Viking ship graphic. Interior photo missing.'
      }
    ]
  },
  {
    id: 'italeurobus_coach_66',
    partnerId: 'partner_1793031479651_15_fgcv',
    vehicleModel: 'Van Hool Astromega Platinum (Double-Decker)',
    paxLabel: '66 pax',
    coachbuilder: 'Luxury 66-Seat Lounge · Wide Leather Recliners & Calf Rests',
    pax: 66,
    category: 'coach_50',
    categoryLabel: 'Full-Size GT Coach (50+ Pax)',
    tier: 'luxury',
    tierLabel: 'Platinum Lounge (Branded Ext)',
    tierSpec: 'Replied 29 Oct (20–80p Euro 6 + Sprinter 8+1) · Wide cream/red leather armchairs w/ calf rests · Exterior has Italeurobus & Brembo graphics',
    partnerName: 'Italeurobus',
    baseCity: 'Carobbio degli Angeli (BG) / Brescia',
    contactPerson: 'Giacomo Chiari',
    phone: '+39 349 842 9000',
    email: 'info@italeurobus.it',
    website: 'https://italeurobus.it',
    status: 'pending',
    statusLabel: 'Replied 29 Oct · Custom quote per itinerary',
    repliedAt: '29 Oct 2026 · 14:43',
    ratePdf: null,
    ratePdfName: null,
    transfers: null,
    transferNote: 'Giacomo replied 29 Oct offering Euro 6 fleet (cars, Sprinter 8+1, 20–80p) & requested exact itineraries to quote net B2B rates.',
    standby: null,
    standbyNote: 'Cancellation policy: 10d before 30% · 5d before 50% · <5d 100%. Note: italeurobus.it uses stock photos; only 66p real photos sent.',
    terms: {
      cancellation: '10 giorni prima: 30% · 5 giorni prima: 50% · < 5 giorni: 100% (da firma email 29 Ott)'
    },
    photos: [
      {
        id: 'italeurobus_66_ext',
        src: 'assets/partner_fleet/italeurobus/66_posti_esterni.jpg',
        file: '66 posti esterni1.jpg',
        title: 'Van Hool Astromega 66 Pax Platinum · Exterior (Branded)',
        caption: 'Sent by Giacomo Chiari on 29 Oct 2026. White/red/blue/orange Van Hool double-decker with Italeurobus & Brembo graphics.'
      },
      {
        id: 'italeurobus_66_int',
        src: 'assets/partner_fleet/italeurobus/66_posti_interni.jpg',
        file: '66 posti interni.jpg',
        title: 'Van Hool Astromega 66 Pax Platinum · Leather Lounge w/ Calf Rests',
        caption: 'Wide cream/red leather reclining armchairs with extendable calf rests & center headrest monitors (sent 29 Oct 2026).'
      }
    ]
  },
  {
    id: 'comolimolux_vclass',
    partnerId: 'partner_1792765279410_2zml',
    vehicleModel: 'Mercedes-Benz V-Class',
    paxLabel: '7 pax',
    coachbuilder: 'Mercedes-Benz V-Class · 7 Pax Luxury Minivan',
    pax: 7,
    category: 'minivan_7_8',
    categoryLabel: 'VIP Minivan (7 Pax)',
    tier: 'luxury',
    tierLabel: 'Luxury VIP',
    tierSpec: 'Total Black Mercedes V-Class · Chauffeur service for Lake Como transfers & standby',
    partnerName: 'Como Limo Lux',
    baseCity: 'Como',
    contactPerson: 'Stefano Carnevale',
    phone: '+39 346 703 9569',
    email: 'info@comolimolux.com',
    website: 'https://comolimolux.com',
    status: 'pending',
    statusLabel: 'Replied · Awaiting rates',
    repliedAt: '27 Oct 2026 · 16:17',
    ratePdf: null,
    ratePdfName: null,
    transfers: null,
    transferNote: 'Operates 1x Mercedes V-Class (7 pax). Rate request sent for airport transfers and Lake Como routes.',
    standby: null,
    standbyNote: 'Awaiting 4h & 8h standby rates from Stefano Carnevale.',
    terms: null,
    photos: []
  }
];

// Persistent Custom & Newly Added Fleet Storage (Keeps table & calculator in sync)
const STORAGE_KEY_CUSTOM_VEHICLES = 'dorogo_custom_fleet_vehicles';

export function loadCustomVehicles() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CUSTOM_VEHICLES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

export function saveCustomVehicle(veh) {
  if (typeof localStorage === 'undefined') return;
  try {
    const existing = loadCustomVehicles();
    const idx = existing.findIndex((v) => v.id === veh.id);
    if (idx >= 0) {
      existing[idx] = veh;
    } else {
      existing.unshift(veh);
    }
    localStorage.setItem(STORAGE_KEY_CUSTOM_VEHICLES, JSON.stringify(existing));
    syncFleetLedgerRows();
  } catch (_) {}
}

export function deleteCustomVehicle(vehId) {
  const idx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === vehId);
  if (idx >= 0) {
    FLEET_LEDGER_ROWS.splice(idx, 1);
  }
  if (calcState.vehicleId === vehId) {
    calcState.vehicleId = FLEET_LEDGER_ROWS[0]?.id || null;
  }
  if (typeof localStorage === 'undefined') return;
  try {
    const existing = loadCustomVehicles();
    const filtered = existing.filter((v) => v.id !== vehId);
    localStorage.setItem(STORAGE_KEY_CUSTOM_VEHICLES, JSON.stringify(filtered));
  } catch (_) {}
}

export function syncFleetLedgerRows() {
  const custom = loadCustomVehicles();
  custom.forEach((cv) => {
    const existingIdx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === cv.id);
    if (existingIdx >= 0) {
      FLEET_LEDGER_ROWS[existingIdx] = cv;
    } else {
      FLEET_LEDGER_ROWS.unshift(cv);
    }
  });
}

export function addVehicleToFleet(veh) {
  if (!veh.id) {
    veh.id = 'veh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  }
  if (!veh.pax) veh.pax = 8;
  if (!veh.paxLabel) veh.paxLabel = `${veh.pax} pax`;
  if (!veh.category) veh.category = inferCategoryFromPax(veh.pax);
  if (!veh.categoryLabel) veh.categoryLabel = inferCategoryLabel(veh.category, veh.pax);
  if (!veh.tier) veh.tier = 'luxury';
  if (!veh.tierLabel) veh.tierLabel = veh.tier === 'standard' ? 'Standard Shuttle' : 'Luxury VIP';
  if (!veh.status) veh.status = 'confirmed';
  if (!veh.statusLabel) veh.statusLabel = veh.status === 'confirmed' ? 'Rates Verified in Table' : 'Pending Rate Sheet';
  if (!veh.photos) veh.photos = [];
  veh.isCustom = true;

  saveCustomVehicle(veh);
  const existingIdx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === veh.id);
  if (existingIdx >= 0) {
    FLEET_LEDGER_ROWS[existingIdx] = veh;
  } else {
    FLEET_LEDGER_ROWS.unshift(veh);
  }
  return veh;
}

// Ensure custom vehicles are synced into FLEET_LEDGER_ROWS
syncFleetLedgerRows();

// Persistent Overrides, Media Edits & Backup Archive (Supabase + Local API + localStorage)
const STORAGE_KEY_FLEET_OVERRIDES = 'dorogo_fleet_ledger_overrides_v1';
const STORAGE_KEY_FLEET_ARCHIVED = 'dorogo_fleet_ledger_archived_v1';

export const ARCHIVED_FLEET_ROWS = [];
const INITIAL_FLEET_SEED_MAP = new Map(
  FLEET_LEDGER_ROWS.map((r) => [r.id, JSON.parse(JSON.stringify(r))])
);

function getSb() {
  return (typeof globalThis !== 'undefined' && globalThis.__DOROGO_SB__) || null;
}

function getActorEmail() {
  return (typeof globalThis !== 'undefined' && globalThis.__DOROGO_USER_EMAIL__) || 'app';
}

function loadJsonMap(key) {
  if (typeof localStorage === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function saveJsonMap(key, map) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(map || {}));
  } catch (_) {}
}

export function applyLocalOverridesAndArchives() {
  const overrides = loadJsonMap(STORAGE_KEY_FLEET_OVERRIDES);
  const archivedMap = loadJsonMap(STORAGE_KEY_FLEET_ARCHIVED);

  // Merge overrides into active FLEET_LEDGER_ROWS (and strip legacy broken private-bucket URLs)
  const SEED_PAX_UPGRADES = {
    avantgarde_sprinter_7_red: '6 pax + 1 front',
    avantgarde_sprinter_8_bw: '7 pax + 1 front',
    avantgarde_sprinter_8_top_vip: '7 pax + 1 front'
  };
  const SEED_TRANSFER_UPGRADES = {
    avantgarde_sprinter_7_red: { mxp_st_moritz: { label: 'Malpensa (MXP) → St. Moritz', net: 1100 } },
    avantgarde_sprinter_8_bw: { mxp_st_moritz: { label: 'Malpensa (MXP) → St. Moritz', net: 1300 } },
    avantgarde_sprinter_8_top_vip: { mxp_st_moritz: { label: 'Malpensa (MXP) → St. Moritz', net: 1300 } }
  };
  Object.entries(overrides).forEach(([id, data]) => {
    if (!data || archivedMap[id]) return;
    if (SEED_PAX_UPGRADES[id] && (data.paxLabel === '7 pax' || data.paxLabel === '8 pax')) {
      data.paxLabel = SEED_PAX_UPGRADES[id];
    }
    if (SEED_TRANSFER_UPGRADES[id]) {
      data.transfers = { ...SEED_TRANSFER_UPGRADES[id], ...(data.transfers || {}) };
    }
    if (Array.isArray(data.photos)) {
      data.photos = data.photos.filter(
        (ph) => ph && ph.src && !String(ph.src).includes('/storage/v1/object/public/outreach/fleet-photos/')
      );
    }
    const idx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === id);
    if (idx >= 0) {
      FLEET_LEDGER_ROWS[idx] = { ...FLEET_LEDGER_ROWS[idx], ...data, id };
    } else {
      FLEET_LEDGER_ROWS.unshift({ ...data, id });
    }
  });

  // Move archived rows out of FLEET_LEDGER_ROWS into ARCHIVED_FLEET_ROWS
  Object.entries(archivedMap).forEach(([id, archivedInfo]) => {
    const idx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === id);
    let veh = null;
    if (idx >= 0) {
      veh = FLEET_LEDGER_ROWS.splice(idx, 1)[0];
    } else if (overrides[id]) {
      veh = { ...overrides[id], id };
    } else if (archivedInfo && typeof archivedInfo === 'object' && archivedInfo.vehicleModel) {
      veh = { ...archivedInfo, id };
    } else if (INITIAL_FLEET_SEED_MAP.has(id)) {
      veh = JSON.parse(JSON.stringify(INITIAL_FLEET_SEED_MAP.get(id)));
    }
    if (veh) {
      veh.archived = true;
      veh.archivedAt = (archivedInfo && archivedInfo.archivedAt) || veh.archivedAt || new Date().toISOString();
      if (!ARCHIVED_FLEET_ROWS.some((a) => a.id === id)) {
        ARCHIVED_FLEET_ROWS.push(veh);
      }
    }
  });

  if (calcState && calcState.vehicleId && !FLEET_LEDGER_ROWS.some((r) => r.id === calcState.vehicleId)) {
    calcState.vehicleId = FLEET_LEDGER_ROWS[0]?.id || null;
  }
}

applyLocalOverridesAndArchives();

async function persistFleetStateToLocalServer() {
  if (typeof fetch === 'undefined' || typeof window === 'undefined') return;
  try {
    const host = window.location?.hostname || '';
    if (host !== 'localhost' && host !== '127.0.0.1') return;
    await fetch('/api/fleet-ledger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overrides: loadJsonMap(STORAGE_KEY_FLEET_OVERRIDES),
        archived: loadJsonMap(STORAGE_KEY_FLEET_ARCHIVED)
      })
    });
  } catch (_) {}
}

export async function persistVehicleToDatabase(veh, isArchived = false) {
  const overrides = loadJsonMap(STORAGE_KEY_FLEET_OVERRIDES);
  const archivedMap = loadJsonMap(STORAGE_KEY_FLEET_ARCHIVED);

  overrides[veh.id] = veh;
  if (isArchived) {
    archivedMap[veh.id] = { ...veh, archived: true, archivedAt: veh.archivedAt || new Date().toISOString() };
  } else {
    delete archivedMap[veh.id];
  }
  saveJsonMap(STORAGE_KEY_FLEET_OVERRIDES, overrides);
  saveJsonMap(STORAGE_KEY_FLEET_ARCHIVED, archivedMap);

  if (veh.isCustom && !isArchived) {
    saveCustomVehicle(veh);
  }

  let savedToSupabase = false;
  const sb = getSb();
  if (sb) {
    try {
      const { error } = await sb.from('fleet_ledger_vehicles').upsert({
        id: veh.id,
        data: veh,
        is_archived: Boolean(isArchived),
        archived_at: isArchived ? (veh.archivedAt || new Date().toISOString()) : null,
        updated_at: new Date().toISOString(),
        updated_by: getActorEmail()
      }, { onConflict: 'id' });
      if (!error) savedToSupabase = true;
    } catch (_) {}
  }

  await persistFleetStateToLocalServer();
  return { ok: true, savedToSupabase };
}

let remoteHydrated = false;
async function hydrateFleetFromRemoteDb(el) {
  if (remoteHydrated) return;
  remoteHydrated = true;
  let changed = false;
  const overrides = loadJsonMap(STORAGE_KEY_FLEET_OVERRIDES);
  const archivedMap = loadJsonMap(STORAGE_KEY_FLEET_ARCHIVED);

  // 1. Try Supabase
  const sb = getSb();
  if (sb) {
    try {
      const { data, error } = await sb.from('fleet_ledger_vehicles').select('*');
      if (!error && Array.isArray(data) && data.length > 0) {
        data.forEach((rec) => {
          if (!rec || !rec.id || !rec.data) return;
          overrides[rec.id] = { ...rec.data, id: rec.id };
          if (rec.is_archived) {
            archivedMap[rec.id] = { ...rec.data, id: rec.id, archived: true, archivedAt: rec.archived_at || new Date().toISOString() };
          } else {
            delete archivedMap[rec.id];
          }
          changed = true;
        });
      }
    } catch (_) {}
  }

  // 2. Try local server /api/fleet-ledger if running on localhost
  if (typeof fetch !== 'undefined' && typeof window !== 'undefined') {
    const host = window.location?.hostname || '';
    if (host === 'localhost' || host === '127.0.0.1') {
      try {
        const res = await fetch('/api/fleet-ledger');
        if (res.ok) {
          const json = await res.json();
          if (json && json.overrides) {
            Object.entries(json.overrides).forEach(([id, data]) => {
              if (!overrides[id]) { overrides[id] = data; changed = true; }
            });
          }
          if (json && json.archived) {
            Object.entries(json.archived).forEach(([id, data]) => {
              if (!archivedMap[id]) { archivedMap[id] = data; changed = true; }
            });
          }
        }
      } catch (_) {}
    }
  }

  if (changed) {
    saveJsonMap(STORAGE_KEY_FLEET_OVERRIDES, overrides);
    saveJsonMap(STORAGE_KEY_FLEET_ARCHIVED, archivedMap);
    applyLocalOverridesAndArchives();
    if (el) render(el);
  }
}

export async function updateFleetVehicle(vehId, patch) {
  const idx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === vehId);
  if (idx < 0) return null;
  const current = FLEET_LEDGER_ROWS[idx];
  const nextPax = Number(patch.pax ?? current.pax) || 8;
  const nextTier = patch.tier ?? current.tier ?? 'luxury';
  const nextStatus = patch.status ?? current.status ?? 'confirmed';
  const nextCat = patch.category || inferCategoryFromPax(nextPax);
  const updated = {
    ...current,
    ...patch,
    id: current.id,
    pax: nextPax,
    paxLabel: patch.paxLabel ?? (patch.pax !== undefined && Number(patch.pax) !== Number(current.pax) ? `${nextPax} pax` : (current.paxLabel || `${nextPax} pax`)),
    category: nextCat,
    categoryLabel: inferCategoryLabel(nextCat, nextPax),
    tier: nextTier,
    tierLabel: nextTier === 'luxury' ? 'Luxury VIP' : 'Standard Shuttle',
    status: nextStatus,
    statusLabel: nextStatus === 'confirmed' ? 'Rates Verified in Table' : 'Pending Rate Sheet',
    updatedAt: new Date().toISOString()
  };
  FLEET_LEDGER_ROWS[idx] = updated;
  if (patch.tier === 'luxury' || patch.tier === 'standard') {
    saveTierOverride(vehId, patch.tier);
  }
  await persistVehicleToDatabase(updated, false);
  return updated;
}

export async function archiveFleetVehicle(vehId) {
  const idx = FLEET_LEDGER_ROWS.findIndex((r) => r.id === vehId);
  if (idx < 0) return null;
  const [removed] = FLEET_LEDGER_ROWS.splice(idx, 1);
  const archivedVeh = {
    ...removed,
    archived: true,
    archivedAt: new Date().toISOString()
  };
  const archIdx = ARCHIVED_FLEET_ROWS.findIndex((a) => a.id === vehId);
  if (archIdx >= 0) {
    ARCHIVED_FLEET_ROWS[archIdx] = archivedVeh;
  } else {
    ARCHIVED_FLEET_ROWS.unshift(archivedVeh);
  }
  if (calcState.vehicleId === vehId) {
    calcState.vehicleId = FLEET_LEDGER_ROWS[0]?.id || null;
  }
  await persistVehicleToDatabase(archivedVeh, true);
  return archivedVeh;
}

export async function restoreFleetVehicle(vehId) {
  const archIdx = ARCHIVED_FLEET_ROWS.findIndex((a) => a.id === vehId);
  if (archIdx < 0) return null;
  const [restored] = ARCHIVED_FLEET_ROWS.splice(archIdx, 1);
  const activeVeh = {
    ...restored,
    archived: false,
    archivedAt: null
  };
  if (!FLEET_LEDGER_ROWS.some((r) => r.id === vehId)) {
    FLEET_LEDGER_ROWS.unshift(activeVeh);
  }
  await persistVehicleToDatabase(activeVeh, false);
  return activeVeh;
}

export async function addPhotoToVehicle(vehId, photoObj) {
  const row = FLEET_LEDGER_ROWS.find((r) => r.id === vehId);
  if (!row || !photoObj || !photoObj.src) return null;
  const nextPhotos = [...(Array.isArray(row.photos) ? row.photos : []), {
    src: photoObj.src,
    file: photoObj.file || 'uploaded-photo.jpg',
    title: photoObj.title || row.vehicleModel || 'Vehicle Photo',
    caption: photoObj.caption || `${row.partnerName || ''} · Added ${new Date().toLocaleDateString()}`
  }];
  return updateFleetVehicle(vehId, { photos: nextPhotos });
}

export async function removePhotoFromVehicle(vehId, photoIdx) {
  const row = FLEET_LEDGER_ROWS.find((r) => r.id === vehId);
  if (!row || !Array.isArray(row.photos)) return null;
  const nextPhotos = row.photos.filter((_, i) => i !== photoIdx);
  return updateFleetVehicle(vehId, { photos: nextPhotos });
}

const TIER_OVERRIDES_STORAGE_KEY = 'dorogo_fleet_tier_overrides_v1';

function loadTierOverrides() {
  try {
    return JSON.parse(localStorage.getItem(TIER_OVERRIDES_STORAGE_KEY) || '{}') || {};
  } catch (_) {
    return {};
  }
}

function saveTierOverride(vehicleId, tier) {
  try {
    const map = loadTierOverrides();
    map[vehicleId] = tier;
    localStorage.setItem(TIER_OVERRIDES_STORAGE_KEY, JSON.stringify(map));
  } catch (_) {}
}

function applySavedTierOverrides() {
  const map = loadTierOverrides();
  FLEET_LEDGER_ROWS.forEach((r) => {
    if (map[r.id] === 'luxury' || map[r.id] === 'standard') {
      r.tier = map[r.id];
      r.tierLabel = map[r.id] === 'luxury' ? 'Luxury VIP' : 'Standard Shuttle';
    }
  });
}

export function calculateAdjustedPrice(netAmount, mode = 'net') {
  const n = Number(netAmount) || 0;
  if (mode === 'vat') return Math.round(n * 1.10);
  return n;
}

export function formatPriceWithUnit(amt, unit = '') {
  if (amt === null || amt === undefined || amt === 0 || amt === '0' || isNaN(Number(amt))) {
    return '?';
  }
  return `€${Number(amt).toLocaleString('en-IE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}${unit}`;
}

export function formatEur(amount) {
  return formatPriceWithUnit(amount, '');
}

function modeBadgeText(mode) {
  if (mode === 'vat') return 'Gross (+10% VAT)';
  return 'Net B2B';
}

export async function render(el) {
  applySavedTierOverrides();
  hydrateFleetFromRemoteDb(el);

  // 1. Separate active fleet vs. excluded/overpriced folder
  const activeFleetRows = FLEET_LEDGER_ROWS.filter((r) => !r.excludedFromPricing);
  const excludedFleetRows = FLEET_LEDGER_ROWS.filter((r) => Boolean(r.excludedFromPricing));

  // Tab-eligible rows
  const tabRows = (activeTab === 'excluded' ? excludedFleetRows : activeFleetRows).filter((r) => {
    if (activeTab === 'excluded') return true;
    if (activeTab === 'flagged') return Boolean(r.reviewFlag);
    if (activeTab === 'confirmed' && r.status !== 'confirmed') return false;
    if (activeTab === 'luxury' && r.tier !== 'luxury') return false;
    if (activeTab === 'standard' && r.tier !== 'standard') return false;
    if (activeTab === 'pending' && r.status !== 'pending') return false;
    return true;
  });

  // 2. Size counts for tab-eligible rows
  const sizeCounts = {
    all: tabRows.length,
    'group:12_20': tabRows.filter((r) => r.pax >= 9 && r.pax <= 22).length
  };
  SIZE_GROUPS.forEach((grp) => {
    sizeCounts[grp.key] = tabRows.filter((r) => grp.matcher(r.pax)).length;
  });

  const exactCounts = {};
  tabRows.forEach((r) => {
    exactCounts[r.pax] = (exactCounts[r.pax] || 0) + 1;
  });

  const scopeRows = activeTab === 'excluded' ? excludedFleetRows : activeFleetRows;

  // Groups that exist in the current scope
  const availableGroups = SIZE_GROUPS.filter((grp) => {
    return scopeRows.some((r) => grp.matcher(r.pax));
  });

  // Distinct seat counts sorted ascending
  const distinctPaxes = Array.from(new Set(scopeRows.map((r) => r.pax).filter(Boolean))).sort((a, b) => a - b);

  // 3. Filtered rows by sizeFilter and searchQuery
  const filteredRows = tabRows.filter((r) => {
    if (!matchesSizeFilter(r.pax, sizeFilter)) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${r.vehicleModel || ''} ${r.coachbuilder || ''} ${r.partnerName || ''} ${r.baseCity || ''} ${r.contactPerson || ''} ${r.email || ''} ${r.phone || ''} ${r.secondaryPhone || ''} ${r.tierLabel || ''} ${r.tierSpec || ''} ${r.pax || ''} ${r.paxLabel || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // 4. Counts for header telemetry stats
  const confirmedCount = activeFleetRows.filter((r) => r.status === 'confirmed').length;
  const luxCount = activeFleetRows.filter((r) => r.tier === 'luxury').length;
  const stdCount = activeFleetRows.filter((r) => r.tier === 'standard').length;
  const pendingCount = activeFleetRows.filter((r) => r.status === 'pending').length;
  const flaggedCount = activeFleetRows.filter((r) => Boolean(r.reviewFlag)).length;
  const excludedCount = excludedFleetRows.length;

  const totalPhotos = FLEET_LEDGER_ROWS.reduce((acc, r) => acc + (r.photos ? r.photos.filter((p) => !p.src.endsWith('.mp4')).length : 0), 0);
  const totalVideos = FLEET_LEDGER_ROWS.reduce((acc, r) => acc + (r.photos ? r.photos.filter((p) => p.src.endsWith('.mp4')).length : 0), 0);
  const comoPhotos = FLEET_LEDGER_ROWS.filter(r => r.partnerId === 'partner_1792765279097_26hr').reduce((acc, r) => acc + (r.photos?.length || 0), 0);
  const avantgardePhotos = FLEET_LEDGER_ROWS.filter(r => r.partnerId === 'partner_1792765279535_l9ei').reduce((acc, r) => acc + (r.photos ? r.photos.filter(p => !p.src.endsWith('.mp4')).length : 0), 0);
  const landwayPhotos = FLEET_LEDGER_ROWS.filter(r => r.partnerId === 'partner_1792761170109_96nx').reduce((acc, r) => acc + (r.photos?.length || 0), 0);
  const guizzettiPhotos = FLEET_LEDGER_ROWS.filter(r => r.partnerId === 'partner_1793030996221_7t9y').reduce((acc, r) => acc + (r.photos?.length || 0), 0);
  const perlettiPhotos = FLEET_LEDGER_ROWS.filter(r => r.partnerId === 'partner_perletti_topclass').reduce((acc, r) => acc + (r.photos?.length || 0), 0);
  const italeurobusPhotos = FLEET_LEDGER_ROWS.filter(r => r.partnerId === 'partner_1793031479651_15_fgcv').reduce((acc, r) => acc + (r.photos?.length || 0), 0);

  const activeMxpLow = calculateAdjustedPrice(380, pricingMode);
  const activeMxpHigh = calculateAdjustedPrice(500, pricingMode);
  const dispo4h = calculateAdjustedPrice(400, pricingMode);
  const dispo8h = calculateAdjustedPrice(700, pricingMode);

  // 5. Table Rows generation (Grouped by size or Flat)
  let tableBodyHtml = '';
  if (filteredRows.length === 0) {
    tableBodyHtml = `
      <tr>
        <td colspan="7" style="text-align:center;padding:36px 16px;color:var(--sail-muted);font-size:13px">
          <div style="font-weight:600;color:var(--sail-ink);margin-bottom:4px">No vehicles match current criteria</div>
          <div>Try selecting another size group or clearing the search filter.</div>
          <div style="margin-top:10px">
            <button class="sail-btn xs" id="btn-empty-reset-filter">Reset Filters</button>
          </div>
        </td>
      </tr>
    `;
  } else if (groupBySize) {
    // Group rows by size category
    const groupedMap = new Map();
    SIZE_GROUPS.forEach((grp) => {
      groupedMap.set(grp.key, { group: grp, rows: [] });
    });

    filteredRows.forEach((row) => {
      const grp = getVehicleSizeGroup(row.pax);
      if (!groupedMap.has(grp.key)) {
        groupedMap.set(grp.key, { group: grp, rows: [] });
      }
      groupedMap.get(grp.key).rows.push(row);
    });

    let globalIdx = 0;
    const sections = [];
    for (const [key, data] of groupedMap.entries()) {
      if (data.rows.length === 0) continue;
      // Sort within group by pax (or sortOrder)
      if (sortOrder === 'seats_desc') {
        data.rows.sort((a, b) => b.pax - a.pax);
      } else {
        data.rows.sort((a, b) => a.pax - b.pax);
      }

      const headerHtml = `
        <tr class="sail-group-header-row">
          <td colspan="7">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:2px 0">
              <div style="display:flex;align-items:center;gap:7px">
                <span class="sail-pill info" style="font-size:10px;padding:1px 6px"><strong>${data.group.shortLabel}</strong></span>
                <span style="font-weight:700;color:var(--sail-ink);font-size:12px">${esc(data.group.label)}</span>
                <span style="font-weight:400;color:var(--sail-muted);font-size:11px">· ${esc(data.group.desc)}</span>
              </div>
              <span style="font-weight:600;color:var(--sail-muted);font-size:11px">${data.rows.length} vehicle${data.rows.length === 1 ? '' : 's'}</span>
            </div>
          </td>
        </tr>
      `;

      const rowsHtml = data.rows.map((row) => {
        const html = renderLedgerRow(row, globalIdx);
        globalIdx++;
        return html;
      }).join('');

      sections.push(headerHtml + rowsHtml);
    }
    tableBodyHtml = sections.join('');
  } else {
    // Flat rows
    const sorted = [...filteredRows];
    if (sortOrder === 'seats_asc') {
      sorted.sort((a, b) => a.pax - b.pax);
    } else if (sortOrder === 'seats_desc') {
      sorted.sort((a, b) => b.pax - a.pax);
    }
    tableBodyHtml = sorted.map((row, idx) => renderLedgerRow(row, idx)).join('');
  }

  el.innerHTML = `
    <div class="sail-page">
      <!-- Stripe Top Header -->
      <div class="sail-header">
        <div>
          <div class="sail-breadcrumb">
            <a href="#bus_partners" style="color:inherit;text-decoration:none">Partner Network</a>
            <span style="color:#CBD5E1">/</span>
            <span>Fleet &amp; Rate Ledger</span>
          </div>
          <h1 class="sail-title">Partner Fleet &amp; Rate Ledger</h1>
          <div class="sail-subtitle">
            Reconciled vehicle specifications, calculated transfer &amp; standby tariffs, class tiering (Luxury vs. Standard), and inspection photos.
          </div>
        </div>

        <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
          <div class="sail-seg" role="tablist" aria-label="Pricing calculation mode">
            <button class="${pricingMode === 'net' ? 'on' : ''}" data-price-mode="net">Net B2B</button>
            <button class="${pricingMode === 'vat' ? 'on' : ''}" data-price-mode="vat">+10% VAT</button>
          </div>
          <button class="sail-btn primary" id="btn-open-add-vehicle" style="gap:5px;font-weight:600">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 2v12M2 8h12"/></svg>
            Add Vehicle to Table
          </button>
          <button class="sail-btn" id="btn-open-backup-archive" style="gap:5px" title="View deleted/archived providers &amp; vehicles in Backup">
            🗄 Backup${ARCHIVED_FLEET_ROWS.length > 0 ? ` (${ARCHIVED_FLEET_ROWS.length})` : ''}
          </button>
          <a class="sail-btn" href="${attr(PDF_COMO_DRIVER)}" target="_blank" rel="noopener">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 1.5H4a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V6L9 1.5Z"/><path d="M9 1.5V6h4.5"/></svg>
            Original Rate PDF
          </a>
          <a class="sail-btn" href="#bus_partners">
            All 56 Bus Operators →
          </a>
        </div>
      </div>

      <!-- Stripe 4-Column Telemetry Strip -->
      <div class="sail-stat-strip">
        <div class="sail-stat-cell">
          <div class="sail-stat-label">
            <span>Priced Vehicles</span>
            <span class="sail-pill ok" style="padding:1px 6px;font-size:10.5px"><span class="sail-pill-dot"></span>Active</span>
          </div>
          <div class="sail-stat-val">${confirmedCount} <span style="font-size:13px;font-weight:500;color:var(--sail-muted)">/ ${FLEET_LEDGER_ROWS.length} total (2 Como Driver excluded)</span></div>
          <div class="sail-stat-meta">Avantgarde · Landway · Perletti · Guizzetti · Italeurobus</div>
        </div>

        <div class="sail-stat-cell">
          <div class="sail-stat-label">
            <span>Malpensa (MXP) ⇄ Como</span>
            <span style="font-size:11px;color:var(--sail-accent);font-weight:600">${esc(modeBadgeText(pricingMode))}</span>
          </div>
          <div class="sail-stat-val">${formatEur(activeMxpLow)} <span style="font-size:14px;font-weight:500;color:var(--sail-muted)">– ${formatEur(activeMxpHigh)}</span></div>
          <div class="sail-stat-meta">Avantgarde VIP 7–8p &amp; 20p · Como Driver excluded (overpriced)</div>
        </div>

        <div class="sail-stat-cell">
          <div class="sail-stat-label">
            <span>Standby (4h / 8h Disposizione)</span>
            <span style="font-size:11px;color:var(--sail-muted)">Active Minibus &amp; VIP Fleet</span>
          </div>
          <div class="sail-stat-val">${formatEur(dispo4h)} <span style="font-size:14px;font-weight:500;color:var(--sail-muted)">/ ${formatEur(dispo8h)}</span></div>
          <div class="sail-stat-meta">Landway 19p: €400 / €700 · Avantgarde: €560 / €800–€1,200</div>
        </div>

        <div class="sail-stat-cell">
          <div class="sail-stat-label">
            <span>Verified Fleet Media</span>
            <span class="sail-pill info" style="padding:1px 6px;font-size:10.5px">Email, WA &amp; Site</span>
          </div>
          <div class="sail-stat-val">${totalPhotos + totalVideos} files <span style="font-size:14px;font-weight:500;color:var(--sail-muted)">· ${totalPhotos} photos + ${totalVideos} vid</span></div>
          <div class="sail-stat-meta">Como (${comoPhotos}) · Avantgarde (${avantgardePhotos}+${totalVideos}v) · Landway (${landwayPhotos}) · Guizzetti (${guizzettiPhotos}) · Perletti (${perlettiPhotos}) · Italeurobus (${italeurobusPhotos})</div>
        </div>
      </div>

      <!-- Stripe Ledger Card -->
      <div class="sail-card">
        <!-- View Filter Tabs + Search -->
        <div class="sail-card-head" style="padding-bottom:0;border-bottom:1px solid var(--sail-line)">
          <div class="sail-tabs" role="tablist">
            <button class="sail-tab ${activeTab === 'all' ? 'active' : ''}" data-ledger-tab="all">
              All Replied Fleet <span class="sail-tab-count">${activeFleetRows.length}</span>
            </button>
            <button class="sail-tab ${activeTab === 'confirmed' ? 'active' : ''}" data-ledger-tab="confirmed">
              Confirmed Rates &amp; Photos <span class="sail-tab-count">${confirmedCount}</span>
            </button>
            <button class="sail-tab ${activeTab === 'luxury' ? 'active' : ''}" data-ledger-tab="luxury">
              Luxury VIP <span class="sail-tab-count">${luxCount}</span>
            </button>
            <button class="sail-tab ${activeTab === 'standard' ? 'active' : ''}" data-ledger-tab="standard">
              Standard Shuttle <span class="sail-tab-count">${stdCount}</span>
            </button>
            <button class="sail-tab ${activeTab === 'pending' ? 'active' : ''}" data-ledger-tab="pending">
              Awaiting Rate Sheet <span class="sail-tab-count">${pendingCount}</span>
            </button>
            <button class="sail-tab ${activeTab === 'flagged' ? 'active' : ''}" data-ledger-tab="flagged" title="Vehicles highlighted to check images, prices, or issues">
              Flagged <span class="sail-tab-count">${flaggedCount}</span>
            </button>
            ${excludedCount > 0 ? `
              <button class="sail-tab ${activeTab === 'excluded' ? 'active' : ''}" data-ledger-tab="excluded" title="Separate folder for overpriced / excluded vehicles">
                Overpriced / Excluded <span class="sail-tab-count">${excludedCount}</span>
              </button>
            ` : ''}
          </div>

          <div class="row" style="gap:8px;padding-bottom:8px;align-items:center">
            <input type="text" id="ledger-search" placeholder="Filter by model, partner, email, city..." value="${attr(searchQuery)}" style="height:30px;padding:0 10px;border:1px solid var(--sail-line);border-radius:6px;font-size:12.5px;width:245px;background:#F8FAFC;color:var(--sail-ink)">
          </div>
        </div>

        <!-- Vehicle Size (Seats) Filter Bar with Grouping & Dynamic Counts -->
        <div class="sail-filter-bar" style="background:#F8FAFC;border-bottom:1px solid var(--sail-line);padding:8px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <!-- Left: Label, Grouped Segmented Buttons & Detailed Size Dropdown -->
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <div style="font-size:11px;font-weight:700;color:var(--sail-muted);text-transform:uppercase;letter-spacing:0.04em;display:flex;align-items:center;gap:5px">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.5 2.8C2.1 11.1 2 11.5 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/></svg>
              Seat Size:
            </div>

            <!-- Segmented Size Buttons (Grouped by capacity) -->
            <div class="sail-seg" role="tablist" aria-label="Vehicle seat size filter">
              <button class="${sizeFilter === 'all' ? 'on' : ''}" data-size-filter="all">
                All Sizes <span style="font-size:10px;opacity:0.75;font-weight:700;margin-left:2px">${sizeCounts.all}</span>
              </button>
              ${availableGroups.map((grp) => `
                <button class="${sizeFilter === grp.key ? 'on' : ''}" data-size-filter="${attr(grp.key)}" title="${attr(grp.label)} (${attr(grp.desc)})" ${sizeCounts[grp.key] === 0 ? 'style="opacity:0.45"' : ''}>
                  ${esc(grp.shortLabel)} <span style="font-size:10px;opacity:0.75;font-weight:700;margin-left:2px">${sizeCounts[grp.key] || 0}</span>
                </button>
              `).join('')}
            </div>

            <!-- Dropdown for All Minibuses (12-20) or Exact Seat Counts -->
            <select id="ledger-size-select" class="sail-select" style="height:27px;font-size:11.5px;padding:0 22px 0 8px;background-color:#FFFFFF;border-color:var(--sail-line)" aria-label="Exact seats or capacity bracket">
              <option value="all" ${sizeFilter === 'all' ? 'selected' : ''}>All Sizes (${sizeCounts.all})</option>
              <optgroup label="Grouped Capacities">
                ${availableGroups.map((grp) => `
                  <option value="${attr(grp.key)}" ${sizeFilter === grp.key ? 'selected' : ''}>
                    ${esc(grp.label)} (${esc(grp.shortLabel)}) · ${sizeCounts[grp.key] || 0} veh
                  </option>
                `).join('')}
                <option value="group:12_20" ${sizeFilter === 'group:12_20' ? 'selected' : ''}>
                  All Minibuses (12–20 seats) · ${sizeCounts['group:12_20'] || 0} veh
                </option>
              </optgroup>
              <optgroup label="Exact Seat Capacity">
                ${distinctPaxes.map((p) => `
                  <option value="exact:${p}" ${sizeFilter === `exact:${p}` ? 'selected' : ''}>
                    ${p} Seats · ${exactCounts[p] || 0} vehicle${exactCounts[p] === 1 ? '' : 's'}
                  </option>
                `).join('')}
              </optgroup>
            </select>
          </div>

          <!-- Right: Group by Size Toggle + Counter + Reset -->
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <button class="sail-btn xs ${groupBySize ? 'primary' : ''}" id="btn-toggle-group-size" style="font-size:11px;padding:2px 8px;height:26px" title="Toggle grouping rows by seat capacity categories">
              ${groupBySize ? '✓ Grouped by Size' : 'Group by Size'}
            </button>
            <span style="font-size:11.5px;color:var(--sail-muted);font-variant-numeric:tabular-nums">
              Showing <strong>${filteredRows.length}</strong> of ${scopeRows.length}
            </span>
            ${(sizeFilter !== 'all' || searchQuery.trim() !== '') ? `
              <button class="sail-btn xs" id="btn-reset-ledger-filter" style="font-size:11px;padding:2px 8px;height:24px;color:#B91C1C;border-color:#FCA5A5" title="Clear size and search filters">
                Reset Filter
              </button>
            ` : ''}
          </div>
        </div>

        <!-- Primary Stripe Data Table (Single-screen fit, zero horizontal swipe) -->
        <div class="sail-table-wrap">
          <table class="sail-table" style="table-layout:fixed;width:100%">
            <thead>
              <tr>
                <th style="width:4%">
                  <div class="sail-th-title" style="text-align:center">#</div>
                </th>
                <th style="width:14%" id="th-sort-capacity" class="sail-th-sortable" title="Click to sort by passenger capacity (${sortOrder === 'seats_asc' ? 'Current: Low to High' : sortOrder === 'seats_desc' ? 'Current: High to Low' : 'Default'})">
                  <div class="sail-th-title" style="display:flex;align-items:center;justify-content:space-between">
                    <span>Vehicle &amp; Capacity</span>
                    <span style="font-size:11px;color:var(--sail-accent)">${sortOrder === 'seats_asc' ? '↑' : sortOrder === 'seats_desc' ? '↓' : '↕'}</span>
                  </div>
                </th>
                <th style="width:10%">
                  <div class="sail-th-title">Class Tier</div>
                </th>
                <th style="width:17%">
                  <div class="sail-th-title">Partner &amp; Contact</div>
                </th>
                <th style="width:21%">
                  <div class="sail-th-title">Transfer Rates</div>
                  <div class="sail-th-sub">${esc(pricingMode === 'vat' ? 'Gross (+10% VAT)' : 'Net B2B')}</div>
                </th>
                <th style="width:19%">
                  <div class="sail-th-title">Standby / Disposizione</div>
                  <div class="sail-th-sub">Hourly &amp; Daily</div>
                </th>
                <th style="width:15%">
                  <div class="sail-th-title">Photos &amp; Rate Sheet</div>
                </th>
              </tr>
            </thead>
            <tbody>
              ${tableBodyHtml}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Bottom Section: Customizable Multi-Tier Trip Calculator -->
      <div style="margin-bottom:16px">
        ${renderPriceCalculatorCard()}
      </div>

      <!-- PDF Contract Terms -->
      <div>
        ${renderTermsAndSlaCard()}
      </div>
    </div>
  `;

  attachLedgerListeners(el);
}

export function renderLedgerRow(row, idx = 0) {
  const hasTransfers = Boolean(row.transfers);
  const hasStandby = Boolean(row.standby);
  const hasPhotos = Array.isArray(row.photos) && row.photos.length > 0;
  const rawWa = (row.phone || '').replace(/[^\d+]/g, '');
  const isPending = row.status === 'pending';

  const pricedTransfers = hasTransfers
    ? Object.values(row.transfers).filter((t) => t && t.net !== null && t.net !== undefined && Number(t.net) > 0)
    : [];

  let transferHtml = '';
  if (pricedTransfers.length > 0) {
    transferHtml = `
      <div class="sail-rate-grid">
        ${pricedTransfers.map((t) => {
          const adj = calculateAdjustedPrice(t.net, pricingMode);
          return `
            <span class="sail-rate-route" title="${attr(t.label)}">${esc(t.label)}</span>
            <span class="sail-rate-amt">${formatEur(adj)}</span>
          `;
        }).join('')}
      </div>
    `;
  } else {
    transferHtml = `
      <div style="display:flex;flex-direction:column;gap:3px">
        <span class="sail-pill missing" style="width:fit-content;font-size:10.5px">Not provided</span>
        <span style="font-size:11px;color:${isPending ? '#94A3B8' : 'var(--sail-muted)'};line-height:1.35">${esc(row.transferNote || 'No transfer rate sheet submitted yet.')}</span>
      </div>
    `;
  }

  let standbyHtml = '';
  if (hasStandby) {
    const s4 = row.standby.dispo_4h && Number(row.standby.dispo_4h.net) > 0 ? calculateAdjustedPrice(row.standby.dispo_4h.net, pricingMode) : null;
    const s8 = row.standby.dispo_8h && Number(row.standby.dispo_8h.net) > 0 ? calculateAdjustedPrice(row.standby.dispo_8h.net, pricingMode) : null;
    const s8vip = row.standby.dispo_8h_vip && Number(row.standby.dispo_8h_vip.net) > 0 ? calculateAdjustedPrice(row.standby.dispo_8h_vip.net, pricingMode) : null;
    const exH = row.standby.extra_hour && Number(row.standby.extra_hour.net) > 0 ? calculateAdjustedPrice(row.standby.extra_hour.net, pricingMode) : null;
    const exW = row.standby.extra_wait && Number(row.standby.extra_wait.net) > 0 ? calculateAdjustedPrice(row.standby.extra_wait.net, pricingMode) : null;
    const hasAnyStandby = s4 !== null || s8 !== null || s8vip !== null || exH !== null || exW !== null;
    if (hasAnyStandby) {
      standbyHtml = `
        <div class="sail-rate-grid">
          ${s4 !== null ? `<span class="sail-rate-route" title="${attr(row.standby.dispo_4h.label || '4h Standby')}">${esc(row.standby.dispo_4h.label || '4h Standby')}</span><span class="sail-rate-amt">${formatPriceWithUnit(s4)}</span>` : ''}
          ${s8 !== null ? `<span class="sail-rate-route" title="${attr(row.standby.dispo_8h.label || '8h Standby')}">${esc(row.standby.dispo_8h.label || '8h Standby')}</span><span class="sail-rate-amt">${formatPriceWithUnit(s8)}</span>` : ''}
          ${s8vip !== null ? `<span class="sail-rate-route" title="${attr(row.standby.dispo_8h_vip.label || '8h Top VIP')}">${esc(row.standby.dispo_8h_vip.label || '8h Top VIP')}</span><span class="sail-rate-amt">${formatPriceWithUnit(s8vip)}</span>` : ''}
          ${exH !== null ? `<span class="sail-rate-route" title="${attr(row.standby.extra_hour.label || 'Ore Extra')}">${esc(row.standby.extra_hour.label || 'Ore Extra')}</span><span class="sail-rate-amt">${formatPriceWithUnit(exH, '/h')}</span>` : ''}
          ${exW !== null ? `<span class="sail-rate-route" title="${attr(row.standby.extra_wait.label || 'Attesa extra')}">${esc(row.standby.extra_wait.label || 'Attesa extra')}</span><span class="sail-rate-amt">${formatPriceWithUnit(exW)}</span>` : ''}
        </div>
      `;
    } else {
      standbyHtml = `
        <div style="display:flex;flex-direction:column;gap:3px">
          <span class="sail-pill missing" style="width:fit-content;font-size:10.5px">Not provided</span>
          <span style="font-size:11px;color:${isPending ? '#94A3B8' : 'var(--sail-muted)'};line-height:1.35">${esc(row.standbyNote || 'No standby rates submitted yet.')}</span>
        </div>
      `;
    }
  } else {
    standbyHtml = `
      <div style="display:flex;flex-direction:column;gap:3px">
        <span class="sail-pill missing" style="width:fit-content;font-size:10.5px">Not provided</span>
        <span style="font-size:11px;color:${isPending ? '#94A3B8' : 'var(--sail-muted)'};line-height:1.35">${esc(row.standbyNote || 'No standby rates submitted yet.')}</span>
      </div>
    `;
  }

  let mediaHtml = '';
  if (hasPhotos || row.ratePdf) {
    mediaHtml = `
      <div style="display:flex;flex-direction:column;gap:5px">
        ${hasPhotos ? `
          <div class="sail-thumb-strip">
            ${row.photos.slice(0, 3).map((ph, idx) => {
              const isVid = ph.src && ph.src.endsWith('.mp4');
              return isVid ? `
                <div class="sail-thumb" data-open-gallery="${attr(row.id)}" data-photo-idx="${idx}" style="display:flex;align-items:center;justify-content:center;background:#0A2540;color:#FFF;font-size:8.5px;font-weight:700;cursor:pointer" title="${attr(ph.title)}">
                  ▶ Vid
                </div>
              ` : `
                <img class="sail-thumb" src="${attr(ph.src)}" alt="${attr(ph.title)}" title="${attr(ph.title)} — Click to view" data-open-gallery="${attr(row.id)}" data-photo-idx="${idx}" />
              `;
            }).join('')}
            ${row.photos.length > 3 ? `
              <div class="sail-thumb sail-thumb-more" data-open-gallery="${attr(row.id)}" data-photo-idx="3" title="View all ${row.photos.length} photos">
                +${row.photos.length - 3}
              </div>
            ` : ''}
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">
            ${(() => {
              const videoCount = row.photos.filter((p) => p.src && p.src.endsWith('.mp4')).length;
              const photoCount = row.photos.length - videoCount;
              let viewBtnText = `View ${row.photos.length} photos`;
              if (photoCount === 0 && videoCount > 0) {
                viewBtnText = videoCount === 1 ? '▶ Watch video' : `▶ Watch ${videoCount} videos`;
              } else if (photoCount > 0 && videoCount > 0) {
                viewBtnText = `View ${photoCount} photos + ${videoCount} vid`;
              }
              return `
                <button class="sail-btn xs primary" data-open-gallery="${attr(row.id)}" data-photo-idx="0" style="padding:0 6px;height:23px;font-size:11px">
                  ${esc(viewBtnText)}
                </button>
              `;
            })()}
            ${row.ratePdf ? `
              <a class="sail-btn xs" href="${attr(row.ratePdf)}" target="_blank" rel="noopener" style="padding:0 6px;height:23px;font-size:11px" title="Open original PDF rate sheet">
                PDF ↗
              </a>
            ` : ''}
            <button class="sail-btn xs" data-edit-photos="${attr(row.id)}" style="padding:0 6px;height:23px;font-size:11px" title="Add or delete vehicle photos">
              + Photos
            </button>
          </div>
        ` : `
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
            <span class="sail-pill missing" style="font-size:10px">No photos</span>
            <button class="sail-btn xs" data-edit-photos="${attr(row.id)}" style="padding:0 6px;height:22px;font-size:10.5px" title="Add vehicle photos">
              + Add Photos
            </button>
          </div>
        `}
      </div>
    `;
  } else {
    mediaHtml = `
      <div style="display:flex;flex-direction:column;gap:4px">
        <span class="sail-pill missing" style="width:fit-content;font-size:10px">No photos provided</span>
        <span style="font-size:11px;color:${isPending ? '#94A3B8' : 'var(--sail-muted)'}">Rate sheet PDF not provided</span>
        <button class="sail-btn xs" data-edit-photos="${attr(row.id)}" style="width:fit-content;padding:0 6px;height:22px;font-size:10.5px;margin-top:2px" title="Add vehicle photos">
          + Add Photos
        </button>
      </div>
    `;
  }

  const isExcluded = Boolean(row.excludedFromPricing);
  const isActiveInCalc = !isExcluded && calcState.vehicleId === row.id;

  const FLAG_META = {
    check_images: { label: '📷 Check Images', bg: '#FEF9C3', border: '#D97706', pillBg: '#FEF3C7', pillColor: '#92400E' },
    check_prices: { label: '💶 Check Prices', bg: '#EFF6FF', border: '#2563EB', pillBg: '#DBEAFE', pillColor: '#1E40AF' },
    issue: { label: '⚠ Issue / Don\'t Like', bg: '#FEF2F2', border: '#DC2626', pillBg: '#FEE2E2', pillColor: '#991B1B' },
    follow_up: { label: '🔖 Check Later', bg: '#F5F3FF', border: '#7C3AED', pillBg: '#EDE9FE', pillColor: '#5B21B6' }
  };
  const flagInfo = row.reviewFlag ? FLAG_META[row.reviewFlag] : null;
  const rowStyle = flagInfo
    ? `background:${flagInfo.bg};box-shadow:inset 4px 0 0 ${flagInfo.border};`
    : '';

  return `
    <tr class="${isActiveInCalc ? 'sail-table-row-active' : ''} ${(isPending || isExcluded) ? 'sail-row-pending' : ''}" style="${rowStyle}">
      <td style="text-align:center;font-weight:600;color:${(isPending || isExcluded) ? '#94A3B8' : 'var(--sail-muted)'};font-size:12px;vertical-align:top;padding-top:12px;font-variant-numeric:tabular-nums">
        <div style="display:flex;flex-direction:column;align-items:center;gap:4px">
          <span>${idx + 1}</span>
          <select data-review-flag="${attr(row.id)}" title="Highlight this vehicle to check later" style="width:42px;height:20px;font-size:10px;padding:0 2px;border-radius:4px;border:1px solid ${flagInfo ? flagInfo.border : '#CBD5E1'};background:${flagInfo ? flagInfo.pillBg : '#FFFFFF'};color:${flagInfo ? flagInfo.pillColor : '#64748B'};cursor:pointer">
            <option value="" ${!row.reviewFlag ? 'selected' : ''}>—</option>
            <option value="check_images" ${row.reviewFlag === 'check_images' ? 'selected' : ''}>📷 Check Images</option>
            <option value="check_prices" ${row.reviewFlag === 'check_prices' ? 'selected' : ''}>💶 Check Prices</option>
            <option value="issue" ${row.reviewFlag === 'issue' ? 'selected' : ''}>⚠ Issue / Don't Like</option>
            <option value="follow_up" ${row.reviewFlag === 'follow_up' ? 'selected' : ''}>🔖 Check Later</option>
          </select>
        </div>
      </td>
      <td>
        <div style="font-weight:600;color:${(isPending || isExcluded) ? '#64748B' : 'var(--sail-ink)'};font-size:12.5px;line-height:1.25">${esc(row.vehicleModel)}</div>
        ${flagInfo ? `<div style="margin-top:3px"><span class="sail-pill" style="font-size:10px;padding:1px 6px;background:${flagInfo.pillBg};color:${flagInfo.pillColor};border:1px solid ${flagInfo.border}40">${esc(flagInfo.label)}</span></div>` : ''}
        <div style="margin-top:3px;display:flex;align-items:center;gap:4px;flex-wrap:wrap">
          <span class="sail-pill info" data-filter-exact-pax="${row.pax}" style="font-size:10.5px;padding:2px 6px;font-variant-numeric:tabular-nums;cursor:pointer;white-space:normal;max-width:100%;line-height:1.25;text-align:left" title="Click to filter by ${row.pax} seats"><strong>${esc(row.paxLabel || `${row.pax} pax`)}</strong></span>
          ${isExcluded ? `<span class="sail-pill missing" style="font-size:10px;padding:1px 5px" title="${attr(row.excludedReason || 'Excluded from price calculations (overpriced)')}">Excluded · Overpriced</span>` : ''}
          ${isActiveInCalc ? `<span class="sail-pill ok" style="font-size:10px;padding:1px 5px">Active in Calc</span>` : ''}
          <details style="font-size:11px;color:var(--sail-muted)">
            <summary style="cursor:pointer;user-select:none;font-weight:500;color:var(--sail-body)">Specs</summary>
            <div style="margin-top:4px;line-height:1.3;color:var(--sail-muted);font-size:10.5px">
              <div><strong>${esc(row.coachbuilder)}</strong></div>
              <div style="margin-top:2px">${esc(row.tierSpec)}</div>
            </div>
          </details>
        </div>
        <div style="margin-top:5px;display:flex;align-items:center;gap:4px;flex-wrap:wrap">
          ${isExcluded ? `
            <button class="sail-btn xs" disabled style="padding:0 7px;height:22px;font-size:11px;font-weight:600;white-space:nowrap;color:#94A3B8;border-color:#E2E8F0;background:#F8FAFC;cursor:not-allowed" title="${attr(row.excludedReason || 'Excluded from price calculations (overpriced)')}">
              🚫 Excluded from Calc
            </button>
          ` : `
            <button class="sail-btn xs ${isActiveInCalc ? 'primary' : ''}" data-quote-veh="${attr(row.id)}" style="padding:0 7px;height:22px;font-size:11px;font-weight:600;white-space:nowrap;${isPending ? 'color:#94A3B8;border-color:#E2E8F0;background:#F8FAFC' : ''}" title="${isPending ? 'Rates pending partner submission' : 'Calculate trip quote for this exact vehicle'}">
              ${isPending ? '⏳ Rates Pending' : (isActiveInCalc ? '✓ In Calculator' : '⚡ Quote')}
            </button>
          `}
          <button class="sail-btn xs" data-edit-veh="${attr(row.id)}" style="padding:0 6px;height:22px;font-size:10.5px" title="Edit vehicle, partner, rates &amp; photos">
            ✎ Edit
          </button>
          <button class="sail-btn xs" data-archive-veh="${attr(row.id)}" style="padding:0 6px;height:22px;font-size:10.5px;color:#B91C1C;border-color:#FCA5A5" title="Remove provider/vehicle from main table (moves to Backup)">
            🗑
          </button>
        </div>
      </td>

      <td>
        <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">
          <select class="sail-tier-select ${row.tier === 'luxury' ? 'lux' : 'std'}" data-tier-select="${attr(row.id)}" title="Switch between Luxury VIP and Standard Shuttle">
            <option value="luxury" ${row.tier === 'luxury' ? 'selected' : ''}>Luxury VIP</option>
            <option value="standard" ${row.tier === 'standard' ? 'selected' : ''}>Standard Shuttle</option>
          </select>
          <span class="sail-pill ${row.statusBadge ? 'info' : (row.status === 'confirmed' ? 'ok' : 'info')}" style="font-size:10px;padding:1px 5px;white-space:normal;max-width:100%;line-height:1.25" title="${attr(row.statusLabel || '')}">
            ${esc(row.statusBadge || (row.status === 'confirmed' ? 'Verified' : 'Pending'))}
          </span>
        </div>
      </td>

      <td>
        <div style="font-weight:600;color:var(--sail-ink);font-size:12.5px;line-height:1.25">
          ${row.website ? `<a href="${attr(row.website)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;border-bottom:1px dotted #94A3B8" title="Open partner fleet website">${esc(row.partnerName)} ↗</a>` : esc(row.partnerName)}
        </div>
        ${row.secondaryWebsite ? `
          <div style="font-size:10.5px;color:var(--sail-muted);margin-top:2px">
            Limo: <a href="${attr(row.secondaryWebsite)}" target="_blank" rel="noopener" style="color:var(--sail-muted);text-decoration:underline" title="Milano Cab website">milanocab.it ↗</a>
          </div>
        ` : ''}
        <div style="font-size:11px;color:var(--sail-body);margin-top:2px">${esc(row.baseCity)} · ${esc(row.contactPerson)}</div>
        ${row.email ? `
          <div style="margin-top:3px;font-size:11px;line-height:1.3">
            <a href="mailto:${attr(row.email)}" style="color:var(--sail-ink);font-weight:500;text-decoration:none;border-bottom:1px dotted #CBD5E1;overflow-wrap:anywhere;word-break:break-word;display:inline-block;max-width:100%" title="Email ${attr(row.email)}">${esc(row.email)}</a>
          </div>
        ` : ''}
        ${(rawWa || row.secondaryPhone) ? `
          <div class="row" style="gap:4px;margin-top:3px;font-size:11px;flex-wrap:wrap">
            ${rawWa ? `<a href="https://wa.me/${rawWa.replace(/^\+/, '')}" target="_blank" rel="noopener" style="color:var(--sail-accent);font-weight:600">WhatsApp</a>` : ''}
            ${(rawWa && row.secondaryPhone) ? `<span style="color:#CBD5E1">·</span>` : ''}
            ${row.secondaryPhone ? `
              <a href="tel:${attr(row.secondaryPhone)}" style="color:var(--sail-muted)" title="Ufficio: ${attr(row.secondaryPhone)}">Ufficio</a>
            ` : ''}
          </div>
        ` : ''}
      </td>

      <td>${transferHtml}</td>
      <td>${standbyHtml}</td>
      <td>${mediaHtml}</td>
    </tr>
  `;
}

export function getMatchingVehicles(state, rows = FLEET_LEDGER_ROWS) {
  const allRows = Array.isArray(rows) && rows.length > 0 ? rows : FLEET_LEDGER_ROWS;
  return allRows.filter((v) => {
    if (v.excludedFromPricing) return false;

    // If a specific vehicle is explicitly chosen by the user, ALWAYS keep it matched
    if (state.vehicleId && v.id === state.vehicleId) return true;

    // Filter by transport category if not 'all'
    const cat = v.category || inferCategoryFromPax(v.pax);
    if (state.transportCategory !== 'all' && cat !== state.transportCategory) return false;

    // Filter by class tier if not 'all'
    if (state.tierFilter !== 'all' && v.tier !== state.tierFilter) return false;

    // Match service availability
    if (state.serviceType === 'transfer') {
      return Boolean(v.transfers && v.transfers[state.routeKey] && Number(v.transfers[state.routeKey].net) > 0);
    } else {
      if (state.routeKey === 'hourly') {
        return Boolean(v.standby?.hourly || v.standby?.extra_hour || v.standby?.dispo_8h);
      }
      return Boolean(v.standby && v.standby[state.routeKey] && Number(v.standby[state.routeKey].net) > 0);
    }
  });
}

export function calculateTripQuote(state, rows = FLEET_LEDGER_ROWS) {
  const allRows = Array.isArray(rows) && rows.length > 0 ? rows : FLEET_LEDGER_ROWS;
  const matching = getMatchingVehicles(state, allRows);
  let veh = allRows.find((r) => r.id === state.vehicleId && !r.excludedFromPricing);
  if (!veh && matching.length > 0) {
    veh = matching[0];
    state.vehicleId = veh.id;
  }

  if (!veh) {
    return {
      veh: null,
      matching,
      baseNet: 0,
      serviceLabel: 'No matching vehicles for current filters',
      unitNet: 0,
      extraHoursCost: 0,
      extraWaitCost: 0,
      ztlCost: 0,
      nightSurcharge: 0,
      totalNetB2B: 0,
      vatAmount: 0,
      totalPartnerCost: 0,
      clientQuote: 0,
      netMargin: 0,
      perGuestQuote: '0.00',
      perGuestCost: '0.00',
      guests: state.passengerCount || 1,
      isComoDriver: false
    };
  }

  let unitNet = 0;
  let serviceLabel = '';
  if (state.serviceType === 'transfer') {
    const t = veh.transfers?.[state.routeKey];
    const allRoutes = getAllTransferRoutes(allRows);
    const routeObj = allRoutes.find((r) => r.key === state.routeKey);
    const routeName = routeObj ? routeObj.label : state.routeKey;

    if (t && Number(t.net) > 0) {
      unitNet = t.net;
      serviceLabel = `${routeName} (${state.tripDirection === 'round_trip' ? 'Round Trip 2×' : 'One-Way 1×'})`;
    } else {
      const hourlyFallback = veh.standby?.hourly?.net || (typeof veh.standby?.extra_hour === 'number' ? veh.standby.extra_hour : 140);
      unitNet = 0;
      serviceLabel = `${routeName} (Quote on Request · Tariff: €${hourlyFallback}/h)`;
    }
  } else {
    // Standby mode
    if (state.routeKey === 'hourly') {
      const hourlyNet = veh.standby?.hourly?.net || (typeof veh.standby?.extra_hour === 'number' ? veh.standby.extra_hour : (veh.standby?.dispo_8h ? Math.round(veh.standby.dispo_8h.net / 8) : 140));
      const hours = Math.max(1, Number(state.standbyHours) || 8);
      unitNet = hourlyNet * hours;
      serviceLabel = `Disposizione Oraria (${hours}h @ €${hourlyNet}/h)`;
    } else {
      const s = veh.standby?.[state.routeKey] || (state.routeKey === 'dispo_8h_vip' ? veh.standby?.dispo_8h : null);
      unitNet = s ? s.net : 0;
      const standbyObj = ROUTE_CATALOG.standby.find((r) => r.key === state.routeKey);
      serviceLabel = standbyObj ? standbyObj.label : (s ? s.label : state.routeKey);
    }
  }

  const baseNet = (state.serviceType === 'transfer' && state.tripDirection === 'round_trip') ? unitNet * 2 : unitNet;

  const isComoDriver = veh.partnerId === 'partner_1792765279097_26hr';
  const extraHourRate = (veh.standby?.extra_hour && typeof veh.standby.extra_hour.net === 'number')
    ? veh.standby.extra_hour.net
    : (typeof veh.standby?.extra_hour === 'number' ? veh.standby.extra_hour : 100);
  const extraHoursCost = (Number(state.extraHours) || 0) * extraHourRate;

  const extraWaitRate = (veh.standby?.extra_wait && typeof veh.standby.extra_wait.net === 'number')
    ? veh.standby.extra_wait.net
    : (typeof veh.standby?.extra_wait === 'number' ? veh.standby.extra_wait : 80);
  const extraWaitCost = (Number(state.extraWaitHours) || 0) * extraWaitRate;

  const ztlCost = (state.includeZtl && (veh.id === 'avantgarde_coach_30' || state.routeKey === 'mxp_milano')) ? 97.50 : 0;

  const subtotalBeforeNight = baseNet + extraHoursCost + extraWaitCost + ztlCost;
  const nightSurcharge = state.nightWindow ? Math.round(subtotalBeforeNight * 0.20) : 0;
  const totalNetB2B = subtotalBeforeNight + nightSurcharge;
  const vatAmount = state.includeVat ? Math.round(totalNetB2B * 0.10) : 0;
  const totalPartnerCost = totalNetB2B + vatAmount;

  const guests = Math.max(1, Number(state.passengerCount) || veh.pax || 1);
  const clientQuote = Math.round(totalPartnerCost * (1 + (Number(state.clientMarkupPct) || 0) / 100));
  const netMargin = clientQuote - totalPartnerCost;
  const perGuestQuote = (clientQuote / guests).toFixed(2);
  const perGuestCost = (totalPartnerCost / guests).toFixed(2);

  return {
    veh,
    matching,
    unitNet,
    baseNet,
    serviceLabel,
    extraHoursCost,
    extraWaitCost,
    ztlCost,
    nightSurcharge,
    totalNetB2B,
    vatAmount,
    totalPartnerCost,
    clientQuote,
    netMargin,
    perGuestQuote,
    perGuestCost,
    guests,
    isComoDriver
  };
}

function generateProposalText(quote, state) {
  if (!quote.veh) return '';
  const v = quote.veh;
  const lines = [
    `DOROGO Private Transportation — Trip Quotation`,
    `──────────────────────────────────────────────`,
    `Service Type: ${state.serviceType === 'transfer' ? 'Airport & City Transfer' : 'Hourly Disposal (Standby)'}`,
    `Route / Tariff: ${quote.serviceLabel}`,
    `Vehicle: ${v.vehicleModel} (${v.pax} Seats · ${v.tierLabel})`,
    `Category: ${v.categoryLabel || 'Executive Transport'}`,
    `Specs: ${v.tierSpec || 'Total Black VIP'}`,
    `Fleet Partner: ${v.partnerName}`,
    `Party Size: ${state.passengerCount} Guests`,
    state.serviceType === 'transfer' ? `Direction: ${state.tripDirection === 'round_trip' ? 'Round Trip (2× transfers included)' : 'One-Way Transfer'}` : null,
    (state.serviceType === 'standby' && state.routeKey === 'hourly') ? `Standby Duration: ${state.standbyHours || 8} Hours` : null,
    state.extraHours > 0 ? `Additional Standby: +${state.extraHours} hour(s) (€100/h)` : null,
    state.extraWaitHours > 0 ? `Extra Airport Waiting: +${state.extraWaitHours} hour(s) (€80/h)` : null,
    state.includeZtl ? `Milan Area C ZTL Permit: Included (€97.50)` : null,
    state.nightWindow ? `Night Window Surcharge (22:00–06:00): +20% included` : null,
    `Standard Inclusions: Chauffeur, fuel, highway tolls, parking, 60m airport meet & greet`,
    `──────────────────────────────────────────────`,
    `Total Client Price: €${quote.clientQuote.toLocaleString('en-IE')} (approx. €${quote.perGuestQuote}/guest)`,
    state.includeVat ? `* Price includes 10% Italian passenger transport VAT` : `* Net B2B rate excluding 10% VAT`,
    `Terms: Advance payment upon invoice · Strict luxury discretion`,
    `──────────────────────────────────────────────`,
    `DOROGO Luxury Private Transportation · Lake Como & Milan · dorogo.eu`
  ].filter(Boolean);
  return lines.join('\n');
}

function renderPriceCalculatorCard() {
  const allRows = FLEET_LEDGER_ROWS;
  const categories = getTransportCategories(allRows);
  const transferRoutes = getAllTransferRoutes(allRows);
  const quote = calculateTripQuote(calcState, allRows);
  const v = quote.veh;
  const matching = quote.matching;
  const proposalRaw = generateProposalText(quote, calcState);

  return `
    <div class="sail-card" id="trip-calculator">
      <!-- Card Head with Service Mode Tabs -->
      <div class="sail-card-head">
        <div>
          <div class="row" style="gap:8px;align-items:center">
            <span class="sail-card-title">Customizable B2B Trip &amp; Client Quote Calculator</span>
            <span class="sail-pill ok" style="padding:1px 7px;font-size:11px"><span class="sail-pill-dot"></span>Real Partner Rates</span>
          </div>
          <div style="font-size:12px;color:var(--sail-muted);margin-top:2px">
            Select route/location, group vehicles by transport category (${categories.find(c => c.key === 'all')?.paxRange || '7–30 pax'}) &amp; class tier, and customize guest count, round trips, night surcharge, and DOROGO margin.
          </div>
        </div>

        <div class="sail-seg" role="tablist" aria-label="Service Type Switcher">
          <button class="${calcState.serviceType === 'transfer' ? 'on' : ''}" data-calc-type="transfer">✈️ Airport &amp; City Transfers</button>
          <button class="${calcState.serviceType === 'standby' ? 'on' : ''}" data-calc-type="standby">⏱️ Hourly Standby (Disposizione)</button>
        </div>
      </div>

      <!-- Main 2-Column Responsive Calculator Body -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(360px, 1fr));gap:20px;padding:20px;background:#FFF">
        
        <!-- Left Column: Inputs, Category Grouping & Matched Vehicles -->
        <div style="display:flex;flex-direction:column;gap:16px">
          
          <!-- Direct Vehicle Selector: Choose any specific vehicle directly at any time -->
          <div style="background:#F8FAFC;border:1px solid var(--sail-line);border-radius:8px;padding:10px 12px">
            <div class="row between" style="align-items:center;margin-bottom:6px;gap:8px;flex-wrap:wrap">
              <label class="sail-calc-label" style="margin-bottom:0;display:flex;align-items:center;gap:6px">
                <span>🎯 Choose Specific Vehicle</span>
                <span class="sail-pill ok" style="padding:1px 6px;font-size:10.5px">Direct Selection</span>
              </label>
              <span style="font-size:11px;color:var(--sail-muted)">Pick any vehicle or auto-match from table</span>
            </div>

            <div style="display:flex;gap:8px;align-items:center">
              <select id="calc-specific-veh" class="sail-calc-input" style="font-weight:600;color:var(--sail-ink);flex:1">
                <option value="auto" ${!calcState.vehicleId ? 'selected' : ''}>⚡ Auto-match by filters below</option>
                <optgroup label="✨ Luxury VIP Vehicles">
                  ${allRows.filter((r) => !r.excludedFromPricing && r.tier === 'luxury').map((r) => `
                    <option value="${attr(r.id)}" ${calcState.vehicleId === r.id ? 'selected' : ''}>
                      ${esc(r.vehicleModel)} (${esc(r.paxLabel || `${r.pax} pax`)}) — ${esc(r.partnerName)} (${esc(r.baseCity)})
                    </option>
                  `).join('')}
                </optgroup>
                <optgroup label="🚌 Standard Fleet">
                  ${allRows.filter((r) => !r.excludedFromPricing && r.tier !== 'luxury').map((r) => `
                    <option value="${attr(r.id)}" ${calcState.vehicleId === r.id ? 'selected' : ''}>
                      ${esc(r.vehicleModel)} (${esc(r.paxLabel || `${r.pax} pax`)}) — ${esc(r.partnerName)} (${esc(r.baseCity)})
                    </option>
                  `).join('')}
                </optgroup>
              </select>
              ${calcState.vehicleId ? `
                <button class="sail-preset-btn" id="calc-clear-veh" title="Return to filter auto-match" style="height:34px;padding:0 10px;white-space:nowrap">
                  Auto-match
                </button>
              ` : ''}
            </div>
          </div>

          <!-- Row 1: Location/Route & Transport Category -->
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <div>
              <label class="sail-calc-label">1. Choose Location / Route</label>
              <select id="calc-route" class="sail-calc-input">
                ${calcState.serviceType === 'transfer' ? `
                  <optgroup label="Lake Como ⇄ Airports">
                    ${transferRoutes.filter((r) => r.region === 'Lake Como ⇄ Airports').map((r) => `
                      <option value="${attr(r.key)}" ${calcState.routeKey === r.key ? 'selected' : ''}>${esc(r.label)}</option>
                    `).join('')}
                  </optgroup>
                  <optgroup label="Milan ⇄ Airports">
                    ${transferRoutes.filter((r) => r.region === 'Milan ⇄ Airports').map((r) => `
                      <option value="${attr(r.key)}" ${calcState.routeKey === r.key ? 'selected' : ''}>${esc(r.label)}</option>
                    `).join('')}
                  </optgroup>
                  <optgroup label="Lake Como Excursions & City">
                    ${transferRoutes.filter((r) => r.region === 'Lake Como Excursions & City').map((r) => `
                      <option value="${attr(r.key)}" ${calcState.routeKey === r.key ? 'selected' : ''}>${esc(r.label)}</option>
                    `).join('')}
                  </optgroup>
                  ${transferRoutes.some((r) => r.region === 'Partner Specific Routes') ? `
                    <optgroup label="Partner Specific Routes">
                      ${transferRoutes.filter((r) => r.region === 'Partner Specific Routes').map((r) => `
                        <option value="${attr(r.key)}" ${calcState.routeKey === r.key ? 'selected' : ''}>${esc(r.label)}</option>
                      `).join('')}
                    </optgroup>
                  ` : ''}
                ` : `
                  <option value="dispo_4h" ${calcState.routeKey === 'dispo_4h' ? 'selected' : ''}>Disposizione 4h (Half Day · 75–100 km)</option>
                  <option value="dispo_8h" ${calcState.routeKey === 'dispo_8h' ? 'selected' : ''}>Disposizione 8h (Full Day · 150–200 km)</option>
                  <option value="dispo_8h_vip" ${calcState.routeKey === 'dispo_8h_vip' ? 'selected' : ''}>Disposizione 8h Top VIP (Full Day VIP · 150 km)</option>
                  <option value="hourly" ${calcState.routeKey === 'hourly' ? 'selected' : ''}>Tariffa Oraria (Custom Hours · verified €/h)</option>
                `}
              </select>
              ${(calcState.serviceType === 'standby' && calcState.routeKey === 'hourly') ? `
                <div style="margin-top:6px">
                  <div class="row between" style="margin-bottom:2px">
                    <label class="sail-calc-label" style="margin-bottom:0">Standby Duration (Hours)</label>
                    <span style="font-size:11px;color:var(--sail-accent);font-weight:600">@ €${v?.standby?.hourly?.net || (typeof v?.standby?.extra_hour === 'number' ? v.standby.extra_hour : 140)}/h</span>
                  </div>
                  <input type="number" id="calc-standby-hours" min="1" max="24" value="${calcState.standbyHours || 8}" class="sail-calc-input" placeholder="e.g. 8">
                </div>
              ` : ''}
            </div>

            <div>
              <label class="sail-calc-label">2. Transport Type / Category</label>
              <select id="calc-category" class="sail-calc-input">
                ${categories.map((cat) => `
                  <option value="${attr(cat.key)}" ${calcState.transportCategory === cat.key ? 'selected' : ''}>${esc(cat.label)}</option>
                `).join('')}
              </select>
            </div>
          </div>

          <!-- Row 2: Class Tier & Passenger Count -->
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <div>
              <label class="sail-calc-label">3. Class Tier</label>
              <select id="calc-tier" class="sail-calc-input">
                <option value="all" ${calcState.tierFilter === 'all' ? 'selected' : ''}>All Classes (Luxury &amp; Standard)</option>
                <option value="luxury" ${calcState.tierFilter === 'luxury' ? 'selected' : ''}>Luxury VIP Only</option>
                <option value="standard" ${calcState.tierFilter === 'standard' ? 'selected' : ''}>Standard Shuttle</option>
              </select>
            </div>

            <div>
              <div class="row between" style="margin-bottom:4px">
                <label class="sail-calc-label" style="margin-bottom:0">4. Guest / Passenger Count</label>
                <span style="font-size:11px;color:var(--sail-muted)">Party size</span>
              </div>
              <input type="number" id="calc-passengers" min="1" max="50" value="${calcState.passengerCount}" class="sail-calc-input" placeholder="e.g. 8">
            </div>
          </div>

          <!-- Step 3: Available Matching Vehicles in Selected Category & Route -->
          <div>
            <div class="row between" style="align-items:center;margin-bottom:4px">
              <span class="sail-calc-label" style="margin-bottom:0">5. Matching Vehicles (${matching.length} Available)</span>
              <span style="font-size:11px;color:var(--sail-muted)">Click card to select</span>
            </div>

            ${matching.length > 0 ? `
              <div class="sail-calc-veh-grid">
                ${matching.map((vehItem) => {
                  const isSelected = v && v.id === vehItem.id;
                  let itemPrice = 0;
                  if (calcState.serviceType === 'transfer') {
                    itemPrice = vehItem.transfers?.[calcState.routeKey]?.net || 0;
                    if (calcState.tripDirection === 'round_trip') itemPrice *= 2;
                  } else {
                    if (calcState.routeKey === 'hourly') {
                      const hRate = vehItem.standby?.hourly?.net || (typeof vehItem.standby?.extra_hour === 'number' ? vehItem.standby.extra_hour : (vehItem.standby?.dispo_8h ? Math.round(vehItem.standby.dispo_8h.net / 8) : 140));
                      itemPrice = hRate * (calcState.standbyHours || 8);
                    } else {
                      itemPrice = vehItem.standby?.[calcState.routeKey]?.net || (calcState.routeKey === 'dispo_8h_vip' ? vehItem.standby?.dispo_8h?.net : 0) || 0;
                    }
                  }
                  const exceedsPax = calcState.passengerCount > vehItem.pax;
                  return `
                    <div class="sail-veh-pick ${isSelected ? 'active' : ''}" data-calc-pick-veh="${attr(vehItem.id)}">
                      <div class="row between" style="align-items:flex-start">
                        <div class="row" style="gap:7px;align-items:center">
                          <span class="sail-veh-pick-radio"></span>
                          <span style="font-weight:600;font-size:12.5px;color:var(--sail-ink)">${esc(vehItem.vehicleModel)}</span>
                        </div>
                        <span class="sail-pill ${vehItem.tier === 'luxury' ? 'lux' : 'std'}" style="font-size:10px;padding:1px 5px">
                          ${esc(vehItem.tierLabel)}
                        </span>
                      </div>

                      <div style="font-size:11.5px;color:var(--sail-body)">
                        <strong>${vehItem.pax} seats</strong> · ${esc(vehItem.partnerName)}
                      </div>

                      <div class="row between" style="align-items:baseline;margin-top:4px">
                        <span style="font-size:11px;color:var(--sail-muted)">${esc(vehItem.baseCity)}</span>
                        <span style="font-size:13.5px;font-weight:700;color:var(--sail-ink);font-variant-numeric:tabular-nums">
                          ${itemPrice > 0 ? `€${itemPrice} <span style="font-size:10.5px;font-weight:500;color:var(--sail-muted)">net</span>` : `<span style="font-size:11px;font-weight:500;color:var(--sail-muted)">Quote on req</span>`}
                        </span>
                      </div>

                      ${exceedsPax ? `
                        <div style="font-size:10.5px;color:#B91C1C;font-weight:500;margin-top:2px">
                          ⚠️ ${calcState.passengerCount} guests exceeds ${vehItem.pax}-seat max
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            ` : `
              <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:6px;padding:12px;font-size:12px;color:#92400E">
                No vehicles in the <strong>${esc(calcState.transportCategory !== 'all' ? TRANSPORT_CATEGORIES.find(c => c.key === calcState.transportCategory)?.label : 'selected')}</strong> category operate this exact service/route.
                <button class="sail-preset-btn" style="margin-left:8px" id="calc-clear-cat">Show All Categories</button>
              </div>
            `}
          </div>

          <!-- Step 4: Trip Options & Add-on Customizations -->
          <div style="border-top:1px solid var(--sail-line-soft);padding-top:14px;display:flex;flex-direction:column;gap:12px">
            <span class="sail-calc-label" style="margin-bottom:0">6. Trip Customization &amp; Add-ons</span>
            
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
              ${calcState.serviceType === 'transfer' ? `
                <div>
                  <label class="sail-calc-label">Trip Direction</label>
                  <select id="calc-direction" class="sail-calc-input">
                    <option value="one_way" ${calcState.tripDirection === 'one_way' ? 'selected' : ''}>One-Way (1×)</option>
                    <option value="round_trip" ${calcState.tripDirection === 'round_trip' ? 'selected' : ''}>Round Trip (2×)</option>
                  </select>
                </div>
              ` : `
                <div>
                  <label class="sail-calc-label">Disposal Mode</label>
                  <input type="text" class="sail-calc-input" value="Standard Disposal" disabled style="background:#F1F5F9;color:var(--sail-muted)">
                </div>
              `}

              <div>
                <label class="sail-calc-label">Extra Hours (€100/h)</label>
                <input type="number" id="calc-extra-hours" min="0" max="12" value="${calcState.extraHours}" class="sail-calc-input">
              </div>

              <div>
                <label class="sail-calc-label">Extra Wait (€80/h)</label>
                <input type="number" id="calc-extra-wait" min="0" max="6" value="${calcState.extraWaitHours}" class="sail-calc-input">
              </div>
            </div>

            <!-- Toggles for ZTL, Night & VAT -->
            <div class="row" style="gap:16px;flex-wrap:wrap;padding:4px 0">
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--sail-ink);cursor:pointer">
                <input type="checkbox" id="calc-ztl" ${calcState.includeZtl ? 'checked' : ''}>
                Milan Area C ZTL (€97.50 entry permit)
              </label>

              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--sail-ink);cursor:pointer">
                <input type="checkbox" id="calc-night" ${calcState.nightWindow ? 'checked' : ''}>
                Night window 22:00–06:00 (+20% surcharge)
              </label>

              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--sail-ink);cursor:pointer">
                <input type="checkbox" id="calc-vat" ${calcState.includeVat ? 'checked' : ''}>
                Include 10% Italian VAT
              </label>
            </div>

            <!-- Markup Customizer -->
            <div style="background:#F8FAFC;border:1px solid var(--sail-line);border-radius:6px;padding:10px 12px">
              <div class="row between" style="align-items:center">
                <label class="sail-calc-label" style="margin-bottom:0">DOROGO Commercial Markup</label>
                <div class="row" style="gap:4px">
                  <button class="sail-preset-btn ${calcState.clientMarkupPct === 15 ? 'active' : ''}" data-markup-preset="15">+15%</button>
                  <button class="sail-preset-btn ${calcState.clientMarkupPct === 25 ? 'active' : ''}" data-markup-preset="25">+25%</button>
                  <button class="sail-preset-btn ${calcState.clientMarkupPct === 35 ? 'active' : ''}" data-markup-preset="35">+35%</button>
                  <button class="sail-preset-btn ${calcState.clientMarkupPct === 50 ? 'active' : ''}" data-markup-preset="50">+50%</button>
                </div>
              </div>
              <div class="row" style="gap:8px;align-items:center;margin-top:6px">
                <input type="range" id="calc-markup-range" min="0" max="60" step="5" value="${calcState.clientMarkupPct}" style="flex:1">
                <div style="display:flex;align-items:center;gap:2px">
                  <input type="number" id="calc-markup-num" min="0" max="100" value="${calcState.clientMarkupPct}" class="sail-calc-input" style="width:65px;height:28px;text-align:right">
                  <span style="font-size:12px;color:var(--sail-body);font-weight:600">%</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Right Column: Real-Time B2B Ledger, Margin, Client Quote & Copy Proposal -->
        <div style="display:flex;flex-direction:column;gap:14px">
          
          <div class="sail-calc-summary-card">
            <!-- Active Selection Overview -->
            <div>
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--sail-muted)">
                Trip Quotation Overview
              </div>
              <div style="font-size:15px;font-weight:700;color:var(--sail-ink);margin-top:2px">
                ${esc(quote.serviceLabel)}
              </div>
              ${v ? `
                <div style="font-size:12px;color:var(--sail-body);margin-top:2px">
                  ${esc(v.vehicleModel)} · <strong>${v.pax} pax</strong> · <span class="sail-pill ${v.tier === 'luxury' ? 'lux' : 'std'}" style="font-size:10px;padding:1px 5px">${esc(v.tierLabel)}</span>
                </div>
                <div style="font-size:11.5px;color:var(--sail-muted);margin-top:1px">
                  Operator: <strong>${esc(v.partnerName)}</strong> (${esc(v.baseCity)})
                </div>
              ` : `
                <div style="font-size:12px;color:#B91C1C;margin-top:2px">No matching vehicle available</div>
              `}
            </div>

            <!-- Itemized Financial Breakdown -->
            <div style="border-top:1px solid var(--sail-line);padding-top:10px;display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--sail-body);font-variant-numeric:tabular-nums">
              <div class="row between">
                <span>Base Partner Tariff</span>
                <span style="font-weight:600">€${quote.baseNet}</span>
              </div>

              ${quote.extraHoursCost > 0 ? `
                <div class="row between">
                  <span>Extra hours (${calcState.extraHours}h × €100)</span>
                  <span>+€${quote.extraHoursCost}</span>
                </div>
              ` : ''}

              ${quote.extraWaitCost > 0 ? `
                <div class="row between">
                  <span>Extra airport wait (${calcState.extraWaitHours}h × €80)</span>
                  <span>+€${quote.extraWaitCost}</span>
                </div>
              ` : ''}

              ${quote.ztlCost > 0 ? `
                <div class="row between">
                  <span>Milan Area C ZTL Entry</span>
                  <span>+€${quote.ztlCost.toFixed(2)}</span>
                </div>
              ` : ''}

              ${quote.nightSurcharge > 0 ? `
                <div class="row between">
                  <span>Night window surcharge (+20%)</span>
                  <span>+€${quote.nightSurcharge}</span>
                </div>
              ` : ''}

              <div class="row between" style="border-top:1px dashed var(--sail-line);padding-top:4px;color:var(--sail-ink)">
                <span>Net B2B Subtotal</span>
                <span style="font-weight:600">€${quote.totalNetB2B}</span>
              </div>

              ${quote.vatAmount > 0 ? `
                <div class="row between">
                  <span>Italian VAT (+10%)</span>
                  <span>+€${quote.vatAmount}</span>
                </div>
              ` : ''}

              <div class="row between" style="border-top:1px solid var(--sail-line);padding-top:6px;font-size:13px;font-weight:700;color:var(--sail-ink)">
                <span>Total Partner Cost</span>
                <span>€${quote.totalPartnerCost}</span>
              </div>
            </div>

            <!-- DOROGO Commercial Margin Strip -->
            <div style="background:#FFFFFF;border:1px solid var(--sail-line);border-radius:6px;padding:8px 10px;display:flex;align-items:center;justify-content:space-between;font-variant-numeric:tabular-nums">
              <div>
                <div style="font-size:11px;font-weight:600;color:var(--sail-accent)">DOROGO Gross Margin</div>
                <div style="font-size:11px;color:var(--sail-muted)">+${calcState.clientMarkupPct}% client markup</div>
              </div>
              <div style="text-align:right">
                <div style="font-size:13px;font-weight:700;color:var(--sail-accent)">+€${quote.netMargin}</div>
                <div style="font-size:10.5px;color:var(--sail-muted)">profit</div>
              </div>
            </div>

            <!-- Big Final Client Quote -->
            <div style="background:#0A2540;color:#FFFFFF;border-radius:6px;padding:14px;text-align:center">
              <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.07em;color:#94A3B8">
                Recommended Client Quote
              </div>
              <div style="font-size:28px;font-weight:800;letter-spacing:-0.02em;margin:4px 0;font-variant-numeric:tabular-nums;color:#FFFFFF">
                €${quote.clientQuote.toLocaleString('en-IE')}
              </div>
              <div style="font-size:12px;color:#CBD5E1">
                approx. <strong>€${quote.perGuestQuote}</strong> per guest (${quote.guests} guests)
              </div>
            </div>

            <!-- Actions: Copy Proposal & Reset -->
            <div style="display:flex;flex-direction:column;gap:6px">
              <button class="sail-btn primary" id="calc-copy-proposal" data-proposal-text="${attr(proposalRaw)}" style="width:100%;justify-content:center;height:36px;font-weight:600">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11"/></svg>
                Copy Client Proposal
              </button>
              <div class="row between" style="align-items:center">
                <span style="font-size:11px;color:var(--sail-muted)">Ready for WhatsApp or Email</span>
                <button class="sail-btn xs" id="calc-reset" style="color:var(--sail-muted)">Reset Defaults</button>
              </div>
            </div>
          </div>
        </div>

      </div>
    </div>
  `;
}

function renderTermsAndSlaCard() {
  return `
    <div class="sail-card">
      <div class="sail-card-head">
        <div>
          <div class="sail-card-title">Contract Terms &amp; Cancellation Policy</div>
          <div style="font-size:12px;color:var(--sail-muted);margin-top:2px">
            Extracted from <code>DORONGO 2027.pdf</code> (Page 2 · Signed by Salvatore Calzolaio)
          </div>
        </div>
        <a class="sail-btn xs" href="${attr(PDF_COMO_DRIVER)}" target="_blank" rel="noopener">Open PDF ↗</a>
      </div>

      <div style="padding:16px 18px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;color:var(--sail-body);line-height:1.5">
        <div style="display:grid;grid-template-columns:145px 1fr;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sail-line-soft)">
          <strong style="color:var(--sail-ink)">Payment Terms</strong>
          <span>Advance payment upon invoice receipt (<em>Pagamento anticipato vista fattura</em>). All listed rates exclude 10% VAT.</span>
        </div>
        <div style="display:grid;grid-template-columns:145px 1fr;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sail-line-soft)">
          <strong style="color:var(--sail-ink)">Included in Quote</strong>
          <span>Fuel, highway tolls (<em>pedaggi autostradali</em>), parking, <strong>60 min</strong> airport waiting after landing, <strong>20 min</strong> station/hotel waiting.</span>
        </div>
        <div style="display:grid;grid-template-columns:145px 1fr;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sail-line-soft)">
          <strong style="color:var(--sail-ink)">Supplements</strong>
          <span>Extra waiting beyond grace period: <strong>€80/hour</strong>. Night window (22:00 – 06:00): <strong>+20% surcharge</strong>.</span>
        </div>
        <div style="display:grid;grid-template-columns:145px 1fr;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sail-line-soft)">
          <strong style="color:var(--sail-ink)">Cancellation 14–28d</strong>
          <span><strong>50% refund</strong> (50% penalty) for cancellations or unfeasible schedule changes between 28 and 14 days prior.</span>
        </div>
        <div style="display:grid;grid-template-columns:145px 1fr;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--sail-line-soft)">
          <strong style="color:var(--sail-ink)">Cancellation &lt;14d</strong>
          <span><strong>No refund (100% penalty)</strong> for cancellations or unfeasible modifications less than 14 days before service.</span>
        </div>
        <div style="display:grid;grid-template-columns:145px 1fr;gap:8px">
          <strong style="color:var(--sail-ink)">Force Majeure</strong>
          <span>100% refund if service cannot be performed due to force majeure. Operator reserves right to cancel during Protezione Civile yellow/orange/red weather alerts.</span>
        </div>
      </div>
    </div>
  `;
}

function attachLedgerListeners(el) {
  // Pricing mode switcher
  el.querySelectorAll('[data-price-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pricingMode = btn.dataset.priceMode || 'net';
      render(el);
    });
  });

  // View filter tabs
  el.querySelectorAll('[data-ledger-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.ledgerTab || 'all';
      render(el);
    });
  });

  // Class Tier dropdown switcher (Luxury VIP vs Standard Shuttle)
  el.querySelectorAll('[data-tier-select]').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const vehId = sel.dataset.tierSelect;
      const newTier = e.target.value === 'standard' ? 'standard' : 'luxury';
      const veh = FLEET_LEDGER_ROWS.find((r) => r.id === vehId);
      if (veh) {
        await updateFleetVehicle(vehId, { tier: newTier });
        toast(`${veh.vehicleModel} set to ${newTier === 'luxury' ? 'Luxury VIP' : 'Standard Shuttle'} (saved)`);
        render(el);
      }
    });
  });

  // Left-column Review Flag dropdown (highlight row to check images, prices, or issues later)
  el.querySelectorAll('[data-review-flag]').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const prevY = window.scrollY;
      const vehId = sel.dataset.reviewFlag;
      const flag = e.target.value || null;
      const veh = FLEET_LEDGER_ROWS.find((r) => r.id === vehId);
      if (veh) {
        await updateFleetVehicle(vehId, { reviewFlag: flag });
        toast(flag ? `Highlighted "${veh.vehicleModel}" (${e.target.options[e.target.selectedIndex].text})` : `Cleared highlight on "${veh.vehicleModel}"`);
        render(el);
        window.scrollTo(0, prevY);
      }
    });
  });

  // Search input
  const searchInput = el.querySelector('#ledger-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      render(el);
      const next = el.querySelector('#ledger-search');
      if (next) {
        next.focus();
        next.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    });
  }

  // Size group filter buttons (Grouped by capacity)
  el.querySelectorAll('[data-size-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sizeFilter = btn.dataset.sizeFilter || 'all';
      render(el);
    });
  });

  // Detailed size select dropdown
  const sizeSelect = el.querySelector('#ledger-size-select');
  if (sizeSelect) {
    sizeSelect.addEventListener('change', (e) => {
      sizeFilter = e.target.value || 'all';
      render(el);
    });
  }

  // Group by size toggle button
  const toggleGroupBtn = el.querySelector('#btn-toggle-group-size');
  if (toggleGroupBtn) {
    toggleGroupBtn.addEventListener('click', () => {
      groupBySize = !groupBySize;
      render(el);
    });
  }

  // Reset filters
  const ledgerResetBtn = el.querySelector('#btn-reset-ledger-filter');
  if (ledgerResetBtn) {
    ledgerResetBtn.addEventListener('click', () => {
      sizeFilter = 'all';
      searchQuery = '';
      render(el);
    });
  }
  const emptyResetBtn = el.querySelector('#btn-empty-reset-filter');
  if (emptyResetBtn) {
    emptyResetBtn.addEventListener('click', () => {
      sizeFilter = 'all';
      searchQuery = '';
      render(el);
    });
  }

  // Exact pax badge in table row
  el.querySelectorAll('[data-filter-exact-pax]').forEach((badge) => {
    badge.addEventListener('click', (e) => {
      e.stopPropagation();
      const pax = badge.dataset.filterExactPax;
      if (pax) {
        sizeFilter = `exact:${pax}`;
        render(el);
      }
    });
  });

  // Table header sort by capacity
  const thSort = el.querySelector('#th-sort-capacity');
  if (thSort) {
    thSort.addEventListener('click', () => {
      sortOrder = sortOrder === 'seats_asc' ? 'seats_desc' : 'seats_asc';
      render(el);
    });
  }

  // Calculator Service Type Switcher (Transfers vs Standby)
  el.querySelectorAll('[data-calc-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prevY = window.scrollY;
      const newType = btn.dataset.calcType;
      calcState.serviceType = newType;
      if (newType === 'transfer') {
        calcState.routeKey = 'mxp_como';
      } else {
        calcState.routeKey = 'dispo_8h';
      }
      render(el);
      window.scrollTo(0, prevY);
    });
  });

  // Calculator Route select
  const routeSelect = el.querySelector('#calc-route');
  if (routeSelect) {
    routeSelect.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.routeKey = e.target.value;
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Calculator Category select (VIP Minivan, Executive Minibus, etc.)
  const catSelect = el.querySelector('#calc-category');
  if (catSelect) {
    catSelect.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.transportCategory = e.target.value;
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Calculator Class Tier filter
  const calcTier = el.querySelector('#calc-tier');
  if (calcTier) {
    calcTier.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.tierFilter = e.target.value;
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Calculator Passenger Count
  const paxInput = el.querySelector('#calc-passengers');
  if (paxInput) {
    paxInput.addEventListener('input', (e) => {
      const prevY = window.scrollY;
      calcState.passengerCount = Math.max(1, Number(e.target.value) || 1);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Vehicle Pick Card selection
  el.querySelectorAll('[data-calc-pick-veh]').forEach((card) => {
    card.addEventListener('click', () => {
      const prevY = window.scrollY;
      calcState.vehicleId = card.dataset.calcPickVeh;
      render(el);
      window.scrollTo(0, prevY);
    });
  });

  // Clear Category Button fallback
  const clearCatBtn = el.querySelector('#calc-clear-cat');
  if (clearCatBtn) {
    clearCatBtn.addEventListener('click', () => {
      const prevY = window.scrollY;
      calcState.transportCategory = 'all';
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Trip Direction select (One-Way vs Round Trip)
  const dirSelect = el.querySelector('#calc-direction');
  if (dirSelect) {
    dirSelect.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.tripDirection = e.target.value;
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Extra Hours
  const extraHoursInput = el.querySelector('#calc-extra-hours');
  if (extraHoursInput) {
    extraHoursInput.addEventListener('input', (e) => {
      const prevY = window.scrollY;
      calcState.extraHours = Math.max(0, Number(e.target.value) || 0);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Extra Airport Wait
  const extraWaitInput = el.querySelector('#calc-extra-wait');
  if (extraWaitInput) {
    extraWaitInput.addEventListener('input', (e) => {
      const prevY = window.scrollY;
      calcState.extraWaitHours = Math.max(0, Number(e.target.value) || 0);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Milan Area C ZTL Permit toggle
  const ztlToggle = el.querySelector('#calc-ztl');
  if (ztlToggle) {
    ztlToggle.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.includeZtl = Boolean(e.target.checked);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Night window toggle
  const nightToggle = el.querySelector('#calc-night');
  if (nightToggle) {
    nightToggle.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.nightWindow = Boolean(e.target.checked);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Italian VAT toggle
  const vatToggle = el.querySelector('#calc-vat');
  if (vatToggle) {
    vatToggle.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      calcState.includeVat = Boolean(e.target.checked);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Markup slider & numeric inputs
  const markupRange = el.querySelector('#calc-markup-range');
  const markupNum = el.querySelector('#calc-markup-num');
  if (markupRange) {
    markupRange.addEventListener('input', (e) => {
      const prevY = window.scrollY;
      calcState.clientMarkupPct = Number(e.target.value) || 0;
      render(el);
      window.scrollTo(0, prevY);
    });
  }
  if (markupNum) {
    markupNum.addEventListener('input', (e) => {
      const prevY = window.scrollY;
      calcState.clientMarkupPct = Math.max(0, Number(e.target.value) || 0);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Markup presets (+15%, +25%, +35%, +50%)
  el.querySelectorAll('[data-markup-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prevY = window.scrollY;
      calcState.clientMarkupPct = Number(btn.dataset.markupPreset) || 25;
      render(el);
      window.scrollTo(0, prevY);
    });
  });

  // Copy Client Proposal Button
  const copyProposalBtn = el.querySelector('#calc-copy-proposal');
  if (copyProposalBtn) {
    copyProposalBtn.addEventListener('click', async () => {
      const text = copyProposalBtn.dataset.proposalText || '';
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        toast('Client proposal copied to clipboard!');
      } catch (err) {
        toast('Failed to copy quote: ' + err.message);
      }
    });
  }

  // Reset Defaults Button
  const resetBtn = el.querySelector('#calc-reset');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const prevY = window.scrollY;
      calcState = {
        serviceType: 'transfer',
        routeKey: 'mxp_como',
        transportCategory: 'all',
        tierFilter: 'all',
        passengerCount: 8,
        vehicleId: 'avantgarde_sprinter_8_bw',
        standbyHours: 8,
        tripDirection: 'one_way',
        extraHours: 0,
        extraWaitHours: 0,
        includeZtl: false,
        nightWindow: false,
        includeVat: false,
        clientMarkupPct: 25
      };
      render(el);
      window.scrollTo(0, prevY);
      toast('Calculator reset to defaults');
    });
  }

  // Direct Quote from Table Row
  el.querySelectorAll('[data-quote-veh]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const vehId = btn.dataset.quoteVeh;
      const veh = selectSpecificVehicle(vehId);
      if (!veh) {
        toast('This vehicle is excluded from price calculations');
        return;
      }
      render(el);
      const calcEl = el.querySelector('#trip-calculator');
      if (calcEl) {
        calcEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        calcEl.classList.add('sail-calc-glow');
        setTimeout(() => calcEl.classList.remove('sail-calc-glow'), 1800);
      }
      toast(`${veh.vehicleModel || 'Vehicle'} selected in Trip Calculator`);
    });
  });

  // Edit Vehicle / Rates / Photos Modal
  el.querySelectorAll('[data-edit-veh]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const veh = FLEET_LEDGER_ROWS.find((r) => r.id === btn.dataset.editVeh);
      if (veh) openEditVehicleModal(el, veh, 'details');
    });
  });

  el.querySelectorAll('[data-edit-photos]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const veh = FLEET_LEDGER_ROWS.find((r) => r.id === btn.dataset.editPhotos);
      if (veh) openEditVehicleModal(el, veh, 'photos');
    });
  });

  // Archive / Delete Provider/Vehicle to Backup (with Confirmation)
  el.querySelectorAll('[data-archive-veh]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const veh = FLEET_LEDGER_ROWS.find((r) => r.id === btn.dataset.archiveVeh);
      if (veh) openArchiveConfirmModal(el, veh);
    });
  });

  // Backup / Archive Drawer Button
  const btnBackup = el.querySelector('#btn-open-backup-archive');
  if (btnBackup) {
    btnBackup.addEventListener('click', () => {
      openBackupArchiveModal(el);
    });
  }

  // Add Vehicle to Table Button
  const btnAddVeh = el.querySelector('#btn-open-add-vehicle');
  if (btnAddVeh) {
    btnAddVeh.addEventListener('click', () => {
      openAddVehicleModal(el);
    });
  }

  // Direct Specific Vehicle Selector in Calculator
  const specificVehSelect = el.querySelector('#calc-specific-veh');
  if (specificVehSelect) {
    specificVehSelect.addEventListener('change', (e) => {
      const prevY = window.scrollY;
      const selectedVal = e.target.value;
      if (selectedVal === 'auto') {
        calcState.vehicleId = null;
      } else {
        selectSpecificVehicle(selectedVal);
      }
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  const clearVehBtn = el.querySelector('#calc-clear-veh');
  if (clearVehBtn) {
    clearVehBtn.addEventListener('click', () => {
      const prevY = window.scrollY;
      calcState.vehicleId = null;
      render(el);
      window.scrollTo(0, prevY);
      toast('Returned to automatic filter matching');
    });
  }

  // Standby custom hours input
  const standbyHoursInput = el.querySelector('#calc-standby-hours');
  if (standbyHoursInput) {
    standbyHoursInput.addEventListener('input', (e) => {
      const prevY = window.scrollY;
      calcState.standbyHours = Math.max(1, Number(e.target.value) || 1);
      render(el);
      window.scrollTo(0, prevY);
    });
  }

  // Photo Gallery Lightbox Modal
  el.querySelectorAll('[data-open-gallery]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const vehId = trigger.dataset.openGallery;
      const startIdx = Number(trigger.dataset.photoIdx) || 0;
      const veh = FLEET_LEDGER_ROWS.find((r) => r.id === vehId);
      if (!veh || !veh.photos?.length) return;
      openPhotoLightbox(veh, startIdx, el);
    });
  });
}

function openAddVehicleModal(el) {
  dialog({
    wide: true,
    title: 'Add Vehicle to Fleet Ledger Table & Calculator',
    body: `
      <form id="form-add-fleet-vehicle" style="display:flex;flex-direction:column;gap:14px;padding:4px 0">
        <div style="font-size:12.5px;color:var(--sail-muted);line-height:1.4">
          Add any custom vehicle or newly quoted partner coach to the table. It will immediately appear in the Ledger and become selectable in the Trip &amp; Quote Calculator.
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div>
            <label class="sail-calc-label">Vehicle Model *</label>
            <input type="text" id="new-veh-model" class="sail-calc-input" placeholder="e.g. Mercedes-Benz Sprinter 19 Pax VIP" required>
          </div>
          <div>
            <label class="sail-calc-label">Passenger Capacity (Pax Seats) *</label>
            <input type="number" id="new-veh-pax" min="1" max="80" value="19" class="sail-calc-input" required>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div>
            <label class="sail-calc-label">Transport Operator / Partner *</label>
            <input type="text" id="new-veh-partner" class="sail-calc-input" placeholder="e.g. Perletti Autoservizi / Avantgarde" required>
          </div>
          <div>
            <label class="sail-calc-label">Base Depot / City *</label>
            <input type="text" id="new-veh-city" class="sail-calc-input" placeholder="e.g. Bergamo / Milano / Como" required>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div>
            <label class="sail-calc-label">Class Tier *</label>
            <select id="new-veh-tier" class="sail-calc-input">
              <option value="luxury" selected>✨ Luxury VIP</option>
              <option value="standard">🚌 Standard Shuttle / GT</option>
            </select>
          </div>
          <div>
            <label class="sail-calc-label">Rate Status *</label>
            <select id="new-veh-status" class="sail-calc-input">
              <option value="confirmed" selected>✓ Rates Verified</option>
              <option value="pending">⏳ Pending Rate Sheet</option>
            </select>
          </div>
          <div>
            <label class="sail-calc-label">Contact Phone / WhatsApp</label>
            <input type="text" id="new-veh-phone" class="sail-calc-input" placeholder="+39 ...">
          </div>
          <div>
            <label class="sail-calc-label">Contact Email</label>
            <input type="email" id="new-veh-email" class="sail-calc-input" placeholder="info@partner.it">
          </div>
        </div>

        <div>
          <label class="sail-calc-label">Vehicle Specifications / Coachbuilder Notes</label>
          <input type="text" id="new-veh-specs" class="sail-calc-input" placeholder="e.g. Total Black, two-tone leather seats, wood-look floor, AC">
        </div>

        <!-- Rate Inputs Section -->
        <div style="background:#F8FAFC;border:1px solid var(--sail-line);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:10px">
          <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--sail-ink)">
            Verified Net Tariffs (€ Net B2B, IVA 10% esclusa)
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
            <div>
              <label class="sail-calc-label">Malpensa (MXP) ⇄ Como (€)</label>
              <input type="number" id="new-rate-mxp-como" class="sail-calc-input" placeholder="e.g. 450">
            </div>
            <div>
              <label class="sail-calc-label">Malpensa (MXP) ⇄ Milano (€)</label>
              <input type="number" id="new-rate-mxp-milano" class="sail-calc-input" placeholder="e.g. 350">
            </div>
            <div>
              <label class="sail-calc-label">Hourly Tariff (€/h)</label>
              <input type="number" id="new-rate-hourly" class="sail-calc-input" placeholder="e.g. 140">
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div>
              <label class="sail-calc-label">Disposizione 4h (€)</label>
              <input type="number" id="new-rate-dispo-4h" class="sail-calc-input" placeholder="e.g. 550">
            </div>
            <div>
              <label class="sail-calc-label">Disposizione 8h (€)</label>
              <input type="number" id="new-rate-dispo-8h" class="sail-calc-input" placeholder="e.g. 950">
            </div>
          </div>
        </div>

        <div class="row between" style="align-items:center;padding-top:10px;border-top:1px solid var(--sail-line-soft);margin-top:4px">
          <button type="button" class="sail-btn" data-close>Cancel</button>
          <button type="submit" class="sail-btn primary" style="font-weight:600">✓ Save &amp; Add to Calculator</button>
        </div>
      </form>
    `,
    onMount: (box) => {
      const form = box.querySelector('#form-add-fleet-vehicle');
      if (!form) return;
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const model = box.querySelector('#new-veh-model').value.trim();
        const pax = Number(box.querySelector('#new-veh-pax').value) || 8;
        const partner = box.querySelector('#new-veh-partner').value.trim() || 'Partner Operator';
        const city = box.querySelector('#new-veh-city').value.trim() || 'Lombardia';
        const tier = box.querySelector('#new-veh-tier').value;
        const status = box.querySelector('#new-veh-status').value;
        const phone = box.querySelector('#new-veh-phone').value.trim();
        const email = box.querySelector('#new-veh-email')?.value.trim() || '';
        const specs = box.querySelector('#new-veh-specs').value.trim() || 'Executive luxury conversion';

        const mxpComo = Number(box.querySelector('#new-rate-mxp-como').value);
        const mxpMilano = Number(box.querySelector('#new-rate-mxp-milano').value);
        const hourlyRate = Number(box.querySelector('#new-rate-hourly').value);
        const dispo4h = Number(box.querySelector('#new-rate-dispo-4h').value);
        const dispo8h = Number(box.querySelector('#new-rate-dispo-8h').value);

        const newId = 'custom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        const transfers = {};
        if (mxpComo > 0) transfers.mxp_como = { label: 'Malpensa (MXP) ⇄ Como', net: mxpComo };
        if (mxpMilano > 0) transfers.mxp_milano = { label: 'Malpensa (MXP) ⇄ Milano', net: mxpMilano };

        const standby = {};
        if (hourlyRate > 0) standby.hourly = { label: 'Tariffa oraria a disposizione', net: hourlyRate };
        if (dispo4h > 0) standby.dispo_4h = { label: 'Disposizione 4h', net: dispo4h };
        if (dispo8h > 0) standby.dispo_8h = { label: 'Disposizione 8h', net: dispo8h };
        standby.extra_hour = hourlyRate > 0 ? hourlyRate : 100;
        standby.extra_wait = 80;

        const newVeh = {
          id: newId,
          partnerId: 'custom_' + Date.now(),
          vehicleModel: model,
          paxLabel: `${pax} pax`,
          coachbuilder: specs,
          pax: pax,
          category: inferCategoryFromPax(pax),
          categoryLabel: inferCategoryLabel(inferCategoryFromPax(pax), pax),
          tier: tier,
          tierLabel: tier === 'luxury' ? 'Luxury VIP' : 'Standard Shuttle',
          tierSpec: specs,
          partnerName: partner,
          baseCity: city,
          contactPerson: 'Operations Desk',
          phone: phone,
          email: email,
          website: '',
          status: status,
          statusLabel: status === 'confirmed' ? 'Rates Verified in Table' : 'Pending Rate Sheet',
          repliedAt: 'Just added',
          ratePdf: null,
          ratePdfName: null,
          transfers: Object.keys(transfers).length > 0 ? transfers : null,
          standby: Object.keys(standby).length > 2 ? standby : null,
          terms: {
            payment: 'Pagamento anticipato vista fattura',
            vat: 'Prezzi IVA 10% esclusa',
            included: 'Carburante, pedaggi autostradali, parcheggi, attesa volo'
          },
          photos: [],
          isCustom: true
        };

        addVehicleToFleet(newVeh);
        selectSpecificVehicle(newVeh.id);

        // Close dialog
        const closeBtn = box.querySelector('[data-close]');
        if (closeBtn) closeBtn.click();

        render(el);
        const calcEl = el.querySelector('#trip-calculator');
        if (calcEl) {
          calcEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          calcEl.classList.add('sail-calc-glow');
          setTimeout(() => calcEl.classList.remove('sail-calc-glow'), 1800);
        }
        toast(`Vehicle "${newVeh.vehicleModel}" added to table and loaded in calculator!`);
      });
    }
  });
}

function openPhotoLightbox(veh, initialIndex = 0, parentEl = null) {
  let idx = initialIndex;

  dialog({
    wide: true,
    title: `${veh.vehicleModel} (${veh.pax} Seats · ${veh.tierLabel})`,
    body: `<div id="sail-lightbox-root"></div>`,
    onMount: (box) => {
      const root = box.querySelector('#sail-lightbox-root');
      const paintSlide = () => {
        if (!veh.photos || veh.photos.length === 0) {
          root.innerHTML = `
            <div style="padding:36px;text-align:center;color:#425466">
              <div style="font-size:14px;font-weight:600;color:#0A2540;margin-bottom:6px">No photos remaining for this vehicle</div>
              <button class="sail-btn primary xs" id="lb-manage-photos">+ Add Photos</button>
            </div>
          `;
          root.querySelector('#lb-manage-photos')?.addEventListener('click', () => {
            box.querySelector('[data-close]')?.click();
            if (parentEl) openEditVehicleModal(parentEl, veh, 'photos');
          });
          return;
        }
        if (idx >= veh.photos.length) idx = veh.photos.length - 1;
        const ph = veh.photos[idx];
        const isVid = ph.src && ph.src.endsWith('.mp4');
        root.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:12px">
            <div style="background:#0A2540;border-radius:8px;overflow:hidden;display:flex;align-items:center;justify-content:center;min-height:380px;max-height:540px;position:relative">
              ${isVid ? `
                <video controls autoplay muted src="${attr(ph.src)}" style="max-width:100%;max-height:520px;display:block"></video>
              ` : `
                <img src="${attr(ph.src)}" alt="${attr(ph.title)}" style="max-width:100%;max-height:520px;object-fit:contain;display:block" />
              `}
              <div style="position:absolute;top:12px;left:12px;background:rgba(10,37,64,0.82);color:#FFF;padding:4px 10px;border-radius:4px;font-size:12px;font-weight:600">
                ${isVid ? 'Video' : 'Photo'} ${idx + 1} of ${veh.photos.length} · ${esc(ph.file)}
              </div>
            </div>

            <div class="row between" style="align-items:center;gap:12px;flex-wrap:wrap">
              <div>
                <div style="font-size:14px;font-weight:600;color:#0A2540">${esc(ph.title)}</div>
                <div style="font-size:12.5px;color:#425466;margin-top:2px">${esc(ph.caption)}</div>
              </div>

              <div class="row" style="gap:8px;flex-wrap:wrap">
                <button class="sail-btn xs" id="lb-prev" ${veh.photos.length <= 1 ? 'disabled' : ''}>← Previous</button>
                <button class="sail-btn xs" id="lb-next" ${veh.photos.length <= 1 ? 'disabled' : ''}>Next →</button>
                <button class="sail-btn xs" id="lb-manage-photos">+ Add / Manage</button>
                <button class="sail-btn xs" id="lb-delete-photo" style="color:#B91C1C;border-color:#FCA5A5">🗑 Delete Photo</button>
                <a class="sail-btn xs primary" href="${attr(ph.src)}" target="_blank" rel="noopener">Open ${isVid ? 'Video' : 'Full Resolution'} ↗</a>
              </div>
            </div>

            <div class="row" style="gap:8px;padding-top:8px;border-top:1px solid #E3E8EE;overflow-x:auto">
              ${veh.photos.map((thumb, tIdx) => {
                const isThumbVid = thumb.src && thumb.src.endsWith('.mp4');
                return isThumbVid ? `
                  <div data-lb-idx="${tIdx}" style="width:76px;height:52px;background:#0A2540;color:#FFF;border-radius:5px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;cursor:pointer;border:2px solid ${tIdx === idx ? '#635BFF' : 'transparent'};opacity:${tIdx === idx ? '1' : '0.6'}">
                    ▶ Video
                  </div>
                ` : `
                  <img src="${attr(thumb.src)}" alt="${attr(thumb.title)}" data-lb-idx="${tIdx}" style="width:76px;height:52px;object-fit:cover;border-radius:5px;cursor:pointer;border:2px solid ${tIdx === idx ? '#635BFF' : 'transparent'};opacity:${tIdx === idx ? '1' : '0.6'}" />
                `;
              }).join('')}
            </div>
          </div>
        `;

        root.querySelector('#lb-prev')?.addEventListener('click', () => {
          idx = (idx - 1 + veh.photos.length) % veh.photos.length;
          paintSlide();
        });
        root.querySelector('#lb-next')?.addEventListener('click', () => {
          idx = (idx + 1) % veh.photos.length;
          paintSlide();
        });
        root.querySelector('#lb-manage-photos')?.addEventListener('click', () => {
          box.querySelector('[data-close]')?.click();
          if (parentEl) openEditVehicleModal(parentEl, veh, 'photos');
        });
        root.querySelector('#lb-delete-photo')?.addEventListener('click', async () => {
          if (!confirm(`Delete "${ph.title || ph.file || 'this photo'}" from ${veh.vehicleModel}?`)) return;
          const updated = await removePhotoFromVehicle(veh.id, idx);
          if (updated) {
            veh.photos = updated.photos;
            if (parentEl) render(parentEl);
            toast('Photo deleted & saved to database');
            paintSlide();
          }
        });
        root.querySelectorAll('[data-lb-idx]').forEach((tEl) => {
          tEl.addEventListener('click', () => {
            idx = Number(tEl.dataset.lbIdx) || 0;
            paintSlide();
          });
        });
      };

      paintSlide();
    }
  });
}

async function processUploadedImageFile(file, vehId) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = async () => {
        const maxDim = 960;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.78);

        resolve({
          src: dataUrl,
          file: file.name,
          title: file.name.replace(/\.[^.]+$/, ''),
          caption: `Uploaded ${new Date().toLocaleDateString()}`
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function openEditVehicleModal(el, veh, focusSection = 'details') {
  const workingPhotos = Array.isArray(veh.photos) ? veh.photos.map((p) => ({ ...p })) : [];
  const workingTransfers = veh.transfers
    ? Object.entries(veh.transfers).map(([key, val]) => ({ key, label: val.label || key, net: val.net || '' }))
    : [];

  const renderTransfersList = (container) => {
    container.innerHTML = workingTransfers.length
      ? workingTransfers.map((tr, i) => `
          <div style="display:grid;grid-template-columns:1fr 110px 32px;gap:8px;align-items:center">
            <input type="text" class="sail-calc-input" data-tr-label="${i}" value="${attr(tr.label)}" placeholder="Route label (e.g. Malpensa ⇄ Como)">
            <input type="number" class="sail-calc-input" data-tr-net="${i}" value="${attr(tr.net)}" placeholder="€ Net">
            <button type="button" class="sail-btn xs" data-tr-del="${i}" style="color:#B91C1C;border-color:#FCA5A5;height:30px" title="Remove route">✕</button>
          </div>
        `).join('')
      : `<div style="font-size:12px;color:var(--sail-muted)">No transfer routes set yet. Add one below.</div>`;

    container.querySelectorAll('[data-tr-label]').forEach((inp) => {
      inp.addEventListener('input', () => {
        workingTransfers[Number(inp.dataset.trLabel)].label = inp.value;
      });
    });
    container.querySelectorAll('[data-tr-net]').forEach((inp) => {
      inp.addEventListener('input', () => {
        workingTransfers[Number(inp.dataset.trNet)].net = inp.value;
      });
    });
    container.querySelectorAll('[data-tr-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        workingTransfers.splice(Number(btn.dataset.trDel), 1);
        renderTransfersList(container);
      });
    });
  };

  const renderPhotosGrid = (container) => {
    container.innerHTML = workingPhotos.length
      ? workingPhotos.map((ph, i) => {
          const isVid = ph.src && ph.src.endsWith('.mp4');
          return `
            <div style="border:1px solid var(--sail-line);border-radius:6px;padding:6px;background:#FFF;display:flex;flex-direction:column;gap:5px;position:relative">
              ${isVid ? `
                <div style="height:76px;background:#0A2540;color:#FFF;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600">▶ Video</div>
              ` : `
                <img src="${attr(ph.src)}" alt="${attr(ph.title || 'Photo')}" style="width:100%;height:76px;object-fit:cover;border-radius:4px;background:#F1F5F9" />
              `}
              <input type="text" class="sail-calc-input" data-ph-title="${i}" value="${attr(ph.title || '')}" placeholder="Photo title" style="height:24px;font-size:11px;padding:0 6px">
              <button type="button" class="sail-btn xs" data-ph-del="${i}" style="color:#B91C1C;border-color:#FCA5A5;width:100%;justify-content:center;font-size:10.5px">🗑 Delete</button>
            </div>
          `;
        }).join('')
      : `<div style="grid-column:1/-1;padding:16px;text-align:center;color:var(--sail-muted);font-size:12px;border:1px dashed var(--sail-line);border-radius:6px">No photos yet. Upload images or paste an image URL below.</div>`;

    container.querySelectorAll('[data-ph-title]').forEach((inp) => {
      inp.addEventListener('input', () => {
        workingPhotos[Number(inp.dataset.phTitle)].title = inp.value;
      });
    });
    container.querySelectorAll('[data-ph-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.phDel);
        workingPhotos.splice(idx, 1);
        renderPhotosGrid(container);
      });
    });
  };

  dialog({
    wide: true,
    title: `Edit Vehicle & Media — ${veh.vehicleModel}`,
    body: `
      <form id="form-edit-fleet-vehicle" style="display:flex;flex-direction:column;gap:14px;padding:4px 0;max-height:76vh;overflow-y:auto">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            <label class="sail-calc-label">Vehicle Model *</label>
            <input type="text" id="edit-veh-model" class="sail-calc-input" value="${attr(veh.vehicleModel || '')}" required>
          </div>
          <div>
            <label class="sail-calc-label">Passenger Capacity (Seats) *</label>
            <input type="number" id="edit-veh-pax" min="1" max="80" class="sail-calc-input" value="${attr(veh.pax || 8)}" required>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            <label class="sail-calc-label">Partner / Provider Name *</label>
            <input type="text" id="edit-veh-partner" class="sail-calc-input" value="${attr(veh.partnerName || '')}" required>
          </div>
          <div>
            <label class="sail-calc-label">Base City</label>
            <input type="text" id="edit-veh-city" class="sail-calc-input" value="${attr(veh.baseCity || '')}">
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div>
            <label class="sail-calc-label">Contact Person</label>
            <input type="text" id="edit-veh-contact" class="sail-calc-input" value="${attr(veh.contactPerson || '')}">
          </div>
          <div>
            <label class="sail-calc-label">Email</label>
            <input type="email" id="edit-veh-email" class="sail-calc-input" value="${attr(veh.email || '')}">
          </div>
          <div>
            <label class="sail-calc-label">Phone / WhatsApp</label>
            <input type="text" id="edit-veh-phone" class="sail-calc-input" value="${attr(veh.phone || '')}">
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div>
            <label class="sail-calc-label">Class Tier</label>
            <select id="edit-veh-tier" class="sail-calc-input">
              <option value="luxury" ${veh.tier === 'luxury' ? 'selected' : ''}>Luxury VIP</option>
              <option value="standard" ${veh.tier === 'standard' ? 'selected' : ''}>Standard Shuttle</option>
            </select>
          </div>
          <div>
            <label class="sail-calc-label">Status</label>
            <select id="edit-veh-status" class="sail-calc-input">
              <option value="confirmed" ${veh.status === 'confirmed' ? 'selected' : ''}>Verified</option>
              <option value="pending" ${veh.status === 'pending' ? 'selected' : ''}>Pending</option>
            </select>
          </div>
          <div>
            <label class="sail-calc-label">Website</label>
            <input type="text" id="edit-veh-website" class="sail-calc-input" value="${attr(veh.website || '')}" placeholder="https://...">
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            <label class="sail-calc-label">Coachbuilder / Edition</label>
            <input type="text" id="edit-veh-coachbuilder" class="sail-calc-input" value="${attr(veh.coachbuilder || '')}">
          </div>
          <div>
            <label class="sail-calc-label">Specs / Interior Notes</label>
            <input type="text" id="edit-veh-specs" class="sail-calc-input" value="${attr(veh.tierSpec || '')}">
          </div>
        </div>

        <!-- Transfer Rates -->
        <div style="background:#F8FAFC;border:1px solid var(--sail-line);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:8px">
          <div class="row between" style="align-items:center">
            <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--sail-ink)">
              Transfer Routes (Net B2B €)
            </div>
            <button type="button" class="sail-btn xs" id="btn-add-transfer-route">+ Add Route</button>
          </div>
          <div id="edit-transfers-list" style="display:flex;flex-direction:column;gap:6px"></div>
        </div>

        <!-- Standby Rates -->
        <div style="background:#F8FAFC;border:1px solid var(--sail-line);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:8px">
          <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--sail-ink)">
            Standby / Disposizione Rates (Net B2B €)
          </div>
          <div style="display:grid;grid-template-columns:repeat(4, 1fr);gap:8px">
            <div>
              <label class="sail-calc-label">4h Standby (€)</label>
              <input type="number" id="edit-standby-4h" class="sail-calc-input" value="${attr(veh.standby?.dispo_4h?.net ?? '')}">
            </div>
            <div>
              <label class="sail-calc-label">8h Standby (€)</label>
              <input type="number" id="edit-standby-8h" class="sail-calc-input" value="${attr(veh.standby?.dispo_8h?.net ?? '')}">
            </div>
            <div>
              <label class="sail-calc-label">Extra Hour (€/h)</label>
              <input type="number" id="edit-standby-exh" class="sail-calc-input" value="${attr(veh.standby?.extra_hour?.net ?? '')}">
            </div>
            <div>
              <label class="sail-calc-label">Extra Wait (€)</label>
              <input type="number" id="edit-standby-exw" class="sail-calc-input" value="${attr(veh.standby?.extra_wait?.net ?? '')}">
            </div>
          </div>
        </div>

        <!-- Photos & Rate Sheet -->
        <div id="edit-photos-section" style="background:#F8FAFC;border:1px solid var(--sail-line);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:10px">
          <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--sail-ink)">
            Photos &amp; Rate Sheet (Add or Delete)
          </div>
          <div id="edit-photos-grid" style="display:grid;grid-template-columns:repeat(4, 1fr);gap:8px"></div>

          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--sail-line-soft)">
            <label class="sail-btn xs primary" style="cursor:pointer">
              📷 Upload Image(s)
              <input type="file" id="edit-photo-upload" accept="image/*" multiple style="display:none">
            </label>
            <input type="text" id="edit-photo-url" class="sail-calc-input" placeholder="Or paste image URL (https://... or ./assets/...)" style="flex:1;min-width:180px;height:28px;font-size:12px">
            <button type="button" class="sail-btn xs" id="btn-add-photo-url">+ Add URL</button>
          </div>
          <div>
            <label class="sail-calc-label">Rate Sheet PDF URL</label>
            <input type="text" id="edit-rate-pdf" class="sail-calc-input" value="${attr(veh.ratePdf || '')}" placeholder="./assets/...">
          </div>
        </div>

        <div class="row between" style="align-items:center;padding-top:10px;border-top:1px solid var(--sail-line-soft)">
          <button type="button" class="sail-btn" data-close>Cancel</button>
          <button type="submit" class="sail-btn primary" style="font-weight:600">✓ Save Changes to Database</button>
        </div>
      </form>
    `,
    onMount: (box) => {
      const transfersContainer = box.querySelector('#edit-transfers-list');
      const photosContainer = box.querySelector('#edit-photos-grid');
      renderTransfersList(transfersContainer);
      renderPhotosGrid(photosContainer);

      if (focusSection === 'photos') {
        setTimeout(() => box.querySelector('#edit-photos-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
      }

      box.querySelector('#btn-add-transfer-route')?.addEventListener('click', () => {
        workingTransfers.push({ key: `route_${Date.now()}`, label: 'Malpensa (MXP) ⇄ Como', net: '' });
        renderTransfersList(transfersContainer);
      });

      box.querySelector('#edit-photo-upload')?.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        toast(`Processing ${files.length} image(s)...`);
        for (const f of files) {
          try {
            const ph = await processUploadedImageFile(f, veh.id);
            workingPhotos.push(ph);
          } catch (err) {
            toast(`Failed to add ${f.name}: ${err.message}`);
          }
        }
        renderPhotosGrid(photosContainer);
        e.target.value = '';
      });

      box.querySelector('#btn-add-photo-url')?.addEventListener('click', () => {
        const urlInp = box.querySelector('#edit-photo-url');
        const url = (urlInp?.value || '').trim();
        if (!url) return;
        workingPhotos.push({
          src: url,
          file: url.split('/').pop() || 'image.jpg',
          title: veh.vehicleModel || 'Vehicle Photo',
          caption: `${veh.partnerName || ''} · Added ${new Date().toLocaleDateString()}`
        });
        urlInp.value = '';
        renderPhotosGrid(photosContainer);
      });

      box.querySelector('#form-edit-fleet-vehicle')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nextTransfers = {};
        workingTransfers.forEach((tr, i) => {
          const netVal = Number(tr.net);
          if (tr.label.trim() && netVal > 0) {
            const key = tr.key || `route_${i}_${Date.now()}`;
            nextTransfers[key] = { label: tr.label.trim(), net: netVal };
          }
        });

        const s4 = Number(box.querySelector('#edit-standby-4h').value);
        const s8 = Number(box.querySelector('#edit-standby-8h').value);
        const exH = Number(box.querySelector('#edit-standby-exh').value);
        const exW = Number(box.querySelector('#edit-standby-exw').value);
        const nextStandby = { ...(veh.standby || {}) };
        if (s4 > 0) nextStandby.dispo_4h = { label: veh.standby?.dispo_4h?.label || 'Disposizione 4h', net: s4 };
        else delete nextStandby.dispo_4h;
        if (s8 > 0) nextStandby.dispo_8h = { label: veh.standby?.dispo_8h?.label || 'Disposizione 8h', net: s8 };
        else delete nextStandby.dispo_8h;
        if (exH > 0) nextStandby.extra_hour = { label: veh.standby?.extra_hour?.label || 'Ore Extra', net: exH };
        else delete nextStandby.extra_hour;
        if (exW > 0) nextStandby.extra_wait = { label: veh.standby?.extra_wait?.label || 'Attesa extra', net: exW };
        else delete nextStandby.extra_wait;

        await updateFleetVehicle(veh.id, {
          vehicleModel: box.querySelector('#edit-veh-model').value.trim(),
          pax: Number(box.querySelector('#edit-veh-pax').value) || 8,
          partnerName: box.querySelector('#edit-veh-partner').value.trim(),
          baseCity: box.querySelector('#edit-veh-city').value.trim(),
          contactPerson: box.querySelector('#edit-veh-contact').value.trim(),
          email: box.querySelector('#edit-veh-email').value.trim(),
          phone: box.querySelector('#edit-veh-phone').value.trim(),
          tier: box.querySelector('#edit-veh-tier').value,
          status: box.querySelector('#edit-veh-status').value,
          website: box.querySelector('#edit-veh-website').value.trim(),
          coachbuilder: box.querySelector('#edit-veh-coachbuilder').value.trim(),
          tierSpec: box.querySelector('#edit-veh-specs').value.trim(),
          transfers: Object.keys(nextTransfers).length > 0 ? nextTransfers : null,
          standby: Object.keys(nextStandby).length > 0 ? nextStandby : null,
          photos: workingPhotos,
          ratePdf: box.querySelector('#edit-rate-pdf').value.trim() || null
        });

        box.querySelector('[data-close]')?.click();
        render(el);
        toast(`Saved "${box.querySelector('#edit-veh-model').value.trim()}" to database`);
      });
    }
  });
}

function openArchiveConfirmModal(el, veh) {
  dialog({
    title: 'Confirm Delete to Backup',
    body: `
      <div style="display:flex;flex-direction:column;gap:12px;padding:4px 0">
        <div style="font-size:13.5px;color:var(--sail-ink);line-height:1.45">
          Are you sure you want to remove <strong>${esc(veh.vehicleModel)}</strong> (${esc(veh.partnerName)}) from the main table?
        </div>
        <div style="font-size:12.5px;color:var(--sail-muted);background:#F8FAFC;border:1px solid var(--sail-line);border-radius:6px;padding:10px">
          It will no longer appear in the main Fleet &amp; Rate Ledger or Trip Calculator, and will be moved safely to <strong>Backup</strong> where you can restore it anytime.
        </div>
        <div class="row between" style="padding-top:8px;border-top:1px solid var(--sail-line-soft)">
          <button type="button" class="sail-btn" data-close>Cancel</button>
          <button type="button" class="sail-btn" id="btn-confirm-archive-veh" style="background:#DC2626;color:#FFF;border-color:#DC2626;font-weight:600">
            Yes, Remove &amp; Move to Backup
          </button>
        </div>
      </div>
    `,
    onMount: (box) => {
      box.querySelector('#btn-confirm-archive-veh')?.addEventListener('click', async () => {
        await archiveFleetVehicle(veh.id);
        box.querySelector('[data-close]')?.click();
        render(el);
        toast(`"${veh.vehicleModel}" moved to Backup`);
      });
    }
  });
}

function openBackupArchiveModal(el) {
  dialog({
    wide: true,
    title: `Backup / Archived Providers & Vehicles (${ARCHIVED_FLEET_ROWS.length})`,
    body: `<div id="sail-backup-list-root"></div>`,
    onMount: (box) => {
      const root = box.querySelector('#sail-backup-list-root');
      const paintList = () => {
        if (!ARCHIVED_FLEET_ROWS.length) {
          root.innerHTML = `
            <div style="padding:28px;text-align:center;color:var(--sail-muted);font-size:13px">
              Backup is empty. Any provider or vehicle you delete from the main table will appear here.
            </div>
          `;
          return;
        }
        root.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:8px;max-height:60vh;overflow-y:auto">
            ${ARCHIVED_FLEET_ROWS.map((item) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid var(--sail-line);border-radius:6px;background:#F8FAFC">
                <div>
                  <div style="font-weight:600;color:var(--sail-ink);font-size:13px">${esc(item.vehicleModel)} (${esc(item.paxLabel || `${item.pax} pax`)})</div>
                  <div style="font-size:12px;color:var(--sail-muted)">${esc(item.partnerName)} · ${esc(item.baseCity || '')}</div>
                </div>
                <button type="button" class="sail-btn xs primary" data-restore-veh="${attr(item.id)}">
                  ↩ Restore to Main Table
                </button>
              </div>
            `).join('')}
          </div>
        `;
        root.querySelectorAll('[data-restore-veh]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const restored = await restoreFleetVehicle(btn.dataset.restoreVeh);
            if (restored) {
              toast(`Restored "${restored.vehicleModel}" to main table`);
              render(el);
              paintList();
            }
          });
        });
      };
      paintList();
    }
  });
}
