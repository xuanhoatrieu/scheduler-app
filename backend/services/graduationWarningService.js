/**
 * Dịch vụ Cảnh báo sớm tình trạng học tập Sinh viên sắp ra trường
 * — Tái sử dụng bộ quy tắc CTĐT chuẩn (Phase 2: Cử nhân vs Kỹ sư / Thú y)
 * — Đánh giá 4 nhóm tiêu chí (Tín chỉ, Môn F chưa trả nợ, CPA, 4 Chuẩn đầu ra)
 * — Gửi cảnh báo đồng thời tới 3 đối tượng: SINH VIÊN + GVCN + BAN CHỦ NHIỆM KHOA
 */
const { Op } = require('sequelize');
const User = require('../models/User');
const Grade = require('../models/Grade');
const FacultyLeader = require('../models/FacultyLeader');
const GraduationWarning = require('../models/GraduationWarning');
const HomeroomNotification = require('../models/HomeroomNotification');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const {
  isGdtcCourse,
  isGdqpCourse,
  classifyDegreeProgram,
  evaluateCourseCreditEligibility,
  calculateCurriculumCredits,
  determineMaxCurriculumSemester
} = require('../utils/curriculumRules');
const { createTransporter, escapeHtml } = require('./emailReportService');
const configService = require('./configService');
const { getPool } = require('./namvietConnector');
const tuafQueries = require('./tuafQueries');

const PASSING_GRADES_C_OR_ABOVE = new Set(['A+', 'A', 'B+', 'B', 'C+', 'C']);

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

/**
 * Đánh giá nhanh 4 chuẩn đầu ra (GDTC 3TC, GDQP, Tin học >= C, Ngoại ngữ >= C) từ danh sách điểm
 */
function evaluateFourStandards(grades = []) {
  let peCredits = 0;
  let gdqpPassed = false;
  let tinHocBest = null;
  let tinHocPassed = false;
  const engPassedKeys = new Set();

  for (const g of grades || []) {
    const code = normalizeCode(g.courseCode);
    const name = String(g.courseName || '').toLowerCase();
    const letter = String(g.letterGrade || '').trim().toUpperCase();
    const isPassed = Boolean(letter && letter !== 'F' && letter !== 'I');
    const isAtLeastC = PASSING_GRADES_C_OR_ABOVE.has(letter);

    if (isGdtcCourse({ courseCode: code, courseName: g.courseName })) {
      if (isPassed) peCredits += 1;
    }
    if (isGdqpCourse({ courseCode: code, courseName: g.courseName })) {
      if (isPassed) gdqpPassed = true;
    }
    if (
      code === 'NN703008' ||
      code === 'NN702008' ||
      name.includes('tin học đại cương') ||
      name.includes('nhập môn công nghệ số')
    ) {
      if (isAtLeastC) tinHocPassed = true;
      if (letter) tinHocBest = letter;
    }
    if (
      name.includes('tiếng anh 1') ||
      name.includes('tiếng anh 2') ||
      name.includes('tiếng anh 3') ||
      ['ENG121', 'ENG122', 'ENG123', 'NN702011', 'NN702012', 'NN702013'].includes(code)
    ) {
      const slot =
        name.includes('tiếng anh 1') || code.endsWith('1')
          ? 'EN1'
          : name.includes('tiếng anh 2') || code.endsWith('2')
          ? 'EN2'
          : 'EN3';
      if (isAtLeastC) engPassedKeys.add(slot);
    }
  }

  const missingStandards = [];
  if (peCredits < 3) missingStandards.push(`Giáo dục thể chất (${peCredits}/3 TC)`);
  if (!gdqpPassed) missingStandards.push('Chứng chỉ GDQP-AN');
  if (!tinHocPassed) missingStandards.push(`Chuẩn Tin học ≥ C (${tinHocBest || 'chưa đạt'})`);
  if (engPassedKeys.size < 3) missingStandards.push(`Chuẩn Ngoại ngữ Tiếng Anh (${engPassedKeys.size}/3 môn ≥ C)`);

  return {
    peCredits,
    gdqpPassed,
    tinHocPassed,
    engPassedCount: engPassedKeys.size,
    missingStandards
  };
}

/**
 * Hàm thuần: Đánh giá rủi ro chậm tốt nghiệp / cần học cải thiện của 1 sinh viên
 */
function evaluateStudentGraduationRisk({
  student = {},
  programMeta = {},
  curriculumCourses = [],
  grades = []
} = {}) {
  const degreeInfo = classifyDegreeProgram(programMeta, curriculumCourses);

  // Giữ điểm cao nhất theo từng mã học phần để loại bỏ môn F đã học lại đạt
  const bestGradeByCode = new Map();
  for (const g of grades || []) {
    const code = normalizeCode(g.courseCode) || String(g.courseName || '').trim().toLowerCase();
    if (!code) continue;
    const prev = bestGradeByCode.get(code);
    const curG4 = g.totalGrade4 != null ? Number(g.totalGrade4) : (g.letterGrade === 'F' ? 0 : -1);
    const prevG4 = prev?.totalGrade4 != null ? Number(prev.totalGrade4) : (prev?.letterGrade === 'F' ? 0 : -1);
    if (!prev || curG4 > prevG4) {
      bestGradeByCode.set(code, g);
    }
  }

  const uniqueGrades = Array.from(bestGradeByCode.values());
  const failedCourses = [];
  const improvableCourses = [];
  let weightedSum = 0;
  let weightedCredits = 0;

  for (const g of uniqueGrades) {
    const letter = String(g.letterGrade || '').trim().toUpperCase();
    const elig = evaluateCourseCreditEligibility(g, degreeInfo);
    const credits = Math.max(0, Number(g.credits) || 0);

    if (letter === 'F') {
      failedCourses.push({
        courseCode: normalizeCode(g.courseCode),
        courseName: g.courseName || '',
        credits
      });
    } else if (letter === 'D' || letter === 'D+') {
      improvableCourses.push({
        courseCode: normalizeCode(g.courseCode),
        courseName: g.courseName || '',
        letterGrade: letter,
        credits
      });
    }

    if (elig.countsTowardCredits && credits > 0 && g.totalGrade4 != null && Number.isFinite(Number(g.totalGrade4))) {
      weightedSum += Number(g.totalGrade4) * credits;
      weightedCredits += credits;
    }
  }

  const cpa = weightedCredits > 0 ? Math.round((weightedSum / weightedCredits) * 100) / 100 : null;

  // Ghép trạng thái passed cho danh sách điểm để tính tín chỉ tích lũy theo đúng quy tắc Cử nhân vs Kỹ sư/Thú y
  const mergedForCredits = uniqueGrades.map((g) => ({
    courseCode: g.courseCode,
    courseName: g.courseName,
    credits: Number(g.credits) || 0,
    status: g.letterGrade && g.letterGrade !== 'F' && g.letterGrade !== 'I' ? 'passed' : 'failed'
  }));

  const creditCalc = calculateCurriculumCredits(curriculumCourses, mergedForCredits, degreeInfo);
  const totalCreditsRequired =
    creditCalc.totalCredits > 0
      ? creditCalc.totalCredits
      : degreeInfo.degreeType === 'vet'
      ? 160
      : degreeInfo.degreeType === 'engineer'
      ? 150
      : 120;
  const passedCredits = creditCalc.passedCredits;
  const missingCredits = Math.max(0, totalCreditsRequired - passedCredits);
  const progressPercent =
    totalCreditsRequired > 0 ? Math.min(100, Math.round((passedCredits / totalCreditsRequired) * 100)) : 0;

  const stds = evaluateFourStandards(grades);
  const missingStandards = stds.missingStandards;
  const maxSemester = determineMaxCurriculumSemester(curriculumCourses, programMeta);

  // Phân loại mức độ rủi ro
  let riskLevel = 'safe';
  if (
    (cpa !== null && cpa < 2.0) ||
    failedCourses.length >= 2 ||
    missingCredits > 25 ||
    (missingCredits > 15 && missingStandards.length >= 2)
  ) {
    riskLevel = 'high_risk';
  } else if (
    failedCourses.length >= 1 ||
    missingStandards.length >= 1 ||
    (cpa !== null && cpa < 2.3) ||
    missingCredits > 15
  ) {
    riskLevel = 'attention';
  }

  // Tạo khuyến nghị cụ thể cho sinh viên lập kế hoạch cải thiện
  const recommendations = [];
  if (failedCourses.length > 0) {
    const names = failedCourses.slice(0, 3).map((c) => c.courseName || c.courseCode).join(', ');
    recommendations.push(
      `Đăng ký học lại ngay ${failedCourses.length} môn điểm F: ${names}${failedCourses.length > 3 ? '...' : ''}.`
    );
  }
  if (cpa !== null && cpa < 2.0) {
    recommendations.push(
      `CPA hiện tại ${cpa} < 2.0 (chưa đủ chuẩn tốt nghiệp) — cần học cải thiện các môn điểm D/D+ ngay.`
    );
  } else if (cpa !== null && cpa < 2.3 && improvableCourses.length > 0) {
    recommendations.push(
      `CPA hiện tại ${cpa} sát ngưỡng an toàn — nên học cải thiện ${improvableCourses.length} môn điểm D/D+.`
    );
  }
  if (missingCredits > 0) {
    recommendations.push(`Còn thiếu ${missingCredits}/${totalCreditsRequired} tín chỉ tích lũy (${degreeInfo.degreeLabel}).`);
  }
  if (missingStandards.length > 0) {
    recommendations.push(`Hoàn thiện chuẩn đầu ra còn thiếu: ${missingStandards.join('; ')}.`);
  }
  if (recommendations.length === 0) {
    recommendations.push('Tiến độ học tập và chuẩn đầu ra đạt yêu cầu tốt nghiệp đúng hạn.');
  }

  return {
    studentCode: String(student.studentCode || '').trim(),
    studentName: String(student.studentName || '').trim(),
    studentClass: String(student.studentClass || programMeta.className || '').trim(),
    facultyName: String(programMeta.facultyName || student.facultyName || '').trim(),
    cohort: programMeta.cohort ? `K${String(programMeta.cohort).replace(/^K/i, '')}` : '',
    degreeType: degreeInfo.degreeType,
    degreeLabel: degreeInfo.degreeLabel,
    maxSemester,
    totalCreditsRequired,
    passedCredits,
    missingCredits,
    progressPercent,
    cpa,
    failedCoursesCount: failedCourses.length,
    failedCourses,
    improvableCoursesCount: improvableCourses.length,
    missingStandards,
    riskLevel,
    recommendations
  };
}

/**
 * Gửi cảnh báo sớm tình trạng học tập SV sắp ra trường tới ĐỒNG THỜI 3 ĐỐI TƯỢNG:
 * 1) Sinh viên (Push Notification)
 * 2) GVCN (Push + HomeroomNotification tổng hợp theo lớp)
 * 3) Ban Chủ nhiệm Khoa (Push + Email HTML tổng hợp toàn Khoa)
 */
async function dispatchGraduationWarnings({
  evaluations = [],
  gvcnByClass = {},
  facultyLeaders = [],
  deps = {}
} = {}) {
  const UserModel = deps.User || User;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;
  const HomeroomNotifModel = deps.HomeroomNotification || HomeroomNotification;

  const atRisk = (evaluations || []).filter((e) => e.riskLevel === 'high_risk' || e.riskLevel === 'attention');
  if (atRisk.length === 0) {
    return { studentPushes: 0, gvcnNotified: 0, facultyPushes: 0, facultyEmails: 0 };
  }

  const queuePush = async (userId, dedupeKey, title, body, data) => {
    if (!userId) return false;
    const devices = await DeviceTokenModel.findAll({ where: { userId, isActive: true } });
    if (!devices || devices.length === 0) return false;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000);
    const [, created] = await OutboxModel.findOrCreate({
      where: { dedupeKey },
      defaults: {
        dedupeKey,
        userId,
        kind: 'announcement',
        silent: false,
        title,
        body,
        data: JSON.stringify(data || {}),
        targetTokens: JSON.stringify(devices.map((d) => d.token)),
        status: 'pending',
        attempts: 0,
        notBefore: now,
        expiresAt
      }
    });
    return created;
  };

  const monthTag = new Date().toISOString().slice(0, 7); // YYYY-MM dedupe hàng tháng
  let studentPushes = 0;
  let gvcnNotified = 0;
  let facultyPushes = 0;
  let facultyEmails = 0;

  // 1. GỬI TỚI SINH VIÊN
  const stuCodes = [...new Set(atRisk.map((e) => e.studentCode).filter(Boolean))];
  const stuUsers = stuCodes.length > 0 && UserModel?.findAll
    ? await UserModel.findAll({ where: { role: 'student', username: { [Op.in]: stuCodes } } })
    : [];
  const stuUserMap = new Map((stuUsers || []).map((u) => [normalizeCode(u.username), u]));

  for (const ev of atRisk) {
    const u = stuUserMap.get(normalizeCode(ev.studentCode));
    if (!u) continue;
    const title =
      ev.riskLevel === 'high_risk'
        ? '🚨 Cảnh báo sớm nguy cơ chậm tốt nghiệp'
        : '⚠️ Nhắc lộ trình học tập chuẩn bị ra trường';
    const body = ev.recommendations.slice(0, 2).join(' ');
    const sent = await queuePush(
      u.id,
      `grad_warn:sv:${normalizeCode(ev.studentCode)}:${monthTag}`,
      title,
      body,
      { type: 'graduation_warning', riskLevel: ev.riskLevel }
    );
    if (sent) studentPushes += 1;
  }

  // 2. GỬI TỚI GVCN (Gom theo lớp chủ nhiệm)
  const byClass = new Map();
  for (const ev of atRisk) {
    const cls = ev.studentClass || 'Chưa rõ';
    if (!byClass.has(cls)) byClass.set(cls, []);
    byClass.get(cls).push(ev);
  }
  for (const [clsName, items] of byClass.entries()) {
    const gvcnInfo = gvcnByClass[clsName];
    const highCnt = items.filter((x) => x.riskLevel === 'high_risk').length;
    const attCnt = items.filter((x) => x.riskLevel === 'attention').length;
    if (gvcnInfo?.userId) {
      const sent = await queuePush(
        gvcnInfo.userId,
        `grad_warn:gvcn:${clsName}:${monthTag}`,
        `🎓 Cảnh báo sớm tốt nghiệp lớp ${clsName}`,
        `Có ${highCnt} SV nguy cơ cao, ${attCnt} SV cần lưu ý kế hoạch học cải thiện. Mở mục GVCN để xem chi tiết.`,
        { type: 'homeroom_graduation_warning', homeroomClass: clsName }
      );
      if (sent) gvcnNotified += 1;
    }
    if (HomeroomNotifModel?.create && (gvcnInfo?.userId || gvcnInfo?.tuafLecturerId)) {
      await HomeroomNotifModel.create({
        homeroomClass: clsName,
        homeroomTeacherId: gvcnInfo?.userId || null,
        tuafLecturerId: gvcnInfo?.tuafLecturerId || null,
        courseName: 'Cảnh báo sớm tiến độ tốt nghiệp',
        sessionDate: new Date().toISOString().split('T')[0],
        courseTeacherName: 'Hệ thống Học vụ TUAF',
        absentCount: highCnt,
        lateCount: attCnt,
        excusedCount: 0,
        studentDetails: JSON.stringify(
          items.map((i) => ({
            studentCode: i.studentCode,
            studentName: i.studentName,
            status: i.riskLevel,
            note: i.recommendations[0] || ''
          }))
        ),
        isRead: false
      }).catch(() => {});
    }
  }

  // 3. GỬI TỚI BAN CHỦ NHIỆM KHOA (Gom theo Khoa -> Push + Email HTML)
  const byFaculty = new Map();
  for (const ev of atRisk) {
    const fac = ev.facultyName || 'Chung';
    if (!byFaculty.has(fac)) byFaculty.set(fac, []);
    byFaculty.get(fac).push(ev);
  }

  const createTransporterFn = deps.createTransporter || createTransporter;
  const transporter = createTransporterFn ? createTransporterFn() : null;
  const senderUser = (deps.getConfig ? deps.getConfig('SMTP_USER') : configService.get('SMTP_USER')) || process.env.SMTP_USER;

  for (const [facName, items] of byFaculty.entries()) {
    const leaders = (facultyLeaders || []).filter((l) => {
      if (l.isActive === false) return false;
      const lf = String(l.facultyName || '').toLowerCase();
      const tf = String(facName || '').toLowerCase();
      return lf && tf && (lf === tf || lf.includes(tf) || tf.includes(lf));
    });
    const highCnt = items.filter((x) => x.riskLevel === 'high_risk').length;
    const attCnt = items.filter((x) => x.riskLevel === 'attention').length;

    for (const leader of leaders) {
      if (leader.leaderUserId) {
        const sent = await queuePush(
          leader.leaderUserId,
          `grad_warn:faculty:${facName}:${leader.leaderUserId}:${monthTag}`,
          `🏛️ Cảnh báo tốt nghiệp toàn ${facName}`,
          `${items.length} SV sắp ra trường cần lưu ý (${highCnt} nguy cơ cao, ${attCnt} cần cải thiện).`,
          { type: 'faculty_graduation_warning', facultyName: facName }
        );
        if (sent) facultyPushes += 1;
      }

      if (transporter && leader.leaderEmail) {
        const rowsHtml = items
          .slice(0, 50)
          .map(
            (x, idx) =>
              `<tr><td>${idx + 1}</td><td>${escapeHtml(x.studentCode)}</td><td>${escapeHtml(x.studentName)}</td><td>${escapeHtml(x.studentClass)}</td><td>${x.passedCredits}/${x.totalCreditsRequired} TC</td><td>${x.cpa ?? '—'}</td><td>${x.failedCoursesCount} môn F</td><td>${escapeHtml(x.recommendations[0] || '')}</td></tr>`
          )
          .join('');
        const html = `<h3>Báo cáo Cảnh báo sớm Tình trạng học tập SV sắp ra trường — ${escapeHtml(facName)}</h3>
          <p>Tổng số SV cần chú ý: <strong>${items.length}</strong> (Nguy cơ cao: ${highCnt}, Cần lưu ý: ${attCnt}).</p>
          <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
            <tr><th>STT</th><th>MSSV</th><th>Họ tên</th><th>Lớp</th><th>Tín chỉ</th><th>CPA</th><th>Nợ F</th><th>Khuyến nghị</th></tr>
            ${rowsHtml}
          </table>`;
        try {
          await transporter.sendMail({
            from: `"Hệ thống Học vụ TUAF" <${senderUser}>`,
            to: leader.leaderEmail,
            subject: `[TUAF Cảnh báo Tốt nghiệp] ${facName} - ${items.length} SV cần lưu ý (${monthTag})`,
            html
          });
          facultyEmails += 1;
        } catch (_e) {}
      }
    }
  }

  return { studentPushes, gvcnNotified, facultyPushes, facultyEmails };
}

/**
 * Đánh giá trực tiếp cho 1 Sinh viên đang đăng nhập
 */
async function evaluateSingleStudentWarning(user) {
  if (!user || !user.tuafStudentId) return null;
  const pool = await getPool();
  const [programMeta, curriculumCourses, grades] = await Promise.all([
    tuafQueries.getStudentCurriculumSummary(pool, user.tuafStudentId),
    tuafQueries.getStudentCurriculum(pool, user.tuafStudentId),
    Grade.findAll({ where: { userId: user.id } })
  ]);

  const evalResult = evaluateStudentGraduationRisk({
    student: {
      studentCode: user.username,
      studentName: user.fullName,
      studentClass: programMeta?.className || user.className,
      facultyName: programMeta?.facultyName || user.department
    },
    programMeta: programMeta || {},
    curriculumCourses: curriculumCourses || [],
    grades: grades || []
  });

  // Lưu snapshot vào GraduationWarnings (không chặn phản hồi nếu lỗi ghi)
  await GraduationWarning.upsert({
    studentCode: evalResult.studentCode,
    studentUserId: user.id,
    studentName: evalResult.studentName,
    studentClass: evalResult.studentClass,
    idLop: programMeta?.classId || null,
    facultyName: evalResult.facultyName,
    cohort: evalResult.cohort,
    degreeType: evalResult.degreeType,
    degreeLabel: evalResult.degreeLabel,
    totalCreditsRequired: evalResult.totalCreditsRequired,
    passedCredits: evalResult.passedCredits,
    missingCredits: evalResult.missingCredits,
    progressPercent: evalResult.progressPercent,
    cpa: evalResult.cpa,
    failedCoursesCount: evalResult.failedCoursesCount,
    failedCoursesJson: evalResult.failedCourses,
    missingStandardsJson: evalResult.missingStandards,
    riskLevel: evalResult.riskLevel,
    recommendationsJson: evalResult.recommendations,
    evaluatedAt: new Date()
  }).catch(() => {});

  return evalResult;
}

/**
 * Đánh giá cảnh báo tốt nghiệp cho toàn bộ sinh viên trong 1 lớp chủ nhiệm (cho GVCN)
 */
async function evaluateClassGraduationWarnings(pool, idLop) {
  const classPayload = await tuafQueries.getHomeroomStudentsBasic(pool, idLop);
  const students = Array.isArray(classPayload) ? classPayload : (classPayload?.students || []);
  const fallbackClassName = !Array.isArray(classPayload) ? (classPayload?.className || '') : '';
  const activeStudents = students.filter((s) => Number(s.statusId) === 0);
  if (activeStudents.length === 0) {
    return {
      className: fallbackClassName,
      facultyName: '',
      degreeLabel: '',
      summary: { total: 0, highRisk: 0, attention: 0, safe: 0 },
      students: []
    };
  }

  // Khung CTĐT chung của lớp lấy từ SV đầu tiên
  const firstIdSv = activeStudents[0].ID_sv;
  const [programMeta, curriculumCourses] = await Promise.all([
    tuafQueries.getStudentCurriculumSummary(pool, firstIdSv),
    tuafQueries.getStudentCurriculum(pool, firstIdSv)
  ]);

  const results = [];
  for (const stu of activeStudents) {
    const rawGrades = await tuafQueries.getAllStudentGrades(pool, stu.ID_sv);
    const mappedGrades = (rawGrades || []).map((g) => ({
      courseCode: g.courseCode || g.Ky_hieu || '',
      courseName: g.courseName || g.Ten_mon || '',
      credits: Number(g.credits ?? g.So_tin_chi ?? g.So_hoc_trinh) || 0,
      letterGrade: g.letterGrade || g.Diem_chu || '',
      totalGrade4: g.totalGrade4 ?? g.grade4 ?? g.Diem_he4 ?? null
    }));

    const ev = evaluateStudentGraduationRisk({
      student: {
        studentCode: stu.studentCode,
        studentName: stu.studentName,
        studentClass: stu.studentClass || fallbackClassName || programMeta?.className || '',
        facultyName: programMeta?.facultyName || ''
      },
      programMeta: programMeta || {},
      curriculumCourses: curriculumCourses || [],
      grades: mappedGrades
    });
    results.push(ev);
  }

  const order = { high_risk: 0, attention: 1, safe: 2 };
  results.sort((a, b) => (order[a.riskLevel] ?? 2) - (order[b.riskLevel] ?? 2) || b.failedCoursesCount - a.failedCoursesCount);

  return {
    className: programMeta?.className || fallbackClassName || activeStudents[0].studentClass || '',
    facultyName: programMeta?.facultyName || '',
    degreeLabel: results[0]?.degreeLabel || '',
    summary: {
      total: results.length,
      highRisk: results.filter((r) => r.riskLevel === 'high_risk').length,
      attention: results.filter((r) => r.riskLevel === 'attention').length,
      safe: results.filter((r) => r.riskLevel === 'safe').length
    },
    students: results
  };
}

module.exports = {
  evaluateFourStandards,
  evaluateStudentGraduationRisk,
  dispatchGraduationWarnings,
  evaluateSingleStudentWarning,
  evaluateClassGraduationWarnings
};
