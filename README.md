# GHN Tools — Trợ năng noibo.ghn.vn

## 🔗 Cài đặt / Cập nhật nhanh

Bấm link → Tampermonkey mở trang cài → bấm **Cài đặt / Cập nhật** (đã cài thì bấm lại link để cập nhật ngay).

| Tool | Trang | Phiên bản | Link |
|---|---|---|---|
| 📦 Nhả mã & Thất lạc kiện | KTC · nhanh.ghn.vn | **v4.7.0** | 👉 [**Cài đặt / Cập nhật**](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-nha-ma-that-lac.user.js) |
| 🧊 Backlog luân chuyển & quá hạn | nhanh.ghn.vn | **v2.1.3** | 👉 [**Cài đặt / Cập nhật**](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-backlog-luan-chuyen.user.js) |
| 📊 GHN Ticket Dashboard | noibo.ghn.vn | **v2.17.2** | 👉 [**Cài đặt / Cập nhật**](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-ticket-dashboard.user.js) |
| ✚ GHN Tools (Miễn phạt + Nghỉ việc) | noibo.ghn.vn | **v3.2.4** | 👉 [**Cài đặt / Cập nhật**](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-tools.user.js) |

> Script tự cập nhật định kỳ. Muốn lấy ngay: Tampermonkey → **Dashboard** → **Utilities** → **Check for userscript updates**, hoặc bấm lại link ở bảng trên.

---


Userscript (Tampermonkey) thêm nút **Trợ năng** trên `noibo.ghn.vn` với 2 tính năng:

| Tính năng | Mô tả |
|---|---|
| 📋 **Miễn phạt check-in** | Tạo phiếu miễn phạt hàng loạt theo danh sách ID, dùng chung lý do + ảnh minh chứng |
| 📤 **Nghỉ việc hàng loạt** | Tạo phiếu nghỉ việc từ text dán vào, tự đối chiếu ID/họ tên/đơn vị, có **địa chỉ nhận hồ sơ mặc định** |

## 🚀 Cài đặt (2 bước)

1. Cài tiện ích **Tampermonkey** cho trình duyệt: [Chrome / Cốc Cốc / Edge](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)
   - Chrome bản mới: vào `chrome://extensions` → bật **Developer mode** (Chế độ dành cho nhà phát triển) để userscript chạy được.
2. Bấm link dưới → Tampermonkey mở trang cài → bấm **Cài đặt / Install**:

### 👉 [CÀI ĐẶT GHN TOOLS](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-tools.user.js)

Script **tự cập nhật** khi có bản mới (Tampermonkey kiểm tra định kỳ; muốn cập nhật ngay: Dashboard → *Check for userscript updates*).

## 📖 Sử dụng

1. Đăng nhập `noibo.ghn.vn` (tool dùng đúng phiên đăng nhập này, không cần dán token).
2. Bấm nút tròn **✚ Trợ năng** góc phải dưới → chọn tính năng.
3. ✅ **Sẵn sàng** = phiên hợp lệ · ⛔ = chưa đăng nhập / hết phiên → đăng nhập lại noibo.
4. 👤 **Người dùng** lấy cố định theo tài khoản đăng nhập. Tool **chỉ tạo phiếu cho cấp dưới trực tiếp** của bạn; NV khác bị từ chối.

### Nghỉ việc
- Dán ID nhân viên, mỗi dòng 1 ID → **Lọc dữ liệu**. Tool tự lấy tên, đơn vị, chức danh, ngày vào làm.
- Ngày bắt đầu nghỉ mặc định **hôm nay**; lý do, ngày, địa chỉ sửa trên từng thẻ hoặc **áp dụng cho tất cả**.
- Chọn **Người tạo**: Quản lý trực tiếp / Nhân viên.

### Nghỉ việc — sổ địa chỉ nhận hồ sơ
- Lưu **nhiều địa chỉ**, đặt 1 địa chỉ **⭐ mặc định**; đã có địa chỉ thì form ẩn, bấm **➕ Thêm địa chỉ mới** khi cần.
- Sau khi lọc: chọn địa chỉ **riêng từng NV**, hoặc **Áp dụng 1 địa chỉ cho tất cả**.

## ⚠️ Lưu ý
- Nếu còn cài script cũ (*GHN Bulk Miễn Phạt Check-in*, *GHN Bulk Nghỉ Việc*) → **tắt/xoá** đi, chỉ giữ *GHN Tools*.
- Script không lưu và không gửi token ra ngoài; chỉ gọi API `online-gateway.ghn.vn` bằng phiên đăng nhập của chính người dùng.
- Luôn kiểm tra hộp xác nhận trước khi tạo phiếu hàng loạt.

---

# 📊 GHN Ticket Dashboard (TNT)

Dashboard phiếu `noibo.ghn.vn/ghn-ticket`: KPI & biểu đồ, chi tiết/phản hồi phiếu, **tự gán chuyến Lastmile**, báo **Gtalk** về chat riêng, tra đơn/POD/in đơn, **💸 Phiếu bị phạt** (SLA 2h, 20.000đ/giờ trễ).

### 👉 [CÀI ĐẶT GHN TICKET DASHBOARD](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-ticket-dashboard.user.js)

- Cần Tampermonkey như mục trên; script **tự cập nhật** từ link này.
- Mở `noibo.ghn.vn/ghn-ticket` → nút **📊** góc phải dưới. Để tự gán chuyến: mở thêm 1 tab `nhanh.ghn.vn` (Lastmile).
- Nếu trước đây cài bằng file tay: xoá bản cũ trong Tampermonkey rồi cài lại từ link trên để nhận cập nhật tự động.

---

# 📦 Nhả mã & Thất lạc kiện — KTC (nhanh.ghn.vn)

Userscript quét kiện trên **KTC & Vận tải**, tìm:

| Loại | Điều kiện |
|---|---|
| 🟠 **Nhả mã** | Kiện **Kết thúc** nhưng còn đơn **chưa rã** |
| 🔴 **Thất lạc kiện** | Kiện đã **xuất ≥ N ngày** (mặc định 3, tính từ lúc xuất tại kho kiểm tra) nhưng chưa nhận / chưa rã |

**Theo chiều kiện:**
- *Kiện rời kho*: trích cam **Đóng kiện + Xuất kiện** → phiếu *Kiện hàng bị thiếu đơn*.
- *Kiện đến kho*: hiển thị **thời gian nhận kiện / rã kiện** tại kho mình, trích cam **Nhận kiện + Rã kiện**; kiện **quá N ngày vẫn đang luân chuyển** → phiếu *Kiện hàng bị thất lạc* (`kien_that_lac`).
  Script dò chuyến chở kiện có **ghé kho mình**, lấy giờ **xe tới / xe rời thực tế** và trích cam (dùng nhóm *Camera NHẬN kiện*) để chứng minh xe tới mà không dỡ kiện; nếu chuyến **không ghé kho** thì ghi rõ lịch trình (nghi xếp nhầm chuyến).

Mỗi kiện là 1 thẻ: thời gian **đóng / xuất kiện**, **mã chuyến, mã chuyến đối tác, tài xế, SĐT, biển số**, danh sách đơn chưa rã, nút **▶ Camera** (thời điểm − 30s) và **📝 Báo phiếu**:
tự tạo **đánh dấu camera** (cam đóng kiện + cam xuất kiện) → mở phiếu *Kiện hàng bị thiếu đơn* trên `noibo.ghn.vn` và **điền sẵn** (không tự bấm Tạo phiếu).

## 🆕 Có gì mới — v4.7.0

- **Nút cập nhật ngay trong giao diện** (v4.7): cạnh tiêu đề hiện phiên bản đang dùng; khi GitHub có bản mới sẽ hiện nút xanh **⬆ Cập nhật vX** → bấm để Tampermonkey cập nhật. Bấm vào số phiên bản để kiểm tra thủ công.
- **Kiện đến kho thất lạc**: tự tìm chuyến chở kiện có ghé kho mình → lấy giờ **xe tới / xe rời thực tế** → cắt **cam Xe tới + cam Xe rời** (dùng *Camera NHẬN kiện*) → phiếu **Kiện hàng bị thất lạc** ghi rõ *xe tới mà không dỡ kiện* hoặc *chuyến không ghé kho*.
- **Kiện đến kho** (v4.5): hiển thị **thời gian nhận kiện / rã kiện**, cắt **cam Nhận + cam Rã** tại kho mình.
- **Mốc xuất kiện** (v4.4): lấy giờ xuất **tại kho đang kiểm tra**, không còn lấy lần lên xe ở kho sau.
- **Cấu hình camera** (v4.3): chọn từ danh sách, tách riêng cam **Đóng / Xuất / Nhận / Rã**, mỗi loại chọn được nhiều cam.

### 👉 [CẬP NHẬT NGAY NHẢ MÃ v4.7.0](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-nha-ma-that-lac.user.js)

> Sau khi cập nhật: vào **⚙︎ Camera** chọn **Camera NHẬN kiện** và **Camera RÃ kiện** cho kho (1 lần).

## 🚀 Cài đặt

1. Cài **Tampermonkey** (như trên), bật **Developer mode** nếu Chrome yêu cầu.
2. Bấm link → **Cài đặt / Install** → cho phép chạy trên `noibo.ghn.vn` khi được hỏi:

### 👉 [CÀI ĐẶT NHẢ MÃ & THẤT LẠC KIỆN](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-nha-ma-that-lac.user.js)

Script **tự cập nhật** khi có bản mới.

## 📖 Sử dụng

1. Mở **KTC & Vận tải** → menu *Quản lý kiện hàng* → **Nhả mã & Thất lạc kiện** (trang Lastmile: menu *Báo cáo*).
2. Chọn khoảng ngày (Hôm nay / 3N / 7N / 14N / 30N) → **⟳ Quét dữ liệu**.
3. **⚙︎ Camera** (làm 1 lần mỗi kho): **⟳ Tải danh sách camera của kho** → tích chọn cam **Đóng kiện**, **Xuất kiện**, **Nhận kiện**, **Rã kiện** (mỗi loại chọn được nhiều cam) → Lưu. Có thể nhập MSNV để tự **chia sẻ đánh dấu** cho người xử lý phiếu.
4. Bấm **📝 Báo phiếu** trên thẻ → để yên tab camera chạy ~20–40s → tab tự chuyển sang phiếu đã điền → kiểm tra, đính kèm, tự bấm **Tạo phiếu**.

## ⚠️ Lưu ý
- Dùng đúng phiên đăng nhập của trang (gọi lại hàm có sẵn của KTC / thao tác trên giao diện Camera), **không đọc hay gửi token** ra ngoài.
- Dữ liệu kiện được lưu trên máy: lần quét sau chỉ gọi lại API **kiểm tra đơn chưa rã** cho kiện có thay đổi.
- Đánh dấu camera hết hạn sau **30 ngày** (theo Trung tâm Camera).

---

# Backlog luân chuyển & quá hạn — nhanh.ghn.vn

Userscript thêm mục **Báo cáo › Backlog luân chuyển & quá hạn** trên `nhanh.ghn.vn`: mỗi đơn là 1 thẻ (lưới 4×4 / 5×5) có nút **Copy** gửi NV.

| Nhóm | Ngưỡng | NV hiển thị | Phạt |
|---|---|---|---|
| LC giao / LC trả | 36 / 48 / 72 / 96h | NV lấy thành công / NV giao cuối | 500đ (mốc H48) |
| Giao ≥96h / Ưu tiên giao | từ 96h | NV giao trước đó | 3.000đ |
| Trả ≥96h | từ 96h | NV lấy thành công · không có → NVXL nhận điểm | 1.000đ |

### 👉 [CÀI ĐẶT BACKLOG LUÂN CHUYỂN & QUÁ HẠN](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-backlog-luan-chuyen.user.js)

> **v2.1.3 – giao diện thẻ:** tên + mã NV ngang hàng mã đơn; loại backlog + giờ tồn sang phải; nút Copy/⟳ nổi góc dưới phải.
>
> **v2.1.2 – đơn trả hiện Địa chỉ người nhận** (nơi NV giao cuối đã giao) trên thẻ, tin copy và CSV.
>
> **v2.1.1 – sửa Tra mã:** phân loại đúng **LC trả / LC giao / tại kho giao / tại kho trả** theo kho hiện tại so với kho giao/trả; trạng thái tiếng Việt (*Lưu kho trả*, *Lưu kho giao*…).
>
> **v2.1.0 – nút ⬆ Cập nhật trong bảng:** mở bảng là tự kiểm tra bản mới (1 lần/giờ); có bản mới hiện nút xanh **⬆ Cập nhật vX** → bấm → Tampermonkey **Update**. Bấm số phiên bản dưới tiêu đề để kiểm tra ngay.
>
> **v2.0.0 – 🔎 Tra mã chủ động.** Đã cài rồi: bấm lại link trên → Tampermonkey hiện **Cập nhật / Update** (ghi đè bản cũ, giữ nguyên lịch sử & quyền Tra cứu nội bộ).
> Nếu Tampermonkey hiện **Cài đặt** thay vì Cập nhật: bạn đang có bản dán tay tên cũ *"GHN – Backlog Luân chuyển ≥36h (thẻ NV)"* → xoá bản đó, giữ bản cài từ link.

- COD: đơn giao lấy trên nhanh.ghn.vn; đơn trả và đơn LC giao lấy tại kho lấy COD trên **Tra cứu nội bộ** (bấm nút 🔑 *Cấp quyền Tra cứu nội bộ* trong bảng, khi cài Tampermonkey hỏi quyền `fe-online-gateway.ghn.vn` → cho phép).
- Mỗi mã chỉ tra 1 lần rồi lưu lịch sử (IndexedDB); icon 🗑 trong bảng để xem dung lượng / dọn lịch sử (tự xoá sau 15/20/30 ngày).
- Mở SĐT người nhận dùng API chính thức của hệ thống → có ghi log "Xem thông tin người nhận".
- **🔎 Tra mã (v2.0):** bấm nút *🔎 Tra mã* trong bảng → dán mã đơn (mỗi dòng 1 mã hoặc cách nhau dấu phẩy) → *Tra cứu* (hoặc Ctrl+Enter). Thẻ hiện ở tab **🔎 Tra mã**: NV giao trước đó / NV lấy thành công, người gửi/nhận, COD. Mã đã tra được **lưu lại** (danh sách + dữ liệu) – tra lại không tốn request, mở bảng lần sau vẫn thấy.
