# Kế hoạch & Checklist Triển khai: Hệ thống Khảo sát & Đánh giá Chất lượng Đa Đối Tượng (TUAF Survey v1)

- **Mã kế hoạch:** `PLAN-TUAF-SURVEY-202612`
- **Risk Lane:** `high-risk` (DB PostgreSQL ẩn danh 2 lớp, đọc `ESS_TUAF_NEW_2` read-only `QLDG_*`/`dmHe`/`HR_DM_DONVIQUANLY`, khóa/mở điểm real-time, Mobile SV & GV, Admin Web Portal)
- **Trạng thái:** `Hoàn thành 4/4 Phases (129/129 unit tests PASS)`
- **Ngày lập:** `2026-12-23`

---

## 1. Quy tắc Nghiệp vụ đã chốt với Người dùng (Authority)

1. **Nguồn bộ câu hỏi (Song song 2 nguồn):**
   - **Lấy/đồng bộ trực tiếp từ CSDL trường (`ESS_TUAF_NEW_2`)**: đọc 9 loại phiếu chuẩn (`QLDG_LoaiDanhGia` ID `12..21`), nhóm tiêu đề (`QLDG_TieuDe`), 262 câu hỏi (`QLDG_CauHoi`), thang trả lời (`QLDG_LoaiTraLoi` + `QLDG_LoaiTraLoi_Sub`).
   - **VÀ Import từ file** (`JSON` / `CSV` / `XLSX`) trên Admin Portal để nạp nhanh các bộ câu hỏi mới thầy/cô cung cấp sau.
2. **Đúng Đối tượng & Đúng Hệ đào tạo (`dmHe`):**
   - **Hệ Đại học (Undergraduate — `ID_he IN (1, 4, 6, 8, 12, 13, 14)` / `isDoi_tuong_SDH = false`)**: áp dụng phiếu Đại học (VD: `QLDG 14` đánh giá học phần ĐH, `QLDG 15` SV trước tốt nghiệp ĐH, `QLDG 18` SV tình nguyện).
   - **Hệ Sau đại học / SĐH (Postgraduate — `ID_he IN (3, 5, 11)` — Thạc sĩ, Tiến sĩ, CTTT SĐH / `isDoi_tuong_SDH = true`)**: áp dụng phiếu riêng Sau đại học (VD: `QLDG 21` Học viên Cao học về ĐBCL, hoặc phiếu đánh giá học phần SĐH riêng khi import).
   - **Giảng viên (`HR_LYLICH.isGiangVien = 1`)**: áp dụng phiếu Giảng viên (`QLDG 13` ĐBCL đào tạo, phiếu đánh giá cán bộ/đơn vị phục vụ).
   - **Cán bộ quản lý – Chuyên viên – Nhân viên (`isGiangVien = 0`)**: áp dụng phiếu Cán bộ/NV (`QLDG 12`).
   - Hỗ trợ lọc linh hoạt theo từng đợt: `targetRoles`, `educationLevelScope` (`all | undergraduate | postgraduate`), `allowedHeIds`, `targetCohorts`, `onlyGraduating`.
3. **Ẩn danh 2 lớp (Double-Blind) & Chất lượng phiếu:**
   - Tách cứng 2 bảng: `SurveyParticipations` (điểm danh ai đã làm để áp chế tài & mở khóa) và `SurveyResponses` (kết quả đánh giá **KHÔNG có `userId`/`studentCode`**).
   - Ngưỡng ẩn danh báo cáo: góp ý mở chỉ hiển thị khi `>= 5` phiếu.
   - Tự động gắn cờ `suspect_straightline` nếu làm quá nhanh (`< 8s` cho `>= 8` câu) hoặc chọn 100% cùng một mức → vẫn mở khóa điểm cho SV, nhưng Admin có nút lọc khi xuất báo cáo kiểm định.
4. **Hệ thống Chế tài (Enforcement) phân tầng:**
   - **Người học:**
     - `lock_course_grade` (mặc định cho khảo sát học phần): ẩn điểm học phần chưa đánh giá trên `GradesScreen`, mở khóa **real-time** ngay sau khi nộp phiếu trên App (đồng thời cộng gộp trạng thái đã làm trên cổng Web Nam Việt `QLDG_KetQua_MonSinhVien`).
     - `lock_onestop` (tùy chọn cho đợt trước tốt nghiệp / dịch vụ): yêu cầu hoàn thành trước khi gửi đơn Một cửa.
     - Đẩy tiến độ chưa hoàn thành theo lớp về **GVCN** (`HomeroomScreen`).
   - **Giảng viên / CBVC:**
     - TUYỆT ĐỐI KHÔNG khóa lịch giảng dạy, điểm danh, coi thi, chủ nhiệm.
     - Nhắc Push/Email định kỳ + Bảng `%` hoàn thành theo Khoa/Đơn vị (`BCN Khoa` & `Admin`).
     - Tùy chọn bật `lock_teaching_payment`: tạm che màn hình **Thanh toán giờ giảng** cho tới khi hoàn thành phiếu khảo sát của đợt.

---

## 2. Checklist Triển khai & Kiểm thử theo 4 Phases

### PHASE 1 (`US-SRV-01`): Core DB (6 bảng ẩn danh 2 lớp), Đồng bộ QLDG & Import bộ câu hỏi + Bộ lọc Đối tượng/Hệ đào tạo — ✅ DONE
- [x] **P1.1 — Thiết kế 6 Model PostgreSQL & Đăng ký `db.js`**:
  - `SurveyTemplate`, `SurveyQuestion`, `SurveyCampaign`, `SurveyTarget`, `SurveyParticipation`, `SurveyResponse` (tách biệt hoàn toàn `SurveyResponse` không chứa `userId`).
- [x] **P1.2 — Bộ quy tắc thuần (`backend/utils/surveyRules.js`)**:
  - Phân loại hệ đào tạo từ `dmHe` (`undergraduate` vs `postgraduate` — `ID_he IN (3,5,11)` hoặc `isDoi_tuong_SDH = true`).
  - Kiểm tra đối tượng đủ điều kiện tham gia đợt (`isUserEligibleForCampaign` theo role, `ID_he`, `educationLevelScope`, `cohort`, `onlyGraduating`).
  - Tính chất lượng phiếu (`evaluateResponseQuality`: `durationSeconds`, straightlining) & bộ chuẩn hóa import bộ câu hỏi (JSON / CSV).
- [x] **P1.3 — Dịch vụ đồng bộ QLDG & Import (`backend/services/surveySyncService.js`)**:
  - Đọc 9 mẫu phiếu `QLDG_*` (260 câu hỏi active), 21 đơn vị phục vụ (`HR_DM_DONVIQUANLY`), 10 hệ đào tạo (`dmHe`) từ `ESS_TUAF_NEW_2` (chỉ đọc) + Import CSV/JSON.
- [x] **P1.4 — Kiểm thử Phase 1**: `surveyCore.test.js` 5/5 PASS + đối soát live `ESS_TUAF_NEW_2` (`CNTP 55` ĐHCQ vs `CH-KTNN 32` Thạc sĩ SĐH vs GV Khoa QLTN).

### PHASE 2 (`US-SRV-02`): Luồng Người học (ĐH vs SĐH), Khóa mở điểm Real-time & Chặn Một cửa — ✅ DONE
- [x] **P2.1 — Service & API Người học (`backend/services/surveyService.js`, `backend/routes/surveyRoutes.js`)**.
- [x] **P2.2 — Tích hợp Chế tài khóa/mở điểm real-time (`GET /api/grades`) & chặn Một cửa (`POST /api/services/requests` HTTP `428`)**.
- [x] **P2.3 — Mobile UI Người học**: `SurveyScreen.js`, banner mở điểm trên `GradesScreen.js`, mục Khảo sát trên `ProfileScreen.js`, redirect trên `OneStopServiceScreen.js`.
- [x] **P2.4 — Kiểm thử Phase 2**: Unit test nộp phiếu ẩn danh 2 lớp, chặn sai hệ ĐT (`403`), chặn nộp trùng (`409`) & cú pháp JSX PASS.

### PHASE 3 (`US-SRV-03`): Luồng Giảng viên & CBVC, Đánh giá Đơn vị Phục vụ, Tiến độ GVCN/BCN Khoa & Chế tài mềm — ✅ DONE
- [x] **P3.1 — Hỗ trợ Giảng viên vs CBVC, đơn vị phục vụ (`HR_DM_DONVIQUANLY`), chế tài mềm `lock_teaching_payment` (KHÔNG khóa lịch dạy/điểm danh), tiến độ GVCN & BCN Khoa**.
- [x] **P3.2 — Mobile UI Giảng viên**: Card **Khảo Sát & ĐBCL** trên `LecturerUtilitiesScreen.js`, route `Surveys` trong `LecturerNavigator.js`, khóa mềm lịch sự trên `TeachingPaymentScreen.js`.
- [x] **P3.3 — Kiểm thử Phase 3**: Unit test & cú pháp JSX PASS.

### PHASE 4 (`US-SRV-04`): Admin Portal Quản trị, Báo cáo Kiểm định Excel (`.xlsx`) & Cron Nhắc hạn — ✅ DONE
- [x] **P4.1 — Admin API, Thống kê Ẩn danh (>= 5 phiếu, lọc phiếu tích bừa) & Xuất Excel `.xlsx` (`surveyAnalyticsService.js`)**.
- [x] **P4.2 — Giao diện Admin Portal**: tab **Khảo sát & ĐBCL** trong `backend/public/admin/index.html` + `backend/public/admin/js/surveys.js`.
- [x] **P4.3 — Cron Job Nhắc hạn Push hàng ngày 08:30 VN (`oneStopSlaJob.js`)**.
- [x] **P4.4 — Kiểm thử toàn hệ thống**: 129/129 unit tests PASS, đối soát live SQL Server read-only & kiểm tra cú pháp JS/JSX PASS 100%.
