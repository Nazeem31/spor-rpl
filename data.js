/* ==========================================
   DATA STORE INITIALIZATION (SPOR)
   ========================================== */

const INITIAL_USERS = [
    { email: 'dapur@resto.com', password: '123', nama: 'Chef Hendra', role: 'Dapur' },
    { email: 'manajer@resto.com', password: '123', nama: 'Pak Hendrawan', role: 'Manajer' }
];

const INITIAL_MENUS = [
    { 
        id: 'MNU-001', 
        nama: 'Nasi Bebek Bumbu Hitam Madura', 
        kategori: 'Makanan Utama', 
        deskripsi: 'Bebek goreng empuk dengan bumbu hitam khas Madura, disajikan bersama nasi putih, sambal, dan lalapan segar.', 
        harga: 45000, 
        stok: 30, 
        tersedia: true, 
        favorit: true,
        img: 'https://i.pinimg.com/1200x/d5/fd/e4/d5fde4449d3bbbab8d8a7f7bc6007817.jpg'
    },
    { 
        id: 'MNU-002', 
        nama: 'Nasi Ayam Bakar Taliwang', 
        kategori: 'Makanan Utama', 
        deskripsi: 'Ayam bakar berbumbu pedas khas Lombok yang disajikan dengan nasi putih, plecing kangkung, sambal, dan lalapan segar.', 
        harga: 45000, 
        stok: 25, 
        tersedia: true, 
        favorit: false,
        img: 'https://i.pinimg.com/736x/22/86/da/2286da960b2a340a88e844982cc349e9.jpg'
    },
    { 
        id: 'MNU-003', 
        nama: 'Nasi Liwet Komplit', 
        kategori: 'Makanan Utama', 
        deskripsi: 'Nasi gurih beraroma rempah yang dilengkapi ayam goreng, tahu, tempe, sambal terasi, dan lalapan segar.', 
        harga: 48000, 
        stok: 30, 
        tersedia: true, 
        favorit: false,
        img: 'https://i.pinimg.com/736x/14/17/22/141722132cc65c985031404f64ff02cf.jpg'
    },
    { 
        id: 'MNU-004', 
        nama: 'Nasi Rawon Daging', 
        kategori: 'Makanan Utama', 
        deskripsi: 'Nasi putih dengan sup daging sapi berkuah kluwek yang kaya rempah, dilengkapi tauge, telur asin, sambal, dan kerupuk.', 
        harga: 54000, 
        stok: 0, 
        tersedia: false, 
        favorit: false,
        img: 'https://i.pinimg.com/736x/40/0c/e5/400ce5ea13353e49b4ceabbbe9921875.jpg'
    },
    { 
        id: 'MNU-005', 
        nama: 'Es Cendol Gula Aren', 
        kategori: 'Minuman', 
        deskripsi: 'Cendol lembut dengan santan segar, gula aren, dan es batu yang menyegarkan.', 
        harga: 22000, 
        stok: 25, 
        tersedia: true, 
        favorit: false,
        img: 'https://i.pinimg.com/1200x/44/cc/24/44cc245a8cf6d6620919af749e2bd515.jpg'
    },
    { 
        id: 'MNU-006', 
        nama: 'Es Teh Melati Lemon', 
        kategori: 'Minuman', 
        deskripsi: 'Teh melati harum dengan perasan lemon dan es batu, menghadirkan rasa segar dengan sentuhan asam.', 
        harga: 18000, 
        stok: 30, 
        tersedia: true, 
        favorit: false,
        img: 'https://i.pinimg.com/1200x/67/ce/59/67ce595b6e61fecff2911a88c21e4b15.jpg'
    },
    { 
        id: 'MNU-007', 
        nama: 'Lumpia Semarang', 
        kategori: 'Cemilan', 
        deskripsi: 'Lumpia renyah berisi rebung dan ayam berbumbu, disajikan dengan saus khas dan acar.', 
        harga: 18000, 
        stok: 30, 
        tersedia: true, 
        favorit: false,
        img: 'https://i.pinimg.com/736x/3e/7b/05/3e7b057e4d7a3d8a5f6e0fe9343368c9.jpg'
    }
];

const INITIAL_PROMOS = [
    { kode: 'HEMATNUSANTARA', tipe: 'Nominal', nilai: 15000, minBelanja: 75000, status: 'Aktif' },
    { kode: 'GAJIANENAK20', tipe: 'Persen', nilai: 20, minBelanja: 100000, status: 'Aktif' },
    { kode: 'GRATISONGKIR', tipe: 'Nominal', nilai: 10000, minBelanja: 50000, status: 'Aktif' }
];

const INITIAL_ORDERS = [];

function getStorage(key, fallback) {
    const data = localStorage.getItem(key);
    return data ? JSON.parse(data) : fallback;
}

function setStorage(key, data) {
    localStorage.setItem(key, JSON.stringify(data));
}