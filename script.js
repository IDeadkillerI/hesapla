'use strict';
const $ = id => document.getElementById(id);

/* =========================================================
 * BULUT MİMARİSİ
 * Tüm kalıcı veriler Firebase Realtime Database üzerinde tutulur.
 * Yerel dosya veya tarayıcı hafızası kullanılmaz.
 * Veri yolu: printcost/{params|filamentStock|filamentPurchases|products|sales|costHistory}
 * ========================================================= */
const CLOUD_ROOT = 'printcost';

// Sol menüdeki her seçenek ayrı bir sayfa görünümü açar.
function showPage(pageId) {
  document.querySelectorAll('.page-section').forEach(section => {
    section.classList.toggle('active', section.id === pageId);
  });
  document.querySelectorAll('.sidebar nav a[data-page]').forEach(link => {
    const active = link.dataset.page === pageId;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  // Üst özet kartları (ürün çeşidi, hazır mamul, üretim maliyeti, net kâr) yalnızca Ürünler & Maliyetler sayfasında görünür.
  const dashboard = document.getElementById('dashboard');
  if (dashboard) dashboard.style.display = pageId === 'production' ? '' : 'none';
  // Sağ üstteki "Ürün ekle" (üret) düğmesi yalnızca ana sayfada görünür.
  const topActions = document.querySelector('.top-actions');
  if (topActions) topActions.style.display = pageId === 'production' ? '' : 'none';
  const target = document.getElementById(pageId);
  if (target) target.scrollIntoView({behavior:'smooth', block:'start'});
  // Sayfaya her girişte grafikler sıfırdan dolar.
  if (pageId === 'analysis' && typeof playCostChart === 'function') playCostChart(true);
  requestAnimationFrame(syncSlidingPills);
  if (pageId === 'maintenance' && typeof playPriceBars === 'function') playPriceBars(true);
  if (pageId === 'sales' && typeof playSalesChart === 'function') playSalesChart(true);
  // Mobilde üst menü sabit ve yatay kaydırılabilir; etkin sekmeyi görünür alanın ortasına getir.
  const activeLink = document.querySelector('.sidebar nav a.active');
  const navEl = activeLink && activeLink.parentElement;
  if (navEl && navEl.scrollWidth > navEl.clientWidth + 1) {
    const a = activeLink.getBoundingClientRect(), n = navEl.getBoundingClientRect();
    const left = navEl.scrollLeft + (a.left - n.left) - (n.width - a.width) / 2;
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    navEl.scrollTo({ left: Math.max(0, left), behavior: reduce ? 'auto' : 'smooth' });
  }
}
document.querySelectorAll('.sidebar nav a[data-page]').forEach(link => {
  link.addEventListener('click', event => {
    event.preventDefault();
    showPage(link.dataset.page);
    history.replaceState(null, '', `#${link.dataset.page}`);
  });
});

const inputIds = ['filamentPrice','standGrams','lighterCost','targetUnits','wasteRate','printerPower','energyPrice','printerPrice','printerLifeHours','wearCost'];
const stockInputIds = ['minStockKg'];
const defaults = {
  filamentPrice:700, standGrams:210, lighterCost:400, targetUnits:48,
  wasteRate:8, printerPower:120, energyPrice:2.6, printerPrice:18000, printerLifeHours:5000, wearCost:1.5,
  filamentStockKg:0, minStockKg:2
};
const clone = value => JSON.parse(JSON.stringify(value));
/* ---------- Katalog sistemi: sabitler ve durum ----------
 * Her katalog kendi parametrelerini taşır: printcost/catalogs/{id} →
 * { name, createdAt, params:{...}, hidden:{anahtar:true}, custom:{id:{name,unit,value,addToCost}} }
 * Ürünler catalogId ile bir kataloğa bağlanır. catalogId'si olmayan eski ürünler
 * "Çakmak Kılıfı" kataloğunda sayılır. Bir katalogdaki değişiklik diğerini etkilemez. */
const DEFAULT_CATALOG_ID = 'cakmak-kilifi';
const DEFAULT_CATALOG_NAME = 'Çakmak Kılıfı';
const PARAM_META = {
  filamentPrice:{label:'1 kg filament fiyatı', short:'Filament fiyatı', unit:'TL / kg', suffix:'₺', min:0.01, max:1000000, step:0.01},
  standGrams:{label:'Stand gramı', short:'Stand gramı', unit:'g', suffix:'g', min:0, max:100000, step:0.1},
  lighterCost:{label:'Çakmak paket / toplu maliyeti', short:'Çakmak maliyeti', unit:'TL', suffix:'₺', min:0, max:1000000, step:0.01},
  targetUnits:{label:'Hedef üretim / çakmak adedi', short:'Hedef adet', unit:'adet', suffix:'adet', min:1, max:100000, step:1},
  wasteRate:{label:'Fire / başarısız baskı oranı', short:'Fire oranı', unit:'%', suffix:'%', min:0, max:90, step:0.5},
  printerPower:{label:'Yazıcı ortalama gücü', short:'Yazıcı gücü', unit:'Watt', suffix:'W', min:0.01, max:100000, step:1},
  energyPrice:{label:'Elektrik birim fiyatı', short:'Elektrik fiyatı', unit:'TL / kWh', suffix:'₺', min:0.01, max:10000, step:0.01},
  printerPrice:{label:'Yazıcı / donanım bedeli', short:'Yazıcı bedeli', unit:'TL', suffix:'₺', min:0, max:100000000, step:1},
  printerLifeHours:{label:'Beklenen çalışma ömrü', short:'Çalışma ömrü', unit:'saat', suffix:'sa', min:1, max:1000000, step:1},
  wearCost:{label:'Bakım & yedek parça fonu', short:'Bakım fonu', unit:'nozzle, PTFE, PEI, fan · TL / saat', suffix:'₺', min:0, max:10000, step:0.01}
};
const PARAM_GROUPS = [
  {title:'Temel parametreler', keys:['filamentPrice','standGrams','lighterCost','targetUnits']},
  {title:'Enerji, amortisman, aşınma ve fire', keys:['wasteRate','printerPower','energyPrice','printerPrice','printerLifeHours','wearCost']}
];
let catalogs = {};
let catalogsLoaded = false;
let catalogsRef = null;
let catalogSeeding = false;
let catalogParamsInit = false;
let productCatalogsMigrated = false;
let paramPanelSig = '';
let activeCatalogId = (() => { try { return localStorage.getItem('pc_catalog') || DEFAULT_CATALOG_ID; } catch (e) { return DEFAULT_CATALOG_ID; } })();
let state = {...clone(defaults), products: []};
let sales = [];
// Ürün maliyet tablosu sıralaması: düğme her basışta modlar arasında döner.
let productSortMode = 'default';
// Kapatılan uyarı bandının hangi kayıt kümesi için kapatıldığı; veri değişince yeniden açılır.
let cariAlertDismissedSig = '';
let costHistory = [];
// Üretim kayıtları (printcost/productionLogs). Satıştan bağımsız üretim hareketleri.
let productionLogs = [];
// Renk adı → depodaki kilogram. Ayrı bir bulut düğümünde (printcost/filamentStock) tutulur.
let filamentStock = {};
let filamentStockLoaded = false;
let legacyStockChecked = false;
let detailProductId = null;
let lastCommittedParams = clone(defaults);
const dirtyParamKeys = new Set();
let cloudReady = false;
let firebaseConnected = false;
let paramsInitialized = false;
let db = null;
let rootRef = null;
let paramsRef = null;
let productsRef = null;
let salesRef = null;
let historyRef = null;
let filamentStockRef = null;
let maintenanceFundRef = null;
let maintenanceLogsRef = null;
let productionLogsRef = null;
let filamentPurchasesRef = null;
let wasteLogsRef = null;
let readyPackagesRef = null;
// Hazır paketler (printcost/readyPackages): adı olan, tekrar kullanılabilir ürün listeleri.
let readyPackages = [];
// Filament alımları (printcost/filamentPurchases): her alım bir gider kaydıdır.
let filamentPurchases = [];
// Atık filament / hatalı baskı kayıtları (printcost/wasteLogs): gram stoğu düşer,
// hesaplanan maliyet net gelirden düşülür. Kayıtlar düzeltilebilir ve geri alınabilir.
let wasteLogs = [];
let wasteEditingId = null;
let wasteAmortManual = false;
let presenceRef = null;
// Bakım & gider fonu (printcost/maintenanceFund) ve gerçek masraf kayıtları.
let maintenanceFund = {balance:0, totalAccrued:0, totalSpent:0, updatedAt:0};
let maintenanceLogs = [];
// Filament stok girişleri: renk → {kg, totalWeightGrams, weightedAveragePricePerKg}.
// Eski kayıtlarda değer düz bir sayı (kg) olabilir; normalizeStockEntry geriye dönük uyumluluk sağlar.
const selectedProducts = new Set(), selectedSales = new Set();
const pendingDeletes = new Map();
let hiddenSince = 0;

/* ---------- Firebase başlatma ve canlı dinleyiciler ---------- */
function setCloudStatus(mode, text, sub) {
  const note = $('cloudNote');
  if (note) note.dataset.status = mode;
  const textEl = $('cloudStatusText');
  if (textEl) textEl.textContent = text;
  const subEl = $('cloudStatusSub');
  if (subEl && sub) subEl.textContent = sub;
}
function cloudError(error, action) {
  console.error(action, error);
  toast(`Bulut işlemi başarısız: ${action}`);
}
function initFirebase() {
  const cfg = window.FIREBASE_CONFIG;
  const missing = !cfg || !cfg.apiKey || !cfg.databaseURL
    || String(cfg.apiKey).includes('YOUR_') || String(cfg.databaseURL).includes('YOUR_');
  if (missing) {
    setCloudStatus('error', 'Firebase yapılandırması bekleniyor', 'firebase-config.js dosyasına proje bilgilerini gir.');
    const banner = $('cloudBanner');
    if (banner) banner.hidden = false;
    authUnavailable('Firebase yapılandırması eksik. firebase-config.js dosyasını doldur.');
    return;
  }
  if (typeof firebase === 'undefined') {
    setCloudStatus('error', 'Firebase SDK yüklenemedi', 'İnternet bağlantısını kontrol edip sayfayı yenile.');
    toast('Firebase SDK yüklenemedi. İnternet bağlantısını kontrol et.');
    authUnavailable('Firebase SDK yüklenemedi. İnternet bağlantını kontrol edip sayfayı yenile.');
    return;
  }
  try {
    firebase.initializeApp(cfg);
    db = firebase.database();
    // Firebase Realtime Database Web SDK, sekme açıkken yerel write-queue ve otomatik retry sağlar.
    // Android/iOS'a özgü setPersistenceEnabled() Web SDK'da bulunmadığından çağrılmaz.
    rootRef = db.ref(CLOUD_ROOT);
    paramsRef = rootRef.child('params');
    catalogsRef = rootRef.child('catalogs');
    productsRef = rootRef.child('products');
    salesRef = rootRef.child('sales');
    historyRef = rootRef.child('costHistory');
    filamentStockRef = rootRef.child('filamentStock');
    maintenanceFundRef = rootRef.child('maintenanceFund');
    maintenanceLogsRef = rootRef.child('maintenanceLogs');
    productionLogsRef = rootRef.child('productionLogs');
    filamentPurchasesRef = rootRef.child('filamentPurchases');
    wasteLogsRef = rootRef.child('wasteLogs');
    readyPackagesRef = rootRef.child('readyPackages');
    presenceRef = rootRef.child('system/presence');
    cloudReady = true;
    const banner = $('cloudBanner');
    if (banner) banner.hidden = true;
    initAuth();   // dinleyiciler yalnızca başarılı girişten sonra bağlanır
  } catch (error) {
    cloudReady = false;
    authUnavailable('Firebase başlatılamadı. Yapılandırma değerlerini kontrol et.');
    setCloudStatus('error', 'Firebase başlatılamadı', 'Yapılandırma değerlerini kontrol et.');
    cloudError(error, 'Firebase başlatma');
  }
}
function attachCloudListeners() {
  db.ref('.info/connected').on('value', snap => {
    const connected = snap.val() === true;
    firebaseConnected = connected;
    setCloudStatus(
      connected ? 'online' : 'offline',
      connected ? 'Bulut bağlı · veriler Firebase’de' : 'Bağlantı kuruluyor…',
      connected ? 'Bulut bağlı; bekleyen sekme içi yazmalar eşitleniyor.' : 'Bağlantı yok; sekme açık kaldığı sürece yazmalar kuyruklanır.'
    );
  }, error => cloudError(error, 'bağlantı durumu'));

  // Maliyet parametreleri: her değişiklik anında buluta yazılır, onValue ile geri okunur.
  paramsRef.on('value', snap => {
    if (!snap.exists()) {
      paramsRef.set(clone(defaults)).catch(error => cloudError(error, 'varsayılan parametreler'));
      return;
    }
    const remote = snap.val() || {};
    [...stockInputIds, 'filamentStockKg'].forEach(key => {
      const value = Number(remote[key]);
      const safe = Number.isFinite(value) ? value : defaults[key];
      const el = $(key);
      // Kullanıcının henüz buluta yazmadığı yerel değer, gelen yankıyla ezilmez.
      if (dirtyParamKeys.has(key)) {
        state[key] = num(key);
        return;
      }
      state[key] = safe;
      if (el && document.activeElement !== el && String(el.value) !== String(safe)) el.value = safe;
    });
    if (!paramsInitialized) {
      lastCommittedParams = clone(params());
      paramsInitialized = true;
      if ($('stockAddPrice')) $('stockAddPrice').value = state.filamentPrice;
    }
    maybeMigrateLegacyStock();
    renderProducts();
    renderSales();
    renderInventory();
  }, error => {
    setCloudStatus('error', 'Bulut okunamadı', 'Realtime Database kurallarını kontrol et.');
    cloudError(error, 'parametreleri okuma');
  });

  // Kataloglar: her katalog kendi parametrelerini taşır; aktif katalog ekrandaki paneli besler.
  catalogsRef.on('value', snap => {
    const value = snap.val();
    if (!value) { seedDefaultCatalog(); return; }
    catalogs = Object.fromEntries(Object.entries(value).map(([id, c]) => [id, {...c, id}]));
    catalogsLoaded = true;
    const previous = activeCatalogId;
    if (!catalogs[activeCatalogId]) activeCatalogId = catalogs[DEFAULT_CATALOG_ID] ? DEFAULT_CATALOG_ID : Object.keys(catalogs)[0];
    const switched = previous !== activeCatalogId || !catalogParamsInit;
    if (switched) dirtyParamKeys.clear();
    renderParamPanel(switched);
    if (switched) {
      lastCommittedParams = clone(params());
      catalogParamsInit = true;
      if ($('stockAddPrice')) $('stockAddPrice').value = state.filamentPrice;
    } else {
      inputIds.forEach(key => { if (!dirtyParamKeys.has(key)) lastCommittedParams[key] = state[key]; });
    }
    migrateProductCatalogs();
    renderCatalogBar(); renderProducts(); renderSales(); renderInventory();
  }, error => cloudError(error, 'katalogları okuma'));

  // Ürünler: push anahtarı ürün kimliği olarak kullanılır.
  productsRef.on('value', snap => {
    const value = snap.val() || {};
    state.products = Object.entries(value)
      .filter(([id]) => !pendingDeletes.has(`product:${id}`))
      // ÖNEMLİ: id en son yazılır. Eski yedeklerden gelen kayıtlarda kaydın içinde
      // bulunan "id" alanı Firebase anahtarını ezerse üretim/satış işlemleri yanlış
      // anahtarla arama yapar. Böylece yerel id her zaman gerçek bulut anahtarıdır.
      .map(([id, product]) => ({...product, id}))
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    migrateProductCatalogs();
    renderCatalogBar();
    renderProducts();
    renderSales();
  }, error => cloudError(error, 'ürünleri okuma'));

  // Satışlar
  salesRef.on('value', snap => {
    const value = snap.val() || {};
    sales = Object.entries(value).filter(([id]) => !pendingDeletes.has(`sale:${id}`)).map(([id, record]) => ({id, ...record}));
    renderSales();
    refreshCariAlerts();
  }, error => cloudError(error, 'satışları okuma'));

  // Hazır paketler
  if (readyPackagesRef) readyPackagesRef.on('value', snap => {
    const value = snap.val() || {};
    readyPackages = Object.entries(value)
      .map(([id, pkg]) => ({id, ...pkg}))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'tr'));
    renderReadyPackages();
  }, error => cloudError(error, 'hazır paketleri okuma'));

  // Maliyet / fiyat geçmişi
  historyRef.on('value', snap => {
    const value = snap.val() || {};
    costHistory = Object.entries(value).map(([id, entry]) => ({id, ...entry}));
    renderCostHistory();
    renderInventory();
  }, error => cloudError(error, 'fiyat geçmişini okuma'));

  // Renk bazlı filament stoğu: her renk ayrı anahtar olarak tutulur (kg).
  filamentStockRef.on('value', snap => {
    filamentStock = snap.val() || {};
    filamentStockLoaded = true;
    maybeMigrateLegacyStock();
    renderProducts();
    renderInventory();
  }, error => cloudError(error, 'filament stoğunu okuma'));

  // Bakım fonu havuzu: satışlardan biriken teorik pay.
  maintenanceFundRef.on('value', snap => {
    const value = snap.val() || {};
    maintenanceFund = {
      balance: Number(value.balance) || 0,
      totalAccrued: Number(value.totalAccrued) || 0,
      totalSpent: Number(value.totalSpent) || 0,
      updatedAt: Number(value.updatedAt) || 0
    };
    renderMaintenance();
  }, error => cloudError(error, 'bakım fonunu okuma'));

  // Gerçek bakım masrafları.
  maintenanceLogsRef.on('value', snap => {
    const value = snap.val() || {};
    maintenanceLogs = Object.entries(value)
      .map(([id, log]) => ({id, ...log}))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    renderMaintenance();
  }, error => cloudError(error, 'bakım masraflarını okuma'));

  // Üretim kayıtları: hangi üründen kaç adet üretildiği ve tüketilen renk gramları.
  if (productionLogsRef) productionLogsRef.on('value', snap => {
    const value = snap.val() || {};
    productionLogs = Object.entries(value)
      .map(([id, log]) => ({id, ...log}))
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    renderProducts();   // maliyet kartları ve analiz, üretim kayıtlarından hesaplanır
    if ($('productDetailModal') && !$('productDetailModal').hidden) renderProductDetail();
  }, error => cloudError(error, 'üretim kayıtlarını okuma'));

  // Filament alım giderleri.
  filamentPurchasesRef.on('value', snap => {
    const value = snap.val() || {};
    filamentPurchases = Object.entries(value)
      .map(([id, p]) => ({id, ...p}))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    renderPurchases();
    renderSales();
  }, error => cloudError(error, 'filament alımlarını okuma'));

  // Atık filament / hatalı baskı kayıtları.
  if (wasteLogsRef) wasteLogsRef.on('value', snap => {
    const value = snap.val() || {};
    wasteLogs = Object.entries(value)
      .map(([id, log]) => ({id, ...log}))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    renderWaste();
    renderSales();
  }, error => cloudError(error, 'atık kayıtlarını okuma'));

  // onDisconnect: sekme kapanınca/bağlantı kopunca oturum "offline" işaretlenir.
  // Bu düğüm yalnızca bağlantı sağlığı göstergesidir; stok/satış verisini etkilemez.
  if (presenceRef) {
    const sessionId = Math.random().toString(36).slice(2, 10);
    const onlinePayload = {state:'online', sessionId, at: Date.now()};
    presenceRef.child(sessionId).onDisconnect().remove();
    presenceRef.child(sessionId).set(onlinePayload).catch(() => {});
    window.addEventListener('beforeunload', () => { presenceRef.child(sessionId).remove().catch(() => {}); });
  }

  // navigator.onLine tabanlı çevrimdışı uyarısı (Firebase .info/connected tamamlayıcısı).
  window.addEventListener('offline', () => {
    setCloudStatus('offline', 'İnternet bağlantısı yok', 'Stoklu satışlar bağlantı gelene kadar güvenlik için engellenir.');
    toast('İnternet bağlantısı kesildi. Stoklu satışlar bağlantı gelene kadar bekletilecek.', 'warning');
  });
  window.addEventListener('online', () => {
    setCloudStatus('connecting', 'Bağlantı yeniden kuruluyor…', 'Bekleyen yazmalar eşitleniyor.');
    toast('İnternet bağlantısı geri geldi; bulut yeniden eşitleniyor.', 'info');
  });
  if (navigator.onLine === false) {
    setCloudStatus('offline', 'İnternet bağlantısı yok', 'Stoklu satışlar bağlantı gelene kadar engellenir.');
  }
}

/* ---------- Ağırlıklı ortalama maliyet (WACC) yardımcıları ----------
   Yeni stok kayıtları {kg, totalWeightGrams, weightedAveragePricePerKg} nesnesidir.
   Eski kayıtlar düz sayı (kg) olduğundan okurken normalize edilir; böylece veri
   yapısı değişse bile mevcut Firebase verisi bozulmadan çalışmaya devam eder. */
function normalizeStockEntry(raw) {
  if (raw && typeof raw === 'object') {
    const legacyKg = Math.max(0, Number(raw.kg) || 0);
    const grams = Math.max(0, Number(raw.totalWeightGrams) || legacyKg * 1000);
    const price = Number(raw.weightedAveragePricePerKg);
    return {
      kg: grams / 1000,
      totalWeightGrams: grams,
      weightedAveragePricePerKg: Number.isFinite(price) && price > 0 ? price : null
    };
  }
  const kg = Math.max(0, Number(raw) || 0);
  return {kg, totalWeightGrams:kg * 1000, weightedAveragePricePerKg:null};
}
function stockKgOf(color) { return normalizeStockEntry(filamentStock[color]).kg; }
// Bir rengin ağırlıklı ortalama fiyatı; kayıt yoksa genel filament fiyatına düşer.
function colorAveragePrice(color, fallback) {
  const entry = normalizeStockEntry(filamentStock[color]);
  return entry.weightedAveragePricePerKg ?? (Number(fallback) || 0);
}
const round3 = value => Math.round((Number(value) || 0) * 1000) / 1000;
const round2 = value => Math.round((Number(value) || 0) * 100) / 100;
const round4 = value => Math.round((Number(value) || 0) * 10000) / 10000;

// Eski tek değerli filamentStockKg kaydı varsa "Genel" rengine taşınır.
function maybeMigrateLegacyStock() {
  if (legacyStockChecked || !filamentStockLoaded || !paramsInitialized) return;
  legacyStockChecked = true;
  const legacyKg = Math.max(0, Number(state.filamentStockKg) || 0);
  if (!Object.keys(filamentStock).length && legacyKg > 0 && cloudReady) {
    filamentStockRef.child('Genel').set(legacyKg)
      .then(() => toast('Eski tek renk stok kaydı "Genel" rengine taşındı.'))
      .catch(error => cloudError(error, 'eski stok taşıma'));
  }
}

/* ---------- Yazma yardımcıları ---------- */
const pendingParamWrites = {};
const pendingParamScopes = {};
let paramWriteTimer = null;
function pendingWriteCount() { return Object.keys(pendingParamWrites).length; }
// Maliyet parametreleri aktif kataloğa, stok eşiği gibi genel ayarlar eski params düğümüne yazılır.
function queueParamWrite(key, value) {
  if (!cloudReady) return;
  pendingParamWrites[key] = value;
  pendingParamScopes[key] = (stockInputIds.includes(key) || key === 'filamentStockKg') ? null : activeCatalogId;
  clearTimeout(paramWriteTimer);
  paramWriteTimer = setTimeout(flushParamWrites, 350);
}
function flushParamWrites() {
  clearTimeout(paramWriteTimer);
  const payload = {...pendingParamWrites}, scopes = {...pendingParamScopes};
  Object.keys(pendingParamWrites).forEach(key => { delete pendingParamWrites[key]; delete pendingParamScopes[key]; });
  if (!cloudReady) return;
  const groups = {};
  Object.entries(payload).forEach(([key, value]) => {
    const scope = scopes[key] || '__legacy';
    (groups[scope] = groups[scope] || {})[key] = value;
  });
  Object.entries(groups).forEach(([scope, data]) => {
    const ref = scope === '__legacy' ? paramsRef : catalogsRef.child(scope).child('params');
    ref.update(data).catch(error => cloudError(error, 'parametreleri kaydetme'));
  });
}
function writeProductItem(id, fields) {
  if (!cloudReady || !id) return;
  return productsRef.child(id).update(fields).catch(error => cloudError(error, 'ürünü güncelleme'));
}
function writeColorStock(color, kg) {
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan stok kaydedilemez.'); return Promise.reject(new Error('offline')); }
  const safe = Math.max(0, Number(kg) || 0);
  const existing = normalizeStockEntry(filamentStock[color]);
  // Miktar elle düzenlense de ağırlıklı ortalama fiyat korunur; eski düz sayı
  // kayıtlarında fiyat bilinmediği için güncel parametre fiyatı baz alınır.
  const payload = {
    kg: round3(safe),
    totalWeightGrams: Math.round(safe * 1000),
    weightedAveragePricePerKg: existing.weightedAveragePricePerKg ?? params().filamentPrice,
    updatedAt: Date.now()
  };
  return filamentStockRef.child(color).set(payload)
    .catch(error => { cloudError(error, 'renk stoğu'); throw error; });
}
function deleteColorStock(color) {
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan stok silinemez.'); return; }
  filamentStockRef.child(color).remove().catch(error => cloudError(error, 'renk stoğu silme'));
}

/* ---------- Kurumsal veri doğrulama, stok kilidi ve geri alma ---------- */
function parseStrictNumber(value, {min=0, max=Number.MAX_SAFE_INTEGER, integer=false}={}) {
  const raw = String(value ?? '').trim().replace(',', '.');
  if (!raw) return {ok:false, reason:'Boş değer'};
  // Yalnızca ondalık / bilimsel gösterim kabul edilir; "12abc" gibi değerler sessizce sayıya çevrilmez.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return {ok:false, reason:'Geçersiz sayısal biçim'};
  const number = Number(raw);
  if (!Number.isFinite(number)) return {ok:false, reason:'Geçersiz sayısal değer'};
  if (number < min) return {ok:false, reason:`Değer en az ${min} olmalı`};
  if (number > max) return {ok:false, reason:`Değer en fazla ${max} olabilir`};
  if (integer && !Number.isInteger(number)) return {ok:false, reason:'Tam sayı girilmeli'};
  return {ok:true, value:number};
}
function numericFieldLabel(el) {
  return el.getAttribute('aria-label')
    || el.closest('label')?.querySelector('span')?.textContent?.trim()
    || el.closest('label')?.innerText?.trim()
    || el.id
    || 'Sayısal alan';
}
function validateNumericElement(el, {silent=false}={}) {
  if (!el || el.type !== 'number') return true;
  const min = el.min === '' ? 0 : Number(el.min);
  const max = el.max === '' ? Number.MAX_SAFE_INTEGER : Number(el.max);
  const integer = el.step === '1';
  const parsed = parseStrictNumber(el.value, {min:Number.isFinite(min)?min:0,max:Number.isFinite(max)?max:Number.MAX_SAFE_INTEGER,integer});
  if (!parsed.ok) {
    el.setCustomValidity(parsed.reason);
    el.setAttribute('aria-invalid','true');
    el.classList.add('is-invalid');
    if (!silent) toast(`${numericFieldLabel(el)}: ${parsed.reason}.`, 'warning');
    return false;
  }
  el.setCustomValidity(''); el.removeAttribute('aria-invalid'); el.classList.remove('is-invalid');
  return true;
}
// Form gönderimi / hesaplama öncesi merkezi doğrulama.
// Görünür tüm sayısal alanları kontrol eder; hata varsa işlemi durdurur.
function validateFormInputs(scope=document) {
  const problems = [];
  scope.querySelectorAll('input[type="number"]').forEach(el => {
    if (el.disabled || el.readOnly || el.closest('[hidden]')) return;
    const min = el.min === '' ? 0 : Number(el.min);
    const max = el.max === '' ? Number.MAX_SAFE_INTEGER : Number(el.max);
    const integer = el.step === '1';
    const parsed = parseStrictNumber(el.value, {min:Number.isFinite(min)?min:0,max:Number.isFinite(max)?max:Number.MAX_SAFE_INTEGER,integer});
    if (!parsed.ok) {
      el.setCustomValidity(parsed.reason);
      el.setAttribute('aria-invalid','true');
      el.classList.add('is-invalid');
      problems.push({el, reason:parsed.reason});
    }
  });
  // Sıfıra bölme riski taşıyan kritik parametreler için ek güvence.
  [['printerLifeHours','Makine ömrü en az 1 saat olmalı'],['targetUnits','Hedef üretim adedi en az 1 olmalı']].forEach(([id, reason]) => {
    const el = $(id);
    if (!el || el.disabled || el.readOnly || el.closest('[hidden]')) return;
    if (!parseStrictNumber(el.value, {min:1}).ok) {
      el.setCustomValidity(reason);
      el.setAttribute('aria-invalid','true');
      el.classList.add('is-invalid');
      if (!problems.some(problem => problem.el === el)) problems.push({el, reason});
    }
  });
  if (!problems.length) return true;
  const first = problems[0];
  if (first.el.focus) first.el.focus();
  toast(`${numericFieldLabel(first.el)}: ${first.reason}. İşlem durduruldu.`, 'error');
  return false;
}
document.addEventListener('focusout', event => {
  if (event.target?.matches?.('input[type="number"]')) validateNumericElement(event.target);
});
document.addEventListener('input', event => {
  if (event.target?.matches?.('input[type="number"]')) validateNumericElement(event.target,{silent:true});
});
/* =========================================================
 * MAMUL STOK & ÜRETİM MİMARİSİ
 * - Satışlar yalnızca products/{id}/readyStock (hazır mamul adedi) düşer.
 * - Hammadde (renk bazlı filament) yalnızca "Üret" akışında tüketilir.
 * - Üretim: filament kontrolü → renk gramlarını düş → mamul stoğu artır → log yaz.
 * ========================================================= */
function readyStockOf(product) {
  return Math.max(0, Math.floor(Number(product?.readyStock) || 0));
}
function stockGuardMessage() { return 'Yetersiz mamul stok / önce üretim yap'; }
const TX_MAX_ATTEMPTS = 3;
function txRetryDelay(attempt) { return 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 250); }
function txShouldRetry(error) { return !/PERMISSION_DENIED/i.test(String(error?.code || error?.message || '')); }

/**
 * Transaction süresince kök düğüm önbelleğini açık tutar.
 *
 * Firebase Web SDK'da transaction, yolun değeri yerel önbellekte yoksa update
 * fonksiyonunu `null` ile çağırır ve dönen değer `undefined` ise SUNUCUYA HİÇ
 * GİTMEDEN iptal eder (onComplete(null, false)). Uygulama `printcost` kökünü
 * doğrudan dinlemediği için (yalnızca products, sales vb. alt düğümler dinlenir)
 * kök önbelleği boştur; bu yüzden geçerli ürün "bulunamadı" sanılıyordu.
 *
 * Tek seferlik `once()` çözüm değildir: dinleyici kalkınca SDK önbellek düğümünü
 * de siler. Bu yüzden ilk değer gelene kadar bekleyen AKTİF bir dinleyici kurulur
 * ve transaction bitene kadar (release çağrılana kadar) kaldırılmaz.
 *
 * Kullanım: acquireRootCache().then(release => islem().finally(release));
 */
function acquireRootCache() {
  if (!rootRef) return Promise.resolve(() => {});
  return new Promise(resolve => {
    let settled = false, timer = null;
    let release = () => {};
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) { try { rootRef.off('value', handler); } catch (e) { /* yok say */ } }
      resolve(release);
    };
    const handler = () => finish(true);
    release = () => {
      try { rootRef.off('value', handler); } catch (e) { /* yok say */ }
    };
    try {
      rootRef.on('value', handler, error => {
        console.warn('Kök veri senkronizasyonu başarısız; transaction yine de denenecek.', error);
        finish(false);
      });
    } catch (error) {
      console.warn('Kök veri dinleyicisi kurulamadı; transaction yine de denenecek.', error);
      finish(false);
      return;
    }
    // Bağlantı hiç kurulamazsa sonsuza kadar beklememek için güvenlik zaman aşımı.
    timer = setTimeout(() => finish(false), 10000);
    // Transaction beklenmedik şekilde takılırsa dinleyici 30 sn sonra yine bırakılır.
    setTimeout(() => { if (settled) release(); }, 30000);
  });
}

/**
 * Satışı + mamul stok düşümünü + bakım fonu tahakkukunu tek atomik transaction'da birleştirir.
 * requirements: [{productId, name, qty}] — satılan mamul adetleri.
 * Hammadde filament stoğuna bu fonksiyon dokunmaz; o yalnızca handleProduction'da düşer.
 */
function commitSaleWithFinishedStock(record, requirements, maintenanceShare = 0) {
  if (!cloudReady || !rootRef) return Promise.reject(new Error('Bulut bağlantısı kurulmadan satış kaydedilemez.'));
  if (!firebaseConnected || navigator.onLine === false) {
    toast('Bağlantı yok. Mamul stok doğrulamalı satış, stok güvenliği için bağlantı gelene kadar engellendi.', 'warning');
    return Promise.reject(new Error('offline-stock-guard'));
  }
  const saleRef = salesRef.push();
  const share = Math.max(0, Number(maintenanceShare) || 0);
  let shortages = [];

  const runAttempt = attempt => new Promise((resolve, reject) => {
    let shortage = false, duplicate = false;
    shortages = [];
    rootRef.transaction(current => {
      shortage = false; duplicate = false; shortages = [];
      const root = current || {};
      // Ağ hatası sonrası yeniden denemede satış zaten yazıldıysa çift kayıt engellenir.
      if (root.sales && root.sales[saleRef.key]) { duplicate = true; return; }
      const products = {...(root.products || {})};
      for (const req of requirements) {
        // Üretimdekiyle aynı esnek kimlik çözümlemesi: anahtar / normalize anahtar /
        // kayıt içi id / benzersiz ad. Böylece satışta da stok bulunamama hatası oluşmaz.
        const productKey = matchProductKey(products, req.productId, req.name);
        const product = productKey ? products[productKey] : null;
        const available = readyStockOf(product);
        const wanted = Math.max(0, Math.floor(Number(req.qty) || 0));
        if (!productKey || !product || available < wanted) {
          shortage = true;
          shortages.push({ name: req.name || product?.name || 'Ürün', available, qty: wanted });
          return;
        }
        products[productKey] = {...product, readyStock: available - wanted};
      }
      root.products = products;
      root.sales = {...(root.sales || {}), [saleRef.key]: record};
      // Bakım fonu: satışın teorik bakım payı aynı atomik işlemde havuza eklenir.
      if (share > 0) {
        const fund = root.maintenanceFund && typeof root.maintenanceFund === 'object' ? root.maintenanceFund : {};
        root.maintenanceFund = {
          ...fund,
          balance: round2((Number(fund.balance) || 0) + share),
          totalAccrued: round2((Number(fund.totalAccrued) || 0) + share),
          updatedAt: Date.now()
        };
      }
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        cloudError(error, 'mamul stok kontrollü satış');
        toast('Mamul stok güncellenemedi, lütfen tekrar deneyin. Satış kaydedilmedi.', 'error', {title:'Stok senkronizasyonu başarısız'});
        reject(error); return;
      }
      if (!committed) {
        if (duplicate) { resolve(saleRef.key); return; }
        if (shortage) {
          const detail = shortages.map(s => `${s.name}: hazır ${fmt(s.available,0)}, istenen ${fmt(s.qty,0)}`).join(' · ');
          toast(`${stockGuardMessage()}. ${detail}. Satış kaydedilmedi.`, 'warning', {title:'Mamul stok yetersiz'});
          reject(new Error('insufficient-finished-stock')); return;
        }
        // Eşzamanlı çakışma / iptal: üstel geri çekilmeyle yeniden dene.
        if (attempt < TX_MAX_ATTEMPTS - 1) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        toast('Mamul stok güncellenemedi (eşzamanlı çakışma), lütfen tekrar deneyin.', 'error', {title:'Stok senkronizasyonu başarısız'});
        reject(new Error('transaction-aborted')); return;
      }
      resolve(saleRef.key);
    }, false);
  });
  return acquireRootCache().then(release => runAttempt(0).finally(release));
}

/**
 * Satış kaydını siler ve satışın düştüğü mamul stoğu geri yükler (tek transaction).
 * - Tekli satış: productId/qty kadar readyStock artar.
 * - Paket satışı: her kalem için item.qty × paket adedi kadar readyStock artar.
 * - Satışın bakım fonuna aktardığı pay (maintenanceShare) fondan geri düşülür.
 * - Kayıt zaten silinmişse hiçbir şey yapılmaz (çift iade engellenir).
 * - Ürün sonradan silinmişse o kalemin iadesi atlanır, satış yine silinir.
 */
function deleteSaleWithStockRestore(saleId, sale) {
  if (!cloudReady || !rootRef) return Promise.reject(new Error('Bulut bağlantısı kurulmadan satış silinemez.'));
  const restoreList = [];
  if (sale?.type === 'package') {
    const packs = Math.max(1, Math.floor(Number(sale.qty) || 1));
    packageItemsOf(sale).forEach(item => {
      if (item.qty > 0) restoreList.push({productId: item.productId, name: item.name, qty: Math.floor(item.qty * packs)});
    });
  } else {
    const qty = Math.max(0, Math.floor(Number(sale?.qty) || 0));
    if (qty > 0) restoreList.push({productId: sale.productId, name: sale.productName, qty});
  }
  const share = Math.max(0, Number(sale?.maintenanceShare) || 0);

  const runAttempt = attempt => new Promise((resolve, reject) => {
    let missing = false;
    rootRef.transaction(current => {
      missing = false;
      const root = current || {};
      if (!root.sales || !root.sales[saleId]) { missing = true; return; }
      const products = {...(root.products || {})};
      restoreList.forEach(req => {
        const key = matchProductKey(products, req.productId, req.name);
        if (!key) return; // ürün silinmiş: iade edilecek yer yok
        const product = products[key];
        products[key] = {...product, readyStock: readyStockOf(product) + req.qty};
      });
      root.products = products;
      const sales = {...root.sales};
      delete sales[saleId];
      root.sales = sales;
      if (share > 0) {
        const fund = root.maintenanceFund && typeof root.maintenanceFund === 'object' ? root.maintenanceFund : {};
        root.maintenanceFund = {
          ...fund,
          balance: round2((Number(fund.balance) || 0) - share),
          totalAccrued: round2(Math.max(0, (Number(fund.totalAccrued) || 0) - share)),
          updatedAt: Date.now()
        };
      }
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        reject(error); return;
      }
      if (!committed) {
        if (missing) { resolve(false); return; }
        if (attempt < TX_MAX_ATTEMPTS - 1) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        reject(new Error('transaction-aborted')); return;
      }
      resolve(true);
    }, false);
  });
  return acquireRootCache().then(release => runAttempt(0).finally(release));
}

// Üretimde kullanılacak renk tüketimini [{name, grams}] biçimine getirir.
function normalizeColorUsage(colorUsageMap) {
  const list = Array.isArray(colorUsageMap)
    ? colorUsageMap
    : Object.entries(colorUsageMap || {}).map(([name, grams]) => ({name, grams}));
  return list
    .map(row => ({name: sanitizeColorName(row?.name), grams: Math.max(0, Number(row?.grams) || 0)}))
    .filter(row => row.name && row.grams > 0);
}

/**
 * Tek merkezli üretim akışı.
 * handleProduction(productId, quantity, colorUsageMap)
 * colorUsageMap: [{name:'Siyah', grams:1200}] — tüm üretim için toplam gram.
 *
 * Atomik olarak: her rengin filament stoğunu kontrol eder → yeterliyse gramları düşer
 * → ürünün readyStock (mamul) adedini artırır → productionLogs'a kayıt yazar.
 * Yetersiz hammadde varsa hiçbir alan yazılmaz ve işlem reddedilir.
 */
function handleProduction(productId, quantity, colorUsageMap, nameHint) {
  if (!cloudReady || !rootRef) return Promise.reject(new Error('Bulut bağlantısı kurulmadan üretim kaydedilemez.'));
  if (!firebaseConnected || navigator.onLine === false) {
    toast('Bağlantı yok. Hammadde stok kontrolü gerektiren üretim, bağlantı gelene kadar engellendi.', 'warning');
    return Promise.reject(new Error('offline-stock-guard'));
  }
  const qtyParsed = parseStrictNumber(quantity, {min:1, max:100000, integer:true});
  if (!qtyParsed.ok) {
    toast(`Üretim adedi geçersiz: ${qtyParsed.reason}.`, 'warning');
    return Promise.reject(new Error('invalid-quantity'));
  }
  const qty = qtyParsed.value;
  const usage = normalizeColorUsage(colorUsageMap);
  if (!usage.length) {
    toast('Üretim için en az bir renk ve tüketilecek gram gir.', 'warning');
    return Promise.reject(new Error('empty-usage'));
  }
  const logRef = productionLogsRef.push();
  const fallbackPrice = params().filamentPrice;
  // Eşleştirme için ürün adı ipucu: modal, yerel kayıt artık görünmüyorsa bile adı geçirir.
  let productNameHint = String(nameHint || productById(productId)?.name || '');
  // İlk denemede çözülen anahtar kullanılır; bulut anlık görüntüsü eskiyse taze okumayla güncellenir.
  let lookupId = productId;
  let freshLookupDone = false;
  let shortages = [];

  const runAttempt = attempt => new Promise((resolve, reject) => {
    let shortage = false, duplicate = false, missingProduct = false;
    shortages = [];
    rootRef.transaction(current => {
      shortage = false; duplicate = false; missingProduct = false; shortages = [];
      const root = current || {};
      if (root.productionLogs && root.productionLogs[logRef.key]) { duplicate = true; return; }
      const products = {...(root.products || {})};
      // ID'yi esnek çöz: birebir anahtar, normalize anahtar, kayıt içi id veya benzersiz ad.
      const productKey = matchProductKey(products, lookupId, productNameHint)
        || matchProductKey(products, productId, productNameHint);
      const product = productKey ? products[productKey] : null;
      if (!productKey || !product) { shortage = true; missingProduct = true; return; }
      const stock = {...(root.filamentStock || {})};
      for (const use of usage) {
        const raw = stock[use.name];
        const entry = normalizeStockEntry(raw);
        if (entry.totalWeightGrams + 1e-6 < use.grams) {
          shortage = true;
          shortages.push({ name: use.name, needed: use.grams, available: entry.totalWeightGrams });
          return;
        }
        const remainingGrams = Math.max(0, entry.totalWeightGrams - use.grams);
        stock[use.name] = {
          ...(raw && typeof raw === 'object' ? raw : {}),
          kg: round3(remainingGrams / 1000),
          totalWeightGrams: Math.round(remainingGrams),
          weightedAveragePricePerKg: entry.weightedAveragePricePerKg ?? fallbackPrice,
          updatedAt: Date.now()
        };
      }
      root.filamentStock = stock;
      const readyStock = readyStockOf(product) + qty;
      products[productKey] = {...product, readyStock};
      root.products = products;
      root.productionLogs = {
        ...(root.productionLogs || {}),
        [logRef.key]: {
          date: todayISO(),
          productId: productKey,
          productName: product.name || 'İsimsiz ürün',
          qty,
          colors: usage.map(use => ({name: use.name, grams: Math.round(use.grams * 100) / 100})),
          totalGrams: Math.round(usage.reduce((sum, use) => sum + use.grams, 0) * 100) / 100,
          readyStockAfter: readyStock,
          createdAt: Date.now()
        }
      };
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        cloudError(error, 'üretim kaydı');
        toast('Üretim kaydedilemedi, lütfen tekrar deneyin.', 'error', {title:'Stok senkronizasyonu başarısız'});
        reject(error); return;
      }
      if (!committed) {
        if (duplicate) { resolve(logRef.key); return; }
        if (shortage) {
          if (missingProduct) {
            // 1) Yerelde ürün varken bulut anlık görüntüsü henüz ürünleri içermiyorsa
            //    (ilk bağlantı / sekme uyanması) hemen hata vermek yerine kısa bir
            //    gecikmeyle tekrar denenir.
            if (productById(productId) && attempt < TX_MAX_ATTEMPTS - 1) {
              setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
              return;
            }
            // 2) Son çare: ürün anahtarını buluttan taze oku. Yerel liste eski kalmışsa
            //    (ör. başka cihazda yedek geri yükleme / anahtar yenilenmesi) doğru
            //    anahtar bulunup üretim onunla yeniden denenir.
            if (!freshLookupDone && productsRef) {
              freshLookupDone = true;
              console.warn('Üretim: bulut anlık görüntüsünde ürün yok, taze veriyle yeniden deneniyor.', { productId, productNameHint });
              productsRef.once('value').then(snap => {
                const freshProducts = snap.val() || {};
                const freshKey = matchProductKey(freshProducts, productId, productNameHint)
                  || matchProductKey(freshProducts, lookupId, productNameHint);
                if (freshKey) {
                  lookupId = freshKey;
                  if (freshProducts[freshKey]?.name) productNameHint = freshProducts[freshKey].name;
                  runAttempt(0).then(resolve, reject);
                } else {
                  console.warn('Üretim: ürün bulutta da bulunamadı.', { productId, lookups: Object.keys(freshProducts).slice(0, 20) });
                  toast('Ürün bulunamadı. Üretim kaydedilmedi.', 'error');
                  reject(new Error('missing-product'));
                }
              }).catch(error => {
                console.error('üretim ürünü doğrulama', error);
                toast('Ürün bulunamadı. Üretim kaydedilmedi.', 'error');
                reject(new Error('missing-product'));
              });
              return;
            }
            toast('Ürün bulunamadı. Üretim kaydedilmedi.', 'error');
            reject(new Error('missing-product')); return;
          }
          const detail = shortages.map(s => `${s.name}: stok ${fmt(s.available/1000,3)} kg, gereken ${fmt(s.needed/1000,3)} kg`).join(' · ');
          toast(`Yetersiz hammadde. ${detail}. Üretim kaydedilmedi.`, 'error', {title:'Filament stoğu yetersiz'});
          reject(new Error('insufficient-filament')); return;
        }
        if (attempt < TX_MAX_ATTEMPTS - 1) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        toast('Üretim kaydedilemedi (eşzamanlı çakışma), lütfen tekrar deneyin.', 'error', {title:'Stok senkronizasyonu başarısız'});
        reject(new Error('transaction-aborted')); return;
      }
      resolve(logRef.key);
    }, false);
  });
  return acquireRootCache().then(release => runAttempt(0).finally(release));
}

/**
 * Üretimi geri al.
 * Tek transaction'da: üretim kaydını siler → kaydın tükettiği renk gramlarını filament
 * stoğuna geri ekler (ağırlıklı ortalama fiyat korunur) → ürünün hazır mamul adedini
 * üretilen adet kadar düşer. Üretilen adetlerin bir kısmı satıldıysa (mamul stok < adet)
 * işlem reddedilir; çünkü stok negatife düşemez.
 */
function undoProduction(logId) {
  if (!cloudReady || !rootRef) { toast('Bulut bağlantısı kurulmadan üretim geri alınamaz.', 'warning'); return Promise.resolve(false); }
  if (!firebaseConnected || navigator.onLine === false) {
    toast('Bağlantı yok. Stok güvenliği için üretim geri alma bağlantı gelene kadar engellendi.', 'warning');
    return Promise.resolve(false);
  }
  const log = productionLogs.find(item => String(item.id) === String(logId));
  if (!log) { toast('Üretim kaydı bulunamadı.', 'error'); return Promise.resolve(false); }
  const logColors = (Array.isArray(log.colors) ? log.colors : Object.values(log.colors || {}));
  const summary = logColors.map(col => `${col.name} ${fmt(Number(col.grams) || 0, 1)} g`).join(', ');
  return confirmDialog({
    title: 'Üretimi geri al',
    message: `"${log.productName || 'Ürün'}" için ${fmt(Number(log.qty) || 0, 0)} adetlik üretim iptal edilecek. Tüketilen filament (${summary || 'renk kaydı yok'}) stoğa geri eklenir ve mamul stoktan ${fmt(Number(log.qty) || 0, 0)} adet düşülür.`,
    confirmText: 'Geri al', danger: true
  }).then(ok => {
    if (!ok) return false;
    let reason = '';
    const runAttempt = attempt => new Promise((resolve, reject) => {
      reason = '';
      rootRef.transaction(current => {
        reason = '';
        const root = current || {};
        const logs = {...(root.productionLogs || {})};
        const rec = logs[logId];
        if (!rec) { reason = 'missing-log'; return; }
        const qty = Math.max(0, Math.floor(Number(rec.qty) || 0));
        const products = {...(root.products || {})};
        const key = matchProductKey(products, rec.productId, rec.productName);
        if (key) {
          const available = readyStockOf(products[key]);
          if (available < qty) { reason = `sold:${available}:${qty}`; return; }
          products[key] = {...products[key], readyStock: available - qty};
          root.products = products;
        }
        const stock = {...(root.filamentStock || {})};
        const recColors = Array.isArray(rec.colors) ? rec.colors : Object.values(rec.colors || {});
        for (const col of recColors) {
          const name = sanitizeColorName(col?.name);
          const grams = Math.max(0, Number(col?.grams) || 0);
          if (!name || !grams) continue;
          const raw = stock[name];
          const entry = normalizeStockEntry(raw);
          const total = entry.totalWeightGrams + grams;
          stock[name] = {
            ...(raw && typeof raw === 'object' ? raw : {}),
            kg: round3(total / 1000),
            totalWeightGrams: Math.round(total),
            weightedAveragePricePerKg: entry.weightedAveragePricePerKg ?? params().filamentPrice,
            updatedAt: Date.now()
          };
        }
        root.filamentStock = stock;
        delete logs[logId];
        root.productionLogs = logs;
        return root;
      }, (error, committed) => {
        if (error) {
          if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
          reject(error); return;
        }
        if (!committed) {
          if (reason) { resolve(false); return; }
          if (attempt < TX_MAX_ATTEMPTS - 1) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
          reject(new Error('transaction-aborted')); return;
        }
        resolve(true);
      }, false);
    });
    return acquireRootCache().then(release => runAttempt(0).finally(release)).then(done => {
      if (done) {
        toast(`Üretim geri alındı. ${summary ? summary + ' filament stoğa iade edildi.' : ''} Mamul stoktan ${fmt(Number(log.qty) || 0, 0)} adet düşüldü.`, 'success');
        return true;
      }
      if (reason.startsWith('sold:')) {
        const [, available, qty] = reason.split(':');
        toast(`Geri alınamadı: bu üretimden ${qty} adet düşülmesi gerekiyor ama mamul stokta yalnızca ${available} adet var (bir kısmı satılmış olabilir).`, 'error', {title:'Mamul stok yetersiz'});
      } else if (reason === 'missing-log') {
        toast('Bu üretim kaydı zaten geri alınmış veya silinmiş.', 'warning');
      } else {
        toast('Üretim geri alınamadı, lütfen tekrar deneyin.', 'error');
      }
      return false;
    }).catch(error => { cloudError(error, 'üretimi geri alma'); return false; });
  });
}

/* ---------- Filament alım giderleri ---------- */
function purchasesInBounds(bounds) {
  return filamentPurchases.filter(p => {
    if (!bounds || !bounds.start) return true;
    const d = localDate(p.date);
    return d && d >= bounds.start && d < bounds.end;
  });
}
const purchaseTotalOf = p => Number(p.total) || round2((Number(p.kg) || 0) * (Number(p.pricePerKg) || 0));
function renderPurchases() {
  const rowsEl = $('purchaseRows');
  if (!rowsEl) return;
  const total = filamentPurchases.reduce((sum, p) => sum + purchaseTotalOf(p), 0);
  const kg = filamentPurchases.reduce((sum, p) => sum + (Number(p.kg) || 0), 0);
  if ($('purchaseTotalAll')) $('purchaseTotalAll').textContent = money(total);
  if ($('purchaseTotalKg')) $('purchaseTotalKg').textContent = `${fmt(kg, 2)} kg`;
  if ($('purchaseCount')) $('purchaseCount').textContent = `${filamentPurchases.length} alım kaydı`;
  rowsEl.innerHTML = filamentPurchases.map(p => `<tr>
    <td>${esc(p.date || '')}</td><td>${esc(p.color || '')}</td><td>${fmt(Number(p.kg) || 0, 2)} kg</td>
    <td>${money(p.pricePerKg)} / kg</td><td class="profit-negative">−${money(purchaseTotalOf(p))}</td>
    <td><button class="delete-btn" type="button" data-purchase-delete="${esc(p.id)}" title="Alımı geri al" aria-label="Alımı geri al">×</button></td>
  </tr>`).join('');
  if ($('purchaseEmpty')) $('purchaseEmpty').style.display = filamentPurchases.length ? 'none' : 'block';
  refreshTableLabels(rowsEl.closest('table'));
}
// Alımı geri al: kaydı siler, eklenen kiloyu stoktan düşer (gider de otomatik kalkar).
function deletePurchase(id) {
  const rec = filamentPurchases.find(p => String(p.id) === String(id));
  if (!rec || !cloudReady) return;
  confirmDialog({
    title: 'Filament alımını geri al',
    message: `${rec.color} · ${fmt(Number(rec.kg) || 0, 2)} kg alımı (${money(purchaseTotalOf(rec))}) silinecek; ${fmt(Number(rec.kg) || 0, 2)} kg stoktan düşülecek ve gider kaydı kaldırılacak.`,
    confirmText: 'Geri al', danger: true
  }).then(ok => {
    if (!ok) return;
    let insufficient = false, missing = false;
    acquireRootCache().then(release => new Promise((resolve, reject) => {
      rootRef.transaction(current => {
        insufficient = false; missing = false;
        const root = current || {};
        const list = {...(root.filamentPurchases || {})};
        const p = list[id];
        if (!p) { missing = true; return; }
        const stock = {...(root.filamentStock || {})};
        const raw = stock[p.color];
        const entry = normalizeStockEntry(raw);
        const grams = (Number(p.kg) || 0) * 1000;
        if (entry.totalWeightGrams + 1e-6 < grams) { insufficient = true; return; }
        const left = Math.max(0, entry.totalWeightGrams - grams);
        stock[p.color] = {...(raw && typeof raw === 'object' ? raw : {}), kg: round3(left / 1000), totalWeightGrams: Math.round(left),
          weightedAveragePricePerKg: entry.weightedAveragePricePerKg ?? params().filamentPrice, updatedAt: Date.now()};
        root.filamentStock = stock;
        delete list[id];
        root.filamentPurchases = list;
        return root;
      }, (error, committed) => error ? reject(error) : resolve(committed), false);
    }).finally(release)).then(committed => {
      if (committed) toast('Filament alımı geri alındı; stok ve gider güncellendi.', 'success');
      else if (insufficient) toast('Geri alınamadı: bu renkte, alınan miktar kadar stok kalmamış (üretimde kullanılmış).', 'error');
      else if (missing) toast('Alım kaydı zaten silinmiş.', 'warning');
      else toast('Alım geri alınamadı, tekrar deneyin.', 'error');
    }).catch(error => cloudError(error, 'alım geri alma'));
  });
}
/* ---------- Atık filament / hatalı baskı ----------
   Kayıt eklendiğinde: gramaj seçilen renk stoğundan düşer, maliyet (filament +
   makine amortismanı + elektrik) hesaplanır ve net gelirden düşülür. Kayıtlar
   düzeltilebilir (eski gram stoğa iade edilir, yenisi düşülür) ve geri alınabilir
   (gram stoğa iade edilir, kayıt silinir). Tüm işlemler tek transaction'dır. */
const wasteTotalOf = log => {
  const stored = Number(log?.totalCost);
  if (Number.isFinite(stored)) return round2(stored);
  return round2((Number(log?.filamentCost) || 0) + (Number(log?.amortization) || 0) + (Number(log?.energyCost) || 0));
};
function wasteCostInBounds(bounds) {
  return wasteLogs.reduce((sum, log) => {
    if (!bounds || !bounds.start) return sum + wasteTotalOf(log);
    const d = localDate(log.date);
    return d && d >= bounds.start && d < bounds.end ? sum + wasteTotalOf(log) : sum;
  }, 0);
}
function wasteCostParts({grams, hours, amortization, color}) {
  const x = params();
  const rates = hourlyRates(x);
  const pricePerKg = colorAveragePrice(color, x.filamentPrice);
  const filament = round2((Number(grams) || 0) / 1000 * pricePerKg);
  const energy = round2((Number(hours) || 0) * rates.energy);
  const amort = round2(Number(amortization) || 0);
  return {pricePerKg: round2(pricePerKg), filament, energy, amortization: amort, total: round2(filament + energy + amort)};
}
function renderWaste() {
  if (!$('wasteRows')) return;
  const total = wasteLogs.reduce((sum, log) => sum + wasteTotalOf(log), 0);
  const grams = wasteLogs.reduce((sum, log) => sum + (Number(log.grams) || 0), 0);
  if ($('wasteTotalCost')) $('wasteTotalCost').textContent = money(total);
  if ($('wasteTotalGrams')) $('wasteTotalGrams').textContent = `${fmt(grams,0)} g`;
  if ($('wasteCount')) $('wasteCount').textContent = `${wasteLogs.length} kayıt`;
  $('wasteRows').innerHTML = wasteLogs.map(log => `<tr>
    <td>${esc(log.date || '—')}</td>
    <td><span class="color-name"><i class="color-dot" style="background:${colorSwatch(log.color)}"></i>${esc(log.color || '—')}</span></td>
    <td>${fmt(Number(log.grams) || 0, 1)} g</td>
    <td>${fmt(Number(log.hours) || 0, 1)} sa</td>
    <td>${money(log.filamentCost)}</td>
    <td>${money(log.amortization)}</td>
    <td>${money(log.energyCost)}</td>
    <td class="profit-negative">− ${money(wasteTotalOf(log))}</td>
    <td>${esc(log.note || '')}</td>
    <td><div class="sale-actions"><button class="detail-btn" type="button" data-waste-edit="${esc(log.id)}" title="Kaydı düzelt">Düzelt</button><button class="delete-btn" type="button" data-waste-delete="${esc(log.id)}" title="Kaydı geri al ve stok iade et" aria-label="Kaydı geri al">×</button></div></td>
  </tr>`).join('');
  if ($('wasteEmpty')) $('wasteEmpty').style.display = wasteLogs.length ? 'none' : 'block';
  refreshTableLabels($('wasteRows').closest('table'));
}
function updateWastePreview() {
  const el = $('wastePreview');
  if (!el) return;
  const color = sanitizeColorName($('wasteColor').value);
  const grams = Number($('wasteGrams').value) || 0;
  if (!color || grams <= 0) {
    el.textContent = 'Maliyet için renk ve gramaj gir.';
    return;
  }
  const c = wasteCostParts({
    grams,
    hours: Number($('wasteHours').value) || 0,
    amortization: Number($('wasteAmortization').value) || 0,
    color
  });
  el.innerHTML = `Filament <strong>${money(c.filament)}</strong> · Makine amortismanı <strong>${money(c.amortization)}</strong> · Elektrik <strong>${money(c.energy)}</strong> · Toplam maliyet <strong>${money(c.total)}</strong> · Stoktan düşecek <strong>${fmt(grams,1)} g</strong> (${money(c.pricePerKg)}/kg)`;
}
function resetWasteForm() {
  wasteEditingId = null;
  wasteAmortManual = false;
  const form = $('wasteForm');
  if (form) form.reset();
  if ($('wasteColor')) $('wasteColor').value = '';
  if ($('wasteGrams')) $('wasteGrams').value = '';
  if ($('wasteHours')) $('wasteHours').value = 0;
  if ($('wasteAmortization')) $('wasteAmortization').value = 0;
  if ($('wasteDate')) $('wasteDate').value = todayISO();
  if ($('wasteNote')) $('wasteNote').value = '';
  if ($('wasteEditBanner')) $('wasteEditBanner').hidden = true;
  if ($('wasteSubmit')) $('wasteSubmit').innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Atık kaydını ekle ve stoktan düş';
  updateWastePreview();
}
function startEditWaste(id) {
  const log = wasteLogs.find(item => String(item.id) === String(id));
  if (!log) return;
  wasteEditingId = log.id;
  wasteAmortManual = true;   // Kayıtlı amortisman değeri korunur, süre değişse de ezilmez.
  if ($('wasteColor')) $('wasteColor').value = log.color || '';
  if ($('wasteGrams')) $('wasteGrams').value = Number(log.grams) || '';
  if ($('wasteHours')) $('wasteHours').value = Number(log.hours) || 0;
  if ($('wasteAmortization')) $('wasteAmortization').value = Number(log.amortization) || 0;
  if ($('wasteDate')) $('wasteDate').value = log.date || todayISO();
  if ($('wasteNote')) $('wasteNote').value = log.note || '';
  if ($('wasteEditBanner')) $('wasteEditBanner').hidden = false;
  if ($('wasteSubmit')) $('wasteSubmit').innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>Değişikliği kaydet';
  updateWastePreview();
  $('wastePanel')?.scrollIntoView({behavior:'smooth', block:'start'});
  $('wasteGrams')?.focus();
}
async function saveWaste(event) {
  event.preventDefault();
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan atık kaydı eklenemez.'); return; }
  if (!firebaseConnected || navigator.onLine === false) { toast('Bağlantı yok. Stok düşümü gerektiren atık kaydı bağlantı gelene kadar yapılamaz.', 'warning'); return; }
  if (!validateFormInputs($('wasteForm'))) return;
  const color = sanitizeColorName($('wasteColor').value);
  if (!color) { toast('Atık kaydı için bir renk seç.', 'warning'); $('wasteColor').focus(); return; }
  const gramsParsed = parseStrictNumber($('wasteGrams').value, {min:0.01, max:1000000});
  if (!gramsParsed.ok) { toast(`Gramaj: ${gramsParsed.reason}.`, 'error'); $('wasteGrams').focus(); return; }
  const hoursRaw = $('wasteHours').value.trim();
  const amortRaw = $('wasteAmortization').value.trim();
  const hoursParsed = parseStrictNumber(hoursRaw === '' ? '0' : hoursRaw, {min:0, max:100000});
  const amortParsed = parseStrictNumber(amortRaw === '' ? '0' : amortRaw, {min:0, max:100000000});
  if (!hoursParsed.ok) { toast(`Baskı süresi: ${hoursParsed.reason}.`, 'error'); return; }
  if (!amortParsed.ok) { toast(`Makine amortismanı: ${amortParsed.reason}.`, 'error'); return; }
  const grams = gramsParsed.value;
  const hours = hoursParsed.value;
  const amortization = amortParsed.value;
  const c = wasteCostParts({grams, hours, amortization, color});
  const date = $('wasteDate').value || todayISO();
  const note = $('wasteNote').value.trim();
  const editingId = wasteEditingId;
  if (!wasteLogsRef) { toast('Bulut bağlantısı hazır değil.', 'error'); return; }
  const newKey = wasteLogsRef.push().key;
  let reason = '', available = 0;
  const runAttempt = attempt => new Promise((resolve, reject) => {
    rootRef.transaction(current => {
      reason = ''; available = 0;
      const root = current || {};
      const logs = {...(root.wasteLogs || {})};
      const stock = {...(root.filamentStock || {})};
      const existing = editingId ? logs[editingId] : null;
      if (editingId && !existing) { reason = 'missing'; return; }
      const addToStock = (name, addGrams) => {
        const raw = stock[name];
        const entry = normalizeStockEntry(raw);
        const total = entry.totalWeightGrams + addGrams;
        stock[name] = {
          ...(raw && typeof raw === 'object' ? raw : {}),
          kg: round3(total / 1000),
          totalWeightGrams: Math.round(total),
          weightedAveragePricePerKg: entry.weightedAveragePricePerKg ?? params().filamentPrice,
          updatedAt: Date.now()
        };
      };
      // Düzeltmede eski gramaj önce stoğa iade edilir; yeni gramaj sonra düşülür.
      if (existing) {
        const oldColor = sanitizeColorName(existing.color);
        const oldGrams = Math.max(0, Number(existing.grams) || 0);
        if (oldColor && oldGrams > 0) addToStock(oldColor, oldGrams);
      }
      const raw = stock[color];
      const entry = normalizeStockEntry(raw);
      if (entry.totalWeightGrams + 1e-6 < grams) { reason = 'insufficient'; available = entry.totalWeightGrams; return; }
      const left = Math.max(0, entry.totalWeightGrams - grams);
      stock[color] = {
        ...(raw && typeof raw === 'object' ? raw : {}),
        kg: round3(left / 1000),
        totalWeightGrams: Math.round(left),
        weightedAveragePricePerKg: entry.weightedAveragePricePerKg ?? params().filamentPrice,
        updatedAt: Date.now()
      };
      root.filamentStock = stock;
      const payload = {
        date, color, grams: round2(grams), hours: round2(hours),
        amortization: c.amortization, filamentCost: c.filament, energyCost: c.energy,
        totalCost: c.total, pricePerKg: c.pricePerKg, note, updatedAt: Date.now()
      };
      if (existing) logs[editingId] = {...existing, ...payload};
      else logs[newKey] = {...payload, createdAt: Date.now()};
      root.wasteLogs = logs;
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
        reject(error); return;
      }
      if (!committed) {
        if (reason) { resolve(false); return; }
        if (attempt < TX_MAX_ATTEMPTS - 1) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
        reject(new Error('transaction-aborted')); return;
      }
      resolve(true);
    }, false);
  });
  const releaseRootCache = await acquireRootCache();
  try {
    const done = await runAttempt(0);
    if (done) {
      toast(editingId
        ? `Atık kaydı düzeltildi. ${fmt(grams,1)} g ${color} stoktan düşüldü; maliyet ${money(c.total)} net gelirden düşülüyor.`
        : `Atık kaydı eklendi. ${fmt(grams,1)} g ${color} stoktan düşüldü; ${money(c.total)} net gelirden düşüldü.`, 'success');
      resetWasteForm();
    } else if (reason === 'insufficient') {
      toast(`Yetersiz stok: "${color}" için ${fmt(available/1000,3)} kg var, ${fmt(grams/1000,3)} kg düşülemez.`, 'error', {title:'Filament stoğu yetersiz'});
    } else if (reason === 'missing') {
      toast('Düzeltilecek kayıt artık bulunmuyor; form sıfırlandı.', 'warning');
      resetWasteForm();
    } else {
      toast('Atık kaydı kaydedilemedi, lütfen tekrar deneyin.', 'error');
    }
  } catch (error) {
    cloudError(error, 'atık kaydı');
  } finally {
    releaseRootCache();
  }
}
function deleteWaste(id) {
  const log = wasteLogs.find(item => String(item.id) === String(id));
  if (!log || !cloudReady) return;
  confirmDialog({
    title: 'Atık kaydını geri al',
    message: `${log.date || ''} · ${log.color} · ${fmt(Number(log.grams) || 0, 1)} g atık kaydı silinecek. Gramaj filamento stoğuna iade edilecek ve ${money(wasteTotalOf(log))} maliyet net gelirden kalkacak.`,
    confirmText: 'Geri al', danger: true
  }).then(ok => {
    if (!ok) return;
    let reason = '';
    const runAttempt = attempt => new Promise((resolve, reject) => {
      rootRef.transaction(current => {
        reason = '';
        const root = current || {};
        const logs = {...(root.wasteLogs || {})};
        const rec = logs[id];
        if (!rec) { reason = 'missing'; return; }
        const color = sanitizeColorName(rec.color);
        const grams = Math.max(0, Number(rec.grams) || 0);
        const stock = {...(root.filamentStock || {})};
        if (color && grams > 0) {
          const raw = stock[color];
          const entry = normalizeStockEntry(raw);
          const total = entry.totalWeightGrams + grams;
          stock[color] = {
            ...(raw && typeof raw === 'object' ? raw : {}),
            kg: round3(total / 1000),
            totalWeightGrams: Math.round(total),
            weightedAveragePricePerKg: entry.weightedAveragePricePerKg ?? params().filamentPrice,
            updatedAt: Date.now()
          };
          root.filamentStock = stock;
        }
        delete logs[id];
        root.wasteLogs = logs;
        return root;
      }, (error, committed) => {
        if (error) {
          if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
          reject(error); return;
        }
        if (!committed) {
          if (reason) { resolve(false); return; }
          if (attempt < TX_MAX_ATTEMPTS - 1) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
          reject(new Error('transaction-aborted')); return;
        }
        resolve(true);
      }, false);
    });
    acquireRootCache().then(release => runAttempt(0).finally(release)).then(done => {
      if (done) toast(`Atık kaydı geri alındı; ${fmt(Number(log.grams) || 0, 1)} g ${log.color} stoğa iade edildi.`, 'success');
      else if (reason === 'missing') toast('Bu kayıt zaten silinmiş.', 'warning');
      else toast('Kayıt geri alınamadı, lütfen tekrar deneyin.', 'error');
    }).catch(error => cloudError(error, 'atık kaydı geri alma'));
  });
}
function initWasteUi() {
  const form = $('wasteForm');
  if (!form) return;
  form.addEventListener('submit', saveWaste);
  if ($('wasteDate')) $('wasteDate').value = todayISO();
  if ($('wasteCancelEdit')) $('wasteCancelEdit').addEventListener('click', resetWasteForm);
  if ($('inventoryWasteBtn')) $('inventoryWasteBtn').addEventListener('click', () => {
    showPage('maintenance');
    setTimeout(() => $('wastePanel')?.scrollIntoView({behavior:'smooth', block:'start'}), 320);
  });
  if ($('wasteHours')) $('wasteHours').addEventListener('input', () => {
    if (!wasteAmortManual && $('wasteAmortization')) {
      $('wasteAmortization').value = round2((Number($('wasteHours').value) || 0) * hourlyRates(params()).depreciation);
    }
    updateWastePreview();
  });
  if ($('wasteAmortization')) $('wasteAmortization').addEventListener('input', () => { wasteAmortManual = true; updateWastePreview(); });
  ['wasteColor', 'wasteGrams'].forEach(id => { if ($(id)) $(id).addEventListener('input', updateWastePreview); });
  if ($('wasteRows')) $('wasteRows').addEventListener('click', event => {
    const editBtn = event.target.closest('[data-waste-edit]');
    if (editBtn) { startEditWaste(editBtn.dataset.wasteEdit); return; }
    const delBtn = event.target.closest('[data-waste-delete]');
    if (delBtn) deleteWaste(delBtn.dataset.wasteDelete);
  });
  renderWaste();
}

function updateStockTotalPreview() {
  const el = $('stockAddTotal');
  if (!el) return;
  const kg = Number($('stockAddKg').value), price = Number($('stockAddPrice').value);
  el.innerHTML = kg > 0 && price > 0
    ? `Bu alım <strong>${money(kg * price)}</strong> gider olarak kaydedilecek (${fmt(kg, 2)} kg × ${money(price)}).`
    : 'Miktar ve fiyat girildiğinde toplam gider burada görünür.';
}
function undoableDelete(type, id, record, ref, label) {
  const key = `${type}:${id}`;
  if (pendingDeletes.has(key)) return;
  pendingDeletes.set(key,{record,ref,timer:null});
  if (type==='product') { state.products=state.products.filter(x=>String(x.id)!==String(id)); renderProducts(); renderSales(); }
  else { sales=sales.filter(x=>String(x.id)!==String(id)); renderSales(); }
  const stack=$('toastStack');
  const el=document.createElement('div'); el.className='toast toast-info undo-toast'; el.setAttribute('role','status');
  el.innerHTML=`<span class="toast-icon">↶</span><div class="toast-body"><strong>Silme beklemede</strong><p>${esc(label)} · 5 saniye içinde geri alabilirsin.</p></div><button type="button" class="undo-action">Geri Al</button><i class="toast-progress"></i>`;
  stack.appendChild(el);
  let remaining=5000,started=Date.now(),timer;
  const finish=async restore=>{
    clearTimeout(timer); const pending=pendingDeletes.get(key); if(!pending)return;
    pendingDeletes.delete(key); el.remove();
    if(restore){
      try { await ref.set(record); toast('Kayıt geri yüklendi.','success'); }
      catch(error){cloudError(error,'kaydı geri yükleme');}
    } else {
      try {
        if (type==='sale') {
          await deleteSaleWithStockRestore(id, record);
          toast('Satış silindi; ürün adedi mamul stoğa iade edildi.','success');
        } else {
          await ref.remove(); toast('Kayıt silindi.','success');
        }
      }
      catch(error){pendingDeletes.set(key,pending); if(type==='product')state.products.push({...record,id});else sales.push({...record,id});renderProducts();renderSales();cloudError(error,'kayıt silme');}
    }
  };
  el.querySelector('.undo-action').addEventListener('click',()=>finish(true));
  el.addEventListener('mouseenter',()=>{clearTimeout(timer);remaining-=Date.now()-started;});
  el.addEventListener('mouseleave',()=>{started=Date.now();timer=setTimeout(()=>finish(false),remaining);});
  timer=setTimeout(()=>finish(false),remaining); pendingDeletes.get(key).timer=timer;
}
function syncBulkToolbars() {
  const pt=$('productBulkToolbar'), st=$('salesBulkToolbar');
  if(pt){pt.hidden=!selectedProducts.size;$('productBulkCount').textContent=`${selectedProducts.size} ürün seçildi`;}
  if(st){st.hidden=!selectedSales.size;$('salesBulkCount').textContent=`${selectedSales.size} satış seçildi`;}
}
function refreshTableLabels(table) {
  if(!table)return; const labels=[...table.querySelectorAll('thead th')].map(th=>th.textContent.trim());
  table.querySelectorAll('tbody tr').forEach(row=>[...row.children].forEach((cell,i)=>{if(labels[i])cell.dataset.label=labels[i];}));
}

/* ---------- Genel yardımcılar ---------- */
function num(id) {
  const el = $(id);
  if (!el) return 0;
  const value = Number(el.value);
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}
function money(value) {
  return new Intl.NumberFormat('tr-TR',{style:'currency',currency:'TRY'}).format(Number.isFinite(Number(value)) ? Number(value) : 0);
}
function fmt(value, digits=2) {
  return new Intl.NumberFormat('tr-TR',{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(Number.isFinite(Number(value)) ? Number(value) : 0);
}
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function params() {
  return {
    filamentPrice:num('filamentPrice'), standGrams:num('standGrams'),
    lighterCost:num('lighterCost'), targetUnits:Math.max(1,num('targetUnits')),
    wasteRate:Math.min(90,num('wasteRate')), printerPower:num('printerPower'), energyPrice:num('energyPrice'),
    printerPrice:num('printerPrice'), printerLifeHours:num('printerLifeHours'), wearCost:num('wearCost'),
    extra:extraCostOf(catalogs[activeCatalogId])
  };
}
// Saatlik sabitler: enerji, amortisman ve aşınma maliyeti baskı süresiyle çarpılır.
function hourlyRates(x=params()) {
  return {
    energy: (x.printerPower/1000)*x.energyPrice,
    depreciation: x.printerLifeHours>0 ? x.printerPrice/x.printerLifeHours : 0,
    wear: x.wearCost,
    wasteShare: Math.min(90,Math.max(0,x.wasteRate))/100
  };
}
// Her ürün, kendi kataloğunun parametreleriyle hesaplanır; başka katalogdaki değerler etkilemez.
function calc(product, _ignored) {
  const x = catalogParamsOf(productCatalogId(product));
  const qty = Math.max(0, Number(product.qty)||0);
  const grams = Math.max(0, Number(product.grams)||0);
  const hours = Math.max(0, Number(product.hours)||0);
  const gramPrice = x.filamentPrice/1000;
  const rates = hourlyRates(x);
  const wasteShare = rates.wasteShare;
  // Filament: üründe tanımlı renklerin adet başına gram toplamı (yoksa toplam gram ÷ adet).
  const perUnitGrams = unitGrams(product);
  // Renk tanımlı ürünlerde her rengin AĞIRLIKLI ORTALAMA alım fiyatı kullanılır.
  // Renk stoğunda fiyat kaydı yoksa genel filament fiyatına güvenli biçimde düşülür.
  const productColorList = productColors(product);
  const filament = productColorList.length
    ? productColorList.reduce((sum, color) => sum + color.grams * colorAveragePrice(color.name, x.filamentPrice) / 1000, 0)
    : perUnitGrams * gramPrice;
  const stand = qty > 0 ? (x.standGrams*gramPrice)/qty : 0;
  // Adet başına baskı süresi. Elektrik, amortisman ve aşınma bu süreyle çarpılır:
  // elektrik = (süre ÷ adet) × (yazıcı gücü ÷ 1000) × kWh fiyatı
  const unitHours = qty > 0 ? hours/qty : 0;
  const electric = unitHours*rates.energy;
  const machine = unitHours*rates.depreciation;
  const wear = unitHours*rates.wear;
  // Fire payı başarısız baskıların hammaddesini ve enerjisini kapsar.
  const fire = (filament + stand + electric) * wasteShare;
  const lighter = x.lighterCost/x.targetUnits; // Çakmak maliyeti hedef üretim adedine bölünür.
  // Katalogdaki "adet başına maliyete ekle" işaretli özel parametreler her ürün için adet başına OTOMATİK hesaplanır.
  const extra = extraCostFor(catalogs[productCatalogId(product)], qty, x.targetUnits);
  const unit = filament+electric+stand+machine+wear+fire+lighter+extra;
  const sale = Math.max(0,Number(product.sale)||0);
  const profit = sale-unit;
  return {gram:perUnitGrams,hours,filament,electric,stand,machine,wear,fire,lighter,extra,unit,profit,total:unit*qty,totalProfit:profit*qty};
}
function syncInputs() {
  inputIds.forEach(id => { if ($(id)) $(id).value = state[id] ?? defaults[id]; });
  stockInputIds.forEach(id => { if ($(id)) $(id).value = state[id] ?? defaults[id]; });
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
/* ---------- Site içi bildirimler (toast) ve onay penceresi ----------
   Tarayıcı alert/confirm/Notification API'leri kullanılmaz. */
const TOAST_ICONS = {
  success:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  error:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.8v5M12 16.2h.01"/></svg>',
  warning:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 21 19.5H3L12 4Z"/><path d="M12 10v4.2M12 17h.01"/></svg>',
  info:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.9h.01"/></svg>'
};
const TOAST_TITLES = { success:'Tamamlandı', error:'İşlem başarısız', warning:'Dikkat', info:'Bilgi' };
function toastKind(text) {
  if (/başarısız|yüklenemedi|okunamadı/i.test(text)) return 'error';
  if (/kurulmadan|lütfen|önce |girmelisin|\bgir\.|\bseç\.|en fazla|çok büyük/i.test(text)) return 'warning';
  if (/kaydedildi|eklendi|silindi|güncellendi|kaldırıldı|taşındı|buluta|buluttan|Firebase’e/i.test(text)) return 'success';
  return 'info';
}
function dismissToast(el) {
  if (!el || el.classList.contains('leaving')) return;
  el.classList.add('leaving');
  setTimeout(() => el.remove(), 280);
}
function toast(message, kind, opts) {
  const stack = $('toastStack');
  if (!stack) return;
  const text = String(message ?? '');
  const type = TOAST_ICONS[kind] ? kind : toastKind(text);
  const duration = (opts && opts.duration) || (type === 'error' ? 5600 : 3600);
  // Aynı mesaj üst üste yığılmasın
  stack.querySelectorAll('.toast:not(.leaving)').forEach(item => { if (item.dataset.msg === text) dismissToast(item); });
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.dataset.msg = text;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.style.setProperty('--toast-dur', `${duration}ms`);
  el.innerHTML = `<span class="toast-icon">${TOAST_ICONS[type]}</span>
    <div class="toast-body"><strong>${esc((opts && opts.title) || TOAST_TITLES[type])}</strong><p></p></div>
    <button class="toast-close" type="button" aria-label="Bildirimi kapat"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg></button>
    <i class="toast-progress"></i>`;
  el.querySelector('p').textContent = text;
  stack.appendChild(el);
  while (stack.querySelectorAll('.toast:not(.leaving)').length > 4) dismissToast(stack.querySelector('.toast:not(.leaving)'));
  let remaining = duration, started = 0, timer = 0;
  const arm = () => { started = Date.now(); timer = setTimeout(() => dismissToast(el), remaining); };
  el.addEventListener('mouseenter', () => { clearTimeout(timer); remaining -= Date.now() - started; el.classList.add('paused'); });
  el.addEventListener('mouseleave', () => { el.classList.remove('paused'); arm(); });
  el.querySelector('.toast-close').addEventListener('click', () => { clearTimeout(timer); dismissToast(el); });
  arm();
}
function confirmDialog(options) {
  const o = Object.assign({ title:'Emin misin?', message:'', confirmText:'Onayla', cancelText:'Vazgeç', danger:false, requirePassword:false }, options);
  return new Promise(resolve => {
    const modal = $('confirmModal'), ok = $('confirmOk'), cancel = $('confirmCancel');
    if (!modal) { resolve(false); return; }
    const previous = document.activeElement;
    const passWrap = $('confirmPasswordWrap'), passInput = $('confirmPassword'), passError = $('confirmPasswordError');
    $('confirmTitle').textContent = o.title;
    $('confirmMessage').textContent = o.message;
    ok.textContent = o.confirmText; cancel.textContent = o.cancelText;
    modal.classList.toggle('is-danger', !!o.danger);
    if (passWrap) passWrap.hidden = !o.requirePassword;
    if (o.requirePassword && passInput) {
      passInput.value = '';
      if (passError) { passError.hidden = true; passError.textContent = ''; }
    }
    modal.hidden = false;
    if (o.requirePassword && passInput) passInput.focus();
    else (o.danger ? cancel : ok).focus();
    let closed = false;
    const finish = result => {
      if (closed) return;
      closed = true;
      modal.hidden = true;
      document.removeEventListener('keydown', onKey, true);
      modal.removeEventListener('mousedown', onBackdrop);
      if (passInput) passInput.onkeydown = null;
      ok.onclick = cancel.onclick = null;
      if (previous && previous.focus) previous.focus();
      resolve(result);
    };
    const focusables = () => [passInput, cancel, ok].filter(el => el && !el.closest('[hidden]'));
    const onKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
      else if (event.key === 'Tab') {
        event.preventDefault();
        const list = focusables();
        const i = list.indexOf(document.activeElement);
        const next = event.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length;
        if (list[next]) list[next].focus();
      }
    };
    const onBackdrop = event => { if (event.target === modal) finish(false); };
    const attempt = async () => {
      if (closed) return;
      if (!o.requirePassword) { finish(true); return; }
      const password = passInput ? passInput.value : '';
      if (!password) {
        if (passError) { passError.textContent = 'Admin şifresini gir.'; passError.hidden = false; }
        if (passInput) passInput.focus();
        return;
      }
      const session = (() => { try { return JSON.parse(prefGet('pc_session') || 'null'); } catch (e) { return null; } })();
      if (!session || !session.email || !session.hash) {
        if (passError) { passError.textContent = 'Oturum bulunamadı; lütfen tekrar giriş yap.'; passError.hidden = false; }
        return;
      }
      let valid = false;
      try { valid = (await passHashOf(session.email, password)) === session.hash; }
      catch (e) { valid = false; }
      if (closed) return;
      if (!valid) {
        if (passError) { passError.textContent = 'Admin şifresi hatalı.'; passError.hidden = false; }
        if (passInput) { passInput.value = ''; passInput.focus(); }
        return;
      }
      finish(true);
    };
    document.addEventListener('keydown', onKey, true);
    modal.addEventListener('mousedown', onBackdrop);
    if (passInput) passInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); attempt(); } };
    ok.onclick = attempt;
    cancel.onclick = () => finish(false);
  });
}
/* ---------- Grafik animasyonları ----------
   Maliyet donut'u saat yönünde dolar, çubuklar sıfırdan büyür. Animasyon, sayfa
   ilk açıldığında ve veri gerçekten değiştiğinde çalışır (aynı veri gelirse tekrarlanmaz). */
const chartSig = {};
const chartData = {};
let donutRaf = 0;
const prefersReducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const isPageActive = id => { const el = $(id); return !!el && el.classList.contains('active'); };
function growBars(root, selector, prop, animate) {
  if (!root) return;
  const els = [...root.querySelectorAll(selector)];
  const final = el => { el.style.transitionDelay = '0ms'; el.style[prop] = `${el.dataset.v}%`; };
  if (!animate || prefersReducedMotion()) {
    els.forEach(el => { el.style.transition = 'none'; final(el); });
    void root.offsetWidth;
    els.forEach(el => { el.style.transition = ''; });
    return;
  }
  els.forEach(el => { el.style.transition = 'none'; el.style.transitionDelay = '0ms'; el.style[prop] = '0%'; });
  void root.offsetWidth;                       // 0 durumunu kesinleştir
  requestAnimationFrame(() => els.forEach((el, i) => {
    el.style.transition = '';
    el.style.transitionDelay = `${i * 70}ms`;
    el.style[prop] = `${el.dataset.v}%`;
  }));
}
function paintDonut(segments, k, hasData) {
  const donut = $('costDonut');
  if (!donut) return;
  if (!hasData) { donut.style.background = 'var(--donut-track)'; return; }
  const limit = k * 100;
  const stops = segments.map(seg => `${seg.color} ${Math.min(seg.start, limit)}% ${Math.min(seg.end, limit)}%`);
  stops.push(`var(--donut-track) ${limit}% 100%`);
  donut.style.background = `conic-gradient(${stops.join(',')})`;
}
function playCostChart(animate) {
  const d = chartData.cost;
  if (!d) return;
  const segments = []; let acc = 0;
  d.costs.forEach(([, value], index) => {
    const pct = d.total > 0 ? value / d.total * 100 : 0;
    segments.push({ color: d.palette[index], start: acc, end: acc + pct }); acc += pct;
  });
  cancelAnimationFrame(donutRaf);
  growBars($('costBreakdown'), '.bar-fill', 'width', animate);
  const hasData = d.total > 0;
  if (!animate || prefersReducedMotion() || !hasData) {
    paintDonut(segments, 1, hasData); $('costGrandTotal').textContent = money(d.total); return;
  }
  paintDonut(segments, 0, true);
  $('costGrandTotal').textContent = money(0);
  const started = performance.now(), duration = 1150;
  const step = now => {
    const t = Math.min(1, (now - started) / duration), eased = 1 - Math.pow(1 - t, 3);
    paintDonut(segments, eased, true);
    $('costGrandTotal').textContent = money(d.total * eased);
    if (t < 1) donutRaf = requestAnimationFrame(step);
  };
  donutRaf = requestAnimationFrame(step);
}
function playPriceBars(animate) { growBars($('priceBars'), '.price-bar-fill', 'height', animate); }

/* ---------- Esnek ürün kimliği çözümleme ----------
 * Firebase anahtarı ile kayıttaki id alanı eski yedekler, içe aktarılan veriler veya
 * farklı cihazlardan gelen kayıtlar yüzünden birbirini tutmayabilir. Bu yardımcılar
 * anahtarı tam, normalize edilmiş (boşluk/büyük-küçük harf bağımsız) ve kayıt içindeki
 * alternatif id alanları üzerinden bulur. Böylece "Ürün bulunamadı" hatası oluşmaz.
 */
function normalizeIdValue(value) {
  // Kimlikler ASCII tabanlıdır; Türkçe yerel ayarı "I" harfini "ı" yapıp
  // "ID1" ile "id1" eşleşmesini bozacağı için yerel ayardan bağımsız küçültülür.
  return String(value ?? '').trim().toLowerCase();
}
function normalizeNameValue(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
}
const ALT_ID_FIELDS = ['cloudKey', 'firebaseKey', 'key', 'productId'];
function matchProductKey(products, productId, productName) {
  if (!products || typeof products !== 'object') return null;
  const wanted = normalizeIdValue(productId);
  const keys = Object.keys(products);
  // 1) Firebase anahtarı birebir eşleşiyorsa (büyük/küçük harfe duyarlı) onu kullan.
  if (wanted && Object.prototype.hasOwnProperty.call(products, productId)) return productId;
  if (wanted) {
    // 2) Anahtarın normalize edilmiş hali: "  Abc123 " = "abc123".
    let key = keys.find(candidate => normalizeIdValue(candidate) === wanted);
    if (key) return key;
    // 3) Kaydın içindeki id / alternatif kimlik alanları.
    key = keys.find(candidate => {
      const record = products[candidate];
      if (normalizeIdValue(record?.id) === wanted) return true;
      return ALT_ID_FIELDS.some(field => normalizeIdValue(record?.[field]) === wanted);
    });
    if (key) return key;
  }
  // 4) Son çare: benzersiz ürün adı. Aynı ada sahip birden fazla ürün varsa
  //    yanlış kaydı güncellememek için eşleşme kabul edilmez.
  const wantedName = normalizeNameValue(productName);
  if (wantedName) {
    const matches = keys.filter(candidate => normalizeNameValue(products[candidate]?.name) === wantedName);
    if (matches.length === 1) return matches[0];
  }
  return null;
}
function productById(id) {
  const wanted = normalizeIdValue(id);
  if (!wanted) return undefined;
  return state.products.find(product => String(product.id) === String(id))
    || state.products.find(product => normalizeIdValue(product.id) === wanted)
    || state.products.find(product => ALT_ID_FIELDS.some(field => normalizeIdValue(product[field]) === wanted));
}
function sameProductId(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  return String(a) === String(b) || normalizeIdValue(a) === normalizeIdValue(b);
}
/* ---------- Renk yardımcıları ---------- */
// Firebase dizileri seyrek gelebilir; hem dizi hem nesne biçimini destekle.
function rawColors(product) {
  const value = product?.colors;
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return Object.values(value);
  return [];
}
// Ürünün renkleri, adet başına gram olarak.
function productColors(product) {
  return rawColors(product)
    .map(color => ({name: String(color?.name ?? '').trim(), grams: Math.max(0, Number(color?.grams) || 0)}))
    .filter(color => color.name || color.grams > 0);
}
function hasColors(product) {
  return productColors(product).length > 0;
}
function unitGrams(product) {
  const colors = productColors(product);
  if (colors.length) return colors.reduce((sum, color) => sum + color.grams, 0);
  const qty = Math.max(0, Number(product.qty) || 0);
  const grams = Math.max(0, Number(product.grams) || 0);
  return qty > 0 ? grams / qty : 0;
}
function sanitizeColorName(name) {
  return String(name ?? '').trim().replace(/[.#$\[\]\/]/g, '').replace(/\s+/g, ' ').slice(0, 24);
}
const COLOR_SWATCHES = {
  siyah:'#232936', beyaz:'#ffffff', gri:'#9aa2b1', gümüş:'#c6ccd6', altın:'#d4af37',
  kırmızı:'#d94b4b', mavi:'#3f7edb', yeşil:'#2fa56e', sarı:'#e8c537', turuncu:'#e8892f',
  mor:'#8b5cd6', pembe:'#e878a8', kahverengi:'#8a5a3b', bordo:'#7d2f3d',
  turkuaz:'#2fb6b0', lacivert:'#2c3e7d', bej:'#d8c3a5', şeffaf:'#e9edf4'
};
function colorSwatch(name) {
  const key = String(name || '').toLocaleLowerCase('tr-TR').trim();
  if (COLOR_SWATCHES[key]) return COLOR_SWATCHES[key];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) % 360;
  return `hsl(${hash} 62% 56%)`;
}
// Renk adına göre sitenin kendi çizdiği makara (SVG). Dolgu, 1 kg'lık makara baz alınarak stokla orantılıdır.
function spoolSvg(color, stockKg) {
  const kg = Math.max(0, Number(stockKg) || 0);
  const hubR = 11, flangeR = 30, maxR = 27;
  const outer = kg <= 0 ? 0 : hubR + (maxR - hubR) * Math.max(0.12, Math.min(1, kg));
  let rings = '';
  for (let r = hubR + 2.5; r < outer - 0.5; r += 2.5) rings += `<circle cx="32" cy="32" r="${r.toFixed(1)}" fill="none" stroke="rgba(0,0,0,.2)" stroke-width=".7"/>`;
  const filament = outer > 0
    ? `<circle cx="32" cy="32" r="${outer.toFixed(1)}" fill="${color}" stroke="rgba(0,0,0,.35)" stroke-width="1"/>${rings}<path d="M${(32 - outer * 0.8).toFixed(1)} ${(32 - outer * 0.45).toFixed(1)}A${(outer * 0.9).toFixed(1)} ${(outer * 0.9).toFixed(1)} 0 0 1 ${(32 + outer * 0.2).toFixed(1)} ${(32 - outer * 0.88).toFixed(1)}" fill="none" stroke="rgba(255,255,255,.4)" stroke-width="2" stroke-linecap="round"/>`
    : `<circle cx="32" cy="32" r="${maxR}" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="3 3" opacity=".7"/>`;
  const holes = [0, 72, 144, 216, 288].map(a => { const t = a * Math.PI / 180; return `<circle cx="${(32 + 28.2 * Math.cos(t)).toFixed(1)}" cy="${(32 + 28.2 * Math.sin(t)).toFixed(1)}" r="1" fill="rgba(0,0,0,.45)"/>`; }).join('');
  return `<svg class="spool" viewBox="0 0 64 64" role="img" aria-label="${esc(String(kg))} kg makara"><circle cx="32" cy="32" r="${flangeR}" fill="#4b5262" stroke="rgba(0,0,0,.4)" stroke-width="1"/><circle cx="32" cy="32" r="${flangeR - 2.5}" fill="#5a6274" opacity=".55"/>${holes}${filament}<circle cx="32" cy="32" r="${hubR}" fill="#6b7386" stroke="rgba(0,0,0,.35)" stroke-width="1"/><circle cx="32" cy="32" r="4.6" fill="rgba(0,0,0,.6)"/></svg>`;
}
// Renk stoğu + ürün planlarını birleştirip renk bazlı özet üretir.
function stockCalc(x=params()) {
  const waste = 1 + Math.min(90,Math.max(0,x.wasteRate))/100;
  const stockByColor = {};
  const avgPriceByColor = {};
  const gramsByColor = {};
  Object.entries(filamentStock || {}).forEach(([name, raw]) => {
    const safeName = sanitizeColorName(name);
    if (!safeName) return;
    const entry = normalizeStockEntry(raw);
    stockByColor[safeName] = (stockByColor[safeName] || 0) + entry.kg;
    // Aynı renk adı farklı anahtarlarla gelirse gram ağırlıklı ortalama fiyat birleştirilir.
    const previousGrams = gramsByColor[safeName] || 0;
    const price = entry.weightedAveragePricePerKg ?? x.filamentPrice;
    const previousAvg = avgPriceByColor[safeName] ?? price;
    gramsByColor[safeName] = previousGrams + entry.totalWeightGrams;
    avgPriceByColor[safeName] = gramsByColor[safeName] > 0
      ? ((previousGrams * previousAvg) + (entry.totalWeightGrams * price)) / gramsByColor[safeName]
      : price;
  });
  const stockKg = Object.values(stockByColor).reduce((sum, kg) => sum + kg, 0);

  const items = state.products.map(p => {
    const qty = Math.max(0, Number(p.qty) || 0);
    const grams = Math.max(0, Number(p.grams) || 0);
    const colors = productColors(p);
    const gpu = unitGrams(p);
    const colored = colors.length > 0;
    // Renk tanımlıysa her renk için ayrı ihtiyaç ve kapasite hesaplanır.
    const colorUse = colors.map(color => {
      const stockOfColor = stockByColor[color.name] || 0;
      const perUnitKg = color.grams * waste / 1000;
      const producible = perUnitKg > 0 ? Math.floor(stockOfColor / perUnitKg + 1e-9) : 0;
      return {
        name: color.name || 'Renk adı yok', gramsPerUnit: color.grams,
        gramsTotal: color.grams * qty, stockKg: stockOfColor,
        plannedKg: color.grams * qty * waste / 1000, producible
      };
    });
    const effGpu = gpu * waste;
    let producible;
    if (colored) {
      const usable = colorUse.filter(color => color.gramsPerUnit > 0);
      producible = usable.length ? Math.min(...usable.map(color => color.producible)) : 0;
    } else {
      producible = effGpu > 0 ? Math.floor(stockKg / (effGpu / 1000) + 1e-9) : 0;
    }
    const plannedKg = colored
      ? colorUse.reduce((sum, color) => sum + color.plannedKg, 0)
      : grams * waste / 1000;
    return {p, qty, grams, gpu, colored, colorUse, effGpu, producible, plannedKg, shortfall: Math.max(0, qty - producible)};
  });

  // Renk bazlı stok tablosu: stokta olan ve ürünlerde kullanılan tüm renkler.
  const colorNames = new Set([...Object.keys(stockByColor), ...items.flatMap(item => item.colorUse.map(color => color.name))]);
  const colorRows = [...colorNames].map(name => {
    const neededKg = items.reduce((sum, item) => sum + item.colorUse.filter(color => color.name === name).reduce((s, color) => s + color.plannedKg, 0), 0);
    const stockOfColor = stockByColor[name] || 0;
    return {name, stockKg: stockOfColor, neededKg, remaining: stockOfColor - neededKg, avgPrice: avgPriceByColor[name] ?? x.filamentPrice};
  }).sort((a, b) => a.remaining - b.remaining || a.name.localeCompare(b.name, 'tr'));

  const neededKg = items.reduce((sum,item)=>sum+item.plannedKg,0);
  return {stockKg,neededKg,remaining:stockKg-neededKg,items,colorRows,minStockKg:Math.max(0,Number(state.minStockKg)||0),waste,wasteRate:x.wasteRate};
}
const PRODUCT_SORT_MODES = [
  {key:'default', label:'Varsayılan'},
  {key:'name-asc', label:'İsim: A → Z'},
  {key:'name-desc', label:'İsim: Z → A'},
  {key:'stock-asc', label:'Stok: Azdan çoka'},
  {key:'stock-desc', label:'Stok: Çoktan aza'},
  {key:'cost-desc', label:'Maliyet: Çoktan aza'},
  {key:'cost-asc', label:'Maliyet: Azdan çoka'}
];
function sortedProductsForTable(x) {
  const list = [...state.products];
  if (productSortMode === 'default') return list;
  const stockOf = p => readyStockOf(p);
  const costOf = p => calc(p, x).unit;
  const nameOf = p => String(p.name || '').trim();
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), 'tr', {sensitivity:'base', numeric:true});
  if (productSortMode === 'name-asc') list.sort(byName);
  else if (productSortMode === 'name-desc') list.sort((a,b) => byName(b, a));
  else if (productSortMode === 'stock-asc') list.sort((a,b) => stockOf(a) - stockOf(b));
  else if (productSortMode === 'stock-desc') list.sort((a,b) => stockOf(b) - stockOf(a));
  else if (productSortMode === 'cost-desc') list.sort((a,b) => costOf(b) - costOf(a));
  else if (productSortMode === 'cost-asc') list.sort((a,b) => costOf(a) - costOf(b));
  return list;
}
function syncProductSortButton() {
  const sel = $('productSortSelect');
  if (sel && sel.value !== productSortMode) sel.value = productSortMode;
}
// Aktif katalogda silinen parametrelerin sütunları ve özet kutucukları gizlenir (0 olarak gösterilmez).
function applyDeletedParamVisibility(table) {
  const hiddenParams = (catalogs[activeCatalogId] && catalogs[activeCatalogId].hidden) || {};
  const gone = keys => keys.some(k => hiddenParams[k]);
  const columns = {
    'Elektrik / adet': ['printerPower', 'energyPrice'],
    'Stand / adet': ['standGrams'],
    'Amortisman / adet': ['printerPrice', 'printerLifeHours'],
    'Aşınma / adet': ['wearCost'],
    'Fire payı / adet': ['wasteRate'],
    'Çakmak / adet': ['lighterCost']
  };
  if (table) {
    [...table.querySelectorAll('thead th')].forEach((th, i) => {
      const keys = columns[th.textContent.trim()];
      if (!keys) return;
      const hide = gone(keys);
      th.hidden = hide;
      table.querySelectorAll('tbody tr.product-row').forEach(tr => { if (tr.children[i]) tr.children[i].hidden = hide; });
    });
  }
  const chips = {standTotal: ['standGrams'], lighterUnit: ['lighterCost'], wasteFactor: ['wasteRate'], hourlyEnergy: ['printerPower', 'energyPrice'], hourlyDep: ['printerPrice', 'printerLifeHours'], hourlyWear: ['wearCost']};
  Object.entries(chips).forEach(([id, keys]) => { const el = $(id); if (el && el.parentElement) el.parentElement.hidden = gone(keys); });
}
// Bir ürünün bugüne kadar ÜRETİLEN toplam adedi (üretim kayıtlarından). Satış mamul stoğu düşürse de
// bu değer azalmaz; üretim geri alınırsa kayıt silindiği için düşer. Üretim kaydı olmayan eski
// ürünlerde (kayıt öncesi) hazır mamul stoğu alt sınır olarak kullanılır.
function producedQtyOf(product) {
  const logged = productionLogs.reduce((sum, log) => sameProductId(log.productId, product.id) ? sum + (Math.max(0, Number(log.qty)) || 0) : sum, 0);
  return Math.max(logged, readyStockOf(product));
}
function renderProducts() {
  const x = params();
  const rates = hourlyRates(x);
  const showExtra = customParamsOf(catalogs[activeCatalogId]).some(c => c.addToCost);
  if ($('thExtra')) $('thExtra').hidden = !showExtra;
  let shownRows = 0;
  $('gramPrice').textContent = `${money(x.filamentPrice/1000)} / g`;
  $('standTotal').textContent = money(x.standGrams*x.filamentPrice/1000);
  $('lighterUnit').textContent = money(x.lighterCost/x.targetUnits);
  if ($('wasteFactor')) $('wasteFactor').textContent = `×${fmt(1+rates.wasteShare,2)}`;
  if ($('hourlyEnergy')) $('hourlyEnergy').textContent = `${money(rates.energy)} / saat`;
  if ($('hourlyDep')) $('hourlyDep').textContent = `${money(rates.depreciation)} / saat`;
  if ($('hourlyWear')) $('hourlyWear').textContent = `${money(rates.wear)} / saat`;
  const query = $('searchInput').value.trim().toLocaleLowerCase('tr-TR');
  const rows = $('productRows'); rows.innerHTML = '';
  syncProductSortButton();
  sortedProductsForTable(x).forEach(p => {
    if (productCatalogId(p) !== activeCatalogId) return;
    p.usesLighter = Boolean(p.usesLighter);
    if (!String(p.name ?? '').toLocaleLowerCase('tr-TR').includes(query)) return;
    const c = calc(p,x);
    const colors = productColors(p);
    // Ürün listesinde gösterilen stok mamul (hazır ürün) stoğudur; hammadde kapasitesi envanterde.
    const readyStock = readyStockOf(p);
    const stockBadge = readyStock <= 0
      ? '<span class="stock-badge out" title="Hazır mamul stok yok. Satış için önce Üret ile üretim kaydı ekle.">Mamul stok yok · 0 adet</span>'
      : `<span class="stock-badge ok" title="Satılabilir hazır mamul stoğu">Hazır stok · ${fmt(readyStock,0)} adet</span>`;
    const colorCell = colors.length
      ? `<div class="color-chip-list">${colors.map(color => `<span class="color-chip" title="${esc(color.name || 'Renk')} · adet başına ${fmt(color.grams,1)} g"><i style="background:${colorSwatch(color.name)}"></i>${esc(color.name || 'Renk')} <small>${fmt(color.grams,1)} g</small></span>`).join('')}</div>`
      : '<span class="muted-chip">Renk tanımlanmadı</span>';
    const tr = document.createElement('tr');
    tr.className = 'product-row';
    tr.dataset.productRow = p.id;
    tr.title = 'Ürün detayı için tıkla';
    tr.innerHTML = `
      <td data-label="Seç"><input type="checkbox" class="row-select" data-select-product="${esc(p.id)}" aria-label="${esc(p.name)} ürününü seç" ${selectedProducts.has(String(p.id))?'checked':''}></td><td class="photo-cell"><div class="product-photo-wrap">${p.photo ? `<button class="product-photo-btn" type="button" data-product-detail="${esc(p.id)}" aria-label="${esc(p.name)} detayını aç" title="Ürün detayını aç"><img class="product-photo" src="${p.photo}" alt="${esc(p.name)} fotoğrafı" loading="lazy"><span class="photo-zoom-hint" aria-hidden="true">⤢</span></button>` : '<div class="photo-placeholder">Fotoğraf<br>yok</div>'}<label class="photo-upload">Cihazdan Yükle<input type="file" accept="image/*" data-photo-id="${esc(p.id)}" aria-label="${esc(p.name)} cihazdan fotoğraf yükle"></label></div></td>
      <td><div class="product-name-cell"><input class="name-input" aria-label="Ürün adı" data-pid="${esc(p.id)}" data-k="name" value="${esc(p.name)}">${stockBadge}</div></td>
      <td><input type="number" min="0" max="100000" step="1" aria-label="Adet" data-pid="${esc(p.id)}" data-k="qty" value="${Number(p.qty)||0}"></td>
      <td><input type="number" min="0" max="10000000" step="0.1" aria-label="Toplam gram" data-pid="${esc(p.id)}" data-k="grams" value="${Number(p.grams)||0}"></td>
      <td><input type="number" min="0" max="100000" step="0.1" aria-label="Baskı süresi saat" data-pid="${esc(p.id)}" data-k="hours" value="${Number(p.hours)||0}" placeholder="Saat"></td>
      <td>${fmt(c.gram)} g</td><td>${colorCell}</td><td>${money(c.filament)}</td><td title="(Baskı süresi ÷ adet) × yazıcı gücü (kW) × kWh fiyatı">${money(c.electric)}</td><td>${money(c.stand)}</td><td title="(Baskı süresi ÷ adet) × (yazıcı bedeli ÷ ömür)">${money(c.machine)}</td><td title="(Baskı süresi ÷ adet) × saatlik bakım fonu (nozzle, PTFE, PEI, dişli, fan)">${money(c.wear)}</td><td title="Fire oranı: %${fmt(x.wasteRate,1)}">${money(c.fire)}</td><td>${money(c.lighter)}</td><td${showExtra?'':' hidden'}>${money(c.extra)}</td><td class="money">${money(c.unit)}</td>
      <td><input class="sale-input" type="number" min="0" max="10000000" step="0.01" aria-label="Satış fiyatı" data-pid="${esc(p.id)}" data-k="sale" value="${Number(p.sale)||0}"></td>
      <td class="${c.profit>=0?'profit-positive':'profit-negative'}">${money(c.profit)}</td>
      <td class="money">${money(c.total)}</td>
      <td><div class="row-actions"><button class="detail-btn" data-product-detail="${esc(p.id)}" type="button" title="Ürün detayını aç">Detay</button><button class="delete-btn" data-delete="${esc(p.id)}" title="Ürünü sil" aria-label="Ürünü sil">×</button></div></td>`;
    rows.appendChild(tr); shownRows++;
  });
  if (!shownRows) {
    const empty = document.createElement('tr');
    empty.className = 'empty-row';
    empty.innerHTML = `<td colspan="22" data-label="">${query ? 'Aramaya uyan ürün yok.' : `“${esc(catalogName(activeCatalogId))}” kataloğunda henüz ürün yok. “Yeni ürün” ile ekleyebilirsin.`}</td>`;
    rows.appendChild(empty);
  }
  applyDeletedParamVisibility(rows.closest('table'));
  refreshTableLabels(rows.closest('table')); syncBulkToolbars();
  const all = state.products.map(p=>({p,c:calc(p,x)}));
  // Maliyet analizi FİİLEN ÜRETİLMİŞ ürünleri yansıtır: maliyet, üretim kayıtlarındaki toplam
  // üretilen adet üzerinden hesaplanır; satış sonrası stok 0'a düşse de maliyet silinmez.
  // Hiç üretim yapılmadıysa tüm kalemler 0 kalır.
  const produced = all
    .map(item => ({...item, producedQty: producedQtyOf(item.p)}))
    .filter(item => item.producedQty > 0);
  const units = produced.reduce((sum,item)=>sum+item.producedQty,0);
  const total = produced.reduce((sum,item)=>sum+item.c.unit*item.producedQty,0);
  // Üstteki dört kart yalnızca AKTİF KATALOĞU gösterir.
  const inActiveCatalog = item => productCatalogId(item.p) === activeCatalogId;
  const catProduced = produced.filter(inActiveCatalog);
  const activeName = catalogName(activeCatalogId);
  $('statProducts').textContent = all.filter(inActiveCatalog).length;
  $('statCost').textContent = money(catProduced.reduce((sum,item)=>sum+item.c.unit*item.producedQty,0));
  if ($('statProductsCaption')) $('statProductsCaption').textContent = `${activeName} kataloğundaki ürünler`;
  // Hazır mamul stoğu kartı canlı stoğu gösterir (maliyet kartından ayrı hesaplanır).
  $('statUnits').textContent = fmt(all.filter(inActiveCatalog).reduce((sum,item)=>sum+readyStockOf(item.p),0),0);
  if ($('statUnitsCaption')) $('statUnitsCaption').textContent = `${activeName} · hazır mamul stok adedi`;
  if ($('statCostCaption')) $('statCostCaption').textContent = `${activeName} · üretilen ürünlerin maliyeti`;
  const plannedTotal = all.reduce((sum,item)=>sum+item.c.total,0);
  const catalogTotal = all.filter(item => productCatalogId(item.p) === activeCatalogId).reduce((sum,item)=>sum+item.c.total,0);
  $('totalFooter').textContent = `${catalogName(activeCatalogId)} · toplam maliyet: ${money(catalogTotal)}`;
  $('rowCount').textContent = `${countProductsIn(activeCatalogId)} ürün`;
  const costs = [
    ['Filament',produced.reduce((s,a)=>s+a.c.filament*a.producedQty,0)],
    ['Elektrik',produced.reduce((s,a)=>s+a.c.electric*a.producedQty,0)],
    ['Stand',produced.reduce((s,a)=>s+a.c.stand*a.producedQty,0)],
    ['Makine amortismanı',produced.reduce((s,a)=>s+a.c.machine*a.producedQty,0)],
    ['Aşınma & bakım',produced.reduce((s,a)=>s+a.c.wear*a.producedQty,0)],
    ['Fire payı',produced.reduce((s,a)=>s+a.c.fire*a.producedQty,0)],
    ['Çakmak',produced.reduce((s,a)=>s+a.c.lighter*a.producedQty,0)]
  ];
  const extraTotal = produced.reduce((s,a)=>s+a.c.extra*a.producedQty,0);
  if (extraTotal > 0) costs.push(['Ek giderler', extraTotal]);
  const totalCost = costs.reduce((sum,item)=>sum+item[1],0);
  const palette = ['#6657e8','#2996d6','#e89a42','#22a77a','#d65c78','#b05ce0','#3aa4a1','#8b8f9c'];
  let cumulative = 0;
  const gradient = costs.map(([name,value],index)=>{
    const pct = totalCost>0 ? value/totalCost*100 : 0;
    const start = cumulative; cumulative += pct;
    return `${palette[index]} ${start}% ${cumulative}%`;
  });
  chartData.cost = { costs, total: totalCost, palette };
  const costSig = JSON.stringify(costs.map(item => Math.round(item[1] * 100)));
  if (chartSig.cost !== costSig) {
    chartSig.cost = costSig;
    $('costBreakdown').innerHTML = costs.map(([name,value],index)=>{
      const pct = totalCost>0 ? value/totalCost*100 : 0;
      return `<div class="break-row"><span class="break-name"><i style="background:${palette[index]}"></i>${name}</span><div class="bar-track"><div class="bar-fill" data-v="${Math.max(0,pct).toFixed(2)}" style="width:0%;background:${palette[index]}"></div></div><span class="break-value">${money(value)} <small>%${fmt(pct,1)}</small></span></div>`;
    }).join('');
    playCostChart(isPageActive('analysis'));   // görünürse animasyonlu; değilse son hâliyle çiz
  }
  if ($('costChartCaption')) {
    $('costChartCaption').textContent = produced.length
      ? `Bugüne kadar üretilen ${fmt(units,0)} adet ürünün güncel maliyeti (satılmış olsalar da dahildir). Üretim yoksa değer 0 olur.`
      : 'Üretilmiş ürün yok; hiç üretim yapılmadığı için maliyet 0.';
  }
  // Üretilen ürünlerin maliyet tablosu (maliyet analizi sayfası).
  const producedRows = $('producedCostRows');
  if (producedRows) {
    producedRows.innerHTML = produced.map(({p, c, producedQty}) => `<tr>
      <td>${esc(p.name || 'İsimsiz ürün')}</td>
      <td>${fmt(producedQty,0)}</td>
      <td class="money">${money(c.unit)}</td>
      <td class="money">${money(c.unit * producedQty)}</td>
      <td>${money(p.sale)}</td>
      <td class="${c.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${money(c.profit)}</td>
    </tr>`).join('');
    if ($('producedCostTag')) $('producedCostTag').textContent = `${produced.length} ürün · ${fmt(units,0)} adet`;
    if ($('producedCostEmpty')) $('producedCostEmpty').style.display = produced.length ? 'none' : 'block';
    refreshTableLabels(producedRows.closest('table'));
  }
  renderSaleProductOptions();
  renderInventory();
  if ($('productDetailModal') && !$('productDetailModal').hidden) renderProductDetail();
}
// Satış formlarındaki katalog filtresi ve ürün arama yardımcıları (tekli ve paket satış ortak kullanır).
function searchKey(value) { return String(value ?? '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim(); }
function fillCatalogFilter(select) {
  if (!select) return;
  const list = catalogList();
  const sig = list.map(c => `${c.id}:${c.name}`).join('|');
  if (select.dataset.sig === sig) return;
  const previous = select.value || 'all';
  select.dataset.sig = sig;
  select.innerHTML = '<option value="all">Tüm kataloglar</option>' + list.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  select.value = [...select.options].some(o => o.value === previous) ? previous : 'all';
}
function saleProductOptions({catalogId, query, keepId}) {
  const terms = searchKey(query).split(' ').filter(Boolean);
  const all = !catalogId || catalogId === 'all';
  const matches = state.products.filter(p => {
    if (keepId && sameProductId(p.id, keepId)) return true;
    if (!all && productCatalogId(p) !== catalogId) return false;
    if (!terms.length) return true;
    const hay = searchKey(`${p.name || ''} ${catalogName(productCatalogId(p))}`);
    return terms.every(t => hay.includes(t));
  });
  const opt = p => `<option value="${esc(p.id)}">${esc(p.name || 'İsimsiz ürün')} · hazır ${fmt(readyStockOf(p),0)} adet</option>`;
  if (all && catalogList().length > 1) {
    const groups = new Map();
    matches.forEach(p => { const id = productCatalogId(p); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(p); });
    const html = catalogList().filter(c => groups.has(c.id)).map(c => `<optgroup label="${esc(c.name)}">${groups.get(c.id).map(opt).join('')}</optgroup>`).join('');
    return {html, count: matches.length};
  }
  return {html: matches.map(opt).join(''), count: matches.length};
}
function renderSaleProductOptions() {
  if (typeof syncPackageProducts === 'function') syncPackageProducts();
  const select = $('saleProduct');
  if (!select) return;
  fillCatalogFilter($('saleCatalogFilter'));
  if (!state.products.length) { select.innerHTML = '<option value="">Önce ürün ekle</option>'; return; }
  const previous = select.value;
  const {html, count} = saleProductOptions({catalogId: $('saleCatalogFilter')?.value || 'all', query: $('saleProductSearch')?.value || ''});
  select.innerHTML = count ? html : '<option value="">Aramaya uyan ürün yok</option>';
  if (count && [...select.options].some(o => o.value === previous)) select.value = previous;
  // Filtre/arama seçili ürünü değiştirdiyse birim fiyat da yeni ürüne göre dolsun.
  if (previous && select.value && select.value !== previous) {
    const p = productById(select.value);
    if (p && Number(p.sale) > 0 && $('salePrice')) $('salePrice').value = p.sale;
  }
}
// Filament fiyat kayıtları: maliyet geçmişindeki filament değişimleri + alım kayıtları.
function filamentPricePoints() {
  return costHistory
    .filter(h=>h.key==='filamentPrice' && Number.isFinite(Number(h.newValue)))
    .sort((a,b)=>String(a.date).localeCompare(String(b.date)));
}
function renderInventory() {
  if (!$('colorStockRows')) return;
  const x = params();
  const stock = stockCalc(x);
  // --- Stok kartları ---
  $('stockCurrent').textContent = `${fmt(stock.stockKg,2)} kg`;
  $('stockNeeded').textContent = `${fmt(stock.neededKg,2)} kg`;
  const remainingEl = $('stockRemaining');
  remainingEl.textContent = `${fmt(stock.remaining,2)} kg`;
  remainingEl.classList.toggle('is-bad', stock.remaining < 0);
  const bottleneck = [...stock.items].sort((a,b)=>b.shortfall-a.shortfall || a.producible-b.producible)[0];
  $('stockBottleneck').textContent = bottleneck ? (bottleneck.p.name || 'İsimsiz ürün') : '—';
  $('stockBottleneckNote').textContent = bottleneck
    ? (bottleneck.shortfall > 0 ? `${fmt(bottleneck.shortfall,0)} adet eksik` : `${fmt(bottleneck.producible,0)} adet basılabilir`)
    : 'Stok sınırı';
  const hasShortage = stock.colorRows.some(row => row.remaining < -0.0005) || stock.items.some(item => item.shortfall > 0);
  $('stockTag').textContent = stock.stockKg > 0 && !hasShortage ? 'Stok yeterli' : 'Stok uyarısı';

  // --- Renk bazlı stok tablosu ---
  if ($('colorStockTag')) $('colorStockTag').textContent = `${stock.colorRows.length} renk`;
  const colorRowsEl = $('colorStockRows');
  if (colorRowsEl) {
    colorRowsEl.innerHTML = stock.colorRows.map(row=>{
      const short = row.remaining < -0.0005;
      const low = row.stockKg > 0 && stock.minStockKg > 0 && row.stockKg < stock.minStockKg;
      const status = row.stockKg <= 0
        ? '<span class="status-pill neutral">Stok yok</span>'
        : short
          ? `<span class="status-pill danger">${fmt(-row.remaining,2)} kg eksik</span>`
          : low
            ? '<span class="status-pill warn">Kritik</span>'
            : '<span class="status-pill ok">Yeterli</span>';
      return `<tr>
        <td><span class="color-name has-spool" title="Makara doluluğu 1 kg baz alınarak gösterilir">${spoolSvg(colorSwatch(row.name), row.stockKg)}<span>${esc(row.name)}</span></span></td>
        <td class="stock-readonly-cell" title="Stok miktarı buradan değiştirilemez; Bakım ve Gider sekmesindeki filament alımını kullan"><strong>${fmt(row.stockKg,3)}</strong> <small class="muted">kg</small></td>
        <td title="Alım fiyatlarının gram ağırlıklı ortalaması">${money(row.avgPrice)} <small class="muted">/ kg</small></td>
        <td>${fmt(row.neededKg,2)} kg</td>
        <td class="${short?'is-bad':'is-good'}">${fmt(row.remaining,2)} kg</td>
        <td>${status}</td>
      </tr>`;
    }).join('');
  }
  if ($('colorStockEmpty')) $('colorStockEmpty').style.display = stock.colorRows.length ? 'none' : 'block';
  const colorList = $('stockColorList');
  if (colorList) colorList.innerHTML = stock.colorRows.map(row=>`<option value="${esc(row.name)}"></option>`).join('');

  // --- Uyarı listesi ---
  const alerts = [];
  if (stock.stockKg <= 0) alerts.push(['danger','Depoda filament görünmüyor. Aşağıdaki stok girişinden renk ve miktar ekle.']);
  else if (stock.minStockKg > 0 && stock.stockKg < stock.minStockKg) alerts.push(['danger',`Kritik stok: toplam ${fmt(stock.stockKg,2)} kg, belirlediğin ${fmt(stock.minStockKg,2)} kg eşiğinin altında.`]);
  if (stock.stockKg > 0 && stock.neededKg > stock.stockKg) alerts.push(['danger',`Planı tamamlamak için toplam ${fmt(stock.neededKg-stock.stockKg,2)} kg filament eksik.`]);
  stock.colorRows.filter(row=>row.stockKg<=0 && row.neededKg>0).forEach(row=>{
    alerts.push(['warn',`"${row.name}" rengi için stok yok; plan ${fmt(row.neededKg,2)} kg gerektiriyor.`]);
  });
  stock.colorRows.filter(row=>row.stockKg>0 && row.remaining<-0.0005).forEach(row=>{
    alerts.push(['danger',`"${row.name}" rengi plana ${fmt(-row.remaining,2)} kg yetmiyor.`]);
  });
  stock.items.filter(item=>item.shortfall>0 && item.gpu>0).forEach(item=>{
    const reason = item.colored ? 'renk stoğu' : 'stok';
    alerts.push(['warn',`"${item.p.name || 'İsimsiz ürün'}" için ${reason} ${fmt(item.producible,0)} adede yetiyor; plan ${fmt(item.qty,0)} adet.`]);
  });
  if (!alerts.length) alerts.push(['ok','Stok, mevcut üretim planını karşılamaya yeterli görünüyor.']);
  if ($('stockAlerts')) $('stockAlerts').innerHTML = alerts.map(([type,text])=>`<div class="alert-item ${type}"><span class="alert-dot"></span><p>${esc(text)}</p></div>`).join('');


  // --- Enflasyon özeti ---
  const points = filamentPricePoints();
  const current = x.filamentPrice;
  $('inflCurrent').textContent = money(current);
  let base = current, baseDate = null;
  if (points.length) {
    const first = points[0];
    base = Number(first.oldValue) > 0 ? Number(first.oldValue) : Number(first.newValue);
    baseDate = new Date(first.date);
  }
  $('inflFirst').textContent = points.length ? money(base) : '—';
  $('inflFirstDate').textContent = points.length && baseDate && !Number.isNaN(baseDate.getTime())
    ? `${baseDate.toLocaleDateString('tr-TR')} · ${points.length} kayıt` : 'Kayıt yok';
  const changePct = base > 0 ? (current-base)/base*100 : 0;
  const changeEl = $('inflChange');
  changeEl.textContent = points.length ? `${changePct>=0?'+':''}${fmt(changePct,1)}%` : '—';
  changeEl.classList.toggle('is-good', changePct < 0);
  changeEl.classList.toggle('is-bad', changePct > 0);
  $('inflChangeNote').textContent = points.length ? `${money(current-base)} fark / kg` : 'İlk kayda göre';
  const totalGrams = state.products.reduce((sum,p)=>sum+(Number(p.grams)||0),0);
  $('inflImpact').textContent = points.length ? money(totalGrams*(current-base)/1000) : '—';
  $('inflImpact').classList.toggle('is-bad', totalGrams*(current-base) > 0);
  $('inflImpact').classList.toggle('is-good', totalGrams*(current-base) < 0);

  // --- Fiyat bar grafiği (son 12 kayıt + güncel) ---
  const series = points.slice(-12).map(pt=>({label:new Date(pt.date).toLocaleDateString('tr-TR',{day:'2-digit',month:'2-digit'}),price:Number(pt.newValue)||0}));
  series.push({label:'Güncel',price:current,current:true});
  const maxPrice = Math.max(...series.map(s=>s.price),1);
  const barSig = JSON.stringify(series);
  if (chartSig.price !== barSig) {
    chartSig.price = barSig;
    $('priceBars').innerHTML = series.map(s=>`<div class="price-bar${s.current?' current':''}" title="${esc(s.label)}: ${money(s.price)}"><span class="price-bar-fill" data-v="${Math.max(6,(s.price/maxPrice)*100).toFixed(2)}" style="height:0%"></span><small>${esc(s.label)}</small></div>`).join('');
    playPriceBars(isPageActive('maintenance'));
  }

  // --- Enflasyon tablosu ---
  const rows = [...points].reverse();
  $('inflationRows').innerHTML = rows.map(pt=>{
    const oldPrice = Number(pt.oldValue)||0, newPrice = Number(pt.newValue)||0;
    const pct = oldPrice>0 ? (newPrice-oldPrice)/oldPrice*100 : 0;
    const date = new Date(pt.date);
    const dateText = Number.isNaN(date.getTime()) ? esc(pt.date) : date.toLocaleDateString('tr-TR');
    return `<tr><td>${dateText}</td><td>${esc(pt.source || 'Sistem')}</td><td>${money(oldPrice)}</td><td><strong>${money(newPrice)}</strong></td><td class="${pct>=0?'profit-negative':'profit-positive'}">${pct>=0?'+':''}${fmt(pct,1)}%</td><td>${esc(pt.note || '')}</td></tr>`;
  }).join('');
  $('inflationEmpty').style.display = rows.length ? 'none' : 'block';
  refreshTableLabels($('colorStockRows')?.closest('table'));
  refreshTableLabels($('inflationRows')?.closest('table'));
}
function saveStockEntry(event) {
  event.preventDefault();
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan stok kaydedilemez.'); return; }
  const color = sanitizeColorName($('stockAddColor').value);
  if (!color) { toast('Eklemek için bir renk adı gir.'); return; }
  if (!validateFormInputs($('stockForm'))) return;
  const kgParsed = parseStrictNumber($('stockAddKg').value,{min:0.01,max:100000});
  const priceParsed = parseStrictNumber($('stockAddPrice').value,{min:0.01,max:1000000});
  if (!kgParsed.ok || !priceParsed.ok) { toast('Stok miktarı ve alım fiyatı geçerli aralıkta olmalı.', 'error'); return; }
  const kg = kgParsed.value;
  const price = priceParsed.value;
  const dateValue = $('stockAddDate').value || todayISO();
  const previous = params().filamentPrice;
  const existing = normalizeStockEntry(filamentStock[color]);
  // Eski düz sayı kayıtlarında fiyat bilinmez; güncel filament fiyatı başlangıç ortalaması kabul edilir.
  const existingAvg = existing.weightedAveragePricePerKg ?? previous;
  const addedGrams = kg * 1000;
  const newGrams = existing.totalWeightGrams + addedGrams;
  // Ağırlıklı ortalama maliyet:
  // (mevcut gram × eski ortalama) + (eklenen gram × yeni alım fiyatı) ÷ toplam gram
  const newAvgPrice = newGrams > 0
    ? ((existing.totalWeightGrams * existingAvg) + (addedGrams * price)) / newGrams
    : price;
  const newStock = round3(newGrams / 1000);
  const priceChanged = price > 0 && Math.abs(price-previous) > 0.001;
  const updates = {};
  updates[`filamentStock/${color}`] = {
    kg: newStock,
    totalWeightGrams: Math.round(newGrams),
    weightedAveragePricePerKg: round4(newAvgPrice),
    lastPurchasePrice: price,
    updatedAt: Date.now()
  };
  // Alım bedeli gider olarak kaydedilir (alım silinirse gider de kalkar).
  const purchaseKey = filamentPurchasesRef.push().key;
  updates[`filamentPurchases/${purchaseKey}`] = {
    date: dateValue, color, kg: round3(kg), pricePerKg: round2(price),
    total: round2(kg * price), createdAt: Date.now()
  };
  if (priceChanged) updates[`catalogs/${activeCatalogId}/params/filamentPrice`] = price;
  let historyEntry = null;
  if (priceChanged) {
    const stamp = new Date(`${dateValue}T12:00:00`);
    const historyKey = historyRef.push().key;
    historyEntry = {
      id:historyKey, date:Number.isNaN(stamp.getTime())?new Date().toISOString():stamp.toISOString(),
      key:'filamentPrice', label:'Filament fiyatı (TL/kg)', oldValue:previous, newValue:price,
      source:'Alım kaydı', note:`${fmt(kg,2)} kg ${color} filament alımı`
    };
    updates[`costHistory/${historyKey}`] = historyEntry;
  }
  rootRef.update(updates)
    .then(() => {
      filamentStock[color] = updates[`filamentStock/${color}`];
      $('stockAddColor').value = color;
      if (priceChanged) {
        state.filamentPrice = price;
        if ($('filamentPrice')) $('filamentPrice').value = price;
        $('stockAddPrice').value = round2(newAvgPrice);
        lastCommittedParams = clone(params());
        if (historyEntry) { costHistory.unshift(historyEntry); renderCostHistory(); }
      }
      $('stockAddKg').value = 1;
      $('stockAddDate').value = todayISO();
      renderProducts(); renderSales(); renderInventory();
      toast(priceChanged
        ? `${color} stoğuna ${fmt(kg,2)} kg eklendi. Ağırlıklı ortalama fiyat ${money(newAvgPrice)} / kg; son alım ${money(price)} / kg.`
        : `${color} stoğuna ${fmt(kg,2)} kg filament eklendi. Ağırlıklı ortalama ${money(newAvgPrice)} / kg.`);
      toast(`${money(kg * price)} gider olarak kaydedildi.`, 'info');
      updateStockTotalPreview();
    })
    .catch(error => cloudError(error, 'stok girişi'));
}
function localDate(dateString) {
  const parts = String(dateString||'').split('-').map(Number);
  if (parts.length!==3 || parts.some(n=>!n)) return null;
  return new Date(parts[0],parts[1]-1,parts[2]);
}
function getPeriodBounds(period) {
  const now = new Date(); now.setHours(0,0,0,0);
  if (period==='all') return {start:null,end:null,label:'Tüm kayıtlar'};
  if (period==='week') {
    const start = new Date(now); const day = (start.getDay()+6)%7; start.setDate(start.getDate()-day);
    const end = new Date(start); end.setDate(end.getDate()+7);
    return {start,end,label:`${dateLabel(start)} – ${dateLabel(new Date(end.getTime()-86400000))}`};
  }
  const start = new Date(now.getFullYear(),now.getMonth(),1);
  const end = new Date(now.getFullYear(),now.getMonth()+1,1);
  return {start,end,label:start.toLocaleDateString('tr-TR',{month:'long',year:'numeric'})};
}
function dateLabel(date) { return date.toLocaleDateString('tr-TR',{day:'2-digit',month:'2-digit',year:'numeric'}); }
// Cari satış: gelecek tarihli, parasal etkileri "Satışı gerçekleştir" denene kadar işlenmeyen satış.
function isCariPending(sale) {
  return Boolean(sale && sale.cari && sale.cariState !== 'realized');
}
// Eski kayıtlarda müşteri adı yoksa hata vermeden "Belirtilmemiş" gösterilir.
function saleCustomerName(sale) {
  const name = String(sale && sale.customerName || '').trim();
  return name || 'Belirtilmemiş';
}
function readCustomerName(inputId) {
  const input = $(inputId);
  return input ? input.value.trim().replace(/\s+/g, ' ') : '';
}
function warnMissingCustomer(inputId) {
  const input = $(inputId);
  if (input) {
    input.classList.add('is-invalid');
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }
  toast('Müşteri adı zorunlu. Satışı kaydetmeden önce müşteri adını gir.', 'warning', { title: 'Müşteri adı gerekli' });
}
// Vadesi bugüne eşit veya geçmiş, ödenmemiş (bekleyen) cari satışlar.
function cariOverdueSales() {
  const today = todayISO();
  return sales
    .filter(sale => isCariPending(sale) && !sale.paid && localDate(sale.date) && String(sale.date) <= today)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.createdAt || 0) - (b.createdAt || 0));
}
function cariDelayDays(sale) {
  const due = localDate(sale && sale.date);
  if (!due) return 0;
  const today = new Date(); today.setHours(0, 0, 0, 0); due.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((today - due) / 86400000));
}
function cariDelayLabel(sale) {
  const days = cariDelayDays(sale);
  return days === 0 ? 'Bugün' : `${days} gün gecikme`;
}
function cariAlertSignature(records) {
  return `${todayISO()}|${records.map(s => s.id).join(',')}`;
}
/* Gecikmiş cari kayıtları için görsel uyarı bandını günceller. */
function refreshCariAlerts() {
  const overdue = cariOverdueSales();
  const banner = $('cariAlert');
  if (!banner) return;
  if (!overdue.length) {
    banner.hidden = true;
    cariAlertDismissedSig = '';
    return;
  }
  const total = overdue.reduce((sum, sale) => sum + (Number(sale.revenue) || 0), 0);
  const sig = cariAlertSignature(overdue);
  if (cariAlertDismissedSig === sig) {
    banner.hidden = true;
  } else {
    const meta = $('cariAlertMeta');
    if (meta) meta.innerHTML = `<b>${overdue.length}</b> kayıt · Toplam <b>${money(total)}</b>`;
    const list = $('cariAlertList');
    if (list) {
      list.innerHTML = overdue.map(sale => `<li>
        <b>${esc(saleCustomerName(sale))}</b>
        <span class="cari-alert-amount">${money(sale.revenue)}</span>
        <span>Vade: ${esc(sale.date)}</span>
        <span class="cari-alert-delay">${esc(cariDelayLabel(sale))}</span>
      </li>`).join('');
    }
    banner.hidden = false;
  }
}
function filteredSales() {
  const period = $('salesPeriod').value;
  const bounds = getPeriodBounds(period);
  const records = sales.filter(s=>{
    if (!bounds.start) return true;
    const date = localDate(s.date);
    return date && date>=bounds.start && date<bounds.end;
  });
  return {records:records.sort((a,b)=>String(b.date).localeCompare(String(a.date)) || (b.createdAt||0)-(a.createdAt||0)),bounds};
}
// Satışın hangi kataloğa ait olduğu: ürünün şu anki kataloğu (ürün silinmişse kayıttaki catalogId, o da yoksa varsayılan katalog).
function saleCatalogOfProduct(productId, sale) {
  const p = productById(productId);
  if (p) return productCatalogId(p);
  return sale && sale.catalogId && catalogs[sale.catalogId] ? sale.catalogId : DEFAULT_CATALOG_ID;
}
// Satışın net kârını kataloglara dağıtır → {katalogId: kâr}. Paket satışlarda ciro, kalemlerin liste fiyatı oranında;
// maliyet kalemin kendi maliyetiyle dağıtılır, böylece toplam her zaman paketin net kârına eşit kalır.
function saleProfitByCatalog(sale) {
  const out = {};
  const add = (id, value) => { out[id] = (out[id] || 0) + value; };
  if (sale && sale.type === 'package') {
    const raw = Array.isArray(sale.items) ? sale.items : Object.values(sale.items || {});
    const pq = Math.max(1, Number(sale.qty) || 1);
    const weightOf = it => (Number(it.unitListPrice) || 0) * (Number(it.qty) || 0);
    let totalWeight = raw.reduce((sum, it) => sum + weightOf(it), 0);
    const useQty = totalWeight <= 0;
    if (useQty) totalWeight = raw.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
    if (!raw.length || totalWeight <= 0) { add(DEFAULT_CATALOG_ID, Number(sale.profit) || 0); return out; }
    const revenue = Number(sale.revenue) || 0;
    raw.forEach(it => {
      const share = (useQty ? (Number(it.qty) || 0) : weightOf(it)) / totalWeight;
      add(saleCatalogOfProduct(it.productId, sale), revenue * share - (Number(it.lineCost) || 0) * pq);
    });
    return out;
  }
  add(saleCatalogOfProduct(sale && sale.productId, sale), Number(sale && sale.profit) || 0);
  return out;
}
function renderSales() {
  const {records,bounds} = filteredSales();
  $('salesRange').textContent = bounds.label;
  // Bekleyen cari satışlar listede görünür ama parasal toplamlara, kâra ve grafiğe işlenmez.
  const monetary = records.filter(s => !isCariPending(s));
  const qty = records.reduce((sum,s)=>sum+(Number(s.unitsTotal ?? s.qty)||0),0);   // paketlerde içerdeki ürün adetleri sayılır
  const revenue = monetary.reduce((sum,s)=>sum+(Number(s.revenue)||0),0);
  const cost = monetary.reduce((sum,s)=>sum+(Number(s.totalCost)||0),0);
  const profit = monetary.reduce((sum,s)=>sum+(Number(s.profit)||0),0);
  $('salesUnits').textContent = fmt(qty,0); $('salesRevenue').textContent = money(revenue);
  $('salesCost').textContent = money(cost); $('salesProfit').textContent = money(profit);
  // Seçili dönemdeki filament alım ve atık / hatalı baskı giderleri ile gider sonrası bakiye.
  const expense = purchasesInBounds(bounds).reduce((sum, p) => sum + purchaseTotalOf(p), 0);
  const wasteExpense = wasteCostInBounds(bounds);
  if ($('salesExpense')) $('salesExpense').textContent = money(expense);
  if ($('salesWaste')) $('salesWaste').textContent = money(wasteExpense);
  if ($('salesAfterExpense')) {
    const after = profit - expense - wasteExpense;
    $('salesAfterExpense').textContent = money(after);
    $('salesAfterExpense').classList.toggle('profit-negative', after < 0);
    $('salesAfterExpense').classList.toggle('profit-positive', after >= 0);
  }
  // Ana sayfadaki kâr kartı, dönem filtresinden bağımsız olarak gerçek satış kayıtlarından gelir.
  const realizedAll = sales.filter(s => !isCariPending(s));
  // Kart yalnızca aktif katalogun satışlarını gösterir.
  let catProfit = 0, catSales = 0;
  realizedAll.forEach(s => {
    const byCatalog = saleProfitByCatalog(s);
    if (Object.prototype.hasOwnProperty.call(byCatalog, activeCatalogId)) { catProfit += byCatalog[activeCatalogId]; catSales++; }
  });
  $('statProfit').textContent = money(catProfit);
  $('statProfitCaption').textContent = catSales ? `${catalogName(activeCatalogId)} · ${catSales} satış kaydından` : `${catalogName(activeCatalogId)} · henüz satış kaydı yok`;
  // Arama açıksa tablo tüm dönemlerde arar; üstteki kartlar seçili döneme göre kalır.
  const tableRecords = visibleSalesRecords(records);
  updateSalesSearchInfo(tableRecords.length);
  $('salesEmpty').style.display = tableRecords.length ? 'none' : 'block';
  $('salesRows').innerHTML = tableRecords.map(s=>{
    const cariPending = isCariPending(s);
    const dash = '<span class="muted">—</span>';
    const moneyCell = value => cariPending ? dash : money(value);
    const rowActions = `<div class="sale-actions"><button class="detail-btn" data-sale-detail="${esc(s.id)}" type="button">Fiyat detayı</button><button class="detail-btn edit-btn" data-sale-edit="${esc(s.id)}" type="button" title="Ürünleri, fiyatı, adedi ve diğer bilgileri düzenle">İçeriği düzenle</button><button class="detail-btn resell-btn" data-sale-resell="${esc(s.id)}" type="button" title="Bu satışın içeriğiyle yeni satış formunu doldur">${cariPending ? 'Satışı tekrar et' : 'Tekrar sat'}</button>${cariPending ? `<button class="detail-btn cari-postpone-btn" data-sale-postpone="${esc(s.id)}" type="button" title="Vade tarihini ileri bir tarihe ertele">Tarihi ertele</button><button class="detail-btn cari-realize-btn" data-sale-realize="${esc(s.id)}" type="button">Satışı gerçekleştir</button>` : ''}</div>`;
    const lastCell = cariPending
      ? `<button class="delete-btn cari-cancel-btn" data-sale-cari-cancel="${esc(s.id)}" title="Cari satışı iptal et" aria-label="Cari satışı iptal et">Cari satış iptal</button>`
      : `<button class="delete-btn" data-sale-delete="${esc(s.id)}" title="Satış kaydını sil" aria-label="Satış kaydını sil">×</button>`;
    return `<tr class="${s.type==='package'?'is-package':''}${cariPending?' is-cari-pending':''}">
    <td><input type="checkbox" class="row-select" data-select-sale="${esc(s.id)}" aria-label="Satışı seç" ${selectedSales.has(String(s.id))?'checked':''}></td><td>${esc(s.date)}</td><td class="customer-cell${saleCustomerName(s)==='Belirtilmemiş'?' is-unknown':''}">${esc(saleCustomerName(s))}</td><td>${saleNameCell(s)}</td><td>${saleQtyCell(s)}</td><td>${moneyCell(s.unitPrice)}</td><td class="money">${moneyCell(s.revenue)}</td><td>${moneyCell(s.unitCost)}</td><td>${moneyCell(s.totalCost)}</td><td class="${!cariPending && s.profit>=0?'profit-positive':''}${!cariPending && s.profit<0?'profit-negative':''}">${moneyCell(s.profit)}</td><td>${esc(s.note||'')}</td><td>${rowActions}</td><td>${lastCell}</td>
  </tr>`;
  }).join('');
  refreshTableLabels($('salesRows')?.closest('table')); syncBulkToolbars();
  renderCostHistory();
  renderSalesChart();
  renderReadyPackages();
}
function snapshotForSale(product, _ignored) {
  const x = catalogParamsOf(productCatalogId(product));
  const c = calc(product, x);
  return {
    params: clone(x),
    // Base64 fotoğraf her satışta kopyalanıp veritabanını şişirmesin diye snapshot'a eklenmez.
    product: { id: product.id, name: product.name || 'İsimsiz ürün', qty: Number(product.qty)||0, grams: Number(product.grams)||0, hours: Number(product.hours)||0, usesLighter: Boolean(product.usesLighter), colors: productColors(product) },
    breakdown: { filament:c.filament, electric:c.electric, stand:c.stand, machine:c.machine, wear:c.wear, fire:c.fire, lighter:c.lighter, extra:c.extra, unit:c.unit },
    capturedAt: new Date().toISOString()
  };
}
// Bir satışın makine bakım fonuna aktarılacak teorik payı:
// satılan adet × (parti toplam süresi ÷ parti adedi) × saatlik bakım ücreti.
function maintenanceShareForProduct(product, qty, x) {
  x = catalogParamsOf(productCatalogId(product));
  const batchQty = Math.max(0, Number(product?.qty) || 0);
  const batchHours = Math.max(0, Number(product?.hours) || 0);
  if (!batchQty || !batchHours) return 0;
  return round2((batchHours / batchQty) * Math.max(0, Number(qty) || 0) * Math.max(0, Number(x.wearCost) || 0));
}
function saveSale(event) {
  event.preventDefault();
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan satış kaydedilemez.'); return; }
  const customerName = readCustomerName('saleCustomer');
  if (!customerName) { warnMissingCustomer('saleCustomer'); return; }
  if (!validateFormInputs($('saleForm'))) return;
  const product = productById($('saleProduct').value);
  if (!product) { toast(state.products.length ? 'Satış için listeden bir ürün seç.' : 'Önce ürün maliyet tablosuna ürün ekle.'); return; }
  const qtyParsed = parseStrictNumber($('saleQty').value,{min:1,max:100000,integer:true});
  const priceParsed = parseStrictNumber($('salePrice').value,{min:0,max:10000000});
  if (!qtyParsed.ok || !priceParsed.ok) { toast('Adet ve fiyat geçerli aralıkta olmalı. Satış kaydedilmedi.', 'error'); return; }
  const qty = qtyParsed.value;
  const readyStock = readyStockOf(product);
  if (readyStock < qty) {
    toast(`${stockGuardMessage()}. "${product.name || 'İsimsiz ürün'}" için hazır ${fmt(readyStock,0)} adet var, ${fmt(qty,0)} adet satılamaz. Önce ürün detayından "Üret" ile üretim ekle.`, 'warning', {title:'Mamul stok yetersiz'});
    return;
  }
  const unitPrice = priceParsed.value;
  const x = params();
  const unitCost = calc(product, x).unit;
  const maintenanceShare = maintenanceShareForProduct(product, qty, x);
  const record = {
    date: $('saleDate').value || todayISO(), customerName,
    productId:product.id, productName:product.name || 'İsimsiz ürün',
    qty, unitPrice, unitCost, costSnapshot:snapshotForSale(product,x), maintenanceShare,
    revenue:qty*unitPrice, totalCost:qty*unitCost, profit:qty*(unitPrice-unitCost),
    note:$('saleNote').value.trim(), createdAt:Date.now()
  };
  commitSaleWithFinishedStock(record, [{productId:product.id, name:product.name || 'İsimsiz ürün', qty}], maintenanceShare)
    .then(() => {
      $('saleQty').value = 1; $('saleNote').value = ''; $('saleCustomer').value = '';
      toast(`Satış buluta kaydedildi. Net kâr: ${money(record.profit)}${maintenanceShare > 0 ? ` · Bakım fonuna ${money(maintenanceShare)} aktarıldı` : ''}`);
    })
    .catch(error => { if(!['insufficient-finished-stock','offline-stock-guard','transaction-aborted'].includes(error.message)) cloudError(error, 'satış kaydetme'); });
}

function recordParameterChanges() {
  flushParamWrites();
  const current = params();
  const labels = {
    filamentPrice:'Filament fiyatı (TL/kg)',standGrams:'Stand gramı (g)',
    lighterCost:'Çakmak toplu maliyeti (TL)',targetUnits:'Hedef adet',
    wasteRate:'Fire oranı (%)',printerPower:'Yazıcı gücü (W)',energyPrice:'Elektrik birim fiyatı (TL/kWh)',
    printerPrice:'Yazıcı bedeli (TL)',printerLifeHours:'Beklenen ömür (saat)',wearCost:'Bakım fonu (TL/saat)'
  };
  const changed = Object.keys(labels).filter(key => dirtyParamKeys.has(key) && Number(current[key])!==Number(lastCommittedParams[key]));
  const stamp = new Date().toISOString();
  changed.forEach(key=>{
    const entry = {date:stamp,key,label:`${catalogName(activeCatalogId)} · ${labels[key]}`,oldValue:Number(lastCommittedParams[key])||0,newValue:Number(current[key])||0,source:'Sistem'};
    if (cloudReady) {
      const ref = historyRef.push();
      entry.id = ref.key;
      ref.set(entry).catch(error => cloudError(error, 'fiyat geçmişi'));
      costHistory.unshift(entry);
    }
  });
  dirtyParamKeys.clear();
  lastCommittedParams = clone(current);
  renderCostHistory();
  if (changed.length && cloudReady) toast('Maliyet değişikliği buluta kaydedildi.');
}
function renderCostHistory() {
  const tbody = $('costHistoryRows');
  if (!tbody) return;
  const rows = [...costHistory].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  tbody.innerHTML = rows.slice(0,100).map(item=>{
    const date = new Date(item.date);
    const dateText = Number.isNaN(date.getTime()) ? esc(item.date) : `${date.toLocaleDateString('tr-TR')} ${date.toLocaleTimeString('tr-TR',{hour:'2-digit',minute:'2-digit'})}`;
    const units = {filamentPrice:' TL',lighterCost:' TL',printerPrice:' TL',energyPrice:' TL/kWh',standGrams:' g',targetUnits:' adet',wasteRate:' %',printerPower:' W',printerLifeHours:' saat',wearCost:' TL/saat'};
    const unit = units[item.key] || '';
    return `<tr><td>${dateText}</td><td>${esc(item.label)}</td><td>${fmt(item.oldValue)}${unit}</td><td><strong>${fmt(item.newValue)}${unit}</strong></td><td><button class="delete-btn" type="button" data-history-delete="${esc(item.id)}" aria-label="Maliyet değişim kaydını sil" title="Kaydı sil">×</button></td></tr>`;
  }).join('');
  $('historyEmpty').style.display = rows.length ? 'none' : 'block';
  refreshTableLabels(tbody.closest('table'));
}
function showSaleDetails(id) {
  const sale = sales.find(item=>String(item.id)===String(id));
  if (!sale) return;
  if (sale.type === 'package') { showPackageDetails(sale); return; }
  const snap = sale.costSnapshot;
  const p = snap?.params || {};
  const b = snap?.breakdown || {};
  $('saleDetailTitle').textContent = `${sale.productName} — satış detayları`;
  $('saleDetailSubtitle').textContent = `Satış tarihi: ${sale.date} · Kayıt anındaki fiyatlar gösteriliyor; bugünkü maliyetlerle yeniden hesaplanmıyor.`;
  const paramItems = [
    ['Filament fiyatı',p.filamentPrice===undefined?'Bu eski kayıtta saklanmamış':money(p.filamentPrice)+' / kg'],
    ['Fire oranı',p.wasteRate===undefined?'Bu eski kayıtta saklanmamış':`%${fmt(p.wasteRate,1)}`],
    ['Yazıcı gücü',p.printerPower===undefined?'Bu eski kayıtta saklanmamış':`${fmt(p.printerPower,0)} W`],
    ['Elektrik birim fiyatı',p.energyPrice===undefined?'Bu eski kayıtta saklanmamış':money(p.energyPrice)+' / kWh'],
    ['Yazıcı bedeli',p.printerPrice===undefined?'Bu eski kayıtta saklanmamış':money(p.printerPrice)],
    ['Beklenen ömür',p.printerLifeHours===undefined?'Bu eski kayıtta saklanmamış':`${fmt(p.printerLifeHours,0)} saat`],
    ['Bakım fonu',p.wearCost===undefined?'Bu eski kayıtta saklanmamış':money(p.wearCost)+' / saat'],
    ['Çakmak toplu maliyeti',p.lighterCost===undefined?'Bu eski kayıtta saklanmamış':money(p.lighterCost)],
    ['Stand filament miktarı',p.standGrams===undefined?'Bu eski kayıtta saklanmamış':fmt(p.standGrams)+' g'],
    ['Hedef adet',p.targetUnits===undefined?'Bu eski kayıtta saklanmamış':fmt(p.targetUnits,0)+' adet']
  ];
  const breakdownItems = [
    ['Filament / ürün',b.filament],['Elektrik / ürün',b.electric],['Stand / ürün',b.stand],['Makine amortismanı / ürün',b.machine],['Aşınma & bakım / ürün',b.wear],['Fire payı / ürün',b.fire],['Çakmak / ürün',b.lighter],
    ...(Number(b.extra) > 0 ? [['Ek giderler / ürün',b.extra]] : [])
  ];
  $('saleDetailContent').innerHTML = `
    <h3 class="detail-section-title">Satış anındaki değişken fiyatlar</h3>
    <div class="detail-grid">${paramItems.map(([label,value])=>`<div class="detail-item"><span>${esc(label)}</span><strong>${esc(String(value))}</strong></div>`).join('')}</div>
    <h3 class="detail-section-title">Ürün maliyetinin dökümü (birim başına)</h3>
    <div class="detail-meta"><span>Baskı süresi<strong>${fmt(snap?.product?.hours||0)} saat</strong></span></div>
    <div class="table-wrap"><table class="detail-table"><thead><tr><th>Gider kalemi</th><th>Birim maliyet</th></tr></thead><tbody>${breakdownItems.map(([label,value])=>`<tr><td>${esc(label)}</td><td>${value===undefined?'Eski kayıtta yok':money(value)}</td></tr>`).join('')}<tr><td><strong>Toplam birim maliyet</strong></td><td><strong>${money(sale.unitCost)}</strong></td></tr></tbody></table></div>
    <div class="detail-total"><span>Satış fiyatı / adet<strong>${money(sale.unitPrice)}</strong></span><span>Satılan adet<strong>${fmt(sale.qty,0)}</strong></span><span>Toplam ciro<strong>${money(sale.revenue)}</strong></span><span>Toplam maliyet<strong>${money(sale.totalCost)}</strong></span><span>Bu satışın net kârı<strong>${money(sale.profit)}</strong></span></div>
    ${!snap?'<p class="note">Bu satış, fiyat geçmişi özelliği eklenmeden önce kaydedilmiş. Eski maliyet bileşenleri bu kayıtta saklı olmadığı için sadece birim maliyet, toplam maliyet ve kâr gösterilebilir. Yeni satışlarda tüm fiyatlar ayrı ayrı kaydedilir.</p>':''}`;
  $('saleDetailModal').hidden = false;
}

/* =========================================================
 * KATALOGLAR
 * ========================================================= */
function normalizeCatalogName(value) { return String(value ?? '').trim().replace(/\s+/g, ' '); }
function nameKey(value) { return normalizeCatalogName(value).toLocaleLowerCase('tr-TR'); }
function catalogList() {
  return Object.values(catalogs).sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || String(a.name).localeCompare(String(b.name), 'tr'));
}
function findCatalogByName(name) {
  const key = nameKey(name);
  return catalogList().find(c => nameKey(c.name) === key) || null;
}
function productCatalogId(p) {
  const id = p && p.catalogId;
  return id && catalogs[id] ? id : DEFAULT_CATALOG_ID;
}
function catalogName(id) { return (catalogs[id] && catalogs[id].name) || DEFAULT_CATALOG_NAME; }
function catalogTag(p) { return catalogList().length > 1 ? ` · ${esc(catalogName(productCatalogId(p)))}` : ''; }
function countProductsIn(id) { return state.products.filter(p => productCatalogId(p) === id).length; }
function customParamsOf(cat) {
  return Object.entries((cat && cat.custom) || {}).map(([id, c]) => ({id, ...c})).filter(c => c && c.name);
}
function extraCostOf(cat) {
  return customParamsOf(cat).filter(c => c.addToCost).reduce((sum, c) => sum + (Number(c.value) || 0), 0);
}
// Özel parametrenin adet başına hesaplama şekli:
//   qty    → toplu tutar, ürünün parti adedine bölünür (varsayılan; her ürün için otomatik)
//   target → toplu tutar, katalogdaki hedef üretim adedine bölünür
//   unit   → tutar zaten adet başıdır, olduğu gibi eklenir
function costModeOf(c) { return c && (c.costMode === 'unit' || c.costMode === 'target') ? c.costMode : 'qty'; }
function costModeBadge(c) {
  const m = costModeOf(c);
  return m === 'unit' ? 'Adet başı olarak eklenir' : m === 'target' ? 'Hedef adede bölünür' : 'Ürün adedine bölünür';
}
function extraCostFor(cat, qty, targetUnits) {
  const q = Math.max(0, Number(qty) || 0), t = Math.max(1, Number(targetUnits) || 1);
  return customParamsOf(cat).filter(c => c.addToCost).reduce((sum, c) => {
    const v = Math.max(0, Number(c.value) || 0), m = costModeOf(c);
    return sum + (m === 'unit' ? v : m === 'target' ? v / t : (q > 0 ? v / q : 0));
  }, 0);
}
// Katalog parametrelerinin sayısal özeti. Aktif katalog için ekrandaki canlı değerler kullanılır.
function catalogParamsOf(catalogId) {
  if (catalogId === activeCatalogId) return params();
  const cat = catalogs[catalogId];
  const p = {};
  inputIds.forEach(k => {
    const v = Number(cat && cat.params && cat.params[k]);
    p[k] = cat && cat.hidden && cat.hidden[k] ? 0 : (Number.isFinite(v) ? v : defaults[k]);
  });
  p.targetUnits = Math.max(1, p.targetUnits);
  p.wasteRate = Math.min(90, p.wasteRate);
  p.extra = extraCostOf(cat);
  return p;
}
function rawCatalogParams(cat) {
  const out = {};
  inputIds.forEach(k => {
    const el = cat && cat.id === activeCatalogId ? $(k) : null;
    const v = el ? Number(el.value) : Number(cat && cat.params && cat.params[k]);
    out[k] = Number.isFinite(v) ? v : defaults[k];
  });
  return out;
}
function createCatalog(name, sourceId) {
  if (!cloudReady || !catalogsRef) return Promise.reject(new Error('Bulut bağlantısı yok.'));
  flushParamWrites();
  const source = catalogs[sourceId] || catalogs[DEFAULT_CATALOG_ID];
  const id = catalogsRef.push().key;
  const cat = {
    name, createdAt: Date.now(),
    params: rawCatalogParams(source),
    hidden: JSON.parse(JSON.stringify((source && source.hidden) || {})),
    custom: JSON.parse(JSON.stringify((source && source.custom) || {}))
  };
  catalogs[id] = {...cat, id};
  return catalogsRef.child(id).set(cat).then(() => id).catch(error => { delete catalogs[id]; throw error; });
}
function seedDefaultCatalog() {
  if (catalogSeeding || !paramsRef) return;
  catalogSeeding = true;
  paramsRef.once('value').then(snap => {
    const legacy = snap.val() || {};
    const p = {};
    inputIds.forEach(k => { const v = Number(legacy[k]); p[k] = Number.isFinite(v) ? v : defaults[k]; });
    return catalogsRef.child(DEFAULT_CATALOG_ID).transaction(cur => cur === null ? {name: DEFAULT_CATALOG_NAME, createdAt: 1, params: p} : undefined);
  }).catch(error => { catalogSeeding = false; cloudError(error, 'varsayılan katalog'); });
}
// catalogId'si olmayan mevcut ürünlerin hepsi "Çakmak Kılıfı" kataloğuna yazılır (bir kez).
function migrateProductCatalogs() {
  if (productCatalogsMigrated || !catalogsLoaded || !cloudReady || !state.products.length) return;
  productCatalogsMigrated = true;
  const updates = {};
  state.products.filter(p => !p.catalogId || !catalogs[p.catalogId]).forEach(p => { updates[`${p.id}/catalogId`] = DEFAULT_CATALOG_ID; });
  if (Object.keys(updates).length) productsRef.update(updates).catch(error => cloudError(error, 'ürünleri kataloğa taşıma'));
}
function setActiveCatalog(id) {
  if (!catalogs[id]) return;
  if (id === activeCatalogId) { renderCatalogBar(); return; }
  flushParamWrites();
  dirtyParamKeys.clear();
  activeCatalogId = id;
  prefSet('pc_catalog', id);
  selectedProducts.clear();
  renderParamPanel(true);
  lastCommittedParams = clone(params());
  if ($('productSelectAll')) $('productSelectAll').checked = false;
  renderCatalogBar(); renderProducts(); renderSales(); renderInventory();
}
function renderCatalogBar() {
  const name = catalogName(activeCatalogId);
  if ($('catalogCurrentName')) $('catalogCurrentName').textContent = name;
  if ($('catalogCurrentCount')) $('catalogCurrentCount').textContent = `${countProductsIn(activeCatalogId)} ürün`;
  if ($('paramCatalogChip')) $('paramCatalogChip').textContent = name;
}

/* ---------- Pencere yardımcısı: Esc, odak tuzağı, odağı geri verme ---------- */
function openDialog(modal, focusEl) {
  const previous = document.activeElement;
  modal.hidden = false;
  const onKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (modal._cancel) modal._cancel(); return; }
    if (event.key !== 'Tab') return;
    const list = [...modal.querySelectorAll('button,input:not([type=hidden]),select,textarea')].filter(el => !el.disabled && !el.closest('[hidden]') && el.offsetParent !== null);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  const onBackdrop = event => { if (event.target === modal && modal._cancel) modal._cancel(); };
  document.addEventListener('keydown', onKey, true);
  modal.addEventListener('mousedown', onBackdrop);
  (focusEl || modal.querySelector('button')).focus();
  return () => {
    modal.hidden = true;
    document.removeEventListener('keydown', onKey, true);
    modal.removeEventListener('mousedown', onBackdrop);
    modal._cancel = null;
    if (previous && previous.focus) previous.focus();
  };
}

/* ---------- Katalog seç ---------- */
function openCatalogPicker() {
  const modal = $('catalogPickModal'), list = $('catalogPickList');
  list.innerHTML = catalogList().map(c => `<button type="button" class="catalog-item" role="option" data-catalog="${esc(c.id)}" aria-selected="${c.id === activeCatalogId}"><span>${esc(c.name)}</span><small>${countProductsIn(c.id)} ürün${c.id === activeCatalogId ? ' · açık' : ''}</small></button>`).join('');
  let close = () => {};
  const done = () => close();
  modal._cancel = done;
  list.onclick = event => {
    const btn = event.target.closest('[data-catalog]');
    if (!btn) return;
    const id = btn.dataset.catalog;
    done();
    setActiveCatalog(id);
    toast(`“${catalogName(id)}” kataloğu açıldı.`, 'info');
  };
  $('catalogPickClose').onclick = done;
  $('catalogPickCreate').onclick = () => { done(); openCatalogCreate(); };
  close = openDialog(modal, list.querySelector('[aria-selected="true"]') || list.firstElementChild);
}

/* ---------- Katalog oluştur ---------- */
function openCatalogCreate() {
  if (!cloudReady || !catalogsLoaded) { toast('Kataloglar yüklenmeden yeni katalog oluşturulamaz.', 'warning'); return; }
  const modal = $('catalogCreateModal'), input = $('catalogCreateName'), source = $('catalogCreateSource'), err = $('catalogCreateError');
  input.value = ''; input.classList.remove('is-invalid'); input.removeAttribute('aria-invalid');
  err.hidden = true; err.textContent = '';
  source.innerHTML = catalogList().map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  source.value = catalogs[activeCatalogId] ? activeCatalogId : DEFAULT_CATALOG_ID;
  const close = openDialog(modal, input);
  const fail = message => { err.textContent = message; err.hidden = false; input.classList.add('is-invalid'); input.setAttribute('aria-invalid', 'true'); input.focus(); };
  modal._cancel = () => close();
  $('catalogCreateCancel').onclick = () => close();
  let busy = false;
  const submit = () => {
    if (busy) return;
    const name = normalizeCatalogName(input.value);
    if (!name) { fail('Katalog adı boş olamaz.'); return; }
    if (findCatalogByName(name)) { fail('Bu isimde bir katalog zaten var.'); return; }
    busy = true;
    createCatalog(name, source.value).then(id => {
      close(); setActiveCatalog(id);
      toast(`“${name}” kataloğu oluşturuldu; parametreler “${catalogName(source.value)}” kataloğundan kopyalandı.`, 'success');
    }).catch(error => { busy = false; cloudError(error, 'katalog oluşturma'); });
  };
  $('catalogCreateOk').onclick = submit;
  input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } };
  input.oninput = () => { err.hidden = true; input.classList.remove('is-invalid'); input.removeAttribute('aria-invalid'); };
}

/* ---------- Yeni ürün: katalog sorusu (zorunlu) ---------- */
function askProductCatalog() {
  return new Promise(resolve => {
    const modal = $('productCatalogModal'), input = $('productCatalogName'), err = $('productCatalogError');
    const ok = $('productCatalogOk'), cancel = $('productCatalogCancel'), step1 = $('productCatalogStep1'), step2 = $('productCatalogStep2');
    $('productCatalogList').innerHTML = catalogList().map(c => `<option value="${esc(c.name)}"></option>`).join('');
    input.value = catalogName(activeCatalogId);
    let step = 1, pendingName = '', busy = false;
    const showStep1 = () => {
      step = 1; step1.hidden = false; step2.hidden = true;
      $('productCatalogTitle').textContent = 'Ürün hangi kataloğa eklensin?';
      ok.textContent = 'Devam'; cancel.textContent = 'Vazgeç';
      input.focus(); input.select();
    };
    err.hidden = true; err.textContent = ''; showStep1();
    const close = openDialog(modal, input);
    const finish = value => { close(); resolve(value); };
    const back = () => { if (step === 2) showStep1(); else finish(null); };
    modal._cancel = back;
    cancel.onclick = back;
    input.oninput = () => { err.hidden = true; input.classList.remove('is-invalid'); input.removeAttribute('aria-invalid'); };
    ok.onclick = () => {
      if (busy) return;
      if (step === 1) {
        const name = normalizeCatalogName(input.value);
        if (!name) {
          err.textContent = 'Katalog seçmek zorunludur. Listeden bir katalog seç veya yeni bir ad yaz.';
          err.hidden = false; input.classList.add('is-invalid'); input.setAttribute('aria-invalid', 'true'); input.focus();
          return;
        }
        const found = findCatalogByName(name);
        if (found) { finish(found.id); return; }
        pendingName = name; step = 2; step1.hidden = true; step2.hidden = false;
        $('productCatalogTitle').textContent = 'Yeni katalog oluşturulsun mu?';
        $('productCatalogAsk').textContent = `“${name}” adında bir katalog yok. Yeni katalog oluşturulsun mu? Parametreler “${catalogName(activeCatalogId)}” kataloğundan kopyalanır.`;
        ok.textContent = 'Evet, oluştur'; cancel.textContent = 'Hayır, geri dön';
        ok.focus();
        return;
      }
      busy = true;
      createCatalog(pendingName, activeCatalogId)
        .then(id => { toast(`“${pendingName}” kataloğu oluşturuldu.`, 'success'); finish(id); })
        .catch(error => { busy = false; cloudError(error, 'katalog oluşturma'); });
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); ok.click(); } };
  });
}
async function addProduct() {
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan ürün eklenemez.'); return; }
  if (!catalogsLoaded) { toast('Kataloglar yükleniyor, birkaç saniye sonra tekrar dene.', 'warning'); return; }
  const catalogId = await askProductCatalog();
  if (!catalogId) return;
  const product = {name:'Yeni Ürün', qty:1, grams:0, hours:0, sale:0, usesLighter:true, photo:'', readyStock:0, catalogId, createdAt:Date.now()};
  productsRef.push(product)
    .then(() => {
      if (catalogId !== activeCatalogId) setActiveCatalog(catalogId);
      toast(`Yeni ürün “${catalogName(catalogId)}” kataloğuna eklendi.`);
    })
    .catch(error => cloudError(error, 'ürün ekleme'));
}

/* =========================================================
 * PARAMETRE PANELİ (katalog başına)
 * ========================================================= */
function paramCardHtml(key, value) {
  const m = PARAM_META[key];
  return `<div class="param-card" data-param-card="${key}">
    <label class="field"><span>${esc(m.label)} <small>${esc(m.unit)}</small></span><div class="input-wrap"><input id="${key}" data-param-key="${key}" type="number" min="${m.min}" max="${m.max}" step="${m.step}" value="${value}" readonly aria-readonly="true" tabindex="-1" title="Değeri değiştirmek için “Değiştir” düğmesine bas"><b>${esc(m.suffix)}</b></div></label>
    <div class="param-actions"><button type="button" class="param-btn" data-param-edit="${key}" aria-label="${esc(m.label)} parametresini değiştir">Değiştir</button><button type="button" class="param-btn danger" data-param-delete="${key}" aria-label="${esc(m.label)} parametresini sil">Sil</button></div>
  </div>`;
}
function customCardHtml(c) {
  return `<div class="param-card" data-custom-card="${esc(c.id)}">
    <label class="field"><span>${esc(c.name)}${c.unit ? ` <small>${esc(c.unit)}</small>` : ''}${c.addToCost ? `<em class="param-badge">${esc(costModeBadge(c))}</em>` : ''}</span><div class="input-wrap"><input id="cp_${esc(c.id)}" data-custom-id="${esc(c.id)}" type="number" min="0" max="1000000000" step="any" value="${Number(c.value) || 0}" aria-label="${esc(c.name)}" readonly aria-readonly="true" tabindex="-1" title="Değeri değiştirmek için “Değiştir” düğmesine bas"><b>${esc(c.unit || '#')}</b></div></label>
    <div class="param-actions"><button type="button" class="param-btn" data-custom-edit="${esc(c.id)}" aria-label="${esc(c.name)} parametresini değiştir">Değiştir</button><button type="button" class="param-btn danger" data-custom-delete="${esc(c.id)}" aria-label="${esc(c.name)} parametresini sil">Sil</button></div>
  </div>`;
}
function renderParamPanel(force) {
  const host = $('paramGroups');
  if (!host) return;
  const cat = catalogs[activeCatalogId] || {params: defaults, hidden: {}, custom: {}};
  const hidden = cat.hidden || {};
  const customs = customParamsOf(cat);
  const hiddenKeys = inputIds.filter(k => hidden[k]);
  const sig = [activeCatalogId, hiddenKeys.join(','), customs.map(c => `${c.id}|${c.name}|${c.unit || ''}|${c.addToCost ? costModeOf(c) : 0}`).join(';')].join('#');
  const valueOf = k => { const v = Number(cat.params && cat.params[k]); return Number.isFinite(v) ? v : defaults[k]; };
  if (force || sig !== paramPanelSig) {
    paramPanelSig = sig;
    const groups = PARAM_GROUPS.map(g => {
      const keys = g.keys.filter(k => !hidden[k]);
      return `<p class="input-group-title param-group-title">${esc(g.title)}</p>${keys.length ? `<div class="inputs-grid">${keys.map(k => paramCardHtml(k, valueOf(k))).join('')}</div>` : '<p class="param-empty">Bu gruptaki tüm parametreler silinmiş.</p>'}`;
    });
    if (customs.length) groups.push(`<p class="input-group-title param-group-title">Özel parametreler</p><div class="inputs-grid">${customs.map(customCardHtml).join('')}</div>`);
    host.innerHTML = groups.join('');
  }
  inputIds.forEach(k => {
    if (hidden[k]) { state[k] = 0; return; }
    if (dirtyParamKeys.has(k)) return;
    const el = $(k), v = valueOf(k);
    state[k] = v;
    if (el && document.activeElement !== el && String(el.value) !== String(v)) el.value = v;
  });
  customs.forEach(c => {
    const el = $(`cp_${c.id}`), v = Number(c.value) || 0;
    if (el && document.activeElement !== el && String(el.value) !== String(v)) el.value = v;
  });
  const restore = $('paramRestore');
  if (restore) {
    restore.hidden = !hiddenKeys.length;
    restore.innerHTML = hiddenKeys.length ? `<span>Silinen parametreler:</span>${hiddenKeys.map(k => `<button type="button" class="param-btn" data-param-restore="${k}" aria-label="${esc(PARAM_META[k].short)} parametresini geri getir">↺ ${esc(PARAM_META[k].short)}</button>`).join('')}` : '';
  }
  const th = $('thExtra');
  if (th) th.hidden = !customs.some(c => c.addToCost);
  renderCatalogBar();
}
function logParamHistory(key, label, oldValue, newValue, source) {
  if (!cloudReady) return;
  const ref = historyRef.push();
  const entry = {id: ref.key, date: new Date().toISOString(), key, label: `${catalogName(activeCatalogId)} · ${label}`, oldValue, newValue, source};
  ref.set(entry).catch(error => cloudError(error, 'fiyat geçmişi'));
  costHistory.unshift(entry);
  renderCostHistory();
}
function refreshAfterParamChange() { renderParamPanel(); renderProducts(); renderSales(); renderInventory(); }
async function deleteCoreParam(key) {
  const m = PARAM_META[key];
  const ok = await confirmDialog({
    title: `“${m.short}” silinsin mi?`,
    message: `Bu parametre yalnızca “${catalogName(activeCatalogId)}” kataloğunda silinir ve değeri 0 sayılır${key === 'targetUnits' ? ' (hedef adet en az 1 alınır)' : ''}. Diğer kataloglar etkilenmez. İstersen “Silinen parametreler” bölümünden geri getirebilirsin.`,
    confirmText: 'Sil', danger: true
  });
  if (!ok) return;
  const before = num(key);
  flushParamWrites();
  dirtyParamKeys.delete(key);
  const cat = catalogs[activeCatalogId];
  if (cat) { cat.hidden = {...(cat.hidden || {}), [key]: true}; }
  catalogsRef.child(`${activeCatalogId}/hidden/${key}`).set(true).catch(error => cloudError(error, 'parametre silme'));
  logParamHistory(key, `${m.short} (silindi)`, before, 0, 'Parametre silindi');
  state[key] = 0;
  lastCommittedParams = {...lastCommittedParams, [key]: 0};
  refreshAfterParamChange();
  toast(`“${m.short}” parametresi silindi.`, 'success');
}
function restoreCoreParam(key) {
  const cat = catalogs[activeCatalogId];
  if (!cat || !cat.hidden || !cat.hidden[key]) return;
  const hiddenCopy = {...cat.hidden}; delete hiddenCopy[key]; cat.hidden = hiddenCopy;
  catalogsRef.child(`${activeCatalogId}/hidden/${key}`).remove().catch(error => cloudError(error, 'parametreyi geri getirme'));
  renderParamPanel(true);
  lastCommittedParams = clone(params());
  refreshAfterParamChange();
  toast(`“${PARAM_META[key].short}” parametresi geri getirildi.`, 'success');
}
async function deleteCustomParam(id) {
  const cat = catalogs[activeCatalogId];
  const c = cat && cat.custom && cat.custom[id];
  if (!c) return;
  const ok = await confirmDialog({
    title: `“${c.name}” silinsin mi?`,
    message: `Bu özel parametre yalnızca “${catalogName(activeCatalogId)}” kataloğundan silinir.${c.addToCost ? ' Ürün maliyetlerine eklenen payı da kalkar.' : ''}`,
    confirmText: 'Sil', danger: true
  });
  if (!ok) return;
  const custom = {...cat.custom}; delete custom[id]; cat.custom = custom;
  catalogsRef.child(`${activeCatalogId}/custom/${id}`).remove().catch(error => cloudError(error, 'parametre silme'));
  refreshAfterParamChange();
  toast(`“${c.name}” parametresi silindi.`, 'success');
}

/* ---------- Formül motoru: sayılar, [parametre adı], + − × ÷ ve parantez (eval kullanılmaz) ---------- */
function evalFormula(text, vars) {
  const s = String(text ?? '').trim();
  let i = 0;
  const fail = message => { throw new Error(message); };
  const skip = () => { while (s[i] === ' ') i++; };
  const isMinus = c => c === '-' || c === '−';
  function expr() {
    let v = term();
    for (;;) {
      skip(); const c = s[i];
      if (c === '+') { i++; v += term(); }
      else if (isMinus(c)) { i++; v -= term(); }
      else return v;
    }
  }
  function term() {
    let v = unary();
    for (;;) {
      skip(); const c = s[i];
      if (c === '*' || c === '×' || c === 'x' || c === 'X') { i++; v *= unary(); }
      else if (c === '/' || c === '÷') { i++; const d = unary(); if (d === 0) fail('Sıfıra bölünemez.'); v /= d; }
      else return v;
    }
  }
  function unary() {
    skip();
    if (isMinus(s[i])) { i++; return -unary(); }
    if (s[i] === '+') { i++; return unary(); }
    return primary();
  }
  function primary() {
    skip();
    const c = s[i];
    if (c === '(') {
      i++; const v = expr(); skip();
      if (s[i] !== ')') fail('Parantez kapatılmamış.');
      i++; return v;
    }
    if (c === '[') {
      const j = s.indexOf(']', i);
      if (j < 0) fail('Köşeli parantez kapatılmamış.');
      const raw = s.slice(i + 1, j).trim();
      const key = raw.toLocaleLowerCase('tr-TR');
      if (!Object.prototype.hasOwnProperty.call(vars, key)) fail(`“${raw}” adında bir parametre yok.`);
      i = j + 1; return vars[key];
    }
    const m = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)/.exec(s.slice(i));
    if (!m) fail(i >= s.length ? 'Formül eksik: bir sayı veya parametre bekleniyor.' : `Formülde anlaşılmayan karakter: “${s[i]}”.`);
    i += m[0].length;
    return Number(m[0].replace(',', '.'));
  }
  if (!s) fail('Bir değer veya formül yaz.');
  const result = expr(); skip();
  if (i < s.length) fail(`Formülde anlaşılmayan bölüm: “${s.slice(i, i + 8)}”.`);
  if (!Number.isFinite(result)) fail('Sonuç geçerli bir sayı değil.');
  return result;
}
function paramVariableList() {
  const cat = catalogs[activeCatalogId] || {};
  const list = [];
  inputIds.forEach(k => { if (!(cat.hidden && cat.hidden[k])) list.push({label: PARAM_META[k].short, value: num(k), unit: PARAM_META[k].suffix}); });
  customParamsOf(cat).forEach(c => list.push({label: c.name, value: Number(c.value) || 0, unit: c.unit || ''}));
  return list;
}

/* ---------- Parametre değiştir / yeni parametre ---------- */
function openParamDialog({mode, key, customId}) {
  if (!cloudReady || !catalogsRef) { toast('Bulut bağlantısı kurulmadan parametre değiştirilemez.'); return; }
  if (!catalogs[activeCatalogId]) { toast('Katalog henüz yüklenmedi.', 'warning'); return; }
  const modal = $('paramEditModal');
  const nameEl = $('paramEditName'), unitEl = $('paramEditUnit'), formulaEl = $('paramEditFormula');
  const costEl = $('paramEditAddCost'), resultEl = $('paramEditResult'), errEl = $('paramEditError');
  const modeEl = $('paramEditCostMode'), modeRow = $('paramEditModeRow');
  const cat = catalogs[activeCatalogId];
  const custom = mode === 'custom' ? cat.custom && cat.custom[customId] : null;
  if (mode === 'custom' && !custom) return;
  const meta = mode === 'core' ? PARAM_META[key] : null;
  $('paramEditTitle').textContent = mode === 'new' ? 'Yeni parametre oluştur' : `Parametreyi değiştir`;
  $('paramEditHint').textContent = mode === 'core'
    ? `“${meta.label}” için yeni değeri sayılarla ve diğer parametrelerle dört işlem yaparak hesapla. Yalnızca “${cat.name}” kataloğu etkilenir.`
    : mode === 'custom'
      ? `“${custom.name}” parametresini sayılarla ve diğer parametrelerle dört işlem yaparak değiştir. Yalnızca “${cat.name}” kataloğu etkilenir.`
      : `Sayılar ve bu kataloğun diğer parametreleriyle dört işlem yaparak yeni parametre oluştur. Yalnızca “${cat.name}” kataloğuna eklenir.`;
  $('paramEditMeta').hidden = mode === 'core';
  $('paramEditCostRow').hidden = mode === 'core';
  nameEl.value = custom ? custom.name : ''; unitEl.value = custom ? (custom.unit || '') : '';
  costEl.checked = custom ? Boolean(custom.addToCost) : false;
  modeEl.value = custom ? costModeOf(custom) : 'qty';
  modeRow.hidden = mode === 'core' || !costEl.checked;
  formulaEl.value = mode === 'core' ? String(num(key)) : custom ? String(Number(custom.value) || 0) : '';
  errEl.hidden = true; errEl.textContent = '';
  nameEl.classList.remove('is-invalid'); formulaEl.classList.remove('is-invalid');
  const vars = paramVariableList();
  const varMap = {}; vars.forEach(v => { varMap[nameKey(v.label)] = v.value; });
  $('paramEditChips').innerHTML = vars.map(v => `<button type="button" class="chip-btn" data-chip="${esc(v.label)}">${esc(v.label)} <small>${esc(fmt(v.value, 2))}</small></button>`).join('');
  const roundFor = value => (meta && meta.step === 1) ? Math.round(value) : Math.round(value * 10000) / 10000;
  const unitPreview = value => {
    if (meta || !costEl.checked) return '';
    const m = modeEl.value, t = Math.max(1, num('targetUnits'));
    const text = m === 'unit' ? 'Her ürünün birim maliyetine olduğu gibi eklenir.'
      : m === 'target' ? `Hedef üretim adedi ${fmt(t, 0)} olduğu için adet başına ${money(value / t)} eklenir.`
      : `Her ürünün adedine bölünür; örn. 10 adetlik üründe adet başına ${money(value / 10)} eklenir.`;
    return `<br><small>${esc(text)}</small>`;
  };
  let computed = null;
  const update = () => {
    resultEl.classList.remove('is-error');
    try {
      const raw = evalFormula(formulaEl.value, varMap);
      computed = roundFor(raw);
      const unit = meta ? meta.suffix : unitEl.value.trim();
      resultEl.innerHTML = `Sonuç: <strong>${esc(fmt(computed, 4).replace(/,?0+$/, '').replace(/,$/, ''))}</strong> ${esc(unit)}${meta && meta.step === 1 && raw !== computed ? ' <small>(tam sayıya yuvarlandı)</small>' : ''}${unitPreview(computed)}`;
    } catch (error) {
      computed = null;
      resultEl.classList.add('is-error');
      resultEl.textContent = formulaEl.value.trim() ? error.message : 'Bir değer veya formül yaz; sonuç burada görünecek.';
    }
  };
  update();
  const close = openDialog(modal, mode === 'core' ? formulaEl : nameEl);
  modal._cancel = () => close();
  const insert = text => {
    const start = formulaEl.selectionStart ?? formulaEl.value.length, end = formulaEl.selectionEnd ?? start;
    formulaEl.value = formulaEl.value.slice(0, start) + text + formulaEl.value.slice(end);
    const pos = start + text.length; formulaEl.focus(); formulaEl.setSelectionRange(pos, pos);
    update();
  };
  modal.onclick = event => {
    const op = event.target.closest('[data-op]'); if (op) { insert(op.dataset.op); return; }
    const chip = event.target.closest('[data-chip]'); if (chip) insert(`[${chip.dataset.chip}]`);
  };
  formulaEl.oninput = update; unitEl.oninput = update;
  costEl.onchange = () => { modeRow.hidden = !costEl.checked; update(); };
  modeEl.onchange = update;
  const fail = (message, el) => { errEl.textContent = message; errEl.hidden = false; if (el) { el.classList.add('is-invalid'); el.focus(); } };
  const submit = () => {
    errEl.hidden = true; nameEl.classList.remove('is-invalid'); formulaEl.classList.remove('is-invalid');
    update();
    if (computed === null) { fail('Formülü düzeltmeden kaydedilemez.', formulaEl); return; }
    if (mode === 'core') {
      if (computed < meta.min || computed > meta.max) { fail(`Sonuç ${meta.min} ile ${meta.max} arasında olmalı (şu an ${computed}).`, formulaEl); return; }
      const el = $(key);
      if (el) el.value = computed;
      dirtyParamKeys.add(key);
      state[key] = computed;
      queueParamWrite(key, computed);
      recordParameterChanges();
      refreshAfterParamChange();
      close();
      toast(`“${meta.short}” güncellendi: ${fmt(computed, 2)} ${meta.suffix}`, 'success');
      return;
    }
    const name = normalizeCatalogName(nameEl.value);
    if (!name) { fail('Parametre adı zorunlu.', nameEl); return; }
    if (/[\[\]]/.test(name)) { fail('Parametre adında köşeli parantez kullanılamaz.', nameEl); return; }
    const taken = [...inputIds.map(k => PARAM_META[k].short), ...inputIds.map(k => PARAM_META[k].label), ...customParamsOf(cat).filter(c => c.id !== customId).map(c => c.name)];
    if (taken.some(t => nameKey(t) === nameKey(name))) { fail('Bu katalogda aynı adda bir parametre var.', nameEl); return; }
    if (computed < 0 || computed > 1000000000) { fail('Değer 0 ile 1.000.000.000 arasında olmalı.', formulaEl); return; }
    const id = customId || catalogsRef.child(`${activeCatalogId}/custom`).push().key;
    const record = {name, unit: unitEl.value.trim(), value: computed, addToCost: costEl.checked, ...(costEl.checked ? {costMode: modeEl.value} : {}), createdAt: custom ? (custom.createdAt || Date.now()) : Date.now()};
    cat.custom = {...(cat.custom || {}), [id]: record};
    catalogsRef.child(`${activeCatalogId}/custom/${id}`).set(record).catch(error => cloudError(error, 'parametre kaydetme'));
    refreshAfterParamChange();
    close();
    toast(mode === 'new' ? `“${name}” parametresi oluşturuldu.` : `“${name}” parametresi güncellendi.`, 'success');
  };
  $('paramEditCancel').onclick = () => close();
  $('paramEditOk').onclick = submit;
  formulaEl.onkeydown = nameEl.onkeydown = unitEl.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } };
}

/* ---------- Parametre paneli olayları (tek sefer, olay delegasyonu) ---------- */
function bindParamPanel() {
  const host = $('paramGroups');
  if (!host) return;
  // Parametre değerleri salt okunurdur; yalnızca "Değiştir" penceresinden (openParamDialog) güncellenir.
  host.addEventListener('click', event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.dataset.paramEdit) openParamDialog({mode: 'core', key: btn.dataset.paramEdit});
    else if (btn.dataset.paramDelete) deleteCoreParam(btn.dataset.paramDelete);
    else if (btn.dataset.customEdit) openParamDialog({mode: 'custom', customId: btn.dataset.customEdit});
    else if (btn.dataset.customDelete) deleteCustomParam(btn.dataset.customDelete);
  });
  $('paramRestore')?.addEventListener('click', event => {
    const btn = event.target.closest('[data-param-restore]');
    if (btn) restoreCoreParam(btn.dataset.paramRestore);
  });
  $('addParamBtn')?.addEventListener('click', () => openParamDialog({mode: 'new'}));
  $('catalogPickBtn')?.addEventListener('click', openCatalogPicker);
  $('catalogCreateBtn')?.addEventListener('click', openCatalogCreate);
  $('productSortSelect')?.addEventListener('change', event => { productSortMode = event.target.value; renderProducts(); });
}

/* ---------- Parametre ve ürün olayları ---------- */
bindParamPanel();
stockInputIds.forEach(id=>{
  const el = $(id); if (!el) return;
  el.addEventListener('input',()=>{ if(!validateNumericElement(el,{silent:true}))return; state[id]=num(id); renderProducts(); queueParamWrite(id, state[id]); });
  el.addEventListener('change',()=>{ if(!validateNumericElement(el)){el.value=state[id] ?? defaults[id];return;} state[id]=num(id); queueParamWrite(id, state[id]); renderInventory(); });
});
// Canvas içeriğini tarayıcının desteklediği en verimli formatta Base64 Data URL'e çevirir.
// WebP desteklenmiyorsa JPEG'e, o da yoksa tarayıcının varsayılan PNG çıktısına düşer.
function canvasToDataUrl(canvas, quality = 0.82) {
  const attempts = [
    ['image/webp', quality],
    ['image/webp', Math.max(0.55, quality - 0.18)],
    ['image/jpeg', quality],
    ['image/jpeg', Math.max(0.55, quality - 0.18)]
  ];
  let dataUrl = '';
  for (const [type, q] of attempts) {
    try { dataUrl = canvas.toDataURL(type, q); } catch (error) { continue; }
    if (dataUrl.startsWith(`data:${type}`)) break;
  }
  if (!dataUrl.startsWith('data:image/')) throw new Error('Görsel Base64 formatına dönüştürülemedi.');
  return dataUrl;
}
// Fotoğrafı en fazla 640 px olacak şekilde küçültür, düz arka planı temizler ve
// sonucu Realtime Database'de doğrudan saklanabilecek Base64 Data URL olarak döndürür.
function processPhotoFile(file, id) {
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan fotoğraf kaydedilemez.'); return; }
  const product = productById(id);
  if (!file || !product) return;
  if (!file.type.startsWith('image/')) { toast('Lütfen bir fotoğraf dosyası seç.'); return; }
  if (file.size > 12*1024*1024) { toast('Fotoğraf en fazla 12 MB olabilir.'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide=640, scale=Math.min(1,maxSide/Math.max(img.width,img.height));
        const canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(img.width*scale)); canvas.height=Math.max(1,Math.round(img.height*scale));
        const ctx=canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const bgResult=removeBackground(canvas);
        const dataUrl=canvasToDataUrl(canvas,0.82);
        // Realtime Database yazma boyutunu güvenli sınırda tut.
        if (dataUrl.length > 2_000_000) {
          toast('Fotoğraf Base64 olarak çok büyük. Daha düşük çözünürlüklü bir görsel seç.', 'error');
          return;
        }
        productsRef.child(id).update({photo:dataUrl})
          .then(() => {
            product.photo=dataUrl;
            renderProducts();
            const kb = Math.max(1, Math.round(dataUrl.length/1024));
            toast(bgResult==='done'
              ? `Fotoğraf arka planı temizlenerek ${canvas.width}×${canvas.height} px boyutunda Base64 olarak kaydedildi (${kb} KB).`
              : `Fotoğraf ${canvas.width}×${canvas.height} px boyutunda Base64 olarak kaydedildi (${kb} KB).`,
              'success');
          })
          .catch(error => cloudError(error,'fotoğrafı Realtime Database’e kaydetme'));
      } catch(error) {
        console.error('fotoğraf dönüştürme', error);
        toast('Fotoğraf Base64 formatına dönüştürülemedi.', 'error');
      }
    };
    img.onerror=()=>toast('Fotoğraf okunamadı.'); img.src=reader.result;
  };
  reader.onerror=()=>toast('Fotoğraf yüklenemedi.'); reader.readAsDataURL(file);
}

$('productRows').addEventListener('change',event=>{
  const fileInput = event.target.closest('input[data-photo-id]');
  if (fileInput) {
    const file = fileInput.files && fileInput.files[0];
    if (file) processPhotoFile(file, fileInput.dataset.photoId);
    return;
  }
  const el=event.target; if (!el.dataset.pid || !el.dataset.k) return;
  const product=productById(el.dataset.pid); if(!product)return;
  if (el.type==='number' && !validateNumericElement(el)) { el.value=product[el.dataset.k] ?? 0; return; }
  const key=el.dataset.k;
  if (key === 'name') {
    product.name = el.value;
    writeProductItem(product.id, {name: product.name});
  } else if (key === 'qty') {
    const qty = parseStrictNumber(el.value,{min:0,integer:true}).value;
    product.qty=qty;
    const fields = {qty};
    const raw = rawColors(product);
    if (raw.length) {
      const unit = raw.reduce((sum, color) => sum + Math.max(0, Number(color?.grams) || 0), 0);
      product.grams = Math.round(unit * qty * 100) / 100;
      fields.grams = product.grams;
    }
    writeProductItem(product.id, fields);
  } else if (key === 'grams') {
    const grams = parseStrictNumber(el.value,{min:0}).value;
    product.grams=grams;
    const fields = {grams};
    const qty = Math.max(0, Number(product.qty) || 0);
    const raw = rawColors(product).map(color => ({
      name: String(color?.name ?? ''),
      grams: Math.max(0, Number(color?.grams) || 0)
    }));
    if (raw.length && qty > 0) {
      // Toplam gram elle değiştirildiğinde renk gramları oransal olarak ölçeklenir.
      const targetUnit = grams / qty;
      const sum = raw.reduce((total, color) => total + color.grams, 0);
      product.colors = raw.map(color => ({
        name: color.name,
        grams: Math.round((sum > 0 ? color.grams * targetUnit / sum : targetUnit / raw.length) * 100) / 100
      }));
      fields.colors = product.colors;
    }
    writeProductItem(product.id, fields);
  } else {
    product[key] = Math.max(0, Number(el.value) || 0);
    writeProductItem(product.id, {[key]: product[key]});
  }
  renderProducts(); renderSales();
});
$('productRows').addEventListener('click',event=>{
  const detailButton=event.target.closest('[data-product-detail]');
  if(detailButton){openProductDetail(detailButton.dataset.productDetail);return;}
  const button=event.target.closest('[data-delete]');
  if (button) {
    const product=productById(button.dataset.delete); if(!product)return;
    if (!cloudReady) { toast('Bulut bağlantısı kurulmadan ürün silinemez.'); return; }
    confirmDialog({ title:'Ürünü sil', message:`"${product.name||'Ürün'}" ürünü silinecek. Satış geçmişindeki kayıtlar korunur.`, confirmText:'Ürünü sil', danger:true }).then(ok=>{
      if(!ok) return;
      const copy={...product}; delete copy.id;
      undoableDelete('product',product.id,copy,productsRef.child(product.id),`“${product.name||'Ürün'}”`);
    });
    return;
  }
  // Düzenlenebilir alanlara tıklanmadıysa satırın tamamı ürün detayını açar.
  if (event.target.closest('input, select, textarea, label, button, a')) return;
  const row = event.target.closest('tr[data-product-row]');
  if (row) openProductDetail(row.dataset.productRow);
});
$('salesRows').addEventListener('click',event=>{
  const detailButton=event.target.closest('[data-sale-detail]');
  if(detailButton){showSaleDetails(detailButton.dataset.saleDetail);return;}
  const editButton=event.target.closest('[data-sale-edit]');
  if(editButton){openSaleEdit(editButton.dataset.saleEdit);return;}
  const resellButton=event.target.closest('[data-sale-resell]');
  if(resellButton){openRepackageSale(resellButton.dataset.saleResell);return;}
  const postponeButton=event.target.closest('[data-sale-postpone]');
  if(postponeButton){openCariPostpone(postponeButton.dataset.salePostpone);return;}
  const realizeButton=event.target.closest('[data-sale-realize]');
  if(realizeButton){realizeCariSale(realizeButton.dataset.saleRealize);return;}
  const cariCancelButton=event.target.closest('[data-sale-cari-cancel]');
  if(cariCancelButton){cancelCariSale(cariCancelButton.dataset.saleCariCancel);return;}
  const button=event.target.closest('[data-sale-delete]'); if(!button)return;
  const record=sales.find(s=>String(s.id)===button.dataset.saleDelete);
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan satış silinemez.'); return; }
  confirmDialog({ title:'Satış kaydını sil', message:`${record?.productName||'Bu'} satış kaydı silinecek. Eski satış kayıtları yalnızca admin şifresiyle silinebilir.`, confirmText:'Kaydı sil', danger:true, requirePassword:true }).then(ok=>{
    if(!ok) return;
    if(!record)return;
    const copy={...record}; delete copy.id;
    undoableDelete('sale',record.id,copy,salesRef.child(record.id),`“${record.productName||'Satış'}”`);
  });
});
$('costHistoryRows').addEventListener('click',event=>{
  const button=event.target.closest('[data-history-delete]');
  if(!button) return;
  const id=button.dataset.historyDelete;
  const item=costHistory.find(entry=>String(entry.id)===String(id));
  if(!item) return;
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan kayıt silinemez.'); return; }
  confirmDialog({ title:'Değişim kaydını sil', message:`${item.label} değişim kaydı silinecek. Bu işlem geri alınamaz.`, confirmText:'Kaydı sil', danger:true }).then(ok=>{
    if(!ok) return;
    costHistory=costHistory.filter(entry=>String(entry.id)!==String(id));
    renderCostHistory(); renderInventory();
    historyRef.child(id).remove().catch(error=>cloudError(error,'fiyat geçmişi silme'));
    toast('Maliyet değişim kaydı buluttan silindi.');
  });
});
$('saleForm').addEventListener('submit',saveSale);

// Gecikmiş cari satış uyarı bandı: kapatma ve zorunlu müşteri alanı geri bildirimi.
$('cariAlertClose')?.addEventListener('click', () => {
  cariAlertDismissedSig = cariAlertSignature(cariOverdueSales());
  $('cariAlert').hidden = true;
});
['saleCustomer','pkgCustomer'].forEach(id => {
  const input = $(id);
  if (!input) return;
  input.addEventListener('input', () => {
    if (input.value.trim()) { input.classList.remove('is-invalid'); input.removeAttribute('aria-invalid'); }
  });
});

// Toplu seçim, yüzde zam ve geri alınabilir toplu silme.
$('productRows').addEventListener('change',event=>{
  const box=event.target.closest('[data-select-product]'); if(!box)return;
  const id=String(box.dataset.selectProduct); box.checked?selectedProducts.add(id):selectedProducts.delete(id); syncBulkToolbars();
});
$('salesRows').addEventListener('change',event=>{
  const box=event.target.closest('[data-select-sale]'); if(!box)return;
  const id=String(box.dataset.selectSale); box.checked?selectedSales.add(id):selectedSales.delete(id); syncBulkToolbars();
});
$('productSelectAll')?.addEventListener('change',event=>{state.products.filter(p=>productCatalogId(p)===activeCatalogId).forEach(p=>event.target.checked?selectedProducts.add(String(p.id)):selectedProducts.delete(String(p.id)));renderProducts();});
$('salesSelectAll')?.addEventListener('change',event=>{visibleSalesRecords().forEach(s=>event.target.checked?selectedSales.add(String(s.id)):selectedSales.delete(String(s.id)));renderSales();});
$('productBulkClear')?.addEventListener('click',()=>{selectedProducts.clear();renderProducts();});
$('salesBulkClear')?.addEventListener('click',()=>{selectedSales.clear();renderSales();});
$('productBulkRaise')?.addEventListener('click',async()=>{
  const parsed=parseStrictNumber($('productBulkPercent').value,{min:0,max:500}); if(!parsed.ok){toast('Zam oranı 0–500 arasında geçerli bir sayı olmalı.','warning');return;}
  const targets=state.products.filter(p=>selectedProducts.has(String(p.id))); if(!targets.length)return;
  const updates={}; targets.forEach(p=>{const sale=Math.round((Number(p.sale)||0)*(1+parsed.value/100)*100)/100;updates[`${p.id}/sale`]=sale;p.sale=sale;});
  try{await productsRef.update(updates);toast(`${targets.length} ürünün fiyatı %${fmt(parsed.value,1)} artırıldı.`,'success');renderProducts();}catch(error){cloudError(error,'toplu fiyat güncelleme');}
});
$('productBulkDelete')?.addEventListener('click',async()=>{
  const targets=state.products.filter(p=>selectedProducts.has(String(p.id))); if(!targets.length)return;
  if(!await confirmDialog({title:'Toplu ürün silme',message:`${targets.length} ürün 5 saniye boyunca geri alınabilir şekilde silinecek.`,confirmText:'Seçilenleri sil',danger:true}))return;
  selectedProducts.clear(); targets.forEach(p=>{const copy={...p};delete copy.id;undoableDelete('product',p.id,copy,productsRef.child(p.id),`“${p.name||'Ürün'}”`);});
});
$('salesBulkDelete')?.addEventListener('click',async()=>{
  const targets=sales.filter(s=>selectedSales.has(String(s.id)) && !isCariPending(s));
  if(!targets.length){
    if (sales.some(s=>selectedSales.has(String(s.id)) && isCariPending(s))) toast('Bekleyen cari satışlar toplu silinemez; satırındaki "Cari satış iptal" düğmesini kullan.', 'warning');
    return;
  }
  if(!await confirmDialog({title:'Toplu satış silme',message:`${targets.length} satış kaydı 5 saniye boyunca geri alınabilir şekilde silinecek. Bu işlem için admin şifresi gerekli.`,confirmText:'Seçilenleri sil',danger:true,requirePassword:true}))return;
  selectedSales.clear(); targets.forEach(s=>{const copy={...s};delete copy.id;undoableDelete('sale',s.id,copy,salesRef.child(s.id),`“${s.productName||'Satış'}”`);});
});

$('stockForm').addEventListener('submit',saveStockEntry);
['stockAddKg','stockAddPrice'].forEach(id => $(id)?.addEventListener('input', updateStockTotalPreview));
updateStockTotalPreview();
$('purchaseRows')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-purchase-delete]');
  if (btn) deletePurchase(btn.dataset.purchaseDelete);
});
$('saleProduct').addEventListener('change',()=>{const p=productById($('saleProduct').value); if(p && Number(p.sale)>0) $('salePrice').value=p.sale;});
$('saleCatalogFilter')?.addEventListener('change', renderSaleProductOptions);
$('saleProductSearch')?.addEventListener('input', renderSaleProductOptions);
// Arama kutusunda Enter, satış formunu göndermesin.
$('saleProductSearch')?.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
$('salesPeriod').addEventListener('change',renderSales);
$('closeSaleDetail').addEventListener('click',()=>$('saleDetailModal').hidden=true);
$('saleDetailModal').addEventListener('click',event=>{if(event.target===$('saleDetailModal')) $('saleDetailModal').hidden=true;});
document.addEventListener('keydown',event=>{
  if (event.key !== 'Escape') return;
  if ($('photoLightbox') && !$('photoLightbox').hidden) return; // önce lightbox kapanır
  if ($('productionModal') && !$('productionModal').hidden) { closeProductionModal(); return; }
  $('saleDetailModal').hidden = true;
  if ($('productDetailModal') && !$('productDetailModal').hidden) closeProductDetail();
});
$('addProduct').addEventListener('click',addProduct); $('addProductTop').addEventListener('click',addProduct);
$('searchInput').addEventListener('input',renderProducts);
$('saleDate').value=todayISO();
if ($('stockAddDate')) $('stockAddDate').value=todayISO();
if ($('stockAddPrice')) $('stockAddPrice').value=state.filamentPrice ?? defaults.filamentPrice;
window.addEventListener('beforeunload',()=>{ if (pendingWriteCount()) flushParamWrites(); });

/* =========================================================
 * ÜRÜN DETAY MODALI
 * Fotoğrafa, ürün satırına veya "Detay" düğmesine tıklanınca açılır.
 * Kullanılan renkler, renk başına gram ve büyük fotoğraf gösterilir.
 * ========================================================= */
function openProductDetail(id) {
  detailProductId = String(id);
  const modal = $('productDetailModal');
  if (!modal) return;
  modal.hidden = false;
  renderProductDetail();
}
function closeProductDetail() {
  const modal = $('productDetailModal');
  if (modal) modal.hidden = true;
  detailProductId = null;
}
function detailColorList(product) {
  return rawColors(product)
    .map(color => ({name: String(color?.name ?? ''), grams: Math.max(0, Number(color?.grams) || 0)}))
    .filter(color => color.name || color.grams > 0);
}
function saveDetailColors(colors) {
  const product = productById(detailProductId);
  if (!product) return;
  const clean = colors
    .map(color => ({name: sanitizeColorName(color.name), grams: Math.max(0, Number(color.grams) || 0)}))
    .filter(color => color.name || color.grams > 0);
  const qty = Math.max(0, Number(product.qty) || 0);
  const unit = clean.reduce((sum, color) => sum + color.grams, 0);
  product.colors = clean;
  product.grams = Math.round(unit * qty * 100) / 100;
  writeProductItem(product.id, {colors: clean.length ? clean : null, grams: product.grams});
  renderProducts(); renderSales();
}
function renderProductDetail() {
  const modal = $('productDetailModal');
  if (!modal || modal.hidden) return;
  const product = productById(detailProductId);
  if (!product) { closeProductDetail(); return; }
  const x = params();
  const c = calc(product, x);
  const qty = Math.max(0, Number(product.qty) || 0);
  const readyStock = readyStockOf(product);
  const colors = detailColorList(product);
  const gramPrice = x.filamentPrice / 1000;
  const totalUnitGrams = unitGrams(product);
  $('productDetailTitle').textContent = product.name || 'İsimsiz ürün';
  $('productDetailSubtitle').textContent = `${fmt(qty,0)} adet · ${fmt(totalUnitGrams,1)} g/adet · toplam ${fmt(totalUnitGrams*qty,1)} g filament`;
  const colorOptions = [...new Set([
    ...Object.keys(filamentStock || {}),
    ...colors.map(color => color.name)
  ].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr'));
  const colorRowsHtml = colors.length ? colors.map((color, index) => {
    const stockKg = stockKgOf(color.name);
    const colorGramPrice = colorAveragePrice(color.name, x.filamentPrice) / 1000;
    return `<div class="color-edit-row">
      <span class="color-dot" style="background:${colorSwatch(color.name)}"></span>
      <input class="color-name-input" list="productColorOptions" data-color-index="${index}" data-color-field="name" value="${esc(color.name)}" placeholder="Renk adı" aria-label="Renk adı" maxlength="24">
      <div class="input-wrap mini-input"><input type="number" min="0" max="100000" step="0.1" data-color-index="${index}" data-color-field="grams" value="${Number(color.grams)}" aria-label="Adet başına gram"><b>g/adet</b></div>
      <div class="color-edit-meta">Toplam <strong>${fmt(color.grams*qty,1)} g</strong> · ${money(color.grams*qty*colorGramPrice)} · Stok: ${stockKg > 0 ? `${fmt(stockKg,2)} kg` : 'yok'}</div>
      <button class="delete-btn" type="button" data-color-delete="${index}" title="Rengi üründen kaldır" aria-label="Rengi üründen kaldır">×</button>
    </div>`;
  }).join('') : '<p class="empty-inline">Bu ürüne henüz renk tanımlanmadı. Aşağıdan renk adı ve gram ekleyebilirsin.</p>';
  const metaItems = [
    ['Parti adedi', fmt(qty,0)],
    ['Hazır mamul stok', `${fmt(readyStock,0)} adet`],
    ['Baskı süresi', `${fmt(Number(product.hours)||0,1)} sa`],
    ['Birim maliyet', money(c.unit)],
    ['Satış fiyatı', money(product.sale)],
    ['Birim kâr', money(c.profit)],
    ['Toplam maliyet', money(c.total)]
  ];
  const productLogs = productionLogs.filter(log => sameProductId(log.productId, product.id)).slice(0, 6);
  const productionLogHtml = productLogs.length ? `
    <h3 class="detail-section-title">Son üretim kayıtları</h3>
    <div class="production-log-list">${productLogs.map(log => {
      const colorText = (Array.isArray(log.colors) ? log.colors : Object.values(log.colors || {}))
        .map(color => `${esc(color.name || 'Renk')} ${fmt(Number(color.grams)||0,1)} g`).join(' · ');
      return `<div class="production-log-row">
        <span class="production-log-date">${esc(String(log.date || ''))}</span>
        <span class="production-log-qty">+${fmt(Number(log.qty)||0,0)} adet</span>
        <span class="production-log-colors">${colorText || 'Renk kaydı yok'}</span>
        <span class="production-log-total">${fmt(Number(log.totalGrams)||0,1)} g</span>
        <button class="btn btn-ghost production-undo-btn" type="button" data-production-undo="${esc(log.id)}" title="Üretimi iptal et, filamenti stoğa iade et">↶ Geri al</button>
      </div>`;
    }).join('')}</div>` : '<p class="empty-inline">Henüz üretim kaydı yok. Üret düğmesiyle ilk üretimini ekle.</p>';
  $('productDetailInfo').innerHTML = `
    <div class="detail-catalog-row">
      <label class="field"><span>Katalog</span><select data-detail-catalog aria-label="Ürünün kataloğu">${catalogList().map(cat => `<option value="${esc(cat.id)}"${cat.id === productCatalogId(product) ? ' selected' : ''}>${esc(cat.name)}</option>`).join('')}</select></label>
      <small class="muted">Ürünü başka kataloğa taşırsan birim maliyeti o kataloğun parametreleriyle hesaplanır. Geçmiş satış kayıtları değişmez.</small>
    </div>
    <div class="detail-actions">
      <button class="btn btn-primary" type="button" data-production-open><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Üret</button>
      <span class="detail-actions-note">Mamul stoğa <strong>${fmt(readyStock,0)} adet</strong> hazır · Üretim hammadde stoğundan düşer.</span>
    </div>
    <div class="detail-grid product-detail-meta">${metaItems.map(([label,value])=>`<div class="detail-item"><span>${esc(label)}</span><strong>${esc(String(value))}</strong></div>`).join('')}</div>
    <h3 class="detail-section-title">Kullanılan renkler ve filament</h3>
    <div class="color-edit-list">${colorRowsHtml}</div>
    <div class="color-add-row">
      <input id="detailNewColor" list="productColorOptions" placeholder="Renk adı" maxlength="24" autocomplete="off" aria-label="Yeni renk adı">
      <div class="input-wrap mini-input"><input id="detailNewGrams" type="number" min="0" max="100000" step="0.1" placeholder="Gram" aria-label="Yeni rengin adet başına gramı"><b>g/adet</b></div>
      <button class="btn btn-primary" type="button" data-detail-add-color>＋ Renk ekle</button>
    </div>
    <datalist id="productColorOptions">${colorOptions.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
    <div class="detail-total"><span>Toplam filament<strong>${fmt(totalUnitGrams*qty,1)} g</strong></span><span>Filament maliyeti<strong>${money(c.filament*qty)}</strong></span><span>Renk çeşidi<strong>${fmt(colors.length,0)}</strong></span></div>
    ${productionLogHtml}`;
  const photoEl = $('productDetailPhoto');
  photoEl.innerHTML = product.photo
    ? `<button class="detail-photo-btn" type="button" data-detail-photo-open aria-label="Fotoğrafı büyüt" title="Büyütmek için tıkla"><img src="${product.photo}" alt="${esc(product.name||'Ürün')} fotoğrafı"><span class="detail-photo-hint">Büyüt ⤢</span></button>`
    : '<div class="detail-photo-empty">Fotoğraf yok</div>';
  if (product.photo) photoEl.innerHTML += '<button class="photo-upload detail-photo-upload" type="button" data-detail-photo-transparent title="Düz renkli arka planı siler">Arka planı şeffaflaştır</button>';
  photoEl.innerHTML += '<label class="photo-upload detail-photo-upload">Cihazdan Yükle<input type="file" accept="image/*" data-detail-photo-upload aria-label="Cihazdan ürün fotoğrafı yükle"></label>';
}
function removeDetailColor(index) {
  const product = productById(detailProductId);
  if (!product) return;
  const colors = detailColorList(product);
  colors.splice(index, 1);
  saveDetailColors(colors);
}
function addDetailColor() {
  const product = productById(detailProductId);
  if (!product) return;
  const nameInput = $('detailNewColor');
  const gramsInput = $('detailNewGrams');
  const name = sanitizeColorName(nameInput?.value);
  if (gramsInput && !validateNumericElement(gramsInput)) return;
  const grams = gramsInput ? parseStrictNumber(gramsInput.value,{min:0}).value : 0;
  if (!name && !grams) { toast('Renk adı veya gram gir.'); return; }
  const colors = detailColorList(product);
  colors.push({name, grams});
  if (nameInput) nameInput.value = '';
  if (gramsInput) gramsInput.value = '';
  saveDetailColors(colors);
  toast('Renk ürüne eklendi.');
}
function updateDetailColor(index, field, value) {
  const product = productById(detailProductId);
  if (!product) return;
  const colors = detailColorList(product);
  if (!colors[index]) return;
  if (field === 'name') colors[index].name = sanitizeColorName(value);
  else { const parsed=parseStrictNumber(value,{min:0}); if(!parsed.ok){toast('Gram değeri boş veya geçersiz olamaz.','warning');renderProductDetail(product);return;} colors[index].grams=parsed.value; }
  saveDetailColors(colors);
}
async function moveProductToCatalog(productId, targetId) {
  const product = productById(productId);
  if (!product || !catalogs[targetId]) return;
  const from = productCatalogId(product);
  if (from === targetId) return;
  if (!cloudReady || !productsRef) { toast('Bulut bağlantısı kurulmadan ürün taşınamaz.'); renderProductDetail(); return; }
  const name = product.name || 'İsimsiz ürün';
  const ok = await confirmDialog({
    title: 'Ürün başka kataloğa taşınsın mı?',
    message: `“${name}” ürünü “${catalogName(from)}” kataloğundan “${catalogName(targetId)}” kataloğuna taşınacak. Birim maliyeti “${catalogName(targetId)}” kataloğunun parametreleriyle yeniden hesaplanır. Geçmiş satış kayıtları değişmez.`,
    confirmText: 'Taşı'
  });
  if (!ok) { renderProductDetail(); return; }
  productsRef.child(product.id).update({catalogId: targetId}).then(() => {
    product.catalogId = targetId;
    selectedProducts.delete(String(product.id));
    closeProductDetail();
    renderCatalogBar(); renderProducts(); renderSales();
    toast(`“${name}” ürünü “${catalogName(targetId)}” kataloğuna taşındı. Görmek için “Katalog seç” ile o kataloğu aç.`, 'success');
  }).catch(error => { cloudError(error, 'ürünü kataloğa taşıma'); renderProductDetail(); });
}
if ($('productDetailModal')) {
  $('closeProductDetail').addEventListener('click', closeProductDetail);
  $('productDetailModal').addEventListener('click', event => {
    if (event.target === $('productDetailModal')) { closeProductDetail(); return; }
    const photoButton = event.target.closest('[data-detail-photo-open]');
    if (photoButton) {
      const product = productById(detailProductId);
      if (product?.photo) openLightbox(product.id, photoButton);
      return;
    }
    if (event.target.closest('[data-detail-photo-transparent]')) { makeProductPhotoTransparent(detailProductId); return; }
    if (event.target.closest('[data-production-open]')) { openProductionModal(detailProductId); return; }
    const undoBtn = event.target.closest('[data-production-undo]');
    if (undoBtn) { undoBtn.disabled = true; undoProduction(undoBtn.dataset.productionUndo).finally(() => { undoBtn.disabled = false; }); return; }
    const addButton = event.target.closest('[data-detail-add-color]');
    if (addButton) { addDetailColor(); return; }
    const deleteButton = event.target.closest('[data-color-delete]');
    if (deleteButton) { removeDetailColor(Number(deleteButton.dataset.colorDelete)); return; }
  });
  $('productDetailModal').addEventListener('change', event => {
    const catSelect = event.target.closest('[data-detail-catalog]');
    if (catSelect) { moveProductToCatalog(detailProductId, catSelect.value); return; }
    const fileInput = event.target.closest('input[data-detail-photo-upload]');
    if (fileInput) {
      const file = fileInput.files && fileInput.files[0];
      if (file) processPhotoFile(file, detailProductId);
      return;
    }
    const colorInput = event.target.closest('[data-color-index]');
    if (!colorInput) return;
    if(colorInput.type==='number' && !validateNumericElement(colorInput)) { renderProductDetail(productById(detailProductId)); return; }
    updateDetailColor(Number(colorInput.dataset.colorIndex), colorInput.dataset.colorField, colorInput.value);
  });
}

/* =========================================================
 * ÜRETİM MODALI — adet + renk başına toplam gram tüketimi
 * Üretim yalnızca burada hammadde stoğundan düşer ve ürünün
 * mamul stoğunu (readyStock) artırır.
 * ========================================================= */
const PROD = { productId:null, productName:'', qty:1, rows:[] };

function openProductionModal(productId) {
  const product = productById(productId);
  const modal = $('productionModal');
  if (!product) { toast('Ürün bulunamadı. Liste yenileniyor, lütfen tekrar dene.', 'error'); return; }
  if (!modal) return;
  // Yerel id artık her zaman gerçek bulut anahtarıdır; yine de boşsa güvenli tarafta kal.
  if (product.id === undefined || product.id === null || String(product.id) === '') {
    toast('Ürün kimliği okunamadı. Sayfayı yenileyip tekrar dene.', 'error'); return;
  }
  PROD.productId = String(product.id);
  PROD.productName = String(product.name || '');
  PROD.qty = 1;
  const colors = detailColorList(product).filter(color => color.name);
  PROD.rows = colors.length
    ? colors.map(color => ({name: color.name, base: color.grams, grams: color.grams, edited: false}))
    : [{name: '', base: 0, grams: 0, edited: true}];
  modal.hidden = false;
  renderProductionModal();
  setTimeout(() => $('productionQty')?.focus(), 60);
}
function closeProductionModal() {
  const modal = $('productionModal');
  if (modal) modal.hidden = true;
  PROD.productId = null;
  PROD.productName = '';
}
function productionRowMeta(row) {
  if (!row.name) return '<span class="muted">Renk seçilmedi</span>';
  const stockGrams = stockKgOf(row.name) * 1000;
  const remaining = stockGrams - Math.max(0, Number(row.grams) || 0);
  return `Stok: ${fmt(stockGrams / 1000, 2)} kg · <strong class="${remaining < -1e-6 ? 'is-bad' : 'is-good'}">${remaining < -1e-6 ? `${fmt(-remaining, 1)} g eksik` : `kalan ${fmt(remaining, 1)} g`}</strong>`;
}
function updateProductionSubtitle() {
  const product = productById(PROD.productId);
  const el = $('productionSubtitle');
  if (!product || !el) return;
  const ready = readyStockOf(product);
  el.textContent = `Hazır mamul stok: ${fmt(ready, 0)} adet · Üretim sonrası: ${fmt(ready + PROD.qty, 0)} adet`;
}
function updateProductionTotals() {
  const box = $('productionTotals');
  if (!box) return;
  const x = params();
  const totalGrams = PROD.rows.reduce((sum, row) => sum + Math.max(0, Number(row.grams) || 0), 0);
  const cost = PROD.rows.reduce((sum, row) => {
    const grams = Math.max(0, Number(row.grams) || 0);
    return sum + (row.name ? (grams / 1000) * colorAveragePrice(row.name, x.filamentPrice) : 0);
  }, 0);
  box.innerHTML = `<span>Toplam tüketim<strong>${fmt(totalGrams, 1)} g</strong></span><span>Tahmini filament maliyeti<strong>${money(cost)}</strong></span><span>Üretilecek<strong>${fmt(PROD.qty, 0)} adet</strong></span>`;
  document.querySelectorAll('[data-prod-meta]').forEach(el => {
    const row = PROD.rows[Number(el.dataset.prodMeta)];
    if (row) el.innerHTML = productionRowMeta(row);
  });
  updateProductionSubtitle();
}
function renderProductionModal() {
  const modal = $('productionModal');
  if (!modal || modal.hidden) return;
  const product = productById(PROD.productId);
  // Liste anlık olarak boşalsa bile modalı kapatma; anahtar modal açılırken saklandı.
  const productName = product?.name || PROD.productName || 'İsimsiz ürün';
  $('productionTitle').textContent = `${productName} — üretim`;
  const qtyInput = $('productionQty');
  if (qtyInput && document.activeElement !== qtyInput) qtyInput.value = PROD.qty;
  const colorOptions = [...new Set([
    ...Object.keys(filamentStock || {}),
    ...PROD.rows.map(row => row.name)
  ].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr'));
  $('productionColorOptions').innerHTML = colorOptions.map(name => `<option value="${esc(name)}"></option>`).join('');
  $('productionColorRows').innerHTML = PROD.rows.map((row, index) => `<div class="color-edit-row production-color-row" data-prod-row="${index}">
    <span class="color-dot" style="background:${colorSwatch(row.name)}"></span>
    <input class="color-name-input" list="productionColorOptions" data-prod-field="name" value="${esc(row.name)}" placeholder="Renk adı" maxlength="24" aria-label="Renk adı">
    <div class="input-wrap mini-input"><input type="number" min="0" max="1000000" step="0.1" data-prod-field="grams" value="${Number(row.grams) || 0}" aria-label="Toplam tüketim gramı"><b>g</b></div>
    <div class="color-edit-meta production-row-meta" data-prod-meta="${index}">${productionRowMeta(row)}</div>
    <button class="delete-btn" type="button" data-prod-remove="${index}" title="Tüketim satırını kaldır" aria-label="Tüketim satırını kaldır">×</button>
  </div>`).join('');
  updateProductionTotals();
}
function saveProduction(event) {
  event.preventDefault();
  const product = productById(PROD.productId);
  // Yerel kayıt anlık olarak görünmese bile modal açılırken saklanan gerçek anahtarla
  // devam edilir; handleProduction anahtarı bulutta taze veriyle doğrular. Böylece
  // liste senkronizasyonu geciktiğinde üretim boşuna reddedilmez.
  const productName = String(product?.name || PROD.productName || 'İsimsiz ürün');
  if (!PROD.productId || String(PROD.productId) === 'undefined') {
    toast('Ürün bulunamadı. Üretim kaydedilmedi.', 'error'); return;
  }
  if (!validateFormInputs($('productionForm'))) return;
  const qtyParsed = parseStrictNumber($('productionQty').value, {min:1, max:100000, integer:true});
  if (!qtyParsed.ok) { toast(`Üretim adedi: ${qtyParsed.reason}.`, 'warning'); return; }
  const rows = [...$('productionColorRows').querySelectorAll('[data-prod-row]')].map(rowEl => ({
    name: sanitizeColorName(rowEl.querySelector('[data-prod-field="name"]')?.value),
    grams: Number(rowEl.querySelector('[data-prod-field="grams"]')?.value)
  }));
  const usage = [];
  for (const row of rows) {
    if (!row.name && !(row.grams > 0)) continue;
    if (!row.name) { toast('Her tüketim satırı için bir renk adı gir.', 'warning'); return; }
    if (!(row.grams > 0)) { toast(`"${row.name}" için toplam tüketim gramı 0'dan büyük olmalı.`, 'warning'); return; }
    usage.push(row);
  }
  if (!usage.length) { toast('Üretim için en az bir renk ve tüketilecek gram gir.', 'warning'); return; }
  const submitBtn = $('productionSubmit');
  if (submitBtn) submitBtn.disabled = true;
  handleProduction(PROD.productId, qtyParsed.value, usage, productName)
    .then(() => {
      const produced = qtyParsed.value;
      closeProductionModal();
      toast(`"${productName}" için ${fmt(produced, 0)} adet üretim kaydedildi. Hammadde stoğu düşüldü, mamul stoğa eklendi.`, 'success');
    })
    .catch(() => {})   // handleProduction kullanıcıya ayrıntılı toast gösterir
    .finally(() => { if (submitBtn) submitBtn.disabled = false; });
}
if ($('productionModal')) {
  $('closeProduction').addEventListener('click', closeProductionModal);
  $('productionCancel').addEventListener('click', closeProductionModal);
  $('productionModal').addEventListener('click', event => {
    if (event.target === $('productionModal')) { closeProductionModal(); return; }
    if (event.target.closest('#productionAddColor')) {
      const name = sanitizeColorName($('productionNewColor').value);
      const gramsParsed = parseStrictNumber($('productionNewGrams').value, {min:0.001, max:1000000});
      if (!name) { toast('Eklemek için bir renk adı gir.', 'warning'); return; }
      if (!gramsParsed.ok) { toast(`Tüketim gramı: ${gramsParsed.reason}.`, 'warning'); return; }
      PROD.rows.push({name, base: 0, grams: gramsParsed.value, edited: true});
      $('productionNewColor').value = '';
      $('productionNewGrams').value = 0;
      renderProductionModal();
      return;
    }
    const removeButton = event.target.closest('[data-prod-remove]');
    if (removeButton) {
      PROD.rows.splice(Number(removeButton.dataset.prodRemove), 1);
      if (!PROD.rows.length) PROD.rows.push({name: '', base: 0, grams: 0, edited: true});
      renderProductionModal();
    }
  });
  $('productionQty').addEventListener('input', () => {
    const parsed = parseStrictNumber($('productionQty').value, {min:1, max:100000, integer:true});
    if (!parsed.ok) { validateNumericElement($('productionQty'), {silent:true}); return; }
    if (parsed.value === PROD.qty) return;
    PROD.rows.forEach(row => {
      if (!row.edited) row.grams = Math.round(row.base * parsed.value * 100) / 100;
    });
    PROD.qty = parsed.value;
    renderProductionModal();
  });
  $('productionColorRows').addEventListener('input', event => {
    const field = event.target.closest('[data-prod-field]');
    const rowEl = event.target.closest('[data-prod-row]');
    if (!field || !rowEl) return;
    const row = PROD.rows[Number(rowEl.dataset.prodRow)];
    if (!row) return;
    if (field.dataset.prodField === 'grams') {
      row.grams = Math.max(0, Number(field.value) || 0);
      row.edited = true;
      updateProductionTotals();
    }
  });
  $('productionColorRows').addEventListener('change', event => {
    const field = event.target.closest('[data-prod-field="name"]');
    if (!field) return;
    const rowEl = field.closest('[data-prod-row]');
    const row = rowEl ? PROD.rows[Number(rowEl.dataset.prodRow)] : null;
    if (!row) return;
    row.name = sanitizeColorName(field.value);
    renderProductionModal();
  });
  $('productionForm').addEventListener('submit', saveProduction);
}

/* ---------- Renk stoğu tablosu salt okunurdur ----------
   Stok miktarı yalnızca filament alımı (Bakım & Gider) ve üretim kayıtlarıyla değişir. */

/* ---------- Fotoğraf büyütme (lightbox) ---------- */
const lb = { items:[], index:0, zoom:1, panX:0, panY:0, dragging:false, trigger:null, timer:null };
const LB_MIN_ZOOM = 1, LB_MAX_ZOOM = 4;

function lightboxItems() {
  return state.products
    .map((p, index) => ({ id:p.id, index, name: p.name || `Ürün ${index+1}`, photo: p.photo }))
    .filter(item => Boolean(item.photo));
}
function openLightbox(productId, trigger) {
  const items = lightboxItems();
  const start = items.findIndex(item => String(item.id) === String(productId));
  if (start < 0) return;
  lb.items = items; lb.index = start; lb.trigger = trigger || document.activeElement;
  const box = $('photoLightbox');
  clearTimeout(lb.timer);
  $('lightboxThumbs').innerHTML = items.map((item, i) => `<button type="button" class="lightbox-thumb${i===start?' active':''}" data-thumb="${i}" aria-label="${esc(item.name)} fotoğrafını göster"><img src="${item.photo}" alt=""></button>`).join('');
  box.hidden = false;
  document.body.classList.add('lightbox-open');
  renderLightbox();
  // hidden kaldırıldıktan sonra çift RAF ile geçiş animasyonu başlatılır.
  requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('open')));
  setTimeout(() => $('lightboxClose').focus({preventScroll:true}), 80);
}
function closeLightbox() {
  const box = $('photoLightbox');
  if (box.hidden) return;
  box.classList.remove('open');
  document.body.classList.remove('lightbox-open');
  clearTimeout(lb.timer);
  lb.timer = setTimeout(() => { box.hidden = true; }, 300);
  if (lb.trigger && lb.trigger.isConnected) lb.trigger.focus({preventScroll:true});
  lb.trigger = null;
}
function renderLightbox() {
  const item = lb.items[lb.index];
  if (!item) return;
  const img = $('lightboxImage');
  img.src = item.photo;
  img.alt = `${item.name} fotoğrafı`;
  $('lightboxTitle').textContent = item.name;
  $('lightboxCount').textContent = `${lb.index+1} / ${lb.items.length}`;
  const single = lb.items.length < 2;
  $('lightboxPrev').hidden = single;
  $('lightboxNext').hidden = single;
  $('lightboxCount').hidden = single;
  $('lightboxThumbs').classList.toggle('single', single);
  [...$('lightboxThumbs').children].forEach((el, i) => el.classList.toggle('active', i === lb.index));
  img.classList.remove('lb-pop'); void img.offsetWidth; img.classList.add('lb-pop');
  resetLightboxZoom();
}
function stepLightbox(delta) {
  if (lb.items.length < 2) return;
  lb.index = (lb.index + delta + lb.items.length) % lb.items.length;
  renderLightbox();
}
function applyLightboxTransform() {
  const img = $('lightboxImage'), canvas = $('lightboxCanvas');
  img.style.transform = `translate(${lb.panX}px, ${lb.panY}px) scale(${lb.zoom})`;
  $('lightboxZoomReset').textContent = `${Math.round(lb.zoom*100)}%`;
  canvas.classList.toggle('is-zoomed', lb.zoom > 1);
  $('lightboxHint').classList.toggle('is-hidden', lb.zoom > 1);
  $('lightboxZoomIn').disabled = lb.zoom >= LB_MAX_ZOOM;
  $('lightboxZoomOut').disabled = lb.zoom <= LB_MIN_ZOOM;
}
function clampLightboxPan() {
  if (lb.zoom <= 1) { lb.panX = 0; lb.panY = 0; return; }
  const canvas = $('lightboxCanvas'), img = $('lightboxImage');
  const rect = canvas.getBoundingClientRect();
  const maxX = Math.max(0, (img.offsetWidth * lb.zoom - rect.width) / 2);
  const maxY = Math.max(0, (img.offsetHeight * lb.zoom - rect.height) / 2);
  lb.panX = Math.min(maxX, Math.max(-maxX, lb.panX));
  lb.panY = Math.min(maxY, Math.max(-maxY, lb.panY));
}
function setLightboxZoom(next, clientX, clientY) {
  const old = lb.zoom;
  next = Math.min(LB_MAX_ZOOM, Math.max(LB_MIN_ZOOM, next));
  if (Math.abs(next - old) < 0.001) return;
  const ratio = next / old;
  if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
    const rect = $('lightboxCanvas').getBoundingClientRect();
    const px = clientX - (rect.left + rect.width / 2);
    const py = clientY - (rect.top + rect.height / 2);
    lb.panX = px - (px - lb.panX) * ratio;
    lb.panY = py - (py - lb.panY) * ratio;
  } else {
    lb.panX *= ratio; lb.panY *= ratio;
  }
  lb.zoom = next;
  if (next === 1) { lb.panX = 0; lb.panY = 0; }
  clampLightboxPan();
  applyLightboxTransform();
}
function resetLightboxZoom() {
  lb.zoom = 1; lb.panX = 0; lb.panY = 0;
  applyLightboxTransform();
}

$('lightboxClose').addEventListener('click', closeLightbox);
$('lightboxPrev').addEventListener('click', () => stepLightbox(-1));
$('lightboxNext').addEventListener('click', () => stepLightbox(1));
$('lightboxZoomIn').addEventListener('click', () => setLightboxZoom(lb.zoom + 0.5));
$('lightboxZoomOut').addEventListener('click', () => setLightboxZoom(lb.zoom - 0.5));
$('lightboxZoomReset').addEventListener('click', resetLightboxZoom);
$('photoLightbox').addEventListener('click', event => {
  if (event.target.closest('[data-lightbox-close]')) closeLightbox();
});
$('lightboxThumbs').addEventListener('click', event => {
  const thumb = event.target.closest('[data-thumb]');
  if (!thumb) return;
  lb.index = Number(thumb.dataset.thumb) || 0;
  renderLightbox();
});

const lbCanvas = $('lightboxCanvas');
let lbPointer = null;
lbCanvas.addEventListener('pointerdown', event => {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  lbPointer = { x:event.clientX, y:event.clientY, panX:lb.panX, panY:lb.panY, moved:false };
  if (lb.zoom > 1) {
    lb.dragging = true;
    lbCanvas.classList.add('dragging');
    try { lbCanvas.setPointerCapture(event.pointerId); } catch (e) {}
  }
});
lbCanvas.addEventListener('pointermove', event => {
  if (!lbPointer) return;
  const dx = event.clientX - lbPointer.x, dy = event.clientY - lbPointer.y;
  if (Math.abs(dx) > 4 || Math.abs(dy) > 4) lbPointer.moved = true;
  if (lb.zoom > 1) {
    lb.panX = lbPointer.panX + dx; lb.panY = lbPointer.panY + dy;
    clampLightboxPan(); applyLightboxTransform();
  }
});
function endLightboxPointer(event) {
  const start = lbPointer;
  lbPointer = null; lb.dragging = false;
  lbCanvas.classList.remove('dragging');
  try { lbCanvas.releasePointerCapture(event.pointerId); } catch (e) {}
  if (!start || event.type === 'pointercancel') return;
  const dx = event.clientX - start.x, dy = event.clientY - start.y;
  // Zoom yokken yatay sürükleme fotoğraf değiştirir.
  if (lb.zoom <= 1 && Math.abs(dx) > 60 && Math.abs(dy) < 80) { stepLightbox(dx < 0 ? 1 : -1); return; }
  if (start.moved) return;
  if (lb.zoom > 1) resetLightboxZoom();
  else if (Number.isFinite(event.clientX)) setLightboxZoom(2.2, event.clientX, event.clientY);
}
lbCanvas.addEventListener('pointerup', endLightboxPointer);
lbCanvas.addEventListener('pointercancel', endLightboxPointer);
lbCanvas.addEventListener('wheel', event => {
  if ($('photoLightbox').hidden) return;
  event.preventDefault();
  setLightboxZoom(lb.zoom + (event.deltaY < 0 ? 0.3 : -0.3), event.clientX, event.clientY);
}, { passive:false });
document.addEventListener('keydown', event => {
  const box = $('photoLightbox');
  if (!box || box.hidden) return;
  if (event.key === 'Escape') closeLightbox();
  else if (event.key === 'ArrowLeft') stepLightbox(-1);
  else if (event.key === 'ArrowRight') stepLightbox(1);
  else if (event.key === '+' || event.key === '=') setLightboxZoom(lb.zoom + 0.5);
  else if (event.key === '-' || event.key === '_') setLightboxZoom(lb.zoom - 0.5);
  else if (event.key === '0') resetLightboxZoom();
  else if (event.key === 'Tab') {
    // Odak, modal içindeki öğeler arasında döner.
    const focusables = [...box.querySelectorAll('button:not([hidden]):not(:disabled)')];
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    return;
  } else return;
  event.preventDefault();
});

/* =========================================================
   Tema · Kenar çubuğu · Firebase destekli giriş
   Tercihler (tema, kenar çubuğu, oturum) tarayıcıda küçük anahtarlar olarak
   tutulur; iş verileri hâlâ yalnızca Firebase'dedir.
   ========================================================= */
const THEMES = { dark:'#09090b', light:'#f4f5f7', midnight:'#050b1a', glass:'#0b1030', 'glass-2':'#0e0f11', 'lilac-haze':'#1e1c24', olive:'#0b0e08', carbon:'#070707', indigo:'#0d0f18', 'modern-dark':'#08090d', 'clean-light':'#f7f8fa', forest:'#07130f', 'midnight-blue':'#050b1a', 'admin-v2':'#0b1329', 'dashboard-v26':'#f8fafc', sand:'#f6f1e9', petrol:'#eef4f4', burgundy:'#1b1014' };
function prefGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function prefSet(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* gizli mod vb. */ } }
function prefDel(key) { try { localStorage.removeItem(key); } catch (e) { /* yoksay */ } }

/* ---------- Tema ---------- */
function applyTheme(name, animate, originEvent) {
  const theme = THEMES[name] ? name : 'dark';
  const root = document.documentElement;
  const update = () => {
    root.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEMES[theme]);
    document.querySelectorAll('[data-theme-choice]').forEach(btn =>
      btn.setAttribute('aria-checked', String(btn.dataset.themeChoice === theme)));
    prefSet('pc_theme', theme);
  };
  if (!animate) { update(); return; }
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (originEvent && Number.isFinite(originEvent.clientX)) root.style.setProperty('--theme-origin-x', `${originEvent.clientX}px`);
    if (originEvent && Number.isFinite(originEvent.clientY)) root.style.setProperty('--theme-origin-y', `${originEvent.clientY}px`);
    document.startViewTransition(update);
  } else if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const x = originEvent && Number.isFinite(originEvent.clientX) ? originEvent.clientX : innerWidth - 36;
    const y = originEvent && Number.isFinite(originEvent.clientY) ? originEvent.clientY : 36;
    root.style.setProperty('--theme-origin-x', `${x}px`);
    root.style.setProperty('--theme-origin-y', `${y}px`);
    root.classList.remove('theme-reveal'); update(); void root.offsetWidth;
    root.classList.add('theme-reveal');
    setTimeout(() => root.classList.remove('theme-reveal'), 760);
  } else update();
}
function setThemeMenu(open) {
  const menu = $('themeMenu'), btn = $('themeToggle');
  if (!menu || !btn) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus();
}
function initThemeBar() {
  applyTheme(prefGet('pc_theme') || 'dark', false);
  $('themeToggle').addEventListener('click', () => setThemeMenu($('themeMenu').hidden));
  document.querySelectorAll('[data-theme-choice]').forEach(btn =>
    btn.addEventListener('click', event => { applyTheme(btn.dataset.themeChoice, true, event); setThemeMenu(false); $('themeToggle').focus(); }));
  document.addEventListener('click', event => {
    if ($('themeMenu').hidden) return;
    if (!event.target.closest('#themeMenu') && !event.target.closest('#themeToggle')) setThemeMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('themeMenu').hidden) { setThemeMenu(false); $('themeToggle').focus(); }
  });
}

function syncSlidingPills() {
  document.querySelectorAll('.seg, .sale-mode').forEach(group => {
    const buttons = [...group.querySelectorAll('.seg-btn, .sale-mode-btn, [data-sale-mode], [data-chart-type], [data-chart-range]')];
    const active = buttons.find(button => button.classList.contains('active'));
    if (!active) return;
    const g = group.getBoundingClientRect(), b = active.getBoundingClientRect();
    group.style.setProperty('--pill-x', `${b.left - g.left + group.scrollLeft}px`);
    group.style.setProperty('--pill-w', `${b.width}px`);
    group.classList.add('has-sliding-pill');
  });
}
window.addEventListener('resize', syncSlidingPills, {passive:true});

/* ---------- Açılır-kapanır kenar çubuğu ---------- */
function setSidebar(collapsed, persist) {
  document.body.classList.add('sb-ready');
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const btn = $('sidebarToggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.setAttribute('aria-label', collapsed ? 'Kenar çubuğunu göster' : 'Kenar çubuğunu gizle');
  }
  if (persist) prefSet('pc_sidebar', collapsed ? 'collapsed' : 'open');
}
function initSidebarToggle() {
  setSidebar(prefGet('pc_sidebar') === 'collapsed', false);
  $('sidebarToggle').addEventListener('click', () =>
    setSidebar(!document.body.classList.contains('sidebar-collapsed'), true));
}

/* ---------- SHA-256 (crypto.subtle yoksa yedek) ---------- */
function sha256Fallback(str) {
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const bytes = Array.from(new TextEncoder().encode(str));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 255);
  let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < bytes.length; o += 64) {
    const w = new Array(64);
    for (let i = 0; i < 16; i++) w[i] = (bytes[o+i*4] << 24) | (bytes[o+i*4+1] << 16) | (bytes[o+i*4+2] << 8) | bytes[o+i*4+3];
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3);
      const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
    }
    let [a,b,c,d,e,f,g,hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h = [h[0]+a|0,h[1]+b|0,h[2]+c|0,h[3]+d|0,h[4]+e|0,h[5]+f|0,h[6]+g|0,h[7]+hh|0];
  }
  return h.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
async function sha256Hex(text) {
  if (window.crypto && crypto.subtle) {
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { /* güvenli olmayan bağlam: yedeğe düş */ }
  }
  return sha256Fallback(text);
}

/* ---------- Firebase destekli giriş ----------
   Hesaplar printcost/auth/users/{e-posta} altında tutulur:
   { email, passHash (SHA-256, e-posta ile tuzlanmış), createdAt }.
   Şifrenin kendisi ne kodda ne veritabanında düz metin olarak bulunur.
   Veritabanında hesap kaydı yoksa, yalnızca kurulum hesabının doğru girilmesi
   hâlinde ilk girişte kayıt otomatik oluşturulur. */
const AUTH_SALT = 'printcost';
const BOOTSTRAP_EMAIL = 'uretken3d@gmail.com';
const BOOTSTRAP_HASH = 'abe54bb98ce7e7ba35e53b967ab0f7bbf9c122745e0de742ac55ef54de250e80';
const MAX_FAILS = 5, LOCK_MS = 30000;
let appStarted = false, failCount = 0, lockUntil = 0;

const emailKey = email => email.replace(/[.#$\[\]\/]/g, ',');
const passHashOf = (email, password) => sha256Hex(`${AUTH_SALT}::${email}::${password}`);

async function verifyCredentials(rawEmail, password) {
  const email = String(rawEmail).trim().toLowerCase();
  const hash = await passHashOf(email, password);
  const ref = rootRef.child('auth/users').child(emailKey(email));
  const snap = await ref.once('value');
  if (!snap.exists()) {
    if (email === BOOTSTRAP_EMAIL && hash === BOOTSTRAP_HASH) {
      await ref.set({ email, passHash: hash, createdAt: firebase.database.ServerValue.TIMESTAMP });
      return { ok: true, email, hash };
    }
    return { ok: false };
  }
  const record = snap.val() || {};
  return { ok: record.passHash === hash, email, hash };
}
function showLogin(message) {
  document.body.classList.add('auth-locked');
  $('loginOverlay').hidden = false;
  if (message) showLoginError(message);
  setTimeout(() => { const el = $('loginEmail'); if (el) el.focus(); }, 30);
}
function showLoginError(message) {
  const box = $('loginError');
  box.textContent = message;
  box.hidden = !message;
}
function authUnavailable(message) {
  showLogin(message);
  $('loginSubmit').disabled = true;
}
function enterApp(email) {
  $('loginOverlay').hidden = true;
  document.body.classList.remove('auth-locked');
  $('userEmail').textContent = email;
  $('userChip').hidden = false;
  $('logoutBtn').hidden = false;
  if (!appStarted) { appStarted = true; attachCloudListeners(); }
}
function signOut() {
  prefDel('pc_session');
  location.reload();   // dinleyiciler ve bellekteki veri tamamen temizlenir
}
async function initAuth() {
  const saved = (() => { try { return JSON.parse(prefGet('pc_session') || 'null'); } catch (e) { return null; } })();
  if (saved && saved.email && saved.hash) {
    try {
      const snap = await rootRef.child('auth/users').child(emailKey(saved.email)).once('value');
      if (snap.exists() && (snap.val() || {}).passHash === saved.hash) { enterApp(saved.email); return; }
      prefDel('pc_session');
    } catch (error) {
      console.error('oturum doğrulama', error);
      showLogin('Oturum doğrulanamadı. Bağlantını kontrol edip tekrar giriş yap.');
      return;
    }
  }
  showLogin('');
}

// Arka planda 5 dakikadan uzun kalan oturum, sekmeye dönüldüğünde kapatılır.
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){hiddenSince=Date.now();return;}
  if(hiddenSince && Date.now()-hiddenSince>=5*60*1000){hiddenSince=0;toast('Güvenlik nedeniyle 5 dakikalık arka plan zaman aşımı oluştu.','warning');signOut();}
  hiddenSince=0;
});
window.addEventListener('pagehide',()=>{if(!document.hidden)hiddenSince=Date.now();});

function initLoginForm() {
  $('passToggle').addEventListener('click', () => {
    const input = $('loginPassword');
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('passToggle').setAttribute('aria-label', reveal ? 'Şifreyi gizle' : 'Şifreyi göster');
  });
  $('logoutBtn').addEventListener('click', signOut);
  $('loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!cloudReady) { showLoginError('Firebase bağlantısı hazır değil.'); return; }
    const now = Date.now();
    if (now < lockUntil) { showLoginError(`Çok fazla hatalı deneme. ${Math.ceil((lockUntil - now) / 1000)} sn sonra tekrar dene.`); return; }
    const email = $('loginEmail').value.trim();
    const password = $('loginPassword').value;
    if (!email || !password) { showLoginError('E-posta ve şifre alanlarını doldur.'); return; }
    const submit = $('loginSubmit');
    submit.disabled = true; submit.textContent = 'Doğrulanıyor…'; showLoginError('');
    try {
      const result = await verifyCredentials(email, password);
      if (result.ok) {
        failCount = 0;
        prefSet('pc_session', JSON.stringify({ email: result.email, hash: result.hash }));
        $('loginPassword').value = '';
        enterApp(result.email);
      } else {
        failCount += 1;
        if (failCount >= MAX_FAILS) { lockUntil = Date.now() + LOCK_MS; failCount = 0; }
        showLoginError('E-posta veya şifre hatalı.');
        $('loginPassword').select();
      }
    } catch (error) {
      console.error('giriş', error);
      showLoginError('Sunucuya ulaşılamadı veya okuma izni yok. Bağlantını ve Firebase kurallarını kontrol et.');
    } finally {
      submit.disabled = false; submit.textContent = 'Giriş yap';
    }
  });
}
function initUi() { initThemeBar(); initSidebarToggle(); initLoginForm(); initSalesChartUi(); initPackageUi(); initReadyPackageUi(); initSalesSearchUi(); initSaleEditUi(); initMaintenanceUi(); initDataManagementUi(); }

/* =========================================================
 * ARKA PLAN ŞEFFAFLAŞTIRMA (ürün fotoğrafları)
 * Kenarlardan başlayan renk benzerliği taramasıyla düz renkli stüdyo
 * arka planını siler; kenarlar yumuşatılır, PNG alfa kanalıyla saklanır.
 * Güvenlik: köşe renkleri tutarsızsa, görsel zaten şeffafsa veya silinen alan
 * mantıksız (çok az / çok fazla) ise fotoğrafa dokunulmaz.
 * Dönüş: 'done' | 'already' | 'skipped'
 * ========================================================= */
function removeBackground(canvas) {
  const w = canvas.width, h = canvas.height;
  if (w < 8 || h < 8) return 'skipped';
  const ctx = canvas.getContext('2d');
  let image;
  try { image = ctx.getImageData(0, 0, w, h); } catch (e) { return 'skipped'; }
  const d = image.data;
  const at = (x, y) => (y * w + x) * 4;
  // Zaten şeffaf mı? (kenar piksellerinin en az %8'i yarı saydamsa)
  let borderTotal = 0, borderClear = 0;
  const probe = (x, y) => { borderTotal++; if (d[at(x, y) + 3] < 200) borderClear++; };
  for (let x = 0; x < w; x++) { probe(x, 0); probe(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { probe(0, y); probe(w - 1, y); }
  if (borderClear / borderTotal >= 0.08) return 'already';
  // Köşe örneklerinden arka plan rengi
  const size = Math.max(2, Math.min(6, Math.floor(Math.min(w, h) / 20)));
  const corner = (x0, y0) => {
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) {
      const i = at(x, y); r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    }
    return [r / n, g / n, b / n];
  };
  const dist = (r, g, b, c) => Math.sqrt((r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2);
  const corners = [corner(0, 0), corner(w - size, 0), corner(0, h - size), corner(w - size, h - size)];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    if (dist(corners[i][0], corners[i][1], corners[i][2], corners[j]) > 60) return 'skipped'; // karmaşık arka plan
  }
  const bg = [0, 1, 2].map(k => corners.reduce((sum, c) => sum + c[k], 0) / 4);
  const TOL = 44, SOFT = 84;
  const distAt = i => dist(d[i], d[i + 1], d[i + 2], bg);
  const removed = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0, removedCount = 0;
  const seed = (x, y) => {
    const p = y * w + x;
    if (!removed[p] && distAt(p * 4) <= TOL) { removed[p] = 1; stack[sp++] = p; removedCount++; }
  };
  for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
  for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }
  while (sp) {
    const p = stack[--sp], x = p % w, y = (p - x) / w;
    if (x > 0) seed(x - 1, y);
    if (x < w - 1) seed(x + 1, y);
    if (y > 0) seed(x, y - 1);
    if (y < h - 1) seed(x, y + 1);
  }
  const fraction = removedCount / (w * h);
  if (fraction < 0.03 || fraction > 0.93) return 'skipped';
  // Silinen alanı şeffaf yap; komşu kenar piksellerini yumuşat.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, i = p * 4;
    if (removed[p]) { d[i + 3] = 0; continue; }
    let near = false;
    for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && removed[ny * w + nx]) { near = true; break; }
    }
    if (near) {
      const dd = distAt(i);
      if (dd < SOFT) d[i + 3] = Math.round(255 * Math.min(1, Math.max(0.15, (dd - TOL) / (SOFT - TOL))));
    }
  }
  ctx.putImageData(image, 0, 0);
  return 'done';
}
// Kayıtlı bir fotoğrafın arka planını sonradan şeffaflaştırır (ürün detay penceresi).
function makeProductPhotoTransparent(id) {
  const product = productById(id);
  if (!product || !product.photo) return;
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan fotoğraf güncellenemez.'); return; }
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const result = removeBackground(canvas);
    if (result === 'already') { toast('Bu fotoğraf zaten şeffaf arka plana sahip.', 'info'); return; }
    if (result !== 'done') { toast('Düz bir arka plan algılanamadı; fotoğraf değiştirilmedi.', 'warning'); return; }
    try {
      const dataUrl = canvasToDataUrl(canvas, 0.82);
      if (dataUrl.length > 2_000_000) { toast('Fotoğraf Base64 olarak çok büyük; kaydedilmedi.', 'error'); return; }
      productsRef.child(id).update({ photo: dataUrl })
        .then(() => {
          product.photo = dataUrl;
          renderProducts();
          toast('Fotoğraf şeffaflaştırıldı ve Base64 olarak Realtime Database’e kaydedildi.', 'success');
        })
        .catch(error => cloudError(error, 'şeffaf fotoğrafı kaydetme'));
    } catch (error) {
      console.error('şeffaf fotoğraf dönüştürme', error);
      toast('Fotoğraf Base64 formatına dönüştürülemedi.', 'error');
    }
  };
  img.onerror = () => toast('Fotoğraf okunamadı.');
  img.src = product.photo;
}

/* =========================================================
 * SATIŞ GRAFİKLERİ — Çubuk / Çizgi · Günlük / Haftalık / Aylık
 * Tüm satış kayıtları (tekli + paket) kullanılır. Veri veya filtre değişince
 * değerler akıcı biçimde yeni duruma geçer; sayfaya her girişte sıfırdan büyür.
 * ========================================================= */
const SC = {
  type:'bar', range:'day', hidden:new Set(),
  buckets:[], from:null, to:null, cur:null, sig:'',
  raf:0, animating:false, layout:null
};
const SC_RANGES = {
  day:  {count:14, label:'Son 14 gün'},
  week: {count:12, label:'Son 12 hafta'},
  month:{count:12, label:'Son 12 ay'}
};
const clamp01 = v => Math.min(1, Math.max(0, v));
const easeOutCubic = t => 1 - Math.pow(1 - t, 3);
const compactMoney = new Intl.NumberFormat('tr-TR', {notation:'compact', maximumFractionDigits:1});

function isoOf(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function weekStartOf(d) {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
  return s;
}
function bucketKeyOf(d, range) {
  if (range === 'day') return isoOf(d);
  if (range === 'week') return isoOf(weekStartOf(d));
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}
function buildSalesBuckets(range) {
  const info = SC_RANGES[range];
  const today = new Date(); today.setHours(0,0,0,0);
  const list = [];
  for (let i = info.count - 1; i >= 0; i--) {
    let d, label, title;
    if (range === 'day') {
      d = new Date(today); d.setDate(d.getDate() - i);
      label = d.toLocaleDateString('tr-TR', {day:'2-digit', month:'2-digit'});
      title = d.toLocaleDateString('tr-TR', {day:'numeric', month:'long', year:'numeric', weekday:'long'});
    } else if (range === 'week') {
      d = weekStartOf(today); d.setDate(d.getDate() - i * 7);
      const end = new Date(d); end.setDate(end.getDate() + 6);
      label = d.toLocaleDateString('tr-TR', {day:'2-digit', month:'2-digit'});
      title = `${dateLabel(d)} – ${dateLabel(end)}`;
    } else {
      d = new Date(today.getFullYear(), today.getMonth() - i, 1);
      label = d.toLocaleDateString('tr-TR', {month:'short'});
      title = d.toLocaleDateString('tr-TR', {month:'long', year:'numeric'});
    }
    list.push({key:bucketKeyOf(d, range), label, title, revenue:0, cost:0, profit:0, units:0, count:0});
  }
  const map = new Map(list.map(b => [b.key, b]));
  sales.forEach(s => {
    // Bekleyen cari satışlar grafiğe işlenmez; gerçekleştirilince dahil olur.
    if (isCariPending(s)) return;
    const date = localDate(s.date);
    if (!date) return;
    const bucket = map.get(bucketKeyOf(date, range));
    if (!bucket) return;
    bucket.revenue += Number(s.revenue) || 0;
    bucket.cost += Number(s.totalCost) || 0;
    bucket.profit += Number(s.profit) || 0;
    bucket.units += Number(s.unitsTotal ?? s.qty) || 0;
    bucket.count += 1;
  });
  return list;
}
function niceNum(range, round) {
  const exp = Math.floor(Math.log10(range)), f = range / Math.pow(10, exp);
  const nf = round ? (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) : (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10);
  return nf * Math.pow(10, exp);
}
function niceDomain(min, max, count) {
  min = Math.min(0, min); max = Math.max(0, max);
  if (max - min <= 0) return {min:0, max:100, ticks:[0, 25, 50, 75, 100]};
  const step = niceNum((max - min) / count, true);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return {min:lo, max:hi, ticks};
}
// Fritsch–Carlson tekdüze kübik eğri: değerlerin dışına taşmayan yumuşak çizgi.
function monotonePath(p) {
  const n = p.length;
  if (!n) return '';
  if (n === 1) return `M${p[0][0]},${p[0][1]}`;
  const dx = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = p[i+1][0] - p[i][0]; m[i] = (p[i+1][1] - p[i][1]) / dx[i]; }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i-1] * m[i] <= 0 ? 0 : (m[i-1] + m[i]) / 2;
  t[n-1] = m[n-2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i+1] = 0; continue; }
    const a = t[i] / m[i], b = t[i+1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i+1] = k * b * m[i]; }
  }
  let d = `M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${(p[i][0]+h).toFixed(1)},${(p[i][1]+t[i]*h).toFixed(1)} ${(p[i+1][0]-h).toFixed(1)},${(p[i+1][1]-t[i+1]*h).toFixed(1)} ${p[i+1][0].toFixed(1)},${p[i+1][1].toFixed(1)}`;
  }
  return d;
}
function computeSalesTarget() {
  SC.buckets = buildSalesBuckets(SC.range);
  const rev = SC.buckets.map(b => b.revenue), prof = SC.buckets.map(b => b.profit);
  const visible = [0];
  if (!SC.hidden.has('revenue')) visible.push(...rev);
  if (!SC.hidden.has('profit')) visible.push(...prof);
  const dom = niceDomain(Math.min(...visible), Math.max(...visible), 4);
  SC.to = {rev, prof, dom:[dom.min, dom.max], ticks:dom.ticks};
}
function drawSalesChart(t) {
  const stage = $('salesChartStage'), svg = $('salesChartSvg');
  if (!stage || !svg || !SC.to || !SC.from) return;
  const W = stage.clientWidth, H = stage.clientHeight;
  if (W < 60 || H < 60) return;                      // sayfa gizliyken çizme
  const n = SC.to.rev.length, STAGGER = 0.55;
  const prog = i => easeOutCubic(clamp01(t * (1 + STAGGER) - (n > 1 ? i / (n - 1) : 0) * STAGGER));
  const e = easeOutCubic(t);
  const dom = [0, 1].map(k => SC.from.dom[k] + (SC.to.dom[k] - SC.from.dom[k]) * e);
  const blend = (a, b) => b.map((v, i) => a[i] + (v - a[i]) * prog(i));
  const rev = blend(SC.from.rev, SC.to.rev), prof = blend(SC.from.prof, SC.to.prof);
  SC.cur = {rev, prof, dom};
  const m = {l:58, r:14, t:14, b:32};
  const pw = W - m.l - m.r, ph = H - m.t - m.b, band = pw / n;
  const y = v => m.t + ph - ((v - dom[0]) / ((dom[1] - dom[0]) || 1)) * ph;
  const y0 = y(0);
  SC.layout = {W, H, m, pw, ph, n, band};
  const series = [
    {key:'revenue', vals:rev, color:'var(--sky)'},
    {key:'profit',  vals:prof, color:'var(--emerald)'}
  ].filter(s => !SC.hidden.has(s.key));

  let out = '<defs>' + series.map(s => `<linearGradient id="scg-${s.key}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${s.color};stop-opacity:.32"/><stop offset="1" style="stop-color:${s.color};stop-opacity:0"/></linearGradient>`).join('') + '</defs>';
  // Izgara + y ekseni
  SC.to.ticks.forEach(tick => {
    const ty = y(tick);
    if (ty < m.t - 1 || ty > m.t + ph + 1) return;
    out += `<line x1="${m.l}" x2="${W - m.r}" y1="${ty.toFixed(1)}" y2="${ty.toFixed(1)}" class="sc-grid${tick === 0 ? ' sc-zero' : ''}"/>`;
    out += `<text x="${m.l - 8}" y="${(ty + 3.5).toFixed(1)}" text-anchor="end" class="sc-axis">${esc(compactMoney.format(tick))}</text>`;
  });
  // x ekseni etiketleri (en sağdaki her zaman görünür)
  const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / 46))));
  SC.buckets.forEach((b, i) => {
    if ((n - 1 - i) % step) return;
    out += `<text x="${(m.l + band * (i + .5)).toFixed(1)}" y="${H - 10}" text-anchor="middle" class="sc-axis">${esc(b.label)}</text>`;
  });
  if (SC.type === 'bar') {
    const count = series.length || 1, gap = 3;
    const groupW = Math.min(band * .74, count * 34), bw = (groupW - (count - 1) * gap) / count;
    series.forEach((s, si) => s.vals.forEach((v, i) => {
      const cx = m.l + band * (i + .5), bx = cx - groupW / 2 + si * (bw + gap);
      const yy = y(v), top = Math.min(yy, y0), hh = Math.abs(yy - y0);
      if (hh < .5) return;
      const fill = s.key === 'profit' && v < 0 ? 'var(--rose)' : s.color;
      out += `<rect x="${bx.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${Math.min(4, bw / 2).toFixed(1)}" style="fill:${fill}" opacity=".92"/>`;
    }));
  } else {
    series.forEach(s => {
      const pts = s.vals.map((v, i) => [m.l + band * (i + .5), y(v)]);
      const d = monotonePath(pts);
      if (pts.length > 1) out += `<path d="${d} L${pts[n-1][0].toFixed(1)},${y0.toFixed(1)} L${pts[0][0].toFixed(1)},${y0.toFixed(1)} Z" style="fill:url(#scg-${s.key})" stroke="none"/>`;
      out += `<path d="${d}" fill="none" style="stroke:${s.color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
      pts.forEach(p => { out += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.6" style="fill:${s.color};stroke:var(--bg-soft)" stroke-width="1.6"/>`; });
    });
  }
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = out;
}
function retargetSalesChart(mode, animate) {
  const n = SC.to.rev.length, zeros = () => new Array(n).fill(0);
  cancelAnimationFrame(SC.raf);
  SC.animating = false;
  if (mode === 'tween' && SC.cur && SC.cur.rev.length === n) {
    SC.from = {rev:[...SC.cur.rev], prof:[...SC.cur.prof], dom:[...SC.cur.dom]};
  } else {
    SC.from = {rev:zeros(), prof:zeros(), dom:[...SC.to.dom]};   // sıfırdan büyür
  }
  if (!animate || prefersReducedMotion()) { drawSalesChart(1); return; }
  const started = performance.now(), duration = mode === 'zero' ? 900 : 650;
  SC.animating = true;
  drawSalesChart(0);
  const step = now => {
    const t = Math.min(1, (now - started) / duration);
    drawSalesChart(t);
    if (t < 1) SC.raf = requestAnimationFrame(step); else SC.animating = false;
  };
  SC.raf = requestAnimationFrame(step);
}
function salesChartSignature() {
  const r = v => Math.round(v * 100);
  return JSON.stringify([SC.range, SC.type, [...SC.hidden].sort(), SC.to.rev.map(r), SC.to.prof.map(r)]);
}
function syncSalesChartControls() {
  document.querySelectorAll('[data-chart-type]').forEach(b => {
    const on = b.dataset.chartType === SC.type;
    b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
  });
  document.querySelectorAll('[data-chart-range]').forEach(b => {
    const on = b.dataset.chartRange === SC.range;
    b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
  });
  document.querySelectorAll('[data-series]').forEach(b => {
    const on = !SC.hidden.has(b.dataset.series);
    b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
  });
  syncSlidingPills();
}
// forceMode: 'zero' (sıfırdan büyür) | 'tween' (mevcut değerlerden akıcı geçiş) | undefined (veri değişince)
function renderSalesChart(forceMode) {
  if (!$('salesChartCard')) return;
  computeSalesTarget();
  const totalRev = SC.to.rev.reduce((a, b) => a + b, 0), totalProf = SC.to.prof.reduce((a, b) => a + b, 0);
  $('salesChartCaption').textContent = `${SC_RANGES[SC.range].label} · Ciro ${money(totalRev)} · Net kâr ${money(totalProf)}`;
  $('salesChartSvg').setAttribute('aria-label', `Satış grafiği: ${SC_RANGES[SC.range].label}, toplam ciro ${money(totalRev)}, net kâr ${money(totalProf)}`);
  const has = sales.some(s => !isCariPending(s));
  $('salesChartEmpty').style.display = has ? 'none' : 'block';
  $('salesChartStage').style.display = has ? '' : 'none';
  syncSalesChartControls();
  const sig = salesChartSignature();
  if (!forceMode && sig === SC.sig) return;          // aynı veri: yeniden animasyon yok
  const first = !SC.sig;
  SC.sig = sig;
  if (!has) return;
  retargetSalesChart(forceMode || (first ? 'zero' : 'tween'), isPageActive('sales'));
}
// Satış sayfasına her girişte grafik sıfırdan dolar.
function playSalesChart(animate) {
  if (!$('salesChartCard')) return;
  computeSalesTarget();
  SC.sig = salesChartSignature();
  if (!sales.some(s => !isCariPending(s))) return;
  retargetSalesChart('zero', animate);
}
function initSalesChartUi() {
  const card = $('salesChartCard'), stage = $('salesChartStage');
  if (!card || !stage) return;
  card.addEventListener('click', event => {
    const typeBtn = event.target.closest('[data-chart-type]');
    if (typeBtn) { SC.type = typeBtn.dataset.chartType; renderSalesChart('zero'); return; }
    const rangeBtn = event.target.closest('[data-chart-range]');
    if (rangeBtn) { SC.range = rangeBtn.dataset.chartRange; renderSalesChart('zero'); return; }
    const seriesBtn = event.target.closest('[data-series]');
    if (seriesBtn) {
      const key = seriesBtn.dataset.series;
      if (SC.hidden.has(key)) SC.hidden.delete(key);
      else if (SC.hidden.size < 1) SC.hidden.add(key);   // en az bir seri görünür kalır
      renderSalesChart('tween');
    }
  });
  const tip = $('salesChartTip'), band = $('salesChartBand');
  const hide = () => { tip.hidden = true; band.style.opacity = '0'; };
  const show = event => {
    const L = SC.layout;
    if (!L || !SC.buckets.length) return;
    const rect = stage.getBoundingClientRect();
    const i = Math.floor((event.clientX - rect.left - L.m.l) / L.band);
    if (i < 0 || i >= L.n) { hide(); return; }
    const b = SC.buckets[i];
    band.style.left = `${L.m.l + L.band * i}px`; band.style.width = `${L.band}px`; band.style.opacity = '1';
    tip.innerHTML = `<strong>${esc(b.title)}</strong>
      <div><i style="background:var(--sky)"></i>Ciro<b>${money(b.revenue)}</b></div>
      <div><i style="background:var(--rose)"></i>Maliyet<b>${money(b.cost)}</b></div>
      <div><i style="background:var(--emerald)"></i>Net kâr<b class="${b.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${money(b.profit)}</b></div>
      <small>${fmt(b.count, 0)} kayıt · ${fmt(b.units, 0)} adet</small>`;
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    const center = Math.min(L.W - half - 4, Math.max(half + 4, L.m.l + L.band * (i + .5)));
    tip.style.left = `${center}px`;
  };
  stage.addEventListener('pointermove', show);
  stage.addEventListener('pointerdown', show);
  stage.addEventListener('pointerleave', hide);
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => { if (!SC.animating && SC.to && SC.from) drawSalesChart(1); }).observe(stage);
  }
  syncSalesChartControls();
}

/* =========================================================
 * PAKET SATIŞ — çoklu ürün paketi, otomatik maliyet ve net kâr
 * Paket, normal satış kaydıyla aynı alanları taşır (revenue, totalCost, profit);
 * bu yüzden ciro ve kâr toplamlarına, grafiklere ve ana sayfa kartına kendiliğinden
 * dahil olur. type:'package' alanı listede "Paket" etiketi gösterir.
 * ========================================================= */
const PKG = { items:[{productId:'', qty:1}], sig:null };
function packageItemsOf(sale) {
  const value = sale?.items;
  const list = Array.isArray(value) ? value : (value && typeof value === 'object' ? Object.values(value) : []);
  return list.map(item => ({
    productId: String(item?.productId ?? ''), name: String(item?.name ?? 'Ürün'),
    qty: Math.max(0, Number(item?.qty) || 0), unitCost: Number(item?.unitCost) || 0, lineCost: Number(item?.lineCost) || 0
  }));
}
function pkgCompute() {
  const x = params();
  const lines = PKG.items.map(item => {
    const p = productById(item.productId);
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    const unitCost = p ? calc(p, x).unit : 0;
    const unitSale = p ? Math.max(0, Number(p.sale) || 0) : 0;
    return {item, p, qty, unitCost, lineCost: unitCost * qty, lineSale: unitSale * qty};
  });
  const cost = lines.reduce((sum, l) => sum + l.lineCost, 0);
  const listPrice = lines.reduce((sum, l) => sum + l.lineSale, 0);
  const price = num('pkgPrice');
  const pq = Math.max(1, Math.floor(num('pkgQty')));
  return {
    lines, cost, listPrice, price, pq, profit: price - cost, margin: price > 0 ? (price - cost) / price * 100 : 0,
    revenue: price * pq, totalCost: cost * pq, totalProfit: (price - cost) * pq
  };
}
function renderPackageRows() {
  const wrap = $('pkgItemRows');
  if (!wrap) return;
  fillCatalogFilter($('pkgCatalogFilter'));
  const filterId = $('pkgCatalogFilter')?.value || 'all', query = $('pkgProductSearch')?.value || '';
  // Satırda zaten seçili ürün, filtre/aramaya uymasa bile listede kalır.
  const optionsFor = keepId => {
    if (!state.products.length) return '<option value="">Önce ürün ekle</option>';
    const {html, count} = saleProductOptions({catalogId: filterId, query, keepId});
    return `<option value="">${count ? 'Ürün seç…' : 'Aramaya uyan ürün yok'}</option>${html}`;
  };
  wrap.innerHTML = PKG.items.map((item, i) => `<div class="pkg-item-row" data-pkg-row="${i}">
    <select data-pkg-field="productId" aria-label="Pakete dahil ürün">${optionsFor(item.productId)}</select>
    <input type="number" min="1" max="100000" step="1" value="${Number(item.qty) || 0}" data-pkg-field="qty" aria-label="Ürün adedi">
    <span class="pkg-line-cost" data-pkg-cost="${i}">—</span>
    <button class="delete-btn" type="button" data-pkg-remove="${i}" title="Satırı kaldır" aria-label="Satırı kaldır">×</button>
  </div>`).join('');
  wrap.querySelectorAll('select').forEach((select, i) => {
    select.value = PKG.items[i].productId || '';
    if (select.value !== (PKG.items[i].productId || '')) { PKG.items[i].productId = ''; select.value = ''; }
  });
  updatePackageSummary();
}
function updatePackageSummary() {
  const box = $('pkgSummary');
  if (!box) return;
  const c = pkgCompute();
  document.querySelectorAll('[data-pkg-cost]').forEach(el => {
    const l = c.lines[Number(el.dataset.pkgCost)];
    el.textContent = l && l.p && l.qty > 0 ? `${money(l.unitCost)} × ${fmt(l.qty, 0)} = ${money(l.lineCost)}` : '—';
  });
  const valid = c.lines.filter(l => l.p && l.qty > 0);
  const unitCount = valid.reduce((sum, l) => sum + l.qty, 0);
  const good = c.profit >= 0;
  box.innerHTML = `
    <article><span>Paket maliyeti</span><strong>${money(c.cost)}</strong><small>${fmt(valid.length, 0)} kalem · ${fmt(unitCount, 0)} ürün</small></article>
    <article><span>Paket satış fiyatı</span><strong>${money(c.price)}</strong><small>1 paket için</small></article>
    <article class="${good ? 'is-profit' : 'is-loss'}"><span>Net kâr / paket</span><strong class="${good ? 'profit-positive' : 'profit-negative'}">${money(c.profit)}</strong><small>Kâr marjı %${fmt(c.margin, 1)}</small></article>
    <article><span>Toplam (${fmt(c.pq, 0)} paket)</span><strong class="${c.totalProfit >= 0 ? 'profit-positive' : 'profit-negative'}">${money(c.totalProfit)}</strong><small>Ciro ${money(c.revenue)} · maliyet ${money(c.totalCost)}</small></article>`;
  const suggest = $('pkgSuggest');
  if (suggest) suggest.innerHTML = c.listPrice > 0
    ? `Ürünlerin tekil satış fiyatları toplamı: <strong>${money(c.listPrice)}</strong> <button type="button" class="link-btn" data-pkg-apply-list>Paket fiyatı olarak kullan</button>`
    : '';
}
// Ürün listesi değişince (ekleme, silme, yeniden adlandırma) satırları yeniler; aksi halde yalnızca özeti.
function syncPackageProducts() {
  if (typeof syncReadyPackageProducts === 'function') syncReadyPackageProducts();
  if (!$('pkgItemRows')) return;
  const sig = state.products.map(p => `${p.id}:${p.name || ''}:${productCatalogId(p)}`).join('|') + '#' + catalogList().map(c => `${c.id}:${c.name}`).join('|');
  if (sig !== PKG.sig) {
    PKG.sig = sig;
    PKG.items.forEach(item => { if (item.productId && !productById(item.productId)) item.productId = ''; });
    renderPackageRows();
  } else {
    updatePackageSummary();
  }
}
function setSaleMode(mode) {
  const pkgOn = mode === 'package', rpOn = mode === 'readypkg';
  $('saleForm').hidden = pkgOn || rpOn;
  $('packageForm').hidden = !pkgOn;
  if ($('readyPackagePanel')) $('readyPackagePanel').hidden = !rpOn;
  document.querySelectorAll('[data-sale-mode]').forEach(btn => {
    const on = btn.dataset.saleMode === mode;
    btn.classList.toggle('active', on); btn.setAttribute('aria-selected', String(on));
  });
  syncSlidingPills();
  if (pkgOn) syncPackageProducts();
  if (rpOn) { renderReadyPackageRows(); renderReadyPackages(); }
  renderSuggestedPackages();
}
function showCariDateError() {
  const modal = $('cariErrorModal');
  if (!modal) return;
  modal.hidden = false;
  setTimeout(() => { const ok = $('cariErrorOk'); if (ok) ok.focus(); }, 0);
}
function closeCariDateError() {
  const modal = $('cariErrorModal');
  if (modal) modal.hidden = true;
  setSaleMode('package');
  const dateInput = $('pkgDate');
  if (dateInput) dateInput.focus({ preventScroll: true });
  const form = $('packageForm');
  if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast('Cari satış için lütfen gelecekte bir tarih seç.', 'info', { title: 'Tarihi değiştir' });
}
function savePackageSale(event, cariSale = false) {
  event.preventDefault();
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan satış kaydedilemez.'); return; }
  const customerName = readCustomerName('pkgCustomer');
  if (!customerName) { warnMissingCustomer('pkgCustomer'); return; }
  // Cari satış yalnızca gelecek tarihli olabilir; aynı gün ve geçmiş tarihler reddedilir.
  const saleDate = $('pkgDate').value || todayISO();
  if (cariSale && saleDate <= todayISO()) {
    showCariDateError();
    return;
  }
  if (!validateFormInputs($('packageForm'))) return;
  const c = pkgCompute();
  if (!c.lines.length || c.lines.some(l => !l.p || l.qty < 1)) {
    toast('Her satır için bir ürün seç ve adedi en az 1 gir.', 'warning'); return;
  }
  if (!(c.price > 0)) { toast('Paket satış fiyatını gir.', 'warning'); return; }
  // Aynı ürün birden fazla satırdaysa tek kalemde birleştirilir.
  const merged = new Map();
  c.lines.forEach(l => {
    const prev = merged.get(l.p.id);
    if (prev) { prev.qty += l.qty; prev.lineCost += l.lineCost; }
    else merged.set(l.p.id, {p: l.p, qty: l.qty, unitCost: l.unitCost, lineCost: l.lineCost});
  });
  const x = params();
  const lines = [...merged.values()];
  const shortageLine = lines.find(l => readyStockOf(l.p) < l.qty * c.pq);
  if (shortageLine) {
    toast(`${stockGuardMessage()}. "${shortageLine.p.name || 'İsimsiz ürün'}" için hazır ${fmt(readyStockOf(shortageLine.p),0)} adet var, ${fmt(shortageLine.qty * c.pq,0)} adet gerekiyor.`, 'warning', {title:'Mamul stok yetersiz'});
    return;
  }
  const maintenanceShare = round2(lines.reduce(
    (sum, l) => sum + maintenanceShareForProduct(l.p, l.qty * c.pq, x), 0
  ));
  const items = lines.map(l => ({
    productId: l.p.id, name: l.p.name || 'İsimsiz ürün', qty: l.qty,
    unitCost: l.unitCost, lineCost: l.lineCost, unitListPrice: Math.max(0, Number(l.p.sale) || 0)
  }));
  const perPackageUnits = items.reduce((sum, i) => sum + i.qty, 0);
  const typedName = $('pkgName').value.trim();
  const record = {
    type: 'package',
    date: saleDate,
    customerName,
    packageName: typedName || '',
    productName: typedName || items.map(i => `${i.name} ×${i.qty}`).join(' + '),
    items,
    qty: c.pq, unitsTotal: perPackageUnits * c.pq,
    unitPrice: c.price, unitCost: c.cost,
    revenue: c.revenue, totalCost: c.totalCost, profit: c.totalProfit,
    // Cari satışta parasal veriler kayıtta durur ama cariState "realized" olana kadar
    // hiçbir toplama, kâra, bakım fonuna veya grafiğe işlenmez.
    maintenanceShare: cariSale ? 0 : maintenanceShare,
    ...(cariSale ? { cari: true, cariState: 'pending', cariMaintenanceShare: maintenanceShare, cariCreatedAt: Date.now() } : {}),
    note: $('pkgNote').value.trim(), createdAt: Date.now(),
    costSnapshot: {
      params: clone(x),
      items: lines.map(l => {
        const b = calc(l.p, x);
        return {
          productId: l.p.id, name: l.p.name || 'İsimsiz ürün', qty: l.qty, hours: Number(l.p.hours) || 0,
          breakdown: {filament:b.filament, electric:b.electric, stand:b.stand, machine:b.machine, wear:b.wear, fire:b.fire, lighter:b.lighter, extra:b.extra, unit:b.unit}
        };
      }),
      capturedAt: new Date().toISOString()
    }
  };
  const requirements = lines.map(line => ({
    productId: line.p.id, name: line.p.name || 'İsimsiz ürün', qty: line.qty * c.pq
  }));
  commitSaleWithFinishedStock(record, requirements, cariSale ? 0 : maintenanceShare)
    .then(() => {
      PKG.items = [{productId:'', qty:1}];
      $('pkgCustomer').value = '';
      $('pkgName').value = ''; $('pkgNote').value = ''; $('pkgQty').value = 1; $('pkgPrice').value = 0;
      $('pkgDate').value = todayISO();
      renderPackageRows();
      toast(cariSale
        ? `Cari satış oluşturuldu (${saleDate}). Ürün stoktan düşüldü; parasal veriler "Satışı gerçekleştir" düğmesine basılana kadar işlenmeyecek.`
        : `Paket satışı buluta kaydedildi. Net kâr: ${money(record.profit)}${maintenanceShare > 0 ? ` · Bakım fonuna ${money(maintenanceShare)} aktarıldı` : ''}`,
        cariSale ? 'info' : 'success', cariSale ? { title: 'Cari satış bekliyor', duration: 7000 } : undefined);
    })
    .catch(error => { if(!['insufficient-finished-stock','offline-stock-guard','transaction-aborted'].includes(error.message)) cloudError(error, 'paket satışı kaydetme'); });
}
/* Bekleyen cari satışı, normal satış gibi muhasebeleştirir.
   Tek atomik transaction: cariState 'realized' olur, bakım fonu payı havuza eklenir.
   Ciro / maliyet / kâr alanları kayıtta zaten saklı olduğu için bu andan sonra
   tüm toplamlara ve grafiğe dahil olur. */
function realizeCariSale(saleId) {
  if (!cloudReady || !rootRef) { toast('Bulut bağlantısı kurulmadan satış gerçekleştirilemez.'); return; }
  if (!firebaseConnected || navigator.onLine === false) {
    toast('Bağlantı yok. Cari satış bağlantı gelene kadar gerçekleştirilemez.', 'warning');
    return;
  }
  let credited = 0;
  const runAttempt = attempt => new Promise((resolve, reject) => {
    let missing = false, already = false;
    credited = 0;
    rootRef.transaction(current => {
      missing = false; already = false; credited = 0;
      const root = current || {};
      const record = root.sales && root.sales[saleId];
      if (!record) { missing = true; return; }
      if (!(record.cari && record.cariState !== 'realized')) { already = true; return; }
      const share = Math.max(0, Number(record.cariMaintenanceShare ?? record.maintenanceShare) || 0);
      root.sales = { ...root.sales, [saleId]: { ...record, cariState: 'realized', realizedAt: Date.now(), maintenanceShare: share } };
      if (share > 0) {
        credited = share;
        const fund = root.maintenanceFund && typeof root.maintenanceFund === 'object' ? root.maintenanceFund : {};
        root.maintenanceFund = {
          ...fund,
          balance: round2((Number(fund.balance) || 0) + share),
          totalAccrued: round2((Number(fund.totalAccrued) || 0) + share),
          updatedAt: Date.now()
        };
      }
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        cloudError(error, 'cari satışı gerçekleştirme');
        reject(error); return;
      }
      if (!committed) {
        if (missing) { resolve('missing'); return; }
        if (already) { resolve('already'); return; }
        if (attempt < TX_MAX_ATTEMPTS - 1) {
          setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        reject(new Error('transaction-aborted')); return;
      }
      resolve('done');
    }, false);
  });
  acquireRootCache().then(release => runAttempt(0).finally(release))
    .then(result => {
      if (result === 'done') toast(`Cari satış gerçekleştirildi; ciro, maliyet ve kâr normal satış gibi işlendi.${credited > 0 ? ` Bakım fonuna ${money(credited)} aktarıldı.` : ''}`, 'success');
      else if (result === 'already') toast('Bu cari satış zaten gerçekleştirilmiş.', 'info');
      else if (result === 'missing') toast('Cari satış kaydı bulunamadı.', 'warning');
    })
    .catch(error => { if (!['transaction-aborted'].includes(error.message)) cloudError(error, 'cari satışı gerçekleştirme'); });
}
/* Cari satışı iptal eder: önce uyarı sorar, onaylanırsa kaydı siler ve
   stoktan düşülen ürünleri mamul stoğuna geri ekler. */
function cancelCariSale(saleId) {
  const record = sales.find(s => String(s.id) === String(saleId));
  if (!record || !isCariPending(record)) { toast('İptal edilecek bekleyen cari satış bulunamadı.', 'warning'); return; }
  if (!cloudReady || !rootRef) { toast('Bulut bağlantısı kurulmadan cari satış iptal edilemez.'); return; }
  confirmDialog({
    title: 'Cari satışı iptal et',
    message: `“${record.productName || 'Cari satış'}” kaydı iptal edilecek. Satış için stoktan düşülen ürünler mamul stoğuna geri eklenecek. Bu işlem geri alınamaz.`,
    confirmText: 'Cari satışı iptal et',
    cancelText: 'Vazgeç',
    danger: true
  }).then(ok => {
    if (!ok) return;
    deleteSaleWithStockRestore(record.id, record)
      .then(deleted => {
        if (deleted === false) toast('Cari satış kaydı zaten silinmiş.', 'info');
        else toast('Cari satış iptal edildi; ürünler mamul stoğuna geri eklendi.', 'success');
      })
      .catch(error => { if (!['transaction-aborted'].includes(error.message)) cloudError(error, 'cari satışı iptal etme'); });
  });
}
/* ---------- Cari satış: vade tarihini erteleme ----------
   1) "Tarihi ertele" -> tarih seçme penceresi, 2) doğrulama (geçmiş/bugün/aynı tarih reddedilir),
   3) onay adımı, 4) onaydan sonra yalnızca bu cari kaydın `date` alanı güncellenir.
   Yazma, kaydın hâlâ bekleyen cari olduğunu kontrol eden tek bir transaction'dır; böylece başka bir
   sekmede gerçekleştirilmiş/iptal edilmiş bir kaydın tarihi yanlışlıkla değişmez. */
let cariPostponeState = null; // { id, oldDate, newDate, step: 'pick' | 'confirm', busy, previous }
function cariIsoToTR(iso) { return String(iso || '').split('-').reverse().join('.'); }
function cariTomorrowISO() {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function cariPostponeValidate(value, oldDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) || !localDate(value)) return 'Lütfen yeni bir vade tarihi seç.';
  const today = todayISO();
  if (value < today) return 'Geçmiş bir tarihe erteleme yapılamaz. Lütfen bugünden sonraki bir tarih seç.';
  if (value === today) return 'Bugünün tarihi seçilemez. Yeni vade tarihi bugünden sonraki bir gün olmalı.';
  if (value === String(oldDate)) return 'Seçtiğin tarih mevcut vade tarihiyle aynı. Farklı bir tarih seç.';
  return '';
}
function cariPostponeShowError(message) {
  const box = $('cariPostponeError'), input = $('cariPostponeDate');
  if (box) { box.textContent = message || ''; box.hidden = !message; }
  if (input) { if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
}
function renderCariPostpone() {
  const st = cariPostponeState; if (!st) return;
  const record = sales.find(s => String(s.id) === st.id);
  const label = record ? `${saleCustomerName(record)} · ${record.productName || 'Cari satış'}` : 'Cari satış';
  const confirmStep = st.step === 'confirm';
  $('cariPostponeTitle').textContent = confirmStep ? 'Tarih değişikliğini onayla' : 'Vade tarihini ertele';
  $('cariPostponeInfo').textContent = confirmStep
    ? `“${label}” kaydının vade tarihi ${cariIsoToTR(st.oldDate)} yerine ${cariIsoToTR(st.newDate)} olarak güncellenecek. Onaylıyor musun?`
    : `“${label}” · Mevcut vade tarihi: ${cariIsoToTR(st.oldDate)}. Yeni vade tarihini seç; geçmiş bir tarih seçilemez.`;
  $('cariPostponeForm').hidden = confirmStep;
  $('cariPostponeCancel').textContent = confirmStep ? 'Geri dön' : 'Vazgeç';
  $('cariPostponeOk').textContent = confirmStep ? 'Onayla' : 'Tamam';
  $('cariPostponeOk').disabled = !!st.busy;
  $('cariPostponeCancel').disabled = !!st.busy;
}
function openCariPostpone(saleId) {
  const record = sales.find(s => String(s.id) === String(saleId));
  if (!record || !isCariPending(record)) { toast('Ertelenecek bekleyen cari satış bulunamadı.', 'warning'); return; }
  if (!cloudReady || !rootRef) { toast('Bulut bağlantısı kurulmadan vade tarihi değiştirilemez.'); return; }
  const modal = $('cariPostponeModal'), input = $('cariPostponeDate');
  if (!modal || !input) return;
  cariPostponeState = { id: String(record.id), oldDate: String(record.date || ''), newDate: '', step: 'pick', busy: false, previous: document.activeElement };
  input.min = cariTomorrowISO();
  input.value = '';
  cariPostponeShowError('');
  renderCariPostpone();
  modal.hidden = false;
  setTimeout(() => input.focus(), 0);
}
function closeCariPostpone() {
  const modal = $('cariPostponeModal'), st = cariPostponeState;
  if (modal) modal.hidden = true;
  cariPostponeState = null;
  if (st && st.previous && st.previous.focus && document.contains(st.previous)) st.previous.focus({ preventScroll: true });
}
function cariPostponeBack() {
  const st = cariPostponeState; if (!st || st.busy) return;
  if (st.step === 'confirm') {
    st.step = 'pick';
    renderCariPostpone();
    setTimeout(() => { const input = $('cariPostponeDate'); if (input) input.focus(); }, 0);
  } else closeCariPostpone();
}
function cariPostponeNext() {
  const st = cariPostponeState; if (!st || st.busy) return;
  if (st.step === 'pick') {
    const value = $('cariPostponeDate').value;
    const error = cariPostponeValidate(value, st.oldDate);
    if (error) { cariPostponeShowError(error); $('cariPostponeDate').focus(); return; }
    cariPostponeShowError('');
    st.newDate = value; st.step = 'confirm';
    renderCariPostpone();
    setTimeout(() => $('cariPostponeOk').focus(), 0);
    return;
  }
  commitCariPostpone();
}
function commitCariPostpone() {
  const st = cariPostponeState; if (!st || st.busy) return;
  if (!cloudReady || !salesRef) { toast('Bulut bağlantısı kurulmadan vade tarihi değiştirilemez.'); return; }
  if (!firebaseConnected || navigator.onLine === false) {
    toast('Bağlantı yok. Vade tarihi bağlantı gelene kadar değiştirilemez.', 'warning');
    return;
  }
  const { id, oldDate, newDate } = st;
  let outcome = 'done';
  st.busy = true; renderCariPostpone();
  salesRef.child(id).transaction(current => {
    outcome = 'done';
    if (current === null) { outcome = 'missing'; return current; }
    if (!(current.cari && current.cariState !== 'realized')) { outcome = 'notPending'; return; }
    if (cariPostponeValidate(newDate, current.date)) { outcome = 'invalid'; return; }
    return {
      ...current,
      date: newDate,
      cariOriginalDate: current.cariOriginalDate || current.date || '',
      cariPostponedAt: Date.now(),
      cariPostponeCount: (Number(current.cariPostponeCount) || 0) + 1
    };
  }, (error, committed, snapshot) => {
    if (cariPostponeState === st) { st.busy = false; renderCariPostpone(); }
    if (error) { cloudError(error, 'vade tarihini erteleme'); return; }
    const value = snapshot && snapshot.val();
    if (committed && value && value.date === newDate) {
      if (cariPostponeState === st) closeCariPostpone();
      toast(`Vade tarihi ${cariIsoToTR(oldDate)} yerine ${cariIsoToTR(newDate)} olarak güncellendi.`, 'success', { title: 'Vade ertelendi' });
      return;
    }
    if (cariPostponeState === st) closeCariPostpone();
    if (outcome === 'notPending') toast('Bu cari satış artık beklemede değil (gerçekleştirilmiş veya iptal edilmiş olabilir). Tarih değiştirilmedi.', 'warning');
    else if (outcome === 'missing' || (committed && !value)) toast('Cari satış kaydı bulunamadı.', 'warning');
    else if (outcome === 'invalid') toast('Seçilen tarih artık geçerli değil. Lütfen yeniden dene.', 'warning');
    else toast('Vade tarihi güncellenemedi. Lütfen tekrar dene.', 'warning');
  }, false);
}
function initCariPostpone() {
  const modal = $('cariPostponeModal');
  if (!modal) return;
  $('cariPostponeOk').addEventListener('click', cariPostponeNext);
  $('cariPostponeCancel').addEventListener('click', cariPostponeBack);
  $('cariPostponeDate').addEventListener('input', () => cariPostponeShowError(''));
  modal.addEventListener('mousedown', event => { if (event.target === modal && cariPostponeState && !cariPostponeState.busy) closeCariPostpone(); });
  modal.addEventListener('keydown', event => {
    if (!cariPostponeState) return;
    if (event.key === 'Escape') { event.preventDefault(); if (!cariPostponeState.busy) closeCariPostpone(); }
    else if (event.key === 'Enter' && event.target && event.target.id === 'cariPostponeDate') { event.preventDefault(); cariPostponeNext(); }
    else if (event.key === 'Tab') {
      const list = [$('cariPostponeDate'), $('cariPostponeCancel'), $('cariPostponeOk')].filter(el => el && !el.disabled && !el.closest('[hidden]'));
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      const next = event.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length;
      event.preventDefault(); list[next].focus();
    }
  });
}
function saleNameCell(sale) {
  const cariBadge = isCariPending(sale) ? '<span class="sale-badge cari">Cari · bekliyor</span>' : '';
  if (sale.type !== 'package') return `${cariBadge}${esc(sale.productName)}`;
  const contents = packageItemsOf(sale).map(i => `${esc(i.name)} ×${fmt(i.qty, 0)}`).join(' + ');
  return `${cariBadge}<span class="sale-badge package">Paket</span>${esc(sale.productName)}${contents ? `<small class="pkg-contents">${contents}</small>` : ''}`;
}
function saleQtyCell(sale) {
  return sale.type === 'package' ? `${fmt(sale.qty, 0)} paket` : fmt(sale.qty, 0);
}
function showPackageDetails(sale) {
  const items = packageItemsOf(sale);
  const perPackageUnits = items.reduce((sum, i) => sum + i.qty, 0);
  $('saleDetailTitle').textContent = `${sale.productName} — paket satışı`;
  $('saleDetailSubtitle').textContent = `Satış tarihi: ${sale.date} · Birim maliyetler satış anındaki değerlerle saklanır; bugünkü fiyatlarla yeniden hesaplanmaz.`;
  $('saleDetailContent').innerHTML = `
    <h3 class="detail-section-title">Paket içeriği ve maliyeti (1 paket için)</h3>
    <div class="table-wrap"><table class="detail-table"><thead><tr><th>Ürün</th><th>Adet</th><th>Birim maliyet</th><th>Kalem maliyeti</th></tr></thead><tbody>
      ${items.map(i => `<tr><td>${esc(i.name)}</td><td>${fmt(i.qty, 0)}</td><td>${money(i.unitCost)}</td><td>${money(i.lineCost)}</td></tr>`).join('')}
      <tr><td><strong>Paket maliyeti</strong></td><td><strong>${fmt(perPackageUnits, 0)}</strong></td><td></td><td><strong>${money(sale.unitCost)}</strong></td></tr>
    </tbody></table></div>
    <div class="detail-total"><span>Paket satış fiyatı<strong>${money(sale.unitPrice)}</strong></span><span>Paket adedi<strong>${fmt(sale.qty, 0)}</strong></span><span>Toplam ciro<strong>${money(sale.revenue)}</strong></span><span>Toplam maliyet<strong>${money(sale.totalCost)}</strong></span><span>Bu satışın net kârı<strong>${money(sale.profit)}</strong></span></div>`;
  $('saleDetailModal').hidden = false;
}
/* Geçmiş (veya bekleyen cari) bir satışı yeniden satışa hazırlar.
   Yeni kayıt oluşturmaz: ilgili formu eski içerikle doldurur ve düzenlemeye açar.
   Kullanıcı içeriği, adedi ve fiyatı değiştirebilir; kayıt yalnızca form gönderildiğinde
   (savePackageSale / saveSale) mamul stoktan düşülerek yazılır. Başlamadan önce teyit istenir. */
async function openRepackageSale(saleId) {
  const sale = sales.find(item => String(item.id) === String(saleId));
  if (!sale) { toast('Tekrar edilecek satış bulunamadı.', 'warning'); return; }
  const isPackage = sale.type === 'package';
  const label = sale.productName || (isPackage ? 'Paket' : 'Ürün');
  const ok = await confirmDialog({
    title: 'Satışı tekrar et',
    message: `“${label}” satışının içeriği ${isPackage ? 'Paket Satış Ekle' : 'Tekli satış'} formuna aktarılacak. Bu adımda kayıt oluşmaz; formu kontrol edip kaydettiğinde yeni satış oluşur. Devam edilsin mi?`,
    confirmText: 'Formu doldur'
  });
  if (!ok) return;
  if (!isPageActive('newsale')) { showPage('newsale'); history.replaceState(null, '', '#newsale'); }
  if (!isPackage) {
    const product = productById(sale.productId);
    if (!product) { toast('Bu satıştaki ürün silinmiş; tekrar satış formu doldurulamadı.', 'warning'); return; }
    setSaleMode('single');
    if ($('saleCatalogFilter')) $('saleCatalogFilter').value = 'all';
    if ($('saleProductSearch')) $('saleProductSearch').value = '';
    renderSaleProductOptions();
    $('saleProduct').value = product.id;
    $('saleCustomer').value = String(sale.customerName || '').trim();
    $('saleQty').value = Math.max(1, Math.floor(Number(sale.qty)) || 1);
    $('salePrice').value = Math.max(0, Number(sale.unitPrice) || 0);
    $('saleDate').value = todayISO();
    $('saleNote').value = '';
    const sform = $('saleForm');
    sform.classList.add('is-editing');
    setTimeout(() => sform.classList.remove('is-editing'), 1600);
    sform.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Tekrar satış formu açıldı. İstersen adet ve fiyatı değiştir; kaydedince yeni satış oluşur.', 'info', { title: 'Yeniden satış hazırlığı', duration: 6500 });
    return;
  }
  const sourceItems = packageItemsOf(sale);
  const missing = [];
  const items = sourceItems.map(item => {
    if (!productById(item.productId)) missing.push(item.name);
    return { productId: productById(item.productId) ? item.productId : '', qty: Math.max(1, Math.floor(item.qty) || 1) };
  });
  PKG.items = items.length ? items : [{ productId: '', qty: 1 }];
  PKG.sig = null;
  $('pkgName').value = sale.packageName || '';
  $('pkgCustomer').value = String(sale.customerName || '').trim();
  $('pkgQty').value = 1;
  $('pkgPrice').value = Math.max(0, Number(sale.unitPrice) || 0);
  $('pkgDate').value = todayISO();
  $('pkgNote').value = '';
  setSaleMode('package');
  renderPackageRows();
  updatePackageSummary();
  const form = $('packageForm');
  form.classList.add('is-editing');
  setTimeout(() => form.classList.remove('is-editing'), 1600);
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const firstSelect = $('pkgItemRows') && $('pkgItemRows').querySelector('select');
  if (firstSelect) setTimeout(() => firstSelect.focus({ preventScroll: true }), 260);
  toast(
    missing.length
      ? `Tekrar satış formu açıldı. Silinmiş ürünler çıkarıldı: ${missing.join(', ')}. İçeriği ve fiyatı düzenleyip kaydet.`
      : 'Tekrar satış formu açıldı. İstersen ürün ekle/çıkar, adet ve fiyatı değiştir; kaydedince yeni satış oluşur.',
    'info', { title: 'Yeniden satış hazırlığı', duration: 6500 }
  );
}
function initPackageUi() {
  const form = $('packageForm');
  if (!form) return;
  document.querySelectorAll('[data-sale-mode]').forEach(btn => btn.addEventListener('click', () => setSaleMode(btn.dataset.saleMode)));
  form.addEventListener('input', event => {
    const el = event.target;
    if (el.id === 'pkgProductSearch') { renderPackageRows(); return; }
    if (el.matches('[data-pkg-field="qty"]')) {
      const row = el.closest('[data-pkg-row]');
      if (row && PKG.items[Number(row.dataset.pkgRow)]) PKG.items[Number(row.dataset.pkgRow)].qty = Math.max(0, Number(el.value) || 0);
    }
    if (el.matches('[data-pkg-field="qty"], #pkgPrice, #pkgQty')) updatePackageSummary();
  });
  form.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.id === 'pkgProductSearch') event.preventDefault(); });
  form.addEventListener('change', event => {
    const el = event.target;
    if (el.id === 'pkgCatalogFilter') { renderPackageRows(); return; }
    if (el.matches('[data-pkg-field="productId"]')) {
      const row = el.closest('[data-pkg-row]');
      if (row && PKG.items[Number(row.dataset.pkgRow)]) PKG.items[Number(row.dataset.pkgRow)].productId = el.value;
      updatePackageSummary();
    }
  });
  form.addEventListener('click', event => {
    if (event.target.closest('#pkgAddItem')) {
      PKG.items.push({productId:'', qty:1});
      renderPackageRows();
      const selects = $('pkgItemRows').querySelectorAll('select');
      if (selects.length) selects[selects.length - 1].focus();
      return;
    }
    const removeBtn = event.target.closest('[data-pkg-remove]');
    if (removeBtn) {
      PKG.items.splice(Number(removeBtn.dataset.pkgRemove), 1);
      if (!PKG.items.length) PKG.items.push({productId:'', qty:1});
      renderPackageRows();
      return;
    }
    if (event.target.closest('[data-pkg-apply-list]')) {
      $('pkgPrice').value = Math.round(pkgCompute().listPrice * 100) / 100;
      updatePackageSummary();
    }
  });
  form.addEventListener('submit', savePackageSale);
  if ($('cariSaleBtn')) $('cariSaleBtn').addEventListener('click', () => savePackageSale({ preventDefault() {} }, true));
  if ($('cariErrorOk')) $('cariErrorOk').addEventListener('click', closeCariDateError);
  initCariPostpone();
  $('pkgDate').value = todayISO();
}

/* =========================================================
 * BAKIM & GİDER YÖNETİMİ
 * Satışlardan biriken teorik bakım payı (maintenanceFund.balance) burada
 * gösterilir; girilen gerçek masraflar maintenanceLogs'a yazılır ve aynı
 * atomik transaction içinde fondan düşülür.
 * ========================================================= */
function renderMaintenance() {
  if (!$('maintenanceBalance')) return;
  const balance = Number(maintenanceFund.balance) || 0;
  $('maintenanceBalance').textContent = money(balance);
  $('maintenanceBalance').classList.toggle('profit-negative', balance < 0);
  $('maintenanceBalance').classList.toggle('profit-positive', balance >= 0);
  if ($('maintenanceAccrued')) $('maintenanceAccrued').textContent = money(maintenanceFund.totalAccrued || 0);
  if ($('maintenanceSpent')) $('maintenanceSpent').textContent = money(maintenanceFund.totalSpent || 0);
  if ($('maintenanceCount')) $('maintenanceCount').textContent = `${maintenanceLogs.length} masraf kaydı`;
  const rowsEl = $('maintenanceRows');
  if (rowsEl) {
    rowsEl.innerHTML = maintenanceLogs.map(log => `<tr>
      <td>${esc(log.date || '—')}</td>
      <td>${esc(log.description || 'Bakım masrafı')}</td>
      <td>${esc(log.part || 'Diğer')}</td>
      <td class="profit-negative">− ${money(log.amount)}</td>
      <td><button class="delete-btn" type="button" data-maintenance-delete="${esc(log.id)}" title="Masraf kaydını sil" aria-label="Masraf kaydını sil">×</button></td>
    </tr>`).join('');
    refreshTableLabels(rowsEl.closest('table'));
  }
  if ($('maintenanceEmpty')) $('maintenanceEmpty').style.display = maintenanceLogs.length ? 'none' : 'block';
}
async function saveMaintenanceExpense(event) {
  event.preventDefault();
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan masraf kaydedilemez.'); return; }
  if (!firebaseConnected || navigator.onLine === false) { toast('Bağlantı yok. Masraf kaydı bağlantı gelene kadar yapılamaz.', 'warning'); return; }
  if (!validateFormInputs($('maintenanceForm'))) return;
  const description = $('maintenanceDescription').value.trim();
  if (!description) { toast('Masraf açıklaması gir.', 'warning'); $('maintenanceDescription').focus(); return; }
  const parsed = parseStrictNumber($('maintenanceAmount').value, {min:0.01, max:100000000});
  if (!parsed.ok) { toast(`Tutar: ${parsed.reason}.`, 'error'); return; }
  const amount = round2(parsed.value);
  const date = $('maintenanceDate').value || todayISO();
  const part = $('maintenancePart').value || 'Diğer';
  if (amount > (Number(maintenanceFund.balance) || 0)) {
    const ok = await confirmDialog({
      title:'Fon bakiyesi yetersiz',
      message:`Masraf (${money(amount)}) biriken fondan (${money(maintenanceFund.balance)}) büyük. Bakiye eksiye düşecek. Devam edilsin mi?`,
      confirmText:'Yine de kaydet', danger:true
    });
    if (!ok) return;
  }
  const logRef = maintenanceLogsRef.push();
  const log = {description, amount, date, part, type:'expense', createdAt:Date.now()};
  const apply = attempt => new Promise((resolve, reject) => {
    rootRef.transaction(current => {
      const root = current || {};
      const fund = root.maintenanceFund && typeof root.maintenanceFund === 'object' ? root.maintenanceFund : {};
      root.maintenanceLogs = {...(root.maintenanceLogs || {}), [logRef.key]: log};
      root.maintenanceFund = {
        ...fund,
        balance: round2((Number(fund.balance) || 0) - amount),
        totalAccrued: round2(Number(fund.totalAccrued) || 0),
        totalSpent: round2((Number(fund.totalSpent) || 0) + amount),
        updatedAt: Date.now()
      };
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) {
          setTimeout(() => apply(attempt + 1).then(resolve, reject), txRetryDelay(attempt));
          return;
        }
        toast('Masraf kaydedilemedi, lütfen tekrar deneyin.', 'error');
        reject(error); return;
      }
      if (!committed) {
        if (attempt < TX_MAX_ATTEMPTS - 1) { setTimeout(() => apply(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
        toast('Masraf kaydedilemedi (eşzamanlı çakışma).', 'error');
        reject(new Error('transaction-aborted')); return;
      }
      resolve();
    }, false);
  });
  const releaseRootCache = await acquireRootCache();
  try {
    await apply(0);
    $('maintenanceDescription').value = ''; $('maintenanceAmount').value = '';
    $('maintenanceDate').value = todayISO();
    toast(`Bakım masrafı ${money(amount)} fondan düşüldü.`, 'success');
  } catch (error) {
    console.error('bakım masrafı', error);
  } finally {
    releaseRootCache();
  }
}
function initMaintenanceUi() {
  const form = $('maintenanceForm');
  if (!form) return;
  form.addEventListener('submit', saveMaintenanceExpense);
  initWasteUi();
  if ($('maintenanceDate')) $('maintenanceDate').value = todayISO();
  if ($('maintenanceRows')) {
    $('maintenanceRows').addEventListener('click', event => {
      const button = event.target.closest('[data-maintenance-delete]');
      if (!button || !cloudReady) return;
      const log = maintenanceLogs.find(item => String(item.id) === String(button.dataset.maintenanceDelete));
      if (!log) return;
      confirmDialog({
        title:'Masraf kaydını sil',
        message:`${log.description || 'Bakım masrafı'} (${money(log.amount)}) kaydı silinecek ve tutar fona geri eklenecek.`,
        confirmText:'Sil ve fona iade et', danger:true
      }).then(ok => {
        if (!ok) return;
        acquireRootCache().then(release => rootRef.transaction(current => {
          const root = current || {};
          if (!root.maintenanceLogs || !root.maintenanceLogs[log.id]) return;
          delete root.maintenanceLogs[log.id];
          const fund = root.maintenanceFund && typeof root.maintenanceFund === 'object' ? root.maintenanceFund : {};
          root.maintenanceFund = {
            ...fund,
            balance: round2((Number(fund.balance) || 0) + (Number(log.amount) || 0)),
            totalAccrued: round2(Number(fund.totalAccrued) || 0),
            totalSpent: round2(Math.max(0, (Number(fund.totalSpent) || 0) - (Number(log.amount) || 0))),
            updatedAt: Date.now()
          };
          return root;
        }, error => {
          if (error) { cloudError(error, 'bakım masrafı silme'); return; }
          toast('Masraf kaydı silindi; tutar bakım fonuna iade edildi.', 'success');
        }, false).then(release, release));
      });
    });
  }
  renderMaintenance();
}

/* =========================================================
 * VERİ YÖNETİMİ — Excel (.xlsx), CSV, JSON yedek / geri yükleme
 * ========================================================= */
function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link);
  link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function fileStamp() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
}
function colorSummary(product) {
  const colors = productColors(product);
  return colors.length ? colors.map(c => `${c.name || 'Renk'} ${c.grams} g`).join(' | ') : 'Renk tanımlanmadı';
}
/* SheetJS (xlsx) yalnızca Excel dışa aktarımında, isteğe bağlı yüklenir.
 * Öncelik aynı kaynaklı yerel dosyadır: tarayıcı gizlilik/tracking koruması
 * üçüncü taraf CDN betiklerinin depolama erişimini engellediği için CDN uyarısı
 * oluşmaz. Yerel dosya yoksa ağ hatasına karşı CDN tek yedek olarak denenir. */
let xlsxLoadPromise = null;
function loadXlsxLibrary() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (xlsxLoadPromise) return xlsxLoadPromise;
  const sources = [
    'vendor/xlsx.full.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
  ];
  xlsxLoadPromise = new Promise((resolve, reject) => {
    const trySource = index => {
      if (index >= sources.length) { reject(new Error('xlsx-unavailable')); return; }
      const script = document.createElement('script');
      script.src = sources[index];
      script.async = true;
      script.referrerPolicy = 'no-referrer';
      script.onload = () => {
        if (window.XLSX) { resolve(window.XLSX); return; }
        script.remove();
        trySource(index + 1);
      };
      script.onerror = () => { script.remove(); trySource(index + 1); };
      document.head.appendChild(script);
    };
    trySource(0);
  }).catch(error => {
    xlsxLoadPromise = null;
    throw error;
  });
  return xlsxLoadPromise;
}
async function exportExcel() {
  try {
    await loadXlsxLibrary();
  } catch (error) {
    toast('Excel kütüphanesi yüklenemedi. vendor/xlsx.full.min.js dosyasını veya internet bağlantısını kontrol et.', 'error');
    return;
  }
  if (typeof XLSX === 'undefined') { toast('Excel kütüphanesi yüklenemedi.', 'error'); return; }
  try {
    const wb = XLSX.utils.book_new();
    const addSheet = (name, headers, rows, widths) => {
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      ws['!cols'] = widths.map(w => ({wch:w}));
      if (ws['!ref']) ws['!autofilter'] = {ref: ws['!ref']};
      XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    };
    const p = params();
    addSheet('Urunler',
      ['Ürün', 'Adet', 'Hazır mamul stok', 'Toplam gram', 'Baskı süresi (saat)', 'Satış fiyatı (TL)', 'Renkler', 'Birim maliyet (TL)', 'Birim kâr (TL)'],
      state.products.map(prod => {
        const c = calc(prod);
        return [prod.name || 'İsimsiz ürün', Number(prod.qty) || 0, readyStockOf(prod), Number(prod.grams) || 0, Number(prod.hours) || 0,
          round2(prod.sale), colorSummary(prod), round2(c.unit), round2(c.profit)];
      }),
      [28, 8, 18, 14, 20, 18, 40, 18, 16]);
    addSheet('Uretim',
      ['Tarih', 'Ürün', 'Adet', 'Renk tüketimi', 'Toplam gram', 'Üretim sonrası mamul'],
      productionLogs.map(log => {
        const colors = Array.isArray(log.colors) ? log.colors : Object.values(log.colors || {});
        return [log.date || '', log.productName || '', Number(log.qty) || 0,
          colors.map(color => `${color.name} ${color.grams} g`).join(' | '),
          round2(log.totalGrams), Number(log.readyStockAfter) || 0];
      }),
      [12, 30, 8, 50, 14, 22]);
    addSheet('Satislar',
      ['Tarih', 'Tür', 'Ürün / paket', 'Adet', 'Satılan birim', 'Birim fiyat (TL)', 'Ciro (TL)', 'Birim maliyet (TL)', 'Toplam maliyet (TL)', 'Net kâr (TL)', 'Bakım payı (TL)', 'Not'],
      sales.filter(sale => !isCariPending(sale)).map(sale => [sale.date || '', sale.type === 'package' ? 'Paket' : 'Tekli', sale.productName || '',
        Number(sale.qty) || 0, Number(sale.unitsTotal ?? sale.qty) || 0, round2(sale.unitPrice),
        round2(sale.revenue), round2(sale.unitCost), round2(sale.totalCost), round2(sale.profit),
        round2(sale.maintenanceShare), sale.note || '']),
      [12, 10, 34, 8, 14, 16, 14, 18, 18, 14, 16, 30]);
    addSheet('FilamentStok',
      ['Renk', 'Stok (kg)', 'Toplam ağırlık (g)', 'Ağırlıklı ortalama fiyat (TL/kg)'],
      Object.entries(filamentStock).map(([color, raw]) => {
        const entry = normalizeStockEntry(raw);
        return [color, round3(entry.kg), Math.round(entry.totalWeightGrams), round2(entry.weightedAveragePricePerKg ?? p.filamentPrice)];
      }),
      [24, 14, 20, 30]);
    addSheet('AtikHataliBaski',
      ['Tarih', 'Renk', 'Gram', 'Baskı saati', 'Filament (TL)', 'Amortisman (TL)', 'Elektrik (TL)', 'Toplam maliyet (TL)', 'Not'],
      wasteLogs.map(log => [log.date || '', log.color || '', round2(log.grams), round2(log.hours),
        round2(log.filamentCost), round2(log.amortization), round2(log.energyCost), wasteTotalOf(log), log.note || '']),
      [12, 16, 10, 14, 16, 18, 16, 22, 34]);
    addSheet('Parametreler',
      ['Anahtar', 'Değer'],
      Object.entries({...p, minStockKg:Math.max(0, Number(state.minStockKg) || 0), filamentStockKg:Math.max(0, Number(state.filamentStockKg) || 0)}),
      [28, 18]);
    addSheet('BakimFonu',
      ['Tarih', 'Açıklama', 'Parça', 'Tutar (TL)'],
      maintenanceLogs.map(log => [log.date || '', log.description || '', log.part || 'Diğer', round2(log.amount)]),
      [14, 40, 18, 16]);
    addSheet('BakimOzeti',
      ['Alan', 'Değer'],
      [['Biriken fon (TL)', round2(maintenanceFund.balance)], ['Toplam tahakkuk (TL)', round2(maintenanceFund.totalAccrued)], ['Toplam masraf (TL)', round2(maintenanceFund.totalSpent)]],
      [30, 18]);
    XLSX.writeFile(wb, `PrintCost_Yedek_${fileStamp()}.xlsx`);
    toast('Excel dosyası tüm veri sekmeleriyle indirildi.', 'success');
  } catch (error) {
    console.error('excel', error);
    toast('Excel dosyası oluşturulamadı.', 'error');
  }
}
function csvEscape(value) {
  const text = String(value ?? '');
  return /[;"\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
function exportCsv() {
  const dataset = $('csvDataset')?.value || 'sales';
  let headers = [], rows = [];
  if (dataset === 'products') {
    headers = ['Ürün', 'Adet', 'Hazır mamul stok', 'Toplam gram', 'Baskı süresi (saat)', 'Satış fiyatı', 'Renkler'];
    rows = state.products.map(prod => [prod.name || '', Number(prod.qty) || 0, readyStockOf(prod), Number(prod.grams) || 0, Number(prod.hours) || 0, round2(prod.sale), colorSummary(prod)]);
  } else if (dataset === 'stock') {
    headers = ['Renk', 'Stok (kg)', 'Toplam gram', 'Ağırlıklı ortalama fiyat (TL/kg)'];
    rows = Object.entries(filamentStock).map(([color, raw]) => {
      const entry = normalizeStockEntry(raw);
      return [color, round3(entry.kg), Math.round(entry.totalWeightGrams), round2(entry.weightedAveragePricePerKg ?? params().filamentPrice)];
    });
  } else {
    headers = ['Tarih', 'Ürün', 'Adet', 'Ciro', 'Toplam maliyet', 'Net kâr'];
    rows = sales.filter(sale => !isCariPending(sale)).map(sale => [sale.date || '', sale.productName || '', Number(sale.qty) || 0, round2(sale.revenue), round2(sale.totalCost), round2(sale.profit)]);
  }
  const csv = '﻿' + [headers, ...rows].map(row => row.map(csvEscape).join(';')).join('\r\n');
  downloadBlob(`PrintCost_${dataset}_${fileStamp()}.csv`, new Blob([csv], {type:'text/csv;charset=utf-8'}));
  toast('CSV dosyası indirildi.', 'success');
}
function exportJsonBackup() {
  if (!cloudReady || !rootRef) { toast('Bulut bağlantısı olmadan yedek alınamaz.', 'warning'); return; }
  rootRef.once('value')
    .then(snap => {
      const payload = JSON.stringify(snap.val() || {}, null, 2);
      downloadBlob(`PrintCost_Yedek_${fileStamp()}.json`, new Blob([payload], {type:'application/json;charset=utf-8'}));
      toast('Ham JSON yedeği indirildi.', 'success');
    })
    .catch(error => cloudError(error, 'JSON yedeği'));
}
const BACKUP_ALLOWED_KEYS = ['params', 'catalogs', 'filamentStock', 'products', 'sales', 'costHistory', 'maintenanceFund', 'maintenanceLogs', 'productionLogs', 'filamentPurchases', 'wasteLogs', 'readyPackages', 'auth', 'system'];
function restoreJsonBackup(file) {
  if (!file) return;
  if (!cloudReady || !rootRef) { toast('Bulut bağlantısı olmadan yedek geri yüklenemez.', 'warning'); return; }
  if (file.size > 20 * 1024 * 1024) { toast('Yedek dosyası en fazla 20 MB olabilir.', 'error'); return; }
  const reader = new FileReader();
  reader.onload = async () => {
    let payload;
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      payload = parsed && typeof parsed === 'object' && parsed.root && typeof parsed.root === 'object' ? parsed.root : parsed;
    } catch (error) {
      toast('JSON dosyası okunamadı. Geçerli bir yedek dosyası seç.', 'error'); return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      toast('Yedek formatı geçersiz: kök nesne bekleniyor.', 'error'); return;
    }
    const unknown = Object.keys(payload).filter(key => !BACKUP_ALLOWED_KEYS.includes(key));
    if (unknown.length) { toast(`Yedekte tanınmayan alanlar var: ${unknown.slice(0, 5).join(', ')}`, 'error'); return; }
    if (!Object.keys(payload).length) { toast('Yedek dosyası boş.', 'error'); return; }
    const ok = await confirmDialog({
      title:'Yedekten geri yükle',
      message:'Mevcut bulut verileri yedekteki içerikle değiştirilecek. Oturum hesapları korunur. Bu işlem geri alınamaz; önce güncel bir yedek almanız önerilir.',
      confirmText:'Geri yükle', danger:true
    });
    if (!ok) return;
    try {
      // Oturum hesaplarının kazara silinmesini önlemek için auth düğümü korunur.
      const authSnap = await rootRef.child('auth').once('value');
      if (authSnap.exists() && !payload.auth) payload.auth = authSnap.val();
      await rootRef.set(payload);
      toast('Yedek Firebase Realtime Database’e geri yüklendi.', 'success');
    } catch (error) {
      cloudError(error, 'yedek geri yükleme');
    }
  };
  reader.onerror = () => toast('Yedek dosyası okunamadı.', 'error');
  reader.readAsText(file);
}
function initDataManagementUi() {
  $('exportExcelBtn')?.addEventListener('click', exportExcel);
  $('exportCsvBtn')?.addEventListener('click', exportCsv);
  $('exportJsonBtn')?.addEventListener('click', exportJsonBackup);
  const input = $('restoreJsonInput');
  if (input) {
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      restoreJsonBackup(file);
      input.value = '';
    });
  }
  $('restoreJsonBtn')?.addEventListener('click', () => { if (input) input.click(); });
}

/* =========================================================
 * HAZIR PAKET — adı olan, tekrar kullanılabilir ürün listeleri
 * Veri: printcost/readyPackages/{pushId} = { name, items:[{productId, name, qty}], createdAt, updatedAt }
 * Hazır paket yalnızca bir şablondur: stok düşmez, ciro/kâr oluşmaz. "Satışa ekle" paketin
 * içeriğini Paket Satış Ekle formuna aktarır; asıl satış orada kaydedilir.
 * Kaydetme, güncelleme, silme ve satışa ekleme adımlarının hepsi teyit ister.
 * ========================================================= */
const RP = { items: [{productId: '', qty: 1}], editingId: null, sig: null };

function readyPackageItemsOf(pkg) {
  const value = pkg && pkg.items;
  const list = Array.isArray(value) ? value : (value && typeof value === 'object' ? Object.values(value) : []);
  return list.filter(Boolean).map(item => ({
    productId: String(item.productId ?? ''),
    name: String(item.name ?? 'Ürün'),
    qty: Math.max(1, Math.floor(Number(item.qty)) || 1)
  }));
}
function rpResolveProduct(item) {
  return productById(item.productId)
    || (() => { const same = state.products.filter(p => (p.name || '') === item.name); return same.length === 1 ? same[0] : undefined; })();
}
function renderReadyPackageRows() {
  const wrap = $('rpItemRows');
  if (!wrap) return;
  fillCatalogFilter($('rpCatalogFilter'));
  const filterId = $('rpCatalogFilter')?.value || 'all', query = $('rpProductSearch')?.value || '';
  const optionsFor = keepId => {
    if (!state.products.length) return '<option value="">Önce ürün ekle</option>';
    const {html, count} = saleProductOptions({catalogId: filterId, query, keepId});
    return `<option value="">${count ? 'Ürün seç…' : 'Aramaya uyan ürün yok'}</option>${html}`;
  };
  wrap.innerHTML = RP.items.map((item, i) => `<div class="pkg-item-row" data-rp-row="${i}">
    <select data-rp-field="productId" aria-label="Hazır pakete dahil ürün">${optionsFor(item.productId)}</select>
    <input type="number" min="1" max="100000" step="1" value="${Number(item.qty) || 0}" data-rp-field="qty" aria-label="Ürün adedi">
    <span class="pkg-line-cost" data-rp-cost="${i}">—</span>
    <button class="delete-btn" type="button" data-rp-remove="${i}" title="Satırı kaldır" aria-label="Satırı kaldır">×</button>
  </div>`).join('');
  wrap.querySelectorAll('select').forEach((select, i) => {
    select.value = RP.items[i].productId || '';
    if (select.value !== (RP.items[i].productId || '')) { RP.items[i].productId = ''; select.value = ''; }
  });
  updateReadyPackageSummary();
}
function updateReadyPackageSummary() {
  const x = params();
  let cost = 0, list = 0;
  RP.items.forEach((item, i) => {
    const p = productById(item.productId), qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    const el = document.querySelector(`[data-rp-cost="${i}"]`);
    if (p && qty > 0) {
      const unit = calc(p, x).unit;
      cost += unit * qty; list += (Number(p.sale) || 0) * qty;
      if (el) el.textContent = `${money(unit)} × ${fmt(qty, 0)} = ${money(unit * qty)}`;
    } else if (el) el.textContent = '—';
  });
  const box = $('rpSuggest');
  if (box) box.innerHTML = cost > 0 ? `Paket maliyeti: <strong>${money(cost)}</strong> · Tekil satış fiyatları toplamı: <strong>${money(list)}</strong>` : '';
}
function syncReadyPackageProducts() {
  if (!$('rpItemRows')) return;
  const sig = state.products.map(p => `${p.id}:${p.name || ''}:${productCatalogId(p)}`).join('|') + '#' + catalogList().map(c => `${c.id}:${c.name}`).join('|');
  if (sig === RP.sig) return;
  RP.sig = sig;
  RP.items.forEach(item => { if (item.productId && !productById(item.productId)) item.productId = ''; });
  renderReadyPackageRows();
  renderReadyPackages();
}
function resetReadyPackageForm() {
  RP.items = [{productId: '', qty: 1}];
  RP.editingId = null;
  if ($('rpName')) $('rpName').value = '';
  if ($('rpModeLabel')) $('rpModeLabel').textContent = 'Yeni hazır paket';
  if ($('rpSaveLabel')) $('rpSaveLabel').textContent = 'Hazır paketi kaydet';
  if ($('rpCancelEdit')) $('rpCancelEdit').hidden = true;
  renderReadyPackageRows();
  renderReadyPackages();
}
async function saveReadyPackage(event) {
  event.preventDefault();
  if (!cloudReady || !readyPackagesRef) { toast('Bulut bağlantısı kurulmadan hazır paket kaydedilemez.'); return; }
  const name = ($('rpName').value || '').trim();
  if (!name) { toast('Hazır paket için bir isim gir.', 'warning'); $('rpName').focus(); return; }
  const lines = RP.items.map(item => ({p: productById(item.productId), qty: Math.floor(Number(item.qty) || 0)}));
  if (!lines.length || lines.some(l => !l.p || l.qty < 1 || l.qty > 100000)) {
    toast('Her satır için bir ürün seç ve adedi 1 ile 100.000 arasında gir.', 'warning'); return;
  }
  const merged = new Map();
  lines.forEach(l => {
    const prev = merged.get(l.p.id);
    if (prev) prev.qty += l.qty; else merged.set(l.p.id, {p: l.p, qty: l.qty});
  });
  const editing = RP.editingId;
  const duplicate = readyPackages.find(pkg => searchKey(pkg.name) === searchKey(name) && String(pkg.id) !== String(editing || ''));
  if (duplicate) { toast(`“${name}” adında bir hazır paket zaten var. Farklı bir isim seç.`, 'warning'); return; }
  const items = [...merged.values()].map(l => ({productId: l.p.id, name: l.p.name || 'İsimsiz ürün', qty: l.qty}));
  const units = items.reduce((sum, i) => sum + i.qty, 0);
  const ok = await confirmDialog({
    title: editing ? 'Hazır paketi güncelle' : 'Hazır paketi kaydet',
    message: `“${name}” paketi ${items.length} kalem · ${fmt(units, 0)} ürünle ${editing ? 'güncellenecek' : 'kaydedilecek'}. Onaylıyor musun?`,
    confirmText: editing ? 'Güncelle' : 'Kaydet'
  });
  if (!ok) return;
  if (editing && !readyPackages.some(pkg => String(pkg.id) === String(editing))) {
    toast('Düzenlenen hazır paket artık yok (silinmiş olabilir). Değişiklik kaydedilmedi.', 'warning');
    resetReadyPackageForm(); return;
  }
  const now = Date.now();
  const write = editing
    ? readyPackagesRef.child(editing).update({name, items, updatedAt: now})
    : readyPackagesRef.push().set({name, items, createdAt: now, updatedAt: now});
  write.then(() => {
    toast(editing ? `“${name}” hazır paketi güncellendi.` : `“${name}” hazır paketi kaydedildi.`, 'success');
    resetReadyPackageForm();
  }).catch(error => cloudError(error, 'hazır paket kaydetme'));
}
function editReadyPackage(id) {
  const pkg = readyPackages.find(p => String(p.id) === String(id));
  if (!pkg) { toast('Düzenlenecek hazır paket bulunamadı.', 'warning'); return; }
  const missing = [];
  const items = readyPackageItemsOf(pkg).map(item => {
    const p = rpResolveProduct(item);
    if (!p) missing.push(item.name);
    return {productId: p ? p.id : '', qty: item.qty};
  });
  RP.items = items.length ? items : [{productId: '', qty: 1}];
  RP.editingId = String(pkg.id);
  $('rpName').value = pkg.name || '';
  $('rpModeLabel').textContent = `Düzenleniyor: ${pkg.name || 'Hazır paket'}`;
  $('rpSaveLabel').textContent = 'Değişiklikleri kaydet';
  $('rpCancelEdit').hidden = false;
  renderReadyPackageRows();
  renderReadyPackages();
  $('readyPackageForm').scrollIntoView({behavior: 'smooth', block: 'center'});
  toast(missing.length
    ? `Silinmiş ürünler çıkarıldı: ${missing.join(', ')}. İçeriği düzenleyip kaydetmeden önce teyit istenecek.`
    : 'Paket düzenleme için açıldı. Kaydetmeden önce teyit istenecek.', 'info', {title: 'Hazır paket düzenleme'});
}
async function deleteReadyPackage(id) {
  const pkg = readyPackages.find(p => String(p.id) === String(id));
  if (!pkg) return;
  if (!cloudReady || !readyPackagesRef) { toast('Bulut bağlantısı kurulmadan hazır paket silinemez.'); return; }
  const ok = await confirmDialog({
    title: 'Hazır paketi sil',
    message: `“${pkg.name || 'Hazır paket'}” hazır paketi silinecek. Geçmiş satış kayıtları etkilenmez. Onaylıyor musun?`,
    confirmText: 'Paketi sil', danger: true
  });
  if (!ok) return;
  readyPackagesRef.child(pkg.id).remove()
    .then(() => { if (String(RP.editingId) === String(pkg.id)) resetReadyPackageForm(); toast(`“${pkg.name || 'Hazır paket'}” silindi.`, 'success'); })
    .catch(error => cloudError(error, 'hazır paket silme'));
}
async function useReadyPackageForSale(id) {
  const pkg = readyPackages.find(p => String(p.id) === String(id));
  if (!pkg) { toast('Hazır paket bulunamadı.', 'warning'); return; }
  const items = readyPackageItemsOf(pkg);
  const ok = await confirmDialog({
    title: 'Hazır paketi satışa ekle',
    message: `“${pkg.name || 'Hazır paket'}” paketinin ${items.length} kalemlik içeriği Paket Satış Ekle formuna aktarılacak. Formdaki mevcut ürün satırları ve paket adı değiştirilir; kayıt, formu kaydettiğinde oluşur. Devam edilsin mi?`,
    confirmText: 'Satışa ekle'
  });
  if (!ok) return;
  const missing = [];
  const rows = items.map(item => {
    const p = rpResolveProduct(item);
    if (!p) { missing.push(item.name); return null; }
    return {productId: p.id, qty: item.qty};
  }).filter(Boolean);
  PKG.items = rows.length ? rows : [{productId: '', qty: 1}];
  PKG.sig = null;
  $('pkgName').value = pkg.name || '';
  $('pkgQty').value = 1;
  setSaleMode('package');
  renderPackageRows();
  updatePackageSummary();
  const form = $('packageForm');
  form.classList.add('is-editing');
  setTimeout(() => form.classList.remove('is-editing'), 1600);
  form.scrollIntoView({behavior: 'smooth', block: 'center'});
  toast(missing.length
    ? `Paket içeriği forma aktarıldı. Silinmiş ürünler çıkarıldı: ${missing.join(', ')}. Müşteri adı ve fiyatı girip kaydet.`
    : 'Paket içeriği forma aktarıldı. Müşteri adı ve paket fiyatını girip kaydet.', 'info', {title: 'Hazır paket satışa eklendi', duration: 6500});
}
// Hazır paket listesi arama durumu (paket adı veya içindeki ürün adı).
const RP_SEARCH = {q: ''};
function readyPackageMatches(pkg, q) {
  const tokens = searchKey(q).split(' ').filter(Boolean);
  if (!tokens.length) return true;
  const names = readyPackageItemsOf(pkg).map(item => { const p = rpResolveProduct(item); return (p && p.name) || item.name || ''; });
  const hay = searchKey([pkg.name || '', ...names].join(' '));
  return tokens.every(t => hay.includes(t));
}
// Paket Satış Ekle formunun üstündeki "Önerilen paketler": createdAt'e göre en yeni 5 hazır paket.
function renderSuggestedPackages() {
  const box = $('pkgSuggested'), list = $('pkgSuggestedList');
  if (!box || !list) return;
  const recent = readyPackages.slice()
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || String(a.name || '').localeCompare(String(b.name || ''), 'tr'))
    .slice(0, 5);
  const pkgForm = $('packageForm');
  box.hidden = !recent.length || !pkgForm || pkgForm.hidden;
  if (!recent.length) { list.innerHTML = ''; return; }
  list.innerHTML = recent.map(pkg => {
    const items = readyPackageItemsOf(pkg);
    let maxPackages = Infinity, units = 0;
    items.forEach(item => {
      units += item.qty;
      const p = rpResolveProduct(item);
      maxPackages = p ? Math.min(maxPackages, Math.floor(readyStockOf(p) / item.qty)) : 0;
    });
    if (!Number.isFinite(maxPackages)) maxPackages = 0;
    return `<button type="button" class="pkg-suggest-card" data-rp-use="${esc(pkg.id)}" title="Paket içeriğini forma aktar">
      <strong>${esc(pkg.name || 'İsimsiz paket')}</strong>
      <span>${fmt(items.length, 0)} kalem · ${fmt(units, 0)} ürün</span>
      <em class="${maxPackages < 1 ? 'is-short' : ''}">Hazır stokla ${fmt(maxPackages, 0)} paket</em>
    </button>`;
  }).join('');
}
function renderReadyPackages() {
  renderSuggestedPackages();
  const list = $('readyPkgList'), panel = $('readyPackagePanel');
  if (!list || !panel || panel.hidden) return;
  const x = params();
  const shown = readyPackages.filter(pkg => readyPackageMatches(pkg, RP_SEARCH.q));
  const searching = Boolean(searchKey(RP_SEARCH.q));
  $('rpCount').textContent = `${readyPackages.length} paket`;
  $('readyPkgEmpty').style.display = readyPackages.length ? 'none' : 'block';
  if ($('readyPkgNoMatch')) $('readyPkgNoMatch').style.display = (readyPackages.length && !shown.length) ? 'block' : 'none';
  if ($('rpSearchInfo')) $('rpSearchInfo').textContent = searching && readyPackages.length ? `${shown.length} / ${readyPackages.length} paket gösteriliyor` : '';
  list.innerHTML = shown.map(pkg => {
    const items = readyPackageItemsOf(pkg);
    let cost = 0, listPrice = 0, maxPackages = Infinity, missing = 0, units = 0;
    const lis = items.map(item => {
      units += item.qty;
      const p = rpResolveProduct(item);
      if (!p) { missing++; maxPackages = 0; return `<li class="is-missing"><span>${esc(item.name)} (silinmiş)</span><b>×${fmt(item.qty, 0)}</b></li>`; }
      cost += calc(p, x).unit * item.qty;
      listPrice += (Number(p.sale) || 0) * item.qty;
      maxPackages = Math.min(maxPackages, Math.floor(readyStockOf(p) / item.qty));
      return `<li><span>${esc(p.name || item.name)}</span><b>×${fmt(item.qty, 0)}</b></li>`;
    }).join('');
    if (!Number.isFinite(maxPackages)) maxPackages = 0;
    return `<article class="ready-pkg-card${String(RP.editingId) === String(pkg.id) ? ' is-editing' : ''}">
      <div class="rp-card-head"><strong>${esc(pkg.name || 'İsimsiz paket')}</strong><span class="tag">${fmt(items.length, 0)} kalem · ${fmt(units, 0)} ürün</span></div>
      <ul class="rp-items">${lis}</ul>
      <div class="rp-meta"><span>Maliyet: <b>${money(cost)}</b></span><span>Liste fiyatı: <b>${money(listPrice)}</b></span><span class="${maxPackages < 1 ? 'is-short' : ''}">Hazır stokla ${fmt(maxPackages, 0)} paket</span></div>
      <div class="rp-actions">
        <button class="btn btn-primary" type="button" data-rp-use="${esc(pkg.id)}">Satışa ekle</button>
        <button class="btn btn-ghost" type="button" data-rp-edit="${esc(pkg.id)}">Düzenle</button>
        <button class="btn btn-ghost" type="button" data-rp-delete="${esc(pkg.id)}">Sil</button>
      </div></article>`;
  }).join('');
}
function initReadyPackageUi() {
  const form = $('readyPackageForm');
  if (!form) return;
  form.addEventListener('submit', saveReadyPackage);
  form.addEventListener('input', event => {
    const el = event.target;
    if (el.id === 'rpProductSearch') { renderReadyPackageRows(); return; }
    if (el.matches('[data-rp-field="qty"]')) {
      const row = el.closest('[data-rp-row]');
      if (row && RP.items[Number(row.dataset.rpRow)]) RP.items[Number(row.dataset.rpRow)].qty = Math.max(0, Number(el.value) || 0);
      updateReadyPackageSummary();
    }
  });
  form.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.id === 'rpProductSearch') event.preventDefault(); });
  form.addEventListener('change', event => {
    const el = event.target;
    if (el.id === 'rpCatalogFilter') { renderReadyPackageRows(); return; }
    if (el.matches('[data-rp-field="productId"]')) {
      const row = el.closest('[data-rp-row]');
      if (row && RP.items[Number(row.dataset.rpRow)]) RP.items[Number(row.dataset.rpRow)].productId = el.value;
      updateReadyPackageSummary();
    }
  });
  form.addEventListener('click', event => {
    if (event.target.closest('#rpAddItem')) {
      RP.items.push({productId: '', qty: 1});
      renderReadyPackageRows();
      const selects = $('rpItemRows').querySelectorAll('select');
      if (selects.length) selects[selects.length - 1].focus();
      return;
    }
    const removeBtn = event.target.closest('[data-rp-remove]');
    if (removeBtn) {
      RP.items.splice(Number(removeBtn.dataset.rpRemove), 1);
      if (!RP.items.length) RP.items.push({productId: '', qty: 1});
      renderReadyPackageRows();
      return;
    }
    if (event.target.closest('#rpCancelEdit')) resetReadyPackageForm();
  });
  const rpSearch = $('rpListSearch');
  if (rpSearch) {
    rpSearch.addEventListener('input', () => { RP_SEARCH.q = rpSearch.value; renderReadyPackages(); });
    rpSearch.addEventListener('keydown', event => {
      if (event.key === 'Escape' && rpSearch.value) { rpSearch.value = ''; RP_SEARCH.q = ''; renderReadyPackages(); }
      if (event.key === 'Enter') event.preventDefault();
    });
  }
  const suggested = $('pkgSuggestedList');
  if (suggested) suggested.addEventListener('click', event => {
    const use = event.target.closest('[data-rp-use]');
    if (use) useReadyPackageForSale(use.dataset.rpUse);
  });
  $('readyPkgList').addEventListener('click', event => {
    const use = event.target.closest('[data-rp-use]');
    if (use) { useReadyPackageForSale(use.dataset.rpUse); return; }
    const edit = event.target.closest('[data-rp-edit]');
    if (edit) { editReadyPackage(edit.dataset.rpEdit); return; }
    const del = event.target.closest('[data-rp-delete]');
    if (del) deleteReadyPackage(del.dataset.rpDelete);
  });
  renderReadyPackageRows();
}

/* =========================================================
 * SATIŞ ARAMA MOTORU — tarih, isim (ürün / paket / müşteri / not) ve fiyat
 * Arama etkinken tablo TÜM dönemlerdeki kayıtları tarar; üstteki toplam
 * kartları ve grafik seçili "Kayıt dönemi"ne göre çalışmaya devam eder.
 * ========================================================= */
const SALES_SEARCH = {q: '', from: '', to: '', min: '', max: ''};
function salesSearchActive() {
  return Boolean(SALES_SEARCH.q.trim() || SALES_SEARCH.from || SALES_SEARCH.to || SALES_SEARCH.min !== '' || SALES_SEARCH.max !== '');
}
// "450", "450,50", "1.250,50", "₺450" gibi terimleri sayı adaylarına çevirir.
function searchPriceCandidates(term) {
  const raw = String(term).replace(/[₺\s]/g, '').replace(/tl$/i, '');
  if (!raw || !/^[\d.,]+$/.test(raw)) return [];
  const out = [];
  if (raw.includes(',')) out.push(Number(raw.replace(/\./g, '').replace(',', '.')));
  else {
    out.push(Number(raw));
    if (/^\d{1,3}(\.\d{3})+$/.test(raw)) out.push(Number(raw.replace(/\./g, '')));
  }
  return out.filter(Number.isFinite);
}
function saleSearchHaystack(sale) {
  const iso = String(sale.date || ''), tr = iso.split('-').reverse().join('.');
  const parts = [iso, tr, sale.customerName, sale.productName, sale.packageName, sale.note,
    ...packageItemsOf(sale).map(i => i.name),
    sale.type === 'package' ? 'paket' : 'tekli', isCariPending(sale) ? 'cari' : ''];
  return searchKey(parts.join(' '));
}
function saleSearchTermMatches(term, sale, hay) {
  const dm = term.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})$/);
  if (dm) return hay.includes(`${dm[1].padStart(2, '0')}.${dm[2].padStart(2, '0')}.${dm[3]}`);
  if (hay.includes(term)) return true;
  const prices = [Number(sale.unitPrice) || 0, Number(sale.revenue) || 0];
  return searchPriceCandidates(term).some(n => prices.some(v => Math.abs(v - n) < 0.005));
}
function searchSalesAll() {
  const terms = searchKey(SALES_SEARCH.q).split(' ').filter(Boolean);
  const min = SALES_SEARCH.min === '' || !Number.isFinite(Number(SALES_SEARCH.min)) ? null : Number(SALES_SEARCH.min);
  const max = SALES_SEARCH.max === '' || !Number.isFinite(Number(SALES_SEARCH.max)) ? null : Number(SALES_SEARCH.max);
  return sales.filter(sale => {
    const date = String(sale.date || '');
    if (SALES_SEARCH.from && date < SALES_SEARCH.from) return false;
    if (SALES_SEARCH.to && date > SALES_SEARCH.to) return false;
    if (min !== null || max !== null) {
      const inRange = [sale.unitPrice, sale.revenue].some(v => { const n = Number(v) || 0; return (min === null || n >= min) && (max === null || n <= max); });
      if (!inRange) return false;
    }
    if (terms.length) {
      const hay = saleSearchHaystack(sale);
      if (!terms.every(term => saleSearchTermMatches(term, sale, hay))) return false;
    }
    return true;
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));
}
function visibleSalesRecords(periodRecords) {
  return salesSearchActive() ? searchSalesAll() : (periodRecords || filteredSales().records);
}
function sxISO(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function sxTR(iso) { return String(iso || '').split('-').reverse().join('.'); }
function sxQuickRange(key) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const from = new Date(t);
  if (key === 'all') return {from: '', to: ''};
  if (key === 'week') from.setDate(t.getDate() - ((t.getDay() + 6) % 7));
  else if (key === 'month') from.setDate(1);
  else if (key === '30') from.setDate(t.getDate() - 29);
  return {from: sxISO(from), to: sxISO(t)};
}
function updateSalesSearchInfo(count) {
  const active = salesSearchActive();
  const qText = SALES_SEARCH.q.trim();
  const dateOn = Boolean(SALES_SEARCH.from || SALES_SEARCH.to);
  const priceOn = SALES_SEARCH.min !== '' || SALES_SEARCH.max !== '';
  const chips = [];
  if (qText) chips.push(['q', `“${esc(qText)}”`]);
  if (dateOn) chips.push(['date', `Tarih: ${SALES_SEARCH.from ? sxTR(SALES_SEARCH.from) : '…'} – ${SALES_SEARCH.to ? sxTR(SALES_SEARCH.to) : '…'}`]);
  if (priceOn) chips.push(['price', `Fiyat: ${SALES_SEARCH.min !== '' ? money(SALES_SEARCH.min) : '…'} – ${SALES_SEARCH.max !== '' ? money(SALES_SEARCH.max) : '…'}`]);
  const box = $('salesSearchChips');
  if (box) {
    box.hidden = !chips.length;
    box.innerHTML = chips.map(([key, label]) => `<span class="sx-chip">${label}<button type="button" data-sx-clear="${key}" aria-label="Bu filtreyi kaldır" title="Kaldır">×</button></span>`).join('');
  }
  const info = $('salesSearchInfo');
  if (info) info.textContent = active ? `${fmt(count, 0)} kayıt bulundu · tüm dönemlerde aranıyor` : '';
  if ($('salesSearchClear')) $('salesSearchClear').hidden = !active;
  if ($('salesSearchReset')) $('salesSearchReset').hidden = !qText;
  if ($('salesSearchBar')) $('salesSearchBar').classList.toggle('is-active', active);
  const badge = $('salesFilterBadge'), n = (dateOn ? 1 : 0) + (priceOn ? 1 : 0);
  if (badge) { badge.hidden = !n; badge.textContent = n; }
  document.querySelectorAll('[data-sx-quick]').forEach(btn => {
    const r = sxQuickRange(btn.dataset.sxQuick);
    btn.classList.toggle('active', (r.from || r.to || dateOn) ? (r.from === SALES_SEARCH.from && r.to === SALES_SEARCH.to) : false);
  });
  const empty = $('salesEmpty');
  if (empty) {
    if (!empty.dataset.defaultText) empty.dataset.defaultText = empty.textContent;
    empty.textContent = active ? 'Aramana uyan satış kaydı bulunamadı. Filtreleri değiştirmeyi veya “Tümünü temizle” düğmesini dene.' : empty.dataset.defaultText;
  }
}
function initSalesSearchUi() {
  const bar = $('salesSearchBar');
  if (!bar) return;
  let timer = null;
  const read = () => {
    SALES_SEARCH.q = $('salesSearchText').value;
    SALES_SEARCH.from = $('salesSearchFrom').value;
    SALES_SEARCH.to = $('salesSearchTo').value;
    SALES_SEARCH.min = $('salesSearchMin').value;
    SALES_SEARCH.max = $('salesSearchMax').value;
    renderSales();
  };
  const setField = (id, value) => { $(id).value = value; };
  $('salesSearchText').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(read, 160); });
  $('salesSearchText').addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();
    if (event.key === 'Escape' && $('salesSearchText').value) { event.preventDefault(); setField('salesSearchText', ''); read(); }
  });
  ['salesSearchFrom', 'salesSearchTo', 'salesSearchMin', 'salesSearchMax'].forEach(id => {
    $(id).addEventListener('change', read);
    if (id.includes('Min') || id.includes('Max')) $(id).addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(read, 250); });
  });
  $('salesFilterToggle').addEventListener('click', () => {
    const panel = $('salesFilterPanel'), open = panel.hidden;
    panel.hidden = !open;
    $('salesFilterToggle').setAttribute('aria-expanded', String(open));
    if (open) $('salesSearchFrom').focus({preventScroll: true});
  });
  bar.addEventListener('click', event => {
    const quick = event.target.closest('[data-sx-quick]');
    if (quick) {
      const r = quick.dataset.sxQuick === 'today' ? {from: sxISO(new Date()), to: sxISO(new Date())} : sxQuickRange(quick.dataset.sxQuick);
      setField('salesSearchFrom', r.from); setField('salesSearchTo', r.to); read(); return;
    }
    const chip = event.target.closest('[data-sx-clear]');
    if (chip) {
      const key = chip.dataset.sxClear;
      if (key === 'q') setField('salesSearchText', '');
      if (key === 'date') { setField('salesSearchFrom', ''); setField('salesSearchTo', ''); }
      if (key === 'price') { setField('salesSearchMin', ''); setField('salesSearchMax', ''); }
      read(); return;
    }
    if (event.target.closest('#salesSearchReset')) { setField('salesSearchText', ''); read(); $('salesSearchText').focus(); return; }
    if (event.target.closest('#salesSearchClear')) {
      ['salesSearchText', 'salesSearchFrom', 'salesSearchTo', 'salesSearchMin', 'salesSearchMax'].forEach(id => setField(id, ''));
      read(); $('salesSearchText').focus();
    }
  });
  // "/" tuşu, yazı alanında değilken aramaya odaklanır.
  document.addEventListener('keydown', event => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (/^(input|textarea|select)$/i.test(event.target.tagName) || event.target.isContentEditable) return;
    if (typeof isPageActive === 'function' && !isPageActive('sales')) return;
    event.preventDefault();
    $('salesSearchText').focus();
  });
}

/* =========================================================
 * SATIŞ İÇERİĞİNİ DÜZENLE — gerçekleşmiş ve bekleyen cari satışlar
 * Paket fiyatı, ürünler, adetler, isim, müşteri, tarih ve not değiştirilebilir.
 * Kayıt tek transaction'da yazılır: eski kalemlerin mamul stoğu iade edilir, yenileri
 * düşülür (yetersizse hiçbir şey yazılmaz), bakım fonu farkı işlenir. Değişmeyen ürünlerin
 * satış anındaki birim maliyeti korunur; yeni eklenen ürünler bugünkü maliyetle hesaplanır.
 * Kaydetmeden önce teyit istenir.
 * ========================================================= */
const SE = {id: null, type: 'single', items: [{productId: '', qty: 1}], busy: false, previous: null};

function saleRestoreLines(sale) {
  const lines = [];
  if (sale && sale.type === 'package') {
    const packs = Math.max(1, Math.floor(Number(sale.qty) || 1));
    packageItemsOf(sale).forEach(item => { if (item.qty > 0) lines.push({productId: item.productId, name: item.name, qty: Math.floor(item.qty * packs)}); });
  } else if (sale) {
    const qty = Math.max(0, Math.floor(Number(sale.qty) || 0));
    if (qty > 0) lines.push({productId: sale.productId, name: sale.productName, qty});
  }
  return lines;
}
function saleEditOld() { return sales.find(s => String(s.id) === String(SE.id)); }
function saleEditProductOptions(keepId) {
  const {html} = saleProductOptions({catalogId: 'all', query: '', keepId});
  return `<option value="">Ürün seç…</option>${html}`;
}
function renderSaleEditRows() {
  const wrap = $('seItemRows');
  if (!wrap) return;
  wrap.innerHTML = SE.items.map((item, i) => `<div class="pkg-item-row" data-se-row="${i}">
    <select data-se-field="productId" aria-label="Pakete dahil ürün">${saleEditProductOptions(item.productId)}</select>
    <input type="number" min="1" max="100000" step="1" value="${Number(item.qty) || 0}" data-se-field="qty" aria-label="Ürün adedi">
    <span class="pkg-line-cost" data-se-cost="${i}">—</span>
    <button class="delete-btn" type="button" data-se-remove="${i}" title="Satırı kaldır" aria-label="Satırı kaldır">×</button>
  </div>`).join('');
  wrap.querySelectorAll('select').forEach((select, i) => {
    select.value = SE.items[i].productId || '';
    if (select.value !== (SE.items[i].productId || '')) { SE.items[i].productId = ''; select.value = ''; }
  });
  updateSaleEditSummary();
}
// Düzenlenen satırın maliyet hesabı: aynı ürünse satış anındaki birim maliyet korunur.
function saleEditCompute() {
  const old = saleEditOld() || {}, x = params();
  const oldItems = old.type === 'package' ? packageItemsOf(old) : [];
  let lines;
  if (SE.type === 'package') {
    lines = SE.items.map(item => {
      const p = productById(item.productId);
      const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
      const prev = p ? oldItems.find(o => sameProductId(o.productId, p.id)) : null;
      const unitCost = p ? (prev ? prev.unitCost : calc(p, x).unit) : 0;
      return {p, qty, unitCost, lineCost: unitCost * qty, prev};
    });
  } else {
    const p = productById($('seProduct').value);
    const unitCost = p ? (sameProductId(p.id, old.productId) ? (Number(old.unitCost) || 0) : calc(p, x).unit) : 0;
    lines = [{p, qty: 1, unitCost, lineCost: unitCost, prev: null}];
  }
  const cost = lines.reduce((sum, l) => sum + l.lineCost, 0);
  const pq = Math.max(1, Math.floor(Number($('seQty').value) || 0));
  const price = Math.max(0, Number($('sePrice').value) || 0);
  return {old, x, lines, cost, pq, price, revenue: price * pq, totalCost: cost * pq, profit: (price - cost) * pq};
}
function updateSaleEditSummary() {
  const box = $('seSummary');
  if (!box || $('saleEditModal').hidden) return;
  const c = saleEditCompute();
  document.querySelectorAll('[data-se-cost]').forEach(el => {
    const l = c.lines[Number(el.dataset.seCost)];
    el.textContent = l && l.p && l.qty > 0 ? `${money(l.unitCost)} × ${fmt(l.qty, 0)} = ${money(l.lineCost)}` : '—';
  });
  const good = c.profit >= 0;
  box.innerHTML = `
    <article><span>${SE.type === 'package' ? 'Paket maliyeti' : 'Birim maliyet'}</span><strong>${money(c.cost)}</strong><small>Eski ürünlerde satış anındaki maliyet korunur</small></article>
    <article><span>Toplam ciro</span><strong>${money(c.revenue)}</strong><small>${fmt(c.pq, 0)} ${SE.type === 'package' ? 'paket' : 'adet'} × ${money(c.price)}</small></article>
    <article class="${good ? 'is-profit' : 'is-loss'}"><span>Bu satışın net kârı</span><strong class="${good ? 'profit-positive' : 'profit-negative'}">${money(c.profit)}</strong><small>Maliyet ${money(c.totalCost)}</small></article>`;
}
function openSaleEdit(saleId) {
  const sale = sales.find(s => String(s.id) === String(saleId));
  if (!sale) { toast('Düzenlenecek satış bulunamadı.', 'warning'); return; }
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan satış düzenlenemez.'); return; }
  SE.id = String(sale.id); SE.busy = false; SE.previous = document.activeElement;
  SE.type = sale.type === 'package' ? 'package' : 'single';
  const pending = isCariPending(sale), isPkg = SE.type === 'package';
  $('saleEditTitle').textContent = `${sale.productName || 'Satış'} — içeriği düzenle`;
  $('saleEditSubtitle').textContent = pending
    ? 'Bekleyen cari satış: vade tarihi gelecekte kalmalıdır. Parasal veriler satış gerçekleştirilene kadar toplamlara işlenmez. Kaydetmeden önce teyit istenir.'
    : 'Gerçekleşmiş satış: mamul stok ve bakım fonu farkı otomatik düzeltilir. Kaydetmeden önce teyit istenir.';
  $('seCustomer').value = String(sale.customerName || '').trim();
  $('seNameField').hidden = !isPkg;
  $('seProductField').hidden = isPkg;
  $('seItemsBlock').hidden = !isPkg;
  $('seQtyLabel').textContent = isPkg ? 'Paket adedi' : 'Adet';
  $('sePriceLabel').textContent = isPkg ? 'Paket satış fiyatı (TL / paket)' : 'Birim satış fiyatı (TL)';
  $('seName').value = sale.packageName || '';
  $('seQty').value = Math.max(1, Math.floor(Number(sale.qty)) || 1);
  $('sePrice').value = Math.max(0, Number(sale.unitPrice) || 0);
  $('seDate').value = String(sale.date || todayISO());
  $('seNote').value = sale.note || '';
  const missing = [];
  if (isPkg) {
    SE.items = packageItemsOf(sale).map(item => {
      const ok = Boolean(productById(item.productId));
      if (!ok) missing.push(item.name);
      return {productId: ok ? productById(item.productId).id : '', qty: Math.max(1, Math.floor(item.qty) || 1)};
    });
    if (!SE.items.length) SE.items = [{productId: '', qty: 1}];
    $('seItemsHint').textContent = missing.length ? `Silinmiş ürün: ${missing.join(', ')} — yerine ürün seç` : '';
  } else {
    const select = $('seProduct');
    select.innerHTML = saleEditProductOptions(sale.productId);
    const p = productById(sale.productId);
    select.value = p ? p.id : '';
    if (!p) toast('Bu satıştaki ürün silinmiş; kaydetmek için listeden bir ürün seç.', 'warning');
  }
  $('saleEditModal').hidden = false;
  if (isPkg) renderSaleEditRows(); else updateSaleEditSummary();
  setTimeout(() => $('seCustomer').focus({preventScroll: true}), 0);
}
function closeSaleEdit() {
  if (SE.busy) return;
  $('saleEditModal').hidden = true;
  SE.id = null;
  const prev = SE.previous;
  SE.previous = null;
  if (prev && prev.focus && document.contains(prev)) prev.focus({preventScroll: true});
}
// Satış kaydı + mamul stok farkı + bakım fonu farkı tek atomik transaction'da yazılır.
function commitSaleEdit(saleId, oldSale, record, newLines, fundDelta) {
  if (!cloudReady || !rootRef) return Promise.reject(new Error('Bulut bağlantısı kurulmadan satış düzenlenemez.'));
  if (!firebaseConnected || navigator.onLine === false) {
    toast('Bağlantı yok. Mamul stok farkı gerektiren düzenleme, bağlantı gelene kadar engellendi.', 'warning');
    return Promise.reject(new Error('offline-stock-guard'));
  }
  const oldLines = saleRestoreLines(oldSale);
  const wasPending = isCariPending(oldSale);
  const oldEditedAt = Number(oldSale.editedAt) || 0;
  const runAttempt = attempt => new Promise((resolve, reject) => {
    let missing = false, changed = false, shortages = [];
    rootRef.transaction(current => {
      missing = false; changed = false; shortages = [];
      const root = current || {};
      const cur = root.sales && root.sales[saleId];
      if (!cur) { missing = true; return; }
      // Başka cihazda gerçekleştirilmiş / düzenlenmişse üzerine yazılmaz.
      if (isCariPending(cur) !== wasPending || (Number(cur.editedAt) || 0) !== oldEditedAt) { changed = true; return; }
      const products = {...(root.products || {})};
      const delta = new Map();
      oldLines.forEach(l => {
        const key = matchProductKey(products, l.productId, l.name);
        if (key) delta.set(key, (delta.get(key) || 0) + l.qty);   // ürün silinmişse iade atlanır
      });
      for (const l of newLines) {
        const key = matchProductKey(products, l.productId, l.name);
        if (!key) { shortages.push({name: l.name, available: 0, need: l.qty}); return; }
        delta.set(key, (delta.get(key) || 0) - l.qty);
      }
      for (const [key, d] of delta) {
        if (!d) continue;
        const product = products[key], available = readyStockOf(product), next = available + d;
        if (next < 0) { shortages.push({name: product?.name || 'Ürün', available, need: -d}); return; }
        products[key] = {...product, readyStock: next};
      }
      root.products = products;
      root.sales = {...root.sales, [saleId]: record};
      if (fundDelta) {
        const fund = root.maintenanceFund && typeof root.maintenanceFund === 'object' ? root.maintenanceFund : {};
        root.maintenanceFund = {
          ...fund,
          balance: round2((Number(fund.balance) || 0) + fundDelta),
          totalAccrued: round2(Math.max(0, (Number(fund.totalAccrued) || 0) + fundDelta)),
          updatedAt: Date.now()
        };
      }
      return root;
    }, (error, committed) => {
      if (error) {
        if (attempt < TX_MAX_ATTEMPTS - 1 && txShouldRetry(error)) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
        cloudError(error, 'satış düzenleme');
        toast('Satış düzenlemesi kaydedilemedi, lütfen tekrar deneyin.', 'error', {title: 'Düzenleme başarısız'});
        reject(error); return;
      }
      if (!committed) {
        if (missing) { toast('Düzenlenen satış artık yok (silinmiş olabilir). Değişiklik kaydedilmedi.', 'warning'); reject(new Error('sale-missing')); return; }
        if (changed) { toast('Bu satış başka bir yerden değiştirilmiş veya gerçekleştirilmiş. Listeyi yenileyip tekrar dene; değişiklik kaydedilmedi.', 'warning', {title: 'Satış değişmiş'}); reject(new Error('sale-changed')); return; }
        if (shortages.length) {
          const detail = shortages.map(s => `${s.name}: ${fmt(s.need, 0)} adet daha gerekiyor, hazır ${fmt(s.available, 0)}`).join(' · ');
          toast(`${stockGuardMessage()}. ${detail}. Düzenleme kaydedilmedi.`, 'warning', {title: 'Mamul stok yetersiz'});
          reject(new Error('insufficient-finished-stock')); return;
        }
        if (attempt < TX_MAX_ATTEMPTS - 1) { setTimeout(() => runAttempt(attempt + 1).then(resolve, reject), txRetryDelay(attempt)); return; }
        toast('Satış düzenlenemedi (eşzamanlı çakışma), lütfen tekrar deneyin.', 'error', {title: 'Düzenleme başarısız'});
        reject(new Error('transaction-aborted')); return;
      }
      resolve(true);
    }, false);
  });
  return acquireRootCache().then(release => runAttempt(0).finally(release));
}
async function submitSaleEdit(event) {
  event.preventDefault();
  if (SE.busy) return;
  const c = saleEditCompute(), old = c.old;
  if (!old || !old.id) { toast('Düzenlenen satış bulunamadı.', 'warning'); closeSaleEdit(); return; }
  if (!cloudReady) { toast('Bulut bağlantısı kurulmadan satış düzenlenemez.'); return; }
  const customerName = $('seCustomer').value.trim();
  if (!customerName) { toast('Müşteri adı zorunlu.', 'warning'); $('seCustomer').focus(); return; }
  const date = $('seDate').value;
  if (!localDate(date)) { toast('Geçerli bir satış tarihi seç.', 'warning'); $('seDate').focus(); return; }
  const pending = isCariPending(old);
  if (pending && date !== old.date && date <= todayISO()) {
    toast('Bekleyen cari satışın vade tarihi yalnızca gelecekte bir tarih olabilir.', 'warning'); $('seDate').focus(); return;
  }
  const qtyParsed = parseStrictNumber($('seQty').value, {min: 1, max: 100000, integer: true});
  const priceParsed = parseStrictNumber($('sePrice').value, {min: 0, max: 10000000});
  if (!qtyParsed.ok || !priceParsed.ok) { toast('Adet ve fiyat geçerli aralıkta olmalı. Düzenleme kaydedilmedi.', 'error'); return; }
  if (c.lines.some(l => !l.p || l.qty < 1)) { toast(SE.type === 'package' ? 'Her satır için bir ürün seç ve adedi en az 1 gir.' : 'Satış için listeden bir ürün seç.', 'warning'); return; }
  if (SE.type === 'package' && !(priceParsed.value > 0)) { toast('Paket satış fiyatını gir.', 'warning'); return; }

  const x = c.x, pq = qtyParsed.value, price = priceParsed.value, note = $('seNote').value.trim();
  const base = {...old}; delete base.id;
  let record, newLines;
  if (SE.type === 'package') {
    const merged = new Map();
    c.lines.forEach(l => {
      const prev = merged.get(l.p.id);
      if (prev) { prev.qty += l.qty; prev.lineCost += l.lineCost; }
      else merged.set(l.p.id, {p: l.p, qty: l.qty, unitCost: l.unitCost, lineCost: l.lineCost});
    });
    const mlines = [...merged.values()];
    const rawOld = Array.isArray(old.items) ? old.items : Object.values(old.items || {});
    const items = mlines.map(l => {
      const prevRaw = rawOld.find(o => o && sameProductId(o.productId, l.p.id));
      const listPrice = prevRaw && Number.isFinite(Number(prevRaw.unitListPrice)) ? Number(prevRaw.unitListPrice) : Math.max(0, Number(l.p.sale) || 0);
      return {productId: l.p.id, name: l.p.name || 'İsimsiz ürün', qty: l.qty, unitCost: l.unitCost, lineCost: l.lineCost, unitListPrice: listPrice};
    });
    const perPackageUnits = items.reduce((sum, i) => sum + i.qty, 0);
    const cost = items.reduce((sum, i) => sum + i.lineCost, 0);
    const typedName = $('seName').value.trim();
    const oldSnap = old.costSnapshot && typeof old.costSnapshot === 'object' ? old.costSnapshot : null;
    const oldSnapItems = oldSnap && oldSnap.items ? (Array.isArray(oldSnap.items) ? oldSnap.items : Object.values(oldSnap.items)) : [];
    const snapItems = mlines.map(l => {
      const keep = oldSnapItems.find(si => si && sameProductId(si.productId, l.p.id));
      if (keep) return {...keep, qty: l.qty};
      const b = calc(l.p, x);
      return {productId: l.p.id, name: l.p.name || 'İsimsiz ürün', qty: l.qty, hours: Number(l.p.hours) || 0,
        breakdown: {filament: b.filament, electric: b.electric, stand: b.stand, machine: b.machine, wear: b.wear, fire: b.fire, lighter: b.lighter, extra: b.extra, unit: b.unit}};
    });
    const share = round2(mlines.reduce((sum, l) => sum + maintenanceShareForProduct(l.p, l.qty * pq, x), 0));
    record = {
      ...base, type: 'package', date, customerName, packageName: typedName,
      productName: typedName || items.map(i => `${i.name} ×${i.qty}`).join(' + '),
      items, qty: pq, unitsTotal: perPackageUnits * pq, unitPrice: price, unitCost: cost,
      revenue: price * pq, totalCost: cost * pq, profit: (price - cost) * pq, note,
      costSnapshot: {...(oldSnap || {}), params: oldSnap && oldSnap.params ? oldSnap.params : clone(x), items: snapItems, capturedAt: (oldSnap && oldSnap.capturedAt) || new Date().toISOString()}
    };
    if (pending) { record.cariMaintenanceShare = share; record.maintenanceShare = 0; } else record.maintenanceShare = share;
    newLines = mlines.map(l => ({productId: l.p.id, name: l.p.name || 'İsimsiz ürün', qty: l.qty * pq}));
  } else {
    const p = c.lines[0].p, unitCost = c.lines[0].unitCost;
    const sameProduct = sameProductId(p.id, old.productId);
    const share = maintenanceShareForProduct(p, pq, x);
    record = {
      ...base, date, customerName, productId: p.id, productName: p.name || 'İsimsiz ürün',
      qty: pq, unitPrice: price, unitCost, revenue: pq * price, totalCost: pq * unitCost, profit: pq * (price - unitCost), note,
      costSnapshot: sameProduct && old.costSnapshot ? old.costSnapshot : snapshotForSale(p, x)
    };
    if (pending) { record.cariMaintenanceShare = share; record.maintenanceShare = 0; } else record.maintenanceShare = share;
    newLines = [{productId: p.id, name: p.name || 'İsimsiz ürün', qty: pq}];
  }
  record.editedAt = Date.now();
  record.editCount = (Number(old.editCount) || 0) + 1;
  const fundDelta = pending ? 0 : round2((Number(record.maintenanceShare) || 0) - (Number(old.maintenanceShare) || 0));

  const money2 = (a, b) => (pending ? 'parasal veriler cari bekliyor' : `${money(a)} → ${money(b)}`);
  const ok = await confirmDialog({
    title: 'Satış düzenlemesini kaydet',
    message: `“${record.productName}” satışı güncellenecek. Ciro: ${pending ? money(record.revenue) : money2(old.revenue, record.revenue)} · Net kâr: ${pending ? money(record.profit) : money2(old.profit, record.profit)}${pending ? ' (cari: gerçekleştirilene kadar toplamlara işlenmez)' : ''}. Mamul stok farkı otomatik düzeltilir. Onaylıyor musun?`,
    confirmText: 'Düzenlemeyi kaydet'
  });
  if (!ok) return;
  SE.busy = true; $('seSave').disabled = true; $('seCancel').disabled = true;
  commitSaleEdit(old.id, old, record, newLines, fundDelta)
    .then(() => {
      SE.busy = false; $('seSave').disabled = false; $('seCancel').disabled = false;
      closeSaleEdit();
      toast(`Satış güncellendi. Net kâr: ${pending ? 'cari bekliyor' : money(record.profit)}`, 'success', {title: 'Düzenleme kaydedildi'});
    })
    .catch(error => {
      SE.busy = false; $('seSave').disabled = false; $('seCancel').disabled = false;
      if (['sale-missing', 'sale-changed'].includes(error.message)) closeSaleEdit();
    });
}
function initSaleEditUi() {
  const form = $('saleEditForm');
  if (!form) return;
  form.addEventListener('submit', submitSaleEdit);
  form.addEventListener('input', event => {
    const el = event.target;
    if (el.matches('[data-se-field="qty"]')) {
      const row = el.closest('[data-se-row]');
      if (row && SE.items[Number(row.dataset.seRow)]) SE.items[Number(row.dataset.seRow)].qty = Math.max(0, Number(el.value) || 0);
    }
    if (el.matches('[data-se-field="qty"], #seQty, #sePrice')) updateSaleEditSummary();
  });
  form.addEventListener('change', event => {
    const el = event.target;
    if (el.matches('[data-se-field="productId"]')) {
      const row = el.closest('[data-se-row]');
      if (row && SE.items[Number(row.dataset.seRow)]) SE.items[Number(row.dataset.seRow)].productId = el.value;
    }
    if (el.matches('[data-se-field="productId"], #seProduct')) updateSaleEditSummary();
  });
  form.addEventListener('click', event => {
    if (event.target.closest('#seAddItem')) {
      SE.items.push({productId: '', qty: 1});
      renderSaleEditRows();
      const selects = $('seItemRows').querySelectorAll('select');
      if (selects.length) selects[selects.length - 1].focus();
      return;
    }
    const removeBtn = event.target.closest('[data-se-remove]');
    if (removeBtn) {
      SE.items.splice(Number(removeBtn.dataset.seRemove), 1);
      if (!SE.items.length) SE.items.push({productId: '', qty: 1});
      renderSaleEditRows();
    }
  });
  $('seCancel').addEventListener('click', closeSaleEdit);
  $('saleEditClose').addEventListener('click', closeSaleEdit);
  $('saleEditModal').addEventListener('mousedown', event => { if (event.target === $('saleEditModal')) closeSaleEdit(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('saleEditModal').hidden && $('confirmModal').hidden) closeSaleEdit();
  });
}


/* ---------- Başlangıç ---------- */
renderParamPanel(true);
syncInputs();
lastCommittedParams = clone(params());
renderProducts();
renderSales();
renderCostHistory();
renderInventory();
initUi();
initFirebase();
const initialPage = location.hash.slice(1);
// Telefonda (ekran ≤ 767px) adres çubuğunda özel bir sayfa yoksa açılış paneli "Yeni Satış Gir" olur; masaüstünde değişmez.
const isPhoneView = !!(window.matchMedia && window.matchMedia('(max-width: 767px)').matches);
const validPages = ['production','newsale','sales','inventory','analysis','maintenance','settings'];
showPage(validPages.includes(initialPage) ? initialPage : (isPhoneView ? 'newsale' : 'production'));
