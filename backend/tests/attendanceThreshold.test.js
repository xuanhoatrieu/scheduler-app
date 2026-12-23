process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const {
  parseSessionPeriodCount,
  resolveCourseTotalPeriods,
  normalizeRecordPeriods,
  computeStudentCumulativeAttendance,
  formatAttendanceCellCode,
  buildStudentAttendancePush,
  buildGvcnAttendancePush
} = require('../utils/attendanceThreshold');
const {
  buildClassAttendanceMatrix,
  exportClassAttendanceXlsx,
  dispatchAttendancePushNotifications
} = require('../services/lecturerAttendanceService');
const { sanitizeAndEscapeXml } = require('../utils/xlsxBuilder');

test('attendanceThreshold: parseSessionPeriodCount và resolveCourseTotalPeriods chính xác', () => {
  assert.equal(parseSessionPeriodCount('1-3'), 3);
  assert.equal(parseSessionPeriodCount('Tiết 6-9'), 4);
  assert.equal(parseSessionPeriodCount('1-5'), 5);
  assert.equal(parseSessionPeriodCount(''), 3);

  assert.equal(resolveCourseTotalPeriods({ theoryPeriods: 30, practicePeriods: 15 }), 45);
  assert.equal(resolveCourseTotalPeriods({ credits: 3 }), 45);
  assert.equal(resolveCourseTotalPeriods({ credits: 2 }), 30);
});

test('attendanceThreshold: chuẩn hóa vắng cả buổi / vắng 1 tiết / có phép / đi muộn (1t vs 0t)', () => {
  // Vắng cả buổi (mặc định = sessionPeriods = 3)
  const fullAbsent = normalizeRecordPeriods({ status: 'absent' }, 3, 1);
  assert.equal(fullAbsent.absentPeriods, 3);
  assert.equal(fullAbsent.countedMissedPeriods, 3);

  // Vắng 1 tiết
  const partialAbsent = normalizeRecordPeriods({ status: 'absent', absentPeriods: 1 }, 3, 1);
  assert.equal(partialAbsent.absentPeriods, 1);
  assert.equal(partialAbsent.countedMissedPeriods, 1);

  // Vắng có phép (VẪN tính vào tổng tiết nghỉ ngưỡng 20%)
  const excused = normalizeRecordPeriods({ status: 'excused', absentPeriods: 2 }, 3, 1);
  assert.equal(excused.absentPeriods, 2);
  assert.equal(excused.countedMissedPeriods, 2);

  // Đi muộn tính 1 tiết vs chỉ nhắc (0 tiết)
  const late1 = normalizeRecordPeriods({ status: 'late', latePeriods: 1 }, 3, 1);
  assert.equal(late1.latePeriods, 1);
  assert.equal(late1.countedMissedPeriods, 1);

  const late0 = normalizeRecordPeriods({ status: 'late', latePeriods: 0 }, 3, 1);
  assert.equal(late0.latePeriods, 0);
  assert.equal(late0.countedMissedPeriods, 0);
});

test('attendanceThreshold: tính lũy kế ngưỡng 15% (cảnh báo sớm) và 20% (cấm thi), gồm cả vắng có phép', () => {
  // Môn 45 tiết -> 15% = 6.75 tiết (7 tiết = 15.6% warning); 20% = 9 tiết (20.0% critical)
  const normal = computeStudentCumulativeAttendance(
    [
      { status: 'absent', absentPeriods: 3, sessionPeriods: 3 },
      { status: 'excused', absentPeriods: 3, sessionPeriods: 3 }
    ],
    45
  );
  assert.equal(normal.totalMissedPeriods, 6);
  assert.equal(normal.unexcusedPeriods, 3);
  assert.equal(normal.excusedPeriods, 3);
  assert.equal(normal.absencePercent, 13.3);
  assert.equal(normal.warningLevel, 'normal');

  // Thêm 1 tiết đi muộn tính 1t -> 7/45 = 15.6% -> warning
  const warn = computeStudentCumulativeAttendance(
    [
      { status: 'absent', absentPeriods: 3, sessionPeriods: 3 },
      { status: 'excused', absentPeriods: 3, sessionPeriods: 3 },
      { status: 'late', latePeriods: 1, sessionPeriods: 3 }
    ],
    45
  );
  assert.equal(warn.totalMissedPeriods, 7);
  assert.equal(warn.absencePercent, 15.6);
  assert.equal(warn.warningLevel, 'warning');

  // Thêm 2 tiết có phép nữa -> 9/45 = 20.0% -> critical (cấm thi)
  const crit = computeStudentCumulativeAttendance(
    [
      { status: 'absent', absentPeriods: 3, sessionPeriods: 3 },
      { status: 'excused', absentPeriods: 5, sessionPeriods: 3 },
      { status: 'late', latePeriods: 1, sessionPeriods: 3 }
    ],
    45
  );
  assert.equal(crit.totalMissedPeriods, 9);
  assert.equal(crit.absencePercent, 20);
  assert.equal(crit.warningLevel, 'critical');
  assert.equal(crit.remainingBefore20, 0);
});

test('lecturerAttendanceService: đẩy Push ĐỒNG THỜI cho cả GVCN lẫn SV bị điểm danh (kèm cảnh báo 20%)', async () => {
  const queued = [];
  const res = await dispatchAttendancePushNotifications({
    courseName: 'Cơ sở dữ liệu',
    date: '2026-10-20',
    idLopTc: 12009,
    abnormalStudents: [
      { studentCode: 'DTC245200001', status: 'absent', absentPeriods: 3, latePeriods: 0 },
      { studentCode: 'DTC245200002', status: 'late', absentPeriods: 0, latePeriods: 1 }
    ],
    cumulativeByStudent: {
      DTC245200001: { totalMissedPeriods: 9, totalCoursePeriods: 45, absencePercent: 20, warningLevel: 'critical' },
      DTC245200002: { totalMissedPeriods: 1, totalCoursePeriods: 45, absencePercent: 2.2, warningLevel: 'normal' }
    },
    gvcnGroups: [
      {
        homeroomClass: 'CNTT 56',
        homeroomTeacherUserId: 'gvcn-uuid-1',
        absentCount: 1,
        lateCount: 1,
        excusedCount: 0,
        criticalCount: 1,
        warningCount: 0
      }
    ],
    deps: {
      User: {
        findAll: async () => [
          { id: 'sv-uuid-1', username: 'DTC245200001', role: 'student' },
          { id: 'sv-uuid-2', username: 'DTC245200002', role: 'student' }
        ]
      },
      DeviceToken: {
        findAll: async ({ where }) => [{ token: `ExponentPushToken[tok_${where.userId}]` }]
      },
      NotificationOutbox: {
        findOrCreate: async ({ defaults }) => {
          queued.push(defaults);
          return [defaults, true];
        }
      }
    }
  });

  assert.equal(res.studentPushCount, 2);
  assert.equal(res.gvcnPushCount, 1);
  assert.equal(queued.length, 3);
  assert.ok(queued[0].title.includes('CẢNH BÁO CẤM THI'));
  assert.ok(queued[1].body.includes('đi muộn (tính 1 tiết)'));
  assert.ok(queued[2].body.includes('1 SV đã chạm/vượt 20%'));
});

test('lecturerAttendanceService: xuất file Excel (.xlsx) hợp lệ, đầy đủ tiếng Việt & chống Formula Injection', () => {
  assert.equal(sanitizeAndEscapeXml('=CMD()'), '&apos;=CMD()');
  assert.equal(formatAttendanceCellCode({ status: 'absent', absentPeriods: 2 }), 'V(2t)');
  assert.equal(formatAttendanceCellCode({ status: 'excused', absentPeriods: 3 }), 'CP(3t)');
  assert.equal(formatAttendanceCellCode({ status: 'late', latePeriods: 1 }), 'M(1t)');

  const { buffer, matrix } = exportClassAttendanceXlsx({
    classMeta: { idLopTc: 12009, courseCode: 'CSDL01', courseName: 'Cơ sở dữ liệu', classCode: 'CSDL_56' },
    students: [
      { studentCode: 'SV001', studentName: 'Nguyễn Văn A', studentClass: 'CNTT 56' },
      { studentCode: 'SV002', studentName: '=Trần Thị B', studentClass: 'CNTT 56' }
    ],
    sessions: [
      { id: 's1', date: '2026-10-01', scheduleId: 'sch1', sessionPeriods: 3 },
      { id: 's2', date: '2026-10-08', scheduleId: 'sch1', sessionPeriods: 3 },
      { id: 's3', date: '2026-10-15', scheduleId: 'sch1', sessionPeriods: 3 }
    ],
    allRecords: [
      { date: '2026-10-01', scheduleId: 'sch1', studentCode: 'SV001', status: 'absent', absentPeriods: 3, sessionPeriods: 3 },
      { date: '2026-10-08', scheduleId: 'sch1', studentCode: 'SV001', status: 'excused', absentPeriods: 3, sessionPeriods: 3 },
      { date: '2026-10-15', scheduleId: 'sch1', studentCode: 'SV001', status: 'absent', absentPeriods: 3, sessionPeriods: 3 },
      { date: '2026-10-01', scheduleId: 'sch1', studentCode: 'SV002', status: 'present', absentPeriods: 0, sessionPeriods: 3 }
    ],
    totalCoursePeriods: 45,
    lecturerName: 'TS. Giảng viên X'
  });

  // Kiểm tra chữ ký ZIP chuẩn PK\x03\x04
  assert.equal(buffer[0], 0x50);
  assert.equal(buffer[1], 0x4b);
  assert.equal(buffer[2], 0x03);
  assert.equal(buffer[3], 0x04);
  assert.equal(matrix.summary.totalStudents, 2);
  assert.equal(matrix.summary.criticalCount, 1);

  // Giải nén trực tiếp sheet1.xml từ buffer ZIP để xác minh nội dung thực tế
  const idx = buffer.indexOf('xl/worksheets/sheet1.xml');
  assert.ok(idx > 0, 'Tệp .xlsx phải chứa xl/worksheets/sheet1.xml');
  // Tìm Local File Header ngay trước tên file (offset - 30)
  const lfh = idx - 30;
  const compressedSize = buffer.readUInt32LE(lfh + 18);
  const nameLen = buffer.readUInt16LE(lfh + 26);
  const extraLen = buffer.readUInt16LE(lfh + 28);
  const dataStart = lfh + 30 + nameLen + extraLen;
  const sheetXml = zlib.inflateRawSync(buffer.subarray(dataStart, dataStart + compressedSize)).toString('utf8');

  assert.ok(sheetXml.includes('Nguyễn Văn A'));
  assert.ok(sheetXml.includes('&apos;=Trần Thị B'), 'Phải chặn Formula Injection cho tên bắt đầu bằng =');
  assert.ok(sheetXml.includes('V(3t)'));
  assert.ok(sheetXml.includes('CP(3t)'));
  assert.ok(sheetXml.includes('CẤM THI'));
});

test('attendanceThreshold: buildStudentAttendancePush & buildGvcnAttendancePush tạo thông điệp chính xác', () => {
  const sPush = buildStudentAttendancePush({
    courseName: 'Sinh lý thực vật',
    date: '2026-10-20',
    status: 'excused',
    absentPeriods: 2,
    latePeriods: 0,
    cumulative: { totalMissedPeriods: 7, totalCoursePeriods: 45, absencePercent: 15.6, warningLevel: 'warning' }
  });
  assert.ok(sPush.title.includes('Sắp chạm ngưỡng 20%'));
  assert.ok(sPush.body.includes('vắng có phép (2 tiết)'));

  const gPush = buildGvcnAttendancePush({
    homeroomClass: 'TY 56N01',
    courseName: 'Giải phẫu',
    date: '2026-10-20',
    absentCount: 2,
    lateCount: 1,
    excusedCount: 1,
    criticalCount: 0,
    warningCount: 1
  });
  assert.ok(gPush.title.includes('TY 56N01'));
  assert.ok(gPush.body.includes('1 SV sắp chạm 20%'));
});
