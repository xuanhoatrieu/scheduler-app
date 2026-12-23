/**
 * Dịch vụ thông báo trước mỗi đợt Đăng ký học phần (ĐKHP):
 * Đối chiếu các môn Sinh viên đang bị điểm F (chưa học lại đạt) với danh sách môn/lớp
 * chuẩn bị mở trong kỳ ĐKHP sắp tới (PLAN_HocKyDangKy_TC + PLAN_MonTinChi_TC + PLAN_LopTinChi_TC)
 * -> tự động gửi Push Notification + hiển thị trên App để SV chủ động đăng ký học lại.
 */
const { Op } = require('sequelize');
const User = require('../models/User');
const Grade = require('../models/Grade');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const { getPool } = require('./namvietConnector');

function normCode(c) {
  return String(c || '').trim().toUpperCase();
}

/**
 * Hàm thuần: lọc các môn đang nợ điểm F (loại bỏ môn F đã học lại đạt)
 * và đối chiếu với danh sách môn chuẩn bị mở lớp trong kỳ ĐKHP sắp tới.
 */
function matchFailedCoursesWithUpcomingClasses({
  allGrades = [],
  upcomingOpenCourses = []
} = {}) {
  const passedCodes = new Set();
  const failedMap = new Map();

  for (const g of allGrades || []) {
    const code = normCode(g.courseCode);
    if (!code) continue;
    const letter = String(g.letterGrade || '').trim().toUpperCase();
    if (letter && letter !== 'F' && letter !== 'I') {
      passedCodes.add(code);
    } else if (letter === 'F') {
      if (!failedMap.has(code)) {
        failedMap.set(code, {
          courseCode: code,
          courseName: String(g.courseName || '').trim(),
          credits: Number(g.credits) || 0
        });
      }
    }
  }

  // Chỉ giữ những môn điểm F CHƯA học lại đạt
  const stillFailedCodes = new Map();
  for (const [code, info] of failedMap.entries()) {
    if (!passedCodes.has(code)) {
      stillFailedCodes.set(code, info);
    }
  }

  if (stillFailedCodes.size === 0) return [];

  const matches = [];
  const seen = new Set();
  for (const openCourse of upcomingOpenCourses || []) {
    const code = normCode(openCourse.courseCode);
    if (!code || !stillFailedCodes.has(code)) continue;
    const key = `${openCourse.kyDangKy || 0}|${code}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const failedInfo = stillFailedCodes.get(code);
    matches.push({
      courseCode: code,
      courseName: failedInfo.courseName || String(openCourse.courseName || '').trim(),
      credits: failedInfo.credits || Number(openCourse.credits) || 0,
      kyDangKy: openCourse.kyDangKy || null,
      semester: openCourse.hocKy || null,
      schoolYear: String(openCourse.namHoc || '').trim(),
      openClassCount: Number(openCourse.openClassCount) || 1,
      startDate: openCourse.tuNgay ? new Date(openCourse.tuNgay).toISOString().split('T')[0] : '',
      endDate: openCourse.denNgay ? new Date(openCourse.denNgay).toISOString().split('T')[0] : ''
    });
  }

  return matches;
}

/**
 * Dựng nội dung Push Notification nhắc SV đăng ký học lại các môn điểm F sắp mở lớp
 */
function buildRetakeCoursePush(matches = []) {
  if (!matches || matches.length === 0) return null;
  const termLabel = matches[0].schoolYear
    ? `HK${matches[0].semester || ''} ${matches[0].schoolYear}`.trim()
    : 'kỳ sắp tới';
  const headNames = matches
    .slice(0, 3)
    .map((m) => `${m.courseName} (${m.openClassCount} lớp)`)
    .join(', ');
  const more = matches.length > 3 ? ` và ${matches.length - 3} môn khác` : '';

  return {
    title: `📚 Môn điểm F chuẩn bị mở lớp (${termLabel})`,
    body: `Đợt ĐKHP sắp tới có mở lớp cho ${matches.length} môn bạn còn nợ điểm F: ${headNames}${more}. Hãy chú ý đăng ký học lại đúng hạn!`,
    data: {
      type: 'retake_f_course_alert',
      termLabel,
      courseCodes: matches.map((m) => m.courseCode)
    }
  };
}

/**
 * Truy vấn danh sách các môn chuẩn bị mở lớp trong kỳ ĐKHP hiện tại/sắp tới (chỉ đọc SQL Server TUAF)
 */
async function fetchUpcomingOpenCourses(pool) {
  const res = await pool.request().query(`
    SELECT
      hk.Ky_dang_ky AS kyDangKy,
      hk.Hoc_ky AS hocKy,
      hk.Nam_hoc AS namHoc,
      hk.Tu_ngay AS tuNgay,
      hk.Den_ngay AS denNgay,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      MAX(ISNULL(mtc.So_tin_chi, 0)) AS credits,
      COUNT(DISTINCT ltc.ID_lop_tc) AS openClassCount
    FROM PLAN_HocKyDangKy_TC hk
    JOIN PLAN_MonTinChi_TC mtc ON mtc.Ky_dang_ky = hk.Ky_dang_ky
    JOIN PLAN_LopTinChi_TC ltc ON ltc.ID_mon_tc = mtc.ID_mon_tc AND ISNULL(ltc.Huy_lop, 0) = 0
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    WHERE hk.Den_ngay >= CAST(GETDATE() AS DATE)
    GROUP BY hk.Ky_dang_ky, hk.Hoc_ky, hk.Nam_hoc, hk.Tu_ngay, hk.Den_ngay, mh.Ky_hieu, mh.Ten_mon
    ORDER BY hk.Tu_ngay ASC, mh.Ten_mon ASC
  `);
  return res.recordset || [];
}

/**
 * Lấy danh sách môn điểm F chuẩn bị mở lớp cho 1 sinh viên đang đăng nhập
 */
async function getStudentRetakeClassOpportunities(user) {
  if (!user) return [];
  try {
    const pool = await getPool();
    const [grades, upcomingOpenCourses] = await Promise.all([
      Grade.findAll({ where: { userId: user.id } }),
      fetchUpcomingOpenCourses(pool)
    ]);
    return matchFailedCoursesWithUpcomingClasses({
      allGrades: grades,
      upcomingOpenCourses
    });
  } catch (err) {
    console.warn('⚠️ [RetakeClassAlert] Lỗi kiểm tra lớp mở môn F:', err.message);
    return [];
  }
}

/**
 * Quét định kỳ toàn bộ SV trên App đang nợ điểm F -> đối chiếu với lớp dự kiến mở kỳ tới
 * và đẩy Push Notification (chống gửi trùng theo kỳ đăng ký + danh sách mã môn).
 */
async function scanAndNotifyRetakeClasses({ deps = {} } = {}) {
  const UserModel = deps.User || User;
  const GradeModel = deps.Grade || Grade;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

  const pool = deps.getPool ? await deps.getPool() : await getPool();
  const upcomingOpenCourses = deps.fetchUpcomingOpenCourses
    ? await deps.fetchUpcomingOpenCourses(pool)
    : await fetchUpcomingOpenCourses(pool);

  if (!upcomingOpenCourses || upcomingOpenCourses.length === 0) {
    return { scannedStudents: 0, matchedStudents: 0, pushesQueued: 0 };
  }

  const students = await UserModel.findAll({ where: { role: 'student' } });
  let matchedStudents = 0;
  let pushesQueued = 0;

  for (const stu of students || []) {
    const grades = await GradeModel.findAll({ where: { userId: stu.id } });
    const matches = matchFailedCoursesWithUpcomingClasses({
      allGrades: grades,
      upcomingOpenCourses
    });
    if (matches.length === 0) continue;
    matchedStudents += 1;

    const devices = await DeviceTokenModel.findAll({
      where: { userId: stu.id, isActive: true }
    });
    if (!devices || devices.length === 0) continue;

    const push = buildRetakeCoursePush(matches);
    const termKey = `${matches[0].schoolYear || 'term'}_${matches[0].semester || '1'}`;
    const codesKey = matches.map((m) => m.courseCode).sort().join(',');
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
  matchFailedCoursesWithUpcomingClasses,
  buildRetakeCoursePush,
  fetchUpcomingOpenCourses,
  getStudentRetakeClassOpportunities,
  scanAndNotifyRetakeClasses
};
