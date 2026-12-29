/* ==========================================
   MAIN APPLICATION LOGIC & CONTROLLER (SPOR)
   TERINTEGRASI DATABASE SUPABASE (D1 - D5)
   ========================================== */

const SUPABASE_URL = 'https://wfcoelxfynjpdiphazmb.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_6HeL49jQ60P9bBmUq3wK-g_OIRvPFCm';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const PAYMENT_TIMEOUT_MS = 15 * 60 * 1000; // 15 menit

let currentLoggedInUser = null;
let currentCustomerNav = 'beranda';
let currentServiceType = 'Antar';
let currentCart = [];
let selectedPromo = null;
let authMode = 'login';
let reportPeriod = 'all'; // 'all' | 'today' | '7d' | '30d'
let editingMenuId = null;
let isCheckingOut = false;
let orderCountdownInterval = null;
let liveSyncInterval = null;

// State Cache dari Database Supabase
let cacheMenus = [];
let cachePromos = [];
let cacheOrders = [];

/* ==========================================
   HELPER KEAMANAN, WAKTU WIB & FORMAT
   ========================================== */
function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isSha256Hex(str) {
    return /^[a-f0-9]{64}$/i.test(String(str || '').trim());
}

async function hashPassword(plainText) {
    const msgBuffer = new TextEncoder().encode(String(plainText));
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function getJamWIB() {
    return new Date().toLocaleTimeString('en-GB', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
}

function getWaktuPesanWIB() {
    return new Date().toLocaleTimeString('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function getTodayDateWIB() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }); // YYYY-MM-DD
}

function formatWIB(isoOrTime) {
    if (!isoOrTime) return '-';
    const str = String(isoOrTime).trim();
    if (/^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(str)) {
        return str.split('.')[0] + ' WIB';
    }
    const tgl = new Date(str);
    if (Number.isNaN(tgl.getTime())) return str;

    return tgl.toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'medium'
    }) + ' WIB';
}

function parsePromoMeta(rawName, fallbackCode) {
    const str = String(rawName || fallbackCode || '');
    const match = str.match(/\[PMETA:(\{.*?\})\]/);
    let meta = {};
    if (match) {
        try { meta = JSON.parse(match[1]); } catch (_) { meta = {}; }
    }
    const cleanName = str.replace(/\s*\[PMETA:\{.*?\}\]/, '').trim() || fallbackCode;
    return {
        cleanName,
        mulai: meta.mulai || '',
        berakhir: meta.berakhir || '',
        maxDiskon: Math.max(0, parseInt(meta.maxDiskon, 10) || 0)
    };
}

function isPromoValidToday(promo) {
    if (!promo || promo.status === 'Nonaktif') return false;
    const today = getTodayDateWIB();
    if (promo.mulai && today < promo.mulai) return false;
    if (promo.berakhir && today > promo.berakhir) return false;
    return true;
}

function calculateDiscountAmount(promo, subtotal) {
    if (!promo || !isPromoValidToday(promo) || subtotal <= 0 || subtotal < (promo.minBelanja || 0)) {
        return 0;
    }
    const nilai = Number(promo.nilai) || 0;
    if (promo.tipe === 'Persen') {
        const pct = Math.max(0, Math.min(100, nilai));
        let disc = Math.round(subtotal * (pct / 100));
        if (promo.maxDiskon > 0) {
            disc = Math.min(disc, promo.maxDiskon);
        }
        return Math.min(subtotal, disc);
    }
    return Math.min(subtotal, Math.max(0, nilai));
}

function formatPromoLabel(p) {
    const nilai = Number(p.nilai) || 0;
    const maxText = (p.tipe === 'Persen' && p.maxDiskon > 0)
        ? ` (Maks. Rp${p.maxDiskon.toLocaleString('id-ID')})`
        : '';
    const reward = p.tipe === 'Persen'
        ? `Diskon ${nilai}%${maxText}`
        : `Potongan Rp${nilai.toLocaleString('id-ID')}`;
    const periodeText = p.berakhir ? ` • s.d. ${escapeHTML(p.berakhir)}` : '';
    return `${escapeHTML(p.kode)} • ${reward} (Min. Rp${(p.minBelanja || 0).toLocaleString('id-ID')})${periodeText}`;
}

function parseOrderItems(rawItems) {
    if (Array.isArray(rawItems)) {
        return rawItems.filter(i => i && (parseInt(i.qty, 10) || 0) > 0);
    }
    if (typeof rawItems === 'string') {
        try {
            const parsed = JSON.parse(rawItems);
            return Array.isArray(parsed)
                ? parsed.filter(i => i && (parseInt(i.qty, 10) || 0) > 0)
                : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

/* ==========================================
   SINKRONISASI DATA SUPABASE (D1 - D5)
   ========================================== */
async function seedInitialDataIfEmpty() {
    // 1. Cek & Seed D2 Menu + D5 Stok jika kosong
    const { data: existingMenus } = await supabaseClient.from('d2_menu').select('id_menu').limit(1);
    if ((!existingMenus || existingMenus.length === 0) && typeof INITIAL_MENUS !== 'undefined') {
        const menuRows = INITIAL_MENUS.map(m => {
            const safeStok = Math.max(0, parseInt(m.stok, 10) || 0);
            return {
                id_menu: m.id,
                nama_menu: m.nama,
                kategori: m.kategori || 'Makanan Utama',
                deskripsi: m.deskripsi || '',
                harga_menu: Math.max(0, parseInt(m.harga, 10) || 0),
                tersedia: m.tersedia !== false && safeStok > 0,
                favorit: Boolean(m.favorit),
                img: m.img || ''
            };
        });
        await supabaseClient.from('d2_menu').upsert(menuRows);

        const stokRows = INITIAL_MENUS.map(m => ({
            id_menu: m.id,
            jumlah_stok: Math.max(0, parseInt(m.stok, 10) || 0),
            waktu_update: getJamWIB()
        }));
        await supabaseClient.from('d5_stok').upsert(stokRows);
    }

    // 2. Cek & Seed D2 Promo jika kosong
    const { data: existingPromos } = await supabaseClient.from('d2_promo').select('kode_promo').limit(1);
    if ((!existingPromos || existingPromos.length === 0) && typeof INITIAL_PROMOS !== 'undefined') {
        const promoRows = INITIAL_PROMOS.map(p => ({
            kode_promo: p.kode,
            nama_promo: p.kode,
            jenis_diskon: p.tipe || 'Nominal',
            nilai_diskon: p.nilai,
            min_belanja: p.minBelanja || 0,
            aktif: p.status !== 'Nonaktif'
        }));
        await supabaseClient.from('d2_promo').upsert(promoRows);
    }
}

async function fetchAllSupabaseData() {
    const [menuRes, stokRes, promoRes, orderRes, payRes] = await Promise.all([
        supabaseClient.from('d2_menu').select('*').order('id_menu', { ascending: true }),
        supabaseClient.from('d5_stok').select('*'),
        supabaseClient.from('d2_promo').select('*'),
        supabaseClient.from('d3_pesanan').select('*'),
        supabaseClient.from('d4_pembayaran').select('*')
    ]);

    if (menuRes.error || stokRes.error || promoRes.error || orderRes.error || payRes.error) {
        console.error('Gagal mengambil data dari Supabase:', {
            menu: menuRes.error,
            stok: stokRes.error,
            promo: promoRes.error,
            order: orderRes.error,
            pay: payRes.error
        });
    }

    const stokMap = new Map((stokRes.data || []).map(s => [s.id_menu, Math.max(0, parseInt(s.jumlah_stok, 10) || 0)]));
    const payMap = new Map((payRes.data || []).map(p => [p.id_pesanan, p.waktu_bayar]));

    if (menuRes.data) {
        cacheMenus = menuRes.data.map(m => {
            const jumlahStok = stokMap.get(m.id_menu) ?? 0;
            return {
                id: m.id_menu,
                nama: m.nama_menu,
                kategori: m.kategori,
                deskripsi: m.deskripsi || '',
                harga: m.harga_menu,
                stok: jumlahStok,
                tersedia: Boolean(m.tersedia) && jumlahStok > 0,
                favorit: Boolean(m.favorit),
                img: m.img || 'https://via.placeholder.com/150'
            };
        });
    }

    if (promoRes.data) {
        cachePromos = promoRes.data
            .filter(p => p.aktif !== false)
            .map(p => {
                const pMeta = parsePromoMeta(p.nama_promo, p.kode_promo);
                return {
                    kode: p.kode_promo,
                    nama: pMeta.cleanName,
                    tipe: p.jenis_diskon || 'Nominal',
                    nilai: p.nilai_diskon,
                    minBelanja: p.min_belanja || 0,
                    mulai: p.tgl_mulai || p.berlaku_mulai || pMeta.mulai || '',
                    berakhir: p.tgl_berakhir || p.berlaku_sampai || pMeta.berakhir || '',
                    maxDiskon: Math.max(0, parseInt(p.maks_diskon || p.max_diskon, 10) || pMeta.maxDiskon || 0),
                    status: p.aktif ? 'Aktif' : 'Nonaktif'
                };
            });
    }

    if (orderRes.data) {
        cacheOrders = orderRes.data.map(o => {
            const rawNote = o.koki_note || '';
            const metaMatch = rawNote.match(/\[META:(\{.*?\})\]/);
            let meta = {};
            if (metaMatch) {
                try { meta = JSON.parse(metaMatch[1]); } catch (_) { meta = {}; }
            }
            const cleanNote = rawNote.replace(/\s*\[META:\{.*?\}\]/, '').trim();

            const createdMs = meta.createdAt
                ? Number(meta.createdAt)
                : (o.created_at ? new Date(o.created_at).getTime() : Date.now());

            return {
                id: o.id_pesanan,
                idPengguna: o.id_pengguna || meta.idPengguna || null,
                pelanggan: o.pelanggan,
                noHp: o.no_hp || o.telepon || meta.noHp || '-',
                alamatAntar: o.alamat_antar || o.alamat || meta.alamatAntar || '',
                layanan: o.layanan,
                items: parseOrderItems(o.items),
                subtotal: o.subtotal || 0,
                diskon: o.diskon || 0,
                pajak: o.pajak || 0,
                biayaAntar: o.biaya_antar || 0,
                totalBayar: o.total_bayar || 0,
                statusPesanan: o.status_pesanan || 'Menunggu Bayar',
                waktuPesan: o.waktu_pesan || getWaktuPesanWIB(),
                waktuBayar: payMap.get(o.id_pesanan) || null,
                createdAtMs: Number.isNaN(createdMs) ? Date.now() : createdMs,
                kokiNote: cleanNote
            };
        }).reverse();
    }

    await expireOverdueOrders();
}

async function restoreStockForItems(items) {
    for (const item of (items || [])) {
        const menu = cacheMenus.find(m => m.id === item.id);
        const qty = Math.max(0, parseInt(item.qty, 10) || 0);
        if (!menu || qty <= 0) continue;

        const stokKembali = menu.stok + qty;
        await supabaseClient
            .from('d5_stok')
            .update({ jumlah_stok: stokKembali, waktu_update: getJamWIB() })
            .eq('id_menu', menu.id);

        await supabaseClient
            .from('d2_menu')
            .update({ tersedia: stokKembali > 0 })
            .eq('id_menu', menu.id);

        menu.stok = stokKembali;
        menu.tersedia = stokKembali > 0;
    }
}

async function expireOverdueOrders() {
    const now = Date.now();
    const expiredOrders = cacheOrders.filter(
        o => o.statusPesanan === 'Menunggu Bayar' && (now - o.createdAtMs) >= PAYMENT_TIMEOUT_MS
    );

    if (expiredOrders.length === 0) return;

    for (const ord of expiredOrders) {
        const noteBatal = 'Dibatalkan otomatis karena batas waktu pembayaran 15 menit telah habis.';
        const metaTag = ord.idPengguna || ord.noHp !== '-' || ord.alamatAntar
            ? ` [META:${JSON.stringify({ idPengguna: ord.idPengguna, noHp: ord.noHp, alamatAntar: ord.alamatAntar, createdAt: ord.createdAtMs })}]`
            : '';

        await supabaseClient
            .from('d3_pesanan')
            .update({ status_pesanan: 'Dibatalkan', koki_note: noteBatal + metaTag })
            .eq('id_pesanan', ord.id);

        await supabaseClient
            .from('d4_pembayaran')
            .update({ status_bayar: 'Kadaluarsa' })
            .eq('id_pesanan', ord.id);

        await restoreStockForItems(ord.items);
        ord.statusPesanan = 'Dibatalkan';
        ord.kokiNote = noteBatal;
    }
}

function getCustomerOrders() {
    if (!currentLoggedInUser) return [];
    return cacheOrders.filter(o => {
        if (o.idPengguna) {
            return o.idPengguna === currentLoggedInUser.id;
        }
        return o.pelanggan === currentLoggedInUser.nama;
    });
}

async function initSystem() {
    const container = document.getElementById('app-content');
    if (container) {
        container.innerHTML = `<div class="min-h-screen flex items-center justify-center text-xs font-bold text-slate-500">Menghubungkan ke Website...</div>`;
    }

    await seedInitialDataIfEmpty();
    await fetchAllSupabaseData();

    const savedUser = sessionStorage.getItem('SPOR_LOGGED_USER');
    if (savedUser) {
        try {
            currentLoggedInUser = JSON.parse(savedUser);
        } catch (_) {
            sessionStorage.removeItem('SPOR_LOGGED_USER');
        }
    }

    const activeValidPromos = cachePromos.filter(isPromoValidToday);
    if (activeValidPromos.length > 0 && !selectedPromo) {
        selectedPromo = activeValidPromos[0];
    }

    renderView();
    startLiveSync();
}

function startOrderCountdown() {
    if (orderCountdownInterval) {
        clearInterval(orderCountdownInterval);
        orderCountdownInterval = null;
    }

    const hasPendingOrder =
        currentLoggedInUser &&
        currentLoggedInUser.role === 'Pelanggan' &&
        currentCustomerNav === 'pesanan' &&
        getCustomerOrders().some(o => o.statusPesanan === 'Menunggu Bayar');

    if (!hasPendingOrder) return;

    orderCountdownInterval = setInterval(async () => {
        if (
            !currentLoggedInUser ||
            currentLoggedInUser.role !== 'Pelanggan' ||
            currentCustomerNav !== 'pesanan'
        ) {
            clearInterval(orderCountdownInterval);
            orderCountdownInterval = null;
            return;
        }

        const now = Date.now();
        const adaYangHabis = getCustomerOrders().some(
            o => o.statusPesanan === 'Menunggu Bayar' && (now - o.createdAtMs) >= PAYMENT_TIMEOUT_MS
        );

        if (adaYangHabis) {
            await expireOverdueOrders();
            renderView();
            return;
        }

        renderView();
    }, 1000);
}

function startLiveSync() {
    if (liveSyncInterval) {
        clearInterval(liveSyncInterval);
        liveSyncInterval = null;
    }

    if (!currentLoggedInUser) return;

    liveSyncInterval = setInterval(async () => {
        if (!currentLoggedInUser) {
            clearInterval(liveSyncInterval);
            liveSyncInterval = null;
            return;
        }

        // Hindari menimpa tampilan saat Manajer sedang mengedit form menu
        if (currentLoggedInUser.role === 'Manajer' && editingMenuId) {
            return;
        }

        await fetchAllSupabaseData();
        renderView();
    }, 5000);
}

function renderView() {
    const container = document.getElementById('app-content');
    if (!container) return;

    if (!currentLoggedInUser) {
        container.innerHTML = renderAuthView();
        startOrderCountdown();
        return;
    }

    if (currentLoggedInUser.role === 'Pelanggan') {
        container.innerHTML = renderCustomerView();
    } else if (currentLoggedInUser.role === 'Dapur') {
        container.innerHTML = renderKitchenView();
    } else if (currentLoggedInUser.role === 'Manajer') {
        container.innerHTML = renderManagerView();
    }

    startOrderCountdown();
}

/* ==========================================
   AUTH MODULE (D1: d1_pengguna)
   ========================================== */
function renderAuthView() {
    return `
    <div class="min-h-screen bg-slate-900 flex items-center justify-center p-4">
        <div class="bg-white rounded-3xl p-8 max-w-md w-full shadow-2xl space-y-6">
            <div class="text-center space-y-2">
                <div class="w-14 h-14 bg-orange-600 text-white rounded-2xl mx-auto flex items-center justify-center text-2xl shadow-lg">
                    <i class="fa-solid fa-utensils"></i>
                </div>
                <h1 class="text-xl font-black text-slate-800">Dapur Rasa Nusantara</h1>
                <p class="text-xs text-slate-500">Sistem Pemesanan Online Restoran (SPOR)</p>
            </div>

            <div class="flex bg-slate-100 p-1 rounded-xl text-xs font-bold">
                <button onclick="setAuthMode('login')" class="flex-1 py-2 rounded-lg transition-all ${authMode === 'login' ? 'bg-white text-orange-700 shadow-sm' : 'text-slate-500'}">Masuk (Login)</button>
                <button onclick="setAuthMode('register')" class="flex-1 py-2 rounded-lg transition-all ${authMode === 'register' ? 'bg-white text-orange-700 shadow-sm' : 'text-slate-500'}">Daftar Akun Baru</button>
            </div>

            ${authMode === 'login' ? `
                <div class="space-y-4 text-xs">
                    <div class="space-y-1.5"><label class="font-bold text-slate-700">Email Akun:</label><input type="email" id="login-email" placeholder="email@domain.com" class="w-full bg-slate-50 border rounded-xl px-3 py-2.5"></div>
                    <div class="space-y-1.5"><label class="font-bold text-slate-700">Password:</label><input type="password" id="login-pass" placeholder="Minimal 8 karakter" class="w-full bg-slate-50 border rounded-xl px-3 py-2.5"></div>
                    <button onclick="handleLogin()" class="w-full bg-orange-600 hover:bg-orange-700 text-white font-bold py-3 rounded-xl shadow-md">Masuk ke Sistem</button>
                </div>
            ` : `
                <div class="space-y-4 text-xs">
                    <div class="space-y-1.5"><label class="font-bold text-slate-700">Nama Lengkap:</label><input type="text" id="reg-nama" placeholder="Siti Rahma" class="w-full bg-slate-50 border rounded-xl px-3 py-2.5"></div>
                    <div class="space-y-1.5"><label class="font-bold text-slate-700">Email:</label><input type="email" id="reg-email" placeholder="siti@gmail.com" class="w-full bg-slate-50 border rounded-xl px-3 py-2.5"></div>
                    <div class="space-y-1.5"><label class="font-bold text-slate-700">Password (min. 8 karakter):</label><input type="password" id="reg-pass" placeholder="Minimal 8 karakter" class="w-full bg-slate-50 border rounded-xl px-3 py-2.5"></div>
                    <button onclick="handleRegister()" class="w-full bg-orange-600 hover:bg-orange-700 text-white font-bold py-3 rounded-xl shadow-md">Daftar Sebagai Pelanggan</button>
                </div>
            `}
        </div>
    </div>
    `;
}

function setAuthMode(mode) { authMode = mode; renderView(); }

async function handleLogin() {
    const email = document.getElementById('login-email').value.trim();
    const pass = document.getElementById('login-pass').value.trim();

    if (!email || !pass) {
        alert("Masukkan email dan password!");
        return;
    }

    // Tolak input yang menyerupai nilai hash mentah (64 karakter hex)
    if (isSha256Hex(pass)) {
        alert("Masukkan password asli Anda, bukan nilai hash!");
        return;
    }

    const hashedPass = await hashPassword(pass);

    const { data, error } = await supabaseClient
        .from('d1_pengguna')
        .select('*')
        .eq('email', email)
        .maybeSingle();

    if (error) {
        console.error('Error login D1:', error);
        alert("Terjadi kesalahan koneksi ke Supabase! Pastikan Publishable Key sudah benar.");
        return;
    }

    if (!data) {
        alert("Email atau password salah!");
        return;
    }

    const dbHash = String(data.password_hash || '').trim();
    const isHashedInDb = isSha256Hex(dbHash);
    let isValidPass = false;

    if (isHashedInDb) {
        isValidPass = (dbHash.toLowerCase() === hashedPass.toLowerCase());
    } else {
        // Akun lama yang belum di-hash di DB: cocokkan password asli lalu migrasikan ke SHA-256
        isValidPass = (dbHash === pass);
        if (isValidPass) {
            await supabaseClient
                .from('d1_pengguna')
                .update({ password_hash: hashedPass })
                .eq('id_pengguna', data.id_pengguna);
        }
    }

    if (!isValidPass) {
        alert("Email atau password salah!");
        return;
    }

    if (data.status_akun && String(data.status_akun).toLowerCase() !== 'aktif') {
        alert("Akun Anda berstatus Nonaktif. Silakan hubungi pengelola restoran.");
        return;
    }

    currentLoggedInUser = {
        id: data.id_pengguna,
        email: data.email,
        nama: data.nama,
        role: data.peran
    };
    sessionStorage.setItem('SPOR_LOGGED_USER', JSON.stringify(currentLoggedInUser));

    await fetchAllSupabaseData();
    const activeValidPromos = cachePromos.filter(isPromoValidToday);
    if (activeValidPromos.length > 0 && !selectedPromo) {
        selectedPromo = activeValidPromos[0];
    }
    renderView();
    startLiveSync();
}

async function handleRegister() {
    const nama = document.getElementById('reg-nama').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const pass = document.getElementById('reg-pass').value.trim();

    if (!nama || !email || !pass) {
        alert("Semua kolom harus diisi!");
        return;
    }

    if (pass.length < 8) {
        alert("Password minimal harus 8 karakter!");
        return;
    }

    if (isSha256Hex(pass)) {
        alert("Gunakan password biasa, bukan string hash!");
        return;
    }

    const { data: existing } = await supabaseClient
        .from('d1_pengguna')
        .select('email')
        .eq('email', email)
        .maybeSingle();

    if (existing) {
        alert("Email sudah terdaftar!");
        return;
    }

    const hashedPass = await hashPassword(pass);
    const newId = 'USR-' + Math.floor(1000 + Math.random() * 9000);

    const { error } = await supabaseClient.from('d1_pengguna').insert({
        id_pengguna: newId,
        nama: nama,
        email: email,
        password_hash: hashedPass,
        peran: 'Pelanggan',
        status_akun: 'Aktif'
    });

    if (error) {
        console.error('Error register:', error);
        alert("Gagal mendaftarkan akun!");
        return;
    }

    alert("Registrasi berhasil tersimpan! Silakan login.");
    authMode = 'login';
    renderView();
}

function handleLogout() {
    if (liveSyncInterval) {
        clearInterval(liveSyncInterval);
        liveSyncInterval = null;
    }
    currentLoggedInUser = null;
    currentCart = [];
    sessionStorage.removeItem('SPOR_LOGGED_USER');
    renderView();
}

/* ==========================================
   1. CUSTOMER VIEW MODULE
   ========================================== */
function renderCustomerView() {
    const menus = cacheMenus;
    const validPromos = cachePromos.filter(isPromoValidToday);
    const myOrders = getCustomerOrders();

    if (currentCustomerNav === 'pesanan') {
        return renderCustomerOrderHistory(myOrders);
    }

    if (selectedPromo && !isPromoValidToday(selectedPromo)) {
        selectedPromo = null;
    }

    const subtotal = currentCart.reduce((sum, item) => sum + (item.harga * item.qty), 0);
    const diskon = calculateDiscountAmount(selectedPromo, subtotal);

    const taxable = Math.max(0, subtotal - diskon);
    const pajak = Math.round(taxable * 0.10);
    const biayaAntar = currentServiceType === 'Antar' ? 10000 : 0;
    const totalBayar = taxable + pajak + biayaAntar;
    const totalItemCount = currentCart.reduce((sum, item) => sum + item.qty, 0);

    const hpKey = `SPOR_CUSTOMER_HP_${currentLoggedInUser.id}`;
    const alamatKey = `SPOR_CUSTOMER_ALAMAT_${currentLoggedInUser.id}`;
    const savedHp = sessionStorage.getItem(hpKey) || '';
    const savedAlamat = sessionStorage.getItem(alamatKey) || '';

    return `
    <nav class="bg-slate-900 text-white px-3 sm:px-4 py-2.5 text-xs flex flex-wrap justify-between items-center gap-2 border-b border-slate-800 sticky top-0 z-50">
        <div class="flex flex-wrap items-center gap-2 sm:gap-4 min-w-0 flex-1">
            <div class="flex items-center gap-2 min-w-0">
                <i class="fa-solid fa-utensils text-orange-500 text-sm shrink-0"></i>
                <span class="font-bold truncate max-w-[180px] sm:max-w-none">Halo, ${escapeHTML(currentLoggedInUser.nama)} (Pelanggan)</span>
            </div>
            <button onclick="setCustomerNav('pesanan')" class="bg-orange-600 hover:bg-orange-700 text-white px-2.5 sm:px-3 py-1 rounded-lg font-bold transition-all whitespace-nowrap shrink-0">
                <i class="fa-solid fa-clock-rotate-left mr-1"></i> Riwayat & Status Pesanan (${myOrders.length})
            </button>
        </div>
        <button onclick="handleLogout()" class="bg-red-600 hover:bg-red-700 text-white px-2.5 sm:px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap shrink-0">
            <i class="fa-solid fa-right-from-bracket mr-1"></i> Keluar
        </button>
    </nav>

    <div class="ecommerce-container pb-20 mt-4">
        <div class="space-y-6">
            <div class="bg-white border border-slate-200 rounded-2xl p-4 flex flex-col sm:flex-row justify-between items-center gap-4 shadow-sm">
                <div class="flex items-center gap-4">
                    <div class="w-12 h-12 bg-orange-600 rounded-2xl flex items-center justify-center text-white text-lg shadow-sm">
                        <i class="fa-solid fa-store"></i>
                    </div>
                    <div>
                        <h1 class="font-extrabold text-base text-slate-800">Dapur Rasa Nusantara (Cabang Pusat)</h1>
                        <p class="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                            <i class="fa-solid fa-star text-amber-400"></i> 4.9 • <span class="text-emerald-600 font-bold">Buka</span>
                        </p>
                    </div>
                </div>
                <div class="bg-slate-100 p-1 rounded-xl flex text-xs font-semibold w-full sm:w-auto">
                    <button onclick="setService('Ambil')" class="flex-1 sm:flex-none px-4 py-2 rounded-lg transition-all ${currentServiceType === 'Ambil' ? 'bg-white text-orange-700 shadow-sm font-bold' : 'text-slate-600'}">Ambil di Tempat</button>
                    <button onclick="setService('Antar')" class="flex-1 sm:flex-none px-4 py-2 rounded-lg transition-all ${currentServiceType === 'Antar' ? 'bg-white text-orange-700 shadow-sm font-bold' : 'text-slate-600'}">Antar (Delivery)</button>
                </div>
            </div>

            <div class="space-y-4">
                <div class="flex justify-between items-center">
                    <h3 class="font-bold text-base text-slate-800">Pilihan Menu Restoran</h3>
                    <span class="text-xs text-slate-500">${menus.length} Menu Tersedia</span>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    ${menus.map(menu => {
                        const cartItem = currentCart.find(i => i.id === menu.id);
                        const qty = cartItem ? cartItem.qty : 0;
                        const isHabis = !menu.tersedia || menu.stok <= 0;

                        return `
                        <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm flex flex-col justify-between ${isHabis ? 'opacity-60 bg-slate-50' : ''}">
                            <div class="relative h-40 mb-3">
                                <img src="${escapeHTML(menu.img)}" class="w-full h-full object-cover rounded-xl" alt="${escapeHTML(menu.nama)}" onerror="this.src='https://via.placeholder.com/150'">
                                ${menu.favorit ? '<span class="absolute top-2 left-2 bg-amber-500 text-white text-[10px] px-2 py-0.5 rounded-md font-bold shadow"><i class="fa-solid fa-star mr-1"></i> Favorit</span>' : ''}
                                <span class="absolute bottom-2 right-2 bg-slate-900/70 text-white text-[10px] px-2 py-0.5 rounded-md font-mono">Stok: ${menu.stok}</span>
                                ${isHabis ? '<div class="absolute inset-0 bg-slate-900/60 rounded-xl flex items-center justify-center text-white font-bold text-sm">STOK HABIS</div>' : ''}
                            </div>
                            <div>
                                <div class="text-[10px] text-orange-600 font-bold uppercase tracking-wider">${escapeHTML(menu.kategori)}</div>
                                <h4 class="font-bold text-sm text-slate-800 leading-snug">${escapeHTML(menu.nama)}</h4>
                                <p class="text-xs text-slate-400 line-clamp-2 mt-1">${escapeHTML(menu.deskripsi)}</p>
                            </div>
                            <div class="flex justify-between items-center mt-4 pt-3 border-t border-slate-100">
                                <span class="font-extrabold text-base text-orange-700">Rp${(menu.harga || 0).toLocaleString('id-ID')}</span>
                                ${!isHabis ? (
                                    qty > 0 ? `
                                        <div class="flex items-center bg-orange-100 rounded-xl p-1 border border-orange-200">
                                            <button onclick="updateCartQty('${escapeHTML(menu.id)}', -1)" class="w-7 h-7 bg-white text-orange-700 rounded-lg font-bold text-xs flex items-center justify-center">-</button>
                                            <span class="w-8 text-center text-xs font-bold text-orange-800">${qty}</span>
                                            <button onclick="updateCartQty('${escapeHTML(menu.id)}', 1)" class="w-7 h-7 bg-orange-700 text-white rounded-lg font-bold text-xs flex items-center justify-center">+</button>
                                        </div>
                                    ` : `
                                        <button onclick="updateCartQty('${escapeHTML(menu.id)}', 1)" class="bg-orange-100 text-orange-700 hover:bg-orange-600 hover:text-white text-xs font-bold px-4 py-2 rounded-xl border border-orange-200 transition-all">+ Tambah</button>
                                    `
                                ) : `<span class="text-xs text-slate-400 bg-slate-200 px-3 py-1.5 rounded-xl font-medium">Habis</span>`}
                            </div>
                        </div>
                        `;
                    }).join('')}
                </div>
            </div>
        </div>

        <div class="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm space-y-4 sticky top-16">
            <h3 class="font-bold text-sm text-slate-800 pb-3 border-b border-slate-100 flex justify-between items-center">
                <span>Ringkasan Keranjang</span>
                <span class="bg-orange-100 text-orange-700 text-xs px-2.5 py-0.5 rounded-full font-bold">${totalItemCount} Item</span>
            </h3>

            <div class="space-y-2 pt-1 text-xs">
                <div>
                    <label class="font-bold text-slate-700 block mb-1">Nomor HP Aktif:</label>
                    <input type="tel" id="checkout-hp" value="${escapeHTML(savedHp)}" placeholder="Contoh: 081234567890" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs">
                </div>
                ${currentServiceType === 'Antar' ? `
                <div>
                    <label class="font-bold text-slate-700 block mb-1">Alamat Antar (Delivery):</label>
                    <textarea id="checkout-alamat" rows="2" placeholder="Jl. Melati No. 10, RT/RW, Kelurahan..." class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs">${escapeHTML(savedAlamat)}</textarea>
                </div>
                ` : ''}
            </div>

            <div class="space-y-1.5 pt-1">
                <label class="text-xs font-bold text-slate-700">Kode Promo:</label>
                <select id="select-promo" onchange="applySelectedPromo()" class="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-medium">
                    <option value="">-- Pilih Promo Tersedia --</option>
                    ${validPromos.map(p => `
                        <option value="${escapeHTML(p.kode)}" ${selectedPromo && selectedPromo.kode === p.kode ? 'selected' : ''}>
                            ${formatPromoLabel(p)}
                        </option>
                    `).join('')}
                </select>
            </div>

            <div class="space-y-3 max-h-44 overflow-y-auto pr-1 border-t border-slate-100 pt-3">
                ${currentCart.length === 0 ? `
                    <div class="text-center py-4 text-slate-400 text-xs"><p>Keranjang belanja kosong.</p></div>
                ` : currentCart.map(item => `
                    <div class="flex justify-between items-center text-xs gap-2">
                        <div class="min-w-0">
                            <div class="font-semibold text-slate-800 truncate">${escapeHTML(item.nama)}</div>
                            <div class="text-[11px] text-slate-400">${item.qty}x @ Rp${(item.harga || 0).toLocaleString('id-ID')}</div>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                            <button onclick="updateCartQty('${escapeHTML(item.id)}', -1)" class="w-6 h-6 bg-slate-100 hover:bg-slate-200 rounded font-bold">-</button>
                            <span class="font-bold text-slate-700">Rp${((item.harga || 0) * item.qty).toLocaleString('id-ID')}</span>
                            <button onclick="updateCartQty('${escapeHTML(item.id)}', 1)" class="w-6 h-6 bg-orange-100 hover:bg-orange-200 text-orange-700 rounded font-bold">+</button>
                        </div>
                    </div>
                `).join('')}
            </div>

            <div class="border-t border-slate-100 pt-3 space-y-2 text-xs text-slate-600">
                <div class="flex justify-between"><span>Subtotal</span><span class="font-semibold text-slate-800">Rp${subtotal.toLocaleString('id-ID')}</span></div>
                <div class="flex justify-between text-emerald-600 font-medium">
                    <span>Diskon (${selectedPromo ? escapeHTML(selectedPromo.kode) : 'Tidak Ada'})</span>
                    <span>-Rp${diskon.toLocaleString('id-ID')}</span>
                </div>
                <div class="flex justify-between"><span>Pajak (10%)</span><span class="font-semibold text-slate-800">Rp${pajak.toLocaleString('id-ID')}</span></div>
                <div class="flex justify-between"><span>Biaya Antar</span><span class="font-semibold text-slate-800">Rp${biayaAntar.toLocaleString('id-ID')}</span></div>
            </div>

            <div class="border-t border-slate-200 pt-3 flex justify-between items-center">
                <div>
                    <div class="text-[11px] text-slate-400">Total Pembayaran</div>
                    <div class="text-xl font-black text-orange-700">Rp${totalBayar.toLocaleString('id-ID')}</div>
                </div>
                <button onclick="checkoutOrder()" ${isCheckingOut ? 'disabled' : ''} class="bg-orange-700 hover:bg-orange-800 disabled:opacity-50 text-white font-bold px-5 py-3 rounded-xl text-xs shadow-md transition-all flex items-center gap-2">
                    <span>${isCheckingOut ? 'Memproses...' : 'Checkout'}</span> <i class="fa-solid fa-arrow-right"></i>
                </button>
            </div>
        </div>
    </div>
    `;
}

function applySelectedPromo() {
    const kode = document.getElementById('select-promo').value;
    selectedPromo = cachePromos.find(p => p.kode === kode && isPromoValidToday(p)) || null;
    renderView();
}

function renderCustomerOrderHistory(myOrders) {
    const now = Date.now();

    return `
    <nav class="bg-slate-900 text-white px-4 py-2.5 text-xs flex justify-between items-center border-b border-slate-800 sticky top-0 z-50">
        <div class="flex items-center gap-2 font-bold">
            <i class="fa-solid fa-clock-rotate-left text-orange-500"></i> Riwayat & Status Pesanan Saya
        </div>
        <button onclick="setCustomerNav('beranda')" class="bg-slate-800 hover:bg-slate-700 text-white px-3 py-1.5 rounded-lg font-bold">
            <i class="fa-solid fa-arrow-left mr-1"></i> Kembali ke Katalog
        </button>
    </nav>

    <div class="max-w-3xl mx-auto p-4 space-y-6 my-4">
        ${myOrders.length === 0 ? `
            <div class="bg-white rounded-2xl p-10 text-center border border-slate-200 shadow-sm space-y-3">
                <i class="fa-solid fa-receipt text-4xl text-slate-300"></i>
                <p class="text-xs text-slate-500">Belum ada riwayat pesanan.</p>
                <button onclick="setCustomerNav('beranda')" class="bg-orange-600 text-white px-4 py-2 rounded-xl text-xs font-bold">Mulai Belanja</button>
            </div>
        ` : myOrders.map(order => {
            const isMenunggu = order.statusPesanan === 'Menunggu Bayar';
            const isBatal = order.statusPesanan === 'Dibatalkan';
            const sisaMs = Math.max(0, PAYMENT_TIMEOUT_MS - (now - order.createdAtMs));
            const sisaMenit = Math.floor(sisaMs / 60000);
            const sisaDetik = Math.floor((sisaMs % 60000) / 1000);

            const statusColor = isMenunggu ? 'bg-amber-100 text-amber-800' :
                                isBatal ? 'bg-rose-100 text-rose-800' :
                                order.statusPesanan === 'Diterima' ? 'bg-blue-100 text-blue-800' :
                                order.statusPesanan === 'Diproses' ? 'bg-sky-100 text-sky-800' :
                                order.statusPesanan === 'Siap' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-800';

            const statusLabel = isMenunggu ? 'Menunggu Pembayaran ⏳' :
                                isBatal ? 'Dibatalkan ❌' :
                                order.statusPesanan === 'Diterima' ? 'Dibayar / Diterima Dapur 👨‍🍳' :
                                order.statusPesanan === 'Diproses' ? 'Sedang Dimasak 🔥' :
                                order.statusPesanan === 'Siap' ? 'Siap Saji / Diantar 🚀' : 'Selesai ✅';

            return `
            <div class="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm space-y-4">
                <div class="flex flex-wrap justify-between items-start gap-2 pb-3 border-b border-slate-100">
                    <div>
                        <span class="font-black text-sm text-slate-800 font-mono">${escapeHTML(order.id)}</span>
                        <div class="text-[11px] text-slate-400">Layanan: ${escapeHTML(order.layanan)} • Waktu: ${escapeHTML(order.waktuPesan)} WIB</div>
                        <div class="text-[11px] text-slate-500 mt-0.5">HP: ${escapeHTML(order.noHp)}${order.alamatAntar ? ` • Alamat: ${escapeHTML(order.alamatAntar)}` : ''}</div>
                    </div>
                    <div class="flex flex-col items-end gap-1.5">
                        <span class="px-3 py-1 rounded-full text-xs font-bold ${statusColor}">
                            Status: ${statusLabel}
                        </span>
                        ${isMenunggu ? `
                            <span class="text-[11px] font-bold text-amber-700">Sisa bayar: ${sisaMenit}m ${String(sisaDetik).padStart(2, '0')}d (Batas 15 menit)</span>
                            <button onclick="cancelOrder('${escapeHTML(order.id)}')" class="bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 px-2.5 py-1 rounded-lg text-[11px] font-bold">
                                Batalkan Pesanan
                            </button>
                        ` : ''}
                    </div>
                </div>

                <div class="space-y-2 text-xs">
                    <div class="font-bold text-slate-700">Daftar Menu Pesanan:</div>
                    ${order.items.length === 0 ? `
                        <div class="text-slate-400 italic">Tidak ada item menu tercatat.</div>
                    ` : order.items.map(i => `
                        <div class="flex justify-between text-slate-600">
                            <span>• ${i.qty}x ${escapeHTML(i.nama)}</span>
                            <span class="font-semibold">Rp${((i.harga || 0) * i.qty).toLocaleString('id-ID')}</span>
                        </div>
                    `).join('')}
                </div>

                ${!isBatal ? `
                <div class="bg-slate-50 p-4 rounded-xl border border-slate-200 flex flex-col sm:flex-row items-center gap-4">
                    <div class="bg-white p-2 rounded-lg border shadow-sm text-center relative group ${isMenunggu ? 'cursor-pointer' : ''}" ${isMenunggu ? `onclick="simulatePayment('${escapeHTML(order.id)}')"` : ''} title="Klik untuk simulasi Scan & Bayar QRIS">
                        <img src="https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=SPOR-PAYMENT-${encodeURIComponent(order.id)}" class="w-24 h-24 mx-auto mb-1 transition-all group-hover:opacity-75" alt="QRIS">
                        <span class="text-[9px] font-mono text-slate-400 block">NMID: ID10202688429</span>
                        ${isMenunggu ? `
                            <div class="absolute inset-0 bg-slate-900/60 opacity-0 group-hover:opacity-100 transition-all rounded-lg flex items-center justify-center text-white text-[10px] font-bold text-center p-1">
                                Klik untuk Scan & Bayar 📱
                            </div>
                        ` : ''}
                    </div>
                    <div class="space-y-1.5 flex-1 text-xs text-center sm:text-left">
                        <div class="font-bold text-slate-800 flex items-center gap-1.5 justify-center sm:justify-start">
                            <i class="fa-solid fa-qrcode text-orange-600"></i> Pembayaran QRIS Instant
                            ${!isMenunggu ? '<span class="bg-emerald-100 text-emerald-700 text-[10px] px-2 py-0.5 rounded-full font-bold">LUNAS ✅</span>' : ''}
                        </div>
                        <p class="text-slate-500">
                            ${!isMenunggu ? 'Pembayaran berhasil dikonfirmasi oleh Payment Gateway.' : 'Klik pada gambar QR Code di samping untuk mensimulasikan pemindaian (scan) dan pembayaran sukses dalam batas 15 menit.'}
                        </p>
                        <div class="text-sm font-black text-orange-700 pt-1">Total Tagihan: Rp${(order.totalBayar || 0).toLocaleString('id-ID')}</div>
                        ${order.waktuBayar && !isMenunggu ? `
                            <div class="text-[11px] text-emerald-700 font-semibold">
                                Waktu Bayar: ${escapeHTML(formatWIB(order.waktuBayar))}
                            </div>
                        ` : ''}
                    </div>
                </div>
                ` : ''}

                <div class="pt-2 border-t border-slate-100 text-[11px] text-orange-800 bg-orange-50 p-2.5 rounded-xl">
                    <i class="fa-solid fa-circle-info mr-1"></i> ${escapeHTML(order.kokiNote)}
                </div>
            </div>
            `;
        }).join('')}
    </div>
    `;
}

async function cancelOrder(orderId) {
    const order = getCustomerOrders().find(o => o.id === orderId);
    if (!order) return;

    if (order.statusPesanan !== 'Menunggu Bayar') {
        alert("Pesanan yang sudah dibayar atau diproses tidak dapat dibatalkan.");
        return;
    }

    if (!confirm(`Batalkan pesanan ${orderId}?`)) return;

    const noteBatal = 'Pesanan dibatalkan oleh pelanggan sebelum pembayaran.';
    const metaTag = ` [META:${JSON.stringify({ idPengguna: order.idPengguna || currentLoggedInUser.id, noHp: order.noHp, alamatAntar: order.alamatAntar, createdAt: order.createdAtMs })}]`;

    const { error } = await supabaseClient
        .from('d3_pesanan')
        .update({ status_pesanan: 'Dibatalkan', koki_note: noteBatal + metaTag })
        .eq('id_pesanan', orderId);

    if (error) {
        console.error('Error batalkan pesanan:', error);
        alert("Gagal membatalkan pesanan!");
        return;
    }

    await supabaseClient
        .from('d4_pembayaran')
        .update({ status_bayar: 'Dibatalkan' })
        .eq('id_pesanan', orderId);

    await restoreStockForItems(order.items);
    await fetchAllSupabaseData();
    renderView();
}

// FUNGSI SIMULASI KLIK / SCAN QRIS PEMBAYARAN BERHASIL (UPDATE D3 & D4)
async function simulatePayment(orderId) {
    await expireOverdueOrders();
    const order = getCustomerOrders().find(o => o.id === orderId);
    if (!order) return;

    if (order.statusPesanan === 'Dibatalkan') {
        alert("Pesanan ini sudah dibatalkan / melewati batas waktu 15 menit.");
        renderView();
        return;
    }

    if (order.statusPesanan !== 'Menunggu Bayar') {
        alert("Pesanan ini sudah dibayar sebelumnya!");
        return;
    }

    if ((Date.now() - order.createdAtMs) >= PAYMENT_TIMEOUT_MS) {
        await expireOverdueOrders();
        alert("Batas waktu pembayaran 15 menit telah habis. Pesanan otomatis dibatalkan.");
        renderView();
        return;
    }

    const newNote = 'Pembayaran QRIS Berhasil! Pesanan diteruskan ke Dapur.';
    const metaTag = ` [META:${JSON.stringify({ idPengguna: order.idPengguna || currentLoggedInUser.id, noHp: order.noHp, alamatAntar: order.alamatAntar, createdAt: order.createdAtMs })}]`;

    const { error: errOrd } = await supabaseClient
        .from('d3_pesanan')
        .update({ status_pesanan: 'Diterima', koki_note: newNote + metaTag })
        .eq('id_pesanan', orderId);

    const { error: errPay } = await supabaseClient
        .from('d4_pembayaran')
        .update({ status_bayar: 'Berhasil', waktu_bayar: getJamWIB() })
        .eq('id_pesanan', orderId);

    if (errOrd || errPay) {
        console.error('Error update pembayaran :', errOrd || errPay);
        alert("Gagal memperbarui pembayaran!");
        return;
    }

    alert(`🎉 Pembayaran untuk pesanan #${orderId} BERHASIL!`);
    await fetchAllSupabaseData();
    renderView();
}

/* ==========================================
   2. KITCHEN DISPLAY SYSTEM MODULE (KDS)
   ========================================== */
function renderKitchenView() {
    const paidOrders = cacheOrders.filter(
        o => o.statusPesanan !== 'Menunggu Bayar' && o.statusPesanan !== 'Dibatalkan'
    );
    const diterimOrders = paidOrders.filter(o => o.statusPesanan === 'Diterima');
    const diprosesOrders = paidOrders.filter(o => o.statusPesanan === 'Diproses');
    const siapOrders = paidOrders.filter(o => o.statusPesanan === 'Siap');

    return `
    <nav class="bg-slate-900 text-white px-4 py-2.5 text-xs flex justify-between items-center border-b border-slate-800">
        <div class="flex items-center gap-2 font-bold"><i class="fa-solid fa-fire-burner text-orange-500"></i> KDS Dapur - ${escapeHTML(currentLoggedInUser.nama)}</div>
        <div class="flex items-center gap-2">
            <button onclick="refreshDataManual()" class="bg-slate-800 hover:bg-slate-700 text-white px-3 py-1.5 rounded-lg font-bold"><i class="fa-solid fa-rotate mr-1"></i> Segarkan</button>
            <button onclick="handleLogout()" class="bg-red-600 text-white px-3 py-1.5 rounded-lg font-bold">Keluar</button>
        </div>
    </nav>
    <div class="bg-slate-950 text-slate-100 min-h-screen p-4 font-sans">
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div class="bg-slate-900/60 p-3 rounded-2xl border border-slate-800">
                <div class="flex justify-between items-center mb-3 pb-2 border-b border-slate-800"><span class="font-bold text-xs text-amber-400">Diterima (Lunas)</span><span class="bg-amber-400/10 text-amber-400 text-[10px] px-2 py-0.5 rounded-full">${diterimOrders.length}</span></div>
                <div class="space-y-3">
                    ${diterimOrders.map(o => `
                        <div class="bg-slate-900 p-3.5 rounded-xl border border-slate-800 space-y-2">
                            <div class="flex justify-between"><div class="font-black text-white font-mono">#${escapeHTML(o.id)}</div><div class="text-[11px] text-orange-400">${escapeHTML(o.pelanggan)} (${escapeHTML(o.layanan)})</div></div>
                            <div class="text-[11px] text-slate-400">HP: ${escapeHTML(o.noHp)}${o.alamatAntar ? ` • ${escapeHTML(o.alamatAntar)}` : ''}</div>
                            <div class="text-xs text-slate-300">${o.items.map(i => `<div>• ${i.qty}x ${escapeHTML(i.nama)}</div>`).join('')}</div>
                            <button onclick="updateOrderStatus('${escapeHTML(o.id)}', 'Diproses')" class="w-full bg-orange-600 text-white font-bold py-1.5 rounded text-xs">Mulai Masak 👨‍🍳</button>
                        </div>
                    `).join('')}
                </div>
            </div>
            <div class="bg-slate-900/60 p-3 rounded-2xl border border-slate-800">
                <div class="flex justify-between items-center mb-3 pb-2 border-b border-slate-800"><span class="font-bold text-xs text-sky-400">Diproses (Dimasak)</span><span class="bg-sky-400/10 text-sky-400 text-[10px] px-2 py-0.5 rounded-full">${diprosesOrders.length}</span></div>
                <div class="space-y-3">
                    ${diprosesOrders.map(o => `
                        <div class="bg-slate-900 p-3.5 rounded-xl border border-slate-800 space-y-2">
                            <div class="flex justify-between"><div class="font-black text-white font-mono">#${escapeHTML(o.id)}</div><div class="text-[11px] text-orange-400">${escapeHTML(o.pelanggan)} (${escapeHTML(o.layanan)})</div></div>
                            <div class="text-[11px] text-slate-400">HP: ${escapeHTML(o.noHp)}${o.alamatAntar ? ` • ${escapeHTML(o.alamatAntar)}` : ''}</div>
                            <div class="text-xs text-slate-300">${o.items.map(i => `<div>• ${i.qty}x ${escapeHTML(i.nama)}</div>`).join('')}</div>
                            <button onclick="updateOrderStatus('${escapeHTML(o.id)}', 'Siap')" class="w-full bg-emerald-600 text-white font-bold py-1.5 rounded text-xs">Tandai Siap Saji 🚀</button>
                        </div>
                    `).join('')}
                </div>
            </div>
            <div class="bg-slate-900/60 p-3 rounded-2xl border border-slate-800">
                <div class="flex justify-between items-center mb-3 pb-2 border-b border-slate-800"><span class="font-bold text-xs text-emerald-400">Siap Saji</span><span class="bg-emerald-400/10 text-emerald-400 text-[10px] px-2 py-0.5 rounded-full">${siapOrders.length}</span></div>
                <div class="space-y-3">
                    ${siapOrders.map(o => `
                        <div class="bg-slate-900 p-3.5 rounded-xl border border-slate-800 space-y-2">
                            <div class="flex justify-between"><div class="font-black text-white font-mono">#${escapeHTML(o.id)}</div><div class="text-[11px] text-orange-400">${escapeHTML(o.pelanggan)} (${escapeHTML(o.layanan)})</div></div>
                            <div class="text-[11px] text-slate-400">HP: ${escapeHTML(o.noHp)}${o.alamatAntar ? ` • ${escapeHTML(o.alamatAntar)}` : ''}</div>
                            <div class="text-xs text-slate-300">${o.items.map(i => `<div>• ${i.qty}x ${escapeHTML(i.nama)}</div>`).join('')}</div>
                            <button onclick="updateOrderStatus('${escapeHTML(o.id)}', 'Selesai')" class="w-full bg-slate-800 text-slate-200 font-bold py-1.5 rounded text-xs border border-slate-700">Selesaikan Pesanan ✅</button>
                        </div>
                    `).join('')}
                </div>
            </div>
        </div>
    </div>
    `;
}

/* ==========================================
   3. MANAGER ADMIN DASHBOARD MODULE
   ========================================== */
function getFilteredPaidOrders() {
    const paid = cacheOrders.filter(
        o => o.statusPesanan !== 'Menunggu Bayar' && o.statusPesanan !== 'Dibatalkan'
    );
    if (reportPeriod === 'all') return paid;

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    if (reportPeriod === 'today') {
        const wibToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
        return paid.filter(o => {
            const ordDate = new Date(o.createdAtMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
            return ordDate === wibToday;
        });
    }

    const days = reportPeriod === '7d' ? 7 : 30;
    return paid.filter(o => (now - o.createdAtMs) <= days * dayMs);
}

function getSoldMenuSummary(orders) {
    const summaryMap = new Map();
    for (const ord of orders) {
        for (const item of (ord.items || [])) {
            const key = item.id || item.nama;
            const qty = Math.max(0, parseInt(item.qty, 10) || 0);
            const harga = Math.max(0, parseInt(item.harga, 10) || 0);
            if (qty <= 0) continue;

            const existing = summaryMap.get(key) || {
                id: item.id || '-',
                nama: item.nama || 'Menu',
                qtyTerjual: 0,
                totalOmzet: 0
            };
            existing.qtyTerjual += qty;
            existing.totalOmzet += harga * qty;
            summaryMap.set(key, existing);
        }
    }
    return Array.from(summaryMap.values()).sort((a, b) => b.qtyTerjual - a.qtyTerjual);
}

function setReportPeriod(period) {
    reportPeriod = period;
    renderView();
}

function renderManagerView() {
    const menus = cacheMenus;
    const promos = cachePromos;
    const orders = getFilteredPaidOrders();
    const soldMenus = getSoldMenuSummary(orders);

    const totalPenjualanKotor = orders.reduce((sum, o) => sum + (o.totalBayar || 0), 0);
    const jumlahTransaksi = orders.length;
    const rataRataTransaksi = jumlahTransaksi > 0 ? Math.round(totalPenjualanKotor / jumlahTransaksi) : 0;
    const totalPajak = orders.reduce((sum, o) => sum + (o.pajak || 0), 0);

    return `
    <nav class="bg-slate-900 text-white px-4 py-2.5 text-xs flex justify-between items-center border-b border-slate-800">
        <div class="flex items-center gap-2 font-bold"><i class="fa-solid fa-chart-line text-orange-500"></i> Manajer - ${escapeHTML(currentLoggedInUser.nama)}</div>
        <div class="flex items-center gap-2">
            <button onclick="refreshDataManual()" class="bg-slate-800 hover:bg-slate-700 text-white px-3 py-1.5 rounded-lg font-bold"><i class="fa-solid fa-rotate mr-1"></i> Segarkan Data</button>
            <button onclick="handleLogout()" class="bg-red-600 text-white px-3 py-1.5 rounded-lg font-bold">Keluar</button>
        </div>
    </nav>
    <div class="min-h-screen bg-slate-50 p-6 space-y-6">
        <div class="flex flex-wrap justify-between items-center gap-3">
            <h2 class="font-extrabold text-sm text-slate-800">Laporan Penjualan Terbayar</h2>
            <div class="flex items-center gap-2 text-xs">
                <label for="filter-periode" class="font-bold text-slate-600">Periode:</label>
                <select id="filter-periode" onchange="setReportPeriod(this.value)" class="bg-white border border-slate-300 rounded-xl px-3 py-1.5 font-semibold text-slate-700">
                    <option value="all" ${reportPeriod === 'all' ? 'selected' : ''}>Semua Waktu</option>
                    <option value="today" ${reportPeriod === 'today' ? 'selected' : ''}>Hari Ini (WIB)</option>
                    <option value="7d" ${reportPeriod === '7d' ? 'selected' : ''}>7 Hari Terakhir</option>
                    <option value="30d" ${reportPeriod === '30d' ? 'selected' : ''}>30 Hari Terakhir</option>
                </select>
            </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div class="bg-white p-4 rounded-2xl border shadow-sm space-y-1">
                <div class="text-[11px] text-slate-400 font-medium">Total Penjualan Kotor (Lunas)</div>
                <div class="text-xl font-black text-slate-800">Rp${totalPenjualanKotor.toLocaleString('id-ID')}</div>
            </div>
            <div class="bg-white p-4 rounded-2xl border shadow-sm space-y-1">
                <div class="text-[11px] text-slate-400 font-medium">Jumlah Transaksi Lunas</div>
                <div class="text-xl font-black text-slate-800">${jumlahTransaksi} <span class="text-xs font-normal text-slate-400">Pesanan</span></div>
            </div>
            <div class="bg-white p-4 rounded-2xl border shadow-sm space-y-1">
                <div class="text-[11px] text-slate-400 font-medium">Rata-rata Transaksi (AOV)</div>
                <div class="text-xl font-black text-slate-800">Rp${rataRataTransaksi.toLocaleString('id-ID')}</div>
            </div>
            <div class="bg-white p-4 rounded-2xl border shadow-sm space-y-1">
                <div class="text-[11px] text-slate-400 font-medium">Total Pajak Restoran (10%)</div>
                <div class="text-xl font-black text-slate-800">Rp${totalPajak.toLocaleString('id-ID')}</div>
            </div>
        </div>

        <div class="bg-white p-5 rounded-2xl border shadow-sm space-y-3">
            <div class="flex justify-between items-center">
                <h3 class="font-bold text-sm text-slate-800"><i class="fa-solid fa-ranking-star text-orange-600 mr-1"></i> Rekap Menu Terjual (Pesanan Lunas)</h3>
                <span class="text-xs text-slate-500">${soldMenus.length} Jenis Menu Terjual</span>
            </div>
            ${soldMenus.length === 0 ? `
                <div class="text-xs text-slate-400 py-3">Belum ada data penjualan menu pada periode ini.</div>
            ` : `
                <div class="overflow-x-auto">
                    <table class="w-full text-xs text-left">
                        <thead class="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                            <tr>
                                <th class="p-2.5">No</th>
                                <th class="p-2.5">Nama Menu</th>
                                <th class="p-2.5 text-center">Jumlah Terjual</th>
                                <th class="p-2.5 text-right">Total Penjualan Menu</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y">
                            ${soldMenus.map((sm, idx) => `
                                <tr class="hover:bg-slate-50">
                                    <td class="p-2.5 font-mono text-slate-400">${idx + 1}</td>
                                    <td class="p-2.5 font-bold text-slate-800">${escapeHTML(sm.nama)}</td>
                                    <td class="p-2.5 text-center font-bold text-orange-700">${sm.qtyTerjual} Porsi</td>
                                    <td class="p-2.5 text-right font-semibold text-slate-800">Rp${sm.totalOmzet.toLocaleString('id-ID')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `}
        </div>

        <div class="bg-white p-5 rounded-2xl border shadow-sm space-y-4">
            <h3 class="font-bold text-sm text-slate-800"><i class="fa-solid fa-plus-circle text-orange-600 mr-1"></i> Tambah Menu Baru Restoran</h3>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
                <input type="text" id="new-menu-nama" placeholder="Nama Menu" class="bg-slate-50 border rounded-xl px-3 py-2">
                <select id="new-menu-kategori" class="bg-slate-50 border rounded-xl px-3 py-2 font-medium">
                    <option value="Makanan Utama">Makanan Utama</option>
                    <option value="Minuman">Minuman</option>
                    <option value="Minuman Segar">Minuman Segar</option>
                    <option value="Cemilan">Cemilan</option>
                </select>
                <input type="text" id="new-menu-img" placeholder="URL Foto (https://...)" class="bg-slate-50 border rounded-xl px-3 py-2">
                <input type="number" id="new-menu-harga" min="0" placeholder="Harga (Rp)" class="bg-slate-50 border rounded-xl px-3 py-2">
                <input type="number" id="new-menu-stok" min="0" placeholder="Stok Awal" class="bg-slate-50 border rounded-xl px-3 py-2">
                <button onclick="addNewMenu()" class="bg-orange-600 hover:bg-orange-700 text-white font-bold py-2 rounded-xl shadow-sm">
                    <i class="fa-solid fa-plus mr-1"></i> Simpan Menu
                </button>
            </div>
            <div class="flex flex-col sm:flex-row gap-3 items-center">
                <input type="text" id="new-menu-desc" placeholder="Deskripsi Singkat Menu..." class="w-full bg-slate-50 border rounded-xl px-3 py-2 text-xs">
                <label class="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap bg-amber-50 px-3 py-2 rounded-xl border border-amber-200">
                    <input type="checkbox" id="new-menu-favorit" class="w-4 h-4 text-orange-600 rounded">
                    <span>Tandai sebagai Menu Favorit ⭐</span>
                </label>
            </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div class="lg:col-span-2 bg-white p-5 rounded-2xl border shadow-sm space-y-4">
                <h3 class="font-bold text-sm text-slate-800">Master Data Menu & Stok (D2 & D5)</h3>
                <div class="overflow-x-auto">
                    <table class="w-full text-xs text-left">
                        <thead class="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                            <tr><th class="p-2.5">ID</th><th class="p-2.5">Nama & Harga</th><th class="p-2.5 text-center">Stok</th><th class="p-2.5 text-center">Aksi</th></tr>
                        </thead>
                        <tbody class="divide-y">
                            ${menus.map(m => {
                                const isEditing = editingMenuId === m.id;
                                return `
                                <tr class="hover:bg-slate-50">
                                    <td class="p-2.5 font-mono text-slate-400">${escapeHTML(m.id)}</td>
                                    <td class="p-2.5">
                                        ${isEditing ? `
                                            <div class="space-y-1.5">
                                                <input type="text" id="edit-nama-${escapeHTML(m.id)}" value="${escapeHTML(m.nama)}" class="w-full bg-white border rounded px-2 py-1 text-xs font-bold">
                                                <div class="flex gap-1.5">
                                                    <input type="number" id="edit-harga-${escapeHTML(m.id)}" min="0" value="${m.harga}" class="w-28 bg-white border rounded px-2 py-1 text-xs">
                                                    <select id="edit-kat-${escapeHTML(m.id)}" class="bg-white border rounded px-2 py-1 text-xs">
                                                        <option value="Makanan Utama" ${m.kategori === 'Makanan Utama' ? 'selected' : ''}>Makanan Utama</option>
                                                        <option value="Minuman" ${m.kategori === 'Minuman' ? 'selected' : ''}>Minuman</option>
                                                        <option value="Minuman Segar" ${m.kategori === 'Minuman Segar' ? 'selected' : ''}>Minuman Segar</option>
                                                        <option value="Cemilan" ${m.kategori === 'Cemilan' ? 'selected' : ''}>Cemilan</option>
                                                    </select>
                                                </div>
                                                <input type="text" id="edit-img-${escapeHTML(m.id)}" value="${escapeHTML(m.img)}" placeholder="URL Foto" class="w-full bg-white border rounded px-2 py-1 text-xs">
                                                <input type="text" id="edit-desc-${escapeHTML(m.id)}" value="${escapeHTML(m.deskripsi)}" placeholder="Deskripsi" class="w-full bg-white border rounded px-2 py-1 text-xs">
                                                <label class="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                                                    <input type="checkbox" id="edit-fav-${escapeHTML(m.id)}" ${m.favorit ? 'checked' : ''}> Favorit
                                                </label>
                                            </div>
                                        ` : `
                                            <div class="font-bold text-slate-800">${escapeHTML(m.nama)} <span class="text-[10px] text-orange-600 font-normal">(${escapeHTML(m.kategori)})</span></div>
                                            <div class="text-[11px] text-slate-500">Rp${(m.harga || 0).toLocaleString('id-ID')} ${m.favorit ? '• ⭐ Favorit' : ''}</div>
                                        `}
                                    </td>
                                    <td class="p-2.5 text-center"><input type="number" id="input-stok-${escapeHTML(m.id)}" min="0" value="${m.stok}" class="w-16 bg-slate-100 border rounded text-center font-bold py-1"></td>
                                    <td class="p-2.5 text-center space-y-1">
                                        <div class="space-x-1">
                                            <button onclick="saveManualStock('${escapeHTML(m.id)}')" class="bg-orange-600 hover:bg-orange-700 text-white px-2.5 py-1 rounded font-bold shadow-sm">Simpan Stok</button>
                                            ${isEditing ? `
                                                <button onclick="saveMenuEdit('${escapeHTML(m.id)}')" class="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded font-bold shadow-sm">Simpan Menu</button>
                                                <button onclick="cancelMenuEdit()" class="bg-slate-400 text-white px-2 py-1 rounded font-bold">Batal</button>
                                            ` : `
                                                <button onclick="startEditMenu('${escapeHTML(m.id)}')" class="bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 rounded font-bold shadow-sm">Ubah</button>
                                            `}
                                            <button onclick="deleteMenu('${escapeHTML(m.id)}')" class="bg-red-600 hover:bg-red-700 text-white px-2.5 py-1 rounded font-bold shadow-sm"><i class="fa-solid fa-trash"></i></button>
                                        </div>
                                    </td>
                                </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            </div>

            <div class="bg-white p-5 rounded-2xl border shadow-sm space-y-4">
                <h3 class="font-bold text-sm text-slate-800">Kelola Kode Promo (D2)</h3>
                <div class="space-y-2 bg-slate-50 p-3 rounded-xl border text-xs">
                    <div class="font-bold text-slate-700">Tambah Promo Baru</div>
                    <input type="text" id="input-kode-promo" placeholder="Kode (Cth: HEMAT)" class="w-full bg-white border rounded px-2.5 py-1.5 uppercase font-mono">
                    <select id="input-tipe-promo" class="w-full bg-white border rounded px-2.5 py-1.5 font-medium">
                        <option value="Nominal">Nominal (Rp)</option>
                        <option value="Persen">Persen (%)</option>
                    </select>
                    <input type="number" id="input-nilai-promo" min="1" placeholder="Nominal (Rp) atau Persen (%)" class="w-full bg-white border rounded px-2.5 py-1.5">
                    <input type="number" id="input-max-promo" min="0" placeholder="Maksimal Diskon Rp (opsional)" class="w-full bg-white border rounded px-2.5 py-1.5">
                    <input type="number" id="input-min-promo" min="0" placeholder="Min. Belanja (Rp)" class="w-full bg-white border rounded px-2.5 py-1.5">
                    <div class="grid grid-cols-2 gap-1.5">
                        <div>
                            <label class="text-[10px] text-slate-500 block">Berlaku Mulai:</label>
                            <input type="date" id="input-mulai-promo" class="w-full bg-white border rounded px-2 py-1 text-[11px]">
                        </div>
                        <div>
                            <label class="text-[10px] text-slate-500 block">Berlaku Sampai:</label>
                            <input type="date" id="input-berakhir-promo" class="w-full bg-white border rounded px-2 py-1 text-[11px]">
                        </div>
                    </div>
                    <button onclick="addNewPromo()" class="w-full bg-orange-600 text-white font-bold py-2 rounded shadow-sm">Tambah Promo</button>
                </div>
                <div class="space-y-2 max-h-48 overflow-y-auto">
                    ${promos.map(p => {
                        const isValid = isPromoValidToday(p);
                        return `
                        <div class="p-2.5 border rounded-xl bg-white flex justify-between items-center text-xs">
                            <div>
                                <div class="flex items-center gap-1.5">
                                    <span class="font-mono font-bold text-orange-700">${escapeHTML(p.kode)}</span>
                                    ${!isValid ? '<span class="bg-rose-100 text-rose-700 text-[9px] px-1.5 py-0.5 rounded font-bold">Kedaluwarsa / Belum Aktif</span>' : ''}
                                </div>
                                <div class="text-[10px] text-slate-400">
                                    ${p.tipe === 'Persen' ? `Diskon ${p.nilai}%${p.maxDiskon > 0 ? ` (Maks Rp${p.maxDiskon.toLocaleString('id-ID')})` : ''}` : `Potongan Rp${(p.nilai || 0).toLocaleString('id-ID')}`} • Min Rp${(p.minBelanja || 0).toLocaleString('id-ID')}
                                </div>
                                ${(p.mulai || p.berakhir) ? `
                                    <div class="text-[10px] text-slate-400">Periode: ${escapeHTML(p.mulai || '-')} s.d. ${escapeHTML(p.berakhir || '-')}</div>
                                ` : ''}
                            </div>
                            <button onclick="deletePromo('${escapeHTML(p.kode)}')" class="text-red-500 font-bold p-1"><i class="fa-solid fa-trash"></i></button>
                        </div>
                        `;
                    }).join('')}
                </div>
            </div>
        </div>
    </div>
    `;
}

function startEditMenu(menuId) {
    editingMenuId = menuId;
    renderView();
}

function cancelMenuEdit() {
    editingMenuId = null;
    renderView();
}

async function saveMenuEdit(menuId) {
    const nama = document.getElementById(`edit-nama-${menuId}`).value.trim();
    const harga = Math.max(0, parseInt(document.getElementById(`edit-harga-${menuId}`).value, 10) || 0);
    const kategori = document.getElementById(`edit-kat-${menuId}`).value;
    const img = document.getElementById(`edit-img-${menuId}`).value.trim();
    const deskripsi = document.getElementById(`edit-desc-${menuId}`).value.trim();
    const favorit = document.getElementById(`edit-fav-${menuId}`).checked;

    if (!nama || harga <= 0) {
        alert("Nama menu dan harga harus diisi dengan benar!");
        return;
    }

    const menuObj = cacheMenus.find(m => m.id === menuId);
    const stokSaatIni = menuObj ? menuObj.stok : 0;

    const { error } = await supabaseClient
        .from('d2_menu')
        .update({
            nama_menu: nama,
            harga_menu: harga,
            kategori: kategori,
            img: img || 'https://via.placeholder.com/150',
            deskripsi: deskripsi,
            favorit: favorit,
            tersedia: stokSaatIni > 0
        })
        .eq('id_menu', menuId);

    if (error) {
        console.error('Error ubah menu D2:', error);
        alert("Gagal mengubah menu!");
        return;
    }

    editingMenuId = null;
    alert("Perubahan menu berhasil disimpan!");
    await fetchAllSupabaseData();
    renderView();
}

async function refreshDataManual() {
    await fetchAllSupabaseData();
    renderView();
}

async function addNewMenu() {
    const nama = document.getElementById('new-menu-nama').value.trim();
    const kategori = document.getElementById('new-menu-kategori').value;
    const img = document.getElementById('new-menu-img').value.trim();
    const harga = Math.max(0, parseInt(document.getElementById('new-menu-harga').value, 10) || 0);
    const stok = Math.max(0, parseInt(document.getElementById('new-menu-stok').value, 10) || 0);
    const deskripsi = document.getElementById('new-menu-desc').value.trim();
    const favorit = document.getElementById('new-menu-favorit').checked;

    if (!nama || !img || harga <= 0) {
        alert("Nama menu, URL foto, dan harga minimal harus diisi dengan benar!");
        return;
    }

    const newId = 'MNU-' + Math.floor(100 + Math.random() * 900);

    const { error: errMenu } = await supabaseClient.from('d2_menu').insert({
        id_menu: newId,
        nama_menu: nama,
        kategori: kategori,
        deskripsi: deskripsi || 'Menu spesial pilihan restoran.',
        harga_menu: harga,
        tersedia: stok > 0,
        favorit: favorit,
        img: img
    });

    if (errMenu) {
        console.error('Error tambah menu D2:', errMenu);
        alert("Gagal menyimpan menu ke database!");
        return;
    }

    const { error: errStok } = await supabaseClient.from('d5_stok').insert({
        id_menu: newId,
        jumlah_stok: stok,
        waktu_update: getJamWIB()
    });

    if (errStok) {
        console.error('Error tambah stok D5:', errStok);
    }

    alert("Menu baru berhasil disimpan ke Supabase (D2 & D5)!");
    await fetchAllSupabaseData();
    renderView();
}

async function deleteMenu(menuId) {
    if (!confirm("Apakah Anda yakin ingin menghapus menu ini?")) return;

    const { error } = await supabaseClient.from('d2_menu').delete().eq('id_menu', menuId);
    if (error) {
        console.error('Error hapus menu:', error);
        alert("Gagal menghapus menu!");
        return;
    }

    alert("Menu berhasil dihapus dari Supabase!");
    await fetchAllSupabaseData();
    renderView();
}

async function addNewPromo() {
    const kode = document.getElementById('input-kode-promo').value.trim().toUpperCase();
    const tipe = document.getElementById('input-tipe-promo').value || 'Nominal';
    const nilai = parseInt(document.getElementById('input-nilai-promo').value, 10) || 0;
    const maxDiskon = Math.max(0, parseInt(document.getElementById('input-max-promo').value, 10) || 0);
    const minBelanja = Math.max(0, parseInt(document.getElementById('input-min-promo').value, 10) || 0);
    const mulai = document.getElementById('input-mulai-promo').value || '';
    const berakhir = document.getElementById('input-berakhir-promo').value || '';

    if (!kode || nilai <= 0) { alert("Isi data promo dengan benar!"); return; }
    if (tipe === 'Persen' && nilai > 100) { alert("Diskon persen maksimal 100%!"); return; }
    if (mulai && berakhir && berakhir < mulai) { alert("Tanggal berakhir tidak boleh lebih awal dari tanggal mulai!"); return; }
    if (cachePromos.some(p => p.kode === kode)) { alert("Kode promo sudah ada!"); return; }

    const promoMeta = `[PMETA:${JSON.stringify({ mulai, berakhir, maxDiskon })}]`;

    const { error } = await supabaseClient.from('d2_promo').insert({
        kode_promo: kode,
        nama_promo: `${kode} ${promoMeta}`,
        jenis_diskon: tipe,
        nilai_diskon: nilai,
        min_belanja: minBelanja,
        aktif: true
    });

    if (error) {
        console.error('Error tambah promo:', error);
        alert("Gagal menambahkan promo!");
        return;
    }

    alert("Promo berhasil ditambahkan ke Supabase (D2)!");
    await fetchAllSupabaseData();
    renderView();
}

async function deletePromo(kode) {
    const { error } = await supabaseClient.from('d2_promo').delete().eq('kode_promo', kode);
    if (error) {
        console.error('Error hapus promo D2:', error);
        alert("Gagal menghapus promo!");
        return;
    }

    alert("Promo dihapus dari Supabase!");
    await fetchAllSupabaseData();
    renderView();
}

function setCustomerNav(nav) { currentCustomerNav = nav; renderView(); }
function setService(type) { currentServiceType = type; renderView(); }

function updateCartQty(menuId, delta) {
    const menu = cacheMenus.find(m => m.id === menuId);
    if (!menu) return;

    const item = currentCart.find(i => i.id === menuId);
    const requestedQty = Math.max(0, (item ? item.qty : 0) + delta);

    if (requestedQty > Math.max(0, menu.stok)) {
        alert("Stok tidak mencukupi! Sisa stok: " + Math.max(0, menu.stok));
        return;
    }

    if (item) {
        item.qty = requestedQty;
        if (item.qty <= 0) currentCart = currentCart.filter(i => i.id !== menuId);
    } else if (delta > 0) {
        currentCart.push({ ...menu, qty: 1 });
    }
    renderView();
}

async function saveManualStock(menuId) {
    const rawVal = parseInt(document.getElementById(`input-stok-${menuId}`).value, 10);
    if (Number.isNaN(rawVal) || rawVal < 0) {
        alert("Stok tidak boleh negatif! Masukkan angka 0 atau lebih.");
        return;
    }
    const val = rawVal;

    const { error: errStok } = await supabaseClient
        .from('d5_stok')
        .update({ jumlah_stok: val, waktu_update: getJamWIB() })
        .eq('id_menu', menuId);

    const { error: errMenu } = await supabaseClient
        .from('d2_menu')
        .update({ tersedia: val > 0 })
        .eq('id_menu', menuId);

    if (errStok || errMenu) {
        console.error('Error update stok:', errStok || errMenu);
        alert("Gagal memperbarui stok!");
        return;
    }

    alert("Stok berhasil diperbarui di Supabase (D5)!");
    await fetchAllSupabaseData();
    renderView();
}

async function checkoutOrder() {
    if (isCheckingOut) return;

    const validItems = currentCart.filter(i => i && (parseInt(i.qty, 10) || 0) > 0);
    if (validItems.length === 0) {
        alert("Keranjang kosong!");
        return;
    }

    const hpEl = document.getElementById('checkout-hp');
    const alamatEl = document.getElementById('checkout-alamat');
    const noHp = hpEl ? hpEl.value.trim() : '';
    const alamatAntar = alamatEl ? alamatEl.value.trim() : '';

    if (!noHp) {
        alert("Silakan isi nomor HP aktif terlebih dahulu!");
        return;
    }

    if (currentServiceType === 'Antar' && !alamatAntar) {
        alert("Silakan isi alamat pengantaran untuk layanan Antar!");
        return;
    }

    if (selectedPromo && !isPromoValidToday(selectedPromo)) {
        alert("Promo yang dipilih sudah tidak berlaku. Silakan pilih promo lain.");
        selectedPromo = null;
        renderView();
        return;
    }

    isCheckingOut = true;
    renderView();

    const deductedItems = [];

    try {
        sessionStorage.setItem(`SPOR_CUSTOMER_HP_${currentLoggedInUser.id}`, noHp);
        if (currentServiceType === 'Antar') {
            sessionStorage.setItem(`SPOR_CUSTOMER_ALAMAT_${currentLoggedInUser.id}`, alamatAntar);
        }

        // 1. Update stok di D5 & D2 dan catat item yang berhasil dikurangi untuk rollback jika insert pesanan gagal
        for (const item of validItems) {
            const m = cacheMenus.find(x => x.id === item.id);
            if (m) {
                const stokAman = Math.max(0, m.stok);
                if (stokAman < item.qty) {
                    await restoreStockForItems(deductedItems);
                    alert(`Stok untuk "${m.nama}" tidak mencukupi (sisa: ${stokAman}).`);
                    await fetchAllSupabaseData();
                    renderView();
                    return;
                }

                const sisaStok = Math.max(0, stokAman - item.qty);
                const { error: errStok } = await supabaseClient
                    .from('d5_stok')
                    .update({ jumlah_stok: sisaStok, waktu_update: getJamWIB() })
                    .eq('id_menu', item.id);

                const { error: errMenu } = await supabaseClient
                    .from('d2_menu')
                    .update({ tersedia: sisaStok > 0 })
                    .eq('id_menu', item.id);

                if (errStok || errMenu) {
                    console.error('Error potong stok:', { menuId: item.id, errStok, errMenu });
                    await restoreStockForItems(deductedItems);
                    alert("Gagal memperbarui stok menu. Pesanan dibatalkan.");
                    await fetchAllSupabaseData();
                    renderView();
                    return;
                }

                m.stok = sisaStok;
                m.tersedia = sisaStok > 0;
                deductedItems.push({ id: item.id, qty: item.qty });
            }
        }

        // 2. Hitung rincian transaksi
        const subtotal = validItems.reduce((sum, i) => sum + ((i.harga || 0) * i.qty), 0);
        const diskon = calculateDiscountAmount(selectedPromo, subtotal);

        const taxable = Math.max(0, subtotal - diskon);
        const pajak = Math.round(taxable * 0.10);
        const antar = currentServiceType === 'Antar' ? 10000 : 0;
        const totalBayar = taxable + pajak + antar;

        const newOrderId = 'ORD-' + Math.floor(1000 + Math.random() * 9000);
        const waktuSekarang = getWaktuPesanWIB();
        const createdAtMs = Date.now();
        const metaTag = `[META:${JSON.stringify({ idPengguna: currentLoggedInUser.id, noHp, alamatAntar, createdAt: createdAtMs })}]`;

        // 3. Simpan ke D3 (d3_pesanan)
        const { error: errOrder } = await supabaseClient.from('d3_pesanan').insert({
            id_pesanan: newOrderId,
            pelanggan: currentLoggedInUser.nama,
            no_hp: noHp,
            alamat_antar: alamatAntar,
            layanan: currentServiceType,
            items: validItems.map(i => ({
                id: i.id,
                nama: i.nama,
                harga: i.harga,
                qty: i.qty
            })),
            subtotal: subtotal,
            diskon: diskon,
            pajak: pajak,
            biaya_antar: antar,
            total_bayar: totalBayar,
            status_pesanan: 'Menunggu Bayar',
            waktu_pesan: waktuSekarang,
            koki_note: `Menunggu pembayaran QRIS dalam 15 menit. ${metaTag}`
        });

        if (errOrder) {
            console.error('Error simpan pesanan:', errOrder);
            await restoreStockForItems(deductedItems);
            alert("Gagal membuat pesanan! Stok telah dikembalikan.");
            await fetchAllSupabaseData();
            renderView();
            return;
        }

        // 4. Simpan ke D4 (d4_pembayaran)
        const newPayId = 'PAY-' + Math.floor(1000 + Math.random() * 9000);
        const { error: errPay } = await supabaseClient.from('d4_pembayaran').insert({
            id_pembayaran: newPayId,
            id_pesanan: newOrderId,
            metode_bayar: 'QRIS',
            jumlah_bayar: totalBayar,
            status_bayar: 'Menunggu',
            waktu_bayar: getJamWIB()
        });

        if (errPay) {
            console.error('Error simpan pembayaran D4:', errPay);
        }

        currentCart = [];
        currentCustomerNav = 'pesanan';
        await fetchAllSupabaseData();
        renderView();
    } finally {
        isCheckingOut = false;
    }
}

async function updateOrderStatus(id, status) {
    let kokiNote = '';
    if (status === 'Diproses') kokiNote = 'Koki sedang memasak pesanan Anda.';
    if (status === 'Siap') kokiNote = 'Pesanan sudah matang dan siap disajikan/diantar.';
    if (status === 'Selesai') kokiNote = 'Pesanan telah selesai. Terima kasih!';

    const existing = cacheOrders.find(o => o.id === id);
    const metaTag = existing
        ? ` [META:${JSON.stringify({ idPengguna: existing.idPengguna, noHp: existing.noHp, alamatAntar: existing.alamatAntar, createdAt: existing.createdAtMs })}]`
        : '';

    const { error } = await supabaseClient
        .from('d3_pesanan')
        .update({ status_pesanan: status, koki_note: kokiNote + metaTag })
        .eq('id_pesanan', id);

    if (error) {
        console.error('Error update status pesanan:', error);
        alert("Gagal memperbarui status pesanan!");
        return;
    }

    await fetchAllSupabaseData();
    renderView();
}

window.onload = initSystem;
