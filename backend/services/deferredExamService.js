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
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const { getPool, sql } = require('./namvietConnector');

function normalizeCourseCode(code) {
  return String(code || '').trim().toUpperCase();
}

/**
 * Hàm thuần: đối chiếu danh sách môn SV đã hoãn thi với các đợt thi sắp tới,
 * loại bỏ các môn SV đã thi lại đạt sau đó.
 */
function matchDeferredExamsWithUpcomingBatches({
  deferredRows = [],
  upcomingBatchCourses = [],
  passedCourseCodes = new Set()
} = {}) {
  const passedSet = new Set(
    Array.from(passedCourseCodes || []).map((c) => normalizeCourseCode(c)).filter(Boolean)
  );

  // Nhóm các đợt thi sắp tới theo idMon & courseCode
  const batchesByMonId = new Map();
  const batchesByCode = new Map();
  for (const b of upcomingBatchCourses || []) {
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

  const opportunities = [];
  const seen = new Set();

  for (const def of deferredRows || []) {
    const code = normalizeCourseCode(def.courseCode);
    if (code && passedSet.has(code)) continue; // SV đã thi lại đạt -> không nhắc thi ghép

    const matches =
      (def.idMon != null && batchesByMonId.get(Number(def.idMon))) ||
      (code && batchesByCode.get(code)) ||
      [];

    for (const batch of matches) {
      const key = `${String(def.studentCode || '').toUpperCase()}|${batch.idDotThi}|${code || def.idMon}`;
      if (seen.has(key)) continue;
      seen.add(key);

      opportunities.push({
        studentCode: String(def.studentCode || '').trim(),
        idMon: def.idMon || batch.idMon || null,
        courseCode: code || normalizeCourseCode(batch.courseCode),
        courseName: String(def.courseName || batch.courseName || '').trim(),
        deferredReason: String(def.deferredReason || '').trim(),
        deferredTerm:
          def.deferredSchoolYear
            ? `HK${def.deferredSemester || ''} ${def.deferredSchoolYear}`.trim()
            : '',
        idDotThi: batch.idDotThi,
        examBatchName: String(batch.tenDot || `Đợt ${batch.idDotThi}`).trim(),
        examSemester: batch.hocKy || null,
        examSchoolYear: String(batch.namHoc || '').trim(),
        examStartDate: batch.tuNgay ? new Date(batch.tuNgay).toISOString().split('T')[0] : '',
        examEndDate: batch.denNgay ? new Date(batch.denNgay).toISOString().split('T')[0] : ''
      });
    }
  }

  return opportunities;
}

/**
 * Dựng nội dung Push Notification nhắc sinh viên đăng ký Thi ghép
 */
function buildDeferredExamPush(opp) {
  const periodStr =
    opp.examStartDate && opp.examEndDate
      ? ` (${opp.examStartDate.split('-').reverse().join('/')} - ${opp.examEndDate.split('-').reverse().join('/')})`
      : '';
  return {
    title: `📝 Đợt thi sắp tới có môn hoãn thi: ${opp.courseName}`,
    body: `Đợt thi ${opp.examBatchName}${periodStr} tổ chức thi môn ${opp.courseName} (${opp.courseCode}). Nhấn để chuyển sang Một cửa đăng ký thi ghép ngay!`,
    data: {
      type: 'deferred_exam_makeup',
      serviceCode: 'DANG_KY_THI_GHEP',
      courseCode: opp.courseCode,
      courseName: opp.courseName,
      idDotThi: opp.idDotThi,
      examBatchName: opp.examBatchName,
      examStartDate: opp.examStartDate,
      examEndDate: opp.examEndDate,
      deferredReason: opp.deferredReason
    }
  };
}

/**
 * Truy vấn danh sách đợt thi sắp tới & các môn tổ chức thi từ SQL Server TUAF (chỉ đọc)
 */
async function fetchUpcomingExamBatchCourses(pool) {
  const res = await pool.request().query(`
    SELECT DISTINCT
      dt.ID_dot_thi AS idDotThi,
      dt.Ten_dot AS tenDot,
      dt.Hoc_ky AS hocKy,
      dt.Nam_hoc AS namHoc,
      dt.Tu_ngay AS tuNgay,
      dt.Den_ngay AS denNgay,
      dtm.ID_mon AS idMon,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName
    FROM TCT_DotThi dt
    JOIN TCT_DotThi_Mon dtm ON dt.ID_dot_thi = dtm.ID_dot_thi
    JOIN dmMonHoc mh ON dtm.ID_mon = mh.ID_mon
    WHERE dt.Den_ngay >= CAST(GETDATE() AS DATE)
    ORDER BY dt.Tu_ngay ASC
  `);
  return res.recordset || [];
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
 */
async function getStudentDeferredExamOpportunities(user) {
  if (!user || !user.tuafStudentId) return [];
  try {
    const pool = await getPool();
    const [deferredRows, upcomingBatchCourses, userGrades] = await Promise.all([
      fetchStudentDeferredExams(pool, user.tuafStudentId),
      fetchUpcomingExamBatchCourses(pool),
      Grade.findAll({ where: { userId: user.id } })
    ]);

    const passedCodes = new Set(
      userGrades
        .filter((g) => g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I')
        .map((g) => normalizeCourseCode(g.courseCode))
    );

    return matchDeferredExamsWithUpcomingBatches({
      deferredRows,
      upcomingBatchCourses,
      passedCourseCodes: passedCodes
    });
  } catch (err) {
    console.warn('⚠️ [DeferredExam] Lỗi tải cơ hội thi ghép:', err.message);
    return [];
  }
}

/**
 * Quét định kỳ toàn bộ sinh viên đang dùng App có môn hoãn thi khớp với đợt thi sắp tới
 * -> đẩy Push Notification nhắc đăng ký thi ghép (chống trùng theo đợt thi + mã môn).
 */
async function scanAndNotifyDeferredExams({ deps = {} } = {}) {
  const UserModel = deps.User || User;
  const GradeModel = deps.Grade || Grade;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

  const pool = deps.getPool ? await deps.getPool() : await getPool();
  const upcomingBatchCourses = deps.fetchUpcomingExamBatchCourses
    ? await deps.fetchUpcomingExamBatchCourses(pool)
    : await fetchUpcomingExamBatchCourses(pool);

  if (!upcomingBatchCourses || upcomingBatchCourses.length === 0) {
    return { scannedStudents: 0, opportunitiesFound: 0, pushesQueued: 0 };
  }

  const students = await UserModel.findAll({
    where: {
      role: 'student',
      tuafStudentId: { [Op.ne]: null }
    }
  });

  let opportunitiesFound = 0;
  let pushesQueued = 0;

  for (const stu of students || []) {
    const deferredRows = deps.fetchStudentDeferredExams
      ? await deps.fetchStudentDeferredExams(pool, stu.tuafStudentId)
      : await fetchStudentDeferredExams(pool, stu.tuafStudentId);

    if (!deferredRows || deferredRows.length === 0) continue;

    const grades = await GradeModel.findAll({ where: { userId: stu.id } });
    const passedCodes = new Set(
      (grades || [])
        .filter((g) => g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I')
        .map((g) => normalizeCourseCode(g.courseCode))
    );

    const opps = matchDeferredExamsWithUpcomingBatches({
      deferredRows,
      upcomingBatchCourses,
      passedCourseCodes: passedCodes
    });

    if (opps.length === 0) continue;
    opportunitiesFound += opps.length;

    const devices = await DeviceTokenModel.findAll({
      where: { userId: stu.id, isActive: true }
    });
    if (!devices || devices.length === 0) continue;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000);

    for (const opp of opps) {
      const push = buildDeferredExamPush(opp);
      const dedupeKey = `deferred_exam:${String(stu.username || '').toUpperCase()}:${opp.idDotThi}:${opp.courseCode}`;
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
  }

  return {
    scannedStudents: (students || []).length,
    opportunitiesFound,
    pushesQueued
  };
}

module.exports = {
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  fetchUpcomingExamBatchCourses,
  fetchStudentDeferredExams,
  getStudentDeferredExamOpportunities,
  scanAndNotifyDeferredExams
};
