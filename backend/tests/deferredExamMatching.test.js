process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildExamBatchDisplayName,
  evaluateMakeupDeadlineWindow,
  extractSubmittedMakeupCourseCodes,
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  buildDeferredExamEmail,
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
    User: { findAll: async () => [{ id: 'stu-1', username: 'DTC001', tuafStudentId: 'sv-id-1', email: 'dtc001@tuaf.edu.vn' }] },
    Grade: { findAll: async () => [] },
    ServiceRequest: { findAll: async () => [] },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[stu1token]' }] },
    sendEmail: async () => true,
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const run1 = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-20T01:00:00Z') });
  assert.equal(run1.opportunitiesFound, 1);
  assert.equal(run1.pushesQueued, 1);

  // Chạy lần 2 cùng đợt thi & cùng mốc thời gian -> dedupeKey trùng -> không gửi lặp
  const run2 = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-20T05:00:00Z') });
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

test('deferredExamService: evaluateMakeupDeadlineWindow tính chuẩn 4 mốc nhắc trước kỳ thi (đầu kỳ, 3 tuần, 2 tuần, nhắc chót)', () => {
  const opp = { examStartDate: '2027-01-25' };

  // Còn 35 ngày (> 3 tuần) -> early_notice
  const wEarly = evaluateMakeupDeadlineWindow(opp, new Date('2026-12-21T02:00:00Z'));
  assert.equal(wEarly.daysUntilExam, 35);
  assert.equal(wEarly.recommendedDeadlineDate, '2027-01-11');
  assert.equal(wEarly.reminderStage, 'early_notice');
  assert.equal(wEarly.urgency, 'info');

  // Còn 19 ngày (khung 3 tuần: 15-21 ngày) -> window_3w
  const w3w = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-06T02:00:00Z'));
  assert.equal(w3w.daysUntilExam, 19);
  assert.equal(w3w.reminderStage, 'window_3w');
  assert.equal(w3w.urgency, 'recommended');

  // Còn 13 ngày (khung 2 tuần: 11-14 ngày) -> window_2w
  const w2w = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-12T02:00:00Z'));
  assert.equal(w2w.daysUntilExam, 13);
  assert.equal(w2w.reminderStage, 'window_2w');
  assert.equal(w2w.urgency, 'urgent');

  // Còn 7 ngày (<= 10 ngày) -> final_call
  const wFinal = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-18T02:00:00Z'));
  assert.equal(wFinal.daysUntilExam, 7);
  assert.equal(wFinal.reminderStage, 'final_call');
  assert.equal(wFinal.urgency, 'critical');

  // Đã qua ngày thi -> past_exam
  const wPast = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-27T02:00:00Z'));
  assert.equal(wPast.reminderStage, 'past_exam');
});

test('deferredExamService: nhắc lại đúng mốc 3 tuần & 2 tuần (Push + Email) và TỰ DỪNG khi SV đã nộp đơn thi ghép', async () => {
  const outboxStore = new Map();
  const sentEmails = [];
  let submittedMakeupRequests = [];

  const mockDeps = {
    getPool: async () => ({}),
    fetchUpcomingExamBatchCourses: async () => [
      { idDotThi: 300, tenDot: 'Đợt 1', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-25', denNgay: '2027-01-30', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }
    ],
    fetchActiveTermCourses: async () => [],
    fetchStudentDeferredExams: async () => [
      { studentCode: 'DTC009', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Ốm' }
    ],
    User: { findAll: async () => [{ id: 'stu-9', username: 'DTC009', fullName: 'Nguyễn Thị B', tuafStudentId: 'sv-9', email: 'dtc009@tuaf.edu.vn' }] },
    Grade: { findAll: async () => [] },
    ServiceRequest: {
      findAll: async ({ where }) => (where.serviceCode === 'DANG_KY_THI_GHEP' ? submittedMakeupRequests : [])
    },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[stu9]' }] },
    sendEmail: async (payload) => {
      sentEmails.push(payload);
      return true;
    },
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  // 1. Đầu kỳ (còn 35 ngày): chỉ gửi Push early_notice, chưa gửi email
  const rEarly = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-21T02:00:00Z') });
  assert.equal(rEarly.pushesQueued, 1);
  assert.equal(rEarly.emailsSent, 0);

  // 2. Bước vào mốc 3 tuần trước kỳ thi (còn 19 ngày): gửi Push + Email nhắc sớm
  const r3w = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-06T02:00:00Z') });
  assert.equal(r3w.pushesQueued, 1);
  assert.equal(r3w.emailsSent, 1);
  assert.equal(sentEmails.length, 1);
  assert.ok(sentEmails[0].to.includes('dtc009@tuaf.edu.vn'));
  assert.ok(sentEmails[0].html.includes('2 đến 3 tuần'));

  // 3. Chạy lại cùng mốc 3 tuần hôm sau (còn 18 ngày): không gửi lặp
  const r3wDup = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-07T02:00:00Z') });
  assert.equal(r3wDup.pushesQueued, 0);
  assert.equal(r3wDup.emailsSent, 0);

  // 4. Bước vào mốc 2 tuần (còn 13 ngày) nhưng SV ĐÃ NỘP ĐƠN thi ghép -> tự dừng nhắc hoàn toàn!
  submittedMakeupRequests = [
    { serviceCode: 'DANG_KY_THI_GHEP', status: 'submitted', formData: { selectedExams: [{ courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }] } }
  ];
  assert.ok(extractSubmittedMakeupCourseCodes(submittedMakeupRequests).has('TY703039'));

  const r2wAfterSubmit = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-12T02:00:00Z') });
  assert.equal(r2wAfterSubmit.suppressedSubmitted, 1);
  assert.equal(r2wAfterSubmit.opportunitiesFound, 0);
  assert.equal(r2wAfterSubmit.pushesQueued, 0);
  assert.equal(r2wAfterSubmit.emailsSent, 0);

  const emailCheck = buildDeferredExamEmail({
    student: { fullName: 'Nguyễn Thị B', username: 'DTC009' },
    opp: { courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', reminderStage: 'window_2w', estimatedExamDate: '2027-01-25', recommendedDeadlineDate: '2027-01-11' }
  });
  assert.ok(emailCheck.subject.includes('Vi sinh vật thú y'));
  assert.ok(emailCheck.html.includes('11/01/2027'));
});
