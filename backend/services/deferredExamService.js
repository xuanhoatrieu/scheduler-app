/**
 * Dịch vụ đối soát Sinh viên Hoãn thi <-> Đợt thi sắp tới để tự động đẩy Push Notification
 * nhắc đăng ký Thi ghép (chuyển thẳng sang Một cửa thủ tục DANG_KY_THI_GHEP).
 *
 * Nguồn dữ liệu thực tế trên SQL Server TUAF (chỉ đọc):
 * - MARK_TochucThiChiTiet_TC (Hoan_thi = 1) JOIN MARK_TochucThi_TC -> dmMonHoc
 * - TCT_DotThi JOIN TCT_DotThi_Mon -> dmMonHoc (đợt thi sắp tới: Den_ngay >= TODAY)
 */
const { Op } = require('sequelize');
const User = require('../models/User');
const Grade = require('../models/Grade');
const ServiceRequest = require('../models/ServiceRequest');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const { getPool, sql } = require('./namvietConnector');
const { sendOneStopEmail } = require('./oneStopNotificationService');
const { escapeHtml } = require('./emailReportService');

const MAKEUP_DEADLINE_LEAD_DAYS = 14; // Quy định: nộp đơn đăng ký thi ghép trước ngày bắt đầu kỳ thi 02 tuần (14 ngày)
const MAKEUP_OPEN_REMINDER_DAYS = 14; // Mở nhắc đăng ký sớm trước hạn chót 14 ngày (28 ngày trước ngày bắt đầu kỳ thi)
const MAKEUP_SOON_REMINDER_DAYS = 7; // Nhắc gấp trước hạn chót 7 ngày (21 ngày trước ngày bắt đầu kỳ thi)
const MAKEUP_FINAL_CALL_DAYS = 3; // Nhắc chót khẩn cấp trong 3 ngày cuối trước hạn chót (14-17 ngày trước ngày bắt đầu kỳ thi)
const EARLY_WINDOW_DAYS = MAKEUP_DEADLINE_LEAD_DAYS + MAKEUP_SOON_REMINDER_DAYS; // 21 ngày (tương thích ngược)
const RECOMMENDED_LEAD_DAYS = MAKEUP_DEADLINE_LEAD_DAYS; // 14 ngày (tương thích ngược)
const FINAL_CALL_DAYS = MAKEUP_FINAL_CALL_DAYS;
const ACTIVE_MAKEUP_STATUSES = ['submitted', 'processing', 'ready_for_pickup', 'completed'];
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function normalizeCourseCode(code) {
  return String(code || '').trim().toUpperCase();
}

function formatIsoDate(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
    const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) {
      return `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`;
    }
  }
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
}

function parseFlexibleIsoDate(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? '' : val.toISOString().split('T')[0];
  }
  const str = String(val).trim();
  const ymd = str.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymd) {
    return `${ymd[1]}-${String(ymd[2]).padStart(2, '0')}-${String(ymd[3]).padStart(2, '0')}`;
  }
  const dmy = str.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`;
  }
  return formatIsoDate(str);
}

function formatViDate(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '';
  const m = isoStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : isoStr;
}

function shiftIsoDate(isoStr, deltaDays) {
  if (!isoStr) return '';
  const m = String(isoStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + deltaDays * 86400000;
  return new Date(utc).toISOString().split('T')[0];
}

function getVnTodayIso(now = new Date()) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return vn.toISOString().split('T')[0];
}

function diffDaysIso(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const f = fromIso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const t = toIso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!f || !t) return null;
  const a = Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]));
  const b = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((b - a) / 86400000);
}

/**
 * Hàm thuần: Tính thời hạn nộp đơn đăng ký thi ghép thống nhất cho mọi hệ đào tạo:
 * - Quy định: Hạn chót nộp đơn = TRƯỚC 02 TUẦN (14 ngày) SO VỚI THỜI ĐIỂM BẮT ĐẦU KỲ THI (Tu_ngay của đợt thi).
 * - TUYỆT ĐỐI không dùng ngày thi riêng của môn hay fallback sang ngày kết thúc đợt khi đợt đã bắt đầu.
 * - Khi today > registrationDeadlineDate (còn < 14 ngày tới ngày bắt đầu kỳ thi, hoặc kỳ thi đã bắt đầu)
 *   => isRegistrationOpen = false (registration_closed / past_exam).
 */
function evaluateMakeupDeadlineWindow(opp = {}, now = new Date()) {
  const todayIso = getVnTodayIso(now);
  const examEndIso = parseFlexibleIsoDate(opp.examEndDate || opp.endDate || opp.denNgay);

  // Mốc chuẩn luôn là ngày bắt đầu kỳ thi / đợt thi (TCT_DotThi.Tu_ngay hoặc examWaveStartDate)
  let examPeriodStartDate = parseFlexibleIsoDate(
    opp.examPeriodStartDate || opp.examStartDate || opp.startDate || opp.tuNgay
  );
  if (!examPeriodStartDate) {
    examPeriodStartDate =
      parseFlexibleIsoDate(opp.plannedExamDate) ||
      (opp.classEndDate ? shiftIsoDate(parseFlexibleIsoDate(opp.classEndDate), 7) : '') ||
      parseFlexibleIsoDate(opp.examDate) ||
      examEndIso ||
      '';
  }

  if (!examPeriodStartDate) {
    return {
      examPeriodStartDate: '',
      estimatedExamDate: '',
      earlyWindowStartDate: '',
      registrationDeadlineDate: '',
      recommendedDeadlineDate: '',
      daysUntilExam: null,
      daysUntilDeadline: null,
      isRegistrationOpen: true,
      reminderStage: 'early_notice',
      urgency: 'info',
      closedReason: '',
      deadlineAdvice:
        'Quy định: Nộp đơn đăng ký thi ghép trước thời điểm bắt đầu kỳ thi 02 tuần (14 ngày) để kịp duyệt 3 cấp và Phòng Đào tạo lập kế hoạch thi.'
    };
  }

  const daysUntilExam = diffDaysIso(todayIso, examPeriodStartDate);
  const daysUntilEnd = examEndIso ? diffDaysIso(todayIso, examEndIso) : daysUntilExam;
  const registrationDeadlineDate = shiftIsoDate(examPeriodStartDate, -MAKEUP_DEADLINE_LEAD_DAYS);
  const earlyWindowStartDate = shiftIsoDate(registrationDeadlineDate, -MAKEUP_OPEN_REMINDER_DAYS);
  const daysUntilDeadline = diffDaysIso(todayIso, registrationDeadlineDate);
  const deadlineVi = formatViDate(registrationDeadlineDate);
  const startVi = formatViDate(examPeriodStartDate);

  let isRegistrationOpen = daysUntilDeadline >= 0;
  let reminderStage = 'early_notice';
  let urgency = 'info';
  let closedReason = '';
  let deadlineAdvice = `Thi từ ${startVi}. Hạn nộp: ${deadlineVi} (trước 14 ngày, còn ${daysUntilDeadline} ngày).`;

  if (daysUntilEnd != null && daysUntilEnd < 0) {
    isRegistrationOpen = false;
    reminderStage = 'past_exam';
    urgency = 'expired';
    closedReason = `Đợt thi từ ${startVi} đã kết thúc.`;
    deadlineAdvice = closedReason;
  } else if (daysUntilExam <= 0) {
    isRegistrationOpen = false;
    reminderStage = 'registration_closed';
    urgency = 'closed';
    closedReason = `Kỳ thi đã bắt đầu ${startVi} (hết hạn nộp từ ${deadlineVi}, trước 14 ngày).`;
    deadlineAdvice = closedReason;
  } else if (daysUntilDeadline < 0) {
    isRegistrationOpen = false;
    reminderStage = 'registration_closed';
    urgency = 'closed';
    closedReason = `Hết hạn nộp từ ${deadlineVi} (cần nộp trước kỳ thi ${startVi} 14 ngày, hiện còn ${daysUntilExam} ngày).`;
    deadlineAdvice = closedReason;
  } else if (daysUntilDeadline <= MAKEUP_FINAL_CALL_DAYS) {
    reminderStage = 'final_call';
    urgency = 'critical';
    deadlineAdvice =
      daysUntilDeadline === 0
        ? `Hôm nay (${deadlineVi}) là hạn chót nộp đơn thi ghép (thi từ ${startVi}).`
        : `Còn ${daysUntilDeadline} ngày tới hạn nộp (${deadlineVi}, thi từ ${startVi}).`;
  } else if (daysUntilDeadline <= MAKEUP_SOON_REMINDER_DAYS) {
    reminderStage = 'deadline_soon';
    urgency = 'urgent';
    deadlineAdvice = `Còn ${daysUntilDeadline} ngày tới hạn nộp (${deadlineVi}, thi từ ${startVi}).`;
  } else if (daysUntilDeadline <= MAKEUP_OPEN_REMINDER_DAYS) {
    reminderStage = 'open_window';
    urgency = 'recommended';
    deadlineAdvice = `Hạn nộp: ${deadlineVi} (còn ${daysUntilDeadline} ngày, thi từ ${startVi}).`;
  }

  return {
    examPeriodStartDate,
    estimatedExamDate: examPeriodStartDate,
    earlyWindowStartDate,
    registrationDeadlineDate,
    recommendedDeadlineDate: registrationDeadlineDate,
    daysUntilExam,
    daysUntilDeadline,
    isRegistrationOpen,
    reminderStage,
    urgency,
    closedReason,
    deadlineAdvice
  };
}

/**
 * Hàm thuần: Tính thời hạn nộp đơn XIN HOÃN THI (`DON_HOAN_THI`) thống nhất cho mọi hệ đào tạo:
 * - Quy định: Tính đến HẾT NGÀY DIỄN RA THI (23:59:59 giờ Việt Nam của ngày thi môn học).
 * - Khi todayIso > examDateIso (daysUntilExam < 0) => isDeferOpen = false (đã hết hạn xin hoãn thi).
 */
function evaluateDeferDeadlineWindow(exam = {}, now = new Date()) {
  const todayIso = getVnTodayIso(now);
  const examDateIso = parseFlexibleIsoDate(exam.examDate || exam.ngayThi);

  if (!examDateIso) {
    return {
      examDateIso: '',
      deferDeadlineDate: '',
      daysUntilExam: null,
      isDeferOpen: true,
      deferStatus: 'unknown',
      deferClosedReason: '',
      deferDeadlineAdvice: 'Hạn nộp đơn xin hoãn thi: đến hết ngày thi.'
    };
  }

  const daysUntilExam = diffDaysIso(todayIso, examDateIso);
  const examVi = formatViDate(examDateIso);

  if (daysUntilExam < 0) {
    const reason = `Quá ngày thi ${examVi} (chỉ nhận đơn xin hoãn đến hết ngày thi).`;
    return {
      examDateIso,
      deferDeadlineDate: examDateIso,
      daysUntilExam,
      isDeferOpen: false,
      deferStatus: 'closed',
      deferClosedReason: reason,
      deferDeadlineAdvice: reason
    };
  }

  if (daysUntilExam === 0) {
    return {
      examDateIso,
      deferDeadlineDate: examDateIso,
      daysUntilExam: 0,
      isDeferOpen: true,
      deferStatus: 'last_day',
      deferClosedReason: '',
      deferDeadlineAdvice: `Hôm nay (${examVi}) là hạn cuối xin hoãn thi.`
    };
  }

  return {
    examDateIso,
    deferDeadlineDate: examDateIso,
    daysUntilExam,
    isDeferOpen: true,
    deferStatus: 'open',
    deferClosedReason: '',
    deferDeadlineAdvice: `Hạn xin hoãn: hết ngày ${examVi} (còn ${daysUntilExam} ngày).`
  };
}

/**
 * Trích xuất tập mã môn học (hoặc tên môn chuẩn hóa) mà SV đã nộp đơn DANG_KY_THI_GHEP
 */
function extractSubmittedMakeupCourseCodes(requests = []) {
  const codes = new Set();
  for (const r of requests || []) {
    const fd = r?.formData || {};
    const selected = Array.isArray(fd.selectedExams) ? fd.selectedExams : [];
    for (const ex of selected) {
      const c = normalizeCourseCode(ex?.courseCode);
      if (c) codes.add(c);
    }
    const singleCode = normalizeCourseCode(fd.courseCode);
    if (singleCode) codes.add(singleCode);
  }
  return codes;
}

function formatPeriodRange(tuTiet, soTiet, gioThi) {
  if (gioThi && String(gioThi).trim()) return String(gioThi).trim();
  const start = Number(tuTiet);
  const count = Number(soTiet);
  if (Number.isFinite(start) && start > 0) {
    const end = Number.isFinite(count) && count > 1 ? start + count - 1 : start;
    return end > start ? `Tiết ${start}-${end}` : `Tiết ${start}`;
  }
  return '';
}

function buildExamBatchDisplayName(batch = {}) {
  const moTa = String(batch.moTa || batch.Mo_ta || '').trim();
  if (moTa) return moTa;
  const tenDot = String(batch.tenDot || batch.Ten_dot || batch.idDotThi || '').trim();
  const hk = batch.hocKy || batch.Hoc_ky;
  const namHoc = String(batch.namHoc || batch.Nam_hoc || '').trim();
  const base = tenDot ? `Đợt ${tenDot}` : 'Đợt thi';
  if (hk && namHoc) return `${base} — HK${hk} (${namHoc})`;
  return namHoc ? `${base} (${namHoc})` : base;
}

function matchesStudentHe(itemHeId, studentHeId) {
  if (studentHeId == null || Number(studentHeId) <= 0) return true;
  if (itemHeId == null || Number(itemHeId) <= 0) return false;
  return Number(itemHeId) === Number(studentHeId);
}

function hasDateRangeOverlap(startA, endA, startB, endB) {
  const sA = formatIsoDate(startA);
  const eA = formatIsoDate(endA) || sA;
  const sB = formatIsoDate(startB);
  const eB = formatIsoDate(endB) || sB;
  if (!sA || !sB) return false;
  return sA <= eB && sB <= eA;
}

function formatWeekRangeLabel(startWeek, endWeek) {
  const s = Number(startWeek);
  const e = Number(endWeek);
  if (!Number.isFinite(s) || s <= 0) return '';
  if (!Number.isFinite(e) || e <= s) return `Tuần ${s}`;
  return `Tuần ${s}–${e}`;
}

/**
 * Gom các tuần Ôn + thi (ID_ky_hieu = 2, 'OT' trong PLAN_KeHoachLop) liên tiếp theo (Nam_hoc, ID_he)
 * thành từng khung đợt thi dự kiến (VD: ĐHCQ HK2 -> Tuần 34-35 & Tuần 45-46).
 */
function groupPlannedExamWaves(otWeekRows = []) {
  const byScope = new Map();
  for (const row of otWeekRows || []) {
    const namHoc = String(row.namHoc || row.Nam_hoc || '').trim();
    const heId = Number(row.heId ?? row.ID_he);
    const weekNum = Number(row.weekNum ?? row.Tuan_thu);
    const startDate = formatIsoDate(row.startDate || row.Tu_ngay);
    const endDate = formatIsoDate(row.endDate || row.Den_ngay);
    if (!namHoc || !Number.isFinite(heId) || heId <= 0 || !Number.isFinite(weekNum) || weekNum <= 0 || !startDate) {
      continue;
    }
    const scopeKey = `${namHoc}|${heId}`;
    if (!byScope.has(scopeKey)) byScope.set(scopeKey, []);
    byScope.get(scopeKey).push({
      namHoc,
      heId,
      weekNum,
      startDate,
      endDate: endDate || startDate,
      lopCount: Number(row.lopCount) || 0
    });
  }

  const waves = [];
  for (const rows of byScope.values()) {
    rows.sort((a, b) => a.weekNum - b.weekNum);
    let current = null;
    for (const r of rows) {
      if (current && r.weekNum === current.endWeek + 1) {
        current.endWeek = r.weekNum;
        if (r.endDate > current.endDate) current.endDate = r.endDate;
        current.lopCount = Math.max(current.lopCount, r.lopCount);
      } else {
        if (current) waves.push(current);
        current = {
          namHoc: r.namHoc,
          heId: r.heId,
          startWeek: r.weekNum,
          endWeek: r.weekNum,
          startDate: r.startDate,
          endDate: r.endDate,
          lopCount: r.lopCount
        };
      }
    }
    if (current) waves.push(current);
  }
  return waves;
}

/**
 * Lọc các khung tuần OT thuộc phạm vi 1 học kỳ cụ thể (theo Tu_tuan..Den_tuan hoặc Tu_ngay..Den_ngay)
 * và đánh số Đợt 1, Đợt 2... trong học kỳ đó.
 */
function getPlannedWavesForTerm(term = {}, groupedWaves = []) {
  const namHoc = String(term.namHoc || '').trim();
  const heId = Number(term.heId);
  if (!namHoc || !Number.isFinite(heId) || heId <= 0) return [];

  const termStartWeek = Number(term.termStartWeek ?? term.tuTuan);
  const termEndWeek = Number(term.termEndWeek ?? term.denTuan);
  const useWeeks =
    Number.isFinite(termStartWeek) &&
    Number.isFinite(termEndWeek) &&
    termStartWeek > 0 &&
    termEndWeek >= termStartWeek;
  const termStartDate = formatIsoDate(term.tuNgay);
  const termEndDate = formatIsoDate(term.denNgay);

  const matched = (groupedWaves || [])
    .filter((w) => {
      if (w.namHoc !== namHoc || Number(w.heId) !== heId) return false;
      if (useWeeks) {
        return w.startWeek >= termStartWeek && w.startWeek <= termEndWeek;
      }
      if (termStartDate && termEndDate) {
        return w.startDate >= termStartDate && w.startDate <= termEndDate;
      }
      return false;
    })
    .sort((a, b) => a.startWeek - b.startWeek);

  return matched.map((w, idx) => ({
    ...w,
    hocKy: term.hocKy || null,
    waveNumber: idx + 1,
    weekRangeLabel: formatWeekRangeLabel(w.startWeek, w.endWeek)
  }));
}

/**
 * Tách danh sách môn tổ chức trong học kỳ (PLAN_LopTinChi_TC) theo đúng từng đợt thi dự kiến
 * (VD: HK2 Đợt 1 Tuần 34-35 & HK2 Đợt 2 Tuần 45-46) dựa vào Den_tuan của lớp HP và tuần OT của hệ.
 * Nếu học kỳ/hệ chưa có tuần OT trong PLAN_KeHoachLop -> gộp giữ nguyên 1 bản ghi/môn (tương thích ngược).
 */
function expandActiveTermCoursesByExamWaves(rawRows = [], otWeekRows = []) {
  const groupedWaves = groupPlannedExamWaves(otWeekRows);
  const buckets = new Map();

  for (const row of rawRows || []) {
    const termWaves = getPlannedWavesForTerm(row, groupedWaves);
    const classEndWeek = Number(row.classEndWeek ?? row.denTuan);
    const hasWaveMapping = termWaves.length > 0 && Number.isFinite(classEndWeek) && classEndWeek > 0;

    let matchedWave = null;
    if (hasWaveMapping) {
      matchedWave = termWaves.find((w) => classEndWeek <= w.endWeek) || termWaves[termWaves.length - 1];
    }

    const waveNum = matchedWave ? matchedWave.waveNumber : 0;
    const key = `${row.kyDangKy || ''}|${row.idMon || normalizeCourseCode(row.courseCode)}|w${waveNum}`;
    const existing = buckets.get(key);
    const addClasses = Number(row.openClassCount) || 1;
    const rowPlannedDate = formatIsoDate(row.plannedExamDate);
    const rowClassEndDate = formatIsoDate(row.classEndDate);

    if (!existing) {
      buckets.set(key, {
        ...row,
        openClassCount: addClasses,
        sampleClassName: String(row.sampleClassName || '').trim(),
        examWaveNumber: matchedWave ? matchedWave.waveNumber : null,
        examWaveStartWeek: matchedWave ? matchedWave.startWeek : null,
        examWaveEndWeek: matchedWave ? matchedWave.endWeek : null,
        examWaveWeeks: matchedWave ? matchedWave.weekRangeLabel : '',
        examWaveStartDate: matchedWave ? matchedWave.startDate : '',
        examWaveEndDate: matchedWave ? matchedWave.endDate : '',
        plannedExamDate: rowPlannedDate || (matchedWave ? matchedWave.startDate : ''),
        classEndDate: rowClassEndDate
      });
    } else {
      existing.openClassCount += addClasses;
      if (!existing.sampleClassName && row.sampleClassName) {
        existing.sampleClassName = String(row.sampleClassName).trim();
      }
      if (rowPlannedDate && (!existing.plannedExamDate || rowPlannedDate < existing.plannedExamDate)) {
        existing.plannedExamDate = rowPlannedDate;
      }
      if (rowClassEndDate && (!existing.classEndDate || rowClassEndDate > existing.classEndDate)) {
        existing.classEndDate = rowClassEndDate;
      }
    }
  }

  return Array.from(buckets.values()).sort((a, b) => {
    const da = a.examWaveStartDate || a.plannedExamDate || formatIsoDate(a.tuNgay) || '';
    const db = b.examWaveStartDate || b.plannedExamDate || formatIsoDate(b.tuNgay) || '';
    if (da !== db) return da.localeCompare(db);
    return String(a.courseName || '').localeCompare(String(b.courseName || ''));
  });
}

/**
 * Sinh danh sách các đợt thi dự kiến của học kỳ hiện tại / kế tiếp từ kế hoạch đào tạo (tuần OT)
 * để hiển thị trong dropdown chọn đợt thi (upcomingBatches) khi PĐT chưa tạo TCT_DotThi chính thức.
 * Tự động ẩn đợt dự kiến nào đã có TCT_DotThi chính thức trùng khoảng thời gian (đúng hệ ID_he).
 */
function buildPlannedUpcomingBatches(activeTermCourses = [], officialBatches = [], now = new Date()) {
  const todayIso = getVnTodayIso(now);
  const seen = new Map();

  for (const tc of activeTermCourses || []) {
    if (!tc.examWaveNumber || !tc.examWaveStartDate) continue;
    const endDate = tc.examWaveEndDate || tc.examWaveStartDate;
    if (endDate < todayIso) continue;

    const heId = tc.heId != null ? Number(tc.heId) : null;
    const hasOfficial = (officialBatches || []).some((b) => {
      if (heId != null && b.heId != null && Number(b.heId) !== heId) return false;
      if (tc.namHoc && b.namHoc && String(b.namHoc).trim() !== String(tc.namHoc).trim()) return false;
      if (tc.hocKy && b.hocKy && Number(b.hocKy) !== Number(tc.hocKy)) return false;
      return hasDateRangeOverlap(
        b.startDate || b.tuNgay,
        b.endDate || b.denNgay,
        tc.examWaveStartDate,
        endDate
      );
    });
    if (hasOfficial) continue;

    const dedupeKey = `${tc.kyDangKy || `${tc.namHoc}_${tc.hocKy}`}|${heId || 0}|w${tc.examWaveNumber}`;
    if (seen.has(dedupeKey)) continue;

    const rangeVi = `${formatViDate(tc.examWaveStartDate)} – ${formatViDate(endDate)}`;
    seen.set(dedupeKey, {
      idDotThi: `plan_${tc.kyDangKy || `${tc.hocKy}_${tc.namHoc}`}_w${tc.examWaveNumber}`,
      examBatchCode: `HK${tc.hocKy || ''}-D${tc.examWaveNumber}`,
      examBatchName: `Dự kiến HK${tc.hocKy || ''} Đợt ${tc.examWaveNumber} (${tc.namHoc || ''}) — ${tc.examWaveWeeks || ''} (${rangeVi})`.replace(/\s+/g, ' ').trim(),
      hocKy: tc.hocKy || null,
      namHoc: String(tc.namHoc || '').trim(),
      lanThi: 1,
      heId,
      startDate: tc.examWaveStartDate,
      endDate,
      isPlanned: true,
      examWaveNumber: tc.examWaveNumber,
      examWaveWeeks: tc.examWaveWeeks || ''
    });
  }

  return Array.from(seen.values()).sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
}

/**
 * Hàm thuần: đối chiếu danh sách môn SV đã hoãn thi với:
 * 1) Các đợt thi đã mở (TCT_DotThi / MARK_TochucThi_TC) — LỌC CỨNG ĐÚNG HỆ ĐÀO TẠO (ID_he)
 * 2) Các môn ĐANG ĐƯỢC TỔ CHỨC GIẢNG DẠY TRONG KỲ (PLAN_HocKyDangKy_TC + PLAN_MonTinChi_TC + PLAN_LopTinChi_TC) — LỌC CỨNG ĐÚNG HỆ ĐÀO TẠO (id_he)
 *    -> Báo ngay cho SV đăng ký thi ghép mà KHÔNG cần đợi Phòng Đào tạo tạo đợt thi!
 * Đồng thời loại bỏ:
 * - Môn SV đã thi lại đạt sau đó
 * - Chính đợt thi mà SV vừa xin hoãn (deferredDotThiId)
 * - Đợt/lớp đã qua ngày thi (past_exam)
 */
function matchDeferredExamsWithUpcomingBatches({
  deferredRows = [],
  upcomingBatchCourses = [],
  activeTermCourses = [],
  passedCourseCodes = new Set(),
  submittedMakeupCodes = new Set(),
  studentHeId = null,
  includeClosed = false,
  now = new Date()
} = {}) {
  const passedSet = new Set(
    Array.from(passedCourseCodes || []).map((c) => normalizeCourseCode(c)).filter(Boolean)
  );
  const submittedSet = new Set(
    Array.from(submittedMakeupCodes || []).map((c) => normalizeCourseCode(c)).filter(Boolean)
  );
  const resolvedStudentHeId = studentHeId != null && Number(studentHeId) > 0 ? Number(studentHeId) : null;

  // Nhóm các đợt thi sắp tới theo idMon & courseCode (chỉ giữ đúng hệ đào tạo nếu biết hệ của SV)
  const batchesByMonId = new Map();
  const batchesByCode = new Map();
  const officialWaveWindows = [];
  for (const b of upcomingBatchCourses || []) {
    if (!matchesStudentHe(b.heId, resolvedStudentHeId)) continue;
    officialWaveWindows.push({
      hocKy: b.hocKy || null,
      namHoc: String(b.namHoc || '').trim(),
      heId: b.heId != null ? Number(b.heId) : null,
      startDate: formatIsoDate(b.tuNgay),
      endDate: formatIsoDate(b.denNgay)
    });
    if (b.idMon != null) {
      const k = Number(b.idMon);
      if (!batchesByMonId.has(k)) batchesByMonId.set(k, []);
      batchesByMonId.get(k).push(b);
    }
    const cCode = normalizeCourseCode(b.courseCode);
    if (cCode) {
      if (!batchesByCode.has(cCode)) batchesByCode.set(cCode, []);
      batchesByCode.get(cCode).push(b);
    }
  }

  // Nhóm các môn đang được tổ chức giảng dạy trong kỳ theo idMon & courseCode (chỉ giữ đúng hệ đào tạo nếu biết hệ của SV)
  const termByMonId = new Map();
  const termByCode = new Map();
  for (const tc of activeTermCourses || []) {
    if (!matchesStudentHe(tc.heId, resolvedStudentHeId)) continue;
    if (tc.idMon != null) {
      const k = Number(tc.idMon);
      if (!termByMonId.has(k)) termByMonId.set(k, []);
      termByMonId.get(k).push(tc);
    }
    const cCode = normalizeCourseCode(tc.courseCode);
    if (cCode) {
      if (!termByCode.has(cCode)) termByCode.set(cCode, []);
      termByCode.get(cCode).push(tc);
    }
  }

  const opportunities = [];
  const seen = new Set();

  for (const def of deferredRows || []) {
    const code = normalizeCourseCode(def.courseCode);
    if (code && passedSet.has(code)) continue; // SV đã thi lại đạt -> không nhắc thi ghép
    const deferredDotThiId = def.deferredDotThiId != null ? Number(def.deferredDotThiId) : null;

    const batchMatches =
      (def.idMon != null && batchesByMonId.get(Number(def.idMon))) ||
      (code && batchesByCode.get(code)) ||
      [];

    const coveredTerms = new Set();

    // 1. Ưu tiên khớp đợt thi chính thức (đúng hệ đào tạo, khác đợt vừa hoãn, chưa qua ngày thi)
    for (const batch of batchMatches) {
      if (deferredDotThiId != null && batch.idDotThi != null && Number(batch.idDotThi) === deferredDotThiId) {
        continue; // Không gợi ý ghép lại vào chính đợt thi SV vừa xin hoãn
      }

      const key = `${String(def.studentCode || '').toUpperCase()}|dot:${batch.idDotThi}|${batch.idThi || 0}|${code || def.idMon}`;
      if (seen.has(key)) continue;

      const resolvedCode = code || normalizeCourseCode(batch.courseCode);
      const baseOpp = {
        matchSource: 'exam_batch',
        studentCode: String(def.studentCode || '').trim(),
        idMon: def.idMon || batch.idMon || null,
        courseCode: resolvedCode,
        courseName: String(def.courseName || batch.courseName || '').trim(),
        deferredReason: String(def.deferredReason || '').trim(),
        deferredTerm:
          def.deferredSchoolYear
            ? `HK${def.deferredSemester || ''} ${def.deferredSchoolYear}`.trim()
            : '',
        idDotThi: batch.idDotThi,
        idThi: batch.idThi || null,
        kyDangKy: null,
        examBatchCode: String(batch.tenDot || '').trim(),
        examBatchName: buildExamBatchDisplayName(batch),
        examSemester: batch.hocKy || null,
        examSchoolYear: String(batch.namHoc || '').trim(),
        examStartDate: formatIsoDate(batch.tuNgay),
        examEndDate: formatIsoDate(batch.denNgay),
        examDate: formatIsoDate(batch.ngayThi),
        plannedExamDate: '',
        classEndDate: '',
        examPeriod: formatPeriodRange(batch.tuTiet, batch.soTiet, batch.gioThi),
        examClassName: String(batch.tenLopHps || '').trim(),
        openClassCount: null,
        heId: batch.heId != null ? Number(batch.heId) : null,
        alreadySubmitted: Boolean(resolvedCode && submittedSet.has(resolvedCode))
      };
      const evaluated = {
        ...baseOpp,
        ...evaluateMakeupDeadlineWindow(baseOpp, now)
      };
      if (evaluated.reminderStage === 'past_exam') continue;
      if (!includeClosed && !evaluated.isRegistrationOpen) {
        if (batch.hocKy && batch.namHoc) {
          coveredTerms.add(`${batch.hocKy}|${String(batch.namHoc).trim()}`);
        }
        continue;
      }

      // Đợt đã hết hạn nộp đơn chỉ hiển thị tối đa 1 dòng/đợt cho mỗi môn (tránh lặp nhiều ca thi cùng 1 đợt đã khóa)
      const dedupeKey = evaluated.isRegistrationOpen
        ? key
        : `${String(def.studentCode || '').toUpperCase()}|dot_closed:${batch.idDotThi}|${code || def.idMon}`;
      if (seen.has(dedupeKey)) continue;

      seen.add(dedupeKey);
      if (batch.hocKy && batch.namHoc) {
        coveredTerms.add(`${batch.hocKy}|${String(batch.namHoc).trim()}`);
      }
      opportunities.push(evaluated);
    }

    // 2. Khớp môn ĐANG TỔ CHỨC TRONG KỲ / KỲ KẾ TIẾP theo từng đợt thi dự kiến (đúng hệ đào tạo, không cần đợi PĐT tạo đợt thi)
    const termMatches =
      (def.idMon != null && termByMonId.get(Number(def.idMon))) ||
      (code && termByCode.get(code)) ||
      [];

    for (const tc of termMatches) {
      const termSig = tc.hocKy && tc.namHoc ? `${tc.hocKy}|${String(tc.namHoc).trim()}` : '';
      const hasWave = Boolean(tc.examWaveNumber && tc.examWaveStartDate);

      if (hasWave) {
        // Nếu đợt thi dự kiến này đã có TCT_DotThi chính thức trùng khoảng thời gian (đúng hệ, đúng HK/năm học)
        // thì ưu tiên tuyệt đối danh sách môn trong TCT_DotThi chính thức để tránh trùng hoặc gợi ý sai
        const waveAlreadyOfficial = officialWaveWindows.some(
          (ow) =>
            (!tc.hocKy || !ow.hocKy || Number(ow.hocKy) === Number(tc.hocKy)) &&
            (!tc.namHoc || !ow.namHoc || ow.namHoc === String(tc.namHoc).trim()) &&
            (tc.heId == null || ow.heId == null || Number(ow.heId) === Number(tc.heId)) &&
            hasDateRangeOverlap(ow.startDate, ow.endDate, tc.examWaveStartDate, tc.examWaveEndDate)
        );
        if (waveAlreadyOfficial) continue;
      } else if (termSig && coveredTerms.has(termSig)) {
        continue; // Đã có đợt thi chính thức cho đúng học kỳ này
      }

      const key = `${String(def.studentCode || '').toUpperCase()}|term:${tc.kyDangKy || termSig}|w:${tc.examWaveNumber || 0}|${code || def.idMon}`;
      if (seen.has(key)) continue;

      const classCount = Number(tc.openClassCount) || 1;
      const termLabel = tc.namHoc
        ? `HK${tc.hocKy || ''} (${String(tc.namHoc).trim()})`.trim()
        : 'Học kỳ hiện tại';
      const waveRangeVi =
        tc.examWaveStartDate && tc.examWaveEndDate
          ? `${formatViDate(tc.examWaveStartDate)} – ${formatViDate(tc.examWaveEndDate)}`
          : '';
      const batchDisplayName = hasWave
        ? `Dự kiến HK${tc.hocKy || ''} Đợt ${tc.examWaveNumber} (${String(tc.namHoc || '').trim()}) — ${tc.examWaveWeeks || ''}${waveRangeVi ? ` (${waveRangeVi})` : ''} • ${classCount} lớp HP`.replace(/\s+/g, ' ').trim()
        : `Tổ chức trong ${termLabel} (${classCount} lớp HP — Dự kiến thi cuối kỳ)`;

      const resolvedCode = code || normalizeCourseCode(tc.courseCode);
      const baseOpp = {
        matchSource: 'active_term',
        studentCode: String(def.studentCode || '').trim(),
        idMon: def.idMon || tc.idMon || null,
        courseCode: resolvedCode,
        courseName: String(def.courseName || tc.courseName || '').trim(),
        deferredReason: String(def.deferredReason || '').trim(),
        deferredTerm:
          def.deferredSchoolYear
            ? `HK${def.deferredSemester || ''} ${def.deferredSchoolYear}`.trim()
            : '',
        idDotThi: hasWave
          ? `plan_${tc.kyDangKy || `${tc.hocKy}_${tc.namHoc}`}_w${tc.examWaveNumber}`
          : null,
        idThi: null,
        kyDangKy: tc.kyDangKy || null,
        examWaveNumber: tc.examWaveNumber || null,
        examWaveWeeks: tc.examWaveWeeks || '',
        examBatchCode: hasWave ? `HK${tc.hocKy || ''}-D${tc.examWaveNumber}` : '',
        examBatchName: batchDisplayName,
        examSemester: tc.hocKy || null,
        examSchoolYear: String(tc.namHoc || '').trim(),
        examStartDate: hasWave ? tc.examWaveStartDate : '',
        examEndDate: hasWave ? (tc.examWaveEndDate || tc.examWaveStartDate) : formatIsoDate(tc.denNgay),
        examDate: '',
        plannedExamDate: formatIsoDate(tc.plannedExamDate) || (hasWave ? tc.examWaveStartDate : ''),
        classEndDate: formatIsoDate(tc.classEndDate),
        examPeriod: '',
        examClassName: String(tc.sampleClassName || '').trim(),
        openClassCount: classCount,
        heId: tc.heId != null ? Number(tc.heId) : null,
        alreadySubmitted: Boolean(resolvedCode && submittedSet.has(resolvedCode))
      };
      const evaluated = {
        ...baseOpp,
        ...evaluateMakeupDeadlineWindow(baseOpp, now)
      };
      if (evaluated.reminderStage === 'past_exam') continue;
      if (!includeClosed && !evaluated.isRegistrationOpen) continue;

      seen.add(key);
      opportunities.push(evaluated);
    }
  }

  return opportunities;
}

/**
 * Dựng nội dung Push Notification nhắc sinh viên đăng ký Thi ghép theo từng mốc TRƯỚC HẠN CHÓT NỘP ĐƠN
 * (Quy định: hạn chót = ngày bắt đầu kỳ thi - 14 ngày; nhắc ở đầu kỳ, trước hạn 14 ngày, 7 ngày, 3 ngày cuối)
 */
function buildDeferredExamPush(opp) {
  const stage = opp.reminderStage || 'early_notice';
  const startVi = formatViDate(opp.examPeriodStartDate || opp.estimatedExamDate);
  const deadlineVi = formatViDate(opp.registrationDeadlineDate || opp.recommendedDeadlineDate);
  const daysDeadlineStr =
    opp.daysUntilDeadline != null
      ? opp.daysUntilDeadline === 0
        ? 'hôm nay là hạn chót'
        : `còn ${opp.daysUntilDeadline} ngày`
      : '';

  const baseData = {
    type: 'deferred_exam_makeup',
    serviceCode: 'DANG_KY_THI_GHEP',
    matchSource: opp.matchSource || 'exam_batch',
    reminderStage: stage,
    urgency: opp.urgency || 'info',
    courseCode: opp.courseCode,
    courseName: opp.courseName,
    idDotThi: opp.idDotThi || null,
    kyDangKy: opp.kyDangKy || null,
    examBatchName: opp.examBatchName,
    examStartDate: opp.examStartDate || '',
    examEndDate: opp.examEndDate || '',
    examPeriodStartDate: opp.examPeriodStartDate || opp.estimatedExamDate || '',
    estimatedExamDate: opp.estimatedExamDate || '',
    registrationDeadlineDate: opp.registrationDeadlineDate || opp.recommendedDeadlineDate || '',
    recommendedDeadlineDate: opp.recommendedDeadlineDate || '',
    daysUntilDeadline: opp.daysUntilDeadline ?? null,
    isRegistrationOpen: opp.isRegistrationOpen !== false,
    deferredReason: opp.deferredReason || ''
  };

  if (stage === 'final_call') {
    return {
      title: `🚨 Sắp hết hạn (${daysDeadlineStr}): Thi ghép ${opp.courseName}`,
      body: `Môn ${opp.courseName} (${opp.courseCode}) thi từ ${startVi}. Hạn nộp: ${deadlineVi} (trước 14 ngày). Nộp ngay trên Một cửa!`,
      data: baseData
    };
  }

  if (stage === 'deadline_soon') {
    return {
      title: `⏰ Còn ${opp.daysUntilDeadline} ngày tới hạn: Thi ghép ${opp.courseName}`,
      body: `Môn ${opp.courseName} (${opp.courseCode}) thi từ ${startVi}. Hạn nộp: ${deadlineVi} (trước 14 ngày). Nộp sớm trên Một cửa để kịp duyệt 3 cấp.`,
      data: baseData
    };
  }

  if (stage === 'open_window') {
    return {
      title: `📅 Mở đăng ký thi ghép (hạn ${deadlineVi}): ${opp.courseName}`,
      body: `Môn ${opp.courseName} (${opp.courseCode}) thi từ ${startVi}. Hạn nộp: ${deadlineVi} (trước 14 ngày). Nhấn để nộp đơn trên Một cửa.`,
      data: baseData
    };
  }

  if (opp.matchSource === 'active_term') {
    const termStr = opp.examSchoolYear
      ? `HK${opp.examSemester || ''} (${opp.examSchoolYear})`.trim()
      : 'học kỳ hiện tại';
    const wavePart = opp.examWaveNumber && opp.examWaveWeeks
      ? ` — Đợt ${opp.examWaveNumber} (${opp.examWaveWeeks}${startVi ? `, từ ${startVi}` : ''})`
      : '';
    const advice = deadlineVi ? ` Hạn nộp: ${deadlineVi} (trước 14 ngày).` : ' Hạn nộp: trước kỳ thi 14 ngày.';
    return {
      title: `📝 Môn hoãn thi có lớp mở: ${opp.courseName}`,
      body: `Môn ${opp.courseName} (${opp.courseCode}) mở trong ${termStr}${wavePart} (${opp.openClassCount || 1} lớp HP).${advice}`,
      data: baseData
    };
  }

  const periodStr =
    opp.examStartDate && opp.examEndDate
      ? ` (${formatViDate(opp.examStartDate)} - ${formatViDate(opp.examEndDate)})`
      : '';
  const advice = deadlineVi ? ` Hạn nộp: ${deadlineVi} (trước 14 ngày).` : ' Hạn nộp: trước kỳ thi 14 ngày.';
  return {
    title: `📝 Đợt thi sắp tới có môn hoãn thi: ${opp.courseName}`,
    body: `${opp.examBatchName}${periodStr} có thi môn ${opp.courseName} (${opp.courseCode}).${advice}`,
    data: baseData
  };
}

/**
 * Dựng Email nhắc nộp đơn thi ghép đúng hạn gửi tới email trường của sinh viên (@tuaf.edu.vn)
 */
function buildDeferredExamEmail({ student = {}, opp = {} } = {}) {
  const push = buildDeferredExamPush(opp);
  const startVi = formatViDate(opp.examPeriodStartDate || opp.estimatedExamDate) || 'Theo kế hoạch kỳ thi';
  const deadlineVi =
    formatViDate(opp.registrationDeadlineDate || opp.recommendedDeadlineDate) ||
    'Trước ngày bắt đầu kỳ thi 14 ngày';
  const fullName = escapeHtml(student.fullName || student.username || 'Sinh viên');
  const stageBadge =
    opp.reminderStage === 'final_call'
      ? '<span style="background:#fee2e2;color:#b91c1c;padding:3px 10px;border-radius:12px;font-weight:700;font-size:12px;">NHẮC CHÓT — SẮP HẾT HẠN NỘP ĐƠN</span>'
      : opp.reminderStage === 'deadline_soon'
      ? '<span style="background:#ffedd5;color:#c2410c;padding:3px 10px;border-radius:12px;font-weight:700;font-size:12px;">NHẮC GẤP — CÒN 1 TUẦN TỚI HẠN CHÓT</span>'
      : '<span style="background:#fef3c7;color:#92400e;padding:3px 10px;border-radius:12px;font-weight:700;font-size:12px;">ĐANG MỞ ĐĂNG KÝ THI GHÉP</span>';

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#0f172a;line-height:1.6;">
      <div style="background:#15803d;color:#ffffff;padding:16px 20px;border-radius:10px 10px 0 0;">
        <h2 style="margin:0;font-size:17px;">Phòng Đào tạo TUAF — Nhắc thời hạn đăng ký Thi ghép</h2>
      </div>
      <div style="border:1px solid #e2e8f0;border-top:none;padding:20px;border-radius:0 0 10px 10px;background:#ffffff;">
        <p style="margin-top:0;">${stageBadge}</p>
        <p>Chào <strong>${fullName}</strong> (${escapeHtml(student.username || '')}),</p>
        <p>Hệ thống ghi nhận bạn có học phần đã hoãn thi đang có đợt thi sắp mở tiếp nhận đăng ký thi ghép:</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;margin:12px 0;">
          <div><strong>Học phần:</strong> ${escapeHtml(opp.courseName || '')} (${escapeHtml(opp.courseCode || '')})</div>
          <div><strong>Đợt / Học kỳ:</strong> ${escapeHtml(opp.examBatchName || '')}</div>
          <div><strong>Ngày bắt đầu kỳ thi:</strong> ${escapeHtml(startVi)}</div>
          <div><strong>Hạn chót nộp đơn (trước kỳ thi 14 ngày):</strong> <strong style="color:#b91c1c;">${escapeHtml(deadlineVi)}</strong></div>
        </div>
        <p><strong>Quy định bắt buộc:</strong> Thời hạn nộp đơn đăng ký thi ghép là <strong>trước thời điểm bắt đầu kỳ thi 02 tuần (14 ngày)</strong>. Sau thời hạn này, hệ thống sẽ đóng tiếp nhận cho đợt thi tương ứng. Đơn cần qua 3 cấp phê duyệt (<strong>Sinh viên ký → GVCN → Ban Chủ nhiệm Khoa → Phòng Đào tạo</strong>), vì vậy bạn cần nộp sớm để kịp xử lý.</p>
        <p style="margin-bottom:0;">Hãy mở ứng dụng <strong>TUAF Schedule → Một Cửa → Xin hoãn thi &amp; Đăng ký thi ghép → Tab Đăng ký thi ghép</strong> để nộp đơn trực tuyến.</p>
      </div>
    </div>
  `;
  return {
    subject: `[TUAF Đào tạo] ${push.title.replace(/^[^\p{L}\p{N}]+/u, '')}`,
    html
  };
}

/**
 * Truy vấn danh sách đợt thi sắp tới & các môn tổ chức thi từ SQL Server TUAF (chỉ đọc),
 * kèm Mo_ta (tên đợt thi đầy đủ) và lịch ca thi chi tiết từ MARK_TochucThi_TC nếu đã xếp.
 */
async function fetchUpcomingExamBatchCourses(pool) {
  const res = await pool.request().query(`
    SELECT DISTINCT
      dt.ID_dot_thi AS idDotThi,
      dt.Ten_dot AS tenDot,
      dt.Mo_ta AS moTa,
      dt.Hoc_ky AS hocKy,
      dt.Nam_hoc AS namHoc,
      dt.Lan_thi AS lanThi,
      dt.ID_he AS heId,
      dt.Tu_ngay AS tuNgay,
      dt.Den_ngay AS denNgay,
      dtm.ID_mon AS idMon,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      mt.ID_thi AS idThi,
      mt.Ngay_thi AS ngayThi,
      mt.Tu_tiet AS tuTiet,
      mt.So_tiet AS soTiet,
      mt.Gio_thi AS gioThi,
      mt.Ten_lop_hps AS tenLopHps
    FROM TCT_DotThi dt
    JOIN TCT_DotThi_Mon dtm ON dt.ID_dot_thi = dtm.ID_dot_thi
    JOIN dmMonHoc mh ON dtm.ID_mon = mh.ID_mon
    LEFT JOIN MARK_TochucThi_TC mt
      ON mt.ID_dot_thi = dt.ID_dot_thi
      AND mt.ID_mon = dtm.ID_mon
      AND mt.Ngay_thi >= CAST(GETDATE() AS DATE)
    WHERE dt.Den_ngay >= CAST(GETDATE() AS DATE)
    ORDER BY dt.Tu_ngay ASC, mt.Ngay_thi ASC
  `);
  return res.recordset || [];
}

/**
 * Truy vấn lịch các tuần Ôn + thi (ID_ky_hieu = 2, ký hiệu 'OT') theo từng Năm học & Hệ đào tạo
 * từ kế hoạch đào tạo chính thức (PLAN_KeHoachLop + PLAN_KeHoachTuan + PLAN_KeHoachNam).
 */
async function fetchPlannedExamWindows(pool) {
  const res = await pool.request().query(`
    SELECT
      khn.Nam_hoc AS namHoc,
      l.ID_he AS heId,
      t.Tuan_thu AS weekNum,
      CAST(t.Tu_ngay AS DATE) AS startDate,
      CAST(t.Den_ngay AS DATE) AS endDate,
      COUNT(DISTINCT kl.ID_lop) AS lopCount
    FROM PLAN_KeHoachLop kl
    JOIN PLAN_KeHoachTuan t ON kl.ID_kh_tuan = t.ID_kh_tuan
    JOIN PLAN_KeHoachNam khn ON t.ID_kh = khn.ID_kh
    JOIN STU_Lop l ON kl.ID_lop = l.ID_lop
    WHERE kl.ID_ky_hieu = 2
      AND khn.Den_ngay >= CAST(GETDATE() AS DATE)
      AND l.ID_he IS NOT NULL
      AND l.ID_he > 0
    GROUP BY khn.Nam_hoc, l.ID_he, t.Tuan_thu, CAST(t.Tu_ngay AS DATE), CAST(t.Den_ngay AS DATE)
    ORDER BY khn.Nam_hoc ASC, l.ID_he ASC, t.Tuan_thu ASC
  `);
  return res.recordset || [];
}

/**
 * Truy vấn danh sách các môn ĐANG ĐƯỢC TỔ CHỨC GIẢNG DẠY TRONG HỌC KỲ HIỆN TẠI / KẾ TIẾP
 * (PLAN_HocKyDangKy_TC + PLAN_MonTinChi_TC + PLAN_LopTinChi_TC) — không cần đợi tạo TCT_DotThi!
 * Tự động phân tách theo từng đợt thi dự kiến của học kỳ (VD: HK2 Đợt 1 Tuần 34-35 & Đợt 2 Tuần 45-46)
 * dựa trên Den_tuan của lớp HP và lịch tuần Ôn + thi (OT) trong PLAN_KeHoachLop.
 */
async function fetchActiveTermCourses(pool, plannedExamWindows = null) {
  const [res, otWeeks] = await Promise.all([
    pool.request().query(`
      SELECT
        hk.Ky_dang_ky AS kyDangKy,
        hk.Hoc_ky AS hocKy,
        hk.Nam_hoc AS namHoc,
        hk.id_he AS heId,
        hk.Tu_tuan AS termStartWeek,
        hk.Den_tuan AS termEndWeek,
        hk.Tu_ngay AS tuNgay,
        hk.Den_ngay AS denNgay,
        mtc.ID_mon AS idMon,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName,
        ltc.Den_tuan AS classEndWeek,
        COUNT(DISTINCT ltc.ID_lop_tc) AS openClassCount,
        MIN(ltc.Ten_lop_hp) AS sampleClassName,
        MIN(COALESCE(CAST(ltc.Ngay_thi_ket_thuc_mon AS DATETIME), ltc.Ngay_thi)) AS plannedExamDate,
        MAX(ltc.Den_ngay) AS classEndDate
      FROM PLAN_HocKyDangKy_TC hk
      JOIN PLAN_MonTinChi_TC mtc ON mtc.Ky_dang_ky = hk.Ky_dang_ky
      JOIN PLAN_LopTinChi_TC ltc ON ltc.ID_mon_tc = mtc.ID_mon_tc AND ISNULL(ltc.Huy_lop, 0) = 0
      JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
      WHERE hk.Den_ngay >= CAST(GETDATE() AS DATE)
      GROUP BY
        hk.Ky_dang_ky, hk.Hoc_ky, hk.Nam_hoc, hk.id_he,
        hk.Tu_tuan, hk.Den_tuan, hk.Tu_ngay, hk.Den_ngay,
        mtc.ID_mon, mh.Ky_hieu, mh.Ten_mon, ltc.Den_tuan
      ORDER BY hk.Tu_ngay ASC, mh.Ten_mon ASC, ltc.Den_tuan ASC
    `),
    Array.isArray(plannedExamWindows)
      ? Promise.resolve(plannedExamWindows)
      : fetchPlannedExamWindows(pool).catch(() => [])
  ]);
  return expandActiveTermCoursesByExamWaves(res.recordset || [], otWeeks || []);
}

/**
 * Tra cứu ID_he (hệ đào tạo: 4=ĐHCQ, 6=ĐTTX, 3=Thạc sĩ, ...) của sinh viên từ CSDL TUAF (chỉ đọc)
 */
async function fetchStudentHeId(pool, idSv) {
  if (!idSv) return null;
  try {
    const res = await pool.request()
      .input('idSv', sql.NVarChar(100), String(idSv))
      .query(`
        SELECT TOP 1 l.ID_he AS heId
        FROM STU_DanhSach ds
        JOIN STU_Lop l ON ds.ID_lop = l.ID_lop
        WHERE ds.ID_sv = @idSv AND l.ID_he IS NOT NULL AND l.ID_he > 0
      `);
    const v = res.recordset?.[0]?.heId;
    return v != null && Number(v) > 0 ? Number(v) : null;
  } catch (_e) {
    return null;
  }
}

/**
 * Danh sách các đợt thi sắp tới (TCT_DotThi) để SV chọn trực tiếp khi đăng ký thi ghép
 */
async function fetchUpcomingExamBatches(pool) {
  const res = await pool.request().query(`
    SELECT
      dt.ID_dot_thi AS idDotThi,
      dt.Ten_dot AS tenDot,
      dt.Mo_ta AS moTa,
      dt.Hoc_ky AS hocKy,
      dt.Nam_hoc AS namHoc,
      dt.Lan_thi AS lanThi,
      dt.ID_he AS heId,
      dt.Tu_ngay AS tuNgay,
      dt.Den_ngay AS denNgay
    FROM TCT_DotThi dt
    WHERE dt.Den_ngay >= CAST(GETDATE() AS DATE)
    ORDER BY dt.Tu_ngay ASC
  `);
  return (res.recordset || []).map((b) => ({
    idDotThi: b.idDotThi,
    examBatchCode: String(b.tenDot || '').trim(),
    examBatchName: buildExamBatchDisplayName(b),
    hocKy: b.hocKy || null,
    namHoc: String(b.namHoc || '').trim(),
    lanThi: b.lanThi || 1,
    heId: b.heId != null ? Number(b.heId) : null,
    startDate: formatIsoDate(b.tuNgay),
    endDate: formatIsoDate(b.denNgay),
  }));
}

/**
 * Lấy danh sách lịch thi sắp tới (và trong 7 ngày gần nhất) của chính SV để chọn Xin hoãn thi
 */
async function fetchStudentUpcomingExams(pool, idSv) {
  if (!idSv) return [];
  const res = await pool.request()
    .input('idSv', sql.NVarChar(100), String(idSv))
    .query(`
      SELECT
        t.ID_thi AS idThi,
        t.ID_dot_thi AS idDotThi,
        t.ID_mon AS idMon,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName,
        t.Hoc_ky AS semester,
        t.Nam_hoc AS schoolYear,
        COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, t.Ngay_thi) AS ngayThi,
        COALESCE(mtp.Tu_tiet, dtp.Tu_tiet, t.Tu_tiet) AS tuTiet,
        COALESCE(mtp.So_tiet, dtp.So_tiet, t.So_tiet, 2) AS soTiet,
        COALESCE(NULLIF(mtp.Gio_thi, ''), NULLIF(t.Gio_thi, ''), '') AS gioThi,
        t.Ten_lop_hps AS examClassName,
        dt.Ten_dot AS tenDot,
        dt.Mo_ta AS moTa,
        ct.So_bao_danh AS sbd,
        ISNULL(ct.Hoan_thi, 0) AS hoanThi,
        COALESCE(dmph.So_phong, mtp.Ten_phong, dtp.Ten_phong, ph.So_phong, '') AS examRoom
      FROM MARK_TochucThiChiTiet_TC ct
      JOIN MARK_TochucThi_TC t ON ct.ID_thi = t.ID_thi
      JOIN dmMonHoc mh ON t.ID_mon = mh.ID_mon
      LEFT JOIN TCT_DotThi dt ON t.ID_dot_thi = dt.ID_dot_thi
      LEFT JOIN MARK_ToChucThiPhong_TC mtp ON ct.ID_phong_thi = mtp.ID_phong_thi
      LEFT JOIN TCT_DotThi_Phong dtp ON COALESCE(mtp.ID_dot_thi_phong, ct.ID_phong_thi) = dtp.ID_dot_thi_phong
      LEFT JOIN dmPhongHoc dmph ON COALESCE(mtp.ID_phong, dtp.ID_phong) = dmph.ID_phong
      LEFT JOIN PLAN_PhongHoc ph ON COALESCE(mtp.ID_phong, ct.ID_phong_thi) = ph.ID_phong
      WHERE ct.ID_sv = @idSv
        AND ISNULL(ct.Hoan_thi, 0) = 0
        AND COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, t.Ngay_thi) >= DATEADD(DAY, -7, CAST(GETDATE() AS DATE))
      ORDER BY COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, t.Ngay_thi) ASC, COALESCE(mtp.Tu_tiet, dtp.Tu_tiet, t.Tu_tiet) ASC
    `);

  return (res.recordset || []).map((r) => {
    const base = {
      idThi: r.idThi,
      idDotThi: r.idDotThi || null,
      idMon: r.idMon,
      courseCode: normalizeCourseCode(r.courseCode),
      courseName: String(r.courseName || '').trim(),
      semester: r.semester || null,
      schoolYear: String(r.schoolYear || '').trim(),
      examBatchName: buildExamBatchDisplayName({
        moTa: r.moTa,
        tenDot: r.tenDot,
        hocKy: r.semester,
        namHoc: r.schoolYear,
      }),
      examDate: formatIsoDate(r.ngayThi),
      examPeriod: formatPeriodRange(r.tuTiet, r.soTiet, r.gioThi),
      examRoom: String(r.examRoom || '').trim(),
      sbd: String(r.sbd || '').trim(),
      examClassName: String(r.examClassName || '').trim(),
    };
    return {
      ...base,
      ...evaluateDeferDeadlineWindow(base),
    };
  });
}

/**
 * Ngữ cảnh đầy đủ cho dịch vụ Một cửa Khảo thí 2 Tab (Xin hoãn thi + Đăng ký thi ghép)
 */
async function getStudentExamOneStopContext(user, { studentProfile = null, now = new Date() } = {}) {
  const empty = { deferrableExams: [], deferredCourses: [], upcomingBatches: [] };
  if (!user || !user.tuafStudentId) return empty;
  try {
    const pool = await getPool();
    let studentHeId =
      studentProfile?.heId != null && Number(studentProfile.heId) > 0
        ? Number(studentProfile.heId)
        : null;

    const [
      resolvedHeId,
      deferrableExams,
      deferredRows,
      upcomingBatchCourses,
      activeTermCourses,
      rawBatches,
      userGrades,
      approvedDeferRequests,
      submittedMakeupRequests
    ] = await Promise.all([
      studentHeId != null ? Promise.resolve(studentHeId) : fetchStudentHeId(pool, user.tuafStudentId),
      fetchStudentUpcomingExams(pool, user.tuafStudentId).catch(() => []),
      fetchStudentDeferredExams(pool, user.tuafStudentId).catch(() => []),
      fetchUpcomingExamBatchCourses(pool).catch(() => []),
      fetchActiveTermCourses(pool).catch(() => []),
      fetchUpcomingExamBatches(pool).catch(() => []),
      Grade.findAll({ where: { userId: user.id } }).catch(() => []),
      ServiceRequest.findAll({
        where: {
          studentUserId: user.id,
          serviceCode: 'DON_HOAN_THI',
          status: { [Op.in]: ACTIVE_MAKEUP_STATUSES }
        }
      }).catch(() => []),
      ServiceRequest.findAll({
        where: {
          studentUserId: user.id,
          serviceCode: 'DANG_KY_THI_GHEP',
          status: { [Op.in]: ACTIVE_MAKEUP_STATUSES }
        }
      }).catch(() => [])
    ]);

    studentHeId = resolvedHeId;

    const passedCodes = new Set(
      (userGrades || [])
        .filter((g) => g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I')
        .map((g) => normalizeCourseCode(g.courseCode))
    );
    const submittedMakeupCodes = extractSubmittedMakeupCourseCodes(submittedMakeupRequests);

    // LỌC CỨNG danh sách đợt thi sắp mở đúng theo hệ đào tạo (ID_he) của sinh viên ("của hệ nào load ra của hệ đó"),
    // đồng thời bổ sung các đợt thi dự kiến của học kỳ kế tiếp (theo tuần OT) nếu PĐT chưa tạo TCT_DotThi chính thức.
    // Gắn kèm trạng thái thời hạn nộp đơn (trước ngày bắt đầu kỳ thi 14 ngày): Phương án A — sắp đợt còn hạn lên trước,
    // đợt quá hạn nằm sau (mờ & khóa chọn) để SV hiểu rõ lý do.
    const officialBatches = [...rawBatches]
      .filter((b) => matchesStudentHe(b.heId, studentHeId))
      .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
    const studentActiveTermCourses = (activeTermCourses || []).filter((tc) =>
      matchesStudentHe(tc.heId, studentHeId)
    );
    const plannedBatches = buildPlannedUpcomingBatches(studentActiveTermCourses, officialBatches, now);
    const upcomingBatches = [...officialBatches, ...plannedBatches]
      .map((b) => ({
        ...b,
        ...evaluateMakeupDeadlineWindow({ examStartDate: b.startDate, examEndDate: b.endDate }, now)
      }))
      .filter((b) => b.reminderStage !== 'past_exam')
      .sort((a, b) => {
        if (a.isRegistrationOpen !== b.isRegistrationOpen) {
          return a.isRegistrationOpen ? -1 : 1;
        }
        return a.isRegistrationOpen
          ? String(a.startDate || '').localeCompare(String(b.startDate || ''))
          : String(b.startDate || '').localeCompare(String(a.startDate || ''));
      });

    // Đánh giá lại thời hạn xin hoãn thi theo mốc `now` và sắp môn còn hạn lên trước, môn quá hạn (7 ngày gần nhất) nằm sau
    const evaluatedDeferrableExams = (deferrableExams || [])
      .map((ex) => ({
        ...ex,
        ...evaluateDeferDeadlineWindow(ex, now)
      }))
      .sort((a, b) => {
        if (a.isDeferOpen !== b.isDeferOpen) {
          return a.isDeferOpen ? -1 : 1;
        }
        return a.isDeferOpen
          ? String(a.examDate || '').localeCompare(String(b.examDate || ''))
          : String(b.examDate || '').localeCompare(String(a.examDate || ''));
      });

    // Hợp nhất các môn hoãn thi từ CSDL (Hoan_thi=1) + đơn DON_HOAN_THI đã nộp/duyệt trên App
    const mergedDeferredMap = new Map();
    for (const row of deferredRows || []) {
      const code = normalizeCourseCode(row.courseCode);
      if (code && passedCodes.has(code)) continue;
      const key = code || String(row.idMon || row.courseName);
      if (!mergedDeferredMap.has(key)) {
        mergedDeferredMap.set(key, {
          idMon: row.idMon || null,
          courseCode: code,
          courseName: String(row.courseName || '').trim(),
          deferredDotThiId: row.deferredDotThiId != null ? Number(row.deferredDotThiId) : null,
          deferredTerm: row.deferredSchoolYear ? `HK${row.deferredSemester || ''} ${row.deferredSchoolYear}`.trim() : '',
          deferredReason: String(row.deferredReason || '').trim(),
          source: 'tuaf_db',
        });
      }
    }
    for (const reqRow of approvedDeferRequests || []) {
      const exams = Array.isArray(reqRow.formData?.selectedExams) ? reqRow.formData.selectedExams : [];
      for (const ex of exams) {
        const code = normalizeCourseCode(ex.courseCode);
        if (code && passedCodes.has(code)) continue;
        const key = code || String(ex.idMon || ex.courseName);
        if (!mergedDeferredMap.has(key)) {
          mergedDeferredMap.set(key, {
            idMon: ex.idMon || null,
            courseCode: code,
            courseName: String(ex.courseName || '').trim(),
            deferredDotThiId: ex.idDotThi != null && Number.isFinite(Number(ex.idDotThi)) ? Number(ex.idDotThi) : null,
            deferredTerm: ex.examBatchName || ex.examDate || '',
            deferredReason: String(reqRow.formData?.reason || '').trim(),
            source: 'app_request',
          });
        }
      }
    }

    // Ghép danh sách đợt thi / môn tổ chức trong kỳ phù hợp (đúng hệ đào tạo, khác đợt vừa hoãn, includeClosed=true cho Phương án A)
    const matchedOpps = matchDeferredExamsWithUpcomingBatches({
      deferredRows: Array.from(mergedDeferredMap.values()).map((d) => ({
        studentCode: user.username,
        idMon: d.idMon,
        courseCode: d.courseCode,
        courseName: d.courseName,
        deferredDotThiId: d.deferredDotThiId,
        deferredReason: d.deferredReason,
        deferredSemester: '',
        deferredSchoolYear: d.deferredTerm
      })),
      upcomingBatchCourses,
      activeTermCourses,
      passedCourseCodes: passedCodes,
      submittedMakeupCodes,
      studentHeId,
      includeClosed: true,
      now
    }).sort((a, b) => {
      if (a.isRegistrationOpen !== b.isRegistrationOpen) {
        return a.isRegistrationOpen ? -1 : 1;
      }
      return a.isRegistrationOpen
        ? String(a.examPeriodStartDate || '').localeCompare(String(b.examPeriodStartDate || ''))
        : String(b.examPeriodStartDate || '').localeCompare(String(a.examPeriodStartDate || ''));
    });

    const oppsByCode = new Map();
    for (const opp of matchedOpps) {
      const key = opp.courseCode || String(opp.idMon || opp.courseName);
      if (!oppsByCode.has(key)) oppsByCode.set(key, []);
      oppsByCode.get(key).push(opp);
    }

    const deferredCourses = Array.from(mergedDeferredMap.values()).map((d) => {
      const key = d.courseCode || String(d.idMon || d.courseName);
      const opts = oppsByCode.get(key) || [];
      const primaryOpt = opts.find((o) => o.isRegistrationOpen) || opts[0] || null;
      return {
        ...d,
        alreadySubmitted: Boolean(d.courseCode && submittedMakeupCodes.has(d.courseCode)),
        hasOpenOption: opts.some((o) => o.isRegistrationOpen),
        examPeriodStartDate: primaryOpt?.examPeriodStartDate || '',
        estimatedExamDate: primaryOpt?.estimatedExamDate || '',
        registrationDeadlineDate: primaryOpt?.registrationDeadlineDate || '',
        recommendedDeadlineDate: primaryOpt?.recommendedDeadlineDate || '',
        daysUntilExam: primaryOpt?.daysUntilExam ?? null,
        daysUntilDeadline: primaryOpt?.daysUntilDeadline ?? null,
        isRegistrationOpen: primaryOpt ? Boolean(primaryOpt.isRegistrationOpen) : upcomingBatches.some((b) => b.isRegistrationOpen),
        reminderStage: primaryOpt?.reminderStage || 'early_notice',
        urgency: primaryOpt?.urgency || 'info',
        closedReason: primaryOpt?.closedReason || '',
        deadlineAdvice: primaryOpt?.deadlineAdvice || '',
        upcomingOptions: opts,
      };
    });

    return {
      deferrableExams: evaluatedDeferrableExams,
      deferredCourses,
      upcomingBatches: upcomingBatches.slice(0, 20),
    };
  } catch (err) {
    console.warn('⚠️ [DeferredExam] Lỗi tải ngữ cảnh thi Một cửa:', err.message);
    return empty;
  }
}

/**
 * Lấy danh sách môn hoãn thi của 1 sinh viên từ MARK_TochucThiChiTiet_TC (chỉ đọc)
 */
async function fetchStudentDeferredExams(pool, idSv) {
  if (!idSv) return [];
  const res = await pool.request()
    .input('idSv', sql.NVarChar(100), String(idSv))
    .query(`
      SELECT
        sv.Ma_sv AS studentCode,
        t.ID_dot_thi AS deferredDotThiId,
        t.ID_mon AS idMon,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName,
        t.Hoc_ky AS deferredSemester,
        t.Nam_hoc AS deferredSchoolYear,
        ct.Ly_do_hoan_thi AS deferredReason
      FROM MARK_TochucThiChiTiet_TC ct
      JOIN MARK_TochucThi_TC t ON ct.ID_thi = t.ID_thi
      JOIN dmMonHoc mh ON t.ID_mon = mh.ID_mon
      JOIN STU_HoSoSinhVien sv ON ct.ID_sv = sv.ID_sv
      WHERE ct.ID_sv = @idSv
        AND ISNULL(ct.Hoan_thi, 0) = 1
    `);
  return res.recordset || [];
}

/**
 * Trả về danh sách cơ hội đăng ký thi ghép cho 1 sinh viên đang đăng nhập trên App
 * (cả khi Phòng Đào tạo chưa tạo đợt thi — chỉ cần môn có tổ chức giảng dạy trong kỳ,
 * LỌC CỨNG ĐÚNG HỆ ĐÀO TẠO ID_he của SV, kèm mốc đếm ngược & hạn khuyến nghị nộp sớm 2-3 tuần)
 */
async function getStudentDeferredExamOpportunities(user, { now = new Date() } = {}) {
  if (!user || !user.tuafStudentId) return [];
  try {
    const pool = await getPool();
    const [
      studentHeId,
      deferredRows,
      upcomingBatchCourses,
      activeTermCourses,
      userGrades,
      approvedDeferRequests,
      submittedMakeupRequests
    ] = await Promise.all([
      fetchStudentHeId(pool, user.tuafStudentId),
      fetchStudentDeferredExams(pool, user.tuafStudentId).catch(() => []),
      fetchUpcomingExamBatchCourses(pool).catch(() => []),
      fetchActiveTermCourses(pool).catch(() => []),
      Grade.findAll({ where: { userId: user.id } }).catch(() => []),
      ServiceRequest.findAll({
        where: {
          studentUserId: user.id,
          serviceCode: 'DON_HOAN_THI',
          status: { [Op.in]: ACTIVE_MAKEUP_STATUSES }
        }
      }).catch(() => []),
      ServiceRequest.findAll({
        where: {
          studentUserId: user.id,
          serviceCode: 'DANG_KY_THI_GHEP',
          status: { [Op.in]: ACTIVE_MAKEUP_STATUSES }
        }
      }).catch(() => [])
    ]);

    const passedCodes = new Set(
      (userGrades || [])
        .filter((g) => g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I')
        .map((g) => normalizeCourseCode(g.courseCode))
    );
    const submittedMakeupCodes = extractSubmittedMakeupCourseCodes(submittedMakeupRequests);

    // Gộp thêm các môn SV đã nộp đơn hoãn thi trên App (phòng trường hợp CSDL trường chưa kịp đánh dấu Hoan_thi=1)
    const combinedDeferred = [...(deferredRows || [])];
    const existingCodes = new Set(combinedDeferred.map((r) => normalizeCourseCode(r.courseCode)).filter(Boolean));
    for (const reqRow of approvedDeferRequests || []) {
      const exams = Array.isArray(reqRow.formData?.selectedExams) ? reqRow.formData.selectedExams : [];
      for (const ex of exams) {
        const code = normalizeCourseCode(ex.courseCode);
        if (code && existingCodes.has(code)) continue;
        if (code) existingCodes.add(code);
        combinedDeferred.push({
          studentCode: user.username,
          deferredDotThiId: ex.idDotThi != null && Number.isFinite(Number(ex.idDotThi)) ? Number(ex.idDotThi) : null,
          idMon: ex.idMon || null,
          courseCode: code,
          courseName: String(ex.courseName || '').trim(),
          deferredSemester: '',
          deferredSchoolYear: ex.examBatchName || ex.examDate || '',
          deferredReason: String(reqRow.formData?.reason || '').trim()
        });
      }
    }

    return matchDeferredExamsWithUpcomingBatches({
      deferredRows: combinedDeferred,
      upcomingBatchCourses,
      activeTermCourses,
      passedCourseCodes: passedCodes,
      submittedMakeupCodes,
      studentHeId,
      includeClosed: false,
      now
    }).filter((opp) => opp.isRegistrationOpen);
  } catch (err) {
    console.warn('⚠️ [DeferredExam] Lỗi tải cơ hội thi ghép:', err.message);
    return [];
  }
}

/**
 * Quét định kỳ toàn bộ sinh viên đang dùng App có môn hoãn thi khớp với đợt thi sắp tới
 * HOẶC môn đang được tổ chức giảng dạy trong học kỳ:
 * - Tự động nhắc đa tầng theo mốc thời gian: đầu kỳ -> trước kỳ thi 3 tuần (21 ngày) -> 2 tuần (14 ngày) -> nhắc chót (10 ngày)
 * - Tự động gửi cả Push Notification + Email trường (@tuaf.edu.vn) ở khung vàng 2-3 tuần và nhắc chót
 * - Tự động DỪNG nhắc đối với môn SV đã nộp đơn DANG_KY_THI_GHEP
 */
async function scanAndNotifyDeferredExams({ deps = {}, now = new Date() } = {}) {
  const UserModel = deps.User || User;
  const GradeModel = deps.Grade || Grade;
  const ServiceRequestModel = deps.ServiceRequest || ServiceRequest;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;
  const sendEmailFn = deps.sendEmail || sendOneStopEmail;

  const pool = deps.getPool ? await deps.getPool() : await getPool();
  const [upcomingBatchCourses, activeTermCourses] = await Promise.all([
    deps.fetchUpcomingExamBatchCourses
      ? deps.fetchUpcomingExamBatchCourses(pool)
      : fetchUpcomingExamBatchCourses(pool).catch(() => []),
    deps.fetchActiveTermCourses
      ? deps.fetchActiveTermCourses(pool)
      : fetchActiveTermCourses(pool).catch(() => [])
  ]);

  if (
    (!upcomingBatchCourses || upcomingBatchCourses.length === 0) &&
    (!activeTermCourses || activeTermCourses.length === 0)
  ) {
    return { scannedStudents: 0, opportunitiesFound: 0, pushesQueued: 0, emailsSent: 0, suppressedSubmitted: 0 };
  }

  const students = await UserModel.findAll({
    where: {
      role: 'student',
      tuafStudentId: { [Op.ne]: null }
    }
  });

  let opportunitiesFound = 0;
  let pushesQueued = 0;
  let emailsSent = 0;
  let suppressedSubmitted = 0;

  for (const stu of students || []) {
    const [studentHeId, deferredRows, grades, makeupReqs, deferReqs] = await Promise.all([
      deps.fetchStudentHeId
        ? deps.fetchStudentHeId(pool, stu.tuafStudentId)
        : stu.heId != null
        ? Promise.resolve(Number(stu.heId))
        : fetchStudentHeId(pool, stu.tuafStudentId),
      deps.fetchStudentDeferredExams
        ? deps.fetchStudentDeferredExams(pool, stu.tuafStudentId)
        : fetchStudentDeferredExams(pool, stu.tuafStudentId).catch(() => []),
      GradeModel.findAll({ where: { userId: stu.id } }).catch(() => []),
      ServiceRequestModel && typeof ServiceRequestModel.findAll === 'function'
        ? ServiceRequestModel.findAll({
            where: {
              studentUserId: stu.id,
              serviceCode: 'DANG_KY_THI_GHEP',
              status: { [Op.in]: ACTIVE_MAKEUP_STATUSES }
            }
          }).catch(() => [])
        : Promise.resolve([]),
      ServiceRequestModel && typeof ServiceRequestModel.findAll === 'function'
        ? ServiceRequestModel.findAll({
            where: {
              studentUserId: stu.id,
              serviceCode: 'DON_HOAN_THI',
              status: { [Op.in]: ACTIVE_MAKEUP_STATUSES }
            }
          }).catch(() => [])
        : Promise.resolve([])
    ]);

    const combinedDeferred = [...(deferredRows || [])];
    const existingCodes = new Set(combinedDeferred.map((r) => normalizeCourseCode(r.courseCode)).filter(Boolean));
    for (const reqRow of deferReqs || []) {
      const exams = Array.isArray(reqRow.formData?.selectedExams) ? reqRow.formData.selectedExams : [];
      for (const ex of exams) {
        const code = normalizeCourseCode(ex.courseCode);
        if (code && existingCodes.has(code)) continue;
        if (code) existingCodes.add(code);
        combinedDeferred.push({
          studentCode: stu.username,
          deferredDotThiId: ex.idDotThi != null && Number.isFinite(Number(ex.idDotThi)) ? Number(ex.idDotThi) : null,
          idMon: ex.idMon || null,
          courseCode: code,
          courseName: String(ex.courseName || '').trim(),
          deferredSemester: '',
          deferredSchoolYear: ex.examBatchName || ex.examDate || '',
          deferredReason: String(reqRow.formData?.reason || '').trim()
        });
      }
    }

    if (combinedDeferred.length === 0) continue;

    const passedCodes = new Set(
      (grades || [])
        .filter((g) => g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I')
        .map((g) => normalizeCourseCode(g.courseCode))
    );
    const submittedMakeupCodes = extractSubmittedMakeupCourseCodes(makeupReqs);

    const opps = matchDeferredExamsWithUpcomingBatches({
      deferredRows: combinedDeferred,
      upcomingBatchCourses,
      activeTermCourses,
      passedCourseCodes: passedCodes,
      submittedMakeupCodes,
      studentHeId,
      includeClosed: false,
      now
    }).filter((o) => o.isRegistrationOpen);

    if (opps.length === 0) continue;

    const pendingOpps = [];
    for (const opp of opps) {
      if (opp.alreadySubmitted) {
        suppressedSubmitted += 1;
        continue;
      }
      pendingOpps.push(opp);
    }

    if (pendingOpps.length === 0) continue;
    opportunitiesFound += pendingOpps.length;

    const devices = await DeviceTokenModel.findAll({
      where: { userId: stu.id, isActive: true }
    });
    const hasDevices = Array.isArray(devices) && devices.length > 0;
    const studentEmail =
      (stu.email && String(stu.email).includes('@') ? String(stu.email).trim() : '') ||
      (stu.username ? `${String(stu.username).trim().toLowerCase()}@tuaf.edu.vn` : '');

    const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000);

    for (const opp of pendingOpps) {
      const stage = opp.reminderStage || 'early_notice';
      const push = buildDeferredExamPush(opp);
      const scopeTag = opp.idDotThi
        ? `dot_${opp.idDotThi}`
        : `term_${opp.kyDangKy || `${opp.examSchoolYear}_${opp.examSemester}`}`;
      const studentCodeKey = String(stu.username || '').toUpperCase();

      // 1. Xếp hàng Push Notification (mỗi mốc nhắc tối đa 1 lần nhờ stage trong dedupeKey)
      if (hasDevices) {
        const dedupeKey = `deferred_exam:${studentCodeKey}:${scopeTag}:${opp.courseCode}:${stage}`;
        const [, created] = await OutboxModel.findOrCreate({
          where: { dedupeKey },
          defaults: {
            dedupeKey,
            userId: stu.id,
            kind: 'announcement',
            silent: false,
            title: push.title,
            body: push.body,
            data: JSON.stringify(push.data),
            targetTokens: JSON.stringify(devices.map((d) => d.token)),
            status: 'pending',
            attempts: 0,
            notBefore: now,
            expiresAt
          }
        });
        if (created) pushesQueued += 1;
      }

      // 2. Gửi Email trường (@tuaf.edu.vn) tại các mốc quan trọng trước hạn chót (trước hạn 14 ngày, 7 ngày, 3 ngày cuối)
      const shouldSendEmail =
        studentEmail &&
        (stage === 'open_window' || stage === 'deadline_soon' || stage === 'final_call');
      if (shouldSendEmail) {
        const emailDedupeKey = `deferred_exam_email:${studentCodeKey}:${scopeTag}:${opp.courseCode}:${stage}`;
        const [, emailMarkerCreated] = await OutboxModel.findOrCreate({
          where: { dedupeKey: emailDedupeKey },
          defaults: {
            dedupeKey: emailDedupeKey,
            userId: stu.id,
            kind: 'announcement',
            silent: true,
            title: push.title,
            body: `Email reminder -> ${studentEmail}`,
            data: JSON.stringify({ channel: 'email', ...push.data }),
            targetTokens: '[]',
            status: 'sent',
            attempts: 1,
            notBefore: now,
            expiresAt,
            sentAt: now
          }
        });
        if (emailMarkerCreated) {
          const emailPayload = buildDeferredExamEmail({ student: stu, opp });
          const sentOk = await sendEmailFn({
            to: studentEmail,
            subject: emailPayload.subject,
            html: emailPayload.html
          }).catch(() => false);
          if (sentOk) emailsSent += 1;
        }
      }
    }
  }

  return {
    scannedStudents: (students || []).length,
    opportunitiesFound,
    pushesQueued,
    emailsSent,
    suppressedSubmitted
  };
}

/**
 * Kiểm tra hợp lệ thời hạn nộp đơn phía Backend cho 2 thủ tục Khảo thí Một cửa:
 * - DANG_KY_THI_GHEP: Bắt buộc nộp trước ngày bắt đầu kỳ thi ít nhất 14 ngày (thống nhất mọi hệ).
 * - DON_HOAN_THI: Bắt buộc nộp chậm nhất đến hết ngày diễn ra môn thi (23:59:59 giờ VN).
 */
async function validateExamOneStopSubmission({
  serviceCode = '',
  selectedExams = [],
  formData = {},
  studentTuafId = null,
  pool = null,
  deps = {},
  now = new Date()
} = {}) {
  const code = String(serviceCode || '').trim().toUpperCase();
  if (code !== 'DANG_KY_THI_GHEP' && code !== 'DON_HOAN_THI') {
    return { valid: true, violations: [] };
  }

  const exams = Array.isArray(selectedExams) ? selectedExams : [];
  const violations = [];

  if (code === 'DANG_KY_THI_GHEP') {
    // 1. Tra cứu ngày bắt đầu chính thức từ TCT_DotThi cho các idDotThi dạng số
    const numericDotIds = Array.from(
      new Set(
        exams
          .map((e) => e?.idDotThi)
          .filter((v) => v != null && /^\d+$/.test(String(v).trim()))
          .map((v) => Number(v))
      )
    );
    const officialBatchMap = new Map();
    if (numericDotIds.length > 0) {
      if (typeof deps.fetchBatchMapByIds === 'function') {
        const fetched = await deps.fetchBatchMapByIds(numericDotIds);
        for (const [k, v] of Object.entries(fetched || {})) {
          officialBatchMap.set(Number(k), v);
        }
      } else if (pool) {
        try {
          const r = await pool.request().query(`
            SELECT
              ID_dot_thi AS idDotThi,
              Ten_dot AS tenDot,
              Mo_ta AS moTa,
              Tu_ngay AS tuNgay,
              Den_ngay AS denNgay
            FROM TCT_DotThi
            WHERE ID_dot_thi IN (${numericDotIds.join(',')})
          `);
          for (const row of r.recordset || []) {
            officialBatchMap.set(Number(row.idDotThi), {
              startDate: formatIsoDate(row.tuNgay),
              endDate: formatIsoDate(row.denNgay),
              examBatchName: buildExamBatchDisplayName(row)
            });
          }
        } catch (_err) {}
      }
    }

    // 2. Tra cứu ngày bắt đầu dự kiến cho các idDotThi dạng plan_<kyDangKy>_w<waveNum>
    const planIds = Array.from(
      new Set(
        exams
          .map((e) => String(e?.idDotThi || '').trim())
          .filter((s) => /^plan_\d+_w\d+$/i.test(s))
      )
    );
    const plannedBatchMap = new Map();
    if (planIds.length > 0) {
      if (typeof deps.fetchPlannedBatchMapByIds === 'function') {
        const fetched = await deps.fetchPlannedBatchMapByIds(planIds);
        for (const [k, v] of Object.entries(fetched || {})) {
          plannedBatchMap.set(String(k), v);
        }
      } else if (pool) {
        try {
          const activeCourses = await fetchActiveTermCourses(pool);
          const plannedList = buildPlannedUpcomingBatches(activeCourses, [], now);
          for (const pb of plannedList) {
            plannedBatchMap.set(String(pb.idDotThi), {
              startDate: pb.startDate,
              endDate: pb.endDate,
              examBatchName: pb.examBatchName
            });
          }
        } catch (_err) {}
      }
    }

    const targets = exams.length > 0 ? exams : [{
      courseName: formData?.courseName || '',
      courseCode: formData?.courseCode || '',
      examBatchName: formData?.examBatchName || '',
      examPeriodStartDate: formData?.examPeriodStartDate || formData?.examStartDate || '',
      examDate: formData?.examDate || ''
    }];

    for (const ex of targets) {
      const dotStr = ex?.idDotThi != null ? String(ex.idDotThi).trim() : '';
      let startDate = '';
      let endDate = '';
      let batchLabel = String(ex?.examBatchName || '').trim();

      if (/^\d+$/.test(dotStr) && officialBatchMap.has(Number(dotStr))) {
        const info = officialBatchMap.get(Number(dotStr));
        startDate = info.startDate || '';
        endDate = info.endDate || '';
        if (!batchLabel && info.examBatchName) batchLabel = info.examBatchName;
      } else if (plannedBatchMap.has(dotStr)) {
        const info = plannedBatchMap.get(dotStr);
        startDate = info.startDate || '';
        endDate = info.endDate || '';
        if (!batchLabel && info.examBatchName) batchLabel = info.examBatchName;
      } else {
        startDate = parseFlexibleIsoDate(
          ex?.examPeriodStartDate || ex?.examStartDate || ex?.startDate || ex?.examDate
        );
        endDate = parseFlexibleIsoDate(ex?.examEndDate || ex?.endDate);
      }

      if (!startDate) continue;
      const evalRes = evaluateMakeupDeadlineWindow(
        { examStartDate: startDate, examEndDate: endDate },
        now
      );
      if (!evalRes.isRegistrationOpen) {
        violations.push({
          courseCode: String(ex?.courseCode || '').trim(),
          courseName: String(ex?.courseName || '').trim(),
          examBatchName: batchLabel,
          examPeriodStartDate: evalRes.examPeriodStartDate,
          registrationDeadlineDate: evalRes.registrationDeadlineDate,
          reason: evalRes.closedReason
        });
      }
    }

    if (violations.length > 0) {
      const first = violations[0];
      const courseTag = first.courseName
        ? `${first.courseName}${first.courseCode ? ` (${first.courseCode})` : ''}`
        : 'học phần đã chọn';
      return {
        valid: false,
        code: 'MAKEUP_DEADLINE_PASSED',
        message:
          `Không thể nộp đơn đăng ký thi ghép cho ${courseTag}: ${first.reason} Vui lòng chọn đợt thi kế tiếp còn hạn nộp đơn.` +
          (violations.length > 1 ? ` (Tổng cộng ${violations.length} môn đã quá hạn nộp đơn.)` : ''),
        violations
      };
    }

    return { valid: true, violations: [] };
  }

  // DON_HOAN_THI: Thời hạn tính đến hết ngày diễn ra thi
  const numericThiIds = Array.from(
    new Set(
      exams
        .map((e) => e?.idThi)
        .filter((v) => v != null && /^\d+$/.test(String(v).trim()))
        .map((v) => Number(v))
    )
  );
  const thiDateMap = new Map();
  if (numericThiIds.length > 0) {
    if (typeof deps.fetchExamDateMapByThiIds === 'function') {
      const fetched = await deps.fetchExamDateMapByThiIds(numericThiIds, studentTuafId);
      for (const [k, v] of Object.entries(fetched || {})) {
        thiDateMap.set(Number(k), parseFlexibleIsoDate(v));
      }
    } else if (pool) {
      try {
        const req = pool.request();
        let querySql = `
          SELECT
            t.ID_thi AS idThi,
            t.Ngay_thi AS ngayThi
          FROM MARK_TochucThi_TC t
          WHERE t.ID_thi IN (${numericThiIds.join(',')})
        `;
        if (studentTuafId) {
          req.input('idSv', sql.NVarChar(100), String(studentTuafId));
          querySql = `
            SELECT
              t.ID_thi AS idThi,
              COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, t.Ngay_thi) AS ngayThi
            FROM MARK_TochucThi_TC t
            LEFT JOIN MARK_TochucThiChiTiet_TC ct ON ct.ID_thi = t.ID_thi AND ct.ID_sv = @idSv
            LEFT JOIN MARK_ToChucThiPhong_TC mtp ON ct.ID_phong_thi = mtp.ID_phong_thi
            LEFT JOIN TCT_DotThi_Phong dtp ON COALESCE(mtp.ID_dot_thi_phong, ct.ID_phong_thi) = dtp.ID_dot_thi_phong
            WHERE t.ID_thi IN (${numericThiIds.join(',')})
          `;
        }
        const r = await req.query(querySql);
        for (const row of r.recordset || []) {
          const iso = formatIsoDate(row.ngayThi);
          if (iso) thiDateMap.set(Number(row.idThi), iso);
        }
      } catch (_err) {}
    }
  }

  const deferTargets = exams.length > 0 ? exams : [{
    courseName: formData?.courseName || '',
    courseCode: formData?.courseCode || '',
    examDate: formData?.examDate || ''
  }];

  for (const ex of deferTargets) {
    const thiStr = ex?.idThi != null ? String(ex.idThi).trim() : '';
    const resolvedDate =
      (/^\d+$/.test(thiStr) && thiDateMap.get(Number(thiStr))) ||
      parseFlexibleIsoDate(ex?.examDate);
    if (!resolvedDate) continue;

    const evalRes = evaluateDeferDeadlineWindow({ examDate: resolvedDate }, now);
    if (!evalRes.isDeferOpen) {
      violations.push({
        courseCode: String(ex?.courseCode || '').trim(),
        courseName: String(ex?.courseName || '').trim(),
        examDate: evalRes.examDateIso,
        reason: evalRes.deferClosedReason
      });
    }
  }

  if (violations.length > 0) {
    const first = violations[0];
    const courseTag = first.courseName
      ? `${first.courseName}${first.courseCode ? ` (${first.courseCode})` : ''}`
      : 'môn học đã chọn';
    return {
      valid: false,
      code: 'DEFER_DEADLINE_PASSED',
      message:
        `Không thể nộp đơn xin hoãn thi cho ${courseTag}: ${first.reason}` +
        (violations.length > 1 ? ` (Tổng cộng ${violations.length} môn đã quá hạn xin hoãn thi.)` : ''),
      violations
    };
  }

  return { valid: true, violations: [] };
}

module.exports = {
  MAKEUP_DEADLINE_LEAD_DAYS,
  MAKEUP_OPEN_REMINDER_DAYS,
  MAKEUP_SOON_REMINDER_DAYS,
  MAKEUP_FINAL_CALL_DAYS,
  EARLY_WINDOW_DAYS,
  RECOMMENDED_LEAD_DAYS,
  FINAL_CALL_DAYS,
  parseFlexibleIsoDate,
  matchesStudentHe,
  hasDateRangeOverlap,
  groupPlannedExamWaves,
  getPlannedWavesForTerm,
  expandActiveTermCoursesByExamWaves,
  buildPlannedUpcomingBatches,
  buildExamBatchDisplayName,
  evaluateMakeupDeadlineWindow,
  evaluateDeferDeadlineWindow,
  validateExamOneStopSubmission,
  extractSubmittedMakeupCourseCodes,
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  buildDeferredExamEmail,
  fetchUpcomingExamBatchCourses,
  fetchPlannedExamWindows,
  fetchActiveTermCourses,
  fetchUpcomingExamBatches,
  fetchStudentUpcomingExams,
  fetchStudentDeferredExams,
  fetchStudentHeId,
  getStudentDeferredExamOpportunities,
  getStudentExamOneStopContext,
  scanAndNotifyDeferredExams
};
