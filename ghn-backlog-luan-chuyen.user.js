// ==UserScript==
// @name         GHN – Backlog luân chuyển & quá hạn (thẻ NV)
// @namespace    ghn.tnt.quanpv
// @version      2.1.3
// @description  Lấy đơn backlog luân chuyển giao/trả từ mốc 36h, tra NVPTTT lấy / giao cuối + thông tin người gửi/nhận + COD (Tra cứu nội bộ), hiển thị thẻ 4x4 / 5x5 có nút copy gửi NV.
// @author       Phan Văn Quân – Vận hành vùng TNT
// @updateURL    https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-backlog-luan-chuyen.user.js
// @downloadURL  https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-backlog-luan-chuyen.user.js
// @match        https://nhanh.ghn.vn/*
// @match        https://tracuunoibo.ghn.vn/*
// @run-at       document-idle
// @sandbox      JavaScript
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_info
// @connect      fe-online-gateway.ghn.vn
// @connect      raw.githubusercontent.com
// ==/UserScript==

/*
 * LUỒNG DỮ LIỆU (đã kiểm tra trên F12 ngày 04/12/2026, bản web lastmile 0.47.153)
 *  1. POST api/core/oss/v1/report/get-backlog-transport-info   {hub_ids:[..]} | {is_all_hub:true}
 *       → data[].general_infos[] (order_type TRANSPORT_DELIVERY / TRANSPORT_RETURN)
 *         .order_inventories[] {code:"22040000|TRANSPORT_RETURN|48_72", duration:"48_72", total_order}
 *  2. POST api/core/oss/v1/report/get-backlog-transport-detail-by-code {code}
 *       → data.order_codes[]
 *  3. POST api/core/oms/get-multi {orderCodes:[..], data:["operation","picking","return"]}
 *       → picking (người gửi/điểm lấy), return (điểm trả hàng hoàn), operation.weight (gram), operation.items[].name
 *  4. POST api/lastmile/delivery/get-delivery-info {orderCode}
 *       → type PICK (NV lấy thành công) / DELIVER (NV có lượt giao cuối), driverId/Name/Phone, finishedAt
 *
 *  API (4) bắt buộc chữ ký X-Sig của trang → script KHÔNG tự ký, mà gọi qua chính hàm request
 *  của web (tự gắn Authorization, X-WarehouseId, X-Sig...). Hàm này được dò tự động trong module index.js.
 *
 *  5. COD đơn GIAO / lưu kho giao: POST api/lastmile/order/get-collected-amount {orderCode} trên nhanh.ghn.vn
 *  6. TRA CỨU NỘI BỘ (tracuunoibo.ghn.vn): COD đơn TRẢ / lưu kho trả + địa chỉ giao + NVXL nhận điểm (1 request/đơn)
 *     POST https://fe-online-gateway.ghn.vn/order-tracking/public-api/internal/tracking-logs
 *          header token: <localStorage.token của tracuunoibo>  body {order_code, source:"inside_system"}
 *       → data.order_info.cod_amount            = COD (nguồn DUY NHẤT; lastmile/OMS không có COD)
 *       → order_info.to_address + to_area        = địa chỉ giao (người nhận), nối bằng " – "
 *     OMS chỉ dùng nhánh picking (người gửi / điểm lấy) + return (điểm trả) để ghép địa chỉ đầy đủ;
 *     nhánh delivery bị che nên KHÔNG dùng. receiver-info chỉ cho receiver_name + receiver_phone.
 *       → data.permission_check_list.get_cod_info (true = được xem COD)
 *     Token nằm ở domain khác → nút "Cấp quyền" mở tracuunoibo, script chạy ở đó lưu token vào
 *     GM storage rồi tự đóng tab.
 *     Chống "Too many requests": 2 luồng + giãn cách 350ms/request (như tool Tra cứu nâng cao),
 *     lùi nhịp theo cấp số nhân khi 429, cache COD 6h, nút "Thử lại COD lỗi" chỉ gọi lại đơn lỗi.
 */

/* ============ PHẦN CHẠY TRÊN tracuunoibo.ghn.vn: chỉ lấy token khi được yêu cầu ============ */
if (location.hostname === 'tracuunoibo.ghn.vn') {
  (function grantOnTCNB() {
    const GRANT_FLAG = '#lcbl-grant';
    const save = () => {
      const token = localStorage.getItem('token');
      if (!token) return false;
      GM_setValue('tcnb_auth', { token, at: Date.now() });
      return true;
    };
    // Đã từng cấp quyền → mỗi lần mở tracuunoibo tự cập nhật token mới (token đổi sau mỗi lần đăng nhập)
    if (location.hash !== GRANT_FLAG) {
      const old = GM_getValue('tcnb_auth', null);
      const cur = localStorage.getItem('token');
      if (old && cur && cur !== old.token) save();
      return;
    }
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:14px 20px;border-radius:14px;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.2);font:600 14px system-ui';
    document.body.appendChild(box);
    let tries = 0;
    const tick = () => {
      if (save()) {
        box.textContent = '✅ Đã cấp quyền Tra cứu nội bộ cho bảng Backlog LC. Tab sẽ tự đóng…';
        setTimeout(() => window.close(), 1200);
      } else if (++tries < 120) {
        box.textContent = '🔑 Hãy đăng nhập Tra cứu nội bộ – script sẽ tự cấp quyền khi đăng nhập xong.';
        setTimeout(tick, 1000);
      }
    };
    tick();
  })();
} else (function () {
  'use strict';

  /* ===================== CẤU HÌNH ===================== */
  const CFG_KEY = 'lcbl_cfg_v1';
  const MENU_LABEL = 'Backlog luân chuyển & quá hạn'; // không icon, giống tên các mục gốc
  const CONCURRENCY = 8;           // số luồng mỗi nhóm API (đo 04/12: ~100–170ms/request)
  const MAX_INFLIGHT = 12;         // TỔNG request nhanh.ghn.vn chạy cùng lúc (đo 04/12: ~40 cùng lúc → hệ thống trả lỗi)
  const OMS_BATCH = 40;            // số mã / 1 lần gọi oms/get-multi
  const PENALTY_LC = 500;          // phạt / đơn luân chuyển (đ) – theo chính sách mới
  const MILESTONE_LC = 48;         // mốc lên phiếu luân chuyển (H48)

  /*
   * Cấu hình theo loại đơn (theo bảng chính sách CŨ vs MỚI):
   *  - group  : LC = báo cáo Tồn đọng luân chuyển | OD = báo cáo Tồn đọng lấy-giao-trả (quá hạn từ 96h)
   *  - party  : sender = người gửi (OMS picking, địa chỉ đầy đủ) | receiver = người nhận (receiver-info + to_address – to_area)
   *  - nvSrc  : dinfo = delivery-info (lượt cuối) | hx-dlv = lịch sử: lượt giao gần nhất | hx-pick = lịch sử: PICK_SUCCESS
   *  - ms / penalty : mốc lên phiếu (giờ) và tiền phạt / đơn
   *  - codSrc : nhanh = get-collected-amount trên nhanh.ghn.vn (đơn GIAO / lưu kho giao: số còn phải thu)
   *             tcnb  = order_info.cod_amount trên Tra cứu nội bộ (đơn TRẢ / lưu kho trả: COD gốc, nhanh trả về 0)
   *  - codFallback (LC giao): nhanh trả 0 → hỏi thêm Tra cứu nội bộ. Lý do (đo 04/12): get-collected-amount chỉ tính tiền
   *             phải thu ở khâu GIAO → đơn LC giao lấy tại chính kho đang chọn luôn ra 0 (VD GRQ683N9: nhanh 0, TCNB 44.000)
   */
  const TYPE_META = {
    TRANSPORT_DELIVERY: {
      group: 'LC', short: 'LC giao', color: '#0a84ff', party: 'sender', nvSrc: 'dinfo', expected: 'PICK', codSrc: 'nhanh', codFallback: true,
      nvRole: 'NV lấy thành công', ms: 48, penalty: 500,
      resp: 'NVPTTT lấy thành công + NVXL tại kho. Kho khác kho lấy/giao: chức danh tương đương',
    },
    TRANSPORT_RETURN: {
      group: 'LC', short: 'LC trả', color: '#ff6a00', party: 'receiver', nvSrc: 'dinfo', expected: 'DELIVER', showRet: true, codSrc: 'tcnb',
      nvRole: 'NV giao cuối', ms: 48, penalty: 500,
      resp: 'NVPTTT tại kho giao có lượt giao cuối + NVXL tại kho đó. Kho khác: chức danh tương đương',
    },
    DELIVER_PRIORITY: {
      group: 'OD', short: 'ƯT giao', color: '#af52de', party: 'receiver', nvSrc: 'hx-dlv', codSrc: 'nhanh',
      nvRole: 'NV giao trước đó', ms: 96, penalty: 3000,
      resp: 'Đã gán: NVPTTT có thao tác nhiều nhất. Chưa gán: AM + NVXL',
    },
    DELIVER: {
      group: 'OD', short: 'Giao ≥96h', color: '#30b0c7', party: 'receiver', nvSrc: 'hx-dlv', codSrc: 'nhanh',
      nvRole: 'NV giao trước đó', ms: 96, penalty: 3000,
      resp: 'Đã gán: NVPTTT có thao tác nhiều nhất. Chưa gán: AM + NVXL',
    },
    RETURN: {
      group: 'OD', short: 'Trả ≥96h', color: '#ff2d55', party: 'sender', nvSrc: 'hx-pick', codSrc: 'tcnb',
      nvRole: 'NV lấy thành công', ms: 96, penalty: 1000,
      resp: 'Đã gán: NVPTTT có thao tác nhiều nhất. Chưa gán: AM + NVXL',
    },
  };
  /** Nhãn thao tác: hỗ trợ tiền tố FIRST_LOG: (log đầu TCNB) và LM_FIRST: (log đầu lastmile) */
  const actLabel = (t) => {
    t = String(t || '');
    if (t.startsWith('FIRST_LOG:')) return 'Log đầu tiên (Tra cứu nội bộ): ' + (TCNB_ACT[t.slice(10)] || t.slice(10));
    if (t.startsWith('LM_FIRST:')) return 'Log đầu lastmile: ' + (LM_ACT[t.slice(9)] || t.slice(9));
    return ACT_LABEL[t] || ('Lượt ' + t);
  };
  const TCNB_ACT = { PICKED_AT_WAREHOUSE: 'Nhận hàng tại kho', START_PICKING_TRIP: 'Bắt đầu chuyến lấy', PICKED_IN_TRIP: 'Lấy trong chuyến',
    SCAN_TO_STORING: 'Quét nhập kho', PACKED_TO_SORTING: 'Đóng gói', TRANSFER_TO_TRUCK: 'Lên xe', RECEIVED_AT_SORTING: 'Nhận tại phân loại' };
  const LM_ACT = { RECEIVE_AT_WAREHOUSE: 'Nhận hàng tại kho', ADD_TO_TRIP: 'Gán vào chuyến', SELF_ASSIGN_ORDER: 'Tự gán đơn', UPDATE_ITEM: 'Cập nhật đơn',
    CALL_LOG: 'Gọi điện', SMS: 'Nhắn tin', UPLOAD_POD: 'Tải POD', GEN_TOKEN_A5: 'In phiếu', LOST_AT_WAREHOUSE: 'Kiểm kho', S2R: 'Chuyển trả' };
  const ACT_LABEL = {
    RECEIVE_AT_POINT: 'Nhận hàng tại điểm', PICK_SUCCESS: 'Lấy thành công', DELIVER_FAIL: 'Giao thất bại', DELIVER_SUCCESS: 'Giao thành công', RETURN_FAIL: 'Trả thất bại', PICK: 'Lượt lấy', DELIVER: 'Lượt giao', RETURN: 'Lượt trả' };
  // Đơn tra chủ động (🔎 Tra mã): không thuộc ô backlog nào → không có mốc tồn / tiền phạt.
  // Phân loại theo luồng OMS: đang chuyển hoàn → như đơn Trả, còn lại → như đơn Giao.
  Object.assign(TYPE_META, {
    MANUAL_DELIVER: {
      group: 'MAN', short: 'Tra mã · tại kho giao', color: '#5856d6', party: 'receiver', nvSrc: 'hx-dlv', codSrc: 'nhanh', codFallback: true,
      nvRole: 'NV giao trước đó', ms: Infinity, penalty: 0, resp: '',
    },
    MANUAL_TRANSPORT_DELIVERY: { // chiều giao, chưa tới kho giao → như LC giao
      group: 'MAN', short: 'Tra mã · LC giao', color: '#0a84ff', party: 'sender', nvSrc: 'dinfo', expected: 'PICK', codSrc: 'nhanh', codFallback: true,
      nvRole: 'NV lấy thành công', ms: Infinity, penalty: 0, resp: '',
    },
    MANUAL_TRANSPORT_RETURN: { // chiều trả, chưa về kho trả → như LC trả
      group: 'MAN', short: 'Tra mã · LC trả', color: '#ff6a00', party: 'receiver', nvSrc: 'dinfo', expected: 'DELIVER', showRet: true, codSrc: 'tcnb',
      nvRole: 'NV giao cuối', ms: Infinity, penalty: 0, resp: '',
    },
    MANUAL_RETURN: {
      group: 'MAN', short: 'Tra mã · tại kho trả', color: '#ff9500', party: 'sender', nvSrc: 'hx-pick', codSrc: 'tcnb',
      nvRole: 'NV lấy thành công', ms: Infinity, penalty: 0, resp: '',
    },
  });
  const OD_MIN_H = 96;  // đơn giao / ưu tiên giao / trả: lấy từ ô 96h trở đi
  const SHIFT_LABEL = { OVERDUE: 'Quá hạn ca', IN_DAY: 'Trong ngày', MORNING: 'Ca sáng' };

  const defaults = { hubMode: 'current', hubList: '', minH: 36, type: 'ALL', grid: 4, q: '', nv: '', revealRcv: true, histDays: 30, incLC: true, incOD: true };
  const cfg = Object.assign({}, defaults, safeJSON(localStorage.getItem(CFG_KEY)) || {});
  const saveCfg = () => { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) { /* bỏ qua */ } };

  /* ===================== TIỆN ÍCH ===================== */
  function safeJSON(s) { try { return JSON.parse(s); } catch (e) { return null; } }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lowerH = (dur) => parseInt(String(dur).split(/[_+\-]/)[0], 10) || 0;
  const durLabel = (dur) => { const [a, b] = String(dur).split('_'); return b ? `${a}–${b}h` : `${parseInt(a, 10)}h+`; };
  const kg = (g) => (g ? (g / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + ' kg' : '—');
  const fmtTime = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }); };
  const joinAddr = (p) => (p ? [p.address, p.wardName, p.districtName, p.cityName].filter(Boolean).join(', ') : '');
  const money = (n) => n.toLocaleString('vi-VN') + 'đ';

  /** Chạy danh sách tác vụ async với số luồng giới hạn */
  async function pool(items, limit, worker, onTick) {
    let i = 0, done = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        try { await worker(items[idx], idx); } catch (e) { /* lỗi từng đơn đã được ghi trong worker */ }
        onTick && onTick(++done, items.length);
      }
    });
    await Promise.all(runners);
  }

  /* ===================== HTTP CLIENT CỦA TRANG ===================== */
  let _req = null;
  /** Dò module index.js của web và lấy hàm request (có interceptor ký X-Sig) */
  async function getRequester() {
    if (_req) return _req;
    const srcs = [
      ...[...document.querySelectorAll('script[type="module"][src]')].map((s) => s.src),
      ...performance.getEntriesByType('resource').map((e) => e.name),
    ];
    const idx = srcs.find((u) => /nhanh-static\/lastmile\/[^/]+\/js\/index\.js$/.test(u));
    if (!idx) throw new Error('Không tìm thấy module index.js của web – hãy tải lại trang.');
    const mod = await import(idx);
    // Hàm request: có interceptors + SESSION + WarehouseId (tên export bị minify, đổi theo bản build)
    const fn = Object.values(mod).find((v) => {
      if (typeof v !== 'function') return false;
      const s = Function.prototype.toString.call(v);
      return s.length < 5000 && /interceptors/.test(s) && /WarehouseId/.test(s) && /SESSION/.test(s);
    });
    if (!fn) throw new Error('Không dò được hàm request của web (web có thể vừa cập nhật).');
    // Giới hạn TỔNG request đồng thời (mọi nhóm API cộng lại) – tránh bắn ~40 request ký X-Sig cùng lúc
    // khiến hệ thống trả lỗi. Lỗi tạm (không có data / ném lỗi) → chờ 400–700ms thử lại 1 lần.
    let inflight = 0;
    const waiters = [];
    const acquire = () => (inflight < MAX_INFLIGHT ? (inflight++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
    const release = () => { const w = waiters.shift(); if (w) w(); else inflight--; };
    const once = async (url, data) => { await acquire(); try { return await fn({ url, data }); } finally { release(); } };
    _req = async (url, data) => {
      let r;
      try { r = await once(url, data); } catch (e) { r = null; }
      const bad = !r || (r.data == null && !/không thuộc kho|not found|không tồn tại/i.test(r?.message || ''));
      if (!bad) return r;
      await new Promise((z) => setTimeout(z, 400 + Math.random() * 300));
      try { return await once(url, data); } catch (e) { return { code: 0, message: String(e?.message || e), data: null }; }
    };
    return _req;
  }

  /* ===================== LỊCH SỬ MÃ ĐƠN (IndexedDB) =====================
   * Mỗi mã đơn = 1 bản ghi gọn (~0,4–0,6 KB): OMS (người gửi, điểm trả, SP, cân nặng), NV, người nhận, COD.
   * Tải lại / xuất mã đã từng gọi → đọc lịch sử, KHÔNG gọi lại API. Chỉ mã mới mới gọi hệ thống.
   * Lưu ở IndexedDB của nhanh.ghn.vn (đọc/ghi từng bản ghi, không phải nạp cả khối như GM storage).
   * Tự dọn: xoá mã không xuất hiện lại sau N ngày (15/20/30, mặc định 30) + trần dung lượng 20 MB.
   */
  const HIST_DB = 'lcbl_history', HIST_ST = 'orders';
  const DAY = 86400000;
  const NV_TTL = Infinity;                  // Mọi dữ liệu đã lấy (NV, người nhận, COD, OMS) dùng lại vĩnh viễn trong lịch sử;
                                            // chỉ gọi lại khi bấm ⟳ trên thẻ hoặc "Làm mới toàn bộ"
  const SNAP_KEY = 'lcbl_snapshot_v1';      // danh sách đơn của lần tải gần nhất → mở lại bảng hiện ngay, 0 request
  const RCV_ERR_TTL = 3600 * 1000;          // receiver-info lỗi (VD đơn khác kho) → 1h sau mới thử lại
  const HIST_MAX_BYTES = 20 * 1024 * 1024;  // trần dung lượng lịch sử
  const HIST_MAX_ROWS = 40000;              // trần số mã
  const GC_EVERY = 6 * 3600 * 1000;         // dọn định kỳ tối đa 6h/lần (chạy khi tải dữ liệu)

  const Hist = {
    _p: null,
    db() {
      return this._p || (this._p = new Promise((res, rej) => {
        const r = indexedDB.open(HIST_DB, 1);
        r.onupgradeneeded = () => {
          const s = r.result.createObjectStore(HIST_ST, { keyPath: 'code' });
          s.createIndex('seen', 'seen'); // lần cuối mã còn nằm trong backlog → căn cứ tự xoá
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      }));
    },
    /** Mở transaction; fn phát lệnh đồng bộ, kết quả trả về khi transaction hoàn tất */
    async tx(mode, fn) {
      const t = (await this.db()).transaction(HIST_ST, mode);
      const done = new Promise((res, rej) => { t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
      const out = fn(t.objectStore(HIST_ST));
      await done;
      return out;
    },
    getMany(codes) {
      const out = new Map();
      return this.tx('readonly', (s) => {
        codes.forEach((c) => { const r = s.get(c); r.onsuccess = () => r.result && out.set(c, r.result); });
        return out;
      });
    },
    putMany(recs) {
      // Bỏ các khoá tạm (bắt đầu bằng "_") trước khi lưu
      const clean = recs.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k[0] !== '_')));
      return clean.length ? this.tx('readwrite', (s) => clean.forEach((r) => s.put(r))) : Promise.resolve();
    },
    purgeBefore(ts) {
      const st = { n: 0 };
      return this.tx('readwrite', (s) => {
        const c = s.index('seen').openCursor(IDBKeyRange.upperBound(ts));
        c.onsuccess = () => { const cur = c.result; if (cur) { cur.delete(); st.n++; cur.continue(); } };
        return st;
      }).then((x) => x.n);
    },
    deleteOldest(count) {
      const st = { n: 0 };
      return this.tx('readwrite', (s) => {
        const c = s.index('seen').openCursor();
        c.onsuccess = () => { const cur = c.result; if (cur && st.n < count) { cur.delete(); st.n++; cur.continue(); } };
        return st;
      }).then((x) => x.n);
    },
    stats() {
      const st = { rows: 0, bytes: 0, oldest: 0 };
      return this.tx('readonly', (s) => {
        const c = s.openCursor();
        c.onsuccess = () => {
          const cur = c.result; if (!cur) return;
          st.rows++;
          st.bytes += JSON.stringify(cur.value).length * 1.2; // ước lượng (tiếng Việt có ký tự nhiều byte)
          if (!st.oldest || cur.value.seen < st.oldest) st.oldest = cur.value.seen;
          cur.continue();
        };
        return st;
      });
    },
    clear() { return this.tx('readwrite', (s) => s.clear()); },
  };

  let histInfo = null; // {rows, bytes, oldest, expired, trimmed, usage, quota}
  /** Dọn lịch sử: xoá mã quá hạn + cắt bớt nếu vượt trần. force = bỏ qua chu kỳ 6h */
  async function histMaintain(force) {
    const last = +localStorage.getItem('lcbl_hist_gc') || 0;
    let expired = 0, trimmed = 0;
    if (force || Date.now() - last > GC_EVERY) {
      localStorage.setItem('lcbl_hist_gc', String(Date.now()));
      expired = await Hist.purgeBefore(Date.now() - cfg.histDays * DAY);
    }
    let st = await Hist.stats();
    if (st.bytes > HIST_MAX_BYTES || st.rows > HIST_MAX_ROWS) {
      // Giữ lại ~80% trần, xoá các mã lâu không xuất hiện nhất
      const keep = Math.floor(Math.min(st.rows * (HIST_MAX_BYTES * 0.8) / st.bytes, HIST_MAX_ROWS * 0.8));
      trimmed = await Hist.deleteOldest(st.rows - keep);
      st = await Hist.stats();
    }
    const est = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => ({})) : {};
    histInfo = { ...st, expired, trimmed, usage: est.usage || 0, quota: est.quota || 0 };
    return histInfo;
  }
  // Dọn cache cũ của bản 1.1–1.3 (GM storage) – đã chuyển sang IndexedDB
  try { GM_deleteValue('trk_cache_v2'); GM_deleteValue('cod_cache'); } catch (e) { /* bỏ qua */ }

  const trimParty = (o) => ({ name: o?.name || '', phone: o?.phone || '', addr: joinAddr(o) });
  const trimOms = (x) => {
    const op = x.operation || {};
    return {
      sender: trimParty(x.picking),   // OMS picking: người gửi / điểm lấy (địa chỉ đầy đủ)
      // OMS delivery: số nhà/đường bị che "***" → chỉ giữ phường / quận / tỉnh của người nhận (hiện tạm khi chưa có TCNB)
      dlvArea: [x.delivery?.wardName, x.delivery?.districtName, x.delivery?.cityName].filter((v) => v && !/\*/.test(v)).join(', '),
      ret: trimParty(x.return),       // OMS return : điểm trả hàng hoàn (địa chỉ đầy đủ)
      weight: op.weight || 0,
      products: (op.items || []).map((i) => i.name).filter(Boolean).join(' | '),
      status: op.status || '',
      action: op.action || '',                                   // DELIVER / RETURN / PICK… → phân loại đơn tra chủ động
      curHub: String((op.items || [])[0]?.current_warehouse_id || ''), // kho đang giữ đơn
    };
  };

  /* ===================== TRA CỨU NỘI BỘ (COD) ===================== */
  const TCNB_API = 'https://fe-online-gateway.ghn.vn/order-tracking/public-api';
  const TCNB_THREADS = 2;          // = tốc độ mặc định của tool "Tra cứu nâng cao" (không bị chặn)
  const TCNB_GAP_MIN = 300, TCNB_GAP_MAX = 450; // khoảng nghỉ ngẫu nhiên giữa 2 request COD (ms)
  const tcnbAuth = () => GM_getValue('tcnb_auth', null);
  let tcnbState = tcnbAuth() ? 'unknown' : 'none'; // none | unknown | ok | expired | nocod | limited

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /*
   * Nhịp toàn cục cho request Tra cứu nội bộ: mỗi request cách request trước một khoảng NGẪU NHIÊN 300–450ms,
   * và không có 2 mã nào dùng cùng khoảng chờ (151 giá trị nguyên 300…450; dùng hết thì xoay vòng bộ mới).
   * Áp dụng chung cho mọi luồng → các request không bao giờ bắn cùng lúc hoặc theo nhịp đều.
   */
  let nextSlot = 0;
  const usedGaps = new Set();
  function uniqueGap() {
    if (usedGaps.size >= TCNB_GAP_MAX - TCNB_GAP_MIN + 1) usedGaps.clear();
    let g;
    do { g = TCNB_GAP_MIN + Math.floor(Math.random() * (TCNB_GAP_MAX - TCNB_GAP_MIN + 1)); } while (usedGaps.has(g));
    usedGaps.add(g);
    return g;
  }
  async function throttle() {
    const now = Date.now();
    nextSlot = Math.max(now, nextSlot) + uniqueGap();
    const wait = nextSlot - now;
    if (wait > 0) await sleep(wait);
  }

  /** Gọi API tracuunoibo qua GM_xmlhttpRequest (khác domain, cần @connect). Tự lùi nhịp khi 429. */
  async function tcnbPost(path, body) {
    const auth = tcnbAuth();
    if (!auth) throw Object.assign(new Error('Chưa cấp quyền Tra cứu nội bộ'), { code: 'NO_TOKEN' });
    {
      await throttle();
      const r = await new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: 'POST', url: TCNB_API + path, data: JSON.stringify(body), timeout: 20000,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', token: auth.token },
          onload: resolve,
          onerror: () => reject(new Error('Không kết nối được fe-online-gateway.ghn.vn')),
          ontimeout: () => reject(new Error('Tra cứu nội bộ quá thời gian')),
        });
      });
      const j = safeJSON(r.responseText);
      const limited = r.status === 429 || /too many requests/i.test(j?.message || r.responseText || '');
      if (limited) {
        // Hạn mức theo tài khoản (đo 04/12: bị chặn > 60s, server không gửi Retry-After).
        // KHÔNG thử lại liên tục – mỗi lần thử đều trừ hạn mức. Ném LIMIT để hàng đợi COD tạm dừng.
        throw Object.assign(new Error('Too many requests'), { code: 'LIMIT' });
      }
      if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Token Tra cứu nội bộ hết hạn / không đủ quyền'), { code: 'AUTH' });
      if (!j) throw new Error('TCNB trả về dữ liệu lỗi (HTTP ' + r.status + ')');
      return j;
    }
  }

  /** fetchTracking: 1 request tracking-logs/đơn → COD + địa chỉ giao (to_address – to_area) */
  async function fetchCOD(orderCode) {
    const j = await tcnbPost('/internal/tracking-logs', { order_code: orderCode, source: 'inside_system' });
    const oi = j?.data?.order_info;
    if (!oi) throw new Error(j?.message || 'Không có order_info');
    const perm = j.data.permission_check_list || {};
    // NVXL nhận điểm: thao tác nhận hàng tại kho lấy (shop gửi tại bưu cục, không có lượt PICK_SUCCESS).
    // Tên/SĐT bị che "***" → chỉ lấy employee_id, tên tra trong danh bạ NV (NAMES)
    const all = (j.data.tracking_logs || []).filter((l) => l.executor?.employee_id)
      .sort((a, b) => String(a.action_at).localeCompare(String(b.action_at)));
    const logs = all.filter((l) => l.action_code === 'PICKED_AT_WAREHOUSE');
    const rv = logs.find((l) => l.status !== 'pick_fail') || logs[0];
    const fl = all[0]; // LOG ĐẦU TIÊN có nhân viên GHN thao tác (nhật ký đầy đủ từ lúc tạo đơn)
    const pickLog = (l, act) => (l ? { id: String(l.executor.employee_id), time: l.action_at || '', hub: String(l.location?.warehouse_id || oi.pick_warehouse_id || ''), act } : null);
    return {
      v: 3,
      cod: oi.cod_amount || 0,
      toAddr: [oi.to_address, oi.to_area].filter(Boolean).join(' – '),
      canCod: perm.get_cod_info !== false,
      recv: pickLog(rv, 'RECEIVE_AT_POINT'),
      firstLog: pickLog(fl, 'FIRST_LOG:' + (fl?.action_code || fl?.status || '')),
    };
  }

  /**
   * COD lấy trên nhanh.ghn.vn (KHÔNG dùng Tra cứu nội bộ):
   *   POST api/lastmile/order/get-collected-amount {orderCode}   (có ký X-Sig, gọi qua hàm request của trang)
   *   → codAmount, senderPayAmount (thu người gửi), receiverPayAmount (thu người nhận), codFailedAmount
   *   Đây là nguồn của dòng "Thu người gửi – Thu người nhận" trên popup tra đơn. ~110–280ms/đơn, không bị giới hạn 429.
   *   Lưu ý: đơn đã chuyển hoàn → hệ thống trả 0 (không còn thu người nhận) → ô COD ẩn.
   */
  async function fetchCodNhanh(req, code) {
    const r = await req('api/lastmile/order/get-collected-amount', { orderCode: code });
    const d = r?.data;
    if (!d) throw new Error(r?.message || 'Không lấy được COD');
    return {
      amt: d.codAmount || 0,            // COD hàng (KHÔNG lấy receiverPayAmount: số này cộng cả phí ship người nhận trả)
      recv: d.receiverPayAmount || 0,
      send: d.senderPayAmount || 0,
      codFail: d.codFailedAmount || 0,
    };
  }

  /** Mở tab tracuunoibo để lấy token (đăng nhập nếu cần), tự đóng sau khi xong */
  function grantTCNB() {
    window.open('https://tracuunoibo.ghn.vn/internal#lcbl-grant', 'lcbl_grant', 'width=900,height=700');
  }
  GM_addValueChangeListener('tcnb_auth', (k, o, n, remote) => {
    if (n && remote) { tcnbState = 'unknown'; renderAuth(); toast && root && toast('Đã cấp quyền Tra cứu nội bộ – đang tải COD…'); if (DATA.length) { codQ.pausedUntil = 0; codQ.enqueue(DATA.map((o) => o.orderCode)); } }
  });

  let HREC = new Map();   // bản ghi lịch sử của lần tải gần nhất (dùng cho "Thử lại COD lỗi")

  /* ===================== HÀNG ĐỢI COD NỀN =====================
   * - Chạy SAU khi thẻ đã hiện → bảng không phải chờ COD.
   * - Ưu tiên mã đang hiển thị trên trang hiện tại (16/25 thẻ), còn lại chạy dần.
   * - Gặp 429: dừng ngay, tự thử lại 1 request thăm dò sau 1 → 2 → 4 → 8 → 10 phút.
   * - Ghi lịch sử theo lô (2s/lần), vẽ lại bảng theo nhịp (≤ 1 lần/0,8s).
   */
  /** Cần gọi tracking-logs: chưa có COD, hoặc đơn trả không có lượt lấy mà bản tra cũ chưa có NVXL nhận điểm */
  // Tra cứu nội bộ chỉ còn cần cho: địa chỉ giao (đơn có người nhận) và NVXL nhận điểm (đơn trả không có lượt lấy)
  const needTrk = (R) => !!R && ((!R.trk && (R._needAddr || R._needRecv || R._needCodT)) || (R._needRecv && R.trk?.v !== 3));
  const codQ = {
    list: [], running: false, pausedUntil: 0, cool: 60000, done: 0, total: 0, timer: null, dirty: [],
    enqueue(codes) {
      const set = new Set(this.list);
      codes.forEach((c) => { const R = HREC.get(c); if (needTrk(R) && !set.has(c)) { this.list.push(c); set.add(c); } });
      this.total = this.done + this.list.length;
      this.run();
    },
    prioritize(codes) { // đưa mã đang xem lên đầu hàng đợi
      const want = new Set(codes);
      this.list.sort((a, b) => (want.has(b) ? 1 : 0) - (want.has(a) ? 1 : 0));
    },
    async run() {
      if (this.running || !tcnbAuth() || !this.list.length) { renderCodBar(); return; }
      if (Date.now() < this.pausedUntil) { this.schedule(); return; }
      this.running = true; renderCodBar();
      const worker = async () => {
        while (this.list.length && Date.now() >= this.pausedUntil) {
          const c = this.list.shift();
          const R = HREC.get(c);
          if (!needTrk(R)) continue;
          try {
            R.trk = await fetchCOD(c); R.trkAt = Date.now(); delete R._trkErr;
            this.done++; this.cool = 60000; tcnbState = 'ok';
            this.dirty.push(R); applyRow(c); this.flushSoon(); renderCodBar();
          } catch (e) {
            this.list.unshift(c); // trả lại hàng đợi
            if (e.code === 'LIMIT') { if (Date.now() >= this.pausedUntil) { this.pausedUntil = Date.now() + this.cool; this.cool = Math.min(this.cool * 2, 600000); } tcnbState = 'limited'; }
            else if (e.code === 'AUTH') { this.pausedUntil = Infinity; tcnbState = 'expired'; }
            else {
              // Lỗi khác (đơn không tồn tại, lỗi dữ liệu…): tối đa 3 lần, quá thì bỏ khỏi hàng đợi
              this.list.shift(); R._fail = (R._fail || 0) + 1; R._trkErr = e.message;
              if (R._fail < 3) this.list.push(c); else this.total--;
              applyRow(c); await sleep(1000);
            }
            break;
          }
        }
      };
      await Promise.all(Array.from({ length: TCNB_THREADS }, worker));
      this.running = false;
      this.flush(); renderCodBar(); renderAuth();
      if (this.list.length && this.pausedUntil !== Infinity) this.schedule();
    },
    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), Math.max(1000, this.pausedUntil - Date.now()));
      renderCodBar();
    },
    flushSoon() { if (!this._f) this._f = setTimeout(() => { this._f = null; this.flush(); }, 2000); },
    flush() { const d = this.dirty.splice(0); if (d.length) Hist.putMany(d).catch(() => {}); },
    reset() { this.list = []; this.done = 0; this.total = 0; this.pausedUntil = 0; clearTimeout(this.timer); },
  };

  /** Cập nhật 1 dòng sau khi có COD, vẽ lại bảng theo nhịp */
  let _rt = null;
  function applyRow(code) {
    const R = HREC.get(code);
    let row = null;
    DATA.forEach((o, i) => { if (o.orderCode === code) DATA[i] = row = { ...buildRow({ orderCode: o.orderCode, hub: o.hub, type: o.type, duration: o.duration, shift: o.shift }, R), manual: o.manual }; });
    if (!row || !root) return;
    const el = [...root.querySelectorAll('.grid .card')].find((c) => c.dataset.oc === code);
    if (el) {
      // Chỉ thay phần thân thẻ, giữ nguyên khung → không mất trạng thái hover, không nháy
      const tmp = document.createElement('div');
      tmp.innerHTML = cardHTML(row, 0);
      const body = tmp.querySelector('.cb');
      el.querySelector('.cb').replaceWith(body);
      el.classList.toggle('od', row.overdue);
      body.querySelector('.money')?.classList.add('flash');
    }
    if (!_rt) _rt = setTimeout(() => { _rt = null; renderStats(); }, 600); // số liệu tổng cập nhật theo nhịp
  }
  let snapAt = 0;         // thời điểm của danh sách đang hiển thị

  /** Lưu danh sách đơn (chỉ mã + ô backlog, ~60 byte/đơn) để mở lại không cần gọi API */
  function saveSnapshot(orders, at) {
    snapAt = at;
    try {
      localStorage.setItem(SNAP_KEY, JSON.stringify({
        at, minH: cfg.minH, hubMode: cfg.hubMode, hubList: cfg.hubList,
        incLC: cfg.incLC, incOD: cfg.incOD,
        o: orders.map((x) => [x.orderCode, x.hub, x.type, x.duration, x.shift || '']),
      }));
    } catch (e) { /* localStorage đầy → bỏ qua, lần sau gọi lại */ }
  }

  /** Dựng bảng từ snapshot + lịch sử: KHÔNG gọi request nào. Trả về false nếu không dùng được */
  async function loadFromSnapshot() {
    const snap = safeJSON(localStorage.getItem(SNAP_KEY));
    if (!snap || !snap.o?.length) return false;
    // Snapshot khác phạm vi/ngưỡng đang chọn → không dùng, tránh hiển thị sai
    if (snap.minH !== cfg.minH || snap.hubMode !== cfg.hubMode || (cfg.hubMode === 'list' && snap.hubList !== cfg.hubList)
      || snap.incLC !== cfg.incLC || snap.incOD !== cfg.incOD) return false;
    const orders = snap.o.filter(([, , type]) => TYPE_META[type]).map(([orderCode, hub, type, duration, shift]) => ({ orderCode, hub, type, duration, shift }));
    const H = await Hist.getMany(orders.map((x) => x.orderCode)).catch(() => new Map());
    if (!H.size) return false;
    orders.forEach((x) => { if (!H.has(x.orderCode)) H.set(x.orderCode, { code: x.orderCode }); });
    HREC = H; snapAt = snap.at;
    DATA = orders.map((x) => buildRow(x, H.get(x.orderCode))).sort((a, b) => b.lo - a.lo || a.nvName.localeCompare(b.nvName));
    DATA = DATA.concat(await manualRowsFromStore());
    return true;
  }

  /** ⟳ trên thẻ: gọi lại OMS + NV + COD của riêng 1 đơn (người nhận chỉ gọi nếu chưa có) */
  async function refreshOne(code) {
    const o = DATA.find((x) => x.orderCode === code);
    if (!o) return;
    const req = await getRequester();
    const R = HREC.get(code) || { code, first: Date.now() };
    const now = Date.now();
    const m = TYPE_META[o.type];
    const [oms, nv] = await Promise.all([
      req('api/core/oms/get-multi', { orderCodes: [code], data: ['operation', 'picking', 'return', 'delivery'] }),
      m.nvSrc === 'dinfo'
        ? req('api/lastmile/delivery/get-delivery-info', { orderCode: code })
        : req('api/lastmile/history/get-order-history', { orderCode: code, paging: { offset: 0, limit: 1000 } }),
    ]);
    if (oms?.data?.[0]) { R.oms = trimOms(oms.data[0]); R.omsAt = now; }
    if (m.nvSrc === 'dinfo') {
      R.nv = nvFromResp(nv);
      R.nvAt = now;
    } else if (nv?.data) { learnNames(nv.data.data); R.hx = parseHx(nv.data.data); R.hxAt = now; }
    if (m.party === 'receiver' && cfg.revealRcv && (!R.rcv || R.rcv.err)) {
      const r = await req('api/lastmile/order/search/receiver-info', { order_code: code });
      R.rcv = r?.data?.receiver_phone ? { name: r.data.receiver_name || '', phone: r.data.receiver_phone } : { err: r?.message || 'Không mở được' };
      R.rcvAt = now;
    }
    if (m.codSrc === 'nhanh') {
      try { R.cod = await fetchCodNhanh(req, code); R.codAt = now; delete R._codErr; } catch (e) { R._codErr = e.message; }
    }
    if (tcnbAuth() && (m.codSrc === 'tcnb' || m.party === 'receiver' || m.nvSrc === 'hx-pick')) { // TCNB: COD đơn trả, địa chỉ giao, NVXL
      try { R.trk = await fetchCOD(code); R.trkAt = now; delete R._trkErr; } catch (e) { R._trkErr = e.message; }
    }
    R.seen = now;
    HREC.set(code, R);
    await Hist.putMany([R]).catch(() => {});
    Object.assign(o, buildRow({ orderCode: o.orderCode, hub: o.hub, type: o.type, duration: o.duration, shift: o.shift }, R));
  }
  let lastStat = null;    // thống kê lần tải: có sẵn / gọi mới

  async function loadData(progress, force) {
    const req = await getRequester();

    // 1) Tổng hợp backlog theo kho (luôn gọi – để biết đơn nào đang tồn)
    let body;
    if (cfg.hubMode === 'all') body = { is_all_hub: true };
    else if (cfg.hubMode === 'list') {
      const ids = cfg.hubList.split(/[\s,;]+/).filter(Boolean);
      if (!ids.length) throw new Error('Chưa nhập danh sách mã kho.');
      body = { hub_ids: ids };
    } else body = { hub_ids: [localStorage.getItem('CURRENT_HUB')] };

    // 1a) Hai báo cáo tổng hợp gọi song song:
    //   - get-backlog-transport-info : luân chuyển giao / trả (ngưỡng cfg.minH)
    //   - get-general-info           : giao / ưu tiên giao / trả quá hạn (ngưỡng OD_MIN_H = 96h)
    progress('Đang lấy tổng hợp backlog…');
    const [info, gen] = await Promise.all([
      cfg.incLC ? req('api/core/oss/v1/report/get-backlog-transport-info', body) : null,
      cfg.incOD ? req('api/core/oss/v1/report/get-general-info', body) : null,
    ]);
    if (cfg.incLC && (!info || info.status !== 'OK')) throw new Error('get-backlog-transport-info: ' + (info?.message || 'lỗi'));
    if (cfg.incOD && (!gen || gen.status !== 'OK')) throw new Error('get-general-info: ' + (gen?.message || 'lỗi'));

    const buckets = [];
    const seenB = new Set();
    const addB = (hub, type, inv, api, minH, shift) => {
      if (!inv || inv.total_order <= 0 || lowerH(inv.duration) < minH || seenB.has(inv.code)) return;
      seenB.add(inv.code);
      buckets.push({ hub, type, duration: inv.duration, code: inv.code, api, shift: shift || '', total: inv.total_order });
    };
    for (const hub of info?.data || []) {
      for (const g of hub.general_infos || []) {
        if (TYPE_META[g.order_type]?.group !== 'LC') continue;
        (g.order_inventories || []).forEach((inv) => addB(hub.hub_id, g.order_type, inv, 'transport', cfg.minH));
      }
    }
    for (const hub of gen?.data || []) {
      for (const g of hub.general_infos || []) {
        if (TYPE_META[g.order_type]?.group !== 'OD') continue;
        // Ưu tiên giao: ô nằm trong deadline_shift_groups (Ca sáng / Trong ngày / Quá hạn ca)
        (g.deadline_shift_groups || []).forEach((sg) =>
          (sg.order_inventories || []).forEach((inv) => addB(hub.hub_id, g.order_type, inv, 'detail', OD_MIN_H, sg.shift)));
        (g.order_inventories || []).forEach((inv) => addB(hub.hub_id, g.order_type, inv, 'detail', OD_MIN_H, (inv.code.split('|')[2] || '').replace(/^\d.*/, '')));
      }
    }
    if (!buckets.length) { lastStat = { total: 0, hit: 0, oms: 0, nv: 0, rcv: 0 }; return []; }

    // 2) Mã đơn theo từng ô (luôn gọi – danh sách thay đổi liên tục)
    const orders = [];
    const seenO = new Set();
    const st0 = {};
    // Cache danh sách mã theo ô: số đơn của ô không đổi và lấy chưa quá 10 phút → dùng lại, không gọi API
    const BKEY = 'lcbl_bucket_cache_v1', BTTL = 10 * 60 * 1000;
    const bc = safeJSON(localStorage.getItem(BKEY)) || {};
    let reused = 0;
    await pool(buckets, CONCURRENCY, async (b) => {
      let list;
      const hit = bc[b.code];
      if (!force && hit && hit.total === b.total && Date.now() - hit.at < BTTL) { list = hit.codes; reused++; }
      else {
        const url = b.api === 'transport' ? 'api/core/oss/v1/report/get-backlog-transport-detail-by-code' : 'api/core/oss/v1/report/get-detail-by-code';
        const r = await req(url, { code: b.code });
        list = r?.data?.order_codes || [];
        bc[b.code] = { total: b.total, codes: list, at: Date.now() };
      }
      list.forEach((oc) => orders.push({ orderCode: oc, hub: b.hub, type: b.type, duration: b.duration, shift: b.shift }));
    }, (d, t) => progress(`Lấy mã đơn: ${d}/${t} ô`));
    // Chỉ giữ cache của các ô còn tồn tại (tránh phình localStorage)
    try { localStorage.setItem(BKEY, JSON.stringify(Object.fromEntries(buckets.filter((b) => bc[b.code]).map((b) => [b.code, bc[b.code]])))); } catch (e) { /* đầy */ }
    st0.reusedBuckets = reused;
    // 1 đơn có thể nằm ở cả "Giao" và "Ưu tiên giao" → giữ bản ưu tiên giao
    const rank = { DELIVER_PRIORITY: 0, DELIVER: 1, RETURN: 2, TRANSPORT_DELIVERY: 3, TRANSPORT_RETURN: 4 };
    orders.sort((a, b) => rank[a.type] - rank[b.type]);
    const uniq = orders.filter((o) => !seenO.has(o.orderCode + '|' + TYPE_META[o.type].group) && seenO.add(o.orderCode + '|' + TYPE_META[o.type].group));
    orders.length = 0; orders.push(...uniq);

    const rows = await enrich(orders, progress, force);
    saveSnapshot(orders, Date.now());
    return rows;
  }

  /**
   * Tra chi tiết + ghép thẻ cho 1 danh sách đơn (dùng chung cho backlog và "🔎 Tra mã").
   * Mã đã có trong lịch sử → dùng lại; chỉ mã mới / thiếu dữ liệu mới gọi API. Kết quả luôn được lưu lịch sử.
   */
  async function enrich(orders, progress, force, preH) {
    const req = await getRequester();
    // 3) Đọc lịch sử: mã đã từng gọi → dùng lại
    const now = Date.now();
    const codes = [...new Set(orders.map((o) => o.orderCode))];
    // Loại đơn của từng mã → quyết định cần gọi API nào
    const typesOf = new Map();
    orders.forEach((o) => { if (!typesOf.has(o.orderCode)) typesOf.set(o.orderCode, new Set()); typesOf.get(o.orderCode).add(o.type); });
    const needs = (c, test) => [...typesOf.get(c)].some((t) => test(TYPE_META[t]));
    progress('Đọc lịch sử mã đơn…');
    const H = preH || await Hist.getMany(codes).catch(() => new Map());
    const rec = (c) => { let r = H.get(c); if (!r) { r = { code: c, first: now }; H.set(c, r); } return r; };
    codes.forEach(rec);
    if (force) H.forEach((r) => { delete r.oms; delete r.nv; delete r.hx; delete r.trk; delete r.cod; }); // giữ rcv: tránh ghi log xem SĐT lặp lại
    const st = { total: codes.length, oms: 0, nv: 0, hx: 0, rcv: 0 };

    // 3a) OMS – chỉ mã chưa có trong lịch sử; các lô 40 mã chạy song song
    const needOms = codes.filter((c) => !H.get(c).oms);
    const omsBatches = [];
    for (let i = 0; i < needOms.length; i += OMS_BATCH) omsBatches.push(needOms.slice(i, i + OMS_BATCH));
    const taskOms = pool(omsBatches, 4, async (batch) => {
      const r = await req('api/core/oms/get-multi', { orderCodes: batch, data: ['operation', 'picking', 'return', 'delivery'] });
      (r?.data || []).forEach((x) => { const R = rec(x.orderCode); R.oms = trimOms(x); R.omsAt = now; });
      st.oms += batch.length;
    }, (d, t) => progress(`OMS (mã mới): lô ${d}/${t}`));

    // 4) NV (X-Sig) và người nhận – chạy SONG SONG với OMS, chỉ mã chưa có trong lịch sử
    const taskNv = (async () => {
      // Chỉ đơn luân chuyển dùng delivery-info (lượt cuối PICK / DELIVER)
      const needNv = codes.filter((c) => needs(c, (m) => m.nvSrc === 'dinfo') && nvNeedsFetch(H.get(c), now));
      await pool(needNv, CONCURRENCY, async (c) => {
        const r = await req('api/lastmile/delivery/get-delivery-info', { orderCode: c });
        Object.assign(rec(c), { nv: nvFromResp(r), nvAt: Date.now() });
        st.nv++;
      }, (d, t) => progress(`Tra NVPTTT (mã mới): ${d}/${t}`));
    })();
    const taskRcv = (async () => {
      // 4b) Người nhận (LC trả, Giao, Ưu tiên giao): tên + SĐT chỉ có ở receiver-info – mỗi mã chỉ mở 1 lần (API ghi log)
      if (cfg.revealRcv) {
        const curHub = String(localStorage.getItem('CURRENT_HUB') || '');
        const hubOf = new Map(orders.map((o) => [o.orderCode, String(o.hub)]));
        const needRcv = codes.filter((c) => {
          if (!needs(c, (m) => m.party === 'receiver')) return false;
          if (curHub && hubOf.get(c) !== curHub) return false; // đơn kho khác: API trả "không thuộc kho" → không gọi
          const R = H.get(c);
          return !R.rcv || (R.rcv.err && now - (R.rcvAt || 0) > RCV_ERR_TTL);
        });
        await pool(needRcv, CONCURRENCY, async (c) => {
          const r = await req('api/lastmile/order/search/receiver-info', { order_code: c });
          Object.assign(rec(c), {
            rcv: r?.data?.receiver_phone ? { name: r.data.receiver_name || '', phone: r.data.receiver_phone } : { err: r?.message || 'Không mở được' },
            rcvAt: Date.now(),
          });
          st.rcv++;
        }, (d, t) => progress(`Mở SĐT người nhận (mã mới): ${d}/${t}`));
      }
    })();
    // 4d) Lịch sử đơn (Giao / Ưu tiên giao / Trả ≥96h): NV giao trước đó, NV lấy thành công, NV thao tác nhiều nhất
    //     1 request/đơn, xem được thao tác ở mọi kho; lưu lịch sử, lần sau không gọi lại
    const taskHx = (async () => {
      const needHx = codes.filter((c) => {
        if (!needs(c, (m) => m.nvSrc !== 'dinfo')) return false;
        const hx = H.get(c).hx;
        return !hx || (needs(c, (m) => m.nvSrc === 'hx-pick') && !hx.pick && hx.v !== 2);
      });
      await pool(needHx, CONCURRENCY, async (c) => {
        const r = await req('api/lastmile/history/get-order-history', { orderCode: c, paging: { offset: 0, limit: 1000 } });
        if (!r?.data) return; // lỗi → không lưu, lần sau thử lại
        learnNames(r.data.data);
        Object.assign(rec(c), { hx: parseHx(r.data.data), hxAt: Date.now() });
        st.hx++;
      }, (d, t) => progress(`Lịch sử đơn quá hạn (mã mới): ${d}/${t}`));
    })();
    // 4e) COD trên nhanh.ghn.vn – chỉ mã chưa có trong lịch sử
    const taskCod = (async () => {
      const needCod = codes.filter((c) => needs(c, (m) => m.codSrc === 'nhanh') && !H.get(c).cod); // đơn trả không gọi
      await pool(needCod, CONCURRENCY, async (c) => {
        const R = rec(c);
        try { R.cod = await fetchCodNhanh(req, c); R.codAt = Date.now(); delete R._codErr; st.cod = (st.cod || 0) + 1; }
        catch (e) { R._codErr = e.message; } // lỗi không lưu lịch sử, lần sau gọi lại
      }, (d, t) => progress(`COD (mã mới): ${d}/${t}`));
    })();
    await Promise.all([taskOms, taskNv, taskRcv, taskHx, taskCod]); // 5 nhóm API chạy cùng lúc

    // 4c) COD KHÔNG chặn hiển thị: đưa vào hàng đợi nền (codQueue) sau khi thẻ đã hiện
    if (!tcnbAuth()) tcnbState = 'none';

    // 4d) Ghi lịch sử: cập nhật "seen" cho mọi mã còn tồn (mốc tự xoá), 1 transaction duy nhất
    codes.forEach((c) => { H.get(c).seen = now; });
    await Hist.putMany(codes.map((c) => H.get(c))).catch((e) => console.warn('[LCBL] lưu lịch sử lỗi', e));
    H.forEach((v, k) => HREC.set(k, v)); // gộp (không thay) → giữ cả bản ghi của mã tra chủ động
    lastStat = st;
    histMaintain(false).then(() => renderHist()).catch(() => {});

    // 5) Ghép dữ liệu từ bản ghi lịch sử
    return orders.map((o) => buildRow(o, H.get(o.orderCode))).sort((a, b) => b.lo - a.lo || a.nvName.localeCompare(b.nvName));
  }

  /** delivery-info → bản ghi NV. Không có driverId → ghi err để tra lại sau, KHÔNG coi là "đã có" */
  const NV_EMPTY_TTL = 30 * 60 * 1000;
  function nvFromResp(r) {
    const d = r?.data;
    if (!d || !d.driverId) return { id: '', err: r?.message && !/thành công/i.test(r.message) ? r.message : 'Chưa có lượt giao/lấy' };
    return { id: String(d.driverId), name: d.driverName || '', phone: d.driverPhone || '', type: d.type || '', time: d.finishedAt || d.startedAt || '' };
  }
  /** Cần tra NV: chưa có; hoặc rỗng do bản cũ lưu lỗi (không có err) → tra ngay; hoặc rỗng có err quá 30 phút */
  const nvNeedsFetch = (R, now) => !R.nv || (!R.nv.id && (!R.nv.err || now - (R.nvAt || 0) > NV_EMPTY_TTL));

  /* ===================== ⬆ KIỂM TRA CẬP NHẬT =====================
   * Đọc @version của bản trên GitHub (raw, chống cache bằng ?t=) và so với bản đang chạy (GM_info).
   * Tự kiểm tra khi mở bảng, tối đa 1 lần/giờ; bấm số phiên bản để kiểm tra ngay.
   * Bấm "⬆ Cập nhật" → mở link .user.js → Tampermonkey hiện trang Cập nhật (ghi đè, giữ dữ liệu).
   */
  const UPDATE_URL = 'https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-backlog-luan-chuyen.user.js';
  const UPD_KEY = 'lcbl_update_v1';
  const UPD_EVERY = 3600 * 1000;
  const curVersion = () => { try { return GM_info.script.version; } catch (e) { return '0'; } };
  /** So sánh phiên bản dạng 1.9.10 > 1.9.4 */
  const verCmp = (a, b) => {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
    return 0;
  };
  let updInfo = safeJSON(localStorage.getItem(UPD_KEY)) || null; // {latest, at}
  function checkUpdate(force) {
    if (!force && updInfo && Date.now() - updInfo.at < UPD_EVERY) { renderUpdate(); return Promise.resolve(updInfo); }
    renderUpdate('checking');
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'GET', url: UPDATE_URL + '?t=' + Date.now(), timeout: 15000,
        headers: { 'Cache-Control': 'no-cache' },
        onload: (r) => {
          const m = /@version\s+([\d.]+)/.exec(r.responseText || '');
          if (r.status === 200 && m) { updInfo = { latest: m[1], at: Date.now() }; try { localStorage.setItem(UPD_KEY, JSON.stringify(updInfo)); } catch (e) { /* đầy */ } }
          renderUpdate(r.status === 200 && m ? '' : 'error'); resolve(updInfo);
        },
        onerror: () => { renderUpdate('error'); resolve(updInfo); },
        ontimeout: () => { renderUpdate('error'); resolve(updInfo); },
      });
    });
  }
  /** Vẽ số phiên bản + nút cập nhật trên thanh công cụ */
  function renderUpdate(state) {
    if (!root) return;
    const v = root.querySelector('[data-a="ver"]'), b = root.querySelector('[data-a="upd"]');
    const cur = curVersion(), latest = updInfo?.latest;
    const newer = latest && verCmp(latest, cur) > 0;
    v.textContent = state === 'checking' ? `v${cur} · đang kiểm tra…` : state === 'error' ? `v${cur} · lỗi kiểm tra – bấm thử lại`
      : newer ? `v${cur}` : `v${cur} · mới nhất ✓`;
    v.title = updInfo ? `Kiểm tra lúc ${new Date(updInfo.at).toLocaleTimeString('vi-VN')} – bấm để kiểm tra lại` : 'Bấm để kiểm tra cập nhật';
    b.style.display = newer ? '' : 'none';
    b.textContent = `⬆ Cập nhật v${latest || ''}`;
  }
  function doUpdate() {
    // Mở link .user.js → Tampermonkey chặn lại và hiện trang Cập nhật (cùng @name/@namespace → ghi đè bản cũ)
    window.open(UPDATE_URL, '_blank');
    toast('Đã mở trang cập nhật – bấm "Cập nhật / Update" trong Tampermonkey rồi tải lại trang');
  }

  /* ===================== 🔎 TRA MÃ CHỦ ĐỘNG =====================
   * Người dùng dán mã đơn → tra như đơn backlog (OMS, NV, người nhận, COD, lịch sử đơn) và LƯU LẠI:
   *  - Dữ liệu từng mã vào lịch sử IndexedDB (tra lại mã cũ → 0 request).
   *  - Danh sách mã đã tra (localStorage) → mở bảng lần sau vẫn thấy tab "🔎 Tra mã".
   *  Danh sách tự bỏ mã quá số ngày lưu lịch sử (15/20/30 ngày, cùng thiết lập ở 🗑).
   */
  const MAN_KEY = 'lcbl_manual_v1';
  const MAN_MAX = 3000;
  const manLoad = () => (safeJSON(localStorage.getItem(MAN_KEY)) || []).filter((x) => x && x.c && Date.now() - x.at < cfg.histDays * DAY);
  const manSave = (list) => { try { localStorage.setItem(MAN_KEY, JSON.stringify(list.slice(-MAN_MAX))); } catch (e) { /* đầy */ } };

  /** Tách mã đơn từ chuỗi dán vào: mỗi dòng / dấu phẩy / khoảng trắng; bỏ trùng, viết hoa */
  function parseCodes(text) {
    return [...new Set(String(text || '').toUpperCase().split(/[\s,;|]+/).map((x) => x.trim()).filter((x) => /^[A-Z0-9_\-]{6,30}$/.test(x)))];
  }

  /** Phân loại đơn tra chủ động theo luồng OMS */
  /*
   * Phân loại đơn tra chủ động (theo common-info: kho hiện tại / kho giao / kho trả + chiều đi của OMS):
   *   chiều TRẢ : đang ở kho trả  → "tại kho trả" (người gửi + NV lấy thành công)
   *               chưa về kho trả → "LC trả"      (người nhận + Trả về + NV giao cuối)
   *   chiều GIAO: đang ở kho giao → "tại kho giao" (người nhận + NV giao trước đó)
   *               chưa tới kho giao → "LC giao"   (người gửi + NV lấy thành công)
   *   VD 05/12: 8 mã action RETURN, status STORING, đang ở kho giao 22796000 → LC trả (bản 2.1 xếp nhầm "trả tại kho trả")
   */
  const isReturnFlow = (oms) => /RETURN/i.test(oms?.action || '') || /RETURN/i.test(oms?.status || '');
  function manType(R) {
    const ret = isReturnFlow(R.oms);
    const ci = R.ci;
    const cur = ci?.cur || R.oms?.curHub || '';
    if (ret) return ci && cur && ci.ret && cur === ci.ret ? 'MANUAL_RETURN' : 'MANUAL_TRANSPORT_RETURN';
    return ci && cur && ci.dlv && cur === ci.dlv ? 'MANUAL_DELIVER' : 'MANUAL_TRANSPORT_DELIVERY';
  }
  const manHub = (R) => R.ci?.cur || R.oms?.curHub || '';

  /**
   * Tra danh sách mã: OMS trước (để biết luồng giao/trả + kho đang giữ), rồi enrich() như đơn backlog.
   * Trả về { rows, notFound }.
   */
  async function lookupCodes(codes, progress, force) {
    const req = await getRequester();
    const now = Date.now();
    progress(`Đọc lịch sử ${codes.length} mã…`);
    const H = await Hist.getMany(codes).catch(() => new Map());
    // OMS: mã chưa có, hoặc bản cũ chưa có trường action (bản < 2.0) → gọi lô 40 mã
    const need = codes.filter((c) => force || !H.get(c)?.oms || H.get(c).oms.action === undefined);
    const batches = [];
    for (let i = 0; i < need.length; i += OMS_BATCH) batches.push(need.slice(i, i + OMS_BATCH));
    await pool(batches, 4, async (b) => {
      const r = await req('api/core/oms/get-multi', { orderCodes: b, data: ['operation', 'picking', 'return', 'delivery'] });
      (r?.data || []).forEach((x) => {
        const R = H.get(x.orderCode) || { code: x.orderCode, first: now };
        R.oms = trimOms(x); R.omsAt = now; H.set(x.orderCode, R);
      });
    }, (d, t) => progress(`OMS: lô ${d}/${t}`));
    const notFound = codes.filter((c) => !H.get(c)?.oms);
    const ok = codes.filter((c) => H.get(c)?.oms);
    // common-info: kho hiện tại / lấy / giao / trả → phân loại đúng LC giao / LC trả / tại kho giao / tại kho trả
    const needCi = ok.filter((c) => force || !H.get(c).ci);
    await pool(needCi, CONCURRENCY, async (c) => {
      const r = await req('api/lastmile/v2/order/search/common-info', { order_code: c });
      const d = r?.data;
      if (d) Object.assign(H.get(c), { ci: { cur: String(d.currentId || ''), pick: String(d.pickId || ''), dlv: String(d.deliverId || ''), ret: String(d.returnId || '') }, ciAt: now });
    }, (d, t) => progress(`Kho giao / kho trả: ${d}/${t}`));
    const orders = ok.map((c) => ({ orderCode: c, hub: manHub(H.get(c)), type: manType(H.get(c)), duration: '', shift: '', manual: true }));
    const rows = orders.length ? await enrich(orders, progress, false, H) : [];
    return { rows: rows.map((r) => ({ ...r, manual: true })), notFound };
  }

  /** Dựng lại thẻ "Tra mã" từ danh sách đã lưu + lịch sử (0 request) */
  async function manualRowsFromStore() {
    const list = manLoad();
    if (!list.length) return [];
    const H = await Hist.getMany(list.map((x) => x.c)).catch(() => new Map());
    const rows = [];
    list.slice().reverse().forEach((x) => { // mã tra gần nhất lên đầu
      const R = H.get(x.c);
      if (!R?.oms) return;
      HREC.set(x.c, R);
      rows.push({ ...buildRow({ orderCode: x.c, hub: manHub(R), type: manType(R), duration: '', shift: '' }, R), manual: true });
      if (!R.ci) manStale.add(x.c); // tra bằng bản < 2.1.1: chưa có kho giao/trả → bổ sung ngầm
    });
    if (manStale.size) setTimeout(fixManualStale, 300);
    return rows;
  }
  const manStale = new Set();
  /** Bổ sung kho giao/trả + NV cho mã tra bằng bản cũ (mỗi mã 1 lần), rồi vẽ lại thẻ */
  async function fixManualStale() {
    if (busy || !manStale.size) { if (manStale.size) setTimeout(fixManualStale, 2000); return; }
    const codes = [...manStale]; manStale.clear();
    busy = true;
    try {
      const { rows } = await lookupCodes(codes, () => {});
      const set = new Set(rows.map((r) => r.orderCode));
      DATA = DATA.filter((o) => !(o.manual && set.has(o.orderCode))).concat(rows);
      renderNVSelect(); render();
      codQ.enqueue([...set]);
    } catch (e) { /* lần mở sau thử lại */ } finally { busy = false; }
  }

  /** Trạng thái vận hành tiếng Việt (ghép chiều giao/trả như popup hệ thống: "Lưu kho trả", "Lưu kho giao"…) */
  const STATUS_VI = {
    READY_TO_PICK: 'Chờ lấy', PICKING: 'Đang lấy', PICKED: 'Đã lấy', CANCEL: 'Đã huỷ', MONEY_COLLECT_PICKING: 'Đang lấy',
    TRANSPORTING: 'Đang luân chuyển', SORTING: 'Đang phân loại', DELIVERING: 'Đang giao', MONEY_COLLECT_DELIVERING: 'Đang giao',
    DELIVERED: 'Giao thành công', DELIVERY_FAIL: 'Giao thất bại', WAITING_TO_RETURN: 'Chờ chuyển hoàn', RETURN: 'Trả hàng',
    RETURN_TRANSPORTING: 'Đang luân chuyển trả', RETURN_SORTING: 'Đang phân loại trả', RETURNING: 'Đang trả', RETURN_FAIL: 'Trả thất bại',
    RETURNED: 'Đã trả', EXCEPTION: 'Ngoại lệ', DAMAGE: 'Hư hỏng', LOST: 'Thất lạc',
  };
  function statusVi(oms, retHint) {
    const st = String(oms?.status || '').toUpperCase();
    if (!st) return '';
    const dir = (retHint || isReturnFlow(oms)) ? 'trả' : /PICK/i.test(oms?.action || '') ? 'lấy' : 'giao';
    if (st === 'STORING') return `Lưu kho ${dir}`;
    if (st === 'TRANSPORTING') return `Đang luân chuyển ${dir}`;
    return STATUS_VI[st] || st;
  }

  /** Dựng 1 dòng hiển thị từ thông tin ô backlog + bản ghi lịch sử */
  function buildRow(o, R) {
    const m = TYPE_META[o.type];
    const oms = R.oms || { sender: {}, ret: {} };
    const rcv = (R.rcv && !R.rcv.err) ? R.rcv : {};
    const trk = R.trk;
    if (m.party === 'receiver') R._needAddr = true;  // cần to_address – to_area từ Tra cứu nội bộ
    if (m.codSrc === 'tcnb') R._needCodT = true;      // đơn trả: COD gốc từ Tra cứu nội bộ
    // COD: đơn giao → nhanh.ghn.vn | đơn trả → Tra cứu nội bộ (cùng response với địa chỉ / NVXL, không tốn thêm request)
    const tcnbCod = trk ? { amt: trk.canCod === false ? 0 : (trk.cod || 0), via: 'tcnb' } : null;
    let codRec = null, codWaitT = false;
    if (m.codSrc === 'tcnb') { codRec = tcnbCod; codWaitT = !trk; }
    else if (R.cod) {
      if (R.cod.amt === 0 && m.codFallback) { // LC giao: nhanh ra 0 → lấy COD gốc từ Tra cứu nội bộ
        R._needCodT = true;
        codRec = tcnbCod; codWaitT = !trk;
      } else codRec = { amt: R.cod.amt, via: 'nhanh' };
    }
    // Địa chỉ người nhận: đầy đủ từ Tra cứu nội bộ (to_address – to_area); chưa có → tạm phường/quận/tỉnh từ OMS
    const retFlow = /RETURN/.test(o.type);
    const rcvFull = trk?.toAddr || '';
    const rcvAddr = rcvFull || oms.dlvArea || '';
    const rcvPartial = !rcvFull && !!oms.dlvArea;
    // Đơn chiều trả: luôn cần địa chỉ người nhận để NV giao cuối biết đơn thiếu ở điểm nào
    if (retFlow) R._needAddr = true;
    // Bên liên hệ: người gửi (OMS picking) hoặc người nhận (receiver-info + địa chỉ người nhận)
    const party = m.party === 'sender' ? oms.sender : { name: rcv.name, phone: rcv.phone, addr: rcvAddr };
    // NV chịu trách nhiệm theo nguồn của từng loại đơn
    let nv = {};
    let nvRole = m.nvRole, nvMissing = false;
    if (m.nvSrc === 'dinfo') { nv = R.nv || {}; if (!nv.id) nvMissing = true; }
    else if (R.hx) {
      const x = m.nvSrc === 'hx-pick' ? R.hx.pick : R.hx.dlv;
      if (x) nv = { id: x.id, name: x.name, phone: '', type: x.act, time: x.time, hub: x.hub };
      else if (m.nvSrc === 'hx-pick') {
        // Không có lượt lấy thành công (shop gửi tại bưu cục) → NVXL nhận điểm, theo thứ tự:
        //   1) Tra cứu nội bộ: PICKED_AT_WAREHOUSE (nhận hàng tại điểm)
        //   2) Tra cứu nội bộ: LOG ĐẦU TIÊN có NV thao tác (nhật ký đầy đủ từ lúc tạo đơn)
        //   3) Dự phòng khi chưa có quyền TCNB: log đầu tiên trong lịch sử lastmile (có thể ở kho khác – ghi rõ kho)
        //   Lưu ý: lịch sử lastmile KHÔNG ghi bước nhận tại bưu cục, nên log đầu của nó thường là NV ở kho giao.
        nvRole = 'NVXL nhận điểm';
        R._needRecv = true;
        const x = (trk?.v === 3 && (trk.recv || trk.firstLog)) || null;
        const f = R.hx.first;
        if (x) nv = { id: x.id, name: nameOf(x.id), phone: '', type: x.act, time: x.time, hub: x.hub };
        else if (trk?.v === 3 || !tcnbAuth()) {
          if (f) nv = { id: f.id, name: f.name, phone: '', type: 'LM_FIRST:' + f.act, time: f.time, hub: f.hub, weak: true };
          else nvMissing = true;
        } else nvMissing = true; // đang chờ Tra cứu nội bộ
      } else nvMissing = true;
    }
    const lo = lowerH(o.duration);
    const overdue = lo >= m.ms;
    const penalty = overdue ? m.penalty : 0;
    const cod = codRec ? codRec.amt : 0;
    return {
      ...o,
      lo,
      overdue,
      partyLabel: m.party === 'sender' ? 'Người gửi' : 'Người nhận',
      partyName: party.name || '',
      partyPhone: party.phone || '',
      partyAddr: party.addr || '',
      retFlow,
      rcvName: rcv.name || '', rcvPhone: rcv.phone || '',
      rcvAddr, rcvPartial,
      retName: m.showRet ? oms.ret.name || '' : '',
      retPhone: m.showRet ? oms.ret.phone || '' : '',
      retAddr: m.showRet ? oms.ret.addr || '' : '',
      weight: oms.weight || 0,
      products: oms.products || '',
      status: statusVi(oms, /RETURN/.test(o.type)),
      nvId: nv.id || '',
      nvName: nv.name || '',
      nvPhone: nv.phone || '',
      nvType: nv.type || '',
      nvTime: nv.time || '',
      nvHub: nv.hub || '',
      nvRole,
      nvErr: m.nvSrc === 'dinfo' ? (R.nv?.err || (R.nv && !R.nv.id ? 'Chưa lấy được NV' : '')) : '',
      nvMissing, // đã đọc lịch sử nhưng không có lượt tương ứng
      nvPending: nvMissing && nvRole === 'NVXL nhận điểm' && (!trk || trk.v !== 3), // đang chờ Tra cứu nội bộ
      nvWeak: !!nv.weak, // nguồn dự phòng (log lastmile) – cần kiểm tra lại
      nvMismatch: m.nvSrc === 'dinfo' && !!nv.type && nv.type !== m.expected,
      topNv: m.group === 'OD' && R.hx?.top ? R.hx.top : null, // NVPTTT thao tác nhiều nhất (căn cứ phạt mới)
      // Phạt + COD: phạt khi đã qua mốc (H48 LC / H96 giao-trả); COD = 0 thì ẩn ô COD
      hasCod: !!codRec,
      hasTrk: !!trk,
      cod,
      codSrc: m.codSrc,
      codWaitT,
      codErr: codWaitT ? (R._trkErr || '') : (codRec?.via === 'tcnb' ? (trk.canCod === false ? 'Tài khoản không có quyền xem COD' : '') : (R._codErr || '')),
      trkErr: R._trkErr || '',
      penalty,
      total: penalty + cod,
    };
  }

  /* Danh bạ NV (mã → tên): học từ mọi lịch sử đơn đã tra (NVXL có thao tác nhận kho, gán chuyến…) */
  const NAMES_KEY = 'lcbl_names_v1';
  const NAMES = new Map(Object.entries(safeJSON(localStorage.getItem(NAMES_KEY)) || {}));
  let _nt = null;
  function learnNames(hs) {
    let added = false;
    (hs || []).forEach((e) => {
      if (e.createdById && e.createdByName && e.createdById !== '8888' && NAMES.get(String(e.createdById)) !== e.createdByName) {
        NAMES.set(String(e.createdById), e.createdByName); added = true;
      }
    });
    if (added && !_nt) _nt = setTimeout(() => { _nt = null; try { localStorage.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(NAMES))); } catch (e) { /* đầy */ } }, 1000);
  }
  const nameOf = (id) => NAMES.get(String(id)) || '';

  /** Lịch sử đơn → NV giao gần nhất, NV lấy thành công, NV thao tác nhiều nhất (đếm thao tác trong chuyến) */
  function parseHx(hs) {
    const ui = (hs || []).filter((e) => e.historyType === 'UPDATE_ITEM')
      .map((e) => ({ act: (safeJSON(e.data) || {}).action || '', id: e.createdById, name: e.createdByName, time: e.createdTime, hub: e.hubId }))
      .sort((a, b) => String(b.time).localeCompare(String(a.time)));
    const pk = (x) => (x ? { id: x.id || '', name: x.name || '', act: x.act, time: x.time, hub: x.hub } : null);
    const cnt = new Map();
    (hs || []).forEach((e) => {
      if (!e.tripCode || !e.createdById || e.createdById === '8888') return; // bỏ thao tác hệ thống / ngoài chuyến
      const c = cnt.get(e.createdById) || { id: e.createdById, name: e.createdByName || '', n: 0 };
      c.n++; cnt.set(e.createdById, c);
    });
    // Log đầu tiên có người thao tác thật (bỏ hệ thống 8888) – dùng khi không có lượt lấy thành công
    const first = (hs || []).filter((e) => e.createdById && e.createdById !== '8888')
      .sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)))[0];
    return {
      v: 2,
      dlv: pk(ui.find((x) => /^DELIVER/.test(x.act))),      // DELIVER_FAIL / DELIVER_SUCCESS gần nhất
      pick: pk(ui.find((x) => x.act === 'PICK_SUCCESS')),     // lượt lấy thành công
      first: first ? { id: first.createdById, name: first.createdByName || '', act: first.historyType, time: first.createdTime, hub: first.hubId } : null,
      top: [...cnt.values()].sort((a, b) => b.n - a.n)[0] || null,
    };
  }

  /** Tên NV hiển thị: tên → mã NV (chưa có trong danh bạ) → trạng thái chờ / không có */
  function nvText(o) {
    if (o.nvName) return o.nvName;
    if (o.nvId) return `Mã NV ${o.nvId}`;
    if (o.nvPending) return tcnbAuth() ? 'Đang tra NVXL nhận điểm…' : 'Cần cấp quyền Tra cứu nội bộ';
    if (o.nvMissing && o.nvErr) return o.nvErr + ' – bấm ⟳';
    if (o.nvMissing) return 'Không có lượt trong lịch sử';
    return 'Chưa xác định';
  }

  /* ===================== NỘI DUNG COPY ===================== */
  function msgOf(o) {
    const m = TYPE_META[o.type];
    const state = o.overdue
      ? `ĐÃ QUA mốc H${m.ms} – lên phiếu, phạt ${money(m.penalty)}/đơn`
      : `Sắp chạm mốc H${m.ms} – xử lý ngay để tránh phạt ${money(m.penalty)}`;
    const minH = m.group === 'LC' ? cfg.minH : OD_MIN_H;
    const isMan = m.group === 'MAN';
    return [
      isMan ? `🔎 [${m.short}] ${o.orderCode}` : `🚚 [${m.short} ≥${minH}h${o.shift ? ' · ' + (SHIFT_LABEL[o.shift] || o.shift) : ''}] ${o.orderCode}`,
      isMan ? `📌 Trạng thái: ${o.status || '—'}` : `⏱ Tồn: ${durLabel(o.duration)} · ${state}`,
      `👤 ${o.partyLabel}: ${o.partyName || '—'} – ${o.partyPhone || '—'}`,
      m.party === 'receiver'
        ? `📍 ${o.retFlow ? 'Địa chỉ người nhận (nơi giao cuối)' : 'Giao tới'}: ${o.rcvAddr || '—'}`
        : `📍 ${o.partyAddr || '—'}`,
      o.retFlow && m.party === 'sender' ? `📍 Địa chỉ người nhận (nơi giao cuối): ${o.rcvName ? o.rcvName + ' – ' + (o.rcvPhone || '—') + ' · ' : ''}${o.rcvAddr || '—'}` : '',
      m.showRet && (o.retName || o.retAddr) ? `↩ Trả về: ${o.retName || '—'} – ${o.retPhone || '—'} · ${o.retAddr || '—'}` : '',
      `📦 ${o.products || '—'}${o.type !== 'TRANSPORT_DELIVERY' && o.weight ? ` · ${kg(o.weight)}` : ''}`,
      isMan ? (o.cod ? `💰 COD: ${money(o.cod)}` : '')
        : o.cod ? `💰 COD: ${money(o.cod)} · Phạt: ${money(o.penalty)} · Phạt + COD: ${money(o.total)}` : `💰 Phạt: ${money(o.penalty)}`,
      `🧑‍🔧 ${o.nvRole}: ${nvText(o)}${o.nvId && o.nvName ? ` (${o.nvId})` : ''}`,
      o.topNv && o.topNv.id !== o.nvId ? `📌 NVPTTT thao tác nhiều nhất: ${o.topNv.name} (${o.topNv.id}) – ${o.topNv.n} thao tác` : '',
      isMan ? '' : m.group === 'LC' ? `👉 Đề nghị xử lý luân chuyển & phản hồi trong ca.` : `👉 Đề nghị xử lý ${m.party === 'sender' ? 'trả hàng' : 'giao hàng'} & phản hồi trong ca.`,
    ].filter(Boolean).join('\n');
  }

  function msgByNV(list) {
    const groups = new Map();
    list.forEach((o) => { const k = o.nvId ? `${o.nvName || 'Mã NV'} (${o.nvId})` : 'Chưa xác định NV'; (groups.get(k) || groups.set(k, []).get(k)).push(o); });
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([k, arr]) =>
      `===== ${k} – ${arr.length} đơn (${arr.filter((x) => x.overdue).length} quá mốc) · COD ${money(arr.reduce((s, x) => s + x.cod, 0))} · Phạt ${money(arr.reduce((s, x) => s + x.penalty, 0))} · Phạt + COD ${money(arr.reduce((s, x) => s + x.total, 0))} =====\n` +
      arr.map((o) => `• ${o.orderCode} | ${TYPE_META[o.type].short} | ${durLabel(o.duration)} | ${o.partyName} ${o.partyPhone}${o.cod ? ` | COD ${money(o.cod)}` : ''}${o.penalty ? ` | Phạt ${money(o.penalty)}` : ''}`).join('\n')
    ).join('\n\n');
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    }
  }

  function exportCSV(list) {
    const head = ['Mã đơn', 'Kho', 'Loại', 'Ca ưu tiên', 'Tồn', 'Quá H48', 'NV', 'Mã NV', 'SĐT NV', 'Vai trò NV', 'Đối tác', 'Tên', 'SĐT', 'Địa chỉ', 'Địa chỉ người nhận', 'Trả về – tên', 'Trả về – SĐT', 'Trả về – địa chỉ', 'Sản phẩm', 'Cân nặng (kg)', 'COD', 'Phạt', 'Phạt + COD'];
    const rows = list.map((o) => [o.orderCode, o.hub, TYPE_META[o.type].short, SHIFT_LABEL[o.shift] || o.shift || '', durLabel(o.duration), o.overdue ? 'Có' : 'Không',
      o.nvName, o.nvId, o.nvPhone, o.nvType, o.partyLabel, o.partyName, o.partyPhone, o.partyAddr, o.rcvAddr,
      o.retName, o.retPhone, o.retAddr, o.products, o.weight / 1000,
      o.hasCod ? o.cod : '', o.penalty, o.total]);
    const csv = '﻿' + [head, ...rows].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `backlog_luan_chuyen_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  }

  /* ===================== GIAO DIỆN (liquid glass) ===================== */
  const CSS = `
  #lcbl{position:fixed;inset:0;z-index:2147483000;display:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;color:#1d1d1f}
  #lcbl.on{display:block}
  #lcbl .bg{position:absolute;inset:0;background:
     radial-gradient(1200px 600px at 10% 0%,rgba(255,140,60,.35),transparent 60%),
     radial-gradient(900px 600px at 100% 100%,rgba(10,132,255,.30),transparent 60%),
     rgba(240,242,247,.55);backdrop-filter:blur(30px) saturate(170%);-webkit-backdrop-filter:blur(30px) saturate(170%)}
  #lcbl .wrap{position:relative;height:100%;display:flex;flex-direction:column;padding:14px 18px;gap:10px;box-sizing:border-box}
  #lcbl .glass{background:linear-gradient(135deg,rgba(255,255,255,.72),rgba(255,255,255,.42));
     border:1px solid rgba(255,255,255,.75);border-radius:18px;
     box-shadow:0 8px 32px rgba(31,38,64,.12),inset 0 1px 0 rgba(255,255,255,.9),inset 0 -1px 0 rgba(255,255,255,.25);
     backdrop-filter:blur(22px) saturate(180%);-webkit-backdrop-filter:blur(22px) saturate(180%)}
  #lcbl .bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px}
  #lcbl .ttl{font-weight:700;font-size:16px;margin-right:6px;letter-spacing:-.2px}
  #lcbl .ttl small{display:block;font-weight:500;font-size:11px;color:#6e6e73}
  #lcbl select,#lcbl input{height:32px;border-radius:10px;border:1px solid rgba(0,0,0,.08);background:rgba(255,255,255,.7);padding:0 10px;font-size:13px;outline:none}
  #lcbl input:focus,#lcbl select:focus{border-color:#0a84ff;box-shadow:0 0 0 3px rgba(10,132,255,.18)}
  #lcbl .btn{height:32px;border:0;border-radius:999px;padding:0 14px;font-size:13px;font-weight:600;cursor:pointer;
     background:rgba(255,255,255,.65);border:1px solid rgba(255,255,255,.9);box-shadow:0 2px 8px rgba(0,0,0,.06),inset 0 1px 0 #fff;transition:transform .12s,box-shadow .12s}
  #lcbl .btn:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(0,0,0,.10),inset 0 1px 0 #fff}
  #lcbl .btn.pri{background:linear-gradient(180deg,#ff8a3d,#f26522);color:#fff;border-color:rgba(255,255,255,.4)}
  #lcbl .seg{display:inline-flex;background:rgba(118,118,128,.12);border-radius:999px;padding:2px}
  #lcbl .seg button{border:0;background:transparent;border-radius:999px;height:28px;padding:0 12px;font-size:12px;font-weight:600;cursor:pointer;color:#3a3a3c}
  #lcbl .seg button.act{background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.12)}
  #lcbl .chk{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;color:#3a3a3c;cursor:pointer}
  #lcbl .chk input{height:auto;width:15px;accent-color:#f26522} #lcbl .chk i{font-weight:400;color:#8e8e93}
  #lcbl .money{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:6px}
  #lcbl .money span{background:rgba(255,255,255,.55);border-radius:10px;padding:4px 6px;display:flex;flex-direction:column}
  #lcbl .money i{font-style:normal;font-size:10px;color:#8e8e93;text-transform:uppercase}
  #lcbl .money b{font-size:12.5px} #lcbl .money b.red{color:#ff3b30}
  #lcbl .g5 .money b{font-size:11px}
  #lcbl .auth{height:32px;border-radius:999px;padding:0 12px;font-size:12px;font-weight:700;cursor:pointer;border:1px solid rgba(255,255,255,.9);box-shadow:inset 0 1px 0 #fff}
  #lcbl .auth.ok{background:rgba(52,199,89,.16);color:#1f8a3b}
  #lcbl .auth.bad{background:rgba(255,59,48,.14);color:#d70015;animation:lcblPulse 1.6s infinite}
  #lcbl .auth.mid{background:rgba(255,159,10,.18);color:#a05a00}
  @keyframes lcblPulse{0%,100%{box-shadow:0 0 0 0 rgba(255,59,48,.35)}50%{box-shadow:0 0 0 6px rgba(255,59,48,0)}}
  #lcbl .hist{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:6px 12px;font-size:12px}
  #lcbl .hist select{height:26px;font-size:12px;padding:0 6px}
  #lcbl .hist .meter{width:90px;height:6px;border-radius:9px;background:rgba(0,0,0,.08);overflow:hidden}
  #lcbl .hist .meter i{display:block;height:100%;background:linear-gradient(90deg,#34c759,#ff9f0a,#ff3b30)}
  #lcbl .hist .lv{font-weight:700;border-radius:999px;padding:1px 8px}
  #lcbl .hist .lv.ok{background:rgba(52,199,89,.16);color:#1f8a3b} #lcbl .hist .lv.mid{background:rgba(255,159,10,.18);color:#a05a00}
  #lcbl .hist .lv.bad{background:rgba(255,59,48,.14);color:#d70015}
  #lcbl .hist .mut{color:#8e8e93} #lcbl .btn.sm{height:26px;padding:0 10px;font-size:12px}
  #lcbl .cp1{height:26px;width:26px;padding:0;font-size:13px}
  #lcbl .wrap{position:relative}
  #lcbl .histpop{display:none;position:absolute;top:66px;right:18px;width:520px;max-width:calc(100% - 36px);z-index:10;padding:12px 14px}
  #lcbl .histpop.on{display:block}
  #lcbl .histpop .hist{padding:0}
  #lcbl .ico{width:36px;padding:0;font-size:16px;position:relative}
  #lcbl .ico .dot{position:absolute;top:5px;right:6px;width:7px;height:7px;border-radius:50%;background:#34c759}
  #lcbl .ico .dot.mid{background:#ff9f0a} #lcbl .ico .dot.bad{background:#ff3b30}
  #lcbl .codbar{font-size:12px;font-weight:600;color:#3a3a3c;display:inline-flex;align-items:center;gap:6px}
  #lcbl .codbar .pb{width:70px;height:6px;border-radius:9px;background:rgba(0,0,0,.08);overflow:hidden}
  #lcbl .codbar .pb i{display:block;height:100%;background:#0a84ff}
  #lcbl .codbar.wait{color:#a05a00}
  #lcbl .mut{color:#8e8e93}
  /* ---------- Chuyển động mượt ---------- */
  #lcbl.on .wrap{animation:lcblWrap .28s cubic-bezier(.2,.8,.2,1) both}
  @keyframes lcblWrap{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:none}}
  #lcbl.on .bg{animation:lcblFade .25s ease both} @keyframes lcblFade{from{opacity:0}to{opacity:1}}
  #lcbl .card{transition:transform .22s cubic-bezier(.2,.8,.2,1),box-shadow .22s ease,background .22s ease;will-change:transform;z-index:0}
  #lcbl .card:hover{transform:translateY(-5px) scale(1.018);z-index:2;
     background:linear-gradient(135deg,rgba(255,255,255,.9),rgba(255,255,255,.62));
     box-shadow:0 18px 40px rgba(31,38,64,.20),0 2px 6px rgba(31,38,64,.08),inset 0 1px 0 #fff}
  #lcbl .card.od:hover{box-shadow:0 18px 40px rgba(255,59,48,.24),inset 0 0 0 1.5px rgba(255,59,48,.45),inset 0 1px 0 #fff}
  #lcbl .card::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;opacity:0;transition:opacity .25s;
     background:radial-gradient(400px 120px at 50% -20%,rgba(255,255,255,.75),transparent 70%)}
  #lcbl .card:hover::after{opacity:1}
  #lcbl .card::before{transition:width .22s ease} #lcbl .card:hover::before{width:6px}
  #lcbl .grid.enter .card{animation:lcblIn .38s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 22ms)}
  @keyframes lcblIn{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:none}}
  #lcbl .money span{transition:transform .18s ease,background .18s ease}
  #lcbl .card:hover .money span{background:rgba(255,255,255,.85)}
  #lcbl .money span:hover{transform:translateY(-2px)}
  #lcbl .money.flash span{animation:lcblFlash 1.1s ease}
  @keyframes lcblFlash{0%{background:rgba(10,132,255,.28)}100%{background:rgba(255,255,255,.55)}}
  #lcbl .stat{transition:transform .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s ease}
  #lcbl .stat:hover{transform:translateY(-3px);box-shadow:0 12px 28px rgba(31,38,64,.16),inset 0 1px 0 #fff}
  #lcbl .btn:active{transform:translateY(0) scale(.97)}
  #lcbl .seg button{transition:background .2s ease,box-shadow .2s ease,color .2s ease}
  #lcbl .seg button:hover:not(.act){background:rgba(255,255,255,.55)}
  #lcbl .histpop{transform-origin:top right}
  #lcbl .histpop.on{animation:lcblPop .2s cubic-bezier(.2,.8,.2,1) both}
  @keyframes lcblPop{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
  #lcbl .cb{scrollbar-width:thin}
  @media (prefers-reduced-motion:reduce){#lcbl *{animation:none!important;transition:none!important}}
  #lcbl .manpop{display:none;position:absolute;top:66px;right:70px;width:440px;max-width:calc(100% - 36px);z-index:10;padding:12px 14px;flex-direction:column;gap:8px}
  #lcbl .manpop.on{display:flex;animation:lcblPop .2s cubic-bezier(.2,.8,.2,1) both}
  #lcbl .manpop textarea{min-height:140px;border-radius:12px;border:1px solid rgba(0,0,0,.1);background:rgba(255,255,255,.8);padding:8px 10px;font:13px/1.5 ui-monospace,Menlo,monospace;resize:vertical;outline:none}
  #lcbl .manpop textarea:focus{border-color:#0a84ff;box-shadow:0 0 0 3px rgba(10,132,255,.18)}
  #lcbl .manrow{display:flex;align-items:center;gap:8px} #lcbl .manrow .mut{margin-right:auto;font-size:12px}
  #lcbl .ver{cursor:pointer;color:#0a84ff;text-decoration:none} #lcbl .ver:hover{text-decoration:underline}
  #lcbl .btn.upd{background:linear-gradient(180deg,#34c759,#248a3d);color:#fff;border-color:rgba(255,255,255,.4);animation:lcblPulseG 1.8s infinite}
  @keyframes lcblPulseG{0%,100%{box-shadow:0 0 0 0 rgba(52,199,89,.45)}50%{box-shadow:0 0 0 7px rgba(52,199,89,0)}}
  #lcbl .x{margin-left:auto;width:32px;padding:0;font-size:16px}
  #lcbl .stats{display:flex;gap:8px;flex-wrap:wrap}
  #lcbl .stat{padding:8px 14px;min-width:110px}
  #lcbl .stat b{display:block;font-size:20px;letter-spacing:-.4px}
  #lcbl .stat span{font-size:11px;color:#6e6e73;text-transform:uppercase;letter-spacing:.3px}
  #lcbl .stat.red b{color:#ff3b30} #lcbl .stat.blue b{color:#0a84ff} #lcbl .stat.org b{color:#ff6a00}
  #lcbl .msg{font-size:12px;color:#6e6e73;padding:0 4px}
  #lcbl .grid{flex:1;min-height:0;display:grid;gap:12px;padding:4px}
  #lcbl .card{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:10px 12px;border-radius:16px;position:relative}
  #lcbl .card::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:4px;border-radius:0 4px 4px 0;background:var(--c)}
  #lcbl .card.od{box-shadow:0 8px 32px rgba(255,59,48,.18),inset 0 0 0 1.5px rgba(255,59,48,.35),inset 0 1px 0 #fff}
  #lcbl .ch{display:flex;align-items:flex-start;gap:8px}
  #lcbl .chl{flex:1;min-width:0;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
  #lcbl .nvh{font-size:12.5px;color:#1d1d1f;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
     padding:1px 8px;border-radius:999px;background:rgba(255,255,255,.7);box-shadow:inset 0 0 0 1px rgba(0,0,0,.06)}
  #lcbl .nvh i{font-style:normal;color:#6e6e73;font-size:11.5px;margin-left:2px}
  #lcbl .nvh.none{color:#8e8e93;font-weight:500;background:transparent;box-shadow:none;padding:1px 0}
  #lcbl .chr{flex:none;max-width:55%;display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end}
  #lcbl .cf{position:absolute;right:8px;bottom:8px;display:flex;gap:5px;z-index:3;opacity:.82;transition:opacity .2s,transform .2s}
  #lcbl .card:hover .cf{opacity:1;transform:translateY(-1px)}
  #lcbl .cf .btn{height:24px;font-size:11.5px;background:rgba(255,255,255,.92);backdrop-filter:blur(8px)}
  #lcbl .cf .cp1{width:24px}
  #lcbl .cb{padding-bottom:26px}
  #lcbl .g5 .nvh{font-size:11px} #lcbl .g5 .nvh i{font-size:10.5px} #lcbl .g5 .tag{font-size:9.5px;padding:1px 6px}
  #lcbl .code{font-weight:700;font-size:14px;letter-spacing:.2px}
  #lcbl .tag{font-size:10.5px;font-weight:700;border-radius:999px;padding:2px 8px;color:#fff;background:var(--c)}
  #lcbl .tag.r{background:#ff3b30} #lcbl .tag.s{background:#8e8e93} #lcbl .tag.y{background:#ff9f0a}
  #lcbl .cp{height:26px;padding:0 12px;font-size:12px}
  #lcbl .cb{flex:1;overflow:auto;margin-top:6px;font-size:12px;line-height:1.45}
  #lcbl .cb .r{display:flex;gap:6px;margin:1px 0} #lcbl .cb .k{color:#8e8e93;min-width:62px;flex:none}
  #lcbl .cb .v{word-break:break-word}
  #lcbl .nv{margin-top:6px;padding:6px 8px;border-radius:10px;background:rgba(255,255,255,.6);font-size:12px}
  #lcbl .nv b{font-size:12.5px} #lcbl .warn{color:#ff3b30;font-weight:600}
  #lcbl .g5 .card{padding:8px 10px} #lcbl .g5 .cb{font-size:11px} #lcbl .g5 .code{font-size:12.5px} #lcbl .g5 .cb .k{min-width:52px}
  #lcbl .pager{display:flex;align-items:center;justify-content:center;gap:8px;padding:6px}
  #lcbl .empty{grid-column:1/-1;align-self:center;text-align:center;color:#6e6e73;font-size:14px}
  #lcbl .toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);padding:10px 16px;border-radius:999px;font-size:13px;font-weight:600;opacity:0;transition:opacity .2s;pointer-events:none}
  #lcbl .toast.on{opacity:1}
  `;

  let DATA = [], page = 0, busy = false;
  let root;

  function buildUI() {
    if (root) return root;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    root = document.createElement('div'); root.id = 'lcbl';
    root.innerHTML = `
      <div class="bg"></div>
      <div class="wrap">
        <div class="glass bar">
          <div class="ttl">Backlog luân chuyển & quá hạn<small>LC từ ngưỡng chọn · Giao / ƯT giao / Trả từ 96h · <a class="ver" data-a="ver"></a></small></div>
          <button class="btn upd" data-a="upd" style="display:none" title="Có phiên bản mới trên GitHub"></button>
          <select data-k="hubMode" title="Phạm vi kho">
            <option value="current">Kho đang chọn</option>
            <option value="all">Tất cả kho được phân quyền</option>
            <option value="list">Danh sách mã kho…</option>
          </select>
          <input data-k="hubList" placeholder="22040000, 22050000" style="width:170px">
          <select data-k="minH" title="Ngưỡng tồn cho đơn luân chuyển (giao/trả quá hạn cố định từ 96h)">
            <option value="36">≥ 36h</option><option value="48">≥ 48h</option><option value="72">≥ 72h</option><option value="96">≥ 96h</option>
          </select>
          <label class="chk" title="Báo cáo Tồn đọng luân chuyển (giao/trả)"><input type="checkbox" data-c="incLC"> Luân chuyển</label>
          <label class="chk" title="Báo cáo Tồn đọng lấy-giao-trả: Giao / Ưu tiên giao / Trả từ 96h"><input type="checkbox" data-c="incOD"> Giao/Trả ≥96h</label>
          <label class="chk" title="Gọi API receiver-info để mở SĐT người nhận (hệ thống ghi log Xem thông tin người nhận; chỉ mở được đơn thuộc kho đang chọn)">
            <input type="checkbox" data-c="revealRcv"> Mở SĐT người nhận <i>(ghi log)</i></label>
          <button class="auth" data-a="grant" title="Cấp quyền đọc COD từ Tra cứu nội bộ (tracuunoibo.ghn.vn)"></button>
          <span class="codbar"></span>
          <button class="btn pri" data-a="load">⟳ Tải dữ liệu</button>
          <div class="seg" data-seg="type">
            <button data-v="ALL">Tất cả</button><button data-v="TRANSPORT_DELIVERY">LC giao</button><button data-v="TRANSPORT_RETURN">LC trả</button>
            <button data-v="DELIVER">Giao ≥96h</button><button data-v="DELIVER_PRIORITY">ƯT giao</button><button data-v="RETURN">Trả ≥96h</button>
            <button data-v="MAN" class="segman">🔎 Tra mã</button>
          </div>
          <input data-k="q" placeholder="🔍 Mã đơn / tên / SĐT" style="width:170px">
          <select data-k="nv"><option value="">Tất cả NV</option></select>
          <div class="seg" data-seg="grid"><button data-v="4">4×4</button><button data-v="5">5×5</button></div>
          <button class="btn" data-a="force" title="Bỏ qua lịch sử, gọi lại OMS/NV/COD cho toàn bộ mã (giữ SĐT người nhận để không ghi log lặp)">⟲ Làm mới toàn bộ</button>
          <button class="btn" data-a="retrycod" title="Gọi lại COD lỗi (nhanh.ghn.vn) và Tra cứu nội bộ đang chờ">↻ Thử lại lỗi</button>
          <button class="btn" data-a="copynv" title="Copy danh sách đang lọc, gom theo NV">📋 Copy theo NV</button>
          <button class="btn" data-a="csv">⬇ CSV</button>
          <button class="btn" data-a="man" title="Dán mã đơn để tra chủ động – dữ liệu được lưu lại">🔎 Tra mã</button>
          <button class="btn ico" data-a="trash" title="Lịch sử mã đơn & dọn dẹp">🗑<i class="dot"></i></button>
          <button class="btn x" data-a="close" title="Đóng (Esc)">✕</button>
        </div>
        <div class="glass histpop"><div class="hist"></div></div>
        <div class="glass manpop">
          <b>🔎 Tra mã đơn chủ động</b>
          <textarea data-man placeholder="Dán mã đơn: mỗi dòng 1 mã, hoặc cách nhau bởi dấu phẩy / khoảng trắng&#10;VD: GRQGLCXW, GYEDW4W4&#10;VNGH80354341819"></textarea>
          <div class="manrow">
            <span class="mut" data-mancount></span>
            <button class="btn sm" data-a="manclear" title="Xoá danh sách mã đã tra (dữ liệu từng mã vẫn còn trong lịch sử)">Xoá danh sách</button>
            <button class="btn pri sm" data-a="mango">Tra cứu</button>
          </div>
          <div class="mut" style="font-size:11px">Mã đã tra trước đó lấy từ lịch sử (0 request). Danh sách & dữ liệu được lưu theo thời hạn ở 🗑 – xem lại ở tab 🔎 Tra mã.</div>
        </div>
        <div class="stats"></div>
        <div class="msg"></div>
        <div class="grid"></div>
        <div class="glass pager"></div>
      </div>
      <div class="glass toast"></div>`;
    document.body.appendChild(root);

    // Gán giá trị cấu hình vào control
    root.querySelectorAll('[data-k]').forEach((el) => {
      el.value = cfg[el.dataset.k];
      el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', () => {
        cfg[el.dataset.k] = el.dataset.k === 'minH' ? +el.value : el.value;
        saveCfg(); syncHubInput();
        if (['q', 'nv'].includes(el.dataset.k)) { page = 0; render(); }
      });
    });
    root.querySelectorAll('[data-c]').forEach((el) => {
      el.checked = !!cfg[el.dataset.c];
      el.addEventListener('change', () => { cfg[el.dataset.c] = el.checked; saveCfg(); });
    });
    root.querySelectorAll('[data-seg]').forEach((seg) => seg.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const k = seg.dataset.seg; cfg[k] = k === 'grid' ? +b.dataset.v : b.dataset.v; saveCfg(); page = 0; render();
    }));
    root.querySelector('[data-man]').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); manualLookup(e.target.value); }
    });
    root.addEventListener('change', async (e) => {
      if (!e.target.matches('[data-hd]')) return;
      cfg.histDays = +e.target.value; saveCfg();
      await histMaintain(true); renderHist(); toast(`Lịch sử tự xoá sau ${cfg.histDays} ngày`);
    });
    root.addEventListener('click', async (e) => {
      const pop = root.querySelector('.histpop');
      if (pop.classList.contains('on') && !e.target.closest('.histpop') && !e.target.closest('[data-a="trash"]')) pop.classList.remove('on');
      const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
      const mp = root.querySelector('.manpop');
      if (mp.classList.contains('on') && !e.target.closest('.manpop') && !e.target.closest('[data-a="man"]')) mp.classList.remove('on');
      if (a === 'man') { mp.classList.toggle('on'); pop.classList.remove('on'); renderManCount(); if (mp.classList.contains('on')) mp.querySelector('textarea').focus(); return; }
      if (a === 'mango') { manualLookup(mp.querySelector('textarea').value); return; }
      if (a === 'manclear') {
        const b = e.target.closest('[data-a]');
        if (!b.dataset.arm) { b.dataset.arm = 1; b.textContent = 'Bấm lần nữa để xoá'; setTimeout(() => { delete b.dataset.arm; b.textContent = 'Xoá danh sách'; }, 3000); return; }
        manSave([]); DATA = DATA.filter((o) => !o.manual); renderManCount(); render(); toast('Đã xoá danh sách mã đã tra (lịch sử dữ liệu vẫn giữ)'); return;
      }
      if (a === 'trash') { mp.classList.remove('on'); pop.classList.toggle('on'); if (pop.classList.contains('on')) { histMaintain(false).then(renderHist).catch(() => {}); } return; }
      if (a === 'close') { root.classList.remove('on'); syncMenuActive(); }
      if (a === 'grant') grantTCNB();
      if (a === 'ver') { checkUpdate(true).then(() => toast(updInfo && verCmp(updInfo.latest, curVersion()) > 0 ? `Có bản mới v${updInfo.latest}` : 'Đang dùng bản mới nhất')); return; }
      if (a === 'upd') { doUpdate(); return; }
      if (a === 'retrycod') retryCOD();
      if (a === 'force') load(true);
      if (a === 'gc') { const r = await histMaintain(true); renderHist(); toast(`Đã dọn: xoá ${r.expired + r.trimmed} mã cũ`); }
      if (a === 'clearhist') {
        const b = e.target.closest('[data-a]');
        if (!b.dataset.arm) { b.dataset.arm = 1; b.textContent = 'Bấm lần nữa để xoá'; setTimeout(() => { delete b.dataset.arm; b.textContent = 'Xoá hết'; }, 3000); return; }
        await Hist.clear(); HREC = new Map(); await histMaintain(false); renderHist(); toast('Đã xoá toàn bộ lịch sử');
      }
      if (a === 'load') load();
      if (a === 'csv') exportCSV(filtered());
      if (a === 'copynv') toast((await copyText(msgByNV(filtered()))) ? 'Đã copy danh sách theo NV' : 'Copy lỗi');
      if (a === 'prev') { page--; render(); }
      if (a === 'next') { page++; render(); }
      if (a === 'one') {
        const card = e.target.closest('[data-oc]'), btn = e.target.closest('[data-a]');
        btn.disabled = true; btn.textContent = '…';
        try { await refreshOne(card.dataset.oc); toast(`Đã làm mới ${card.dataset.oc}`); } catch (err) { toast('Lỗi: ' + (err.message || err)); }
        render(); return;
      }
      if (a === 'copy') {
        const o = DATA.find((x) => x.orderCode === e.target.closest('[data-oc]').dataset.oc);
        toast((await copyText(msgOf(o))) ? `Đã copy ${o.orderCode}` : 'Copy lỗi');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (!root.classList.contains('on')) return;
      if (e.key === 'Escape') { root.classList.remove('on'); syncMenuActive(); }
      if (e.target.tagName === 'INPUT') return;
      if (e.key === 'ArrowRight') { page++; render(); }
      if (e.key === 'ArrowLeft') { page--; render(); }
    });
    syncHubInput();
    return root;
  }

  /** Tiến độ COD nền trên thanh công cụ */
  let _cdTick = null;
  function renderCodBar() {
    if (!root) return;
    const el = root.querySelector('.codbar');
    const q = codQ, left = q.list.length;
    clearInterval(_cdTick);
    if (!tcnbAuth() || (!left && !q.done)) { el.innerHTML = ''; return; }
    if (!left) { el.className = 'codbar'; el.innerHTML = `✅ Tra cứu nội bộ ${q.done}/${q.total}`; return; }
    const pct = q.total ? (q.done / q.total) * 100 : 0;
    if (Date.now() < q.pausedUntil) {
      el.className = 'codbar wait';
      const tick = () => {
        if (q.pausedUntil === Infinity) { el.textContent = '⛔ Tra cứu nội bộ dừng – cần cấp lại quyền'; return; }
        const sLeft = Math.max(0, Math.ceil((q.pausedUntil - Date.now()) / 1000));
        el.innerHTML = `⏳ Tra cứu nội bộ ${q.done}/${q.total} · bị giới hạn, tự thử lại sau ${Math.floor(sLeft / 60)}:${String(sLeft % 60).padStart(2, '0')}`;
      };
      tick(); _cdTick = setInterval(tick, 1000);
    } else {
      el.className = 'codbar';
      el.innerHTML = `Tra cứu nội bộ ${q.done}/${q.total} <span class="pb"><i style="width:${pct.toFixed(0)}%"></i></span>`;
    }
  }

  /** Thanh lịch sử: số mã, dung lượng, mức nặng/nhẹ, chu kỳ tự xoá */
  function renderHist() {
    if (!root) return;
    const el = root.querySelector('.hist');
    if (!histInfo) { el.innerHTML = '🗂 Lịch sử mã đơn: đang đọc…'; return; }
    const h = histInfo, mb = h.bytes / 1048576, pct = Math.min(100, (h.bytes / HIST_MAX_BYTES) * 100);
    const level = mb < 5 ? ['ok', 'Nhẹ'] : mb < 15 ? ['mid', 'Trung bình'] : ['bad', 'Nặng – sẽ tự cắt bớt'];
    const fmtMB = (b) => (b / 1048576).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + ' MB';
    const dot = root.querySelector('[data-a="trash"] .dot');
    if (dot) { dot.className = 'dot ' + level[0]; dot.parentElement.title = `Lịch sử: ${h.rows} mã · ~${fmtMB(h.bytes)} (${level[1]})`; }
    el.innerHTML = `
      <b>🗂 Lịch sử mã đơn</b>
      <span>${h.rows.toLocaleString('vi-VN')} mã · ~${fmtMB(h.bytes)} / ${fmtMB(HIST_MAX_BYTES)}</span>
      <span class="meter"><i style="width:${pct.toFixed(1)}%"></i></span>
      <span class="lv ${level[0]}">${level[1]}</span>
      ${h.oldest ? `<span>Mã cũ nhất: ${new Date(h.oldest).toLocaleDateString('vi-VN')}</span>` : ''}
      <span>Tự xoá mã không còn tồn sau
        <select data-hd>${[15, 20, 30].map((d) => `<option value="${d}" ${cfg.histDays === d ? 'selected' : ''}>${d} ngày</option>`).join('')}</select></span>
      <button class="btn sm" data-a="gc">🧹 Dọn ngay</button>
      <button class="btn sm" data-a="clearhist">Xoá hết</button>
      ${h.quota ? `<span class="mut">Bộ nhớ trang nhanh.ghn.vn: ${fmtMB(h.usage)} / ${(h.quota / 1073741824).toFixed(1)} GB</span>` : ''}
      ${h.expired || h.trimmed ? `<span class="mut">Lần dọn gần nhất: xoá ${h.expired} quá hạn, ${h.trimmed} vượt trần</span>` : ''}`;
  }

  /** Hiển thị trạng thái quyền Tra cứu nội bộ trên nút */
  function renderAuth() {
    if (!root) return;
    const b = root.querySelector('[data-a="grant"]');
    const map = {
      none: ['bad', '🔑 Cấp quyền Tra cứu nội bộ (COD)'],
      expired: ['bad', '🔑 Token TCNB hết hạn – cấp lại'],
      nocod: ['mid', '⚠ TCNB: tài khoản không có quyền xem COD'],
      unknown: ['mid', '🔑 TCNB đã cấp – tải để kiểm tra'],
      limited: ['mid', '⏳ TCNB giới hạn tốc độ – bấm Thử lại COD lỗi sau ít phút'],
      ok: ['ok', '✅ Tra cứu nội bộ: đã cấp quyền'],
    };
    const [cls, txt] = map[tcnbState] || map.none;
    b.className = 'auth ' + cls; b.textContent = txt;
  }

  function syncHubInput() { root.querySelector('[data-k="hubList"]').style.display = cfg.hubMode === 'list' ? '' : 'none'; }

  function toast(t) {
    const el = root.querySelector('.toast'); el.textContent = t; el.classList.add('on');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('on'), 1600);
  }

  function filtered() {
    const q = cfg.q.trim().toLowerCase();
    return DATA.filter((o) =>
      (cfg.type === 'MAN' ? o.manual : !o.manual && (cfg.type === 'ALL' || o.type === cfg.type)) &&
      (!cfg.nv || o.nvId === cfg.nv || (cfg.nv === '__none' && !o.nvId)) &&
      (!q || [o.orderCode, o.partyName, o.partyPhone, o.partyAddr, o.nvName, o.nvId].join(' ').toLowerCase().includes(q)));
  }

  function renderStats() {
    const list = filtered();
    const cnt = (t) => list.filter((o) => o.type === t).length;
    const od = list.filter((o) => o.overdue).length;
    const nvs = new Set(list.map((o) => o.nvId).filter(Boolean)).size;
    const tile = (t) => cnt(t) ? `<div class="glass stat"><b style="color:${TYPE_META[t].color}">${cnt(t)}</b><span>${TYPE_META[t].short}</span></div>` : '';
    root.querySelector('.stats').innerHTML = `
      <div class="glass stat"><b>${list.length}</b><span>Tổng đơn</span></div>
      ${tile('TRANSPORT_DELIVERY')}${tile('TRANSPORT_RETURN')}${tile('DELIVER')}${tile('DELIVER_PRIORITY')}${tile('RETURN')}${tile('MANUAL_DELIVER')}${tile('MANUAL_RETURN')}
      <div class="glass stat red"><b>${od}</b><span>Đã qua mốc</span></div>
      <div class="glass stat red"><b>${money(list.reduce((s, o) => s + o.penalty, 0))}</b><span>Phạt ước tính</span></div>
      <div class="glass stat blue"><b>${money(list.reduce((s, o) => s + o.cod, 0))}</b><span>Tổng COD</span></div>
      <div class="glass stat red"><b>${money(list.reduce((s, o) => s + o.total, 0))}</b><span>Phạt + COD</span></div>
      <div class="glass stat"><b>${nvs}</b><span>NV liên quan</span></div>`;
  }


  function renderNVSelect() {
    const sel = root.querySelector('[data-k="nv"]');
    const m = new Map();
    DATA.forEach((o) => { if (o.nvId) m.set(o.nvId, { n: o.nvName, c: (m.get(o.nvId)?.c || 0) + 1 }); });
    const none = DATA.filter((o) => !o.nvId).length;
    sel.innerHTML = `<option value="">Tất cả NV (${m.size})</option>` +
      [...m.entries()].sort((a, b) => b[1].c - a[1].c).map(([id, v]) => `<option value="${esc(id)}">${esc(v.n || 'Mã NV ' + id)} · ${v.c} đơn</option>`).join('') +
      (none ? `<option value="__none">Chưa xác định NV · ${none}</option>` : '');
    sel.value = cfg.nv; if (sel.value !== cfg.nv) { cfg.nv = ''; sel.value = ''; }
  }

  /** Địa chỉ người nhận trên thẻ: đầy đủ / tạm (phường-quận-tỉnh) / đang chờ Tra cứu nội bộ */
  function rcvAddrHTML(o) {
    if (o.rcvAddr && !o.rcvPartial) return esc(o.rcvAddr);
    const wait = tcnbAuth() ? '⏳ đang lấy số nhà từ Tra cứu nội bộ' : 'cần cấp quyền Tra cứu nội bộ để có số nhà';
    return o.rcvAddr ? `${esc(o.rcvAddr)} <span class="mut" style="font-size:11px">(${wait})</span>` : `<span class="mut">${wait}</span>`;
  }

  function cardHTML(o, i = 0) {
    const m = TYPE_META[o.type];
    const ageTag = !o.duration ? `<span class="tag s">${esc(o.status || 'Tra mã')}</span>`
      : (o.overdue ? `<span class="tag r">${durLabel(o.duration)} · quá H${m.ms}</span>` : `<span class="tag y">${durLabel(o.duration)}</span>`)
      + (o.shift ? `<span class="tag s">${esc(SHIFT_LABEL[o.shift] || o.shift)}</span>` : '');
    return `<div class="glass card ${o.overdue ? 'od' : ''}" style="--c:${m.color};--i:${i}" data-oc="${esc(o.orderCode)}">
      <div class="ch">
        <div class="chl">
          <span class="code">${esc(o.orderCode)}</span>
          <span class="nvh ${o.nvId ? '' : 'none'}" title="${esc(o.nvRole)}${o.nvPhone ? ' · ' + esc(o.nvPhone) : ''}">${
            o.nvId ? `<b>${esc(o.nvName || 'Mã NV')}</b> <i>${esc(o.nvId)}</i>` : esc(nvText(o))}</span>
        </div>
        <div class="chr"><span class="tag">${m.short}</span>${ageTag}</div>
      </div>
      <div class="cb">
        <div class="r"><span class="k">${o.partyLabel}</span><span class="v"><b>${esc(o.partyName || '—')}</b> · ${esc(o.partyPhone || '—')}</span></div>
        <div class="r"><span class="k">${m.party === 'receiver' ? (o.retFlow ? 'Đ/c nhận' : 'Giao tới') : 'Địa chỉ'}</span><span class="v">${
          m.party === 'receiver' ? rcvAddrHTML(o) : esc(o.partyAddr || '—')}</span></div>
        ${o.retFlow && m.party === 'sender' ? `<div class="r"><span class="k">Đ/c nhận</span><span class="v">${o.rcvName ? `<b>${esc(o.rcvName)}</b> · ${esc(o.rcvPhone || '—')}<br>` : ''}${rcvAddrHTML(o)}</span></div>` : ''}
        ${m.showRet && (o.retName || o.retAddr) ? `<div class="r"><span class="k">Trả về</span><span class="v"><b>${esc(o.retName || '—')}</b> · ${esc(o.retPhone || '—')}<br>${esc(o.retAddr || '—')}</span></div>` : ''}
        <div class="r"><span class="k">Sản phẩm</span><span class="v">${esc(o.products || '—')}</span></div>
        ${o.type !== 'TRANSPORT_DELIVERY' && o.weight ? `<div class="r"><span class="k">Cân nặng</span><span class="v">${kg(o.weight)}</span></div>` : ''}
        <div class="r"><span class="k">Kho</span><span class="v">${esc(o.hub)} · ${esc(o.status)}</span></div>
        <div class="money" style="grid-template-columns:repeat(${o.cod ? 3 : 1},1fr)">
          ${o.cod ? `<span><i>COD</i><b>${money(o.cod)}</b></span>` : ''}
          <span><i>Phạt</i><b class="${o.penalty ? 'red' : ''}">${money(o.penalty)}</b></span>
          ${o.cod ? `<span><i>Phạt + COD</i><b class="red">${money(o.total)}</b></span>` : ''}
        </div>
        ${o.codErr ? `<div class="r"><span class="warn" style="font-size:11px">COD: ${esc(o.codErr)}</span></div>`
          : (o.codWaitT ? `<div class="r"><span class="mut" style="font-size:11px">${tcnbAuth() ? '⏳ COD đang chờ Tra cứu nội bộ…' : 'COD: cần cấp quyền Tra cứu nội bộ'}</span></div>` : '')}
        <div class="nv"><b>${esc(o.nvRole)}</b>${o.nvPhone ? ` · ${esc(o.nvPhone)}` : ''}
          ${o.nvTime ? `<br><span style="color:#8e8e93">${esc(actLabel(o.nvType))} lúc ${fmtTime(o.nvTime)}${o.nvHub && o.nvHub !== o.hub ? ` · kho ${esc(o.nvHub)}` : ''}</span>` : ''}
          ${o.nvWeak ? `<br><span class="warn">⚠ Chưa có Tra cứu nội bộ – đây là log lastmile đầu tiên, có thể không phải người nhận tại điểm</span>` : ''}
          ${o.nvMismatch ? `<br><span class="warn">⚠ Lượt cuối là ${esc(o.nvType)}, không phải ${m.expected} – kiểm tra lại</span>` : ''}
          ${o.topNv && o.topNv.id !== o.nvId ? `<br><span class="mut">📌 Thao tác nhiều nhất: <b>${esc(o.topNv.name)}</b> (${esc(o.topNv.id)}) · ${o.topNv.n}</span>` : ''}
        </div>
      </div>
      <div class="cf">
        <button class="btn cp1" data-a="one" title="Lấy lại dữ liệu mới của riêng đơn này">⟳</button>
        <button class="btn cp" data-a="copy">Copy</button>
      </div></div>`;
  }

  let _lastKey = '';
  function render() {
    if (!root) return;
    root.querySelectorAll('[data-seg]').forEach((seg) => seg.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('act', String(cfg[seg.dataset.seg]) === b.dataset.v)));
    const n = cfg.grid, per = n * n, list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / per));
    page = Math.min(Math.max(page, 0), pages - 1);
    const grid = root.querySelector('.grid');
    // Hiệu ứng xuất hiện chỉ khi danh sách thẻ trên trang thay đổi (đổi trang/lọc/lưới/tải mới)
    const key = [n, page, list.length, cfg.type, cfg.nv, cfg.q, list[page * per]?.orderCode].join('|');
    const animate = key !== _lastKey; _lastKey = key;
    grid.className = 'grid ' + (n === 5 ? 'g5' : '') + (animate ? ' enter' : '');
    grid.style.gridTemplateColumns = `repeat(${n},minmax(0,1fr))`;
    grid.style.gridTemplateRows = `repeat(${n},minmax(0,1fr))`;
    grid.innerHTML = list.length
      ? (() => { const vis = list.slice(page * per, page * per + per); codQ.prioritize(vis.map((o) => o.orderCode)); return vis.map((o, i) => cardHTML(o, i)).join(''); })()
      : `<div class="empty">${DATA.length ? 'Không có đơn khớp bộ lọc.' : 'Bấm “Tải dữ liệu” để lấy backlog luân chuyển.'}</div>`;
    root.querySelector('.pager').innerHTML = `<button class="btn" data-a="prev" ${page ? '' : 'disabled'}>‹ Trước</button>
      <span style="font-size:13px;font-weight:600">Trang ${page + 1}/${pages} · ${list.length} đơn</span>
      <button class="btn" data-a="next" ${page < pages - 1 ? '' : 'disabled'}>Sau ›</button>`;
    renderStats();
    renderAuth();
  }

  async function load(force) {
    if (busy) return; busy = true;
    const msg = root.querySelector('.msg');
    const t0 = Date.now();
    try {
      codQ.reset();
      DATA = (await loadData((t) => { msg.textContent = t; }, force)).concat(await manualRowsFromStore());
      page = 0; renderNVSelect(); render();
      codQ.enqueue(DATA.map((o) => o.orderCode)); // COD chạy nền, không chặn bảng
      msg.textContent = `Cập nhật ${new Date().toLocaleTimeString('vi-VN')} · ${DATA.length} đơn · ${((Date.now() - t0) / 1000).toFixed(1)}s`
        + (force ? ' · (làm mới toàn bộ)' : '');
    } catch (e) {
      msg.innerHTML = `<span class="warn">Lỗi: ${esc(e.message || e)}</span>`;
    } finally { busy = false; }
  }

  /** Thử lại: COD lỗi gọi lại trên nhanh.ghn.vn; Tra cứu nội bộ (địa chỉ giao / NVXL) bỏ thời gian chờ */
  async function retryCOD() {
    const bad = DATA.filter((o) => !o.hasCod && o.codSrc === 'nhanh' && !o.codWaitT);
    if (bad.length) {
      const req = await getRequester();
      await pool(bad, CONCURRENCY, async (o) => {
        const R = HREC.get(o.orderCode); if (!R) return;
        try { R.cod = await fetchCodNhanh(req, o.orderCode); R.codAt = Date.now(); delete R._codErr; Hist.putMany([R]).catch(() => {}); }
        catch (e) { R._codErr = e.message; }
        applyRow(o.orderCode);
      });
      toast(`Đã thử lại COD ${bad.length} đơn`);
    }
    if (tcnbAuth()) { codQ.pausedUntil = 0; codQ.cool = 60000; codQ.enqueue(DATA.map((o) => o.orderCode)); }
    else if (!bad.length) toast('Tất cả đơn đã có COD');
  }

  /** Bấm "Tra cứu": tra các mã dán vào, lưu danh sách, chuyển sang tab 🔎 Tra mã */
  async function manualLookup(text) {
    const codes = parseCodes(text);
    if (!codes.length) { toast('Chưa có mã đơn hợp lệ'); return; }
    if (busy) { toast('Đang tải dữ liệu, thử lại sau giây lát'); return; }
    busy = true;
    const msg = root.querySelector('.msg');
    const t0 = Date.now();
    try {
      const { rows, notFound } = await lookupCodes(codes, (t) => { msg.textContent = '🔎 ' + t; });
      // Lưu danh sách: mã tra lại được đưa lên đầu (cập nhật thời điểm)
      const set = new Set(rows.map((r) => r.orderCode));
      manSave(manLoad().filter((x) => !set.has(x.c)).concat([...set].map((c) => ({ c, at: Date.now() }))));
      DATA = DATA.filter((o) => !(o.manual && set.has(o.orderCode))).concat(rows);
      // Thẻ mới tra lên đầu tab
      DATA.sort((a, b) => (b.manual && set.has(b.orderCode) ? 1 : 0) - (a.manual && set.has(a.orderCode) ? 1 : 0));
      cfg.type = 'MAN'; cfg.nv = ''; saveCfg(); page = 0;
      renderNVSelect(); render(); renderManCount();
      codQ.enqueue([...set]); // COD đơn trả / địa chỉ giao từ Tra cứu nội bộ (nếu cần) chạy nền
      root.querySelector('.manpop').classList.remove('on');
      msg.textContent = `🔎 Tra ${rows.length}/${codes.length} mã · ${((Date.now() - t0) / 1000).toFixed(1)}s`
        + (notFound.length ? ` · Không tìm thấy: ${notFound.slice(0, 10).join(', ')}${notFound.length > 10 ? '…' : ''}` : '');
      if (notFound.length) toast(`${notFound.length} mã không tìm thấy`);
    } catch (e) {
      msg.innerHTML = `<span class="warn">Lỗi tra mã: ${esc(e.message || e)}</span>`;
    } finally { busy = false; }
  }

  function renderManCount() {
    if (!root) return;
    const n = manLoad().length;
    const el = root.querySelector('[data-mancount]'); if (el) el.textContent = n ? `Đã lưu ${n} mã đã tra` : 'Chưa có mã đã tra';
    const sb = root.querySelector('.segman'); if (sb) sb.textContent = `🔎 Tra mã${n ? ` (${n})` : ''}`;
  }

  function openPanel() {
    buildUI(); root.classList.add('on'); syncMenuActive(); render(); renderManCount();
    checkUpdate(false);
    if (!histInfo) histMaintain(false).then(renderHist).catch(() => {});
    if (!DATA.length && !busy) {
      busy = true;
      loadFromSnapshot().then((ok) => {
        busy = false;
        if (!ok) return load();
        page = 0; renderNVSelect(); render();
        codQ.enqueue(DATA.map((o) => o.orderCode));
        root.querySelector('.msg').textContent =
          `⚡ Hiển thị từ lịch sử – danh sách lúc ${new Date(snapAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })} (0 request). Bấm “Tải dữ liệu” để cập nhật đơn tồn mới.`;
      }).catch(() => { busy = false; load(); });
    }
  }

  /* ===================== GẮN VÀO MENU "BÁO CÁO" ===================== */
  function injectMenu() {
    // Tìm submenu có tiêu đề "Báo cáo" (antd Menu)
    const titles = [...document.querySelectorAll('.ant-menu-submenu-title')].filter((t) => t.textContent.trim() === 'Báo cáo');
    for (const t of titles) {
      const sub = t.parentElement.querySelector('ul.ant-menu-sub');
      if (!sub || sub.querySelector('.lcbl-item')) continue;
      // Nhân bản đúng 1 mục gốc (ưu tiên mục không đang chọn) → giữ nguyên class, thụt lề, cấu trúc
      // span.ant-menu-title-content > div._menuItemTitleExternal_… (cho phép xuống 2 dòng như mục gốc)
      const natives = [...sub.querySelectorAll(':scope > li.ant-menu-item')].filter((x) => !x.classList.contains('lcbl-item'));
      const tpl = natives.find((x) => !x.classList.contains('ant-menu-item-selected')) || natives[0];
      if (!tpl) continue;
      const li = tpl.cloneNode(true);
      li.classList.remove('ant-menu-item-selected', 'ant-menu-item-active');
      li.classList.add('lcbl-item');
      ['data-menu-id', 'aria-describedby', 'aria-selected'].forEach((k) => li.removeAttribute(k));
      const label = li.querySelector('.ant-menu-title-content > div') || li.querySelector('.ant-menu-title-content') || li;
      label.textContent = MENU_LABEL;
      // Chèn ngay sau các mục báo cáo gốc (trước mục do script khác thêm vào)
      const lastNative = [...sub.children].filter((x) => natives.includes(x)).pop();
      lastNative ? lastNative.after(li) : sub.appendChild(li);
    }
    syncMenuActive();
  }

  /** Bảng đang mở → mục menu tô cam như mục gốc đang chọn; đóng bảng → trả lại như cũ */
  function syncMenuActive() {
    const on = !!(root && root.classList.contains('on'));
    document.querySelectorAll('.lcbl-item').forEach((li) => {
      li.classList.toggle('ant-menu-item-selected', on);
      const sub = li.parentElement;
      sub && sub.querySelectorAll(':scope > li.ant-menu-item:not(.lcbl-item)').forEach((x) => {
        // Ẩn tạm trạng thái chọn của mục gốc khi bảng mở (chỉ đổi class hiển thị, không đổi route của trang)
        if (on && x.classList.contains('ant-menu-item-selected')) { x.dataset.lcblSel = '1'; x.classList.remove('ant-menu-item-selected'); }
        if (!on && x.dataset.lcblSel) { delete x.dataset.lcblSel; x.classList.add('ant-menu-item-selected'); }
      });
    });
  }

  // Bắt click bằng uỷ quyền ở document (antd/React có thể render lại node menu bất kỳ lúc nào)
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.lcbl-item')) { e.preventDefault(); e.stopPropagation(); openPanel(); }
  }, true);
  new MutationObserver(() => injectMenu()).observe(document.body, { childList: true, subtree: true });
  injectMenu();

  // Phím tắt dự phòng: Alt+B mở bảng
  document.addEventListener('keydown', (e) => { if (e.altKey && (e.key === 'b' || e.key === 'B')) openPanel(); });
})();
