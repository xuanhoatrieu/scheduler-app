process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  LMS_MAX_PERCENT,
  computeStudyWeek,
  toStandardHours,
  computeCourseTotalStandardHours,
  computeKhauBaiSessionStandardHours,
  summarizeClassLms
} = require('../utils/lmsCalculator');
const {
  shouldAlertLecturer,
  isSchoolEmail,
  buildAlertSignature,
  buildLecturerViolationEmailHtml,
  buildLecturerViolationPush,
  dispatchInspectorViolationAlert
} = require('../services/inspectorAlertService');
const { calculateSummary, groupByLecturer } = require('../utils/attendanceStats');

// ═══════════════════════════════════════════════════════════════════════════
// 1. KIỂM THỬ BỘ TÍNH GIỜ CHUẨN & TỶ LỆ % LMS (30% GIỜ CHUẨN, THỰC HÀNH x2)
// ═══════════════════════════════════════════════════════════════════════════

test('lmsCalculator: quy đổi 30 LT + 30 TH = 45 giờ chuẩn và 30% = 13.5 giờ chuẩn', () => {
  assert.equal(LMS_MAX_PERCENT, 30);
  assert.equal(toStandardHours(30, 30), 45);
  assert.equal(computeCourseTotalStandardHours({ theoryPeriods: 30, practicePeriods: 30, credits: 3 }), 45);
  // Fallback theo tín chỉ nếu chưa nhập LT/TH
  assert.equal(computeCourseTotalStandardHours({ theoryPeriods: 0, practicePeriods: 0, credits: 3 }), 45);
});

test('lmsCalculator: computeStudyWeek tính chính xác tuần học (Tuan_thu) theo ngày', () => {
  assert.equal(computeStudyWeek('2026-08-17', '2026-08-17', 1, 6), 1);
  assert.equal(computeStudyWeek('2026-08-23', '2026-08-17', 1, 6), 1);
  assert.equal(computeStudyWeek('2026-08-24', '2026-08-17', 1, 6), 2);
  assert.equal(computeStudyWeek('2026-09-27', '2026-08-17', 1, 6), 6);
  // Trước ngày bắt đầu -> null
  assert.equal(computeStudyWeek('2026-08-16', '2026-08-17', 1, 6), null);
});

test('lmsCalculator: summarizeClassLms nhận diện đúng buổi LMS, tính đúng % và biên vượt 30%', () => {
  // Môn 30 LT + 30 TH = 45 giờ chuẩn -> tối đa 30% = 13.5 giờ chuẩn
  const khauBaiRows = [
    // 10 tiết LT = 10h chuẩn
    { ID_su_kien: 1001, Tuan_thu: 2, ID_hinh_thuc_giang: 2, So_tiet_lt: 5, So_tiet_th: 0, So_tiet: 5, TenBai: 'Bài 1 LMS' },
    { ID_su_kien: 1001, Tuan_thu: 3, ID_hinh_thuc_giang: 2, So_tiet_lt: 5, So_tiet_th: 0, So_tiet: 5, TenBai: 'Bài 2 LMS' },
    // 7 tiết TH = 3.5h chuẩn -> tổng = 13.5h = đúng 30.0% (CHƯA vượt)
    { ID_su_kien: 1002, Tuan_thu: 4, ID_hinh_thuc_giang: 2, So_tiet_lt: 0, So_tiet_th: 7, So_tiet: 7, isThuc_hanh: true },
    // Bản ghi Trực tiếp (ID_hinh_thuc_giang = 1) -> KHÔNG cộng vào LMS
    { ID_su_kien: 1001, Tuan_thu: 5, ID_hinh_thuc_giang: 1, So_tiet_lt: 5, So_tiet_th: 0, So_tiet: 5 }
  ];

  const atLimit = summarizeClassLms({
    courseInfo: { theoryPeriods: 30, practicePeriods: 30, credits: 3 },
    khauBaiRows,
    scheduleEventId: 1001,
    currentWeek: 3
  });

  assert.equal(atLimit.isCurrentSessionLms, true);
  assert.equal(atLimit.currentSessionTopic, 'Bài 2 LMS');
  assert.equal(atLimit.totalStandardHours, 45);
  assert.equal(atLimit.maxAllowedHours, 13.5);
  assert.equal(atLimit.registeredStandardHours, 13.5);
  assert.equal(atLimit.registeredPercent, 30);
  assert.equal(atLimit.isOverLimit, false);

  // Thêm 2 tiết TH (= 1 giờ chuẩn) -> 14.5 / 45 = 32.2% -> VƯỢT 30%
  const overLimit = summarizeClassLms({
    courseInfo: { theoryPeriods: 30, practicePeriods: 30, credits: 3 },
    khauBaiRows: [
      ...khauBaiRows,
      { ID_su_kien: 1002, Tuan_thu: 6, ID_hinh_thuc_giang: 2, So_tiet_lt: 0, So_tiet_th: 2, So_tiet: 2, isThuc_hanh: true }
    ],
    scheduleEventId: 1001,
    currentWeek: 5 // Buổi tuần 5 là Trực tiếp -> isCurrentSessionLms = false
  });

  assert.equal(overLimit.isCurrentSessionLms, false);
  assert.equal(overLimit.registeredStandardHours, 14.5);
  assert.equal(overLimit.registeredPercent, 32.2);
  assert.equal(overLimit.isOverLimit, true);
});

test('lmsCalculator: xử lý an toàn dữ liệu biên từ portal (nhân đôi LT/TH hoặc 0 tiết)', () => {
  // Portal điền trùng So_tiet=3 vào cả LT và TH (tổng 6 > So_tiet 3)
  const dup = computeKhauBaiSessionStandardHours({ So_tiet_lt: 3, So_tiet_th: 3, So_tiet: 3, isThuc_hanh: false });
  assert.equal(dup.standardHours, 3);

  // Portal để LT=0, TH=0 nhưng sự kiện thực hành 4 tiết -> 2 giờ chuẩn
  const zeroFallback = computeKhauBaiSessionStandardHours({ So_tiet_lt: 0, So_tiet_th: 0, So_tiet: 4, isThuc_hanh: true });
  assert.equal(zeroFallback.standardHours, 2);
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. KIỂM THỬ THỐNG KÊ THANH TRA VỚI TRẠNG THÁI MỚI 'lms'
// ═══════════════════════════════════════════════════════════════════════════

test('attendanceStats: tính riêng trạng thái lms và không gây NaN ở groupByLecturer', () => {
  const records = [
    { lecturerId: 'gv1', status: 'on_time', lateMinutes: 0, earlyMinutes: 0 },
    { lecturerId: 'gv1', status: 'lms', lateMinutes: 0, earlyMinutes: 0 },
    { lecturerId: 'gv1', status: 'late', lateMinutes: 15, earlyMinutes: 0 }
  ];
  const summary = calculateSummary(records);
  assert.equal(summary.totalRecords, 3);
  assert.equal(summary.onTime, 1);
  assert.equal(summary.lms, 1);
  assert.equal(summary.late, 1);

  const grouped = groupByLecturer(records, { gv1: 'TS. Nguyễn Văn A' });
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].lms, 1);
  assert.equal(grouped[0].onTime, 1);
  assert.equal(grouped[0].late, 1);
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. KIỂM THỬ QUY TẮC TỰ ĐỘNG GỬI EMAIL TRƯỜNG + PUSH APP KHI THANH TRA GHI LỖI
// ═══════════════════════════════════════════════════════════════════════════

test('inspectorAlertService: Positive & Negative quy tắc kích hoạt cảnh báo lỗi', () => {
  // Positive: CÁC LỖI PHẢI GỬI (absent, late, early_leave, đổi giờ không phép)
  assert.equal(shouldAlertLecturer({ status: 'absent' }), true);
  assert.equal(shouldAlertLecturer({ status: 'late', lateMinutes: 15 }), true);
  assert.equal(shouldAlertLecturer({ status: 'early_leave', earlyMinutes: 20 }), true);
  assert.equal(shouldAlertLecturer({ status: 'rescheduled', hasPermission: false }), true);

  // Negative: KHÔNG GỬI với đúng giờ, chưa KT, học LMS, được miễn, đổi giờ có phép, dạy thay
  assert.equal(shouldAlertLecturer({ status: 'on_time' }), false);
  assert.equal(shouldAlertLecturer({ status: 'pending' }), false);
  assert.equal(shouldAlertLecturer({ status: 'lms' }), false);
  assert.equal(shouldAlertLecturer({ status: 'exempt' }), false);
  assert.equal(shouldAlertLecturer({ status: 'rescheduled', hasPermission: true }), false);
  assert.equal(shouldAlertLecturer({ status: 'substitute', hasPermission: true }), false);
});

test('inspectorAlertService: chỉ chấp nhận email chính thức của trường (@tuaf.edu.vn)', () => {
  assert.equal(isSchoolEmail('nguyenvana@tuaf.edu.vn'), true);
  assert.equal(isSchoolEmail('  NguyenVanA@TUAF.EDU.VN '), true);
  assert.equal(isSchoolEmail('nguyenvana@gmail.com'), false);
  assert.equal(isSchoolEmail(''), false);
  assert.equal(isSchoolEmail('fake@tuaf.edu.vn.evil.com'), false);
});

test('inspectorAlertService: escape HTML chống XSS trong email và nội dung Push rõ ràng', () => {
  const html = buildLecturerViolationEmailHtml({
    attendance: { date: '2026-10-20', status: 'late', lateMinutes: 15, note: '<script>alert(1)</script>' },
    schedule: { courseName: 'Lập trình <b>Web</b>', classCode: 'CNTT56', room: 'A101', periodText: '1-3' },
    lecturerName: 'TS. Trần <A>',
    inspectorName: 'Thanh tra 01'
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('Vào lớp muộn 15 phút'));

  const push = buildLecturerViolationPush({
    attendance: { id: 'att-1', date: '2026-10-20', status: 'rescheduled', hasPermission: false },
    schedule: { id: 'sch-1', courseName: 'Kỹ thuật lập trình', room: 'B202', periodText: '6-8' }
  });
  assert.ok(push.title.includes('Tự ý đổi giờ'));
  assert.ok(push.body.includes('Kỹ thuật lập trình'));
  assert.equal(push.data.type, 'inspector_violation');
});

test('dispatchInspectorViolationAlert: gửi ĐỒNG THỜI Email @tuaf.edu.vn + Push App khi ghi lỗi và chống gửi trùng', async () => {
  const sentEmails = [];
  const queuedPushes = [];
  let savedCount = 0;

  const attendance = {
    id: 'att-uuid-1',
    date: '2026-10-20',
    status: 'late',
    lateMinutes: 20,
    earlyMinutes: 0,
    hasPermission: null,
    scheduledStart: '07:00',
    scheduledEnd: '09:45',
    note: 'Đến lớp lúc 07:20',
    alertLastSignature: '',
    async save() {
      savedCount += 1;
    }
  };
  const schedule = {
    id: 'sch-uuid-1',
    courseName: 'Cơ sở dữ liệu',
    classCode: 'CNTT56-N01',
    room: 'A201',
    periodText: '1-3'
  };

  const mockDeps = {
    resolveLecturerTargets: async () => ({
      lecturerName: 'TS. Nguyễn Văn B',
      schoolEmail: 'nguyenvanb@tuaf.edu.vn',
      rawEmail: 'nguyenvanb@tuaf.edu.vn',
      appUser: { id: 'user-gv-1' }
    }),
    createTransporter: () => ({
      sendMail: async (opts) => {
        sentEmails.push(opts);
        return { messageId: 'mock-msg-1' };
      }
    }),
    getConfig: (k) => (k === 'SMTP_USER' ? 'thanhtra@tuaf.edu.vn' : 'Thanh Tra TUAF'),
    DeviceToken: {
      findAll: async () => [{ token: 'ExponentPushToken[validToken123456]' }]
    },
    NotificationOutbox: {
      findOrCreate: async ({ defaults }) => {
        queuedPushes.push(defaults);
        return [defaults, true];
      }
    }
  };

  // Lần 1: phải gửi cả Email lẫn Push
  const res1 = await dispatchInspectorViolationAlert({
    attendance,
    schedule,
    inspectorName: 'Thanh tra A',
    deps: mockDeps
  });
  assert.equal(res1.triggered, true);
  assert.equal(res1.emailStatus, 'sent');
  assert.equal(res1.pushStatus, 'queued');
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'nguyenvanb@tuaf.edu.vn');
  assert.equal(queuedPushes.length, 1);
  assert.equal(queuedPushes[0].userId, 'user-gv-1');
  assert.equal(savedCount, 1);
  assert.equal(attendance.alertLastSignature, buildAlertSignature(attendance));

  // Lần 2: cùng lỗi (thanh tra chỉ sửa lại note nhỏ) -> chống spam, KHÔNG gửi lại
  const res2 = await dispatchInspectorViolationAlert({
    attendance,
    schedule,
    inspectorName: 'Thanh tra A',
    deps: mockDeps
  });
  assert.equal(res2.triggered, false);
  assert.equal(res2.skippedReason, 'already_sent_same_signature');
  assert.equal(sentEmails.length, 1);
  assert.equal(queuedPushes.length, 1);

  // Lần 3: thanh tra sửa sang 'on_time' hoặc 'lms' -> tuyệt đối KHÔNG gửi
  attendance.status = 'lms';
  const res3 = await dispatchInspectorViolationAlert({
    attendance,
    schedule,
    inspectorName: 'Thanh tra A',
    deps: mockDeps
  });
  assert.equal(res3.triggered, false);
  assert.equal(res3.skippedReason, 'not_violation_status');
  assert.equal(sentEmails.length, 1);
  assert.equal(queuedPushes.length, 1);
});

test('dispatchInspectorViolationAlert: GV không có email @tuaf.edu.vn -> vẫn gửi Push App, ghi no_school_email', async () => {
  const sentEmails = [];
  const queuedPushes = [];

  const attendance = {
    id: 'att-uuid-2',
    date: '2026-10-21',
    status: 'absent',
    lateMinutes: 0,
    earlyMinutes: 0,
    hasPermission: null,
    alertLastSignature: ''
  };
  const schedule = { id: 'sch-uuid-2', courseName: 'Toán rời rạc', room: 'B101', periodText: '6-8' };

  const res = await dispatchInspectorViolationAlert({
    attendance,
    schedule,
    deps: {
      resolveLecturerTargets: async () => ({
        lecturerName: 'ThS. Lê Văn C',
        schoolEmail: null,
        rawEmail: 'levanc@gmail.com',
        appUser: { id: 'user-gv-2' }
      }),
      createTransporter: () => ({
        sendMail: async (opts) => { sentEmails.push(opts); }
      }),
      DeviceToken: {
        findAll: async () => [{ token: 'ExponentPushToken[validToken654321]' }]
      },
      NotificationOutbox: {
        findOrCreate: async ({ defaults }) => {
          queuedPushes.push(defaults);
          return [defaults, true];
        }
      }
    }
  });

  assert.equal(res.triggered, true);
  assert.equal(res.emailStatus, 'no_school_email');
  assert.equal(res.pushStatus, 'queued');
  assert.equal(sentEmails.length, 0);
  assert.equal(queuedPushes.length, 1);
});
