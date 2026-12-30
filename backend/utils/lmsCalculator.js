/**
 * Bộ tính toán Giờ chuẩn & Tỷ lệ đăng ký giảng dạy LMS (Trực tuyến) cho Thanh tra.
 * Hàm thuần (không chạm DB/mạng) để kiểm thử đơn vị chặt chẽ.
 *
 * Quy tắc nghiệp vụ TUAF:
 * - 1 tiết Lý thuyết (LT) = 1 giờ chuẩn
 * - 2 tiết Thực hành (TH) = 1 giờ chuẩn  (tức TH chia 2; hay 1 giờ chuẩn TH = 2 tiết TH)
 * - Tổng giờ chuẩn học phần: LT + (TH / 2)   (VD: 30 LT + 30 TH = 45 giờ chuẩn = 3 tín chỉ)
 * - Giới hạn LMS tối đa: <= 1/3 (33.3%) tổng giờ chuẩn để chẵn tiết
 *   (VD: môn 3 TC = 45 giờ chuẩn → tối đa 1 TC LMS = 15 giờ chuẩn; 2 TC = 30h → tối đa 10h; 4 TC = 60h → tối đa 20h)
 */

const LMS_MAX_RATIO = 1 / 3;
const LMS_MAX_RATIO_LABEL = '1/3';
const LMS_MAX_PERCENT = Math.round(LMS_MAX_RATIO * 1000) / 10; // 33.3%
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Chuẩn hóa chuỗi ngày hoặc Date về UTC midnight timestamp (ms)
 * @param {string|Date|null} value
 * @returns {number|null}
 */
function toUtcDayMs(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
  }
  const str = String(value).trim();
  const ymd = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymd) {
    return Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return null;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Tính tuần học (Tuan_thu) của một ngày kiểm tra dựa trên Tu_ngay và Tu_tuan của sự kiện TKB.
 * @param {string|Date} targetDate - Ngày cần kiểm tra (YYYY-MM-DD)
 * @param {string|Date} fromDate - sk.Tu_ngay
 * @param {number} fromWeek - sk.Tu_tuan
 * @param {number|null} [toWeek] - sk.Den_tuan (nếu có để chặn biên)
 * @returns {number|null}
 */
function computeStudyWeek(targetDate, fromDate, fromWeek, toWeek = null) {
  const startWeek = Number(fromWeek);
  if (!Number.isFinite(startWeek) || startWeek <= 0) return null;

  const targetMs = toUtcDayMs(targetDate);
  const fromMs = toUtcDayMs(fromDate);
  if (targetMs === null || fromMs === null) return null;

  const diffDays = Math.floor((targetMs - fromMs) / DAY_MS);
  if (diffDays < 0) return null;

  const week = startWeek + Math.floor(diffDays / 7);
  const endWeek = Number(toWeek);
  if (Number.isFinite(endWeek) && endWeek > 0 && week > endWeek) {
    return endWeek;
  }
  return week;
}

/**
 * Quy đổi số tiết Lý thuyết & Thực hành sang Giờ chuẩn.
 * - LT: hệ số 1
 * - TH: hệ số 0.5 (2 tiết TH = 1 giờ chuẩn)
 * @param {number} theoryPeriods
 * @param {number} practicePeriods
 * @returns {number}
 */
function toStandardHours(theoryPeriods, practicePeriods) {
  const lt = Math.max(0, Number(theoryPeriods) || 0);
  const th = Math.max(0, Number(practicePeriods) || 0);
  return Math.round((lt + th / 2) * 100) / 100;
}

/**
 * Tính tổng giờ chuẩn của 1 lớp học phần từ PLAN_MonTinChi_TC.
 * Fallback: nếu cả Ly_thuyet và Thuc_hanh đều = 0 thì dùng credits * 15 (1 TC = 15 giờ chuẩn).
 * @param {{ theoryPeriods?: number, practicePeriods?: number, credits?: number }} courseInfo
 * @returns {number}
 */
function computeCourseTotalStandardHours({ theoryPeriods = 0, practicePeriods = 0, credits = 0 } = {}) {
  const base = toStandardHours(theoryPeriods, practicePeriods);
  if (base > 0) return base;
  const cr = Math.max(0, Number(credits) || 0);
  return Math.round(cr * 15 * 100) / 100;
}

/**
 * Tính số giờ chuẩn LMS của 1 bản ghi kế hoạch (PLAN_SuKienTinChi_TC_KhauBai).
 * Xử lý an toàn các trường hợp biên từ dữ liệu cổng trường:
 * - Cả So_tiet_lt và So_tiet_th đều = 0 → fallback theo sk.So_tiet (chia 2 nếu là lớp thực hành).
 * - Cổng trường ghi trùng sk.So_tiet vào cả So_tiet_lt lẫn So_tiet_th (tổng > sk.So_tiet) → dùng sk.So_tiet.
 * @param {Object} row
 * @returns {{ standardHours: number, theoryPeriods: number, practicePeriods: number }}
 */
function computeKhauBaiSessionStandardHours(row) {
  const lt = Math.max(0, Number(row?.soTietLt ?? row?.So_tiet_lt) || 0);
  const th = Math.max(0, Number(row?.soTietTh ?? row?.So_tiet_th) || 0);
  const eventPeriods = Math.max(0, Number(row?.eventPeriods ?? row?.So_tiet) || 0);
  const isPractice = Boolean(row?.isPractice ?? row?.isThuc_hanh);

  if (lt === 0 && th === 0) {
    const pLt = isPractice ? 0 : eventPeriods;
    const pTh = isPractice ? eventPeriods : 0;
    return {
      standardHours: toStandardHours(pLt, pTh),
      theoryPeriods: pLt,
      practicePeriods: pTh
    };
  }

  // Trường hợp dữ liệu portal bị nhân đôi (VD: sk.So_tiet = 3 nhưng điền cả lt=3 và th=3)
  if (eventPeriods > 0 && lt + th > eventPeriods && lt === eventPeriods && th === eventPeriods) {
    const pLt = isPractice ? 0 : eventPeriods;
    const pTh = isPractice ? eventPeriods : 0;
    return {
      standardHours: toStandardHours(pLt, pTh),
      theoryPeriods: pLt,
      practicePeriods: pTh
    };
  }

  return {
    standardHours: toStandardHours(lt, th),
    theoryPeriods: lt,
    practicePeriods: th
  };
}

/**
 * Tổng hợp thông tin LMS cho 1 lớp học phần và buổi kiểm tra hiện tại.
 * @param {Object} params
 * @param {{ theoryPeriods?: number, practicePeriods?: number, credits?: number }} params.courseInfo
 * @param {Array<Object>} params.khauBaiRows - Tất cả dòng PLAN_SuKienTinChi_TC_KhauBai có ID_hinh_thuc_giang = 2 của lớp học phần
 * @param {number|string|null} [params.scheduleEventId] - sk.ID của buổi học đang kiểm tra
 * @param {number|null} [params.currentWeek] - Tuần học (Tuan_thu) của ngày đang kiểm tra
 * @returns {Object} lmsInfo
 */
function summarizeClassLms({
  courseInfo = {},
  khauBaiRows = [],
  scheduleEventId = null,
  currentWeek = null
} = {}) {
  const totalStandardHours = computeCourseTotalStandardHours(courseInfo);
  const maxAllowedHours = Math.round((totalStandardHours * LMS_MAX_RATIO) * 100) / 100;

  let registeredStandardHours = 0;
  let registeredTheoryPeriods = 0;
  let registeredPracticePeriods = 0;
  let lmsSessionsCount = 0;
  let isCurrentSessionLms = false;
  let currentSessionTopic = '';

  const targetEventId = scheduleEventId != null ? String(scheduleEventId) : null;
  const targetWeek = currentWeek != null ? Number(currentWeek) : null;

  // Khử trùng lặp theo (ID_su_kien, Tuan_thu) nếu DB có nhiều bản ghi cùng buổi
  const seenKeys = new Set();

  for (const row of khauBaiRows || []) {
    const hinhThuc = Number(row.idHinhThucGiang ?? row.ID_hinh_thuc_giang);
    if (hinhThuc !== 2) continue;

    const evId = String(row.scheduleEventId ?? row.ID_su_kien ?? '');
    const week = Number(row.weekNumber ?? row.Tuan_thu ?? 0);
    const dedupeKey = `${evId}|${week}`;
    if (evId && week && seenKeys.has(dedupeKey)) continue;
    if (evId && week) seenKeys.add(dedupeKey);

    const calc = computeKhauBaiSessionStandardHours(row);
    registeredStandardHours += calc.standardHours;
    registeredTheoryPeriods += calc.theoryPeriods;
    registeredPracticePeriods += calc.practicePeriods;
    lmsSessionsCount += 1;

    if (targetEventId && evId === targetEventId && targetWeek && week === targetWeek) {
      isCurrentSessionLms = true;
      if (row.topic || row.TenBai) {
        currentSessionTopic = String(row.topic || row.TenBai).trim();
      }
    }
  }

  registeredStandardHours = Math.round(registeredStandardHours * 100) / 100;
  const registeredPercent =
    totalStandardHours > 0
      ? Math.round((registeredStandardHours / totalStandardHours) * 1000) / 10
      : 0;
  // So sánh chính xác theo tỷ lệ 1/3 (tránh sai số làm tròn 33.3%): vượt khi registered > total / 3
  const isOverLimit =
    totalStandardHours > 0 && registeredStandardHours > totalStandardHours * LMS_MAX_RATIO + 1e-9;

  return {
    isCurrentSessionLms,
    currentSessionTopic,
    currentWeek: targetWeek,
    totalStandardHours,
    maxAllowedHours,
    maxAllowedPercent: LMS_MAX_PERCENT,
    maxAllowedRatioLabel: LMS_MAX_RATIO_LABEL,
    registeredStandardHours,
    registeredTheoryPeriods,
    registeredPracticePeriods,
    lmsSessionsCount,
    registeredPercent,
    isOverLimit
  };
}

module.exports = {
  LMS_MAX_RATIO,
  LMS_MAX_RATIO_LABEL,
  LMS_MAX_PERCENT,
  toUtcDayMs,
  computeStudyWeek,
  toStandardHours,
  computeCourseTotalStandardHours,
  computeKhauBaiSessionStandardHours,
  summarizeClassLms
};
