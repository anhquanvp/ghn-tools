# GHN Tools — Trợ năng noibo.ghn.vn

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
