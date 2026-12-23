# Kế hoạch & Checklist Triển khai: Nâng cấp Toàn diện 7 Hạng mục Nghiệp vụ (TUAF Scheduler v2)

- **Mã kế hoạch:** `PLAN-TUAF-V2-7FEATURES-202612`
- **Risk Lane:** `high-risk` (liên quan nhiều phân hệ: Backend, PostgreSQL, SQL Server TUAF read-only, Admin Web, Mobile App, Email SMTP & Push Notification)
- **Trạng thái:** `Hoàn thành 5/5 Phases (US-V2-01 → US-V2-05) — 120/120 unit tests PASS`
- **Ngày lập:** `2026-12-23`

---

## 1. Quy tắc Nghiệp vụ đã chốt với Người dùng (Authority)

1. **Thanh tra & LMS (Hạng mục 1):**
   - Đọc dữ liệu đăng ký trực tuyến từ `PLAN_SuKienTinChi_TC_KhauBai` (`ID_hinh_thuc_giang = 2`, kết hợp `PLAN_HinhThucGiang`).
   - Công thức **Giờ chuẩn**: `1 tiết Lý thuyết = 1 giờ chuẩn`, `2 tiết Thực hành = 1 giờ chuẩn` → `Giờ chuẩn = LT + (TH / 2)` (VD: `30 LT + 30 TH = 45 giờ chuẩn`).
   - Giới hạn LMS tối đa: **`<= 30%` tổng giờ chuẩn** của lớp học phần (VD: 45 giờ chuẩn → tối đa `13.5 giờ chuẩn`). Hiển thị số giờ LMS đã đăng ký và `%` ngay trên thẻ lớp thanh tra; cảnh báo màu đỏ nếu vượt `30%`.
   - Bổ sung trạng thái/lý do thanh tra mới: **`lms` ("Học LMS")** (không tính lỗi vi phạm).
2. **Thanh tra ghi lỗi → Gửi Email trường + Push App (Hạng mục 5):**
   - Khi thanh tra ghi nhận lỗi: **`absent` (Bỏ giờ/Vắng)**, **`late` (Đi muộn)**, **`early_leave` (Về sớm)**, và **`rescheduled` với `hasPermission = false` (Tự ý đổi giờ không phép)** → tự động gửi **CẢ Email trường (`@tuaf.edu.vn` từ `HR_LYLICH.Email`) LẪN Push Notification trên App** cho giảng viên.
   - Các trạng thái **`on_time` (Đúng giờ)**, **`pending` (Chưa kiểm tra)**, **`exempt` (Được miễn)**, **`lms` (Học LMS)**, **`rescheduled` có phép** → **KHÔNG gửi email / push lỗi**.
3. **Chuẩn hóa Khung Chương trình Đào tạo (Hạng mục mới #5):**
   - Bắt buộc lấy đúng theo **Hệ đào tạo, Ngành đào tạo, Khóa và Lớp** của sinh viên (`STU_DanhSach.ID_dt_sv` → `STU_Lop.ID_dt`, `ID_he`, `ID_chuyen_nganh`, `Khoa_hoc`). **Loại bỏ fallback cứng `7480201 - K56`**.
   - Hiển thị đầy đủ **tổng môn** và các môn phân bổ từ **Học kỳ 1 đến lúc học môn tốt nghiệp** (hỗ trợ động `8, 9, 10+` học kỳ theo `PLAN_ChuongTrinhDaoTao.So_ky_hoc` / `MAX(Ky_thu)`, bỏ giới hạn cứng `<= 8`).
   - Nguyên tắc tính **tổng tín chỉ tích lũy / tốt nghiệp**:
     - **Ngành Cử nhân**: KHÔNG tính **GDTC**, **GDQP** và **các môn Rèn nghề**.
     - **Ngành Kỹ sư & Thú y**: CHỈ không tính **GDTC** và **GDQP** (**CÓ tính** các môn Rèn nghề).
4. **Điểm danh Giảng viên (Hạng mục 4):**
   - Lưu vào bảng PostgreSQL riêng (`AttendanceSessions` + `StudentAttendances` mở rộng lưu `idLopTc`, `sessionPeriods`, `absentPeriods`, `latePeriods`).
   - Khi nhấn điểm danh SV:
     - **Vắng / Có phép**: cho chọn nhanh **Vắng cả buổi** (`N tiết`) hoặc **Vắng 1 tiết / tùy chọn số tiết (`1..N`)**.
     - **Đi muộn**: hiển thị rõ tùy chọn quy đổi tiết trên UI cho GV (VD: mặc định chọn nhanh `1 tiết` hoặc `0 tiết — chỉ nhắc nhở`, hiển thị badge rõ ràng trên từng SV để GV chủ động quyết định).
   - **Ngưỡng 20%**: tính theo **`Tổng số tiết nghỉ (cả không phép + có phép + tiết quy đổi muộn nếu GV tính) / Tổng số tiết của lớp học phần`**. Cảnh báo sớm từ `>= 15%` và cảnh báo đỏ cấm thi từ `>= 20%`.
   - Sau khi lưu điểm danh: gửi thông báo (Push + In-App) tới **GVCN** và **chính SV bị điểm danh**.
   - Giảng viên có thể **Xuất danh sách lớp giảng dạy kèm ma trận điểm danh** ra file Excel (`.xlsx`).
5. **Chữ ký điện tử & Luồng ký duyệt Một cửa (Hạng mục 3):**
   - Chữ ký trên App là **vẽ tay trên màn hình hoặc tải ảnh chữ ký lên**, gắn định danh tài khoản + timestamp + QR xác thực nội bộ (không cần bên thứ 3).
   - Lưu sẵn chữ ký trong hồ sơ cho **SV, GVCN, BCN Khoa**.
   - Đơn chỉ cần chữ ký SV → tự chèn thông tin hệ thống + chữ ký SV vào PDF → chuyển thẳng Cán bộ phòng phụ trách (không cần in/scan).
   - Thủ tục cần chữ ký GVCN / BCN Khoa → SV nhấn **"Xin chữ ký"** → `pending_gvcn` (GVCN ký) → `pending_faculty` (BCN Khoa ký) → tự động chèn đủ chữ ký vào PDF → chuyển Cán bộ phòng ban phụ trách.
   - Bổ sung mục **Cấu hình Ban Chủ nhiệm Khoa** trên Admin Portal (bù dữ liệu `HR_LYLICH` hiện mới có 4 cán bộ gắn chức vụ Trưởng/Phó khoa).
6. **Sinh viên Hoãn thi → Đăng ký Thi ghép (Hạng mục 2):**
   - Đọc danh sách SV hoãn thi từ `MARK_TochucThiChiTiet_TC` (`Hoan_thi = 1`) đối chiếu với đợt thi sắp tới (`TCT_DotThi`, `TCT_DotThi_Mon`).
   - Gửi Push + In-App thông báo đợt thi sắp tới có môn SV đã hoãn → nhấn **"Đăng ký thi ghép"** → chuyển thẳng sang **Một cửa** mở form `DANG_KY_THI_GHEP` đã điền sẵn thông tin + gắn sẵn chữ ký.
7. **Cảnh báo sớm SV sắp ra trường & Báo môn F mở lớp trước đợt ĐKHP (Hạng mục 6):**
   - Quét SV sắp ra trường (dựa trên bộ tính CTĐT chuẩn ở Phase 2) → cảnh báo đồng thời cho **SV, GVCN và BCN Khoa**.
   - Trước mỗi đợt ĐKHP (`PLAN_HocKyDangKy_TC`), đối chiếu môn điểm `F` chưa học lại đạt với lớp dự kiến mở (`PLAN_MonTinChi_TC` / `PLAN_LopTinChi_TC`) → Push + In-App báo cho SV.

---

## 2. Checklist Triển khai & Kiểm thử theo từng Giai đoạn (5 Phases)

### PHASE 1 (`US-V2-01`): Thanh tra LMS (30% giờ chuẩn) + Lý do "Học LMS" + Auto Email & Push khi ghi lỗi — ✅ DONE
- [x] **P1.1 — DB & Model**: Bổ sung `'lms'` vào ENUM `status` của [Attendance.js](file:///home/trieuhoa/lichhoc-app/backend/models/Attendance.js) (kèm migration an toàn cho PostgreSQL `ALTER TYPE ... ADD VALUE IF NOT EXISTS 'lms'`) và lưu trạng thái gửi cảnh báo (`alertSentAt`, `alertEmailStatus`, `alertPushStatus`).
- [x] **P1.2 — Truy vấn LMS SQL Server**: Tạo helper tính `Tuan_thu` và cập nhật `getInspectorClassesByDate` trong [tuafQueries.js](file:///home/trieuhoa/lichhoc-app/backend/services/tuafQueries.js) để đọc `PLAN_SuKienTinChi_TC_KhauBai` (`ID_hinh_thuc_giang = 2`) + `PLAN_MonTinChi_TC` (`Ly_thuyet`, `Thuc_hanh`, `So_tin_chi`).
- [x] **P1.3 — Bộ tính giờ chuẩn LMS (Pure Logic)**: Tạo `backend/utils/lmsCalculator.js` tính:
  - `totalStandardHours = LT + (TH / 2)`
  - `registeredLmsHours = SUM(So_tiet_lt + So_tiet_th / 2)` (cho các buổi `ID_hinh_thuc_giang = 2` của lớp học phần)
  - `lmsPercent = round((registeredLmsHours / totalStandardHours) * 100, 1)`
  - `isOverLimit = lmsPercent > 30`
  - `isSessionLms`: buổi học ngày đang xem có đăng ký Trực tuyến hay không.
- [x] **P1.4 — Auto Email trường + Push Notification lỗi Thanh tra**:
  - Tra cứu `Email` (`@tuaf.edu.vn`) và `User.id` của giảng viên theo `ID_cb` / `lecturerId`.
  - Tạo hàm gửi Email cảnh báo riêng cho giảng viên trong [emailReportService.js](file:///home/trieuhoa/lichhoc-app/backend/services/emailReportService.js) + xếp hàng Push Notification vào `NotificationOutbox`.
  - Tích hợp vào `POST /api/inspector/attendance` trong [inspector.js](file:///home/trieuhoa/lichhoc-app/backend/routes/inspector.js):
    - Kích hoạt khi: `absent`, `late`, `early_leave`, hoặc (`rescheduled` && `hasPermission === false`).
    - KHÔNG kích hoạt khi: `on_time`, `pending`, `exempt`, `lms`, hoặc (`rescheduled` && `hasPermission === true`).
    - Chống gửi trùng nếu cập nhật lại cùng lỗi mà không đổi trạng thái lỗi.
- [x] **P1.5 — Cập nhật thống kê & Mobile UI**:
  - Cập nhật [attendanceStats.js](file:///home/trieuhoa/lichhoc-app/backend/utils/attendanceStats.js) và báo cáo email tổng hợp để thống kê riêng `lms` (không tính là vi phạm).
  - Cập nhật [AttendanceScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/inspector/AttendanceScreen.js): hiển thị badge **Học LMS (Trực tuyến)**, hiển thị `LMS: X / Y giờ chuẩn (Z%)` (màu xanh nếu `<=30%`, màu đỏ cảnh báo nếu `>30%`), thêm nút chọn trạng thái **"Học LMS"** trong modal thanh tra & bộ lọc.
- [x] **P1.6 — Kiểm thử Phase 1 (Test Plan)**:
  - Unit test `backend/tests/inspectorLmsAndAlerts.test.js`: **10/10 PASS** (tổng **98/98 PASS** toàn backend).
  - Integration test trực tiếp với dữ liệu thật ngày `2026-11-26` trên `ESS_TUAF_NEW_2` (read-only): 100 lớp, 20 lớp có LMS, 6 lớp có buổi LMS đúng ngày, 6 lớp vượt ngưỡng 30%, tra cứu email `@tuaf.edu.vn` thành công.
  - Kiểm tra cú pháp JSX [AttendanceScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/inspector/AttendanceScreen.js): **PASS**.

---

### PHASE 2 (`US-V2-02`): Chuẩn hóa Khung Chương trình Đào tạo (CTĐT) theo Hệ / Ngành / Khóa / Lớp & Quy tắc Tín chỉ — ✅ DONE
- [x] **P2.1 — Khảo sát & Truy vấn CTĐT chính xác từ SQL Server**:
  - Cập nhật `getStudentCurriculumSummary` & `getStudentCurriculum` trong [tuafQueries.js](file:///home/trieuhoa/lichhoc-app/backend/services/tuafQueries.js) lấy đúng từ `STU_DanhSach`, `STU_Lop`, `dmHe` (Hệ đào tạo), `dmChuyenNganh`, `dmNganh`, `dmKhoa` và `PLAN_ChuongTrinhDaoTaoChiTiet` (bỏ giới hạn cứng `Ky_thu <= 8`, lấy đầy đủ từ HK1 → kỳ môn tốt nghiệp).
- [x] **P2.2 — Bộ quy tắc phân loại môn & tính tổng tín chỉ (Pure Logic)**: Tạo [curriculumRules.js](file:///home/trieuhoa/lichhoc-app/backend/utils/curriculumRules.js) và tích hợp vào `GET /api/curriculum` ([schedule.js](file:///home/trieuhoa/lichhoc-app/backend/routes/schedule.js)):
  - Loại bỏ hoàn toàn fallback cứng `7480201 - K56`.
  - Phân loại chuẩn `bachelor` (Cử nhân: loại GDTC, GDQP, Rèn nghề) vs `engineer` / `vet` (Kỹ sư & Bác sĩ Thú y: chỉ loại GDTC, GDQP, CÓ tính Rèn nghề).
  - Nhóm học kỳ động từ `1..maxSemester` (hỗ trợ 7, 8, 9, 10+ học kỳ).
- [x] **P2.3 — Cập nhật Mobile UI [CurriculumView.js](file:///home/trieuhoa/lichhoc-app/mobile/components/CurriculumView.js)**:
  - Hiển thị banner thông tin Hệ đào tạo, Khóa, Lớp, Ngành, Bậc đào tạo, khoảng kỳ học (`HK 1 → HK N`), tổng môn và quy tắc tín chỉ đúng bậc.
  - Gắn nhãn rõ ràng cho môn `Điều kiện (0 TC)`, `Rèn nghề (Không tính TC)` / `Rèn nghề` và `Tốt nghiệp`.
- [x] **P2.4 — Kiểm thử Phase 2 (Test Plan)**:
  - Unit test `backend/tests/curriculumRules.test.js`: **5/5 PASS** (tổng **103/103 PASS** toàn backend).
  - Đối soát trực tiếp dữ liệu thật trên `ESS_TUAF_NEW_2` cho 3 SV đại diện:
    - Cử nhân `KTNN 56` (`ID_dt=1033`): HK 1→7, 51 môn, **126 TC** (loại 3 TC GDTC/GDQP + 5 TC Rèn nghề).
    - Kỹ sư `CNTP 56` (`ID_dt=1030`): HK 1→8, 61 môn, **152 TC** (chỉ loại 3 TC GDTC/GDQP, giữ Rèn nghề).
    - Bác sĩ Thú y `TY 56N01` (`ID_dt=1027`): HK 1→9, 62 môn, **167 TC** (chỉ loại 3 TC GDTC/GDQP).
  - Kiểm tra cú pháp JSX [CurriculumView.js](file:///home/trieuhoa/lichhoc-app/mobile/components/CurriculumView.js): **PASS**.

---

### PHASE 3 (`US-V2-03`): Điểm danh Giảng viên (Bảng riêng, vắng buổi/tiết/muộn, thông báo GVCN & SV, cảnh báo 20% & Xuất Excel) — ✅ DONE
- [x] **P3.1 — Thiết kế DB riêng cho Điểm danh**:
  - Tạo model [AttendanceSession.js](file:///home/trieuhoa/lichhoc-app/backend/models/AttendanceSession.js) và đăng ký trong [db.js](file:///home/trieuhoa/lichhoc-app/backend/config/db.js).
  - Mở rộng [StudentAttendance.js](file:///home/trieuhoa/lichhoc-app/backend/models/StudentAttendance.js) thêm `sessionId`, `idLopTc`, `sessionPeriods`, `absentPeriods`, `latePeriods` + index `(idLopTc, studentCode)`.
- [x] **P3.2 — Bộ tính chuyên cần & ngưỡng 20% + Bộ xuất Excel thuần Node.js**:
  - Tạo [attendanceThreshold.js](file:///home/trieuhoa/lichhoc-app/backend/utils/attendanceThreshold.js) (tính tổng tiết nghỉ bao gồm vắng không phép + vắng có phép + tiết quy đổi muộn; cảnh báo sớm từ `15%`, cấm thi từ `>= 20%`).
  - Tạo [xlsxBuilder.js](file:///home/trieuhoa/lichhoc-app/backend/utils/xlsxBuilder.js) xuất `.xlsx` chuẩn OOXML thuần Node.js (hỗ trợ tiếng Việt UTF-8, chống Formula Injection & XML Injection).
- [x] **P3.3 — API Điểm danh, Thông báo 2 chiều & Xuất Excel**:
  - Thêm `getClassCourseMetadata` trong [tuafQueries.js](file:///home/trieuhoa/lichhoc-app/backend/services/tuafQueries.js) lấy tổng tiết thực tế của môn học.
  - Tạo [lecturerAttendanceService.js](file:///home/trieuhoa/lichhoc-app/backend/services/lecturerAttendanceService.js) và nâng cấp `GET/POST /api/lecturer/attendance`, bổ sung `GET /api/lecturer/classes/:idLopTc/attendance/summary` và `GET /api/lecturer/classes/:idLopTc/attendance/export` trong [lecturer.js](file:///home/trieuhoa/lichhoc-app/backend/routes/lecturer.js).
  - Tự động gửi thông báo (In-App + Push) tới **cả GVCN lẫn chính SV bị điểm danh** kèm cảnh báo ngưỡng 15%/20%.
- [x] **P3.4 — Mobile UI ([StudentAttendanceScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/lecturer/StudentAttendanceScreen.js), [ClassListScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/lecturer/ClassListScreen.js), [api.js](file:///home/trieuhoa/lichhoc-app/mobile/services/api.js))**:
  - Bật nút **Lưu điểm danh** (`SHOW_SAVE_BUTTON = true`), thêm thanh quy ước đi muộn (`Tính 1 tiết` / `Chỉ nhắc 0t`), chọn nhanh *Vắng cả buổi (Nt)* hoặc *1..N tiết*, preview `% nghỉ` lũy kế theo thời gian thực và nút **Xuất Excel**.
- [x] **P3.5 — Kiểm thử Phase 3 (Test Plan)**:
  - Unit test `backend/tests/attendanceThreshold.test.js`: **6/6 PASS** (tổng **109/109 PASS** toàn backend).
  - Kiểm tra dữ liệu thật lớp `ID_lop_tc = 12009` (`Công nghệ chế biến chè, cà phê_CNTP 55`, 60 tiết, 16 SV) xuất `.xlsx` chuẩn (3.829 bytes) thành công.
  - Kiểm tra cú pháp JS/JSX Mobile (`StudentAttendanceScreen.js`, `ClassListScreen.js`, `api.js`): **PASS**.

---

### PHASE 4 (`US-V2-04`): Chữ ký điện tử (SV / GVCN / BCN Khoa), Luồng duyệt Một cửa nhiều cấp & Hoãn thi → Thi ghép — ✅ DONE
- [x] **P4.1 — Quản lý Chữ ký cá nhân & Cấu hình BCN Khoa**:
  - Tạo model [UserSignature.js](file:///home/trieuhoa/lichhoc-app/backend/models/UserSignature.js) và [FacultyLeader.js](file:///home/trieuhoa/lichhoc-app/backend/models/FacultyLeader.js), đăng ký trong [db.js](file:///home/trieuhoa/lichhoc-app/backend/config/db.js).
  - Thêm API `/api/services/signatures/me` (`GET/POST/DELETE`) gắn định danh SHA-256 theo tài khoản & Admin API `/api/admin/services/faculty-leaders` (`GET/POST/DELETE`).
- [x] **P4.2 — Luồng ký duyệt Một cửa nhiều cấp & Đơn điện tử nhúng chữ ký**:
  - Tạo bộ quy tắc thuần [oneStopApprovalFlow.js](file:///home/trieuhoa/lichhoc-app/backend/utils/oneStopApprovalFlow.js), mở rộng [ServiceCatalog.js](file:///home/trieuhoa/lichhoc-app/backend/models/ServiceCatalog.js) (`approvalFlow`) và [ServiceRequest.js](file:///home/trieuhoa/lichhoc-app/backend/models/ServiceRequest.js) (`pending_gvcn`, `pending_faculty`, chữ ký 3 cấp, `signedFormPdfUrl`).
  - Nâng cấp [oneStopPdfService.js](file:///home/trieuhoa/lichhoc-app/backend/services/oneStopPdfService.js) (`renderSignedApplicationFormHtml` & `saveSignedApplicationForm`) tự động điền thông tin hệ thống + nhúng ảnh chữ ký các cấp + QR xác thực (không cần in/scan lại).
  - Tích hợp luồng ký duyệt `SV → GVCN (/homeroom/:idLop/requests/:id/sign) → BCN Khoa (/faculty/requests/:id/sign) → Cán bộ phòng` trong [oneStopRoutes.js](file:///home/trieuhoa/lichhoc-app/backend/routes/oneStopRoutes.js).
- [x] **P4.3 — Hoãn thi → Push thông báo đợt thi sắp tới → Đăng ký Thi ghép**:
  - Thêm thủ tục `DANG_KY_THI_GHEP` (mở sẵn Giai đoạn 1) vào [oneStopSeeder.js](file:///home/trieuhoa/lichhoc-app/backend/services/oneStopSeeder.js).
  - Tạo [deferredExamService.js](file:///home/trieuhoa/lichhoc-app/backend/services/deferredExamService.js) (đối soát `MARK_TochucThiChiTiet_TC.Hoan_thi = 1` với `TCT_DotThi` / `TCT_DotThi_Mon`), gắn lịch cron 07:30 sáng hàng ngày trong [oneStopSlaJob.js](file:///home/trieuhoa/lichhoc-app/backend/jobs/oneStopSlaJob.js) và API `GET /api/services/deferred-exams/opportunities`.
- [x] **P4.4 — Mobile UI Chữ ký, Duyệt đơn & Deep-link Thi ghép**:
  - Tạo [SignaturePadModal.js](file:///home/trieuhoa/lichhoc-app/mobile/components/SignaturePadModal.js) (vẽ tay trên Canvas + tải ảnh chữ ký bằng WebView, không cần thư viện ngoài).
  - Cập nhật [OneStopServiceScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/OneStopServiceScreen.js), [ProfileScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/ProfileScreen.js), [HomeroomScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/lecturer/HomeroomScreen.js), [StaffOneStopScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/lecturer/StaffOneStopScreen.js) và [api.js](file:///home/trieuhoa/lichhoc-app/mobile/services/api.js).
- [x] **P4.5 — Kiểm thử Phase 4 (Test Plan)**:
  - Unit test `oneStopSignatureFlow.test.js` (4/4 PASS) + `deferredExamMatching.test.js` (2/2 PASS) → tổng **115/115 PASS** toàn backend.
  - Kiểm tra truy vấn thật trên `ESS_TUAF_NEW_2`: đọc thành công **1.125 lượt môn tổ chức thi** thuộc các đợt thi sắp tới (`TCT_DotThi` + `TCT_DotThi_Mon`).
  - Kiểm tra cú pháp JS/JSX cả 6 file Mobile: **PASS**.

---

### PHASE 5 (`US-V2-05`): Cảnh báo sớm SV sắp ra trường (SV + GVCN + BCN Khoa) & Báo lớp mở môn F trước đợt ĐKHP — ✅ DONE
- [x] **P5.1 — Service Cảnh báo sớm SV sắp ra trường ([graduationWarningService.js](file:///home/trieuhoa/lichhoc-app/backend/services/graduationWarningService.js))**:
  - Tái sử dụng trực tiếp bộ tính CTĐT chuẩn của **Phase 2** (`curriculumRules.js`).
  - Đánh giá 4 tiêu chí rủi ro: (1) Tín chỉ còn thiếu (chuẩn Cử nhân vs Kỹ sư/Thú y), (2) Số môn điểm `F` chưa trả nợ (loại trừ môn F đã học lại đạt), (3) CPA dưới ngưỡng an toàn (`< 2.0` / `< 2.3`), (4) 4 chuẩn đầu ra (GDTC, GDQP, Tin học, Ngoại ngữ).
  - Lưu snapshot cảnh báo vào bảng [GraduationWarning.js](file:///home/trieuhoa/lichhoc-app/backend/models/GraduationWarning.js) + bắn thông báo đồng thời tới 3 đối tượng: **Sinh viên** (Push), **GVCN** (Push + HomeroomNotification), **Ban Chủ nhiệm Khoa** (Push + Email HTML tổng hợp).
- [x] **P5.2 — Service Thông báo môn điểm F sắp mở lớp trước đợt ĐKHP ([retakeClassAlertService.js](file:///home/trieuhoa/lichhoc-app/backend/services/retakeClassAlertService.js))**:
  - Quét `PLAN_HocKyDangKy_TC` + `PLAN_MonTinChi_TC` + `PLAN_LopTinChi_TC` đối chiếu môn điểm `F` chưa học lại đạt của từng SV → Push Notification + hiển thị trên App (chống gửi trùng theo `Ky_dang_ky + courseCode`).
- [x] **P5.3 — API, Cron Job & Mobile UI**:
  - Thêm Cron Job tự động Thứ 2 & Thứ 5 lúc 08:00 giờ VN trong [oneStopSlaJob.js](file:///home/trieuhoa/lichhoc-app/backend/jobs/oneStopSlaJob.js) + Admin trigger `POST /api/admin/services/retake-classes/scan`.
  - Bổ sung API: `GET /api/graduation-warning/me`, `GET /api/retake-classes/opportunities`, `GET /api/lecturer/homeroom/:idLop/graduation-warnings`, `GET /api/lecturer/faculty/graduation-warnings`.
  - Cập nhật Mobile App: thẻ cảnh báo tốt nghiệp & môn F mở lớp trong [CurriculumView.js](file:///home/trieuhoa/lichhoc-app/mobile/components/CurriculumView.js), tab **Cảnh báo TN** cho GVCN trong [HomeroomScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/lecturer/HomeroomScreen.js), mục **Cảnh Báo Tốt Nghiệp** cho BCN Khoa trong [LecturerUtilitiesScreen.js](file:///home/trieuhoa/lichhoc-app/mobile/screens/lecturer/LecturerUtilitiesScreen.js).
- [x] **P5.4 — Kiểm thử Phase 5 (Test Plan)**:
  - Unit test `graduationWarning.test.js` (3/3 PASS) + `retakeClassAlert.test.js` (2/2 PASS) → tổng **120/120 PASS** toàn backend (15 file test, 0 thất bại).
  - Kiểm tra dữ liệu thật read-only trên `ESS_TUAF_NEW_2`: đọc thành công **1.146 môn học phần sắp mở lớp** (`kyDangKy=159`, `HK1 2026-2027`) và đánh giá cảnh báo tốt nghiệp cho lớp thật `KTNN- 56N05` (`ID_lop=1447`, Cử nhân).
  - Kiểm tra cú pháp JS/JSX toàn bộ file Mobile & Backend Phase 5: **PASS**.

---

## 3. Chiến lược Kiểm thử & Xác minh Bắt buộc sau mỗi Phase

Mỗi Phase chỉ được đánh dấu **Hoàn thành** khi đạt đủ 4 tiêu chí:
1. **Unit & Integration Test tự động (`npm test` trong `backend/`)**: Toàn bộ test cũ + test mới của Phase chạy **PASS 100%**, bao gồm cả ca đúng (Positive) và ca biên/bị chặn (Negative).
2. **Kiểm tra dữ liệu thật (Read-Only)**: Đối soát truy vấn SQL Server `ESS_TUAF_NEW_2` chạy sạch, không lỗi cú pháp, không ghi dữ liệu sang SQL Server trường.
3. **Kiểm tra Build / Syntax Mobile & Backend**: Không lỗi import/syntax JS/JSX, đảm bảo tương thích ngược cho tài khoản cũ.
4. **Cập nhật tiến độ**: Đánh dấu `[x]` trên checklist này + chạy `rig story update` / `rig trace` sau khi nghiệm thu xong từng Phase.
