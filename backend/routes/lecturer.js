const express = require('express');
const router = express.Router();
const { Op } = require('sequelize');
const authMiddleware = require('../middleware/auth');
const Schedule = require('../models/Schedule');
const Attendance = require('../models/Attendance');
const AttendanceSession = require('../models/AttendanceSession');
const StudentAttendance = require('../models/StudentAttendance');
const HomeroomNotification = require('../models/HomeroomNotification');
const User = require('../models/User');
const tuafQueries = require('../services/tuafQueries');
const financeReader = require('../services/financeReader');
const { getPool, sql } = require('../services/namvietConnector');
const {
  parseSessionPeriodCount,
  resolveCourseTotalPeriods,
  normalizeRecordPeriods,
  computeStudentCumulativeAttendance
} = require('../utils/attendanceThreshold');
const {
  buildClassAttendanceMatrix,
  exportClassAttendanceXlsx,
  dispatchAttendancePushNotifications
} = require('../services/lecturerAttendanceService');
const {
  createLecturerAccess,
  isValidStudentCode,
  resolveLecturerIdCb: resolveIdCb
} = require('../middleware/requireHomeroom');

const { requireLecturer, requireHomeroomOf, requireTeachingClass } = createLecturerAccess({ getPool, tuafQueries });

/**
 * Helper lấy idCb của giảng viên (chỉ gọi khi user.role === 'lecturer')
 */
function resolveLecturerIdCb(pool, user) {
  return resolveIdCb(pool, user, tuafQueries.findLecturerId);
}

/**
 * Điều kiện lọc thông báo điểm danh thuộc về GVCN đang đăng nhập
 * (theo user id, ID_cb và tên/mã các lớp đang chủ nhiệm hiện tại).
 */
async function buildHomeroomAlertScope(pool, user) {
  const idCb = await resolveLecturerIdCb(pool, user);
  const homeroomClassNames = [];
  if (idCb) {
    const classes = await tuafQueries.getHomeroomClasses(pool, idCb);
    for (const c of classes) {
      if (c.className) {
        homeroomClassNames.push(c.className);
        homeroomClassNames.push(c.className.replace(/\s+/g, ''));
      }
      if (c.classCode) {
        homeroomClassNames.push(c.classCode);
        homeroomClassNames.push(c.classCode.replace(/\s+/g, ''));
      }
    }
  }

  const conditions = [{ homeroomTeacherId: user.id }];
  if (idCb) conditions.push({ tuafLecturerId: String(idCb) });
  if (homeroomClassNames.length > 0) {
    conditions.push({ homeroomClass: { [Op.in]: [...new Set(homeroomClassNames)] } });
  }
  return conditions;
}

/**
 * @route   GET /api/lecturer/classes
 * @desc    Lấy danh sách các lớp mà Giảng viên đang phụ trách (trích xuất từ lịch dạy)
 * @access  Private (JWT, role=lecturer)
 */
router.get('/classes', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'lecturer') {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Giảng viên!' });
    }

    const schedules = await Schedule.findAll({
      where: { userId: req.user.id },
      order: [['schoolYear', 'DESC'], ['semester', 'DESC'], ['courseName', 'ASC']]
    });

    // Nhóm theo courseName + classCode
    const classMap = {};
    for (const s of schedules) {
      const key = `${s.courseName}|${s.classCode}|${s.semester}|${s.schoolYear}`;
      if (!classMap[key]) {
        classMap[key] = {
          scheduleId: s.id,
          courseName: s.courseName,
          classCode: s.classCode,
          idLopTc: s.idLopTc || null,
          credits: s.credits || 0,
          semester: s.semester,
          schoolYear: s.schoolYear,
          room: s.room,
          schedules: []
        };
      }
      classMap[key].schedules.push({
        scheduleId: s.id,
        idLopTc: s.idLopTc || null,
        dayOfWeek: s.dayOfWeek,
        studyTime: s.studyTime,
        periodText: s.periodText,
        room: s.room,
        batch: s.batch
      });
      if (!classMap[key].idLopTc && s.idLopTc) {
        classMap[key].idLopTc = s.idLopTc;
      }
    }

    const classes = Object.values(classMap);

    res.json({
      success: true,
      data: classes,
      totalClasses: classes.length,
      lastSyncedAt: req.user.lastSyncedAt
    });
  } catch (error) {
    console.error('❌ [API /lecturer/classes] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải danh sách lớp!', error: error.message });
  }
});

/**
 * @route   GET /api/lecturer/classes/:idLopTc/students
 * @desc    Lấy danh sách sinh viên đăng ký lớp tín chỉ từ SQL Server
 * @access  Private (JWT, role=lecturer)
 */
router.get('/classes/:idLopTc/students', authMiddleware, requireTeachingClass, async (req, res) => {
  try {
    const { pool, idLopTc } = req.teaching;
    const students = await tuafQueries.getClassStudents(pool, idLopTc);

    res.json({
      success: true,
      idLopTc,
      totalStudents: students.length,
      data: students
    });
  } catch (error) {
    console.error('❌ [API /lecturer/classes/:idLopTc/students] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải danh sách sinh viên lớp!' });
  }
});

/**
 * @route   GET /api/lecturer/exams/candidates
 * @desc    Lấy danh sách thí sinh của 1 ca thi (theo phòng thi ID_dot_thi_phong hoặc theo lớp tín chỉ ID_lop_tc)
 * @access  Private (JWT, role=lecturer)
 */
router.get('/exams/candidates', authMiddleware, requireLecturer, async (req, res) => {
  try {
    const pool = await getPool();
    const idCb = await resolveLecturerIdCb(pool, req.user);
    if (!idCb && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Bạn chưa được phân quyền giảng viên trong hệ thống!' });
    }

    const idDotThiPhong = req.query.idDotThiPhong ? parseInt(req.query.idDotThiPhong, 10) : null;
    const idLopTc = req.query.idLopTc || req.query.classCode ? parseInt(req.query.idLopTc || req.query.classCode, 10) : null;

    if (!idDotThiPhong && !idLopTc) {
      return res.status(400).json({ success: false, message: 'Thiếu idDotThiPhong hoặc idLopTc!' });
    }

    // Kiểm tra quyền: admin hoặc giảng viên có thẩm quyền đối với ca thi này
    if (req.user.role !== 'admin') {
      const isAuth = await tuafQueries.isAuthorizedForExamRoom(pool, idCb, idDotThiPhong, idLopTc);
      if (!isAuth) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền xem danh sách sinh viên ca thi này!' });
      }
    }

    let candidates = [];
    let source = 'room';

    // 1. Ưu tiên lấy theo phòng thi
    if (idDotThiPhong && idDotThiPhong > 0) {
      candidates = await tuafQueries.getExamRoomCandidates(pool, idDotThiPhong);
    }

    // 2. Fallback: Nếu phòng thi chưa xếp danh sách thí sinh hoặc không có idDotThiPhong, lấy theo lớp tín chỉ
    if (candidates.length === 0 && idLopTc && idLopTc > 0) {
      source = 'class';
      const classStudents = await tuafQueries.getClassStudents(pool, idLopTc);
      candidates = classStudents.map((st, idx) => ({
        sbd: String(idx + 1).padStart(3, '0'),
        studentCode: st.studentCode,
        studentName: st.studentName,
        studentClass: st.studentClass,
        dob: st.dob,
        note: null
      }));
    }

    res.json({
      success: true,
      source,
      idDotThiPhong,
      idLopTc,
      totalStudents: candidates.length,
      data: candidates
    });
  } catch (error) {
    console.error('❌ [API /lecturer/exams/candidates] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải danh sách thí sinh ca thi!' });
  }
});

/**
 * @route   GET /api/lecturer/attendance
 * @desc    Lấy dữ liệu điểm danh đã lưu của 1 buổi học kèm lũy kế % nghỉ (ngưỡng 20%) của từng SV
 * @access  Private (JWT, role=lecturer)
 */
router.get('/attendance', authMiddleware, async (req, res) => {
  try {
    const { scheduleId, date } = req.query;
    if (!scheduleId || !date) {
      return res.status(400).json({ success: false, message: 'Thiếu scheduleId hoặc date!' });
    }

    const schedule = await Schedule.findByPk(scheduleId);
    const idLopTc = req.query.idLopTc
      ? parseInt(req.query.idLopTc, 10)
      : (schedule?.idLopTc ? parseInt(schedule.idLopTc, 10) : null);

    let totalCoursePeriods = resolveCourseTotalPeriods({ credits: schedule?.credits || 3 });
    if (idLopTc && Number.isInteger(idLopTc) && idLopTc > 0) {
      try {
        const pool = await getPool();
        const meta = await tuafQueries.getClassCourseMetadata(pool, idLopTc);
        if (meta) totalCoursePeriods = resolveCourseTotalPeriods(meta);
      } catch (e) {
        // fallback by credits
      }
    }

    const [session, attendanceRecords] = await Promise.all([
      AttendanceSession.findOne({ where: { scheduleId, date } }),
      StudentAttendance.findAll({
        where: { scheduleId, date },
        order: [['studentClass', 'ASC'], ['studentCode', 'ASC']]
      })
    ]);

    const sessionPeriods = session?.sessionPeriods || parseSessionPeriodCount(schedule?.periodText, 3);
    const effectiveTotalPeriods = session?.totalCoursePeriods || totalCoursePeriods;

    // Tính lũy kế % nghỉ cho từng SV trên toàn bộ các buổi đã điểm danh của lớp học phần này
    const allClassWhere = idLopTc ? { idLopTc } : { scheduleId };
    const allClassRecords = await StudentAttendance.findAll({ where: allClassWhere });
    const byStudent = new Map();
    for (const r of allClassRecords) {
      if (!byStudent.has(r.studentCode)) byStudent.set(r.studentCode, []);
      byStudent.get(r.studentCode).push(r);
    }
    const cumulativeByStudent = {};
    for (const [stuCode, recs] of byStudent.entries()) {
      cumulativeByStudent[stuCode] = computeStudentCumulativeAttendance(recs, effectiveTotalPeriods);
    }

    res.json({
      success: true,
      scheduleId,
      idLopTc,
      date,
      sessionPeriods,
      totalCoursePeriods: effectiveTotalPeriods,
      lateDefaultPeriods: session?.lateDefaultPeriods ?? 1,
      session: session || null,
      totalRecords: attendanceRecords.length,
      data: attendanceRecords,
      cumulativeByStudent
    });
  } catch (error) {
    console.error('❌ [API GET /lecturer/attendance] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải bảng điểm danh!', error: error.message });
  }
});

/**
 * @route   POST /api/lecturer/attendance
 * @desc    Lưu điểm danh SV vào bảng riêng (AttendanceSessions + StudentAttendances),
 *          tính ngưỡng 20% theo tiết nghỉ (gồm cả vắng có phép & tiết muộn nếu GV tính),
 *          và TỰ ĐỘNG GỬI THÔNG BÁO (In-App + Push) tới GVCN VÀ chính SV bị điểm danh.
 * @access  Private (JWT, role=lecturer)
 */
router.post('/attendance', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'lecturer' && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Giảng viên!' });
    }

    const {
      scheduleId,
      idLopTc: bodyIdLopTc,
      date,
      classCode,
      courseName,
      periodText: bodyPeriodText,
      sessionPeriods: bodySessionPeriods,
      lateDefaultPeriods: bodyLateDefault,
      records
    } = req.body;

    if (!scheduleId || !date || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ success: false, message: 'Dữ liệu điểm danh không hợp lệ!' });
    }

    const schedule = await Schedule.findByPk(scheduleId);
    const resolvedIdLopTc = bodyIdLopTc
      ? parseInt(bodyIdLopTc, 10)
      : (schedule?.idLopTc ? parseInt(schedule.idLopTc, 10) : null);
    const resolvedCourseName = courseName || schedule?.courseName || 'Học phần';
    const resolvedClassCode = classCode || schedule?.classCode || '';
    const resolvedPeriodText = bodyPeriodText || schedule?.periodText || '';
    const sessionPeriods =
      bodySessionPeriods != null && parseInt(bodySessionPeriods, 10) > 0
        ? Math.min(12, parseInt(bodySessionPeriods, 10))
        : parseSessionPeriodCount(resolvedPeriodText, 3);
    const lateDefaultPeriods =
      bodyLateDefault != null && parseInt(bodyLateDefault, 10) >= 0
        ? Math.min(sessionPeriods, parseInt(bodyLateDefault, 10))
        : 1;

    // Tra tổng số tiết học phần từ SQL Server (fallback theo credits)
    let totalCoursePeriods = resolveCourseTotalPeriods({ credits: schedule?.credits || 3 });
    let pool = null;
    try {
      pool = await getPool();
      if (resolvedIdLopTc && Number.isInteger(resolvedIdLopTc) && resolvedIdLopTc > 0) {
        const meta = await tuafQueries.getClassCourseMetadata(pool, resolvedIdLopTc);
        if (meta) totalCoursePeriods = resolveCourseTotalPeriods(meta);
      }
    } catch (poolErr) {
      console.warn('⚠️ [Attendance] Không thể tra cứu metadata từ SQL Server:', poolErr.message);
    }

    // 1. Chuẩn hóa từng bản ghi theo số tiết nghỉ / tiết đi muộn
    const normalizedItems = records.map((item) => {
      const norm = normalizeRecordPeriods(item, sessionPeriods, lateDefaultPeriods);
      return {
        studentCode: String(item.studentCode || '').trim(),
        studentName: item.studentName || '',
        studentClass: item.studentClass || '',
        note: item.note || '',
        ...norm
      };
    }).filter((x) => Boolean(x.studentCode));

    const presentCount = normalizedItems.filter((r) => r.status === 'present').length;
    const absentCount = normalizedItems.filter((r) => r.status === 'absent').length;
    const excusedCount = normalizedItems.filter((r) => r.status === 'excused').length;
    const lateCount = normalizedItems.filter((r) => r.status === 'late').length;

    // 2. Lưu/Cập nhật phiên điểm danh vào bảng riêng AttendanceSessions
    const [sessionRow] = await AttendanceSession.upsert({
      scheduleId,
      idLopTc: resolvedIdLopTc,
      classCode: resolvedClassCode,
      courseName: resolvedCourseName,
      date,
      periodText: resolvedPeriodText,
      sessionPeriods,
      totalCoursePeriods,
      lateDefaultPeriods,
      lecturerId: req.user.id,
      lecturerName: req.user.fullName || req.user.username,
      totalStudents: normalizedItems.length,
      presentCount,
      absentCount,
      excusedCount,
      lateCount
    });
    const sessionRecord =
      sessionRow || (await AttendanceSession.findOne({ where: { scheduleId, date } }));

    // 3. Lưu/Cập nhật từng bản ghi chi tiết điểm danh sinh viên vào StudentAttendances
    const savedRecords = [];
    for (const item of normalizedItems) {
      const [record] = await StudentAttendance.upsert({
        scheduleId,
        sessionId: sessionRecord?.id || null,
        idLopTc: resolvedIdLopTc,
        date,
        classCode: resolvedClassCode,
        courseName: resolvedCourseName,
        studentCode: item.studentCode,
        studentName: item.studentName,
        studentClass: item.studentClass,
        status: item.status,
        sessionPeriods: item.sessionPeriods,
        absentPeriods: item.absentPeriods,
        latePeriods: item.latePeriods,
        note: item.note,
        lecturerId: req.user.id
      });
      savedRecords.push(record);
    }

    // 4. Tính lại lũy kế chuyên cần & ngưỡng cảnh báo 15% / 20% cho toàn bộ SV trong lớp học phần
    const allClassRecords = await StudentAttendance.findAll({
      where: resolvedIdLopTc ? { idLopTc: resolvedIdLopTc } : { scheduleId }
    });
    const byStudentRecs = new Map();
    for (const r of allClassRecords) {
      if (!byStudentRecs.has(r.studentCode)) byStudentRecs.set(r.studentCode, []);
      byStudentRecs.get(r.studentCode).push(r);
    }
    const cumulativeByStudent = {};
    const warningStudents = [];
    for (const item of normalizedItems) {
      const cum = computeStudentCumulativeAttendance(
        byStudentRecs.get(item.studentCode) || [],
        totalCoursePeriods
      );
      cumulativeByStudent[item.studentCode] = cum;
      if (cum.warningLevel === 'warning' || cum.warningLevel === 'critical') {
        warningStudents.push({
          studentCode: item.studentCode,
          studentName: item.studentName,
          studentClass: item.studentClass,
          ...cum
        });
      }
    }

    if (sessionRecord && typeof sessionRecord.update === 'function') {
      await sessionRecord.update({ warningCount: warningStudents.length }).catch(() => {});
    }

    // 5. TỰ ĐỘNG THÔNG BÁO CHO GVCN & CHÍNH SINH VIÊN BỊ ĐIỂM DANH (VẮNG / CÓ PHÉP / ĐI MUỘN)
    const abnormalStudents = normalizedItems.filter((r) => ['absent', 'late', 'excused'].includes(r.status));
    const gvcnGroupsForPush = [];
    let pushSummary = { studentPushCount: 0, gvcnPushCount: 0 };

    if (abnormalStudents.length > 0) {
      try {
        if (!pool) pool = await getPool();
        const studentCodes = abnormalStudents.map((s) => s.studentCode).filter(Boolean);
        const studentInfoMap = new Map();

        if (studentCodes.length > 0 && pool) {
          const safeCodes = studentCodes.filter((c) => /^[A-Za-z0-9._-]+$/.test(c));
          if (safeCodes.length > 0) {
            const reqSql = pool.request();
            const placeholders = safeCodes.map((c, idx) => {
              const pName = `sc${idx}`;
              reqSql.input(pName, sql.NVarChar(50), c);
              return `@${pName}`;
            });
            const stuClassRes = await reqSql.query(`
              SELECT
                sv.Ma_sv,
                l.ID_lop AS idLop,
                COALESCE(l.Ten_lop, l.Ma_lop, '') AS homeroomClassName,
                gv.Id_cb AS gvcnIdCb
              FROM STU_HoSoSinhVien sv
              LEFT JOIN (
                SELECT dsl.ID_sv, MAX(dsl.ID_lop) AS ID_lop
                FROM STU_DanhSach dsl
                WHERE ISNULL(dsl.Trang_thai, 0) = 0
                GROUP BY dsl.ID_sv
              ) dsl ON sv.ID_sv = dsl.ID_sv
              LEFT JOIN STU_Lop l ON dsl.ID_lop = l.ID_lop
              LEFT JOIN STU_GiaoVienChuNghiem gv ON l.ID_lop = gv.ID_lop
              WHERE sv.Ma_sv IN (${placeholders.join(',')})
              ORDER BY gv.Nam_hoc DESC
            `);

            for (const row of stuClassRes.recordset || []) {
              if (!studentInfoMap.has(row.Ma_sv)) {
                studentInfoMap.set(row.Ma_sv, row);
              }
            }
          }
        }

        // Nhóm SV bất thường theo lớp sinh hoạt thực tế kèm thông tin lũy kế %
        const byClass = {};
        for (const s of abnormalStudents) {
          const info = studentInfoMap.get(s.studentCode);
          const cls = (info?.homeroomClassName || s.studentClass || 'Chưa rõ').trim();
          const cum = cumulativeByStudent[s.studentCode] || null;
          if (!byClass[cls]) {
            byClass[cls] = {
              gvcnIdCb: info?.gvcnIdCb,
              students: []
            };
          }
          byClass[cls].students.push({
            ...s,
            studentClass: cls,
            totalMissedPeriods: cum?.totalMissedPeriods ?? s.countedMissedPeriods,
            totalCoursePeriods: cum?.totalCoursePeriods ?? totalCoursePeriods,
            absencePercent: cum?.absencePercent ?? 0,
            warningLevel: cum?.warningLevel || 'normal'
          });
        }

        for (const [homeroomClass, group] of Object.entries(byClass)) {
          const studentsList = group.students;
          const clsAbsent = studentsList.filter((s) => s.status === 'absent').length;
          const clsLate = studentsList.filter((s) => s.status === 'late').length;
          const clsExcused = studentsList.filter((s) => s.status === 'excused').length;
          const clsCritical = studentsList.filter((s) => s.warningLevel === 'critical').length;
          const clsWarning = studentsList.filter((s) => s.warningLevel === 'warning').length;

          let tuafGvcnId = group.gvcnIdCb ? String(group.gvcnIdCb) : null;
          let homeroomTeacherUserId = null;

          if (!tuafGvcnId && homeroomClass !== 'Chưa rõ' && pool) {
            const gvcnRes = await pool.request()
              .input('homeroomClass', sql.NVarChar(100), homeroomClass)
              .query(`
                SELECT TOP 1 gv.Id_cb
                FROM STU_GiaoVienChuNghiem gv
                JOIN STU_Lop l ON gv.ID_lop = l.ID_lop
                WHERE l.Ten_lop = @homeroomClass
                   OR l.Ma_lop = @homeroomClass
                   OR REPLACE(l.Ten_lop, ' ', '') = REPLACE(@homeroomClass, ' ', '')
                ORDER BY gv.Nam_hoc DESC
              `);

            if (gvcnRes.recordset.length > 0) {
              tuafGvcnId = String(gvcnRes.recordset[0].Id_cb);
            }
          }

          if (tuafGvcnId) {
            const gvcnUser = await User.findOne({
              where: {
                role: { [Op.in]: ['lecturer', 'inspector'] },
                tuafStudentId: { [Op.iLike]: tuafGvcnId }
              }
            });
            if (gvcnUser) homeroomTeacherUserId = gvcnUser.id;
          }

          await HomeroomNotification.create({
            homeroomClass,
            homeroomTeacherId: homeroomTeacherUserId,
            tuafLecturerId: tuafGvcnId,
            scheduleId,
            courseName: resolvedCourseName,
            sessionDate: date,
            periodText: resolvedPeriodText,
            room: schedule?.room || '',
            courseTeacherName: req.user.fullName || req.user.username,
            absentCount: clsAbsent,
            lateCount: clsLate,
            excusedCount: clsExcused,
            studentDetails: JSON.stringify(studentsList),
            isRead: false
          });

          gvcnGroupsForPush.push({
            homeroomClass,
            homeroomTeacherUserId,
            absentCount: clsAbsent,
            lateCount: clsLate,
            excusedCount: clsExcused,
            criticalCount: clsCritical,
            warningCount: clsWarning
          });
        }

        // Bắn Push đồng thời cho GVCN + từng SV bị điểm danh
        pushSummary = await dispatchAttendancePushNotifications({
          courseName: resolvedCourseName,
          date,
          idLopTc: resolvedIdLopTc,
          abnormalStudents,
          cumulativeByStudent,
          gvcnGroups: gvcnGroupsForPush
        });
      } catch (notifErr) {
        console.error('⚠️ [Attendance Notification Warning]:', notifErr.message);
      }
    }

    res.json({
      success: true,
      message: 'Lưu điểm danh thành công!',
      sessionId: sessionRecord?.id || null,
      sessionPeriods,
      totalCoursePeriods,
      totalSaved: savedRecords.length,
      abnormalCount: abnormalStudents.length,
      warningCount: warningStudents.length,
      warningStudents,
      cumulativeByStudent,
      notifications: {
        gvcnClassesNotified: gvcnGroupsForPush.length,
        gvcnPushCount: pushSummary.gvcnPushCount,
        studentPushCount: pushSummary.studentPushCount
      }
    });
  } catch (error) {
    console.error('❌ [API POST /lecturer/attendance] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Lỗi lưu bảng điểm danh!', error: error.message });
  }
});

/**
 * @route   GET /api/lecturer/classes/:idLopTc/attendance/summary
 * @desc    Xem ma trận tổng hợp điểm danh & danh sách SV chạm ngưỡng 15%/20% của cả lớp học phần
 * @access  Private (JWT, role=lecturer, phụ trách lớp)
 */
router.get('/classes/:idLopTc/attendance/summary', authMiddleware, requireTeachingClass, async (req, res) => {
  try {
    const { pool, idLopTc } = req.teaching;
    const [students, classMeta, sessions, allRecords] = await Promise.all([
      tuafQueries.getClassStudents(pool, idLopTc),
      tuafQueries.getClassCourseMetadata(pool, idLopTc),
      AttendanceSession.findAll({
        where: { idLopTc },
        order: [['date', 'ASC']]
      }),
      StudentAttendance.findAll({
        where: { idLopTc },
        order: [['date', 'ASC'], ['studentCode', 'ASC']]
      })
    ]);

    const totalCoursePeriods = resolveCourseTotalPeriods(classMeta || {});
    const matrix = buildClassAttendanceMatrix({
      students,
      sessions,
      allRecords,
      totalCoursePeriods
    });

    res.json({
      success: true,
      idLopTc,
      classMeta: classMeta || { idLopTc },
      ...matrix
    });
  } catch (error) {
    console.error('❌ [API /lecturer/classes/:idLopTc/attendance/summary] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải tổng hợp điểm danh lớp!' });
  }
});

/**
 * @route   GET /api/lecturer/classes/:idLopTc/attendance/export
 * @desc    Xuất danh sách lớp giảng dạy kèm toàn bộ thông tin điểm danh & cảnh báo 20% ra Excel (.xlsx)
 * @access  Private (JWT, role=lecturer, phụ trách lớp)
 */
router.get('/classes/:idLopTc/attendance/export', authMiddleware, requireTeachingClass, async (req, res) => {
  try {
    const { pool, idLopTc } = req.teaching;
    const [students, classMeta, sessions, allRecords] = await Promise.all([
      tuafQueries.getClassStudents(pool, idLopTc),
      tuafQueries.getClassCourseMetadata(pool, idLopTc),
      AttendanceSession.findAll({
        where: { idLopTc },
        order: [['date', 'ASC']]
      }),
      StudentAttendance.findAll({
        where: { idLopTc },
        order: [['date', 'ASC'], ['studentCode', 'ASC']]
      })
    ]);

    const totalCoursePeriods = resolveCourseTotalPeriods(classMeta || {});
    const { buffer } = exportClassAttendanceXlsx({
      classMeta: classMeta || { idLopTc, classCode: `Lop_${idLopTc}`, courseName: 'Học phần' },
      students,
      sessions,
      allRecords,
      totalCoursePeriods,
      lecturerName: req.user.fullName || req.user.username
    });

    const safeCode = String(classMeta?.courseCode || idLopTc).replace(/[^A-Za-z0-9_-]/g, '');
    const fileName = `DiemDanh_${safeCode}_${idLopTc}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    return res.send(buffer);
  } catch (error) {
    console.error('❌ [API /lecturer/classes/:idLopTc/attendance/export] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể xuất file Excel điểm danh lớp!' });
  }
});

// ══════════════════════════════════════════════════════
// TAB GIÁO VIÊN CHỦ NHIỆM (GVCN / CỐ VẤN HỌC TẬP)
// ══════════════════════════════════════════════════════

/**
 * @route   GET /api/lecturer/homeroom/classes
 * @desc    Lấy danh sách các lớp mà Giảng viên làm Chủ nhiệm (GVCN)
 * @access  Private (JWT, role=lecturer)
 */
router.get('/homeroom/classes', authMiddleware, requireLecturer, async (req, res) => {
  try {
    const pool = await getPool();
    const idCb = await resolveLecturerIdCb(pool, req.user);

    if (!idCb) {
      return res.json({
        success: true,
        data: [],
        message: 'Không tìm thấy hồ sơ cán bộ trên hệ thống đào tạo!'
      });
    }

    const { schoolYear } = req.query;
    const homeroomClasses = await tuafQueries.getHomeroomClasses(pool, idCb, schoolYear);

    res.json({
      success: true,
      data: homeroomClasses,
      totalClasses: homeroomClasses.length
    });
  } catch (error) {
    console.error('❌ [API /lecturer/homeroom/classes] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải danh sách lớp chủ nhiệm!' });
  }
});

/**
 * @route   GET /api/lecturer/homeroom/:idLop/course-registration
 * @desc    Theo dõi đăng ký học (tín chỉ, cảnh báo thiếu môn kế hoạch)
 * @access  Private (JWT, role=lecturer)
 */
router.get('/homeroom/:idLop/course-registration', authMiddleware, requireHomeroomOf, async (req, res) => {
  try {
    const { pool, idLop } = req.homeroom;
    const hocKy = parseInt(req.query.semester) || 1;
    const namHoc = req.query.schoolYear || '2026-2027';

    const result = await tuafQueries.getHomeroomStudentsRegistration(pool, idLop, hocKy, namHoc);

    // Tính toán tóm tắt
    const students = result.students || [];
    const activeStudents = students.filter(s => s.statusId === 0);
    const leaveStudents = students.filter(s => s.statusId === 2);
    const reservedStudents = students.filter(s => s.statusId === 1);
    const warningCount = activeStudents.filter(s => s.hasWarning).length;
    const normalCount = activeStudents.length - warningCount;
    const avgCredits = activeStudents.length > 0
      ? Math.round((activeStudents.reduce((sum, s) => sum + s.totalCredits, 0) / activeStudents.length) * 10) / 10
      : 0;

    res.json({
      success: true,
      data: {
        className: result.className,
        classCode: result.classCode,
        plannedCourses: result.plannedCourses || [],
        summary: {
          totalStudents: students.length,
          activeCount: activeStudents.length,
          leaveCount: leaveStudents.length,
          reservedCount: reservedStudents.length,
          warningCount,
          normalCount,
          avgCredits,
          averageCredits: avgCredits
        },
        students
      }
    });
  } catch (error) {
    console.error('❌ [API /lecturer/homeroom/:idLop/course-registration] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải dữ liệu đăng ký học!' });
  }
});

/**
 * @route   GET /api/lecturer/homeroom/:idLop/tuition
 * @desc    Theo dõi học phí lớp chủ nhiệm (nợ, không nợ, thừa tiền) — tổng toàn khóa, đọc trực tiếp
 *          SQL Server và tính bằng cùng bộ tính với màn hình Học phí của sinh viên
 * @access  Private (JWT, role=lecturer, GVCN hiện tại của lớp)
 */
router.get('/homeroom/:idLop/tuition', authMiddleware, requireHomeroomOf, async (req, res) => {
  try {
    const { pool, idLop } = req.homeroom;
    const result = await financeReader.getClassFinanceView(pool, idLop);

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('❌ [API /lecturer/homeroom/:idLop/tuition] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải dữ liệu học phí!' });
  }
});

/**
 * @route   GET /api/lecturer/homeroom/:idLop/students/:studentCode/tuition
 * @desc    Chi tiết học phí từng kỳ + biên lai của 1 sinh viên thuộc lớp chủ nhiệm
 *          (cùng dữ liệu/cách tính với /api/finance/all của sinh viên)
 * @access  Private (JWT, role=lecturer, GVCN hiện tại của lớp, SV phải thuộc lớp)
 */
router.get('/homeroom/:idLop/students/:studentCode/tuition', authMiddleware, requireHomeroomOf, async (req, res) => {
  try {
    const { pool, idLop } = req.homeroom;
    const studentCode = String(req.params.studentCode || '').trim();
    if (!isValidStudentCode(studentCode)) {
      return res.status(400).json({ success: false, message: 'Mã sinh viên không hợp lệ!' });
    }

    const student = await tuafQueries.findStudentInClass(pool, idLop, studentCode);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy sinh viên trong lớp chủ nhiệm!' });
    }

    const { data, summary } = await financeReader.getStudentFinanceView(pool, student.ID_sv);
    console.log(`👀 [GVCN-TUITION] ${req.user.username} xem ${student.studentCode} lớp ${idLop}`);

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        student: {
          studentCode: (student.studentCode || '').trim(),
          studentName: (student.studentName || '').trim(),
          studentClass: (student.studentClass || '').trim(),
          statusId: student.statusId,
          statusName: student.statusName,
          phone: (student.phone || '').trim(),
          email: (student.email || '').trim()
        },
        data,
        summary,
        updatedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('❌ [API /lecturer/homeroom/:idLop/students/:studentCode/tuition] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải chi tiết học phí sinh viên!' });
  }
});

/**
 * @route   GET /api/lecturer/homeroom/alerts
 * @desc    Lấy danh sách thông báo điểm danh từ GV học phần gửi cho GVCN
 * @access  Private (JWT, role=lecturer)
 */
router.get('/homeroom/alerts', authMiddleware, requireLecturer, async (req, res) => {
  try {
    const pool = await getPool();
    const where = { [Op.or]: await buildHomeroomAlertScope(pool, req.user) };

    const alerts = await HomeroomNotification.findAll({
      where,
      order: [['sessionDate', 'DESC'], ['createdAt', 'DESC']],
      limit: 50
    });

    const unreadCount = alerts.filter(a => !a.isRead).length;

    const formattedAlerts = alerts.map(a => {
      const plain = a.toJSON ? a.toJSON() : a;
      let students = [];
      try {
        students = typeof plain.studentDetails === 'string'
          ? JSON.parse(plain.studentDetails)
          : (plain.studentDetails || []);
      } catch (e) {
        students = [];
      }

      return {
        ...plain,
        lecturerName: plain.courseTeacherName || plain.lecturerName || '',
        className: plain.homeroomClass || plain.className || '',
        abnormalStudents: students,
        studentDetails: plain.studentDetails
      };
    });

    res.json({
      success: true,
      unreadCount,
      totalAlerts: alerts.length,
      data: formattedAlerts
    });
  } catch (error) {
    console.error('❌ [API /lecturer/homeroom/alerts] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải thông báo chủ nhiệm!' });
  }
});

/**
 * @route   PUT /api/lecturer/homeroom/alerts/:id/read
 * @desc    Đánh dấu đã xem thông báo điểm danh (chỉ thông báo thuộc lớp mình chủ nhiệm)
 * @access  Private (JWT, role=lecturer)
 */
router.put('/homeroom/alerts/:id/read', authMiddleware, requireLecturer, async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ success: false, message: 'Mã thông báo không hợp lệ!' });
    }
    const pool = await getPool();
    const alert = await HomeroomNotification.findOne({
      where: { id, [Op.or]: await buildHomeroomAlertScope(pool, req.user) }
    });
    if (!alert) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy thông báo!' });
    }
    alert.isRead = true;
    await alert.save();

    res.json({ success: true, message: 'Đã đánh dấu đã đọc!' });
  } catch (error) {
    console.error('❌ [API PUT /lecturer/homeroom/alerts/:id/read] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Lỗi cập nhật trạng thái!' });
  }
});

/**
 * @route   GET /api/lecturer/homeroom/:idLop/graduation-warnings
 * @desc    Cảnh báo sớm tình trạng học tập SV sắp ra trường của 1 lớp chủ nhiệm (dành cho GVCN)
 * @access  Private (JWT, role=lecturer, GVCN của lớp)
 */
router.get('/homeroom/:idLop/graduation-warnings', authMiddleware, requireHomeroomOf, async (req, res) => {
  try {
    const { pool, idLop } = req.homeroom;
    const { evaluateClassGraduationWarnings } = require('../services/graduationWarningService');
    const data = await evaluateClassGraduationWarnings(pool, idLop);
    return res.json({ success: true, data });
  } catch (error) {
    console.error('❌ [API /lecturer/homeroom/:idLop/graduation-warnings] Lỗi:', error.message);
    return res.status(500).json({ success: false, message: 'Không thể tải cảnh báo tốt nghiệp của lớp!' });
  }
});

/**
 * @route   GET /api/lecturer/faculty/graduation-warnings
 * @desc    Báo cáo tổng hợp Cảnh báo sớm tình trạng học tập SV sắp ra trường toàn Khoa (dành cho Ban Chủ nhiệm Khoa)
 * @access  Private (JWT, role=lecturer/inspector/admin được phân quyền BCN Khoa)
 */
router.get('/faculty/graduation-warnings', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    if (!['lecturer', 'inspector', 'admin'].includes(user.role)) {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Ban Chủ nhiệm Khoa!' });
    }
    const FacultyLeader = require('../models/FacultyLeader');
    const GraduationWarning = require('../models/GraduationWarning');
    const { isFacultyLeaderAuthorizedForFaculty } = require('../utils/oneStopApprovalFlow');

    const leaderRoles = await FacultyLeader.findAll({
      where: {
        isActive: true,
        [Op.or]: [
          { leaderUserId: user.id },
          { leaderUsername: { [Op.iLike]: String(user.username || '') } }
        ]
      }
    });
    if (user.role !== 'admin' && leaderRoles.length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản chưa được phân quyền Ban Chủ nhiệm Khoa!'
      });
    }

    const rows = await GraduationWarning.findAll({
      where: { riskLevel: { [Op.in]: ['high_risk', 'attention'] } },
      order: [['riskLevel', 'ASC'], ['failedCoursesCount', 'DESC'], ['missingCredits', 'DESC']],
      limit: 300
    });

    const filtered =
      user.role === 'admin'
        ? rows
        : rows.filter((r) => isFacultyLeaderAuthorizedForFaculty(leaderRoles, r.facultyName));

    const summary = {
      total: filtered.length,
      highRisk: filtered.filter((r) => r.riskLevel === 'high_risk').length,
      attention: filtered.filter((r) => r.riskLevel === 'attention').length
    };

    return res.json({
      success: true,
      faculties: leaderRoles.map((l) => l.facultyName),
      summary,
      data: filtered
    });
  } catch (error) {
    console.error('❌ [API /lecturer/faculty/graduation-warnings] Lỗi:', error.message);
    return res.status(500).json({ success: false, message: 'Không thể tải báo cáo cảnh báo tốt nghiệp toàn Khoa!' });
  }
});

/**
 * @route   GET /api/lecturer/teaching-payment
 * @desc    Lấy dữ liệu thanh toán giờ giảng / duyệt tiền giảng từ SQL Server TUAF
 * @access  Private (JWT, role=lecturer)
 */
router.get('/teaching-payment', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'lecturer') {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Giảng viên!' });
    }

    let { schoolYear, semester } = req.query;

    const pool = await getPool();

    // Chế tài mềm khảo sát Giảng viên/CBVC (nếu Admin bật lock_teaching_payment)
    const { checkUserEnforcementGate } = require('../services/surveyService');
    const gate = await checkUserEnforcementGate(req.user, 'lock_teaching_payment', pool);
    if (gate.blocked) {
      return res.status(428).json({
        success: false,
        code: 'SURVEY_REQUIRED',
        message: gate.message,
        blockers: gate.blockers
      });
    }
    const idCb = await resolveLecturerIdCb(pool, req.user);
    if (!idCb) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ cán bộ giảng viên trong CSDL đào tạo!' });
    }

    // Xác định năm học
    let namHoc = schoolYear;
    if (!namHoc) {
      if (semester && typeof semester === 'string' && semester.includes('_')) {
        namHoc = semester.split('_')[0];
      } else {
        const currentTerm = await tuafQueries.getCurrentTerm(pool);
        namHoc = currentTerm?.Nam_hoc || '2025-2026';
      }
    }

    const availableYears = ['2025-2026', '2024-2025', '2023-2024', '2022-2023'];

    const result = await tuafQueries.getLecturerYearlyTeachingSummary(pool, idCb, namHoc);

    // Ghép danh sách phẳng cho các client cũ tương thích
    const allFlatClasses = [
      ...(result.teaching?.semester1?.classes || []),
      ...(result.teaching?.semester2?.classes || []),
      ...(result.teaching?.otherSemesters || [])
    ];

    res.json({
      success: true,
      schoolYear: namHoc,
      availableYears,
      isOfficial: result.summary?.isOfficial ?? false,
      summary: result.summary,
      settlement: result.summary?.settlement,
      teaching: result.teaching,
      otherTasks: result.otherTasks,
      data: allFlatClasses // tương thích ngược
    });
  } catch (error) {
    console.error('❌ [API /lecturer/teaching-payment] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải dữ liệu thanh toán giờ giảng!', error: error.message });
  }
});

/**
 * @route   GET /api/lecturer/inspector-logs
 * @desc    Lấy danh sách các buổi học bị Thanh tra ghi nhận lỗi (Đi muộn, Về sớm, Bỏ giờ)
 * @access  Private (JWT, role=lecturer)
 */
router.get('/inspector-logs', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'lecturer') {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Giảng viên!' });
    }

    const { semester, schoolYear } = req.query;
    const lecturerIdCandidates = [req.user.id];
    if (req.user.tuafStudentId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(req.user.tuafStudentId))) {
      lecturerIdCandidates.push(String(req.user.tuafStudentId));
    }

    const where = {
      lecturerId: { [Op.in]: [...new Set(lecturerIdCandidates)] },
      [Op.or]: [
        { status: { [Op.in]: ['late', 'early_leave', 'absent'] } },
        { status: 'rescheduled', hasPermission: false }
      ]
    };
    if (semester) where.semester = String(semester);
    if (schoolYear) where.schoolYear = String(schoolYear);

    const logs = await Attendance.findAll({
      where,
      order: [['date', 'DESC'], ['createdAt', 'DESC']]
    });

    const scheduleIds = logs.map(l => l.scheduleId).filter(Boolean);
    const schedules = await Schedule.findAll({
      where: { id: { [Op.in]: scheduleIds } }
    });
    const schedMap = new Map(schedules.map(s => [s.id, s]));

    const formatted = logs.map(item => {
      const s = schedMap.get(item.scheduleId) || {};
      return {
        id: item.id,
        date: item.date,
        courseName: s.courseName || 'Học phần',
        classCode: s.classCode || '',
        room: s.room || '',
        periodText: s.periodText || '',
        scheduledStart: item.scheduledStart,
        scheduledEnd: item.scheduledEnd,
        checkInTime: item.checkInTime,
        checkOutTime: item.checkOutTime,
        status: item.status,
        statusText:
          item.status === 'late'
            ? 'Đi muộn'
            : item.status === 'early_leave'
            ? 'Về sớm'
            : item.status === 'rescheduled'
            ? 'Tự ý đổi giờ (Không phép)'
            : 'Bỏ giờ / Vắng',
        lateMinutes: item.lateMinutes || 0,
        earlyMinutes: item.earlyMinutes || 0,
        note: item.note || '',
        hasPermission: item.hasPermission,
        rescheduledDate: item.rescheduledDate,
        rescheduledReason: item.rescheduledReason,
        semester: item.semester,
        schoolYear: item.schoolYear,
        explanation: item.explanation || null,
        explanationStatus: item.explanationStatus || 'pending'
      };
    });

    res.json({
      success: true,
      data: formatted
    });
  } catch (error) {
    console.error('❌ [API /lecturer/inspector-logs] Lỗi:', error.message);
    res.status(500).json({ success: false, message: 'Không thể tải nhật ký thanh tra!', error: error.message });
  }
});

/**
 * @route   POST /api/lecturer/inspector-logs/:id/explanation
 * @desc    Gửi giải trình cho sự kiện bị thanh tra ghi nhận lỗi
 * @access  Private (JWT, role=lecturer)
 */
router.post('/inspector-logs/:id/explanation', authMiddleware, async (req, res) => {
  try {
    const { reason, proofNote } = req.body;
    res.json({
      success: true,
      message: 'Đã tiếp nhận thông tin giải trình của Thầy/Cô. Hệ thống đang ghi nhận thử nghiệm.'
    });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

module.exports = router;
