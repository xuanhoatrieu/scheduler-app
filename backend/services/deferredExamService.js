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

function normalizeCourseCode(code) {
  return String(code || '').trim().toUpperCase();
}

function formatIsoDate(val) {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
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

/**
 * Hàm thuần: đối chiếu danh sách môn SV đã hoãn thi với:
 * 1) Các đợt thi đã mở (TCT_DotThi / MARK_TochucThi_TC)
 * 2) Các môn ĐANG ĐƯỢC TỔ CHỨC GIẢNG DẠY TRONG KỲ (PLAN_HocKyDangKy_TC + PLAN_MonTinChi_TC + PLAN_LopTinChi_TC)
 *    -> Báo ngay cho SV đăng ký thi ghép mà KHÔNG cần đợi Phòng Đào tạo tạo đợt thi!
 * Đồng thời loại bỏ các môn SV đã thi lại đạt sau đó.
 */
function matchDeferredExamsWithUpcomingBatches({
  deferredRows = [],
  upcomingBatchCourses = [],
  activeTermCourses = [],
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

  // Nhóm các môn đang được tổ chức giảng dạy trong kỳ theo idMon & courseCode
  const termByMonId = new Map();
  const termByCode = new Map();
  for (const tc of activeTermCourses || []) {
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

    const batchMatches =
      (def.idMon != null && batchesByMonId.get(Number(def.idMon))) ||
      (code && batchesByCode.get(code)) ||
      [];

    const coveredTerms = new Set();

    // 1. Ưu tiên khớp đợt thi chính thức (nếu Phòng Đào tạo đã tạo đợt thi)
    for (const batch of batchMatches) {
      const key = `${String(def.studentCode || '').toUpperCase()}|dot:${batch.idDotThi}|${batch.idThi || 0}|${code || def.idMon}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (batch.hocKy && batch.namHoc) {
        coveredTerms.add(`${batch.hocKy}|${String(batch.namHoc).trim()}`);
      }

      opportunities.push({
        matchSource: 'exam_batch',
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
        idThi: batch.idThi || null,
        kyDangKy: null,
        examBatchCode: String(batch.tenDot || '').trim(),
        examBatchName: buildExamBatchDisplayName(batch),
        examSemester: batch.hocKy || null,
        examSchoolYear: String(batch.namHoc || '').trim(),
        examStartDate: formatIsoDate(batch.tuNgay),
        examEndDate: formatIsoDate(batch.denNgay),
        examDate: formatIsoDate(batch.ngayThi),
        examPeriod: formatPeriodRange(batch.tuTiet, batch.soTiet, batch.gioThi),
        examClassName: String(batch.tenLopHps || '').trim(),
        openClassCount: null,
        heId: batch.heId != null ? Number(batch.heId) : null
      });
    }

    // 2. Khớp môn ĐANG TỔ CHỨC TRONG KỲ (không cần đợi Phòng Đào tạo tạo đợt thi)
    const termMatches =
      (def.idMon != null && termByMonId.get(Number(def.idMon))) ||
      (code && termByCode.get(code)) ||
      [];

    for (const tc of termMatches) {
      const termSig = tc.hocKy && tc.namHoc ? `${tc.hocKy}|${String(tc.namHoc).trim()}` : '';
      if (termSig && coveredTerms.has(termSig)) continue; // Đã có đợt thi chính thức cho đúng học kỳ này

      const key = `${String(def.studentCode || '').toUpperCase()}|term:${tc.kyDangKy || termSig}|${code || def.idMon}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const classCount = Number(tc.openClassCount) || 1;
      const termLabel = tc.namHoc
        ? `HK${tc.hocKy || ''} (${String(tc.namHoc).trim()})`.trim()
        : 'Học kỳ hiện tại';

      opportunities.push({
        matchSource: 'active_term',
        studentCode: String(def.studentCode || '').trim(),
        idMon: def.idMon || tc.idMon || null,
        courseCode: code || normalizeCourseCode(tc.courseCode),
        courseName: String(def.courseName || tc.courseName || '').trim(),
        deferredReason: String(def.deferredReason || '').trim(),
        deferredTerm:
          def.deferredSchoolYear
            ? `HK${def.deferredSemester || ''} ${def.deferredSchoolYear}`.trim()
            : '',
        idDotThi: null,
        idThi: null,
        kyDangKy: tc.kyDangKy || null,
        examBatchCode: '',
        examBatchName: `Tổ chức trong ${termLabel} (${classCount} lớp HP — Dự kiến thi cuối kỳ)`,
        examSemester: tc.hocKy || null,
        examSchoolYear: String(tc.namHoc || '').trim(),
        examStartDate: formatIsoDate(tc.tuNgay),
        examEndDate: formatIsoDate(tc.denNgay),
        examDate: '',
        examPeriod: '',
        examClassName: String(tc.sampleClassName || '').trim(),
        openClassCount: classCount,
        heId: tc.heId != null ? Number(tc.heId) : null
      });
    }
  }

  return opportunities;
}

/**
 * Dựng nội dung Push Notification nhắc sinh viên đăng ký Thi ghép
 */
function buildDeferredExamPush(opp) {
  if (opp.matchSource === 'active_term') {
    const termStr = opp.examSchoolYear
      ? `HK${opp.examSemester || ''} (${opp.examSchoolYear})`.trim()
      : 'học kỳ hiện tại';
    return {
      title: `📝 Môn hoãn thi đang mở lớp trong kỳ: ${opp.courseName}`,
      body: `Môn ${opp.courseName} (${opp.courseCode}) đang tổ chức giảng dạy trong ${termStr} (${opp.openClassCount || 1} lớp HP). Nhấn để vào Một cửa đăng ký thi ghép ngay!`,
      data: {
        type: 'deferred_exam_makeup',
        serviceCode: 'DANG_KY_THI_GHEP',
        matchSource: 'active_term',
        courseCode: opp.courseCode,
        courseName: opp.courseName,
        idDotThi: null,
        kyDangKy: opp.kyDangKy,
        examBatchName: opp.examBatchName,
        examStartDate: opp.examStartDate,
        examEndDate: opp.examEndDate,
        deferredReason: opp.deferredReason
      }
    };
  }

  const periodStr =
    opp.examStartDate && opp.examEndDate
      ? ` (${opp.examStartDate.split('-').reverse().join('/')} - ${opp.examEndDate.split('-').reverse().join('/')})`
      : '';
  return {
    title: `📝 Đợt thi sắp tới có môn hoãn thi: ${opp.courseName}`,
    body: `${opp.examBatchName}${periodStr} tổ chức thi môn ${opp.courseName} (${opp.courseCode}). Nhấn để chuyển sang Một cửa đăng ký thi ghép ngay!`,
    data: {
      type: 'deferred_exam_makeup',
      serviceCode: 'DANG_KY_THI_GHEP',
      matchSource: 'exam_batch',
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
 * Truy vấn danh sách các môn ĐANG ĐƯỢC TỔ CHỨC GIẢNG DẠY TRONG HỌC KỲ HIỆN TẠI / SẮP TỚI
 * (PLAN_HocKyDangKy_TC + PLAN_MonTinChi_TC + PLAN_LopTinChi_TC) — không cần đợi tạo TCT_DotThi!
 */
async function fetchActiveTermCourses(pool) {
  const res = await pool.request().query(`
    SELECT
      hk.Ky_dang_ky AS kyDangKy,
      hk.Hoc_ky AS hocKy,
      hk.Nam_hoc AS namHoc,
      hk.Tu_ngay AS tuNgay,
      hk.Den_ngay AS denNgay,
      mtc.ID_mon AS idMon,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      COUNT(DISTINCT ltc.ID_lop_tc) AS openClassCount,
      MIN(ltc.Ten_lop_hp) AS sampleClassName
    FROM PLAN_HocKyDangKy_TC hk
    JOIN PLAN_MonTinChi_TC mtc ON mtc.Ky_dang_ky = hk.Ky_dang_ky
    JOIN PLAN_LopTinChi_TC ltc ON ltc.ID_mon_tc = mtc.ID_mon_tc AND ISNULL(ltc.Huy_lop, 0) = 0
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    WHERE hk.Den_ngay >= CAST(GETDATE() AS DATE)
    GROUP BY hk.Ky_dang_ky, hk.Hoc_ky, hk.Nam_hoc, hk.Tu_ngay, hk.Den_ngay, mtc.ID_mon, mh.Ky_hieu, mh.Ten_mon
    ORDER BY hk.Tu_ngay ASC, mh.Ten_mon ASC
  `);
  return res.recordset || [];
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

  return (res.recordset || []).map((r) => ({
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
  }));
}

/**
 * Ngữ cảnh đầy đủ cho dịch vụ Một cửa Khảo thí 2 Tab (Xin hoãn thi + Đăng ký thi ghép)
 */
async function getStudentExamOneStopContext(user, { studentProfile = null } = {}) {
  const empty = { deferrableExams: [], deferredCourses: [], upcomingBatches: [] };
  if (!user || !user.tuafStudentId) return empty;
  try {
    const pool = await getPool();
    const studentHeId = studentProfile?.heId != null ? Number(studentProfile.heId) : null;

    const [
      deferrableExams,
      deferredRows,
      upcomingBatchCourses,
      activeTermCourses,
      rawBatches,
      userGrades,
      approvedDeferRequests
    ] = await Promise.all([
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
          status: { [Op.in]: ['completed', 'ready_for_pickup', 'processing', 'submitted'] }
        }
      }).catch(() => [])
    ]);

    const passedCodes = new Set(
      (userGrades || [])
        .filter((g) => g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I')
        .map((g) => normalizeCourseCode(g.courseCode))
    );

    // Ưu tiên đợt thi trùng hệ đào tạo (ID_he) của SV lên đầu
    const sortByHe = (a, b) => {
      if (studentHeId != null) {
        const aMatch = a.heId === studentHeId ? 0 : (a.heId == null ? 1 : 2);
        const bMatch = b.heId === studentHeId ? 0 : (b.heId == null ? 1 : 2);
        if (aMatch !== bMatch) return aMatch - bMatch;
      }
      return String(a.startDate || a.examStartDate || '').localeCompare(String(b.startDate || b.examStartDate || ''));
    };

    const upcomingBatches = [...rawBatches].sort(sortByHe);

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
            deferredTerm: ex.examBatchName || ex.examDate || '',
            deferredReason: String(reqRow.formData?.reason || '').trim(),
            source: 'app_request',
          });
        }
      }
    }

    // Ghép danh sách đợt thi / môn tổ chức trong kỳ phù hợp cho từng môn đã hoãn
    const matchedOpps = matchDeferredExamsWithUpcomingBatches({
      deferredRows: Array.from(mergedDeferredMap.values()).map((d) => ({
        studentCode: user.username,
        idMon: d.idMon,
        courseCode: d.courseCode,
        courseName: d.courseName,
        deferredReason: d.deferredReason,
        deferredSemester: '',
        deferredSchoolYear: d.deferredTerm
      })),
      upcomingBatchCourses,
      activeTermCourses,
      passedCourseCodes: passedCodes
    }).sort(sortByHe);

    const oppsByCode = new Map();
    for (const opp of matchedOpps) {
      const key = opp.courseCode || String(opp.idMon || opp.courseName);
      if (!oppsByCode.has(key)) oppsByCode.set(key, []);
      oppsByCode.get(key).push(opp);
    }

    const deferredCourses = Array.from(mergedDeferredMap.values()).map((d) => {
      const key = d.courseCode || String(d.idMon || d.courseName);
      return {
        ...d,
        upcomingOptions: oppsByCode.get(key) || [],
      };
    });

    return {
      deferrableExams,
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
 * (cả khi Phòng Đào tạo chưa tạo đợt thi — chỉ cần môn có tổ chức giảng dạy trong kỳ)
 */
async function getStudentDeferredExamOpportunities(user) {
  if (!user || !user.tuafStudentId) return [];
  try {
    const pool = await getPool();
    const [deferredRows, upcomingBatchCourses, activeTermCourses, userGrades] = await Promise.all([
      fetchStudentDeferredExams(pool, user.tuafStudentId),
      fetchUpcomingExamBatchCourses(pool).catch(() => []),
      fetchActiveTermCourses(pool).catch(() => []),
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
      activeTermCourses,
      passedCourseCodes: passedCodes
    });
  } catch (err) {
    console.warn('⚠️ [DeferredExam] Lỗi tải cơ hội thi ghép:', err.message);
    return [];
  }
}

/**
 * Quét định kỳ toàn bộ sinh viên đang dùng App có môn hoãn thi khớp với đợt thi sắp tới
 * HOẶC môn đang được tổ chức giảng dạy trong học kỳ -> đẩy Push Notification nhắc đăng ký thi ghép.
 */
async function scanAndNotifyDeferredExams({ deps = {} } = {}) {
  const UserModel = deps.User || User;
  const GradeModel = deps.Grade || Grade;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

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
      activeTermCourses,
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
      const scopeTag = opp.idDotThi
        ? `dot_${opp.idDotThi}`
        : `term_${opp.kyDangKy || `${opp.examSchoolYear}_${opp.examSemester}`}`;
      const dedupeKey = `deferred_exam:${String(stu.username || '').toUpperCase()}:${scopeTag}:${opp.courseCode}`;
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
  buildExamBatchDisplayName,
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  fetchUpcomingExamBatchCourses,
  fetchActiveTermCourses,
  fetchUpcomingExamBatches,
  fetchStudentUpcomingExams,
  fetchStudentDeferredExams,
  getStudentDeferredExamOpportunities,
  getStudentExamOneStopContext,
  scanAndNotifyDeferredExams
};
