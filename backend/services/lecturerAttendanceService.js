/**
 * Dịch vụ nghiệp vụ Điểm danh Giảng viên:
 * - Tổng hợp ma trận điểm danh & lũy kế ngưỡng 20% theo lớp tín chỉ
 * - Xuất file Excel (.xlsx) danh sách lớp kèm cột điểm danh từng buổi
 * - Đẩy thông báo (Push Notification) đồng thời tới GVCN và chính Sinh viên bị điểm danh
 */
const { Op } = require('sequelize');
const User = require('../models/User');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const {
  computeStudentCumulativeAttendance,
  formatAttendanceCellCode,
  buildStudentAttendancePush,
  buildGvcnAttendancePush
} = require('../utils/attendanceThreshold');
const { buildSingleSheetXlsx } = require('../utils/xlsxBuilder');

/**
 * Xây dựng ma trận điểm danh & thống kê lũy kế cho toàn bộ sinh viên trong lớp học phần.
 */
function buildClassAttendanceMatrix({
  students = [],
  sessions = [],
  allRecords = [],
  totalCoursePeriods = 45
} = {}) {
  // Gom danh sách buổi học (ưu tiên từ sessions, bổ sung ngày có trong allRecords nếu chưa có session)
  const sessionMap = new Map();
  for (const s of sessions || []) {
    const key = `${s.date}|${s.scheduleId || ''}`;
    sessionMap.set(key, {
      id: s.id || key,
      date: s.date,
      scheduleId: s.scheduleId || null,
      periodText: s.periodText || '',
      sessionPeriods: Number(s.sessionPeriods) || 3
    });
  }
  for (const r of allRecords || []) {
    const key = `${r.date}|${r.scheduleId || ''}`;
    if (!sessionMap.has(key)) {
      sessionMap.set(key, {
        id: r.sessionId || key,
        date: r.date,
        scheduleId: r.scheduleId || null,
        periodText: '',
        sessionPeriods: Number(r.sessionPeriods) || 3
      });
    }
  }

  const orderedSessions = Array.from(sessionMap.values()).sort((a, b) =>
    String(a.date).localeCompare(String(b.date))
  );

  // Gom bản ghi điểm danh theo studentCode
  const recordsByStudent = new Map();
  for (const r of allRecords || []) {
    const code = String(r.studentCode || '').trim();
    if (!code) continue;
    if (!recordsByStudent.has(code)) recordsByStudent.set(code, []);
    recordsByStudent.get(code).push(r);
  }

  // Hợp nhất danh sách SV (ưu tiên danh sách lớp từ SQL Server, bổ sung SV đã từng điểm danh nếu thiếu)
  const studentList = [];
  const seenCodes = new Set();
  for (const st of students || []) {
    const code = String(st.studentCode || '').trim();
    if (!code || seenCodes.has(code)) continue;
    seenCodes.add(code);
    studentList.push({
      studentCode: code,
      studentName: st.studentName || '',
      studentClass: st.studentClass || ''
    });
  }
  for (const [code, recs] of recordsByStudent.entries()) {
    if (seenCodes.has(code)) continue;
    seenCodes.add(code);
    studentList.push({
      studentCode: code,
      studentName: recs[0]?.studentName || '',
      studentClass: recs[0]?.studentClass || ''
    });
  }

  let warningCount = 0;
  let criticalCount = 0;

  const rows = studentList.map((st, idx) => {
    const stRecords = recordsByStudent.get(st.studentCode) || [];
    const cumulative = computeStudentCumulativeAttendance(stRecords, totalCoursePeriods);
    if (cumulative.warningLevel === 'critical') criticalCount += 1;
    else if (cumulative.warningLevel === 'warning') warningCount += 1;

    const bySessionKey = new Map();
    for (const r of stRecords) {
      bySessionKey.set(`${r.date}|${r.scheduleId || ''}`, r);
      if (!bySessionKey.has(r.date)) bySessionKey.set(r.date, r);
    }

    const sessionCells = orderedSessions.map((sess) => {
      const rec = bySessionKey.get(`${sess.date}|${sess.scheduleId || ''}`) || bySessionKey.get(sess.date) || null;
      return {
        date: sess.date,
        code: formatAttendanceCellCode(rec),
        status: rec?.status || null,
        absentPeriods: rec?.absentPeriods || 0,
        latePeriods: rec?.latePeriods || 0
      };
    });

    return {
      stt: idx + 1,
      studentCode: st.studentCode,
      studentName: st.studentName,
      studentClass: st.studentClass,
      cumulative,
      sessionCells
    };
  });

  return {
    sessions: orderedSessions,
    totalCoursePeriods,
    summary: {
      totalStudents: rows.length,
      totalSessions: orderedSessions.length,
      warningCount,
      criticalCount
    },
    rows
  };
}

/**
 * Tạo Buffer file Excel (.xlsx) danh sách lớp học phần kèm ma trận điểm danh & cảnh báo ngưỡng 20%
 */
function exportClassAttendanceXlsx({
  classMeta = {},
  students = [],
  sessions = [],
  allRecords = [],
  totalCoursePeriods = 45,
  lecturerName = ''
} = {}) {
  const matrix = buildClassAttendanceMatrix({
    students,
    sessions,
    allRecords,
    totalCoursePeriods
  });

  const max20Periods = Math.floor((totalCoursePeriods * 20) / 100);
  const exportDateStr = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

  const sheetRows = [
    [`BẢNG ĐIỂM DANH LỚP HỌC PHẦN — ${classMeta.courseName || 'Học phần'}`],
    [
      `Lớp HP: ${classMeta.classCode || ''}`,
      `Mã HP: ${classMeta.courseCode || ''}`,
      `Tổng số tiết: ${totalCoursePeriods} tiết (Ngưỡng 20%: ${max20Periods} tiết)`,
      `Giảng viên: ${lecturerName || ''}`
    ],
    [
      `Ngày xuất: ${exportDateStr}`,
      `Sĩ số: ${matrix.summary.totalStudents} SV`,
      `Số buổi đã ĐD: ${matrix.summary.totalSessions}`,
      `Ký hiệu: P=Có mặt | V(nt)=Vắng KP | CP(nt)=Có phép | M(nt)=Muộn`
    ],
    [] // dòng trống ngăn cách
  ];

  const headerRowIndex = sheetRows.length; // index 4 (dòng 5 trong Excel)
  const sessionHeaders = matrix.sessions.map((s) => {
    const dmy = String(s.date || '').split('-').reverse().slice(0, 2).join('/');
    return `${dmy} (${s.sessionPeriods}t)`;
  });

  sheetRows.push([
    'STT',
    'Mã SV',
    'Họ và tên',
    'Lớp SH',
    ...sessionHeaders,
    'Vắng KP (tiết)',
    'Có phép (tiết)',
    'Muộn (tiết)',
    'Tổng nghỉ (tiết)',
    'Tỷ lệ (%)',
    'Cảnh báo 20%'
  ]);

  for (const r of matrix.rows) {
    const c = r.cumulative;
    const statusLabel =
      c.warningLevel === 'critical'
        ? 'CẤM THI (≥20%)'
        : c.warningLevel === 'warning'
        ? 'Sắp chạm 20%'
        : 'Bình thường';

    sheetRows.push([
      r.stt,
      r.studentCode,
      r.studentName,
      r.studentClass,
      ...r.sessionCells.map((cell) => cell.code),
      c.unexcusedPeriods,
      c.excusedPeriods,
      c.latePeriods,
      c.totalMissedPeriods,
      c.absencePercent,
      statusLabel
    ]);
  }

  const colWidths = [
    6,  // STT
    15, // Mã SV
    26, // Họ và tên
    16, // Lớp SH
    ...matrix.sessions.map(() => 12),
    14, // Vắng KP
    14, // Có phép
    12, // Muộn
    15, // Tổng nghỉ
    12, // Tỷ lệ %
    18  // Cảnh báo
  ];

  const buffer = buildSingleSheetXlsx({
    sheetName: 'DiemDanh',
    rows: sheetRows,
    headerRowIndex,
    colWidths
  });

  return { buffer, matrix };
}

/**
 * Helper đưa 1 thông báo Push vào bảng NotificationOutbox cho 1 userId (nếu có thiết bị)
 */
async function queuePushForUser({ userId, dedupeKey, title, body, data, deps = {} }) {
  if (!userId || !title || !body) return false;
  const DeviceTokenModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

  const devices = await DeviceTokenModel.findAll({
    where: { userId, isActive: true }
  });
  if (!devices || devices.length === 0) return false;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 2 * 24 * 3600 * 1000);
  await OutboxModel.findOrCreate({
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
  return true;
}

/**
 * Đẩy Push Notification đồng thời cho:
 * 1) Từng Sinh viên bị điểm danh bất thường (vắng / có phép / muộn) + cảnh báo ngưỡng 15%/20%
 * 2) Các Giáo viên chủ nhiệm có SV lớp mình vắng / muộn / chạm ngưỡng 20%
 */
async function dispatchAttendancePushNotifications({
  courseName,
  date,
  idLopTc,
  abnormalStudents = [],
  cumulativeByStudent = {},
  gvcnGroups = [],
  deps = {}
} = {}) {
  const UserModel = deps.User || User;
  let studentPushCount = 0;
  let gvcnPushCount = 0;

  // 1. Push cho từng sinh viên bị điểm danh bất thường
  const studentCodes = [...new Set(abnormalStudents.map((s) => String(s.studentCode || '').trim()).filter(Boolean))];
  if (studentCodes.length > 0 && UserModel?.findAll) {
    const studentUsers = await UserModel.findAll({
      where: {
        role: 'student',
        username: { [Op.in]: studentCodes }
      }
    });
    const userByCode = new Map();
    for (const u of studentUsers || []) {
      userByCode.set(String(u.username || '').trim().toUpperCase(), u);
    }

    for (const s of abnormalStudents) {
      const codeKey = String(s.studentCode || '').trim().toUpperCase();
      const stuUser = userByCode.get(codeKey);
      if (!stuUser) continue;

      const cumulative = cumulativeByStudent[s.studentCode] || null;
      const msg = buildStudentAttendancePush({
        courseName,
        date,
        status: s.status,
        absentPeriods: s.absentPeriods || 0,
        latePeriods: s.latePeriods || 0,
        cumulative
      });

      const ok = await queuePushForUser({
        userId: stuUser.id,
        dedupeKey: `stu_att:${idLopTc || 'cls'}:${date}:${codeKey}:${s.status}:${s.absentPeriods || 0}:${s.latePeriods || 0}`,
        title: msg.title,
        body: msg.body,
        data: {
          type: 'student_attendance',
          idLopTc,
          date,
          courseName,
          status: s.status,
          warningLevel: cumulative?.warningLevel || 'normal'
        },
        deps
      });
      if (ok) studentPushCount += 1;
    }
  }

  // 2. Push cho các GVCN
  for (const g of gvcnGroups || []) {
    if (!g.homeroomTeacherUserId) continue;
    const msg = buildGvcnAttendancePush({
      homeroomClass: g.homeroomClass,
      courseName,
      date,
      absentCount: g.absentCount || 0,
      lateCount: g.lateCount || 0,
      excusedCount: g.excusedCount || 0,
      criticalCount: g.criticalCount || 0,
      warningCount: g.warningCount || 0
    });

    const ok = await queuePushForUser({
      userId: g.homeroomTeacherUserId,
      dedupeKey: `gvcn_att:${g.homeroomClass}:${idLopTc || 'cls'}:${date}:${g.absentCount}:${g.excusedCount}:${g.lateCount}`,
      title: msg.title,
      body: msg.body,
      data: {
        type: 'homeroom_attendance',
        homeroomClass: g.homeroomClass,
        idLopTc,
        date,
        courseName
      },
      deps
    });
    if (ok) gvcnPushCount += 1;
  }

  return { studentPushCount, gvcnPushCount };
}

module.exports = {
  buildClassAttendanceMatrix,
  exportClassAttendanceXlsx,
  dispatchAttendancePushNotifications
};
