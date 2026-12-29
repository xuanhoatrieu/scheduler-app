process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildExamBatchDisplayName,
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  scanAndNotifyDeferredExams
} = require('../services/deferredExamService');
const { renderSignedApplicationFormHtml } = require('../services/oneStopPdfService');
const { renderSelectedExamsEmailHtml } = require('../services/oneStopNotificationService');

test('deferredExamService: buildExamBatchDisplayName ưu tiên Mo_ta dễ hiểu hơn số Ten_dot', () => {
  assert.equal(
    buildExamBatchDisplayName({ tenDot: '2', moTa: 'ĐHCQ-Thi Học Kì 1 Đợt 2 Năm Học 2026 - 2027', hocKy: 1, namHoc: '2026-2027' }),
    'ĐHCQ-Thi Học Kì 1 Đợt 2 Năm Học 2026 - 2027'
  );
  assert.equal(
    buildExamBatchDisplayName({ tenDot: '2', moTa: '', hocKy: 1, namHoc: '2026-2027' }),
    'Đợt 2 — HK1 (2026-2027)'
  );
});

test('OneStop PDF & Email: hiển thị đầy đủ hồ sơ SV + bảng nhiều môn thi (Hoãn thi / Thi ghép)', () => {
  const req = {
    requestCode: 'MC-2026-0123',
    serviceName: 'Đơn xin hoãn thi kết thúc học phần',
    assignedDepartment: 'DAO_TAO',
    studentFullName: 'Nguyễn Văn A',
    studentUsername: 'DTN23531700004',
    studentClass: 'CNTT 55',
    studentFaculty: 'Khoa Công nghệ thông tin',
    studentPhone: '0988123456',
    studentEmail: 'dtn23531700004@tuaf.edu.vn',
    approvalFlow: ['student', 'gvcn', 'faculty'],
    formData: {
      reason: 'Nằm viện điều trị',
      studentProfile: {
        dob: '15/08/2005',
        idCard: '019205001234',
        cohort: 55,
        educationSystem: 'Đại học chính quy',
        majorName: 'Công nghệ thông tin',
        schoolEmail: 'dtn23531700004@tuaf.edu.vn'
      },
      selectedExams: [
        { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', examBatchName: 'ĐHCQ-Thi HK1 Đợt 2', examDate: '2026-12-30', examPeriod: 'Tiết 1-2', examRoom: 'P201', sbd: '015' },
        { courseCode: 'KN703051', courseName: 'Marketing', examBatchName: 'ĐHCQ-Thi HK1 Đợt 2', examDate: '2026-12-31', examPeriod: 'Tiết 4-5', examRoom: 'P305', sbd: '022' }
      ]
    }
  };
  const html = renderSignedApplicationFormHtml({ request: req, service: { department: 'DAO_TAO' } });
  assert.ok(html.includes('15/08/2005'));
  assert.ok(html.includes('019205001234'));
  assert.ok(html.includes('dtn23531700004@tuaf.edu.vn'));
  assert.ok(html.includes('Tiếng Anh 1'));
  assert.ok(html.includes('Marketing'));
  assert.ok(html.includes('Ban Chủ nhiệm Khoa'));
  assert.ok(html.includes('Giáo viên Chủ nhiệm'));

  const emailHtml = renderSelectedExamsEmailHtml(req);
  assert.ok(emailHtml.includes('(2 môn)'));
  assert.ok(emailHtml.includes('NN703011'));
  assert.ok(emailHtml.includes('KN703051'));
});

test('deferredExamService: khớp môn hoãn thi với đợt thi sắp tới và loại bỏ môn đã thi lại đạt', () => {
  const deferredRows = [
    { studentCode: 'DTC001', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Ốm có giấy viện' },
    { studentCode: 'DTC001', idMon: 5001, courseCode: 'TY703040', courseName: 'Giải phẫu động vật', deferredReason: 'Hoãn thi' },
    { studentCode: 'DTC001', idMon: 6000, courseCode: 'TY703099', courseName: 'Môn chưa mở đợt thi', deferredReason: 'Hoãn' }
  ];
  const upcomingBatchCourses = [
    { idDotThi: 251, tenDot: 'Đợt 18', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-23', denNgay: '2027-01-24', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' },
    { idDotThi: 251, tenDot: 'Đợt 18', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-23', denNgay: '2027-01-24', idMon: 5001, courseCode: 'TY703040', courseName: 'Giải phẫu động vật' }
  ];
  // SV đã thi lại đạt môn TY703040 -> chỉ được báo môn TY703039
  const passedCourseCodes = new Set(['TY703040']);

  const opps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    passedCourseCodes
  });

  assert.equal(opps.length, 1);
  assert.equal(opps[0].courseCode, 'TY703039');
  assert.equal(opps[0].idDotThi, 251);

  const push = buildDeferredExamPush(opps[0]);
  assert.ok(push.title.includes('Vi sinh vật thú y'));
  assert.equal(push.data.type, 'deferred_exam_makeup');
  assert.equal(push.data.serviceCode, 'DANG_KY_THI_GHEP');
});

test('deferredExamService: scanAndNotifyDeferredExams đẩy Push chống trùng khi chạy nhiều lần', async () => {
  const outboxStore = new Map();
  const mockDeps = {
    getPool: async () => ({}),
    fetchUpcomingExamBatchCourses: async () => [
      { idDotThi: 251, tenDot: '18', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-23', denNgay: '2027-01-24', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }
    ],
    fetchActiveTermCourses: async () => [],
    fetchStudentDeferredExams: async () => [
      { studentCode: 'DTC001', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Nằm viện' }
    ],
    User: { findAll: async () => [{ id: 'stu-1', username: 'DTC001', tuafStudentId: 'sv-id-1' }] },
    Grade: { findAll: async () => [] },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[stu1token]' }] },
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const run1 = await scanAndNotifyDeferredExams({ deps: mockDeps });
  assert.equal(run1.opportunitiesFound, 1);
  assert.equal(run1.pushesQueued, 1);

  // Chạy lần 2 cùng đợt thi -> dedupeKey trùng -> không gửi lặp
  const run2 = await scanAndNotifyDeferredExams({ deps: mockDeps });
  assert.equal(run2.opportunitiesFound, 1);
  assert.equal(run2.pushesQueued, 0);
});

test('deferredExamService: báo thi ghép ngay khi môn đang tổ chức trong kỳ dù Phòng Đào tạo CHƯA tạo đợt thi', () => {
  const deferredRows = [
    { studentCode: 'DTC002', idMon: 7777, courseCode: 'CS101', courseName: 'Tin học đại cương', deferredReason: 'Ốm' }
  ];
  const activeTermCourses = [
    { kyDangKy: 159, hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-08-15', denNgay: '2027-01-31', idMon: 7777, courseCode: 'CS101', courseName: 'Tin học đại cương', openClassCount: 4, sampleClassName: 'Tin học đại cương 01' }
  ];

  // upcomingBatchCourses = [] (chưa tạo đợt thi TCT_DotThi)
  const opps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses: [],
    activeTermCourses,
    passedCourseCodes: new Set()
  });

  assert.equal(opps.length, 1);
  assert.equal(opps[0].matchSource, 'active_term');
  assert.equal(opps[0].idDotThi, null);
  assert.equal(opps[0].openClassCount, 4);
  assert.ok(opps[0].examBatchName.includes('HK1 (2026-2027)'));

  const push = buildDeferredExamPush(opps[0]);
  assert.equal(push.data.matchSource, 'active_term');
  assert.ok(push.body.includes('4 lớp HP'));
});
