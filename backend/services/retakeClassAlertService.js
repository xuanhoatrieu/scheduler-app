/**
 * Dịch vụ gợi ý Học lại (điểm F, môn Chuẩn đầu ra D/D+ chưa đạt >= C) và Học cải thiện (điểm D, D+, C):
 * - Nguồn điểm: đọc từ bảng Grades trong PostgreSQL (nhẹ, không gây tải cho SQL Server trường).
 * - Nguồn lớp mở: đọc chỉ-đọc SQL Server TUAF (PLAN_HocKyDangKy_TC + PLAN_MonTinChi_TC + PLAN_LopTinChi_TC)
 *   có cache in-memory 5 phút để tối ưu hiệu năng khi nhiều SV mở App đồng thời.
 * - Lọc cứng theo hệ đào tạo (id_he), bắt đủ 3 loại đợt (Học chính=1, Học lại=4, Nguyện vọng=5),
 *   và tự động ẩn môn SV đã đăng ký học trong STU_DanhSachLopTinChi.
 * - Chính sách Push Notification:
 *   + Nhóm 1 (Bắt buộc: điểm F + môn Chuẩn đầu ra Ngoại ngữ/Tin học mới đạt D/D+ < C): Đẩy Push chủ động.
 *   + Nhóm 2 (Cải thiện: D, D+, C môn thường): Hiển thị gợi ý trên App; CHỈ đẩy Push kèm môn D/D+ khi SV có CPA < 2.0.
 */
const { Op } = require('sequelize');
const User = require('../models/User');
const Grade = require('../models/Grade');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const { getPool, sql } = require('./namvietConnector');
const { matchesStudentHe, fetchStudentHeId } = require('./deferredExamService');

const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000; // Cache danh mục lớp sắp mở 5 phút để tránh quá tải SQL Server
const LOW_CPA_PUSH_THRESHOLD = 2.0;

const LETTER_RANK = {
  F: 0,
  D: 1,
  'D+': 2,
  C: 3,
  'C+': 4,
  B: 5,
  'B+': 6,
  A: 7,
  'A+': 8,
  P: 5,
  DAT: 5,
  'ĐẠT': 5
};

const GRADUATION_STANDARD_CODES = new Set([
  'ENG121',
  'ENG122',
  'ENG123',
  'NN702011',
  'NN702012',
  'NN702013',
  'NN703011',
  'NN703012',
  'NN703013',
  'TH702001',
  'TIN101',
  'CB702010'
]);

const PHAN_LOAI_LABELS = {
  1: 'Học ghép lớp chính',
  4: 'Đợt học lại - cải thiện',
  5: 'Đợt ĐK nguyện vọng học lại'
};

let _catalogCache = {
  fetchedAt: 0,
  openCourses: [],
  wishTerms: []
};

function clearRetakeCatalogCache() {
  _catalogCache = { fetchedAt: 0, openCourses: [], wishTerms: [] };
}

function normCode(c) {
  return String(c || '').trim().toUpperCase();
}

function formatIsoDate(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
}

function formatWeekRange(startWeek, endWeek) {
  const s = Number(startWeek);
  const e = Number(endWeek);
  if (!Number.isFinite(s) || s <= 0) return '';
  if (!Number.isFinite(e) || e <= s) return `Tuần ${s}`;
  return `Tuần ${s}–${e}`;
}

/**
 * Nhận diện các học phần thuộc chuẩn đầu ra Ngoại ngữ (Tiếng Anh 1-3) và Tin học (THĐC / CNS&AI)
 * theo quy định TUAF yêu cầu đạt từ điểm C trở lên.
 */
function isGraduationStandardCourse(courseCode, courseName) {
  const code = normCode(courseCode);
  if (code && GRADUATION_STANDARD_CODES.has(code)) return true;
  const name = String(courseName || '').trim().toLowerCase();
  if (!name) return false;
  if (/tiếng anh\s*[123]\b/.test(name)) return true;
  if (name.includes('tin học đại cương')) return true;
  if (name.includes('công nghệ số') && name.includes('trí tuệ nhân tạo')) return true;
  return false;
}

function getGradeRank(g) {
  const letter = String(g?.letterGrade || '').trim().toUpperCase();
  if (letter && Object.prototype.hasOwnProperty.call(LETTER_RANK, letter)) {
    return LETTER_RANK[letter];
  }
  if (g?.totalGrade4 != null && Number.isFinite(Number(g.totalGrade4))) {
    const g4 = Number(g.totalGrade4);
    if (g4 >= 3.7) return 7;
    if (g4 >= 3.5) return 6;
    if (g4 >= 3.0) return 5;
    if (g4 >= 2.5) return 4;
    if (g4 >= 2.0) return 3;
    if (g4 >= 1.5) return 2;
    if (g4 >= 1.0) return 1;
    return 0;
  }
  return -1;
}

/**
 * Hàm thuần: phân tích bảng điểm (PostgreSQL Grades) của 1 sinh viên theo quy chế TUAF:
 * - Giữ kết quả CAO NHẤT cho từng mã học phần (nếu đã học lại/cải thiện lên C+ trở lên thì tự loại).
 * - F -> retake_f (Nhóm 1: Bắt buộc học lại)
 * - D / D+ của môn Chuẩn đầu ra (TA1-3, Tin học) -> retake_standard (Nhóm 1: Cần đạt >= C)
 * - D / D+ môn thường -> improve_d (Nhóm 2: Gợi ý học cải thiện)
 * - C môn thường -> improve_c (Nhóm 2: Gợi ý học cải thiện)
 * Đồng thời ước tính CPA để quyết định chính sách Push cho môn D/D+.
 */
function classifyStudentGradesForRetake(allGrades = []) {
  const bestByCode = new Map();

  for (const g of allGrades || []) {
    const code = normCode(g.courseCode);
    if (!code) continue;
    const letter = String(g.letterGrade || '').trim().toUpperCase();
    if (!letter || letter === 'I') continue;

    const rank = getGradeRank(g);
    const g4 = g.totalGrade4 != null && Number.isFinite(Number(g.totalGrade4)) ? Number(g.totalGrade4) : null;
    const prev = bestByCode.get(code);

    if (
      !prev ||
      rank > prev.rank ||
      (rank === prev.rank && g4 != null && (prev.grade4 == null || g4 > prev.grade4))
    ) {
      bestByCode.set(code, {
        courseCode: code,
        courseName: String(g.courseName || '').trim(),
        credits: Math.max(0, Number(g.credits) || 0),
        letterGrade: letter,
        grade4: g4,
        rank
      });
    }
  }

  let weightedSum = 0;
  let weightedCredits = 0;
  const candidateMap = new Map();

  for (const [code, info] of bestByCode.entries()) {
    if (info.credits > 0 && info.grade4 != null) {
      weightedSum += info.grade4 * info.credits;
      weightedCredits += info.credits;
    }

    if (info.letterGrade === 'F') {
      candidateMap.set(code, {
        ...info,
        suggestionType: 'retake_f',
        category: 'required',
        priority: 1,
        reasonLabel: 'Bắt buộc học lại'
      });
    } else if (info.letterGrade === 'D' || info.letterGrade === 'D+') {
      const isStd = isGraduationStandardCourse(code, info.courseName);
      if (isStd) {
        candidateMap.set(code, {
          ...info,
          suggestionType: 'retake_standard',
          category: 'required',
          priority: 2,
          reasonLabel: 'Chuẩn đầu ra yêu cầu ≥ C'
        });
      } else {
        candidateMap.set(code, {
          ...info,
          suggestionType: 'improve_d',
          category: 'improve',
          priority: 3,
          reasonLabel: 'Có thể học cải thiện'
        });
      }
    } else if (info.letterGrade === 'C') {
      candidateMap.set(code, {
        ...info,
        suggestionType: 'improve_c',
        category: 'improve',
        priority: 4,
        reasonLabel: 'Có thể học cải thiện'
      });
    }
  }

  const cpa = weightedCredits > 0 ? Math.round((weightedSum / weightedCredits) * 100) / 100 : null;

  return {
    cpa,
    candidateMap
  };
}

/**
 * Hàm thuần: đối chiếu các môn cần học lại (F, CĐR < C) và có thể cải thiện (D, D+, C)
 * với danh sách lớp sắp mở (ID_phan_loai = 1, 4) và đợt ĐK nguyện vọng (ID_phan_loai = 5).
 * - Lọc cứng theo studentHeId (của hệ nào load ra của hệ đó).
 * - Tự động loại bỏ môn SV đã đăng ký học trong kỳ hiện tại / sắp tới (enrolledCourseCodes).
 */
function matchCoursesForRetakeOrImprovement({
  allGrades = [],
  upcomingOpenCourses = [],
  upcomingWishTerms = [],
  enrolledCourseCodes = new Set(),
  studentHeId = null
} = {}) {
  const { cpa, candidateMap } = classifyStudentGradesForRetake(allGrades);
  const resolvedHeId = studentHeId != null && Number(studentHeId) > 0 ? Number(studentHeId) : null;
  const enrolledSet = new Set(
    Array.from(enrolledCourseCodes || []).map((c) => normCode(c)).filter(Boolean)
  );

  // Loại các môn SV đã đăng ký học trong kỳ hiện tại/sắp tới
  const activeCandidates = new Map();
  for (const [code, info] of candidateMap.entries()) {
    if (!enrolledSet.has(code)) {
      activeCandidates.set(code, info);
    }
  }

  if (activeCandidates.size === 0) {
    return {
      matches: [],
      summary: {
        requiredCount: 0,
        failedCount: 0,
        standardCount: 0,
        improveDCount: 0,
        improveCCount: 0,
        improveCount: 0,
        cpa
      }
    };
  }

  // 1. Gom lớp sắp mở theo (kyDangKy, courseCode) — lọc cứng đúng hệ đào tạo
  const groupedByTermCourse = new Map();

  for (const row of upcomingOpenCourses || []) {
    if (!matchesStudentHe(row.heId, resolvedHeId)) continue;
    const code = normCode(row.courseCode);
    if (!code || !activeCandidates.has(code)) continue;

    const kyDangKy = row.kyDangKy || 0;
    const key = `${kyDangKy}|${code}`;
    const candidate = activeCandidates.get(code);
    const phanLoaiId = Number(row.phanLoaiId || row.ID_phan_loai || 1);
    const rowStart = formatIsoDate(row.classStartDate || row.tuNgay || row.startDate);
    const rowEnd = formatIsoDate(row.classEndDate || row.denNgay || row.endDate);
    const classAvail =
      row.availableSeats != null && Number.isFinite(Number(row.availableSeats))
        ? Math.max(0, Number(row.availableSeats))
        : null;
    const classMax =
      row.maxStudents != null && Number.isFinite(Number(row.maxStudents))
        ? Math.max(0, Number(row.maxStudents))
        : null;

    let entry = groupedByTermCourse.get(key);
    if (!entry) {
      entry = {
        courseCode: code,
        courseName: candidate.courseName || String(row.courseName || '').trim(),
        credits: candidate.credits || Number(row.credits) || 0,
        currentGrade: candidate.letterGrade,
        suggestionType: candidate.suggestionType,
        category: candidate.category,
        priority: candidate.priority,
        reasonLabel: candidate.reasonLabel,
        kyDangKy: row.kyDangKy || null,
        semester: row.hocKy || null,
        schoolYear: String(row.namHoc || '').trim(),
        heId: row.heId != null ? Number(row.heId) : null,
        phanLoaiId,
        termTypeLabel: PHAN_LOAI_LABELS[phanLoaiId] || 'Đợt đăng ký học phần',
        termDescription: String(row.termDescription || row.moTa || '').trim(),
        isOpenForRegistration: Boolean(row.isOpenForRegistration ?? row.chonDangKy),
        isWishRound: false,
        openClassCount: 0,
        availableSeats: 0,
        hasSeatData: false,
        startDate: rowStart,
        endDate: rowEnd,
        startWeek: Number(row.startWeek || row.tuTuan) || null,
        endWeek: Number(row.endWeek || row.denTuan) || null,
        weekRange: formatWeekRange(row.startWeek || row.tuTuan, row.endWeek || row.denTuan),
        classes: []
      };
      groupedByTermCourse.set(key, entry);
    }

    // Hỗ trợ cả dữ liệu đã gom (openClassCount) lẫn dữ liệu chi tiết từng lớp (idLopTc)
    if (row.idLopTc || row.className) {
      entry.openClassCount += 1;
      if (classAvail != null) {
        entry.availableSeats += classAvail;
        entry.hasSeatData = true;
      }
      if (entry.classes.length < 6) {
        entry.classes.push({
          idLopTc: row.idLopTc || null,
          className: String(row.className || '').trim(),
          startDate: rowStart,
          endDate: rowEnd,
          weekRange: formatWeekRange(row.startWeek || row.tuTuan, row.endWeek || row.denTuan),
          maxStudents: classMax,
          availableSeats: classAvail
        });
      }
    } else {
      entry.openClassCount += Math.max(1, Number(row.openClassCount) || 1);
      if (classAvail != null) {
        entry.availableSeats += classAvail;
        entry.hasSeatData = true;
      }
    }

    if (rowStart && (!entry.startDate || rowStart < entry.startDate)) {
      entry.startDate = rowStart;
    }
    if (rowEnd && (!entry.endDate || rowEnd > entry.endDate)) {
      entry.endDate = rowEnd;
    }
    const sw = Number(row.startWeek || row.tuTuan);
    const ew = Number(row.endWeek || row.denTuan);
    if (Number.isFinite(sw) && sw > 0 && (!entry.startWeek || sw < entry.startWeek)) {
      entry.startWeek = sw;
    }
    if (Number.isFinite(ew) && ew > 0 && (!entry.endWeek || ew > entry.endWeek)) {
      entry.endWeek = ew;
    }
    entry.weekRange = formatWeekRange(entry.startWeek, entry.endWeek);
  }

  const matches = Array.from(groupedByTermCourse.values()).map((m) => ({
    ...m,
    availableSeats: m.hasSeatData ? m.availableSeats : null
  }));

  // 2. Bổ sung Đợt đăng ký nguyện vọng học lại / cải thiện (ID_phan_loai = 5, chưa cần xếp lớp)
  for (const wish of upcomingWishTerms || []) {
    if (!matchesStudentHe(wish.heId, resolvedHeId)) continue;
    for (const [code, candidate] of activeCandidates.entries()) {
      // Nguyện vọng ưu tiên nhắc cho môn F, CĐR < C và D/D+ (không cần đẩy toàn bộ môn C vào đợt nguyện vọng)
      if (candidate.suggestionType === 'improve_c') continue;
      const existsInWish = matches.some(
        (m) => m.kyDangKy === wish.kyDangKy && m.courseCode === code
      );
      if (existsInWish) continue;

      matches.push({
        courseCode: code,
        courseName: candidate.courseName,
        credits: candidate.credits,
        currentGrade: candidate.letterGrade,
        suggestionType: candidate.suggestionType,
        category: candidate.category,
        priority: candidate.priority,
        reasonLabel: candidate.reasonLabel,
        kyDangKy: wish.kyDangKy || null,
        semester: wish.hocKy || null,
        schoolYear: String(wish.namHoc || '').trim(),
        heId: wish.heId != null ? Number(wish.heId) : null,
        phanLoaiId: 5,
        termTypeLabel: PHAN_LOAI_LABELS[5],
        termDescription: String(wish.termDescription || wish.moTa || '').trim(),
        isOpenForRegistration: Boolean(wish.isOpenForRegistration ?? wish.chonDangKy),
        isWishRound: true,
        openClassCount: 0,
        availableSeats: null,
        hasSeatData: false,
        startDate: formatIsoDate(wish.tuNgay || wish.startDate),
        endDate: formatIsoDate(wish.denNgay || wish.endDate),
        startWeek: null,
        endWeek: null,
        weekRange: '',
        classes: []
      });
    }
  }

  matches.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.startDate !== b.startDate) return String(a.startDate || '').localeCompare(String(b.startDate || ''));
    return String(a.courseName || '').localeCompare(String(b.courseName || ''));
  });

  // Thống kê theo mã môn duy nhất
  const uniqueByCode = new Map();
  for (const m of matches) {
    if (!uniqueByCode.has(m.courseCode) || m.priority < uniqueByCode.get(m.courseCode).priority) {
      uniqueByCode.set(m.courseCode, m);
    }
  }
  const uniqueList = Array.from(uniqueByCode.values());
  const failedCount = uniqueList.filter((m) => m.suggestionType === 'retake_f').length;
  const standardCount = uniqueList.filter((m) => m.suggestionType === 'retake_standard').length;
  const improveDCount = uniqueList.filter((m) => m.suggestionType === 'improve_d').length;
  const improveCCount = uniqueList.filter((m) => m.suggestionType === 'improve_c').length;

  return {
    matches,
    summary: {
      requiredCount: failedCount + standardCount,
      failedCount,
      standardCount,
      improveDCount,
      improveCCount,
      improveCount: improveDCount + improveCCount,
      cpa
    }
  };
}

/**
 * Tương thích ngược: giữ nguyên hàm matchFailedCoursesWithUpcomingClasses (chỉ trả về nhóm điểm F)
 */
function matchFailedCoursesWithUpcomingClasses({
  allGrades = [],
  upcomingOpenCourses = [],
  enrolledCourseCodes = new Set(),
  studentHeId = null
} = {}) {
  const { matches } = matchCoursesForRetakeOrImprovement({
    allGrades,
    upcomingOpenCourses,
    enrolledCourseCodes,
    studentHeId
  });
  return matches.filter((m) => m.suggestionType === 'retake_f');
}

/**
 * Chính sách lọc thông báo Push (chống spam):
 * - Luôn đẩy Push cho Nhóm 1 (F + môn CĐR điểm D/D+ chưa đạt >= C).
 * - Nhóm 2 (D/D+ môn thường): CHỈ đẩy Push kèm nếu sinh viên có CPA < 2.0.
 * - Điểm C môn thường: chỉ hiển thị gợi ý trên App, KHÔNG đẩy Push.
 */
function selectMatchesForRetakePush(matches = [], cpa = null) {
  const isLowCpa = cpa != null && Number.isFinite(Number(cpa)) && Number(cpa) < LOW_CPA_PUSH_THRESHOLD;
  return (matches || []).filter((m) => {
    if (m.category === 'required') return true;
    if (m.suggestionType === 'improve_d' && isLowCpa) return true;
    return false;
  });
}

/**
 * Dựng nội dung Push Notification nhắc SV đăng ký học lại (F / CĐR < C, và D/D+ khi CPA < 2.0)
 */
function buildRetakeCoursePush(matches = [], { totalImproveCount = 0 } = {}) {
  if (!matches || matches.length === 0) return null;
  const first = matches[0];
  const termLabel = first.schoolYear
    ? `HK${first.semester || ''} ${first.schoolYear}`.trim()
    : 'kỳ sắp tới';

  const requiredMatches = matches.filter((m) => m.category === 'required');
  const isWishOnly = matches.every((m) => m.isWishRound);

  const headNames = matches
    .slice(0, 3)
    .map((m) =>
      m.isWishRound
        ? `${m.courseName} (${m.currentGrade})`
        : `${m.courseName} (${m.openClassCount} lớp)`
    )
    .join(', ');
  const more = matches.length > 3 ? ` và ${matches.length - 3} môn khác` : '';

  if (isWishOnly) {
    return {
      title: `📝 Mở ĐK nguyện vọng học lại (${termLabel})`,
      body: `Có ${matches.length} môn cần học lại: ${headNames}${more}. Vào Cổng Đào tạo đăng ký sớm.`,
      data: {
        type: 'retake_f_course_alert',
        termLabel,
        isWishRound: true,
        courseCodes: matches.map((m) => m.courseCode)
      }
    };
  }

  const improveHint =
    totalImproveCount > 0 ? ` (+${totalImproveCount} môn có thể cải thiện)` : '';

  if (requiredMatches.length > 0) {
    return {
      title: `📚 Môn học lại sắp mở lớp (${termLabel})`,
      body: `${requiredMatches.length} môn cần học lại: ${headNames}${more}${improveHint}. Xem tại tab Điểm và ĐKHP trên Cổng Đào tạo.`,
      data: {
        type: 'retake_f_course_alert',
        termLabel,
        courseCodes: matches.map((m) => m.courseCode)
      }
    };
  }

  return {
    title: `📈 Gợi ý học cải thiện (${termLabel})`,
    body: `Sắp mở lớp cho ${matches.length} môn điểm D/D+: ${headNames}${more}. Xem tại tab Điểm để cân nhắc cải thiện CPA.`,
    data: {
      type: 'retake_f_course_alert',
      termLabel,
      courseCodes: matches.map((m) => m.courseCode)
    }
  };
}

/**
 * Truy vấn danh sách lớp sắp mở trong kỳ sắp tới / đợt học lại (ID_phan_loai IN (1, 4)) — chỉ đọc SQL Server TUAF
 */
async function fetchUpcomingOpenCourses(pool) {
  const res = await pool.request().query(`
    SELECT
      hk.Ky_dang_ky AS kyDangKy,
      hk.Hoc_ky AS hocKy,
      hk.Nam_hoc AS namHoc,
      hk.id_he AS heId,
      ISNULL(hk.ID_phan_loai, 1) AS phanLoaiId,
      hk.Mo_ta_chi_tiet AS termDescription,
      ISNULL(hk.Chon_dang_ky, 0) AS isOpenForRegistration,
      hk.Tu_ngay AS tuNgay,
      hk.Den_ngay AS denNgay,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      ISNULL(mtc.So_tin_chi, 0) AS credits,
      ltc.ID_lop_tc AS idLopTc,
      ltc.Ten_lop_hp AS className,
      ltc.Tu_tuan AS startWeek,
      ltc.Den_tuan AS endWeek,
      ltc.Tu_ngay AS classStartDate,
      ltc.Den_ngay AS classEndDate,
      ltc.So_sv_max AS maxStudents,
      ltc.Cho_trong AS availableSeats
    FROM PLAN_HocKyDangKy_TC hk
    JOIN PLAN_MonTinChi_TC mtc ON mtc.Ky_dang_ky = hk.Ky_dang_ky
    JOIN PLAN_LopTinChi_TC ltc ON ltc.ID_mon_tc = mtc.ID_mon_tc
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    WHERE ISNULL(hk.lock, 0) = 0
      AND ISNULL(hk.ID_phan_loai, 1) IN (1, 4)
      AND ISNULL(ltc.Huy_lop, 0) = 0
      AND ISNULL(ltc.Lock_lop_tc, 0) = 0
      AND (ltc.isHien_thi_tren_cong_sv IS NULL OR ltc.isHien_thi_tren_cong_sv = 1)
      AND (ltc.Cho_trong IS NULL OR ltc.Cho_trong > 0)
      AND (
        ltc.Tu_ngay > CAST(GETDATE() AS DATE)
        OR (ltc.Tu_ngay IS NULL AND hk.Tu_ngay >= CAST(GETDATE() AS DATE))
      )
    ORDER BY COALESCE(ltc.Tu_ngay, hk.Tu_ngay) ASC, mh.Ten_mon ASC, ltc.Ten_lop_hp ASC
  `);
  return res.recordset || [];
}

/**
 * Truy vấn các đợt ĐK nguyện vọng học lại / cải thiện (ID_phan_loai = 5) đang mở — chỉ đọc SQL Server TUAF
 */
async function fetchUpcomingWishTerms(pool) {
  const res = await pool.request().query(`
    SELECT
      hk.Ky_dang_ky AS kyDangKy,
      hk.Hoc_ky AS hocKy,
      hk.Nam_hoc AS namHoc,
      hk.id_he AS heId,
      hk.ID_phan_loai AS phanLoaiId,
      hk.Mo_ta_chi_tiet AS termDescription,
      ISNULL(hk.Chon_dang_ky, 0) AS isOpenForRegistration,
      hk.Tu_ngay AS tuNgay,
      hk.Den_ngay AS denNgay
    FROM PLAN_HocKyDangKy_TC hk
    WHERE ISNULL(hk.lock, 0) = 0
      AND hk.ID_phan_loai = 5
      AND hk.Den_ngay >= CAST(GETDATE() AS DATE)
    ORDER BY hk.Tu_ngay ASC
  `);
  return res.recordset || [];
}

/**
 * Đọc danh mục lớp sắp mở & đợt nguyện vọng có cache 5 phút (tránh query lặp khi nhiều SV vào App)
 */
async function getCachedRetakeCatalog(pool, { forceRefresh = false } = {}) {
  const nowMs = Date.now();
  if (!forceRefresh && _catalogCache.fetchedAt > 0 && nowMs - _catalogCache.fetchedAt < CATALOG_CACHE_TTL_MS) {
    return {
      openCourses: _catalogCache.openCourses,
      wishTerms: _catalogCache.wishTerms
    };
  }
  const [openCourses, wishTerms] = await Promise.all([
    fetchUpcomingOpenCourses(pool).catch(() => []),
    fetchUpcomingWishTerms(pool).catch(() => [])
  ]);
  _catalogCache = {
    fetchedAt: nowMs,
    openCourses,
    wishTerms
  };
  return { openCourses, wishTerms };
}

/**
 * Tra cứu các mã môn SV ĐÃ ĐĂNG KÝ học trong kỳ hiện tại / kỳ sắp tới để tự động ẩn khỏi danh sách gợi ý
 */
async function fetchStudentEnrolledCourseCodes(pool, idSv) {
  if (!idSv) return new Set();
  try {
    const res = await pool
      .request()
      .input('idSv', sql.NVarChar(100), String(idSv))
      .query(`
        SELECT DISTINCT mh.Ky_hieu AS courseCode
        FROM STU_DanhSachLopTinChi d
        JOIN PLAN_LopTinChi_TC ltc ON d.ID_lop_tc = ltc.ID_lop_tc
        JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
        JOIN PLAN_HocKyDangKy_TC hk ON mtc.Ky_dang_ky = hk.Ky_dang_ky
        JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
        WHERE d.ID_sv = @idSv
          AND ISNULL(d.Huy_dang_ky, 0) = 0
          AND ISNULL(ltc.Huy_lop, 0) = 0
          AND hk.Den_ngay >= CAST(GETDATE() AS DATE)
      `);
    return new Set((res.recordset || []).map((r) => normCode(r.courseCode)).filter(Boolean));
  } catch (_err) {
    return new Set();
  }
}

/**
 * Lấy danh sách gợi ý học lại (F, CĐR < C) và học cải thiện (D, D+, C) cho 1 sinh viên đang đăng nhập
 */
async function getStudentRetakeClassOpportunities(user, { withSummary = false } = {}) {
  const emptySummary = {
    requiredCount: 0,
    failedCount: 0,
    standardCount: 0,
    improveDCount: 0,
    improveCCount: 0,
    improveCount: 0,
    cpa: null
  };
  if (!user) return withSummary ? { data: [], summary: emptySummary } : [];

  try {
    const pool = await getPool();
    const [grades, catalog, studentHeId, enrolledCourseCodes] = await Promise.all([
      Grade.findAll({ where: { userId: user.id } }),
      getCachedRetakeCatalog(pool),
      user.tuafStudentId ? fetchStudentHeId(pool, user.tuafStudentId) : Promise.resolve(null),
      user.tuafStudentId
        ? fetchStudentEnrolledCourseCodes(pool, user.tuafStudentId)
        : Promise.resolve(new Set())
    ]);

    const { matches, summary } = matchCoursesForRetakeOrImprovement({
      allGrades: grades,
      upcomingOpenCourses: catalog.openCourses,
      upcomingWishTerms: catalog.wishTerms,
      enrolledCourseCodes,
      studentHeId
    });

    return withSummary ? { data: matches, summary } : matches;
  } catch (err) {
    console.warn('⚠️ [RetakeClassAlert] Lỗi kiểm tra lớp mở môn F/D/C:', err.message);
    return withSummary ? { data: [], summary: emptySummary } : [];
  }
}

/**
 * Quét định kỳ toàn bộ SV trên App -> đối chiếu bảng Grades (PostgreSQL) với lớp sắp mở kỳ tới
 * - Lọc cứng theo hệ (id_he) và loại trừ môn SV đã đăng ký.
 * - Chỉ đẩy Push cho Nhóm 1 (F + CĐR < C), và D/D+ khi CPA < 2.0 (chống spam).
 */
async function scanAndNotifyRetakeClasses({ deps = {} } = {}) {
  const UserModel = deps.User || User;
  const GradeModel = deps.Grade || Grade;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

  const pool = deps.getPool ? await deps.getPool() : await getPool();
  const [upcomingOpenCourses, upcomingWishTerms] = await Promise.all([
    deps.fetchUpcomingOpenCourses
      ? deps.fetchUpcomingOpenCourses(pool)
      : fetchUpcomingOpenCourses(pool).catch(() => []),
    deps.fetchUpcomingWishTerms
      ? deps.fetchUpcomingWishTerms(pool)
      : fetchUpcomingWishTerms(pool).catch(() => [])
  ]);

  if (
    (!upcomingOpenCourses || upcomingOpenCourses.length === 0) &&
    (!upcomingWishTerms || upcomingWishTerms.length === 0)
  ) {
    return { scannedStudents: 0, matchedStudents: 0, pushesQueued: 0 };
  }

  const students = await UserModel.findAll({ where: { role: 'student' } });
  let matchedStudents = 0;
  let pushesQueued = 0;

  for (const stu of students || []) {
    const [grades, studentHeId, enrolledCourseCodes] = await Promise.all([
      GradeModel.findAll({ where: { userId: stu.id } }),
      deps.fetchStudentHeId
        ? deps.fetchStudentHeId(pool, stu.tuafStudentId)
        : stu.heId != null
        ? Promise.resolve(Number(stu.heId))
        : stu.tuafStudentId
        ? fetchStudentHeId(pool, stu.tuafStudentId)
        : Promise.resolve(null),
      deps.fetchStudentEnrolledCourseCodes
        ? deps.fetchStudentEnrolledCourseCodes(pool, stu.tuafStudentId)
        : stu.tuafStudentId
        ? fetchStudentEnrolledCourseCodes(pool, stu.tuafStudentId)
        : Promise.resolve(new Set())
    ]);

    const { matches, summary } = matchCoursesForRetakeOrImprovement({
      allGrades: grades,
      upcomingOpenCourses,
      upcomingWishTerms,
      enrolledCourseCodes,
      studentHeId
    });

    const pushMatches = selectMatchesForRetakePush(matches, summary.cpa);
    if (pushMatches.length === 0) continue;
    matchedStudents += 1;

    const devices = await DeviceTokenModel.findAll({
      where: { userId: stu.id, isActive: true }
    });
    if (!devices || devices.length === 0) continue;

    const push = buildRetakeCoursePush(pushMatches, {
      totalImproveCount: summary.improveCount
    });
    if (!push) continue;

    const termKey = `${pushMatches[0].schoolYear || 'term'}_${pushMatches[0].semester || '1'}_${pushMatches[0].phanLoaiId || 1}`;
    const codesKey = pushMatches.map((m) => m.courseCode).sort().join(',');
    const dedupeKey = `retake_f:${normCode(stu.username)}:${termKey}:${codesKey}`.slice(0, 120);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 14 * 24 * 3600 * 1000);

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

  return {
    scannedStudents: (students || []).length,
    matchedStudents,
    pushesQueued
  };
}

module.exports = {
  CATALOG_CACHE_TTL_MS,
  LOW_CPA_PUSH_THRESHOLD,
  clearRetakeCatalogCache,
  isGraduationStandardCourse,
  classifyStudentGradesForRetake,
  matchCoursesForRetakeOrImprovement,
  matchFailedCoursesWithUpcomingClasses,
  selectMatchesForRetakePush,
  buildRetakeCoursePush,
  fetchUpcomingOpenCourses,
  fetchUpcomingWishTerms,
  getCachedRetakeCatalog,
  fetchStudentEnrolledCourseCodes,
  getStudentRetakeClassOpportunities,
  scanAndNotifyRetakeClasses
};
