/**
 * Bộ tính toán chuyên cần, số tiết nghỉ & ngưỡng cảnh báo 20% cho điểm danh Giảng viên.
 * Hàm thuần (không chạm DB/mạng) để kiểm thử đơn vị chặt chẽ.
 *
 * Quy tắc nghiệp vụ đã chốt:
 * - Khi điểm danh, GV có thể chọn vắng cả buổi (N tiết) hoặc vắng từng tiết (1..N tiết).
 * - Tổng tiết nghỉ tính ngưỡng 20% BAO GỒM CẢ vắng không phép lẫn vắng có phép (+ tiết quy đổi đi muộn nếu GV chọn tính).
 * - Đi muộn: hiển thị rõ quy đổi cho GV (mặc định 1 tiết hoặc 0 tiết — chỉ nhắc nhở).
 * - Ngưỡng cảnh báo:
 *   + >= 20% : 'critical' (Đạt/Vượt ngưỡng 20% — Nguy cơ cấm thi)
 *   + >= 15% : 'warning'  (Sắp chạm ngưỡng 20%)
 *   + <  15% : 'normal'
 */

const WARNING_PERCENT_THRESHOLD = 15;
const CRITICAL_PERCENT_THRESHOLD = 20;

/**
 * Suy ra số tiết của 1 buổi học từ chuỗi periodText (VD: "1-3" -> 3, "Tiết 6-9" -> 4, "1-5" -> 5)
 */
function parseSessionPeriodCount(periodText, fallback = 3) {
  if (!periodText) return fallback;
  const s = String(periodText).trim();
  const range = s.match(/(\d{1,2})\s*[-–]\s*(\d{1,2})/);
  if (range) {
    const start = parseInt(range[1], 10);
    const end = parseInt(range[2], 10);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return Math.min(10, Math.max(1, end - start + 1));
    }
  }
  const single = s.match(/(\d{1,2})/);
  if (single && /^\d{1,2}$/.test(s)) {
    return Math.min(10, Math.max(1, parseInt(single[1], 10)));
  }
  return fallback;
}

/**
 * Tính tổng số tiết của học phần để làm mẫu số tính tỷ lệ % nghỉ (ngưỡng 20%).
 * Ưu tiên tổng tiết thực tế (Lý thuyết + Thực hành + Bài tập), fallback credits * 15, fallback 45.
 */
function resolveCourseTotalPeriods({
  theoryPeriods = 0,
  practicePeriods = 0,
  exercisePeriods = 0,
  credits = 0
} = {}) {
  const sumPeriods =
    Math.max(0, Number(theoryPeriods) || 0) +
    Math.max(0, Number(practicePeriods) || 0) +
    Math.max(0, Number(exercisePeriods) || 0);
  if (sumPeriods > 0) return sumPeriods;
  const cr = Math.max(0, Number(credits) || 0);
  if (cr > 0) return cr * 15;
  return 45;
}

/**
 * Chuẩn hóa số tiết vắng / muộn cho 1 bản ghi điểm danh sinh viên trong 1 buổi học.
 */
function normalizeRecordPeriods(record = {}, sessionPeriods = 3, defaultLatePeriods = 1) {
  const maxP = Math.max(1, Math.min(12, parseInt(sessionPeriods, 10) || 3));
  const status = ['present', 'absent', 'excused', 'late'].includes(record.status)
    ? record.status
    : 'present';

  if (status === 'present') {
    return {
      status,
      sessionPeriods: maxP,
      absentPeriods: 0,
      latePeriods: 0,
      countedMissedPeriods: 0
    };
  }

  if (status === 'absent' || status === 'excused') {
    const rawAbsent =
      record.absentPeriods !== undefined && record.absentPeriods !== null && record.absentPeriods !== ''
        ? parseInt(record.absentPeriods, 10)
        : maxP;
    const absentPeriods = Math.max(1, Math.min(maxP, Number.isFinite(rawAbsent) ? rawAbsent : maxP));
    return {
      status,
      sessionPeriods: maxP,
      absentPeriods,
      latePeriods: 0,
      countedMissedPeriods: absentPeriods
    };
  }

  // status === 'late'
  const fallbackLate = Math.max(0, Math.min(maxP, parseInt(defaultLatePeriods, 10) || 0));
  const rawLate =
    record.latePeriods !== undefined && record.latePeriods !== null && record.latePeriods !== ''
      ? parseInt(record.latePeriods, 10)
      : fallbackLate;
  const latePeriods = Math.max(0, Math.min(maxP, Number.isFinite(rawLate) ? rawLate : fallbackLate));

  return {
    status,
    sessionPeriods: maxP,
    absentPeriods: 0,
    latePeriods,
    countedMissedPeriods: latePeriods
  };
}

/**
 * Tính tổng hợp chuyên cần lũy kế của 1 sinh viên trên toàn bộ các buổi đã điểm danh của lớp học phần.
 * @param {Array<Object>} records - Các bản ghi StudentAttendance của SV trong lớp
 * @param {number} totalCoursePeriods - Tổng số tiết của môn học
 */
function computeStudentCumulativeAttendance(records = [], totalCoursePeriods = 45) {
  const totalP = Math.max(1, Number(totalCoursePeriods) || 45);
  let unexcusedPeriods = 0;
  let excusedPeriods = 0;
  let latePeriods = 0;
  let absentSessions = 0;
  let excusedSessions = 0;
  let lateSessions = 0;
  let presentSessions = 0;

  for (const r of records || []) {
    const st = r.status || 'present';
    const sp = Math.max(1, Number(r.sessionPeriods) || 3);
    if (st === 'present') {
      presentSessions += 1;
    } else if (st === 'absent') {
      absentSessions += 1;
      const p = r.absentPeriods != null && Number(r.absentPeriods) > 0 ? Number(r.absentPeriods) : sp;
      unexcusedPeriods += p;
    } else if (st === 'excused') {
      excusedSessions += 1;
      const p = r.absentPeriods != null && Number(r.absentPeriods) > 0 ? Number(r.absentPeriods) : sp;
      excusedPeriods += p;
    } else if (st === 'late') {
      lateSessions += 1;
      const lp = r.latePeriods != null ? Math.max(0, Number(r.latePeriods) || 0) : 0;
      latePeriods += lp;
    }
  }

  // Tổng tiết nghỉ tính ngưỡng 20% = vắng không phép + vắng có phép + tiết quy đổi muộn
  const totalMissedPeriods = unexcusedPeriods + excusedPeriods + latePeriods;
  const absencePercent = Math.round((totalMissedPeriods / totalP) * 1000) / 10;
  const maxAllowedPeriods = Math.floor((totalP * CRITICAL_PERCENT_THRESHOLD) / 100);
  const remainingBefore20 = Math.max(0, maxAllowedPeriods - totalMissedPeriods);

  let warningLevel = 'normal';
  if (absencePercent >= CRITICAL_PERCENT_THRESHOLD) {
    warningLevel = 'critical';
  } else if (absencePercent >= WARNING_PERCENT_THRESHOLD) {
    warningLevel = 'warning';
  }

  return {
    totalSessions: (records || []).length,
    presentSessions,
    absentSessions,
    excusedSessions,
    lateSessions,
    unexcusedPeriods,
    excusedPeriods,
    latePeriods,
    totalMissedPeriods,
    totalCoursePeriods: totalP,
    maxAllowedPeriods,
    remainingBefore20,
    absencePercent,
    warningLevel
  };
}

/**
 * Ký hiệu ngắn gọn trên 1 ô ma trận Excel điểm danh
 */
function formatAttendanceCellCode(record) {
  if (!record) return '';
  const st = record.status;
  if (st === 'present') return 'P';
  if (st === 'absent') return `V(${record.absentPeriods || record.sessionPeriods || 3}t)`;
  if (st === 'excused') return `CP(${record.absentPeriods || record.sessionPeriods || 3}t)`;
  if (st === 'late') return `M(${record.latePeriods || 0}t)`;
  return '';
}

/**
 * Dựng nội dung Push Notification gửi trực tiếp cho Sinh viên bị điểm danh (vắng/phép/muộn)
 */
function buildStudentAttendancePush({ courseName, date, status, absentPeriods, latePeriods, cumulative }) {
  const dateDisplay = String(date || '').split('-').reverse().join('/');
  let statusDesc = '';
  if (status === 'absent') statusDesc = `vắng không phép (${absentPeriods} tiết)`;
  else if (status === 'excused') statusDesc = `vắng có phép (${absentPeriods} tiết)`;
  else if (status === 'late') {
    statusDesc = latePeriods > 0 ? `đi muộn (tính ${latePeriods} tiết)` : 'đi muộn';
  }

  const pct = cumulative?.absencePercent ?? 0;
  const missed = cumulative?.totalMissedPeriods ?? 0;
  const total = cumulative?.totalCoursePeriods ?? 45;

  if (cumulative?.warningLevel === 'critical') {
    return {
      title: `🚨 CẢNH BÁO CẤM THI (${pct}%): ${courseName}`,
      body: `Ngày ${dateDisplay} bạn bị ghi nhận ${statusDesc}. Tổng nghỉ: ${missed}/${total} tiết (${pct}% ≥ 20%). Vui lòng liên hệ GV học phần & GVCN ngay!`
    };
  }
  if (cumulative?.warningLevel === 'warning') {
    return {
      title: `⚠️ Sắp chạm ngưỡng 20% (${pct}%): ${courseName}`,
      body: `Ngày ${dateDisplay} bạn bị ghi nhận ${statusDesc}. Tổng nghỉ: ${missed}/${total} tiết (${pct}%). Chú ý đi học đầy đủ để tránh bị cấm thi.`
    };
  }
  return {
    title: `📋 Thông báo điểm danh: ${courseName}`,
    body: `Ngày ${dateDisplay} bạn bị ghi nhận ${statusDesc}. Lũy kế nghỉ môn này: ${missed}/${total} tiết (${pct}%).`
  };
}

/**
 * Dựng nội dung Push Notification gửi cho GVCN khi lớp chủ nhiệm có SV vắng/muộn/cảnh báo 20%
 */
function buildGvcnAttendancePush({ homeroomClass, courseName, date, absentCount, lateCount, excusedCount, criticalCount, warningCount }) {
  const dateDisplay = String(date || '').split('-').reverse().join('/');
  const parts = [];
  if (absentCount > 0) parts.push(`${absentCount} vắng`);
  if (excusedCount > 0) parts.push(`${excusedCount} phép`);
  if (lateCount > 0) parts.push(`${lateCount} muộn`);
  const warnSuffix =
    criticalCount > 0
      ? ` • 🚨 ${criticalCount} SV đã chạm/vượt 20%!`
      : warningCount > 0
      ? ` • ⚠️ ${warningCount} SV sắp chạm 20%.`
      : '';

  return {
    title: `📢 Điểm danh lớp ${homeroomClass} (${dateDisplay})`,
    body: `Môn ${courseName}: ${parts.join(', ')}.${warnSuffix}`
  };
}

module.exports = {
  WARNING_PERCENT_THRESHOLD,
  CRITICAL_PERCENT_THRESHOLD,
  parseSessionPeriodCount,
  resolveCourseTotalPeriods,
  normalizeRecordPeriods,
  computeStudentCumulativeAttendance,
  formatAttendanceCellCode,
  buildStudentAttendancePush,
  buildGvcnAttendancePush
};
